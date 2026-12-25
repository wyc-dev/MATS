// ─── No buying while the price is not rising ───
//
// Refuses to buy when the last 24 closed hours went down (below `low`), or hardly moved upwards (0 to `high`) without
// a rise in the last 4 hours. Selling is not touched, and no way out of a trade is.
//
// The gains once claimed for this gate were measured with another figure (see `priceChangePct`), so they say nothing
// about it. It is a plain precaution, not a proven advantage.

import { priceChangePct } from './momentum-directional-bias.ts';

export interface Mom24GuardResult {
  blocked: boolean;
  reason: string;
}

/** Settings outside -10…0 and 0…10 fall back to -0.5 and +0.5; figures that cannot be true refuse nothing. */
export function shouldBlockMom24(input: {
  mom24Pct: number | null;
  side: 'buy' | 'sell';
  low: number;
  high: number;
  /** v2.0.887-MOM24_4H_BYPASS: 4h 動量（時間框一致——4h breakout 初期,24h 滯後） */
  m4hPct?: number | null;
}): Mom24GuardResult {
  const side = input.side;
  if (side !== 'buy') {
    return { blocked: false, reason: 'SELL 唔 apply' };
  }
  const mom = input.mom24Pct;
  if (mom === null || !Number.isFinite(mom) || Math.abs(mom) > 100) {
    return { blocked: false, reason: 'mom24 數據缺失/無效——保守放行(冷啟動/污染)' };
  }
  const low = validateLow(input.low);
  const high = validateHigh(input.high);
  if (mom < low) {
    return { blocked: true, reason: `the price fell in the last 24 hours (${mom.toFixed(2)}%, limit ${low}%)` };
  }
  if (mom >= 0 && mom < high) {
    // v2.0.887-MOM24_4H_BYPASS（主神「BTC 24h 冇單——mom24-guard 鎖死 breakout 初期」）:
    // mom24∈[0,high) 但 4h≥0.5% = 4h breakout 初期（24h window 滯後, 唔係「由正轉弱」）→
    // 放行交返 gate 鏈（conviction/combo/confidence 自己判——唔可以一刀切連坐）。
    // env: MOM24_4H_BYPASS=false 回滾。
    const m4 = input.m4hPct;
    // v2.0.887-attack-fix (B1): m4h sanity——|m4h|≤100 先可以 bypass(1e308 垃圾極值唔可以濫用,
    // 同 mom24 |mom|>100 防禦一致);污染值 → 唔 bypass → 照 block(保守)
    const m4ok = typeof m4 === 'number' && Number.isFinite(m4) && Math.abs(m4) <= 100;
    if (process.env['MOM24_4H_BYPASS'] !== 'false' && m4ok && m4 >= 0.5) {
      return { blocked: false, reason: `mom24=${mom.toFixed(2)}% ∈ [0,${high}%) 但 m4h=${m4.toFixed(2)}%≥0.5(4h breakout)——時間框一致放行(MOM24_4H_BYPASS)` };
    }
    return { blocked: true, reason: `the price hardly rose in the last 24 hours (${mom.toFixed(2)}%, at least ${high}%)` };
  }
  if (mom < 0) {
    return { blocked: false, reason: `mom24=${mom.toFixed(2)}% ∈ [${low}, 0)——放行` };
  }
  return { blocked: false, reason: `mom24=${mom.toFixed(2)}% ≥ ${high}%——順勢——放行` };
}

/** What the price did in the last 24 closed hours, in percent. The hour that is still running does not count. */
export function computeMom24PctFromCandles(
  candles: Array<{ t: number; c: number } | null | undefined> | null | undefined,
  nowMs?: number,
): number | null {
  if (!Array.isArray(candles)) return null;
  const now = Number.isFinite(nowMs) && (nowMs ?? 0) > 0 ? nowMs! : Date.now();
  const HOUR_MS = 3_600_000;
  const closed: number[] = [];
  for (const c of candles) {
    if (!c || typeof c !== 'object') continue;
    const t = c.t;
    const v = c.c;
    // Symbol/BigInt/object/非 finite → skip（Number(Symbol) 會 throw）
    if (typeof t !== 'number' || typeof v !== 'number' || !Number.isFinite(t) || !Number.isFinite(v) || v <= 0) continue;
    if (t + HOUR_MS > now) continue; // in-progress 燭——剔 (look-ahead 防線)
    closed.push(v);
  }
  // 24 hours lie between 25 closes.
  if (closed.length < 25) return null;
  return priceChangePct(closed.slice(-25));
}

/**
 * env 解析 + validate（ATTACK-HARDENING）:
 *   low  合法 band [-10, 0]  → 接受; 超出 band / NaN / Infinity → 預設 −0.5
 *   high 合法 band [0, 10]   → 接受; 超出 band / NaN / Infinity → 預設 +0.5
 *   ——垃圾 env 產同驗證完全一致嘅行為（污染唔可以改寫 gate）。合法後必 low ≤ high。
 */
export function mom24EnvThresholds(
  lowRaw: string | number | null | undefined,
  highRaw: string | number | null | undefined,
): { low: number; high: number } {
  /** safe number 解析——Symbol/BigInt/object/非 finite → null（Number(Symbol) 會 throw） */
  function safeNum(v: unknown): number | null {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string') {
      const s = v.trim();
      if (s === '') return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
    return null; // Symbol/BigInt/object/array/boolean
  }

  const parse = (v: unknown, fallback: number): number => safeNum(v) ?? fallback;
  return { low: validateLow(parse(lowRaw, -0.5)), high: validateHigh(parse(highRaw, 0.5)) };
}

function validateLow(v: number): number {
  if (!Number.isFinite(v)) return -0.5;
  return v >= -10 && v <= 0 ? v : -0.5;
}

function validateHigh(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return v >= 0 && v <= 10 ? v : 0.5;
}

/**
 * BUY 追升尾 guard（v2.0.873-P9-chase-tail——scripts/31-mom24-last1-grid.ts, 主神 2026-08-31）:
 *   24h 強勢（mom24 ≥ 1.0%）但最後已 close 1h 已轉跌（last1 < 0）= 追升尾 =
 *   「強動量但開倉嗰刻已轉頭」——mom24-guard 未覆蓋（佢只 cover mom24<0.5）。
 *   SKHX mom24=+0.95% / BNB +1.23% 兩筆大蝕單正正嚟自呢個區（831 §6.1 已知限制）。
 *
 * 驗證（305 單, 零 look-ahead）: n=21 avg −2.58%（中位 −1.68%）→ block Δ+54.2%; 兩半
 *   期1 −1.19%(+10.7%) / 期2 −3.63%(+43.5%)（兩半都正）; 剔 outlier 21/21; 敏感性
 *   mom24≥0.5(+22.7)/≥1.5(+40.6)/last1<−0.1(+25.7) 全正（非孤立 peak）; 分 symbol 5/7
 *   負（SKHX +3.64% n=4 例外——誤傷 ~15pp vs 全組 +54.2pp, 期望值仍大正）。
 *   SELL 鏡像唔實作（n=4 樣本太少——T1 已否決, 誠實記錄）。
 *
 * 同 mom24-guard 零重疊: guard cover mom24<−0.5 ∪ [0,0.5); 本函數 cover mom24≥1.0
 *   —中間 0.5-1.0 不動（表證 avg +1.37% 正, 唔應該 block）。
 *
 * ATTACK-HARDENING: mom24/last1 垃圾（Symbol/NaN/Infinity/|值|>100）→ keep（中性）;
 *   threshold 垃圾 → 預設（band validate）; side 非 'buy' → keep。
 */
export function shouldBlockChaseTail(input: {
  mom24Pct: number | null;
  last1Pct: number | null;
  side: 'buy' | 'sell';
  thresholdMom24?: number; // 預設 1.0
  thresholdLast1?: number;  // 預設 0
}): Mom24GuardResult {
  if (input.side !== 'buy') {
    return { blocked: false, reason: 'SELL 唔 apply（鏡像 n=4 樣本太少——T1 已否決）' };
  }
  const mom = input.mom24Pct;
  const last1 = input.last1Pct;
  if (mom === null || last1 === null || !Number.isFinite(mom) || !Number.isFinite(last1)
    || Math.abs(mom) > 100 || Math.abs(last1) > 100) {
    return { blocked: false, reason: 'mom24/last1 數據缺失/無效——保守放行' };
  }
  const thMom = validateTh(input.thresholdMom24, 1.0, 0.5, 10);
  const thLast = validateTh(input.thresholdLast1, 0, -2, 0);
  if (mom >= thMom && last1 < thLast) {
    return { blocked: true, reason: `the price rose ${mom.toFixed(2)}% in 24 hours but fell ${last1.toFixed(2)}% in the last one` };
  }
  return { blocked: false, reason: 'mom24/last1 組合非追升尾——放行' };
}

/** band validate——超出範圍／垃圾 → 預設（唔可以改寫 zone） */
function validateTh(v: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v >= min && v <= max ? v : fallback;
}
