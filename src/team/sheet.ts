// ─── One sheet per market: everything that was measured about it ───
// Made by code, once per look, before anybody is asked. Every member of the team
// gets the part that is his job, the leader and the sceptic can see all of it.

import type { Candle } from '../data/candle-cache.ts';
import type { Market } from '../data/markets.ts';
import type { Headline } from '../data/news.ts';
import { HOUR, conditionAt, expectedMove, hoursOfCondition, longWay, oddsAfter, placeInDay, turningLevels, usualHour, type Level, type LongWay, type Odds } from './conditions.ts';
import { costOfHolding, type OpenChange } from './flow.ts';
import type { Bar, Payment } from './history.ts';
import type { Barriers } from './rules.ts';
import type { Condition, Side } from './types.ts';

/** Views are about the next four hours. */
export const AHEAD = 4;

export interface OpenTrade {
  symbol: string;
  side: Side;
  entry: number;
  openedAt: number;
  /** In dollars, after the fees. */
  gain: number;
  stop: number | null;
  target: number | null;
  /** Why it was opened. */
  thesis: string;
}

export interface PastTrade {
  symbol: string;
  side: Side;
  openedAt: number;
  closedAt: number;
  /** In dollars, after the fees. */
  gain: number;
  /** How it ended, and what the review afterwards said. */
  how: string;
  review: string;
}

interface Book {
  /** How far from the price it was counted, as a fraction. */
  within: number;
  /** In dollars. */
  buyers: number;
  sellers: number;
}

/** What was measured about a market. */
export interface Measured {
  symbol: string;
  name: string;
  category: string;
  price: number;
  condition: Condition | null;
  /** For how many hours. */
  lasting: number;
  long: LongWay;
  /** Between the low (0) and the high (1) of the last day. */
  place: number;
  /** The usual range of an hour, as a fraction. */
  usualHour: number | null;
  /** How far the price will probably move in the next four hours, up or down, as a fraction. */
  expected: number | null;
  /** Opening and closing with the gap between buying and selling, as a fraction. */
  cost: number;
  /** What holding it for some hours costs each side besides, as a fraction. */
  holding: Record<Side, number>;
  hours: readonly Bar[];
  days: readonly Bar[];
  /** Five-minute bars. */
  minutes: readonly Candle[];
  levels: { above: Level[]; below: Level[] };
  /** What Hyperliquid says about the market right now. */
  listing: Market;
  payments: readonly Payment[];
  changes: OpenChange[];
  book: Book | null;
  oddsHere: Odds | null;
  oddsAlways: Odds | null;
  open: OpenTrade | null;
  /** Closed trades in this market. */
  past: readonly PastTrade[];
  news: readonly Headline[];
}

export interface Sheet extends Measured {
  /** Which side may be opened here now, and if not, why. */
  barriers: Barriers;
}

export interface SheetInput {
  listing: Market;
  hours: readonly Bar[];
  days: readonly Bar[];
  minutes: readonly Candle[];
  payments: readonly Payment[];
  changes: OpenChange[];
  book: Book | null;
  open: OpenTrade | null;
  past: readonly PastTrade[];
  news: readonly Headline[];
}

export function measure(input: SheetInput): Measured {
  const { listing, hours } = input;
  const usual = usualHour(hours);
  const condition = conditionAt(hours);
  return {
    ...input,
    symbol: listing.symbol,
    name: listing.name,
    category: listing.category,
    price: listing.price,
    condition,
    lasting: condition ? hoursOfCondition(hours) : 0,
    long: longWay(input.days, listing.price),
    place: placeInDay(hours, listing.price),
    usualHour: usual,
    expected: expectedMove(hours, AHEAD),
    cost: 2 * listing.feeRate + (listing.spreadPct ?? 0),
    holding: costOfHolding(input.payments, listing.funding),
    levels: usual ? turningLevels(hours.slice(-14 * 24), listing.price, usual) : { above: [], below: [] },
    oddsHere: condition ? oddsAfter(hours, condition, AHEAD) : null,
    oddsAlways: oddsAfter(hours, null, AHEAD),
  };
}

interface RawLevel {
  px: string;
  sz: string;
}

/** The orders waiting within half a usual hour of the price; as far as the exchange showed them. */
export function readBook(answer: unknown, price: number, usual: number): Book | null {
  const [bids, asks] = ((answer as { levels?: RawLevel[][] } | null)?.levels ?? []) as [RawLevel[]?, RawLevel[]?];
  if (!bids?.length || !asks?.length) return null;
  const shown = Math.min(price - Number(bids.at(-1)!.px), Number(asks.at(-1)!.px) - price) / price;
  const within = Math.min(shown, usual / 2);
  if (!(within > 0)) return null;
  const sum = (levels: RawLevel[]) =>
    levels.filter((l) => Math.abs(Number(l.px) / price - 1) <= within).reduce((total, l) => total + Number(l.px) * Number(l.sz), 0);
  return { within, buyers: sum(bids), sellers: sum(asks) };
}

const LOOKBACK_HOURS = 30 * 24;
/**
 * From here on two markets count as one. With 0.8 four or five trades of one kind stood open side by side and were lost
 * together; with 0.5 the deepest falls were 9 and 8% instead of 13 and 9% (docs/track-record.md).
 */
export const SAME_BET = 0.5;

/** How much two markets move together, hour by hour over the last month: 1 = the same bet, 0 = nothing in common. */
export function togetherness(a: readonly Candle[], b: readonly Candle[]): number | null {
  const movesOf = (hours: readonly Candle[]) => new Map(hours.slice(-LOOKBACK_HOURS).map((h) => [h.t, h.c / h.o - 1]));
  const other = movesOf(b);
  const pairs = [...movesOf(a)].flatMap(([t, x]) => (other.has(t) ? [[x, other.get(t)!] as const] : []));
  if (pairs.length < 100) return null;
  const mean = (i: 0 | 1) => pairs.reduce((sum, p) => sum + p[i], 0) / pairs.length;
  const [ma, mb] = [mean(0), mean(1)];
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (const [x, y] of pairs) {
    ab += (x - ma) * (y - mb);
    aa += (x - ma) ** 2;
    bb += (y - mb) ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : null;
}

/** The condition in which a trade was opened. */
export function conditionWhen(hours: readonly Candle[], at: number): Condition | null {
  const index = hours.findLastIndex((h) => h.t + HOUR <= at);
  return index < 0 ? null : conditionAt(hours, index);
}
