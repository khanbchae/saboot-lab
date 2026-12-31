import { describe, expect, it } from 'vitest';
import {
  analyseBytes,
  buildShardMap,
  parseShardMap,
  projectCost,
  scoreDrill,
} from '../src/features.js';

describe('file health', () => {
  it('empty file has zero entropy', () => {
    const h = analyseBytes(new Uint8Array(0));
    expect(h.entropyBitsPerByte).toBe(0);
    expect(h.uniqueBytes).toBe(0);
  });
  it('all same byte: entropy 0, highly compressible-like', () => {
    const h = analyseBytes(new Uint8Array(1000).fill(65));
    expect(h.entropyBitsPerByte).toBeCloseTo(0);
    expect(h.uniqueBytes).toBe(1);
    expect(h.mostCommonPercent).toBeCloseTo(100);
    expect(h.compressibility).toBe('highly-compressible-like');
  });
  it('uniform bytes: entropy near 8', () => {
    const data = new Uint8Array(256 * 40);
    for (let i = 0; i < data.length; i++) data[i] = i % 256;
    const h = analyseBytes(data);
    expect(h.entropyBitsPerByte).toBeCloseTo(8, 5);
    expect(h.uniqueBytes).toBe(256);
    expect(h.compressibility).toBe('already-compressed-like');
  });
});

describe('cost projection', () => {
  it('1 GB stored at $0.02/GB/month = $0.02/month, $0.24/year', () => {
    const gb = 1024 * 1024 * 1024;
    const p = projectCost(gb, gb, 0.02, 1, 0);
    expect(p.monthlyShards).toBeCloseTo(0.02);
    expect(p.yearlyShards).toBeCloseTo(0.24);
    expect(p.saving).toBeCloseTo(0);
  });
  it('growth compounds yearly', () => {
    const gb = 1024 * 1024 * 1024;
    const p = projectCost(gb, gb, 0.02, 2, 100);
    expect(p.totalShards).toBeCloseTo(0.24 + 0.48);
  });
});

describe('drill scoring', () => {
  it('failed recovery scores 0', () => {
    expect(scoreDrill([0, 1, 2, 3], 5000, false).score).toBe(0);
  });
  it('instant recovery scores 100, 60s scores 70', () => {
    expect(scoreDrill([0, 1, 2, 3], 0, true).score).toBe(100);
    expect(scoreDrill([0, 1, 2, 3], 60000, true).score).toBe(70);
  });
});

describe('shard map', () => {
  const manifest = {
    fileName: 'a.txt',
    shardSha256: Array.from({ length: 10 }, (_, i) => `hash${i}`),
  };
  it('round trips and carries no key', () => {
    const map = buildShardMap(manifest, Array(10).fill('alive'), '2026-12-31T00:00:00Z');
    const parsed = parseShardMap(JSON.stringify(map));
    expect(parsed.states).toHaveLength(10);
    expect(JSON.stringify(map)).not.toContain('keyBase64');
  });
  it('refuses key material on export and import', () => {
    expect(() =>
      buildShardMap({ ...manifest, keyBase64: 'x' }, Array(10).fill('alive'), 't'),
    ).toThrow();
    const bad = JSON.stringify({
      format: 'verishard-shard-map', version: 1, exportedAt: 't', note: '',
      manifest: { ...manifest, keyBase64: 'x' }, states: Array(10).fill('alive'),
    });
    expect(() => parseShardMap(bad)).toThrow();
  });
  it('rejects wrong hash count and bad states', () => {
    const bad = JSON.stringify({
      format: 'verishard-shard-map', version: 1, exportedAt: 't', note: '',
      manifest: { shardSha256: ['only'] }, states: Array(10).fill('alive'),
    });
    expect(() => parseShardMap(bad)).toThrow();
  });
});
