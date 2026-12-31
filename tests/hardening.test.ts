import { describe, expect, it } from 'vitest';
import {
  computeControlState,
  containsKeyMaterial,
  parseShardMap,
  projectCost,
  scoreDrill,
} from '../src/features.js';
import {
  canonicalJson,
  redactReportPayload,
  signReport,
  verifyReport,
  verifyReportText,
} from '../src/report.js';
import { erasureDecode } from '../src/core/erasure.js';
import { decodeFile, encodeFile } from '../src/core/pipeline.js';

describe('hardening: untrusted numbers', () => {
  it('cost projection never yields NaN or negative money', () => {
    for (const args of [
      [Number.NaN, -5, Number.NaN, Number.NaN, Number.NaN],
      [1e9, 1e9, -2, -3, -500],
      [1e9, 1e9, 0.02, 999, 99999],
    ] as [number,number,number,number,number][]) {
      const p = projectCost(...args);
      for (const v of Object.values(p)) expect(Number.isFinite(v)).toBe(true);
      expect(p.monthlyShards).toBeGreaterThanOrEqual(0);
      expect(p.totalShards).toBeGreaterThanOrEqual(0);
    }
  });
  it('drill score is clamped to 0..100', () => {
    expect(scoreDrill([0, 1, 2, 3], -5000, true).score).toBeLessThanOrEqual(100);
    expect(scoreDrill([0, 1, 2, 3], Number.NaN, true).score).toBe(70);
  });
  it('control state ignores extra states and bad shard size', () => {
    const c = computeControlState({
      states: Array(25).fill('alive'),
      shardSize: Number.NaN,
      originalLength: 0,
      attempts: [],
      compressionFiles: 0,
      reportBuilt: false,
    });
    expect(c.usable).toBe(10);
    expect(c.status).toBe('idle');
    expect(c.readinessScore).toBeNull();
  });
});

describe('hardening: key material and shard map', () => {
  it('finds nested key fields with any casing', () => {
    expect(containsKeyMaterial({ a: [{ Key_Base64: 'x' }] })).toBe(true);
    expect(containsKeyMaterial({ keyNote: 'no key here', keyFingerprint: 'abc' })).toBe(false);
  });
  it('rejects array manifest and non-hex hashes', () => {
    const base = { format: 'verishard-shard-map', version: 1, exportedAt: 't', states: Array(10).fill('alive') };
    expect(() => parseShardMap(JSON.stringify({ ...base, manifest: [] }))).toThrow();
    expect(() =>
      parseShardMap(JSON.stringify({ ...base, manifest: { shardSha256: Array(10).fill('zz') } })),
    ).toThrow(/SHA-256/);
  });
});

describe('hardening: report verify', () => {
  it('malformed report returns FAIL instead of throwing', async () => {
    const r = await verifyReport({ format: 'verishard-report', version: 1 } as never);
    expect(r.valid).toBe(false);
    expect(r.message).toContain('incomplete or damaged');
  });
  it('damaged JSON gives a clear error', async () => {
    await expect(verifyReportText('{not json')).rejects.toThrow(/damaged/);
  });
  it('refuses to sign non-finite numbers or nested keys', async () => {
    await expect(signReport({ ratio: Number.NaN })).rejects.toThrow(/non-finite/);
    await expect(signReport({ nested: { privateKey: 'x' } })).rejects.toThrow(/key material/);
    expect(() => canonicalJson({ a: 10n })).toThrow(/bigint/);
  });
  it('redaction drops prototype-polluting keys', () => {
    const payload = JSON.parse('{"__proto__":{"polluted":true},"name":"f.txt","ok":1}');
    const redacted = redactReportPayload(payload);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(redacted['ok']).toBe(1);
    expect(redacted['name']).toBeUndefined();
  });
});

describe('hardening: erasure and manifest validation', () => {
  it('rejects impossible shard geometry', async () => {
    const shards = Array(10).fill(new Uint8Array(4));
    await expect(erasureDecode(shards, 0, 0)).rejects.toThrow(/shard size/);
    await expect(erasureDecode(shards, 4, 999)).rejects.toThrow(/payload length/);
  });
  it('rejects a damaged manifest', async () => {
    const data = new TextEncoder().encode('hello verishard '.repeat(50));
    const { manifest, shards, keyBase64 } = await encodeFile(data, 'a.txt');
    const bad = { ...manifest, shardSha256: ['only-one'] };
    await expect(decodeFile(bad, shards, keyBase64)).rejects.toThrow(/Manifest is invalid/);
    const ok = await decodeFile(manifest, shards.map((s, i) => (i < 4 ? null : s)), keyBase64);
    expect(ok.data).toEqual(data);
  });
});
