// ─── Arithmetic before opinion ───
// What can be calculated is not asked. The first half of these rules is checked
// before anybody is asked: a market in which nothing may be done costs no
// question. The second half binds the leader afterwards. However good the story
// sounds, a trade that breaks one of them is not made.

import { HOUR, liveliestMove } from './conditions.ts';
import { AHEAD, SAME_BET, togetherness, type Measured, type OpenTrade, type PastTrade, type Sheet } from './sheet.ts';
import type { Analyst, Condition, Opinion, Side } from './types.ts';

export type Rule =
  | 'limit'
  | 'money'
  | 'room'
  | 'exam'
  | 'owner'
  | 'own'
  | 'stop'
  | 'rest'
  | 'losing'
  | 'same_bet'
  | 'doubted'
  | 'data'
  | 'cost'
  | 'against'
  | 'long'
  | 'odds'
  | 'tide'
  | 'team'
  | 'record'
  | 'moved';

export interface Barrier {
  rule: Rule;
  /** For the members of the team and for the log. */
  why: string;
  /** The same in figures, from which the page makes its own sentence. */
  figures?: Record<string, number | string>;
}

/** What may be done in a market: null means it may. */
export type Barriers = Record<Side, Barrier | null>;

/** The probable move of the coming hours must be so many times the cost of a trade. */
const LEAST_MOVE_FOR_COST = 3;
/** In usual hours: against a move of this size within four hours nobody steps. */
const TIDE = 1.5;
const TIDE_HOURS = 4;
const REST_AFTER_GAIN = HOUR;
const REST_AFTER_LOSS = HOUR;
const REST_AFTER_TWO_LOSSES = 6 * HOUR;
const REFUSAL_HOLDS = HOUR;
const LOOKED_BACK = 60 * 24 * HOUR;
const LEAST_TRADES = 8;

const pct = (x: number) => `${(100 * x).toFixed(2)}%`;
const signed = (x: number) => `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}%`;
const word = (side: Side) => (side === 'buy' ? 'bought' : 'sold');
const inHours = (ms: number) => Math.max(0.1, Math.round((ms / HOUR) * 10) / 10);

/** After a trade its direction rests in this market: a gain is not chased, a mistake is not repeated at once. */
function resting(past: readonly PastTrade[], side: Side, now: number): Barrier | null {
  const same = past.filter((t) => t.side === side).sort((a, b) => b.closedAt - a.closedAt);
  const [last, before] = same;
  if (!last) return null;
  const lost = last.gain < 0;
  const twice = lost && before !== undefined && before.gain < 0;
  const rest = twice ? REST_AFTER_TWO_LOSSES : lost ? REST_AFTER_LOSS : REST_AFTER_GAIN;
  const left = last.closedAt + rest - now;
  if (left <= 0) return null;
  const story = twice ? 'the last two trades of this kind lost' : lost ? 'the last trade of this kind lost' : 'the last trade of this kind has just taken its gain';
  return { rule: 'rest', why: `${story}, the same direction rests for ${inHours(left)} more hours`, figures: { hours: inHours(left), kind: twice ? 'two_losses' : lost ? 'loss' : 'gain' } };
}

/** This direction has clearly lost money in this market for two months. */
function losing(past: readonly PastTrade[], side: Side, now: number): Barrier | null {
  const results = past.filter((t) => t.side === side && now - t.closedAt < LOOKED_BACK).map((t) => t.gain);
  if (results.length < LEAST_TRADES) return null;
  const mean = results.reduce((sum, x) => sum + x, 0) / results.length;
  const deviation = Math.sqrt(results.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (results.length - 1));
  if (mean > (-1.5 * deviation) / Math.sqrt(results.length)) return null;
  const won = results.filter((x) => x > 0).length;
  return { rule: 'losing', why: `MATS ${word(side)} here ${results.length} times in 60 days and won only ${won}`, figures: { trades: results.length, won } };
}

/** A trade that is open, with the prices of its market. */
interface Beside {
  trade: Pick<OpenTrade, 'symbol' | 'side'>;
  hours: Measured['hours'];
}

/** Two trades in markets that move together are one trade of double size. */
export function sameBet(sheet: Pick<Measured, 'symbol' | 'hours'>, side: Side, open: readonly Beside[]): Barrier | null {
  for (const { trade, hours } of open) {
    if (trade.symbol === sheet.symbol) continue;
    const alike = togetherness(sheet.hours, hours);
    if (alike === null || (trade.side === side ? alike : -alike) < SAME_BET) continue;
    return {
      rule: 'same_bet',
      why: `it is the same bet as the open trade in ${trade.symbol}: the two moved together ${Math.abs(alike).toFixed(2)} in the last month`,
      figures: { market: trade.symbol, together: Number(Math.abs(alike).toFixed(2)) },
    };
  }
  return null;
}

/** What the Doubter has refused in a market, and the condition the market was in. */
export interface Refusal {
  side: Side;
  at: number;
  condition: Condition | null;
}

/** Asked again and again, any "no" turns into a "yes" one day. So it holds, unless the market has changed. */
function doubted(refusal: Refusal | undefined, { condition }: Pick<Measured, 'condition'>, side: Side, now: number): Barrier | null {
  if (refusal?.side !== side || refusal.condition !== condition || now - refusal.at >= REFUSAL_HOLDS) return null;
  const minutes = Math.ceil((refusal.at + REFUSAL_HOLDS - now) / 60_000);
  return { rule: 'doubted', why: `the Doubter has just refused it, and that holds for ${minutes} more minutes or until the market changes`, figures: { minutes } };
}

const along = (side: Side) => (side === 'buy' ? 1 : -1);

/** What was measured in the market itself. */
function market(sheet: Measured, side: Side): Barrier | null {
  const { expected, condition, usualHour: usual, long, oddsHere: odds, hours, price } = sheet;
  if (expected === null || condition === null || usual === null) return { rule: 'data', why: 'there is too little price history to measure this market' };
  const cost = sheet.cost + sheet.holding[side];
  if (expected < LEAST_MOVE_FOR_COST * cost) {
    const liveliest = liveliestMove(hours, AHEAD);
    return {
      rule: 'cost',
      why: `the price will probably move ${pct(expected)} in ${AHEAD} hours, less than ${LEAST_MOVE_FOR_COST} times the ${pct(cost)} a trade costs`,
      // Some markets are too dear at every hour of the day. Whoever has chosen one must be told, or waits for ever.
      figures: { move: expected, cost, liveliest, kind: liveliest < LEAST_MOVE_FOR_COST * cost ? 'always' : 'now' },
    };
  }
  const way = along(side);
  // The rule that admits a mistake (exits.ts) would close such a trade at its first loss.
  if (condition === (side === 'buy' ? 'falling' : 'rising')) return { rule: 'against', why: `the market is ${condition}`, figures: { kind: condition } };
  if (long.way === -way) {
    return {
      rule: 'long',
      why: `the long way points against it: ${signed(long.month!)} in 30 days, ${signed(long.quarter!)} in 90 days`,
      figures: { month: long.month!, quarter: long.quarter! },
    };
  }
  const before = hours.at(-1 - TIDE_HOURS);
  const tide = before ? way * (price / before.c - 1) : 0;
  if (tide <= -TIDE * usual) {
    return { rule: 'tide', why: `the price has just gone ${pct(-tide)} the other way in ${TIDE_HOURS} hours, ${(-tide / usual).toFixed(1)} usual hours`, figures: { move: -tide } };
  }
  if (odds?.beyondChance && odds.mean * way < 0) {
    return { rule: 'odds', why: `after hours like this one the price clearly went the other way: ${pct(odds.mean)} on average in ${odds.cases} cases`, figures: { move: odds.mean, cases: odds.cases } };
  }
  return null;
}

export interface Around {
  now: number;
  open: readonly Beside[];
  /** Something that forbids every new trade: a loss limit, no money left. */
  nothingNew: Barrier | null;
  /** Markets in which the owner trades by hand. */
  ownTrades: readonly string[];
  /** Markets in which the exchange has refused a stop today. */
  withoutStop: readonly string[];
  /** The last refusal of the Doubter in each market. */
  refusals: Readonly<Record<string, Refusal>>;
  /** The owner's rule that forbids this trade; null when none does. */
  ownerForbids: (symbol: string, side: Side) => string | null;
}

/** Checked before anybody is asked. */
export function barriersFor(sheet: Measured, around: Around): Barriers {
  const check = (side: Side): Barrier | null => {
    if (around.nothingNew) return around.nothingNew;
    if (around.ownTrades.includes(sheet.symbol)) return { rule: 'own', why: 'the owner has a trade of their own in this market' };
    if (around.withoutStop.includes(sheet.symbol)) return { rule: 'stop', why: 'the exchange has refused the stop of the last trade here, and MATS stays out for a day' };
    const rule = around.ownerForbids(sheet.symbol, side);
    if (rule) return { rule: 'owner', why: `the owner has a rule against it: ${rule}`, figures: { text: rule } };
    return (
      market(sheet, side) ??
      resting(sheet.past, side, around.now) ??
      losing(sheet.past, side, around.now) ??
      sameBet(sheet, side, around.open) ??
      doubted(around.refusals[sheet.symbol], sheet, side, around.now)
    );
  };
  return { buy: check('buy'), sell: check('sell') };
}

// ─── After the opinions ───

/** With four voices of equal weight: two that agree, and nobody clearly against them. */
const LEAST_SUPPORT = 0.12;
/** The views are about four hours: before one has passed, an opinion about them is only noise. */
const YOUNG = HOUR;

export interface Voice {
  member: Analyst;
  weight: number;
  opinion: Opinion | undefined;
  /** It was asked, and its AI gave no answer. */
  unheard?: boolean;
}

/** What the team thinks of a market: from -1, all down, to +1, all up. A member without an answer has no voice, "none" is a voice for nothing. */
export function teamView(voices: readonly Voice[]): number {
  let sum = 0;
  let weights = 0;
  for (const { weight, opinion } of voices) {
    if (!opinion) continue;
    weights += weight;
    if (opinion.view !== 'none') sum += weight * opinion.strength * (opinion.view === 'up' ? 1 : -1);
  }
  return weights > 0 ? sum / weights : 0;
}

/** The market goes this way, and so does the long way: the hours in which the desk has the wind behind it. */
export const carried = ({ condition, long }: Pick<Measured, 'condition' | 'long'>, side: Side): boolean =>
  condition === (side === 'buy' ? 'rising' : 'falling') && long.way === along(side);

/** Why this trade may not be made; null when nothing speaks against it. */
export function forbidden(sheet: Sheet, side: Side, voices: readonly Voice[]): Barrier | null {
  if (sheet.barriers[side]) return sheet.barriers[side];
  const heard = voices.filter((v) => v.opinion && !v.opinion.quiet).length;
  if (voices.filter((v) => v.unheard).length > heard) return { rule: 'data', why: 'too few of the analysts answered' };
  const support = teamView(voices) * along(side);
  const reasons = voices.filter((v) => v.opinion?.view === (side === 'buy' ? 'up' : 'down')).length;
  // With the wind behind it one reason is enough, as long as the others do not outweigh it.
  if (carried(sheet, side) ? support > 0 : reasons >= 2 && support >= LEAST_SUPPORT) return null;
  return {
    rule: 'team',
    why: reasons === 0 ? 'nobody in the team has a reason for it' : `the team does not stand behind it: ${reasons} for it, together ${support.toFixed(2)}`,
    figures: { reasons, support: Number(support.toFixed(2)) },
  };
}

/** Is there anything for the Leader to decide here? Not where every answer but "wait" or "keep" is ruled out beforehand. */
export function undecided(sheet: Sheet, voices: readonly Voice[], watch: { action: string } | undefined): boolean {
  if (!sheet.open) return (['buy', 'sell'] as const).some((side) => !forbidden(sheet, side, voices));
  return watch?.action !== 'keep' || teamView(voices) * along(sheet.open.side) <= -LEAST_SUPPORT;
}

/**
 * A trade in its first hour is not judged by opinions, so nobody is asked about it, unless its market has turned.
 * The stop, the target and the rules of exits.ts end it at any time.
 */
export const young = ({ open, condition }: Pick<Measured, 'open' | 'condition'>, now: number): boolean =>
  open !== null && now - open.openedAt < YOUNG && condition !== (open.side === 'buy' ? 'falling' : 'rising');
