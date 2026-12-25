// ─── Where a trade is wrong, and what it must be able to earn ───
// The stop lies outside the usual noise of this market: one and a half of its
// average hourly swings, at least 1.5 % and at most 5 % away. The target is
// twice as far: a trade that can win no more than it can lose is not worth it.

import type { Candle } from '../data/candle-cache.ts';

const SWINGS = 1.5;
const SWING_HOURS = 14;
const NEAREST = 0.015;
/** With the borrowed money MATS allows, the exchange would close a trade only beyond this. */
export const FURTHEST = 0.05;
export const GAIN_PER_RISK = 2;
/** When the hours are not known. */
const USUAL = 0.025;

/** The average swing of the last hours, gaps included, as a fraction of the price. */
export function averageSwing(hours: readonly Candle[]): number | null {
  const last = hours.slice(-SWING_HOURS - 1);
  if (last.length <= SWING_HOURS) return null;
  const swings = last.slice(1).map((h, i) => Math.max(h.h - h.l, Math.abs(h.h - last[i]!.c), Math.abs(h.l - last[i]!.c)) / h.c);
  return swings.reduce((sum, x) => sum + x, 0) / swings.length;
}

export function firstStops(side: 'buy' | 'sell', entry: number, hours: readonly Candle[] | null): { sl: number; tp: number } {
  const swing = hours && averageSwing(hours);
  const risk = swing ? Math.min(FURTHEST, Math.max(NEAREST, SWINGS * swing)) : USUAL;
  const way = side === 'buy' ? 1 : -1;
  return { sl: entry * (1 - way * risk), tp: entry * (1 + way * GAIN_PER_RISK * risk) };
}
