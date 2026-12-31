import { gzipSync, gunzipSync } from 'fflate';
import { init as zstdInit, compress as zstdCompress, decompress as zstdDecompress } from '@bokuweb/zstd-wasm';

export type CompressionMethod = 'none' | 'gzip' | 'zstd';

let zstdReady: Promise<void> | null = null;
function ensureZstd(): Promise<void> {
  zstdReady ??= zstdInit().catch((err) => {
    zstdReady = null; // allow a later retry after a failed WASM load
    throw err;
  });
  return zstdReady;
}

export async function compressWith(
  data: Uint8Array,
  method: CompressionMethod,
): Promise<Uint8Array> {
  switch (method) {
    case 'none':
      return data.slice();
    case 'gzip':
      return gzipSync(data, { level: 9 });
    case 'zstd':
      await ensureZstd();
      return zstdCompress(data, 19);
  }
}

export async function decompressWith(
  data: Uint8Array,
  method: CompressionMethod,
): Promise<Uint8Array> {
  switch (method) {
    case 'none':
      return data.slice();
    case 'gzip':
      return gunzipSync(data);
    case 'zstd':
      await ensureZstd();
      return zstdDecompress(data);
  }
}

export interface CompressionMeasurement {
  method: CompressionMethod;
  compressedLength: number;
  /** originalLength / compressedLength. Below 1 means it grew. */
  ratio: number;
}

/**
 * Measure every method on the real bytes and pick the smallest result.
 * Nothing is estimated: each number comes from actually compressing.
 */
export async function compressBest(data: Uint8Array): Promise<{
  method: CompressionMethod;
  compressed: Uint8Array;
  measurements: CompressionMeasurement[];
}> {
  const methods: CompressionMethod[] = ['none', 'gzip', 'zstd'];
  const measurements: CompressionMeasurement[] = [];
  let best: { method: CompressionMethod; compressed: Uint8Array } | null = null;
  for (const method of methods) {
    const compressed = await compressWith(data, method);
    measurements.push({
      method,
      compressedLength: compressed.length,
      ratio: compressed.length === 0 ? 0 : data.length / compressed.length,
    });
    if (best === null || compressed.length < best.compressed.length) {
      best = { method, compressed };
    }
  }
  // best is always set: methods is non-empty.
  return { method: best!.method, compressed: best!.compressed, measurements };
}
