// ─── One day in figures ───
// Everything is a share of what the account was worth when the day began, after
// all fees and payments. No amounts of money: a report is often shown to others.

import type { TradeMode } from '../config/settings.ts';
import type { OrderSide, Position, TradeRecord } from '../trading/types.ts';

export interface ReportTrade {
  symbol: string;
  side: OrderSide;
  leverage: number;
  entryPrice: number;
  exitPrice: number;
  openedAt: number;
  closedAt: number;
  share: number;
  /** 0.004: the price went 0.4% the way the trade had expected. */
  move: number;
  why: string | undefined;
  review: string | undefined;
  closed: string | undefined;
}

export interface DayReport {
  /** '2026-12-26', by the clock of this computer. */
  day: string;
  mode: TradeMode;
  from: number;
  /** Midnight, or now when the day is not over. */
  until: number;
  midnight: number;
  trades: ReportTrade[];
  result: number;
  won: number;
  averageWin: number | null;
  averageLoss: number | null;
  best: ReportTrade | null;
  worst: ReportTrade | null;
  /** Where the result stood after every finished trade. */
  curve: Array<{ at: number; total: number }>;
  highest: number;
  lowest: number;
  /** Open when the day ended: what they had won or lost is not counted. */
  stillOpen: number;
}

/** The day of a moment, by the clock of this computer. */
export function dayOf(at: number): string {
  const d = new Date(at);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** From midnight to midnight; null when there is no such day. The clock can change in between. */
export function boundsOf(day: string): { from: number; midnight: number } | null {
  const [, y, m, d] = (/^(\d{4})-(\d\d)-(\d\d)$/.exec(day) ?? []).map(Number);
  if (!y || !m || !d) return null;
  const from = new Date(y, m - 1, d).getTime();
  return dayOf(from) === day ? { from, midnight: new Date(y, m - 1, d + 1).getTime() } : null;
}

/** The days with finished trades, the newest first. */
export const daysOf = (closed: readonly TradeRecord[]): string[] => [...new Set(closed.map((t) => dayOf(t.closedAt)))].toSorted().toReversed();

const average = (list: number[]) => (list.length > 0 ? list.reduce((a, b) => a + b, 0) / list.length : null);

/** `worth`: of the account when the day began, in dollars. */
export function reportOf(day: string, mode: TradeMode, closed: readonly TradeRecord[], open: readonly Pick<Position, 'openedAt'>[], worth: number, now = Date.now()): DayReport | null {
  const bounds = boundsOf(day);
  if (!bounds || bounds.from > now || !(worth > 0)) return null;
  const { from, midnight } = bounds;
  const until = Math.min(midnight, now);
  const trades = closed
    .filter((t) => t.closedAt >= from && t.closedAt < midnight)
    .toSorted((a, b) => a.closedAt - b.closedAt)
    .map((t): ReportTrade => {
      const { symbol, side, leverage, entryPrice, exitPrice, openedAt, closedAt } = t;
      const move = (side === 'buy' ? 1 : -1) * (exitPrice / entryPrice - 1);
      return { symbol, side, leverage, entryPrice, exitPrice, openedAt, closedAt, share: t.pnl / worth, move, why: t.entryThesis, review: t.postReview ?? t.exitThesis, closed: t.closeReason };
    });
  let total = 0;
  const curve = trades.map(({ closedAt: at, share }) => ({ at, total: (total += share) }));
  const shares = trades.map((t) => t.share);
  const ranked = trades.toSorted((a, b) => b.share - a.share);
  return {
    day,
    mode,
    from,
    until,
    midnight,
    trades,
    result: total,
    won: shares.filter((s) => s > 0).length,
    averageWin: average(shares.filter((s) => s > 0)),
    averageLoss: average(shares.filter((s) => s < 0)),
    best: ranked[0] ?? null,
    worst: ranked.at(-1) ?? null,
    curve,
    highest: Math.max(0, ...curve.map((p) => p.total)),
    lowest: Math.min(0, ...curve.map((p) => p.total)),
    stillOpen: open.filter((t) => t.openedAt < until).length + closed.filter((t) => t.openedAt < until && t.closedAt >= until).length,
  };
}
