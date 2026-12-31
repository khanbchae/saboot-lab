import { describe, expect, it } from 'vitest';
import { CLAIMS } from '../src/claims.js';
import {
  canonicalJson,
  parseReportText,
  redactReportPayload,
  reportToHtml,
  signReport,
  verifyReport,
  verifyReportText,
} from '../src/report.js';

describe('claim scorecard rules', () => {
  it('every B-Code / network claim verdict is Cannot be tested here', () => {
    expect(CLAIMS.length).toBeGreaterThanOrEqual(4);
    for (const claim of CLAIMS) {
      expect(claim.verdict).toBe('Cannot be tested here');
      expect(claim.sourceUrl).toMatch(/^https:\/\//);
      expect(claim.sourceDocument).toContain('B1');
      expect(claim.sourceNote).toContain('older B1 device, not NIMBUS');
    }
    const uptime = CLAIMS.find((c) => c.id === 'uptime-99999');
    expect(uptime?.claim).toContain('99.999%');
    expect(uptime?.verdict).toBe('Cannot be tested here');
    expect(uptime?.standardMeasure).toBe('none');
  });
});

describe('signed report', () => {
  it('signs and verifies; tampering fails', async () => {
    const report = await signReport({
      tool: 'Saboot Lab',
      medianRatio: 1.25,
      files: [{ name: 'a.txt', originalLength: 10 }],
    });
    const ok = await verifyReport(report);
    expect(ok.valid).toBe(true);
    expect(ok.message).toBe(
      `Not changed since signing by key ${report.keyFingerprint}. ` +
        'This does not prove who made it or that the test was honest.',
    );
    expect(ok.fingerprint).toBe(report.keyFingerprint);
    expect(ok.expectedMatch).toBeNull();

    const tampered = structuredClone(report);
    (tampered.payload as { medianRatio: number }).medianRatio = 99;
    const bad = await verifyReport(tampered);
    expect(bad.valid).toBe(false);
  });

  it('HTML report embeds verifiable JSON and explains the signature', async () => {
    const report = await signReport({ tool: 'Saboot Lab', n: 1 });
    const html = reportToHtml(report);
    expect(html).toContain('only shows that this report was not changed');
    expect(html).toContain('encryption key is not in this report');
    const parsed = parseReportText(html);
    expect((await verifyReport(parsed)).valid).toBe(true);
    const parsedJson = parseReportText(JSON.stringify(report));
    expect((await verifyReport(parsedJson)).valid).toBe(true);
  });

  it('re-signing changed numbers with a new key verifies, but the fingerprint exposes it', async () => {
    const original = await signReport({ tool: 'Saboot Lab', medianRatio: 1.25 });
    // Attacker changes the numbers and re-signs with their own fresh key.
    const forged = await signReport({ tool: 'Saboot Lab', medianRatio: 99 });
    const plain = await verifyReport(forged);
    // The new signature itself is valid — that alone proves nothing.
    expect(plain.valid).toBe(true);
    expect(plain.message).toContain('does not prove who made it');
    // But the key is different, and expected-fingerprint matching catches it.
    expect(forged.keyFingerprint).not.toBe(original.keyFingerprint);
    const checked = await verifyReport(forged, original.keyFingerprint);
    expect(checked.expectedMatch).toBe(false);
    const honest = await verifyReport(original, original.keyFingerprint);
    expect(honest.valid).toBe(true);
    expect(honest.expectedMatch).toBe(true);
    // Case / spacing / colons in the expected value do not matter.
    const spaced = original.keyFingerprint
      .toUpperCase()
      .replace(/(.{4})/g, '$1:')
      .replace(/:$/, '');
    expect((await verifyReport(original, spaced)).expectedMatch).toBe(true);
  });

  it('changing signedAt breaks the signature', async () => {
    const report = await signReport({ tool: 'Saboot Lab', medianRatio: 1.25 });
    expect((await verifyReport(report)).valid).toBe(true);

    const backdated = structuredClone(report);
    backdated.signedAt = '2020-01-01T00:00:00.000Z';
    const bad = await verifyReport(backdated);
    expect(bad.valid).toBe(false);
    expect(bad.message).toContain('signedAt');

    // format / version are inside the signed envelope too: a version the
    // verifier does not know is rejected outright, never silently accepted.
    const wrongVersion = structuredClone(report);
    (wrongVersion as { version: number }).version = 2;
    expect((await verifyReport(wrongVersion)).valid).toBe(false);
  });

  it('changing a visible number in the HTML fails, even with signed JSON untouched', async () => {
    const report = await signReport({ tool: 'Saboot Lab', medianRatio: 1.25 });
    const html = reportToHtml(report);
    // Untouched HTML verifies.
    expect((await verifyReportText(html)).valid).toBe(true);
    // Attacker edits only the human-readable number in the <pre> block.
    // The embedded signed JSON still contains 1.25, so the signature over
    // it is still valid — the exact-match rebuild must catch this.
    const visible = html.replace(
      '&quot;medianRatio&quot;: 1.25',
      '&quot;medianRatio&quot;: 99',
    );
    expect(visible).not.toBe(html);
    expect((await verifyReport(parseReportText(visible))).valid).toBe(true);
    const result = await verifyReportText(visible);
    expect(result.valid).toBe(false);
    expect(result.message).toContain('FAIL: Visible content was changed.');
    // JSON reports still verify through the same entry point.
    expect((await verifyReportText(JSON.stringify(report))).valid).toBe(true);
  });

  it('redacted copy drops file names and hashes and still verifies', async () => {
    const payload = {
      tool: 'Saboot Lab',
      compressionResults: [
        { name: 'secret-photo.jpg', originalLength: 1234, ratio: 1.1 },
      ],
      shardLabManifest: {
        fileName: 'secret-photo.jpg',
        originalSha256: 'a'.repeat(64),
        shardSha256: ['b'.repeat(64)],
        originalLength: 1234,
      },
    };
    const redacted = redactReportPayload(payload);
    const text = JSON.stringify(redacted);
    expect(text).not.toContain('secret-photo.jpg');
    expect(text).not.toContain('a'.repeat(64));
    expect(text).not.toContain('b'.repeat(64));
    expect(text).toContain('1234'); // measured numbers stay
    const report = await signReport(redacted);
    expect((await verifyReport(report)).valid).toBe(true);
    expect((await verifyReportText(reportToHtml(report))).valid).toBe(true);
  });

  it('refuses key material in a report', async () => {
    await expect(
      signReport({ keyBase64: 'should-never-be-here' }),
    ).rejects.toThrow(/key material/);
  });

  it('canonical JSON is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      canonicalJson({ a: { c: 3, d: 2 }, b: 1 }),
    );
  });
});
