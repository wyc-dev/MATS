// ─── Episode Vector Memory (In-Process Typed Float32Array Store) ───
// Attached directly to EvolutionOrchestrator — NO external vector DB daemon.
//
// Why in-process Float32Array instead of Qdrant/Milvus/pgvector:
//   - Consumer local MATS tracks 10^2–10^4 closed episodes.
//   - Exact cosine scan over 10,000 × 12 Float32Array takes < 0.5 ms with 100% recall.
//   - Zero network hop, zero daemon failure modes, and strict zero-lookahead filtering.
//   - Existing ANNIndex (ann-index.ts) remains dedicated to 384-d MiniLM thesis text.

import fs from 'node:fs';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';

export const EPISODE_FEATURE_DIM = 12;

export const EPISODE_FEATURE_NAMES: readonly string[] = Object.freeze([
  'momentum5m',
  'momentum15m',
  'momentum4h',
  'momentum24h',
  'volatility',
  'fundingRate',
  'orderBookImbalance',
  'rangePosition',
  'atrPct',
  'conviction',
  'hourSin',
  'hourCos',
]);

export interface EpisodeFeatureInput {
  momentum5m?: number;
  momentum15m?: number;
  momentum4h?: number;
  momentum24h?: number;
  volatility?: number;
  fundingRate?: number;
  orderBookImbalance?: number;
  rangePosition?: number;
  atrPct?: number;
  conviction?: number;
  timestampMs?: number;
}

export interface EpisodeRecord {
  id: string;
  timestamp: number;
  symbol: string;
  side: 'buy' | 'sell';
  regime: string;
  vector: number[];
  netReturnBps: number;
  holdMinutes: number;
  exitReason: string;
  genomeVersion: number;
  tags?: string[];
}

export interface EpisodeQueryOptions {
  /** Hard zero-lookahead cutoff: only episodes with timestamp < queryTimestamp match. */
  queryTimestamp: number;
  topK?: number;
  side?: 'buy' | 'sell';
  regime?: string;
  symbol?: string;
  minSimilarity?: number;
  halfLifeHours?: number;
}

export interface EpisodeMatch {
  record: EpisodeRecord;
  similarity: number;
  decayWeight: number;
  score: number;
}

export interface EpisodeQuerySummary {
  matches: EpisodeMatch[];
  weightedWinRate: number | null;
  weightedMeanReturnBps: number | null;
  effectiveSampleSize: number;
}

export interface EpisodeVectorStats {
  count: number;
  dim: number;
  maxRecords: number;
  bySide: { buy: number; sell: number };
  byRegime: Record<string, number>;
  avgNetReturnBps: number | null;
  oldestTs: number | null;
  newestTs: number | null;
}

function clampFinite(value: unknown, min: number, max: number, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function l2Normalize(vec: ArrayLike<number>, dim: number): Float32Array | null {
  const out = new Float32Array(dim);
  let sumSq = 0;
  for (let i = 0; i < dim; i += 1) {
    const v = Number(vec[i] ?? 0);
    if (!Number.isFinite(v)) return null;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (!(norm > 1e-12)) return null;
  const inv = 1 / norm;
  for (let i = 0; i < dim; i += 1) {
    out[i] = out[i]! * inv;
  }
  return out;
}

/**
 * Encode market/entry features into a fixed-length L2-normalized Float32Array.
 * Sanitizes non-finite inputs to 0 and clips extreme outliers so no single
 * poisoned metric dominates cosine similarity.
 */
export function encodeEpisodeFeatures(input: EpisodeFeatureInput): Float32Array {
  const ts = typeof input.timestampMs === 'number' && Number.isFinite(input.timestampMs) && input.timestampMs > 0
    ? input.timestampMs
    : 0;
  const hour = new Date(ts).getUTCHours();
  const angle = (2 * Math.PI * hour) / 24;

  const raw: number[] = [
    clampFinite(input.momentum5m, -0.10, 0.10) * 10,
    clampFinite(input.momentum15m, -0.15, 0.15) * 6.67,
    clampFinite(input.momentum4h, -0.25, 0.25) * 4,
    clampFinite(input.momentum24h, -0.50, 0.50) * 2,
    clampFinite(input.volatility, 0, 0.20) * 5,
    clampFinite(input.fundingRate, -0.005, 0.005) * 200,
    clampFinite(input.orderBookImbalance, -1, 1),
    (clampFinite(input.rangePosition, 0, 1, 0.5) - 0.5) * 2,
    clampFinite(input.atrPct, 0, 0.20) * 5,
    clampFinite(input.conviction, 0, 1, 0.5),
    Math.sin(angle),
    Math.cos(angle),
  ];

  // Fallback keeps vector non-zero even if all inputs were empty/default
  const normalized = l2Normalize(raw, EPISODE_FEATURE_DIM);
  if (normalized) return normalized;
  const unit = new Float32Array(EPISODE_FEATURE_DIM);
  unit[EPISODE_FEATURE_DIM - 1] = 1;
  return unit;
}

interface InternalEpisode {
  record: EpisodeRecord;
  normVec: Float32Array;
}

export class EpisodeVectorMemory {
  private readonly persistPath: string;
  private readonly maxRecords: number;
  private readonly dim: number;
  private entries: InternalEpisode[] = [];
  private idIndex = new Map<string, number>();

  constructor(options?: { persistPath?: string; maxRecords?: number; dim?: number }) {
    this.persistPath = options?.persistPath ?? 'data/evolution/episode-vectors.json';
    this.maxRecords = Math.max(10, Math.floor(options?.maxRecords ?? 5_000));
    this.dim = Math.max(2, Math.floor(options?.dim ?? EPISODE_FEATURE_DIM));
  }

  size(): number {
    return this.entries.length;
  }

  getDim(): number {
    return this.dim;
  }

  add(record: EpisodeRecord): boolean {
    if (!record || typeof record.id !== 'string' || record.id.trim().length === 0) return false;
    if (record.side !== 'buy' && record.side !== 'sell') return false;
    if (!Number.isFinite(record.timestamp) || record.timestamp <= 0) return false;
    if (!Number.isFinite(record.netReturnBps)) return false;
    if (!Array.isArray(record.vector) || record.vector.length !== this.dim) return false;

    const normVec = l2Normalize(record.vector, this.dim);
    if (!normVec) return false;

    const cleanRecord: EpisodeRecord = {
      id: record.id.trim(),
      timestamp: record.timestamp,
      symbol: String(record.symbol ?? '').trim().toLowerCase(),
      side: record.side,
      regime: String(record.regime ?? 'unknown').trim().toLowerCase() || 'unknown',
      vector: Array.from(normVec),
      netReturnBps: record.netReturnBps,
      holdMinutes: Number.isFinite(record.holdMinutes) && record.holdMinutes >= 0 ? record.holdMinutes : 0,
      exitReason: String(record.exitReason ?? 'unknown').slice(0, 64),
      genomeVersion: Number.isInteger(record.genomeVersion) && record.genomeVersion >= 1 ? record.genomeVersion : 1,
      ...(Array.isArray(record.tags) ? { tags: record.tags.filter((t) => typeof t === 'string').slice(0, 12) } : {}),
    };

    const existingIdx = this.idIndex.get(cleanRecord.id);
    if (existingIdx !== undefined) {
      this.entries[existingIdx] = { record: cleanRecord, normVec };
      return true;
    }

    this.entries.push({ record: cleanRecord, normVec });
    if (this.entries.length > this.maxRecords) {
      const overflow = this.entries.length - this.maxRecords;
      this.entries.splice(0, overflow);
      this.rebuildIndex();
    } else {
      this.idIndex.set(cleanRecord.id, this.entries.length - 1);
    }
    return true;
  }

  private rebuildIndex(): void {
    this.idIndex.clear();
    for (let i = 0; i < this.entries.length; i += 1) {
      this.idIndex.set(this.entries[i]!.record.id, i);
    }
  }

  query(queryVector: ArrayLike<number>, opts: EpisodeQueryOptions): EpisodeQuerySummary {
    const empty: EpisodeQuerySummary = {
      matches: [],
      weightedWinRate: null,
      weightedMeanReturnBps: null,
      effectiveSampleSize: 0,
    };
    if (!Number.isFinite(opts.queryTimestamp) || opts.queryTimestamp <= 0) return empty;
    if (queryVector.length !== this.dim) return empty;

    const q = l2Normalize(queryVector, this.dim);
    if (!q) return empty;

    const topK = Math.max(1, Math.min(200, Math.floor(opts.topK ?? 15)));
    const minSim = Number.isFinite(opts.minSimilarity) ? (opts.minSimilarity as number) : 0.35;
    const halfLifeHours = Number.isFinite(opts.halfLifeHours) && (opts.halfLifeHours as number) > 0
      ? (opts.halfLifeHours as number)
      : 168;
    const decayConstMs = halfLifeHours * 3_600_000;
    const filterRegime = opts.regime?.trim().toLowerCase();
    const filterSymbol = opts.symbol?.trim().toLowerCase();

    const scored: EpisodeMatch[] = [];
    for (let i = 0; i < this.entries.length; i += 1) {
      const { record, normVec } = this.entries[i]!;

      // HARD ZERO-LOOKAHEAD INVARIANT: strictly earlier timestamps only.
      if (record.timestamp >= opts.queryTimestamp) continue;
      if (opts.side && record.side !== opts.side) continue;
      if (filterRegime && record.regime !== filterRegime) continue;
      if (filterSymbol && record.symbol !== filterSymbol) continue;

      let dot = 0;
      for (let d = 0; d < this.dim; d += 1) {
        dot += q[d]! * normVec[d]!;
      }
      if (dot < minSim) continue;

      const ageMs = opts.queryTimestamp - record.timestamp;
      const decayWeight = Math.exp(-ageMs / decayConstMs);
      const score = dot * decayWeight;
      scored.push({
        record: { ...record, vector: [...record.vector] },
        similarity: dot,
        decayWeight,
        score,
      });
    }

    scored.sort((a, b) => b.score - a.score || b.record.timestamp - a.record.timestamp);
    const matches = scored.slice(0, topK);
    if (matches.length === 0) return empty;

    let sumW = 0;
    let sumW2 = 0;
    let sumWin = 0;
    let sumRet = 0;
    for (const m of matches) {
      const w = m.score;
      if (!(w > 0)) continue;
      sumW += w;
      sumW2 += w * w;
      if (m.record.netReturnBps > 0) sumWin += w;
      sumRet += w * m.record.netReturnBps;
    }

    if (!(sumW > 0)) return empty;
    return {
      matches,
      weightedWinRate: sumWin / sumW,
      weightedMeanReturnBps: sumRet / sumW,
      effectiveSampleSize: sumW2 > 0 ? (sumW * sumW) / sumW2 : 0,
    };
  }

  getStats(): EpisodeVectorStats {
    const bySide = { buy: 0, sell: 0 };
    const byRegime: Record<string, number> = {};
    let retSum = 0;
    let oldestTs: number | null = null;
    let newestTs: number | null = null;

    for (const { record } of this.entries) {
      bySide[record.side] += 1;
      byRegime[record.regime] = (byRegime[record.regime] ?? 0) + 1;
      retSum += record.netReturnBps;
      if (oldestTs === null || record.timestamp < oldestTs) oldestTs = record.timestamp;
      if (newestTs === null || record.timestamp > newestTs) newestTs = record.timestamp;
    }

    return {
      count: this.entries.length,
      dim: this.dim,
      maxRecords: this.maxRecords,
      bySide,
      byRegime,
      avgNetReturnBps: this.entries.length > 0 ? retSum / this.entries.length : null,
      oldestTs,
      newestTs,
    };
  }

  save(): void {
    try {
      const payload = {
        version: 1,
        dim: this.dim,
        savedAt: Date.now(),
        records: this.entries.map((e) => e.record),
      };
      atomicWriteFileSafe(this.persistPath, JSON.stringify(payload));
    } catch {
      // Non-fatal in read-only environments
    }
  }

  load(): number {
    try {
      if (!fs.existsSync(this.persistPath)) return 0;
      const parsed = JSON.parse(fs.readFileSync(this.persistPath, 'utf-8')) as {
        dim?: unknown;
        records?: unknown;
      };
      if (parsed.dim !== undefined && parsed.dim !== this.dim) return 0;
      if (!Array.isArray(parsed.records)) return 0;
      this.entries = [];
      this.idIndex.clear();
      let loaded = 0;
      for (const raw of parsed.records) {
        if (this.add(raw as EpisodeRecord)) loaded += 1;
      }
      return loaded;
    } catch {
      return 0;
    }
  }
}
