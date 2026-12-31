import { describe, expect, it } from 'vitest';
import {
  DATA_SHARDS,
  InsufficientShardsError,
  TOTAL_SHARDS,
  erasureDecode,
  erasureEncode,
} from '../src/core/erasure.js';

/** Deterministic pseudo-random bytes (seeded LCG), same on every run. */
function testBytes(length: number, seed = 42): Uint8Array {
  const bytes = new Uint8Array(length);
  let state = seed >>> 0;
  for (let i = 0; i < length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    bytes[i] = (state >>> 24) & 0xff;
  }
  return bytes;
}

/** All combinations of k indexes out of n. */
function combinations(n: number, k: number): number[][] {
  const result: number[][] = [];
  const current: number[] = [];
  const walk = (start: number) => {
    if (current.length === k) {
      result.push([...current]);
      return;
    }
    for (let i = start; i < n; i++) {
      current.push(i);
      walk(i + 1);
      current.pop();
    }
  };
  walk(0);
  return result;
}

describe('Reed-Solomon 6 data + 4 parity (10 shards)', () => {
  it('recovers byte-to-byte after removing any 4 shards (all 210 combinations)', async () => {
    const payload = testBytes(6000);
    const { shards, shardSize } = await erasureEncode(payload);
    expect(shards).toHaveLength(TOTAL_SHARDS);

    const combos = combinations(TOTAL_SHARDS, 4);
    expect(combos).toHaveLength(210);

    for (const removed of combos) {
      const remaining = shards.map((s, i) => (removed.includes(i) ? null : s));
      const recovered = await erasureDecode(remaining, shardSize, payload.length);
      expect(recovered).toEqual(payload);
    }
  });

  it('fails with a clear error after removing any 5 shards (all 252 combinations)', async () => {
    const payload = testBytes(6000);
    const { shards, shardSize } = await erasureEncode(payload);

    const combos = combinations(TOTAL_SHARDS, 5);
    expect(combos).toHaveLength(252);

    for (const removed of combos) {
      const remaining = shards.map((s, i) => (removed.includes(i) ? null : s));
      await expect(erasureDecode(remaining, shardSize, payload.length)).rejects.toThrow(
        InsufficientShardsError,
      );
      await expect(erasureDecode(remaining, shardSize, payload.length)).rejects.toThrow(
        `at least ${DATA_SHARDS} are required`,
      );
    }
  });
});
