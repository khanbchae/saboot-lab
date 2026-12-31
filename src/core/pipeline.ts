import {
  compressBest,
  compressWith,
  decompressWith,
  type CompressionMeasurement,
  type CompressionMethod,
} from './compression.js';
import { decryptBytes, encryptBytes, sha256Hex } from './crypto.js';
import {
  DATA_SHARDS,
  PARITY_SHARDS,
  TOTAL_SHARDS,
  erasureDecode,
  erasureEncode,
} from './erasure.js';

export interface Manifest {
  version: 1;
  fileName: string;
  originalLength: number;
  originalSha256: string;
  compression: CompressionMethod;
  /** Real measured size of every method on this file. */
  compressionMeasurements: CompressionMeasurement[];
  compressedLength: number;
  encryptedLength: number;
  ivBase64: string;
  dataShards: number;
  parityShards: number;
  shardSize: number;
  /** SHA-256 of every shard, in shard order. Used to spot corrupt shards. */
  shardSha256: string[];
}

export interface EncodedFile {
  manifest: Manifest;
  shards: Uint8Array[];
  /**
   * Raw AES key (base64), returned separately from the manifest.
   * Whoever holds the key plus any 6 shards can read the file.
   */
  keyBase64: string;
}

export interface DecodedFile {
  data: Uint8Array;
  /** Shard indexes that were absent (null). */
  missingShards: number[];
  /** Shard indexes whose SHA-256 did not match; counted as missing. */
  corruptShards: number[];
}

/**
 * Order per file: compress -> encrypt (fresh AES-256-GCM key + IV)
 * -> Reed-Solomon 6 data + 4 parity shards.
 */
export async function encodeFile(
  data: Uint8Array,
  fileName: string,
  compression: CompressionMethod | 'best' = 'best',
): Promise<EncodedFile> {
  let method: CompressionMethod;
  let compressed: Uint8Array;
  let measurements: CompressionMeasurement[];
  if (compression === 'best') {
    const result = await compressBest(data);
    method = result.method;
    compressed = result.compressed;
    measurements = result.measurements;
  } else {
    method = compression;
    compressed = await compressWith(data, method);
    measurements = [
      {
        method,
        compressedLength: compressed.length,
        ratio: compressed.length === 0 ? 0 : data.length / compressed.length,
      },
    ];
  }

  const { ciphertext, keyBase64, ivBase64 } = await encryptBytes(compressed);
  const { shards, shardSize } = await erasureEncode(ciphertext);
  const shardSha256 = await Promise.all(shards.map((s) => sha256Hex(s)));

  const manifest: Manifest = {
    version: 1,
    fileName,
    originalLength: data.length,
    originalSha256: await sha256Hex(data),
    compression: method,
    compressionMeasurements: measurements,
    compressedLength: compressed.length,
    encryptedLength: ciphertext.length,
    ivBase64,
    dataShards: DATA_SHARDS,
    parityShards: PARITY_SHARDS,
    shardSize,
    shardSha256,
  };
  return { manifest, shards, keyBase64 };
}

/**
 * Reverse of encodeFile. Corrupt shards (SHA-256 mismatch or wrong
 * length) are identified by hash and counted as missing before
 * reconstruction. Throws if fewer than 6 usable shards remain, or if
 * the recovered bytes do not match the original SHA-256.
 */
export async function decodeFile(
  manifest: Manifest,
  shards: ReadonlyArray<Uint8Array | null>,
  keyBase64: string,
): Promise<DecodedFile> {
  if (shards.length !== TOTAL_SHARDS) {
    throw new Error(`Expected ${TOTAL_SHARDS} shard slots, got ${shards.length}.`);
  }
  if (
    !manifest || manifest.version !== 1 ||
    !Array.isArray(manifest.shardSha256) || manifest.shardSha256.length !== TOTAL_SHARDS ||
    !['none', 'gzip', 'zstd'].includes(manifest.compression) ||
    typeof manifest.ivBase64 !== 'string' ||
    !Number.isInteger(manifest.originalLength) || manifest.originalLength < 0 ||
    !Number.isInteger(manifest.encryptedLength) || manifest.encryptedLength < 0
  ) {
    throw new Error('Manifest is invalid or damaged; cannot recover.');
  }
  const missingShards: number[] = [];
  const corruptShards: number[] = [];
  const usable: Array<Uint8Array | null> = [];
  for (let i = 0; i < TOTAL_SHARDS; i++) {
    const shard = shards[i];
    if (shard === null) {
      missingShards.push(i);
      usable.push(null);
      continue;
    }
    const hashOk =
      shard.length === manifest.shardSize &&
      (await sha256Hex(shard)) === manifest.shardSha256[i];
    if (!hashOk) {
      corruptShards.push(i);
      usable.push(null);
    } else {
      usable.push(shard);
    }
  }

  const ciphertext = await erasureDecode(
    usable,
    manifest.shardSize,
    manifest.encryptedLength,
  );
  const compressed = await decryptBytes(ciphertext, keyBase64, manifest.ivBase64);
  const data = await decompressWith(compressed, manifest.compression);

  if (data.length !== manifest.originalLength) {
    throw new Error(
      `Recovered length ${data.length} does not match original length ${manifest.originalLength}.`,
    );
  }
  if ((await sha256Hex(data)) !== manifest.originalSha256) {
    throw new Error('Recovered data SHA-256 does not match the original. Recovery failed.');
  }
  return { data, missingShards, corruptShards };
}
