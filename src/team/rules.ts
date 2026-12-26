// ─── Arithmetic before opinion ───
// What can be calculated is not asked. The first half of these rules is checked
// before anybody is asked: a market in which nothing may be done costs no
// question. The second half binds the leader afterwards. However good the story
// sounds, a trade that breaks one of them is not made.

import { HOUR } from './conditions.ts';
import { AHEAD, togetherness, type Measured, type OpenTrade, type PastTrade, type Sheet } from './sheet.ts';
import type { Analyst, Opinion, Side } from './types.ts';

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
  | 'data'
  | 'cost'
  | 'odds'
  | 'tide'
  | 'team'
  | 'record'
  | 'young'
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
/** From here on two markets are the same bet. */
const SAME = 0.8;
const REST_AFTER_GAIN = HOUR;
const REST_AFTER_LOSS = HOUR;
const REST_AFTER_TWO_LOSSES = 6 * HOUR;
const LOOKED_BACK = 60 * 24 * HOUR;
const LEAST_TRADES = 8;

const pct = (x: number) => `${(100 * x).toFixed(2)}%`;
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
    if (alike === null || (trade.side === side ? alike : -alike) < SAME) continue;
    return {
      rule: 'same_bet',
      why: `it is the same bet as the open trade in ${trade.symbol}: the two moved together ${Math.abs(alike).toFixed(2)} in the last month`,
      figures: { market: trade.symbol, together: Number(Math.abs(alike).toFixed(2)) },
    };
  }
  return null;
}

/** What was measured in the market itself. */
function market(sheet: Measured, side: Side): Barrier | null {
  const { expected, cost, condition, usualHour: usual, oddsHere: odds, hours, price } = sheet;
  if (expected === null || condition === null || usual === null) return { rule: 'data', why: 'there is too little price history to measure this market' };
  if (expected < LEAST_MOVE_FOR_COST * cost) {
    return {
      rule: 'cost',
      why: `the price will probably move ${pct(expected)} in ${AHEAD} hours, less than ${LEAST_MOVE_FOR_COST} times the ${pct(cost)} a trade costs`,
      figures: { move: expected, cost },
    };
  }
  const way = side === 'buy' ? 1 : -1;
  const before = hours.at(-1 - TIDE_HOURS);
  const tide = before ? way * (price / before.c - 1) : 0;
  if (tide <= -TIDE * usual) {
    return { rule: 'tide', why: `the price has just gone ${pct(-tide)} the other way in ${TIDE_HOURS} hours, ${(-tide / usual).toFixed(1)} usual hours`, figures: { move: -tide } };
  }
  if (odds?.clear && odds.mean * way < 0) {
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
      sameBet(sheet, side, around.open)
    );
  };
  return { buy: check('buy'), sell: check('sell') };
}

// ─── After the opinions ───

/** With four voices of equal weight: one convinced member and nobody against, or two that agree. */
const LEAST_SUPPORT = 0.12;
const FEWEST_ANALYSTS = 2;
/** The views are about four hours: before one has passed, an opinion about them is only noise. */
const YOUNG = HOUR;

export interface Voice {
  member: Analyst;
  weight: number;
  opinion: Opinion | undefined;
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

/** Why this trade may not be made; null when nothing speaks against it. */
export function forbidden(sheet: Sheet, side: Side, voices: readonly Voice[]): Barrier | null {
  if (sheet.barriers[side]) return sheet.barriers[side];
  if (voices.filter((v) => v.opinion).length < FEWEST_ANALYSTS) return { rule: 'data', why: 'too few of the analysts answered' };
  const support = teamView(voices) * (side === 'buy' ? 1 : -1);
  if (support >= LEAST_SUPPORT) return null;
  return {
    rule: 'team',
    why: `the team does not stand behind it: ${support.toFixed(2)} of at least ${LEAST_SUPPORT.toFixed(2)}`,
    figures: { support: Number(support.toFixed(2)), least: LEAST_SUPPORT },
  };
}

/** Why an opinion may not close this trade yet. The stop, the target and the rules of exits.ts always may. */
export function tooEarlyToClose(sheet: Sheet, now: number): Barrier | null {
  const trade = sheet.open;
  if (!trade || now - trade.openedAt >= YOUNG) return null;
  if (sheet.condition === (trade.side === 'buy' ? 'falling' : 'rising')) return null;
  const minutes = Math.ceil((trade.openedAt + YOUNG - now) / 60_000);
  return { rule: 'young', why: `the trade is younger than an hour and its market has not turned; its stop protects it`, figures: { minutes } };
}
