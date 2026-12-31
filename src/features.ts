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
export function projectCost(
  storedBytes: number,
  originalBytes: number,
  pricePerGbMonth: number,
  years: number,
  growthPercentPerYear: number,
): CostProjection {
  const gb = 1024 * 1024 * 1024;
  const monthlyShards = (storedBytes / gb) * pricePerGbMonth;
  const monthlyPlainCopy = (originalBytes / gb) * pricePerGbMonth;
  let totalShards = 0;
  let totalPlainCopy = 0;
  const wholeYears = Math.max(1, Math.min(30, Math.floor(years) || 1));
  for (let y = 0; y < wholeYears; y++) {
    const factor = Math.pow(1 + growthPercentPerYear / 100, y);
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
  const speedPoints = Math.max(0, 30 * (1 - elapsedMs / 60000));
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
export function buildShardMap(
  manifest: Record<string, unknown>,
  states: ShardStateName[],
  exportedAt: string,
): ShardMap {
  if ('keyBase64' in manifest || 'key' in manifest) {
    throw new Error('Refusing to export a shard map containing key material.');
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
  const obj = parsed as Partial<ShardMap>;
  if (obj.format !== 'verishard-shard-map' || obj.version !== 1) {
    throw new Error('Not a Verishard shard map (format/version mismatch).');
  }
  if (!obj.manifest || typeof obj.manifest !== 'object') {
    throw new Error('Shard map has no manifest.');
  }
  const manifest = obj.manifest as Record<string, unknown>;
  if ('keyBase64' in manifest || 'key' in manifest) {
    throw new Error('Shard map contains key material; refusing to import it.');
  }
  const hashes = manifest['shardSha256'];
  if (!Array.isArray(hashes) || hashes.length !== 10) {
    throw new Error('Shard map manifest must list exactly 10 shard hashes.');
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
