// ─── What is this market doing now? ───
// Each condition asks for another way of trading, so it is measured first and
// the same way for everybody: from the hourly prices, in units of this market's
// own usual hour. What holds for bitcoin then holds for gold.

import type { Candle } from '../data/candle-cache.ts';
import type { Condition } from './types.ts';

export const HOUR = 3_600_000;
const DAY_HOURS = 24;
const USUAL_HOURS = 14 * DAY_HOURS;
const LEAST_HOURS = 3 * DAY_HOURS;
/** Drifting at random, a market moves about three of its usual hourly ranges in a day; from there on it is going somewhere. */
const DAY_MOVE = 3;
const STORM_HOURS = 3;
const STORM = 2.2;
const LIVELY_HOURS = 6;

const mean = (values: readonly number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;
const range = (h: Candle) => (h.h - h.l) / h.c;

/** The average hourly range of the two weeks before hour `at`, as a fraction of the price. */
export function usualHour(hours: readonly Candle[], at = hours.length - 1): number | null {
  const before = hours.slice(Math.max(0, at - USUAL_HOURS), at);
  return before.length < LEAST_HOURS ? null : mean(before.map(range)) || null;
}

/** The condition at hour `at`, from what was known then. */
export function conditionAt(hours: readonly Candle[], at = hours.length - 1): Condition | null {
  const usual = usualHour(hours, at);
  if (usual === null || at < DAY_HOURS) return null;
  if (mean(hours.slice(at - STORM_HOURS + 1, at + 1).map(range)) >= STORM * usual) return 'stormy';
  const now = hours[at]!.c;
  const move = now / hours[at - DAY_HOURS]!.c - 1;
  const average = mean(hours.slice(at - DAY_HOURS + 1, at + 1).map((h) => h.c));
  if (move >= DAY_MOVE * usual && now > average) return 'rising';
  if (move <= -DAY_MOVE * usual && now < average) return 'falling';
  return 'sideways';
}

/** Where the price stands against 30 and 90 days ago, as fractions; null when that is not known. */
export interface LongWay {
  month: number | null;
  quarter: number | null;
  /** 1 when both have risen, -1 when both have fallen, 0 when they contradict each other or are not known. */
  way: -1 | 0 | 1;
}

/**
 * The long way. In eleven months of Hyperliquid prices, trades against it did worse than trades with it in every one of
 * the four conditions (docs/track-record.md).
 */
export function longWay(days: readonly Candle[], price: number): LongWay {
  const since = (count: number) => (days.length > count ? price / days[days.length - 1 - count]!.c - 1 : null);
  const [month, quarter] = [since(30), since(90)];
  const agree = month !== null && quarter !== null && month * quarter > 0;
  return { month, quarter, way: agree ? (month > 0 ? 1 : -1) : 0 };
}

/** Where the price stands between the low and the high of the last day: 0 at the low, 1 at the high. */
export function placeInDay(hours: readonly Candle[], price: number): number {
  const day = hours.slice(-DAY_HOURS);
  const high = Math.max(price, ...day.map((h) => h.h));
  const low = Math.min(price, ...day.map((h) => h.l));
  return high > low ? (price - low) / (high - low) : 0.5;
}

/** How many hours the present condition has lasted. */
export function hoursOfCondition(hours: readonly Candle[]): number {
  const now = conditionAt(hours);
  let since = hours.length - 1;
  while (since > 0 && conditionAt(hours, since - 1) === now) since--;
  return hours.length - since;
}

const middle = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** Half of the moves that began at the same time of the day as hour `at` were smaller than this. */
function usualMove(hours: readonly Candle[], ahead: number, at: number): number | null {
  const sizes = hours.flatMap((h, i) => {
    const later = hours[i + ahead];
    return later && (hours[at]!.t - h.t) % (DAY_HOURS * HOUR) === 0 ? [Math.abs(later.c / h.c - 1)] : [];
  });
  return sizes.length < 10 ? null : middle(sizes);
}

/**
 * How far the price will probably move in the next `ahead` hours, up or down, as a fraction: the usual move at this
 * time of the day, larger when the last hours were lively. The size of a move can be foretold, its direction hardly:
 * over 60 days in twelve markets this forecast and the real size agreed with a rank correlation of 0.35, a constant with 0.
 */
export function expectedMove(hours: readonly Candle[], ahead: number): number | null {
  const usual = usualHour(hours);
  const move = usualMove(hours, ahead, hours.length - 1);
  if (usual === null || move === null) return null;
  return move * Math.sqrt(mean(hours.slice(-LIVELY_HOURS).map(range)) / usual);
}

/** The usual move at the liveliest time of the day; 0 when nothing is known. */
export const liveliestMove = (hours: readonly Candle[], ahead: number): number =>
  Math.max(0, ...hours.slice(-DAY_HOURS).map((_, i) => usualMove(hours, ahead, hours.length - 1 - i) ?? 0));

/** Hours of one condition and what followed them. */
export interface Odds {
  /** Separate cases, no two of them overlapping. */
  cases: number;
  up: number;
  mean: number;
  /** Half of the moves were smaller than this. */
  typical: number;
  /** Clearly more than chance: the mean lies two standard errors from zero. */
  beyondChance: boolean;
}

/** What the price did in the `ahead` hours after past hours of this condition; null for all conditions together. */
export function oddsAfter(hours: readonly Candle[], condition: Condition | null, ahead: number): Odds | null {
  const moves: number[] = [];
  for (let at = hours.length - 1 - ahead; at >= LEAST_HOURS; at -= ahead) {
    if (condition === null || conditionAt(hours, at) === condition) moves.push(hours[at + ahead]!.c / hours[at]!.c - 1);
  }
  if (moves.length < 5) return null;
  const average = mean(moves);
  const deviation = Math.sqrt(moves.reduce((sum, m) => sum + (m - average) ** 2, 0) / (moves.length - 1));
  return {
    cases: moves.length,
    up: moves.filter((m) => m > 0).length / moves.length,
    mean: average,
    typical: middle(moves.map(Math.abs)),
    beyondChance: Math.abs(average) > (2 * deviation) / Math.sqrt(moves.length),
  };
}

export interface Level {
  price: number;
  /** How often the price turned there. */
  turns: number;
}

export interface Turn {
  high: boolean;
  price: number;
  at: number;
}

/** The points where the price turned back by at least `least`, oldest first; the last one is still open. */
export function turns(hours: readonly Candle[], least: number): Turn[] {
  const found: Turn[] = [];
  if (hours.length === 0) return found;
  let up = true;
  let extreme = hours[0]!;
  const turn = (): Turn => ({ high: up, price: up ? extreme.h : extreme.l, at: extreme.t });
  for (const h of hours) {
    if (up ? h.h >= extreme.h : h.l <= extreme.l) extreme = h;
    else if ((up ? 1 - h.l / extreme.h : h.h / extreme.l - 1) >= least) {
      found.push(turn());
      up = !up;
      extreme = h;
    }
  }
  return [...found, turn()];
}

const SWING = 3;

/** Prices where the market turned before, nearest first. */
export function turningLevels(hours: readonly Candle[], price: number, usual: number): { above: Level[]; below: Level[] } {
  const prices: number[] = [];
  for (let i = SWING; i < hours.length - SWING; i++) {
    const around = hours.slice(i - SWING, i + SWING + 1);
    if (hours[i]!.h === Math.max(...around.map((h) => h.h))) prices.push(hours[i]!.h);
    if (hours[i]!.l === Math.min(...around.map((h) => h.l))) prices.push(hours[i]!.l);
  }
  prices.sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const turn of prices) {
    const group = groups.at(-1);
    if (group && turn - group[0]! <= usual * price) group.push(turn);
    else groups.push([turn]);
  }
  const levels = groups.map((g) => ({ price: mean(g), turns: g.length }));
  return {
    above: levels.filter((l) => l.price > price).slice(0, 2),
    below: levels.filter((l) => l.price < price).slice(-2).reverse(),
  };
}
