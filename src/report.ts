/**
 * Signed report (Phase 4).
 *
 * The report payload contains only measured results, the manifest (which
 * contains no key), recovery attempts and the claim scorecard. The AES key
 * is never accepted by this module, so it can never enter a report.
 *
 * Signing: a fresh ECDSA P-256 key pair is generated in the browser for
 * each report. The signature only shows the report was not changed after
 * signing. It does not prove who made the report, because anyone can
 * generate a key pair and sign a report of their own.
 */
import { fromBase64, toBase64 } from './core/crypto.js';
import { containsKeyMaterial } from './features.js';

export const SIGNATURE_EXPLANATION =
  'The ECDSA P-256 signature only shows that this report was not changed ' +
  'after it was signed. It does not prove who made the report: the signing ' +
  'key is generated fresh in the browser for each report, and anyone can ' +
  'generate a key and sign a report of their own.';

export interface SignedReport {
  format: 'verishard-report';
  version: 1;
  signedAt: string;
  payload: Record<string, unknown>;
  publicKeyJwk: JsonWebKey;
  /** SHA-256 fingerprint (hex) of the signing public key. */
  keyFingerprint: string;
  /**
   * ECDSA P-256 signature over the canonical JSON of the signed envelope
   * { format, version, signedAt, payload, signatureExplanation }, base64.
   * Changing signedAt, format or version therefore breaks the signature.
   */
  signatureBase64: string;
  signatureExplanation: string;
}

/** Deterministic JSON: object keys sorted at every level. */
export function canonicalJson(value: unknown): string {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    // JSON would silently turn NaN/Infinity into null, so two different
    // payloads could share one signature. Refuse instead.
    throw new Error('Cannot sign a report containing a non-finite number.');
  }
  if (typeof value === 'bigint') {
    throw new Error('Cannot sign a report containing a bigint value.');
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

/** SHA-256 fingerprint of an EC public key JWK, lowercase hex. */
export async function keyFingerprint(jwk: JsonWebKey): Promise<string> {
  const material = `${jwk.kty ?? ''}.${jwk.crv ?? ''}.${jwk.x ?? ''}.${jwk.y ?? ''}`;
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material)),
  );
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compare fingerprints ignoring case, spaces and colons. */
export function fingerprintsMatch(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[\s:]/g, '');
  return norm(a).length > 0 && norm(a) === norm(b);
}

/** The exact data covered by the signature. */
function signedEnvelope(report: {
  format: string;
  version: number;
  signedAt: string;
  payload: Record<string, unknown>;
  signatureExplanation: string;
}): string {
  return canonicalJson({
    format: report.format,
    version: report.version,
    signedAt: report.signedAt,
    payload: report.payload,
    signatureExplanation: report.signatureExplanation,
  });
}

function assertNoKeyMaterial(payload: unknown): void {
  if (containsKeyMaterial(payload)) {
    throw new Error(
      'Refusing to build a report that contains key material. The AES key must never enter a report.',
    );
  }
}

export async function signReport(
  payload: Record<string, unknown>,
): Promise<SignedReport> {
  assertNoKeyMaterial(payload);
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const envelope = {
    format: 'verishard-report' as const,
    version: 1 as const,
    signedAt: new Date().toISOString(),
    payload,
    signatureExplanation: SIGNATURE_EXPLANATION,
  };
  const data = new TextEncoder().encode(signedEnvelope(envelope));
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.privateKey,
      data as BufferSource,
    ),
  );
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  return {
    ...envelope,
    publicKeyJwk,
    keyFingerprint: await keyFingerprint(publicKeyJwk),
    signatureBase64: toBase64(signature),
  };
}

export interface VerifyResult {
  valid: boolean;
  signedAt: string;
  message: string;
  /** Fingerprint computed from the report's own public key. */
  fingerprint: string;
  /** null when no expected fingerprint was supplied. */
  expectedMatch: boolean | null;
}

export async function verifyReport(
  report: SignedReport,
  expectedFingerprint?: string,
): Promise<VerifyResult> {
  if (report.format !== 'verishard-report' || report.version !== 1) {
    return {
      valid: false,
      signedAt: '',
      fingerprint: '',
      expectedMatch: null,
      message: 'This is not a Verishard report (format/version mismatch).',
    };
  }
  if (
    !report.publicKeyJwk || typeof report.publicKeyJwk !== 'object' ||
    typeof report.signatureBase64 !== 'string' ||
    typeof report.signedAt !== 'string' ||
    !report.payload || typeof report.payload !== 'object' ||
    typeof report.signatureExplanation !== 'string'
  ) {
    return {
      valid: false, signedAt: '', fingerprint: '', expectedMatch: null,
      message: 'FAIL: this report file is incomplete or damaged (missing key, signature or payload).',
    };
  }
  const fingerprint = await keyFingerprint(report.publicKeyJwk);
  const expectedMatch = expectedFingerprint?.trim()
    ? fingerprintsMatch(fingerprint, expectedFingerprint)
    : null;
  if (
    report.keyFingerprint &&
    !fingerprintsMatch(fingerprint, report.keyFingerprint)
  ) {
    return {
      valid: false,
      signedAt: report.signedAt,
      fingerprint,
      expectedMatch,
      message:
        `FAIL: the keyFingerprint field in this report does not match ` +
        `its public key (${fingerprint}). The report was changed after signing.`,
    };
  }
  try {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      report.publicKeyJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      fromBase64(report.signatureBase64) as BufferSource,
      new TextEncoder().encode(signedEnvelope(report)) as BufferSource,
    );
    return {
      valid,
      signedAt: report.signedAt,
      fingerprint,
      expectedMatch,
      message: valid
        ? `Not changed since signing by key ${fingerprint}. ` +
          'This does not prove who made it or that the test was honest.'
        : `Signature INVALID for key ${fingerprint}: the signed data (format, version, signedAt or payload) was changed after signing, or the signature does not belong to it.`,
    };
  } catch (err) {
    return {
      valid: false,
      signedAt: report.signedAt ?? '',
      fingerprint,
      expectedMatch,
      message: `Could not verify: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Parse a downloaded report file: JSON directly, or the JSON embedded in the HTML report. */
export function parseReportText(text: string): SignedReport {
  const trimmed = text.trim();
  if (trimmed.length > 10 * 1024 * 1024) {
    throw new Error('Report file is larger than 10 MB; refusing to parse it.');
  }
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed) as SignedReport;
    } catch {
      throw new Error('Report JSON is damaged and cannot be parsed.');
    }
  }
  const match = trimmed.match(
    /<script type="application\/json" id="saboot-report">([\s\S]*?)<\/script>/,
  );
  if (!match?.[1]) {
    throw new Error(
      'No Verishard report found in this file. Choose the downloaded JSON or HTML report.',
    );
  }
  try {
    return JSON.parse(match[1]) as SignedReport;
  } catch {
    throw new Error('Embedded report JSON is damaged and cannot be parsed.');
  }
}

/**
 * Verify an uploaded report file (JSON or HTML).
 *
 * For HTML, the signature alone is not enough: an attacker could keep the
 * embedded signed JSON untouched and change only the numbers a human reads.
 * So the HTML is rebuilt from the verified embedded JSON and compared with
 * the uploaded file byte-for-byte (as text). Any difference is a FAIL:
 * "Visible content was changed."
 */
export async function verifyReportText(
  text: string,
  expectedFingerprint?: string,
): Promise<VerifyResult> {
  const report = parseReportText(text);
  const result = await verifyReport(report, expectedFingerprint);
  if (text.trim().startsWith('{')) {
    return result; // JSON report: nothing visible outside the signed data.
  }
  const rebuilt = reportToHtml(report);
  if (rebuilt !== text) {
    return {
      ...result,
      valid: false,
      message:
        'FAIL: Visible content was changed. The HTML you uploaded does ' +
        'not match the HTML rebuilt from its embedded signed JSON, so ' +
        'what you read may not be what was signed.',
    };
  }
  return result;
}

const REDACTED_KEYS = new Set([
  'name',
  'fileName',
  'originalSha256',
  'shardSha256',
  'sha256',
  'hash',
  'hashes',
]);

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(key)) continue;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      out[key] = redactValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Copy of the payload with file names and hashes removed, for users who
 * do not want to share them. The redacted copy must be signed again
 * (signReport) — removing fields from an already-signed report would
 * break its signature, which is exactly what the signature is for.
 */
export function redactReportPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const redacted = redactValue(payload) as Record<string, unknown>;
  redacted.privacyRedaction =
    'File names and hashes were removed before this copy was signed.';
  return redacted;
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] as string,
  );
}

/** Readable standalone HTML report with the signed JSON embedded for Verify. */
export function reportToHtml(report: SignedReport): string {
  const embedded = JSON.stringify(report).replace(/<\/script/gi, '<\\/script');
  const pretty = escapeHtml(JSON.stringify(report.payload, null, 2));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Verishard report — ${escapeHtml(report.signedAt)}</title>
<style>
  body { font-family: system-ui, sans-serif; line-height: 1.55; margin: 0; background: #f7f7f5; color: #1a1d21; }
  main { max-width: 880px; margin: 0 auto; padding: 24px 20px 48px; }
  pre { overflow-x: auto; background: #fff; border: 1px solid #d8dce1; border-radius: 8px; padding: 16px; font-size: 0.85rem; }
  .note { background: #fff; border-left: 4px solid #0f766e; border-radius: 8px; padding: 14px 18px; }
  code { overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
<h1>Verishard report</h1>
<p>Signed at ${escapeHtml(report.signedAt)}. Independent tool, not an official Botanika product. Every number in this report was measured in the browser on the user's own files with standard methods (gzip, Zstandard, AES-256-GCM, Reed-Solomon). B-Code claims are marked "Cannot be tested here". The encryption key is not in this report.</p>
<p class="note">${escapeHtml(report.signatureExplanation)}</p>
<p>To verify: open Verishard, go to the Verify screen, and choose this HTML file (or the JSON report). The signed data is embedded below.</p>
<h2>Measured payload</h2>
<pre>${pretty}</pre>
<h2>Signature</h2>
<p>Signing key fingerprint (SHA-256 of the public key): <code>${escapeHtml(report.keyFingerprint ?? '')}</code></p>
<p>ECDSA P-256, base64: <code>${escapeHtml(report.signatureBase64)}</code></p>
<script type="application/json" id="saboot-report">${embedded}</script>
</main>
</body>
</html>
`;
}
