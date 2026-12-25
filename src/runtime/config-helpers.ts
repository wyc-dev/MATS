// ─── Runtime Config & Pure Side/Time Helpers ───
// Extracted from src/index.ts to keep the main orchestrator concise and testable.

import { createLLPPConfig } from '../analysis/light-loss-protection.ts';

export function isSellSide(side: unknown): boolean {
  return ['sell', 'short'].includes(String(side ?? '').toLowerCase());
}

export function isBuySide(side: unknown): boolean {
  return ['buy', 'long'].includes(String(side ?? '').toLowerCase());
}

/** Daily PnL series structure (used by PNL dashboard & API). */
export interface PnlSeries {
  points: Array<{ t: number; cum: number }>;
  total: number;
  trades: number;
  wins: number;
  list: Array<Record<string, unknown>>;
}

export function parseBlockBool(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v.trim() === '') return def;
  const s = v.trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return def;
}

export function parseLockBoolEnv(v: string | undefined, def: boolean): boolean {
  return parseBlockBool(v, def);
}

export function parseLockNumEnv(v: string | undefined, def: number): number {
  if (v === undefined || v.trim() === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

export const klineBlockConfig = { enabled: parseBlockBool(process.env['KLINE_BLOCK_ENABLED'], true) } as const;
export const sellAlertConfig = { enabled: parseBlockBool(process.env['SELL_ALERT_ENABLED'], true) } as const;
export const dataQualityConfig = { enabled: parseBlockBool(process.env['DATA_QUALITY_BLOCK_ENABLED'], true) } as const;
export const localSltpWatchConfig = { enabled: parseBlockBool(process.env['LOCAL_SLT_WATCH'], true) } as const;
export const chartConvictionConfig = { enabled: parseBlockBool(process.env['CHART_AWARE_CONVICTION'], true) } as const;
export const llmCalibrationConfig = { enabled: parseBlockBool(process.env['LLM_CONVICTION_CALIBRATION'], true) } as const;
export const llmDirectionConfig = { enabled: parseBlockBool(process.env['LLM_DIRECTION_VERIFIER'], false) } as const;
export const evFilterConfig = { enabled: parseBlockBool(process.env['EV_FILTER'], true) } as const;

export const OLR_HARD_FLOOR = (() => {
  const v = Number(process.env['OLR_HARD_FLOOR'] ?? '0.30');
  return Number.isFinite(v) && v > 0 && v < 1 ? v : 0.30;
})();

export const breakoutGateConfig = { enabled: parseBlockBool(process.env['BREAKOUT_CONFIRMATION'], true) } as const;
export const fpGateConfig = { enabled: parseBlockBool(process.env['FP_GATE_MULTIPLIER'], false) } as const;
export const momentumOlrConflictConfig = { enabled: parseBlockBool(process.env['MOMENTUM_OLR_CONFLICT_GATE'], false) } as const;
export const closeCalibConfig = { enabled: parseBlockBool(process.env['CLOSE_DECISION_CALIBRATION'], true) } as const;

export const P9_CONSENSUS_DEFER_MARGIN_PCT = (() => {
  const raw = Number(process.env['P9_CONSENSUS_DEFER_MARGIN_PCT']);
  return Number.isFinite(raw) && raw >= 0.3 && raw <= 5 ? raw : 0.5;
})();

export const P9_HOLD_MIN_MINUTES = (() => {
  const raw = Number(process.env['P9_HOLD_MIN_MINUTES']);
  return Number.isFinite(raw) && raw >= 0 && raw <= 60 ? raw : 15;
})();

export const llppConfig = createLLPPConfig(process.env as NodeJS.ProcessEnv);
export const KLINE_CACHE_TTL_MS = 120_000;

export function catDirMentionDirection(category: string, dir: 'buy' | 'sell'): boolean {
  if (dir === 'buy') return category.includes('buy') || category.includes('long');
  return category.includes('sell') || category.includes('short');
}

export function hourOfDayFromTs(ts?: number): number {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return 0.5;
  return new Date(ts).getHours() / 23;
}

export function currentHourOfDay(): number {
  return new Date().getHours() / 23;
}

/**
 * Two rules that close a trade before its stop, its target or the AI team's own decision. They traded in the public
 * record of August and September 2026 (docs/track-record.md) and are on unless switched off.
 *
 * The first one secures a gain where trades in this market usually stop running, and lets it run on while the trend
 * goes along. The second one closes a trade that has given its gain back, or that stands near its worst price after
 * 15 minutes. Neither closes for a gain that the fees would eat (`worthSecuring`).
 */
export const exitPriceLockConfig = {
  enabled: parseLockBoolEnv(process.env['EXIT_PRICE_CLOSE_ENABLED'], true),
  minHoldMinutes: Math.max(1, Math.floor(parseLockNumEnv(process.env['EXIT_PRICE_LOCK_MIN_HOLD_MIN'], 15))),
} as const;

export const REVERSAL_POINT_EXIT = parseLockBoolEnv(process.env['REVERSAL_POINT_EXIT'], true);

export const P9_SOFTGATE_DISABLE = new Set(
  (process.env['P9_SOFTGATE_DISABLE'] ?? 'success-pattern,reversal-point,convexity,mae-pattern,cal-trust,causal,chart-aware,eq-ev')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean),
);
