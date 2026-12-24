// ─── Research & Acceptance Gates ───
// Ported from app.mats.trading:
//   - enter-app/src/lib/quant/stats.ts
//   - prompt-eval/src/lib/backtest/gates.ts
//   - prompt-eval/src/lib/strategy-evolution/acceptance.ts
//
// Pure, deterministic offline statistics for deciding whether a strategy or
// parameter change actually clears statistical bars before default/live use.

const ERFC_COF = [
  -1.3026537197817094, 6.4196979235649026e-1, 1.9476473204185836e-2, -9.561514786808631e-3, -9.46595344482036e-4, 3.66839497852761e-4,
  4.2523324806907e-5, -2.0278578112534e-5, -1.624290004647e-6, 1.30365583558e-6, 1.5626441722e-8, -8.5238095915e-8, 6.529054439e-9,
  5.059343495e-9, -9.91364156e-10, -2.27365122e-10, 9.6467911e-11, 2.394038e-12, -6.886027e-12, 8.94487e-13, 3.13092e-13, -1.12708e-13,
  3.81e-16, 7.106e-15, -1.523e-15, -9.4e-17, 1.21e-16, -2.8e-17,
] as const;

function erfcNonNegative(z: number): number {
  const t = 2 / (2 + z);
  const ty = 4 * t - 2;
  let d = 0;
  let dd = 0;
  for (let j = ERFC_COF.length - 1; j > 0; j -= 1) {
    const tmp = d;
    d = ty * d - dd + ERFC_COF[j]!;
    dd = tmp;
  }
  return t * Math.exp(-z * z + 0.5 * (ERFC_COF[0] + ty * d) - dd);
}

export function erfc(x: number): number {
  return x >= 0 ? erfcNonNegative(x) : 2 - erfcNonNegative(-x);
}

/** Standard normal CDF. */
export function normalCdf(x: number): number {
  return 0.5 * erfc(-x / Math.SQRT2);
}

const ACKLAM_A = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239] as const;
const ACKLAM_B = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1] as const;
const ACKLAM_C = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783] as const;
const ACKLAM_D = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416] as const;

/** Standard normal inverse CDF (Acklam approximation + one Halley refinement). */
export function normalInv(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError('QUANT_PROBABILITY_OUT_OF_RANGE');
  const low = 0.02425;
  let x: number;
  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5]) /
      ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
  } else if (p <= 1 - low) {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((ACKLAM_A[0] * r + ACKLAM_A[1]) * r + ACKLAM_A[2]) * r + ACKLAM_A[3]) * r + ACKLAM_A[4]) * r + ACKLAM_A[5]) * q) /
      (((((ACKLAM_B[0] * r + ACKLAM_B[1]) * r + ACKLAM_B[2]) * r + ACKLAM_B[3]) * r + ACKLAM_B[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5]) /
      ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
  }
  const e = normalCdf(x) - p;
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
  return x - u / (1 + (x * u) / 2);
}

export interface Moments {
  readonly n: number;
  readonly mean: number;
  readonly std: number;
  readonly skew: number;
  /** Non-excess kurtosis (3 for Gaussian). */
  readonly kurtosis: number;
}

export function moments(values: readonly number[]): Moments {
  const n = values.length;
  if (n === 0) return { n: 0, mean: Number.NaN, std: Number.NaN, skew: Number.NaN, kurtosis: Number.NaN };
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / n;
  let m2 = 0;
  let m3 = 0;
  let m4 = 0;
  for (const v of values) {
    const d = v - mean;
    const d2 = d * d;
    m2 += d2;
    m3 += d2 * d;
    m4 += d2 * d2;
  }
  const std = n > 1 ? Math.sqrt(m2 / (n - 1)) : Number.NaN;
  const p2 = m2 / n;
  return {
    n,
    mean,
    std,
    skew: p2 > 0 ? m3 / n / p2 ** 1.5 : 0,
    kurtosis: p2 > 0 ? m4 / n / (p2 * p2) : 3,
  };
}

/** Seeded Mulberry32 PRNG returning floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Benjamini–Hochberg step-up FDR control at level `q`. */
export function benjaminiHochberg(pValues: readonly number[], q: number): { rejected: boolean[]; adjusted: number[] } {
  const m = pValues.length;
  if (m === 0) return { rejected: [], adjusted: [] };
  const order = pValues.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let largest = -1;
  order.forEach(([p], rank) => {
    if (p <= ((rank + 1) / m) * q) largest = rank;
  });
  const rejected = new Array<boolean>(m).fill(false);
  const adjusted = new Array<number>(m).fill(1);
  let running = 1;
  for (let rank = m - 1; rank >= 0; rank -= 1) {
    const [p, index] = order[rank]!;
    running = Math.min(running, (p * m) / (rank + 1));
    adjusted[index] = Math.min(1, running);
    if (rank <= largest) rejected[index] = true;
  }
  return { rejected, adjusted };
}

const EULER_GAMMA = 0.5772156649015329;

export function expectedMaxSharpe(trials: number, variance: number): number {
  const n = Math.max(2, trials);
  const spread = Math.sqrt(Math.max(0, variance));
  if (spread === 0) return 0;
  return spread * ((1 - EULER_GAMMA) * normalInv(1 - 1 / n) + EULER_GAMMA * normalInv(1 - 1 / (n * Math.E)));
}

export function probabilisticSharpe(input: {
  readonly sharpe: number;
  readonly observations: number;
  readonly skew: number;
  readonly kurtosis: number;
  readonly benchmark: number;
}): number {
  const { sharpe, observations, skew, kurtosis, benchmark } = input;
  const denominator = Math.sqrt(Math.max(1e-12, 1 - skew * sharpe + ((kurtosis - 1) / 4) * sharpe * sharpe));
  return normalCdf(((sharpe - benchmark) * Math.sqrt(observations - 1)) / denominator);
}

export interface DeflatedSharpe {
  readonly sharpe: number;
  readonly benchmark: number;
  readonly deflated: number;
  readonly observations: number;
}

/** Deflated Sharpe Ratio (Bailey & López de Prado, 2014). Returns null under minObservations or zero spread. */
export function deflatedSharpe(input: {
  readonly returns: readonly number[];
  readonly trials: number;
  readonly sharpeVariance: number;
  readonly minObservations?: number;
}): DeflatedSharpe | null {
  const m = moments(input.returns);
  if (m.n < (input.minObservations ?? 30) || !(m.std > 0)) return null;
  const sharpe = m.mean / m.std;
  const benchmark = expectedMaxSharpe(input.trials, input.sharpeVariance);
  return {
    sharpe,
    benchmark,
    observations: m.n,
    deflated: probabilisticSharpe({ sharpe, observations: m.n, skew: m.skew, kurtosis: m.kurtosis, benchmark }),
  };
}

export interface ResearchGateThresholds {
  readonly minTrades: number;
  readonly falseDiscoveryRate: number;
  readonly deflatedSharpeMin: number;
  readonly costMultiple: number;
  readonly permutations: number;
  readonly blockHours: number;
  readonly seed: number;
}

export const RESEARCH_GATES: ResearchGateThresholds = Object.freeze({
  minTrades: 30,
  falseDiscoveryRate: 0.05,
  deflatedSharpeMin: 0.95,
  costMultiple: 2,
  permutations: 2_000,
  blockHours: 24,
  seed: 20_261_125,
});

export interface ExposureSegment {
  readonly exposure: readonly number[];
  readonly returns: readonly number[];
}

export function timingStatistic(segments: readonly ExposureSegment[]): number {
  let n = 0;
  let sum = 0;
  let squares = 0;
  for (const { exposure, returns } of segments) {
    if (exposure.length !== returns.length) throw new RangeError('BACKTEST_SEGMENT_LENGTH');
    for (let i = 0; i < exposure.length; i += 1) {
      const x = exposure[i]! * returns[i]!;
      n += 1;
      sum += x;
      squares += x * x;
    }
  }
  if (n < 2) return 0;
  const mean = sum / n;
  const variance = (squares - n * mean * mean) / (n - 1);
  return variance > 1e-30 ? mean / Math.sqrt(variance) : 0;
}

/** Seeded block permutation test on pooled hourly exposure * return Sharpe. */
export function blockPermutationTest(
  segments: readonly ExposureSegment[],
  options: { readonly blockLength: number; readonly permutations: number; readonly seed: number },
): { readonly statistic: number; readonly pValue: number; readonly permutations: number } {
  for (const segment of segments) {
    if (segment.exposure.length !== segment.returns.length) throw new RangeError('BACKTEST_SEGMENT_LENGTH');
  }
  const statistic = timingStatistic(segments);
  const active = segments.some(({ exposure }) => exposure.some((e) => e !== 0));
  if (!active) return { statistic: 0, pValue: 1, permutations: options.permutations };
  const random = mulberry32(options.seed);
  const L = options.blockLength;
  const orders = segments.map(({ exposure }) => Array.from({ length: Math.ceil(exposure.length / L) }, (_, i) => i));
  const tolerance = 1e-12 * Math.max(1, Math.abs(statistic));
  let hits = 0;
  for (let k = 0; k < options.permutations; k += 1) {
    let n = 0;
    let sum = 0;
    let squares = 0;
    segments.forEach(({ exposure, returns }, s) => {
      const order = orders[s]!;
      for (let i = order.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        const swap = order[i]!;
        order[i] = order[j]!;
        order[j] = swap;
      }
      let t = 0;
      for (const block of order) {
        const end = Math.min(exposure.length, block * L + L);
        for (let e = block * L; e < end && t < returns.length; e += 1, t += 1) {
          const x = exposure[e]! * returns[t]!;
          sum += x;
          squares += x * x;
        }
      }
      n += t;
    });
    const mean = n > 0 ? sum / n : 0;
    const variance = n > 1 ? (squares - n * mean * mean) / (n - 1) : 0;
    const shuffled = variance > 1e-30 ? mean / Math.sqrt(variance) : 0;
    if (shuffled >= statistic - tolerance) hits += 1;
  }
  return { statistic, pValue: (hits + 1) / (options.permutations + 1), permutations: options.permutations };
}

export interface GateVenueInput {
  readonly venue: string;
  readonly trades: number;
  readonly expectancyPct: number | null;
  readonly expectancyUsd: number | null;
  readonly tradeReturnsPct: readonly number[];
  readonly timing: { readonly statistic: number; readonly pValue: number };
  readonly doubleCosts: { readonly trades: number; readonly expectancyPct: number | null; readonly expectancyUsd: number | null };
}

export interface GateCandidate {
  readonly id: string;
  readonly trials: number;
  readonly sharpeVariance: number;
  readonly venues: readonly GateVenueInput[];
}

export interface VenueGates {
  readonly venue: string;
  readonly outOfSample: boolean;
  readonly pValue: number;
  readonly adjustedPValue: number;
  readonly discovery: boolean;
  readonly deflatedSharpe: number | null;
  readonly sharpePerTrade: number | null;
  readonly sharpeBenchmark: number | null;
  readonly doubleCosts: boolean;
  readonly passes: boolean;
}

export interface CandidateGates {
  readonly id: string;
  readonly venues: readonly VenueGates[];
  readonly passes: boolean;
  readonly failed: readonly string[];
}

export const GATE_NAMES = ['out of sample', 'timing (permutation, BH)', 'deflated Sharpe', 'twice the costs'] as const;

const makesMoney = (record: { trades: number; expectancyPct: number | null; expectancyUsd: number | null }, minTrades: number): boolean =>
  record.trades >= minTrades && (record.expectancyPct ?? 0) > 0 && (record.expectancyUsd ?? 0) > 0;

/** Apply all 4 research gates jointly with BH FDR across candidates and prior p-values. */
export function applyResearchGates(
  candidates: readonly GateCandidate[],
  thresholds: ResearchGateThresholds = RESEARCH_GATES,
  options: { readonly priorPValues?: readonly number[] } = {},
): CandidateGates[] {
  const flat = candidates.flatMap((candidate, c) => candidate.venues.map((venue, v) => ({ c, v, p: venue.timing.pValue })));
  const correction = benjaminiHochberg(
    [...flat.map((entry) => entry.p), ...(options.priorPValues ?? [])],
    thresholds.falseDiscoveryRate,
  );
  const position = new Map(flat.map((entry, i) => [`${entry.c}:${entry.v}`, i]));
  return candidates.map((candidate, c) => {
    const venues = candidate.venues.map((venue, v): VenueGates => {
      const i = position.get(`${c}:${v}`)!;
      const dsr = deflatedSharpe({
        returns: venue.tradeReturnsPct,
        trials: candidate.trials,
        sharpeVariance: candidate.sharpeVariance,
        minObservations: thresholds.minTrades,
      });
      const outOfSample = makesMoney(venue, thresholds.minTrades);
      const discovery = correction.rejected[i] ?? false;
      const deflatedPass = dsr !== null && dsr.deflated >= thresholds.deflatedSharpeMin;
      const doubleCosts = makesMoney(venue.doubleCosts, thresholds.minTrades);
      return {
        venue: venue.venue,
        outOfSample,
        pValue: venue.timing.pValue,
        adjustedPValue: correction.adjusted[i] ?? 1,
        discovery,
        deflatedSharpe: dsr?.deflated ?? null,
        sharpePerTrade: dsr?.sharpe ?? null,
        sharpeBenchmark: dsr?.benchmark ?? null,
        doubleCosts,
        passes: outOfSample && discovery && deflatedPass && doubleCosts,
      };
    });
    const failedOn = (pass: (gate: VenueGates) => boolean) => venues.length === 0 || venues.some((gate) => !pass(gate));
    const failed = [
      failedOn((g) => g.outOfSample) ? GATE_NAMES[0] : null,
      failedOn((g) => g.discovery) ? GATE_NAMES[1] : null,
      failedOn((g) => g.deflatedSharpe !== null && g.deflatedSharpe >= thresholds.deflatedSharpeMin) ? GATE_NAMES[2] : null,
      failedOn((g) => g.doubleCosts) ? GATE_NAMES[3] : null,
    ].filter((name): name is (typeof GATE_NAMES)[number] => name !== null);
    return { id: candidate.id, venues, passes: venues.length > 0 && venues.every((gate) => gate.passes), failed };
  });
}

export interface WeeklyRecord {
  readonly weeks: number;
  readonly meanPct: number;
  readonly t: number;
}

export interface HalfYearProofResult extends WeeklyRecord {
  readonly accepted: boolean;
  readonly reason: 'passed' | 'insufficient_weeks' | 'non_finite' | 'below_min_t';
}

/** Weekly t-stat summary (matching prompt-eval strategy-evolution/acceptance.ts). */
export function weeklyRecord(differences: readonly number[]): WeeklyRecord {
  const weeks = differences.length;
  if (weeks < 2 || !differences.every(Number.isFinite)) return { weeks, meanPct: 0, t: 0 };
  const meanPct = differences.reduce((sum, value) => sum + value, 0) / weeks;
  const deviation = Math.sqrt(differences.reduce((sum, value) => sum + (value - meanPct) ** 2, 0) / (weeks - 1));
  return { weeks, meanPct, t: deviation > 1e-9 ? meanPct / (deviation / Math.sqrt(weeks)) : 0 };
}

/** Half-year proof gate: requires at least `minWeeks` (default 20) finite weekly gains and weekly t >= `minWeeklyT` (default 3). */
export function evaluateHalfYearProof(input: {
  readonly weeklyGains: readonly number[];
  readonly minWeeks?: number;
  readonly minWeeklyT?: number;
}): HalfYearProofResult {
  const minWeeks = input.minWeeks ?? 20;
  const minWeeklyT = input.minWeeklyT ?? 3;
  const gains = input.weeklyGains;
  if (!gains.every(Number.isFinite)) {
    return { accepted: false, weeks: gains.length, meanPct: 0, t: 0, reason: 'non_finite' };
  }
  const record = weeklyRecord(gains);
  if (record.weeks < minWeeks) {
    return { accepted: false, ...record, reason: 'insufficient_weeks' };
  }
  if (record.t < minWeeklyT) {
    return { accepted: false, ...record, reason: 'below_min_t' };
  }
  return { accepted: true, ...record, reason: 'passed' };
}
