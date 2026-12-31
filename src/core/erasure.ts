import { ReedSolomonErasure } from '@digitaldefiance/reed-solomon-erasure.wasm';

export const DATA_SHARDS = 6;
export const PARITY_SHARDS = 4;
export const TOTAL_SHARDS = DATA_SHARDS + PARITY_SHARDS; // 10

export class InsufficientShardsError extends Error {
  constructor(present: number) {
    super(
      `Cannot recover: ${present} of ${TOTAL_SHARDS} shards are usable, ` +
        `but at least ${DATA_SHARDS} are required.`,
    );
    this.name = 'InsufficientShardsError';
  }
}

let rsInstance: ReedSolomonErasure | null = null;

/**
 * Browser entry point (Phase 3 UI): pass the WASM bytes fetched from the
 * bundled asset URL. In Node, getRs() loads the bytes itself.
 * Note: the library's own getInstance() is broken under Node ESM
 * (ReferenceError: __dirname is not defined, verified 2026-12-31),
 * so we always instantiate from bytes instead.
 */
export function initErasure(wasmBytes: Uint8Array): void {
  rsInstance = ReedSolomonErasure.fromBytes(wasmBytes as BufferSource);
}

async function getRs(): Promise<ReedSolomonErasure> {
  if (rsInstance !== null) return rsInstance;
  const isNode =
    typeof process !== 'undefined' && Boolean(process.versions?.node);
  if (isNode) {
    // Node: read the .wasm file shipped inside the package.
    // (In a browser/worker, initErasure(wasmBytes) must be called first.)
    const { readFileSync } = await import(/* @vite-ignore */ 'node:fs');
    const { createRequire } = await import(/* @vite-ignore */ 'node:module');
    const require = createRequire(import.meta.url);
    const wasmPath = require.resolve(
      '@digitaldefiance/reed-solomon-erasure.wasm/wasm',
    );
    initErasure(readFileSync(wasmPath));
    return rsInstance!;
  }
  throw new Error(
    'Erasure WASM not initialised. Call initErasure(wasmBytes) first.',
  );
}

/** Split payload into 6 data shards and generate 4 parity shards (10 total). */
export async function erasureEncode(
  payload: Uint8Array,
): Promise<{ shards: Uint8Array[]; shardSize: number }> {
  const rs = await getRs();
  const shardSize = Math.max(1, Math.ceil(payload.length / DATA_SHARDS));
  const buffer = new Uint8Array(shardSize * TOTAL_SHARDS);
  buffer.set(payload); // remaining bytes stay zero padding
  const result = rs.encode(buffer, DATA_SHARDS, PARITY_SHARDS);
  if (result !== ReedSolomonErasure.RESULT_OK) {
    throw new Error(
      `Reed-Solomon encode failed: ${ReedSolomonErasure.getResultMessage(result)} (code ${result})`,
    );
  }
  const shards: Uint8Array[] = [];
  for (let i = 0; i < TOTAL_SHARDS; i++) {
    shards.push(buffer.slice(i * shardSize, (i + 1) * shardSize));
  }
  return { shards, shardSize };
}

/**
 * Rebuild the payload from any 6 or more of the 10 shards.
 * Missing shards are passed as null. Fewer than 6 usable shards
 * throws InsufficientShardsError.
 */
export async function erasureDecode(
  shards: ReadonlyArray<Uint8Array | null>,
  shardSize: number,
  payloadLength: number,
): Promise<Uint8Array> {
  if (shards.length !== TOTAL_SHARDS) {
    throw new Error(`Expected ${TOTAL_SHARDS} shard slots, got ${shards.length}.`);
  }
  if (!Number.isInteger(shardSize) || shardSize < 1 || shardSize > 512 * 1024 * 1024) {
    throw new Error(`Invalid shard size ${shardSize}.`);
  }
  if (
    !Number.isInteger(payloadLength) || payloadLength < 0 ||
    payloadLength > shardSize * DATA_SHARDS
  ) {
    throw new Error(`Invalid payload length ${payloadLength} for shard size ${shardSize}.`);
  }
  const present = shards.filter((s) => s !== null).length;
  if (present < DATA_SHARDS) {
    throw new InsufficientShardsError(present);
  }
  for (const [i, shard] of shards.entries()) {
    if (shard !== null && shard.length !== shardSize) {
      throw new Error(
        `Shard ${i} has length ${shard.length}, expected ${shardSize}. Treat it as corrupt/missing.`,
      );
    }
  }
  const rs = await getRs();
  const buffer = new Uint8Array(shardSize * TOTAL_SHARDS);
  const available: boolean[] = [];
  for (let i = 0; i < TOTAL_SHARDS; i++) {
    const shard = shards[i];
    available.push(shard !== null);
    if (shard !== null) buffer.set(shard, i * shardSize);
  }
  const result = rs.reconstruct(buffer, DATA_SHARDS, PARITY_SHARDS, available);
  if (result !== ReedSolomonErasure.RESULT_OK) {
    throw new Error(
      `Reed-Solomon reconstruct failed: ${ReedSolomonErasure.getResultMessage(result)} (code ${result})`,
    );
  }
  return buffer.slice(0, payloadLength);
}
