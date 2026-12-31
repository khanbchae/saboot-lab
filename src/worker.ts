/**
 * Engine worker. All heavy work (compression, encryption, erasure coding)
 * runs here so the screen never freezes. It calls only the real functions
 * in src/core — no number shown in the UI is computed anywhere else.
 *
 * Key handling: the AES key returned by encodeFile is kept ONLY in this
 * worker's memory. It is never posted to the UI thread, never written to
 * browser storage, and never included in the manifest. Closing the tab
 * destroys it. Whoever holds the key plus any 6 shards can read the file,
 * so the key must not travel with the shards or the manifest.
 */
import {
  compressWith,
  decodeFile,
  encodeFile,
  initErasure,
  type CompressionMethod,
  type EncodedFile,
} from './core/index.js';
import { analyseBytes, type FileHealth } from './features.js';
import { sha256Hex } from './core/crypto.js';
import rsWasmUrl from '@digitaldefiance/reed-solomon-erasure.wasm/wasm?url';

export type { FileHealth };
export type ShardState = 'alive' | 'lost' | 'corrupt';

export interface MethodResult {
  method: CompressionMethod;
  compressedLength: number;
  ratio: number;
  timeMs: number;
}

export interface CompressionFileResult {
  name: string;
  originalLength: number;
  methods: MethodResult[];
  bestMethod: CompressionMethod;
}

type Request =
  | { id: number; type: 'compress'; name: string; buffer: ArrayBuffer }
  | { id: number; type: 'encode'; name: string; buffer: ArrayBuffer }
  | { id: number; type: 'recover'; states: ShardState[] }
  | { id: number; type: 'health'; name: string; buffer: ArrayBuffer };

const ctx = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

let erasureReady: Promise<void> | null = null;
function ensureErasure(): Promise<void> {
  // A failed WASM load must not poison every later attempt: clear the
  // cached promise on failure so the next encode retries the fetch.
  erasureReady ??= (async () => {
    const response = await fetch(rsWasmUrl);
    if (!response.ok) {
      throw new Error(
        `Failed to load Reed-Solomon WASM: ${response.status} ${response.statusText}`,
      );
    }
    initErasure(new Uint8Array(await response.arrayBuffer()));
  })().catch((err) => {
    erasureReady = null;
    throw err;
  });
  return erasureReady;
}

/** The one encoded file held for the Shard Lab, key included (worker-only). */
let encoded: EncodedFile | null = null;

function progress(id: number, stage: string): void {
  ctx.postMessage({ id, type: 'progress', stage });
}

async function handleCompress(req: Extract<Request, { type: 'compress' }>) {
  const data = new Uint8Array(req.buffer);
  const methods: MethodResult[] = [];
  for (const method of ['none', 'gzip', 'zstd'] as CompressionMethod[]) {
    progress(req.id, `Compressing “${req.name}” with ${method}…`);
    const start = performance.now();
    const compressed = await compressWith(data, method);
    const timeMs = performance.now() - start;
    methods.push({
      method,
      compressedLength: compressed.length,
      ratio: compressed.length === 0 ? 0 : data.length / compressed.length,
      timeMs,
    });
    // compressed bytes are dropped here; only the measured size is kept.
  }
  const best = methods.reduce((a, b) =>
    b.compressedLength < a.compressedLength ? b : a,
  );
  const result: CompressionFileResult = {
    name: req.name,
    originalLength: data.length,
    methods,
    bestMethod: best.method,
  };
  ctx.postMessage({ id: req.id, type: 'result', result });
}

async function handleEncode(req: Extract<Request, { type: 'encode' }>) {
  progress(req.id, 'Loading Reed-Solomon WASM…');
  await ensureErasure();
  progress(
    req.id,
    `Compressing, encrypting and erasure-coding “${req.name}”…`,
  );
  const start = performance.now();
  encoded = await encodeFile(new Uint8Array(req.buffer), req.name);
  const timeMs = performance.now() - start;
  // Only the manifest (which contains no key) goes to the UI. The shards
  // themselves and the key stay in this worker.
  ctx.postMessage({
    id: req.id,
    type: 'result',
    result: {
      manifest: encoded.manifest,
      timeMs,
    },
  });
}

async function handleRecover(req: Extract<Request, { type: 'recover' }>) {
  if (encoded === null) {
    throw new Error('No file has been encoded yet. Encode a file first.');
  }
  if (!Array.isArray(req.states) || req.states.length !== 10 ||
      !req.states.every((s) => s === 'alive' || s === 'lost' || s === 'corrupt')) {
    throw new Error('Recover needs exactly 10 node states.');
  }
  const { manifest, shards, keyBase64 } = encoded;
  const slots: Array<Uint8Array | null> = shards.map((shard, i) => {
    const state = req.states[i] ?? 'alive';
    if (state === 'lost') return null;
    if (state === 'corrupt') {
      const damaged = shard.slice();
      damaged[0] = (damaged[0] ?? 0) ^ 0xff; // flip every bit of byte 0
      return damaged;
    }
    return shard;
  });
  progress(req.id, 'Checking shard hashes and reconstructing…');
  const start = performance.now();
  const decoded = await decodeFile(manifest, slots, keyBase64);
  const timeMs = performance.now() - start;
  const buffer = decoded.data.buffer.slice(
    decoded.data.byteOffset,
    decoded.data.byteOffset + decoded.data.byteLength,
  ) as ArrayBuffer;
  ctx.postMessage(
    {
      id: req.id,
      type: 'result',
      result: {
        ok: true,
        missingShards: decoded.missingShards,
        corruptShards: decoded.corruptShards,
        recoveredLength: decoded.data.length,
        sha256: manifest.originalSha256,
        fileName: manifest.fileName,
        timeMs,
        buffer,
      },
    },
    [buffer],
  );
}

async function handleHealth(req: Extract<Request, { type: 'health' }>) {
  progress(req.id, `Analysing “${req.name}”…`);
  const data = new Uint8Array(req.buffer);
  const start = performance.now();
  const health = analyseBytes(data);
  const sha256 = await sha256Hex(data);
  ctx.postMessage({ id: req.id, type: 'result', result: { name: req.name, health, sha256, timeMs: performance.now() - start } });
}

// Serialize every request: encode/recover/compress/health share the one
// encoded file, so running them concurrently could recover the wrong
// file or mix results. One queue, in arrival order.
let queue: Promise<void> = Promise.resolve();
ctx.onmessage = (event) => {
  const req = event.data;
  queue = queue.then(async () => {
    try {
      if (req.type === 'compress') await handleCompress(req);
      else if (req.type === 'encode') await handleEncode(req);
      else if (req.type === 'recover') await handleRecover(req);
      else if (req.type === 'health') await handleHealth(req);
    } catch (err) {
      ctx.postMessage({
        id: req.id,
        type: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
};
