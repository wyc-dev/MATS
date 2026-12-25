// ─── The slow way: go with the long trend ───
// Once a week each market gets three questions: is it higher than a month, a
// quarter and a year ago? Two answers of three decide the side. Shares and share
// indices are never sold short. A trade ends when the majority turns, after a
// loss of 10 % or a gain of 25 %; then the market waits for the next week.
// No AI is asked. What this rule earned and lost on past prices is in README.md.

import fs from 'node:fs';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';

export const TREND_STOP = 0.1;
export const TREND_TARGET = 0.25;
/** Far enough from a forced closing: at 3x that is about 30 % away, the stop is at 10 %. */
export const TREND_LEVERAGE = 3;

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const MONDAY = Date.UTC(2024, 0, 1);
const YEARLY_SWING = 0.2;
const MOST_PER_TRADE = 0.5;

export type Sign = 1 | 0 | -1;

export interface TrendView {
  /** 1 higher than then, -1 lower, null when the market is not that old. */
  month: Sign | null;
  quarter: Sign | null;
  year: Sign | null;
  side: 'buy' | 'sell' | null;
  /** Usual size of the moves, per year. */
  swing: number;
}

export interface TrendMarket extends TrendView {
  symbol: string;
  /** The Monday (UTC) of the week in which this was decided. */
  week: number;
  /** Why the trade could not be opened. It is tried again in the next round. */
  refused?: string;
}

export const weekOf = (now: number): number => MONDAY + Math.floor((now - MONDAY) / WEEK_MS) * WEEK_MS;

/** `closes`: one price a day, oldest first, finished days only. Null when the market is younger than a quarter. */
export function trendOf(closes: readonly number[], neverShort: boolean): TrendView | null {
  const last = closes.at(-1);
  if (last === undefined || closes.length <= 91) return null;
  const against = (days: number): Sign | null => {
    const then = closes.at(-1 - days);
    return then === undefined ? null : (Math.sign(last - then) as Sign);
  };
  const view = { month: against(30), quarter: against(91), year: against(365) };
  const signs = Object.values(view);
  const ups = signs.filter((s) => s === 1).length;
  const downs = signs.filter((s) => s === -1).length;
  let variance = 0;
  closes.forEach((price, i) => {
    if (i === 0) return;
    const move = price / closes[i - 1]! - 1;
    variance = i === 1 ? move ** 2 : variance + (move ** 2 - variance) / 61;
  });
  return { ...view, side: ups >= 2 ? 'buy' : downs >= 2 && !neverShort ? 'sell' : null, swing: Math.sqrt(variance * 365) };
}

/** Share of the account for one trade: small where the market moves a lot, and never all in one place. */
export function trendSize(swing: number, markets: number, boldness: number): number {
  const most = Math.min(MOST_PER_TRADE, 1 / Math.max(1, markets));
  return Math.min(YEARLY_SWING / Math.max(swing, 0.01), most) * boldness;
}

export const trendThesis = (view: TrendView): string => {
  const word = (s: Sign | null) => (s === 1 ? 'up' : s === -1 ? 'down' : 'unknown');
  return `Slow trend: month ${word(view.month)}, quarter ${word(view.quarter)}, year ${word(view.year)}.`;
};
export const TREND_TURNED = 'Slow trend: the majority has turned.';

export interface TrendDesk {
  /** Finished daily prices, oldest first; null when there was no answer. */
  closes(symbol: string): Promise<number[] | null>;
  neverShort(symbol: string): Promise<boolean>;
  sideOf(symbol: string): 'buy' | 'sell' | null;
  /** Null when it was opened, otherwise why not. */
  open(symbol: string, side: 'buy' | 'sell', size: number, thesis: string): Promise<string | null>;
  close(symbol: string, thesis: string): Promise<boolean>;
}

export class SlowTrend {
  private readonly decided = new Map<string, TrendMarket>();
  private readonly refused = new Map<string, TrendMarket>();

  constructor(
    private readonly desk: TrendDesk,
    private readonly path: string,
  ) {
    try {
      const saved = JSON.parse(fs.readFileSync(path, 'utf-8')) as TrendMarket[];
      for (const market of saved) this.decided.set(market.symbol, market);
    } catch {
      // Never used yet.
    }
  }

  view(markets: readonly string[]): TrendMarket[] {
    return markets.flatMap((symbol) => this.refused.get(symbol) ?? this.decided.get(symbol) ?? []);
  }

  /**
   * Every market that has not been looked at this week. What could not be done is tried again in the next round.
   * `leaving`: markets the user took off the list while a trade was open. It ends by the same rule; none follows.
   */
  async round(markets: readonly string[], boldness: number, now = Date.now(), leaving: readonly string[] = []): Promise<void> {
    const week = weekOf(now);
    for (const symbol of [...markets, ...leaving]) {
      if (this.decided.get(symbol)?.week === week) continue;
      const closes = await this.desk.closes(symbol);
      if (!closes) continue;
      const view = trendOf(closes, await this.desk.neverShort(symbol));
      const side = view?.side ?? null;
      let held = this.desk.sideOf(symbol);
      if (held && held !== side) {
        if (!(await this.desk.close(symbol, TREND_TURNED))) continue;
        held = null;
      }
      if (view && side && !held && markets.includes(symbol)) {
        const refused = await this.desk.open(symbol, side, trendSize(view.swing, markets.length, boldness), trendThesis(view));
        if (refused !== null) {
          this.refused.set(symbol, { ...view, symbol, week, refused });
          continue;
        }
      }
      this.refused.delete(symbol);
      const nothing: TrendView = { month: null, quarter: null, year: null, side: null, swing: 0 };
      this.decided.set(symbol, { ...(view ?? nothing), symbol, week });
      atomicWriteFileSafe(this.path, JSON.stringify([...this.decided.values()]));
    }
  }

  /** Look at everything again, as if it were a new week. */
  forget(): void {
    this.decided.clear();
    this.refused.clear();
    atomicWriteFileSafe(this.path, '[]');
  }
}
