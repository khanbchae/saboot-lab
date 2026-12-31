import { describe, expect, it } from 'vitest';
import { decodeFile, encodeFile } from '../src/core/pipeline.js';
import { InsufficientShardsError } from '../src/core/erasure.js';

describe('pipeline: compress -> encrypt -> erasure', () => {
  it('empty file round-trips', async () => {
    const data = new Uint8Array(0);
    const { manifest, shards, keyBase64 } = await encodeFile(data, 'empty.bin');
    expect(manifest.originalLength).toBe(0);
    const decoded = await decodeFile(manifest, shards, keyBase64);
    expect(decoded.data).toEqual(data);
  });

  it('1-byte file round-trips, even with 4 shards missing', async () => {
    const data = new Uint8Array([0xab]);
    const { manifest, shards, keyBase64 } = await encodeFile(data, 'one.bin');
    expect(manifest.originalLength).toBe(1);
    const remaining = shards.map((s, i) => (i < 4 ? null : s));
    const decoded = await decodeFile(manifest, remaining, keyBase64);
    expect(decoded.data).toEqual(data);
    expect(decoded.missingShards).toEqual([0, 1, 2, 3]);
  });

  it('Urdu file name is preserved in the manifest and data round-trips', async () => {
    const fileName = 'اردو-فائل.txt';
    const data = new TextEncoder().encode('یہ ایک آزمائشی فائل ہے۔ '.repeat(200));
    const { manifest, shards, keyBase64 } = await encodeFile(data, fileName);
    expect(manifest.fileName).toBe(fileName);
    // Manifest must survive JSON round-trip (as it would on disk).
    const manifestFromJson = JSON.parse(JSON.stringify(manifest));
    expect(manifestFromJson.fileName).toBe(fileName);
    const decoded = await decodeFile(manifestFromJson, shards, keyBase64);
    expect(decoded.data).toEqual(data);
  });

  it('manifest holds original length and a SHA-256 for every shard', async () => {
    const data = new TextEncoder().encode('manifest check '.repeat(500));
    const { manifest } = await encodeFile(data, 'manifest.txt');
    expect(manifest.originalLength).toBe(data.length);
    expect(manifest.shardSha256).toHaveLength(10);
    for (const hash of manifest.shardSha256) {
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(manifest.originalSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.dataShards).toBe(6);
    expect(manifest.parityShards).toBe(4);
  });

  it('every file gets a fresh AES key and a fresh IV', async () => {
    const data = new TextEncoder().encode('same content, twice');
    const first = await encodeFile(data, 'a.txt');
    const second = await encodeFile(data, 'a.txt');
    expect(first.keyBase64).not.toBe(second.keyBase64);
    expect(first.manifest.ivBase64).not.toBe(second.manifest.ivBase64);
  });

  it('corrupt shard is identified by hash and counted as missing', async () => {
    const data = new TextEncoder().encode('corruption test '.repeat(1000));
    const { manifest, shards, keyBase64 } = await encodeFile(data, 'corrupt.txt');
    const damaged = shards.map((s) => s.slice());
    damaged[2][0] ^= 0xff; // flip bits in shard 2
    const decoded = await decodeFile(manifest, damaged, keyBase64);
    expect(decoded.corruptShards).toEqual([2]);
    expect(decoded.data).toEqual(data);
  });

  it('1 corrupt + 3 missing still recovers; 1 corrupt + 4 missing fails clearly', async () => {
    const data = new TextEncoder().encode('limits test '.repeat(1000));
    const { manifest, shards, keyBase64 } = await encodeFile(data, 'limits.txt');

    const recoverable: Array<Uint8Array | null> = shards.map((s) => s.slice());
    recoverable[0]![0] ^= 0xff; // corrupt
    recoverable[1] = null;
    recoverable[2] = null;
    recoverable[3] = null;
    const decoded = await decodeFile(manifest, recoverable, keyBase64);
    expect(decoded.corruptShards).toEqual([0]);
    expect(decoded.missingShards).toEqual([1, 2, 3]);
    expect(decoded.data).toEqual(data);

    const unrecoverable: Array<Uint8Array | null> = shards.map((s) => s.slice());
    unrecoverable[0]![0] ^= 0xff; // corrupt
    unrecoverable[1] = null;
    unrecoverable[2] = null;
    unrecoverable[3] = null;
    unrecoverable[4] = null;
    await expect(decodeFile(manifest, unrecoverable, keyBase64)).rejects.toThrow(
      InsufficientShardsError,
    );
  });

  it('compression measurements are real sizes for none/gzip/zstd', async () => {
    const data = new TextEncoder().encode('compressible text '.repeat(2000));
    const { manifest } = await encodeFile(data, 'sizes.txt');
    expect(manifest.compressionMeasurements.map((m) => m.method)).toEqual([
      'none',
      'gzip',
      'zstd',
    ]);
    const none = manifest.compressionMeasurements[0];
    expect(none.compressedLength).toBe(data.length);
    expect(none.ratio).toBe(1);
    // Chosen method is the smallest measured one.
    const smallest = Math.min(
      ...manifest.compressionMeasurements.map((m) => m.compressedLength),
    );
    expect(manifest.compressedLength).toBe(smallest);
  });
});
