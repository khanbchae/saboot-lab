/**
 * Verishard v5 feature math. Pure functions over real measured numbers:
 * file health (entropy etc. from real bytes), cost projection, drill
 * scoring, and shard-map export/import validation. No fake numbers —
 * every output is computed from its inputs.
 */

export interface FileHealth {
  length: number;
  entropyBitsPerByte: number; // 0..8, Shannon entropy of byte histogram
  uniqueBytes: number; // 0..256
  zeroBytePercent: number;
  mostCommonByte: number;
  mostCommonPercent: number;
  /** Plain-language class derived from entropy only. */
  compressibility: 'already-compressed-like' | 'mixed' | 'highly-compressible-like';
}

export function analyseBytes(data: Uint8Array): FileHealth {
  const counts = new Array<number>(256).fill(0);
  for (const b of data) counts[b] = (counts[b] ?? 0) + 1;
  const n = data.length;
  let entropy = 0;
  let unique = 0;
  let mostCommonByte = 0;
  let mostCommonCount = 0;
  for (let i = 0; i < 256; i++) {
    const c = counts[i] ?? 0;
    if (c > 0) {
      unique++;
      const p = c / n;
      entropy -= p * Math.log2(p);
      if (c > mostCommonCount) {
        mostCommonCount = c;
        mostCommonByte = i;
      }
    }
  }
  const zeroPercent = n === 0 ? 0 : ((counts[0] ?? 0) / n) * 100;
  return {
    length: n,
    entropyBitsPerByte: n === 0 ? 0 : entropy,
    uniqueBytes: unique,
    zeroBytePercent: zeroPercent,
    mostCommonByte,
    mostCommonPercent: n === 0 ? 0 : (mostCommonCount / n) * 100,
    compressibility:
      entropy >= 7.5
        ? 'already-compressed-like'
        : entropy >= 5
          ? 'mixed'
          : 'highly-compressible-like',
  };
}

export interface CostProjection {
  monthlyShards: number;
  monthlyPlainCopy: number;
  yearlyShards: number;
  yearlyPlainCopy: number;
  /** Total over `years`, with yearly growth applied to stored bytes. */
  totalShards: number;
  totalPlainCopy: number;
  saving: number; // plain - shards; negative means shards cost more
}

/**
 * Cost from a user-entered price. This is arithmetic on the user's own
 * price and measured byte counts — not a provider quote.
 */
const finiteOr = (v: number, fallback: number) =>
  Number.isFinite(v) ? v : fallback;
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

export function projectCost(
  storedBytesIn: number,
  originalBytesIn: number,
  pricePerGbMonthIn: number,
  years: number,
  growthPercentPerYearIn: number,
): CostProjection {
  // User-typed numbers are untrusted: NaN/negative/huge values must never
  // produce NaN, negative or alternating-sign money figures.
  const storedBytes = clamp(finiteOr(storedBytesIn, 0), 0, Number.MAX_SAFE_INTEGER);
  const originalBytes = clamp(finiteOr(originalBytesIn, 0), 0, Number.MAX_SAFE_INTEGER);
  const pricePerGbMonth = clamp(finiteOr(pricePerGbMonthIn, 0), 0, 1_000_000);
  const growthPercentPerYear = clamp(finiteOr(growthPercentPerYearIn, 0), -90, 500);
  const gb = 1024 * 1024 * 1024;
  const monthlyShards = (storedBytes / gb) * pricePerGbMonth;
  const monthlyPlainCopy = (originalBytes / gb) * pricePerGbMonth;
  let totalShards = 0;
  let totalPlainCopy = 0;
  const wholeYears = clamp(Math.floor(finiteOr(years, 1)) || 1, 1, 30);
  for (let y = 0; y < wholeYears; y++) {
    const factor = (1 + growthPercentPerYear / 100) ** y;
    totalShards += monthlyShards * 12 * factor;
    totalPlainCopy += monthlyPlainCopy * 12 * factor;
  }
  return {
    monthlyShards,
    monthlyPlainCopy,
    yearlyShards: monthlyShards * 12,
    yearlyPlainCopy: monthlyPlainCopy * 12,
    totalShards,
    totalPlainCopy,
    saving: totalPlainCopy - totalShards,
  };
}

export interface DrillResult {
  killedNodes: number[];
  elapsedMs: number;
  recovered: boolean;
  /** 0..100: recovery is the pass; speed only breaks ties honestly. */
  score: number;
  grade: string;
}

export function scoreDrill(
  killedNodes: number[],
  elapsedMs: number,
  recovered: boolean,
): DrillResult {
  if (!recovered) {
    return { killedNodes, elapsedMs, recovered, score: 0, grade: 'Not recovered' };
  }
  // 70 points for recovering at all, up to 30 for speed under 60 s.
  const safeElapsed = clamp(finiteOr(elapsedMs, 60000), 0, Number.MAX_SAFE_INTEGER);
  const speedPoints = clamp(30 * (1 - safeElapsed / 60000), 0, 30);
  const score = Math.round(70 + speedPoints);
  const grade =
    score >= 95 ? 'Excellent' : score >= 85 ? 'Strong' : score >= 75 ? 'Good' : 'Recovered';
  return { killedNodes, elapsedMs, recovered, score, grade };
}

export type ShardStateName = 'alive' | 'lost' | 'corrupt';

export interface ShardMap {
  format: 'verishard-shard-map';
  version: 1;
  exportedAt: string;
  note: string;
  manifest: Record<string, unknown>;
  states: ShardStateName[];
}

/** Build an exportable shard map. Contains no key and no shard bytes. */
const KEY_FIELDS = new Set([
  'key', 'keybase64', 'aeskey', 'privatekey', 'seed', 'seedphrase',
  'mnemonic', 'password', 'secret',
]);
export function containsKeyMaterial(value: unknown, depth = 0): boolean {
  if (depth > 12 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => containsKeyMaterial(v, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(
    ([k, v]) =>
      KEY_FIELDS.has(k.toLowerCase().replace(/[^a-z0-9]/g, '')) ||
      containsKeyMaterial(v, depth + 1),
  );
}

export function buildShardMap(
  manifest: Record<string, unknown>,
  states: ShardStateName[],
  exportedAt: string,
): ShardMap {
  if (containsKeyMaterial(manifest)) {
    throw new Error('Refusing to export a shard map containing key material.');
  }
  if (
    !Array.isArray(states) || states.length !== 10 ||
    !states.every((s) => s === 'alive' || s === 'lost' || s === 'corrupt')
  ) {
    throw new Error('Shard map must list exactly 10 node states.');
  }
  return {
    format: 'verishard-shard-map',
    version: 1,
    exportedAt,
    note:
      'Shard map only: manifest + node states. It contains no encryption ' +
      'key and no shard bytes, so it cannot by itself recover the file.',
    manifest,
    states: [...states],
  };
}

export function parseShardMap(text: string): ShardMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Shard map is not valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Not a Verishard shard map (format/version mismatch).');
  }
  const obj = parsed as Partial<ShardMap>;
  if (obj.format !== 'verishard-shard-map' || obj.version !== 1) {
    throw new Error('Not a Verishard shard map (format/version mismatch).');
  }
  if (!obj.manifest || typeof obj.manifest !== 'object' || Array.isArray(obj.manifest)) {
    throw new Error('Shard map has no manifest.');
  }
  if (typeof obj.exportedAt !== 'string' || obj.exportedAt.length > 64) {
    throw new Error('Shard map has no valid export time.');
  }
  const manifest = obj.manifest as Record<string, unknown>;
  if (containsKeyMaterial(manifest)) {
    throw new Error('Shard map contains key material; refusing to import it.');
  }
  const hashes = manifest.shardSha256;
  if (
    !Array.isArray(hashes) || hashes.length !== 10 ||
    !hashes.every((h) => typeof h === 'string' && /^[0-9a-f]{64}$/i.test(h))
  ) {
    throw new Error('Shard map manifest must list exactly 10 SHA-256 shard hashes.');
  }
  for (const field of ['originalLength', 'shardSize'] as const) {
    const v = manifest[field];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
      throw new Error(`Shard map manifest field ${field} is invalid.`);
    }
  }
  if (manifest.fileName !== undefined && typeof manifest.fileName !== 'string') {
    throw new Error('Shard map manifest file name is invalid.');
  }
  if (
    !Array.isArray(obj.states) ||
    obj.states.length !== 10 ||
    !obj.states.every((s) => s === 'alive' || s === 'lost' || s === 'corrupt')
  ) {
    throw new Error('Shard map must list exactly 10 node states.');
  }
  return obj as ShardMap;
}

// ------------------------------------------------- v7 control-room math
export interface ControlInput {
  states: ShardStateName[];
  /** null until a real file is encoded. */
  shardSize: number | null;
  originalLength: number;
  attempts: { ok: boolean }[];
  compressionFiles: number;
  reportBuilt: boolean;
}

export interface ControlState {
  usable: number;
  lost: number;
  corrupt: number;
  /** usable - 6: how many more shards can die before recovery fails. */
  margin: number;
  status: 'idle' | 'running' | 'at-risk' | 'stopped';
  /** 0..100, null before encode. 60 pts recoverable + 40 pts margin. */
  readinessScore: number | null;
  usableStoredBytes: number | null;
  unavailableBytes: number | null;
  totalStoredBytes: number | null;
  attemptsTotal: number;
  attemptsPassed: number;
  lastAttemptOk: boolean | null;
  alarm: string | null;
}

/**
 * Dairy-dashboard style derived state: one pure function so a node
 * kill/corrupt updates metrics, map, process list, graph, score and
 * storage from exactly the same numbers. No invented values: before a
 * file is encoded, byte figures are null and status is idle.
 */
export function computeControlState(input: ControlInput): ControlState {
  const states = (Array.isArray(input.states) ? input.states : []).slice(0, 10);
  const usable = states.filter((s) => s === 'alive').length;
  const lost = states.filter((s) => s === 'lost').length;
  const corrupt = states.filter((s) => s === 'corrupt').length;
  const margin = usable - 6;
  const shardSize =
    input.shardSize !== null && Number.isFinite(input.shardSize) && input.shardSize > 0
      ? input.shardSize
      : null;
  const encoded = shardSize !== null;
  const status: ControlState['status'] = !encoded
    ? 'idle'
    : usable < 6
      ? 'stopped'
      : usable === 6
        ? 'at-risk'
        : 'running';
  const readinessScore = !encoded
    ? null
    : usable < 6
      ? Math.round((usable / 6) * 60)
      : 60 + Math.round((margin / 4) * 40);
  return {
    usable,
    lost,
    corrupt,
    margin,
    status,
    readinessScore,
    usableStoredBytes: encoded ? usable * (shardSize as number) : null,
    unavailableBytes: encoded ? (10 - usable) * (shardSize as number) : null,
    totalStoredBytes: encoded ? 10 * (shardSize as number) : null,
    attemptsTotal: input.attempts.length,
    attemptsPassed: input.attempts.filter((a) => a.ok).length,
    lastAttemptOk:
      input.attempts.length === 0
        ? null
        : (input.attempts[input.attempts.length - 1]?.ok ?? null),
    alarm:
      encoded && usable < 6
        ? `Recovery impossible: ${usable} of 10 shards usable, 6 required. File on hold — restore ${6 - usable} node(s).`
        : encoded && usable === 6
          ? 'At the limit: exactly 6 shards usable. One more loss and recovery fails.'
          : null,
  };
}
