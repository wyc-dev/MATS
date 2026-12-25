// ─── The figures the agents' instructions refer to ───
// Every agent is told to decide by ATR, shockRatio, RangePos, ema20Dist, the
// 24-hour momentum and funding, and to stay out when they are missing. The
// simulator supplied them; the running app did not, so each look ended with
// "critical data is missing, hold". Same formulas as the simulator, measured now.

import { computeAtrPct, computeEma } from '../backtest/hl-mainnet-sim.ts';
import type { Candle } from '../data/candle-cache.ts';

const HOUR = 3_600_000;
/** EMA50 plus the hours the shock ratio leaves out. */
const HOURS_USED = 53;
const HOURS_NEEDED = 28;

export interface MarketFacts {
  /** Average hourly range of the last 14 hours, as a fraction of the price. */
  atrPct: number;
  /** The widest range of the last two hours against the usual one. */
  shockRatio: number;
  momentum24hPct: number;
  low24h: number;
  high24h: number;
  /** 0 = at the 24-hour low, 1 = at the 24-hour high. */
  rangePosition: number;
  ema20DistPct: number;
  ema20VsEma50Pct: number;
  /** The last full hour's volume against the 24 hours before it. */
  volumeRatio: number | null;
}

/** What the exchange itself says about a market; null where it says nothing. */
export interface ExchangeFacts {
  fundingPerHour: number | null;
  /** Between the best prices for an order of normal size, as a fraction of the price. */
  spreadPct: number | null;
  /** What one order costs, as a fraction of its value. */
  feeRate: number | null;
}

/** Null when the market has not traded for enough hours. */
export function measureMarket(hours: readonly Candle[], price: number, now: number): MarketFacts | null {
  const valid = hours.filter((b) => b.t > 0 && b.c > 0 && b.h >= b.l);
  const closed = valid.filter((b) => b.t + HOUR <= now).slice(-HOURS_USED);
  if (closed.length < HOURS_NEEDED || !(price > 0)) return null;
  const forming = valid.find((b) => b.t <= now && now < b.t + HOUR);
  const current = {
    t: forming?.t ?? now,
    o: forming?.o ?? price,
    h: Math.max(forming?.h ?? price, price),
    l: Math.min(forming?.l ?? price, price),
    c: price,
    v: forming?.v ?? 0,
  };
  const last = closed[closed.length - 1]!;

  const usual = computeAtrPct(closed.slice(0, -2), 24);
  const widest = Math.max((current.h - current.l) / current.c, (last.h - last.l) / last.c);

  // A closed hour ends when the next one starts: take the close nearest to 24 hours ago.
  const dayAgo = now - 24 * HOUR;
  const before = closed.reduce((a, b) => (Math.abs(b.t + HOUR - dayAgo) < Math.abs(a.t + HOUR - dayAgo) ? b : a));

  const day = [...closed.filter((b) => b.t + HOUR > dayAgo), current];
  const high24h = Math.max(...day.map((b) => b.h));
  const low24h = Math.min(...day.map((b) => b.l));

  const closes = [...closed.map((b) => b.c), price];
  const ema20 = computeEma(closes, 20);
  const ema50 = computeEma(closes, 50);

  const earlier = closed.slice(-25, -1);
  const usualVolume = earlier.reduce((sum, b) => sum + b.v, 0) / earlier.length;

  return {
    atrPct: computeAtrPct(closed, 14),
    shockRatio: usual > 1e-6 ? widest / usual : 1,
    momentum24hPct: (price - before.c) / before.c,
    low24h,
    high24h,
    rangePosition: high24h > low24h ? (price - low24h) / (high24h - low24h) : 0.5,
    ema20DistPct: (price - ema20) / ema20,
    ema20VsEma50Pct: (ema20 - ema50) / ema50,
    volumeRatio: usualVolume > 0 ? last.v / usualVolume : null,
  };
}

const pct = (fraction: number, digits = 2) => `${(fraction * 100).toFixed(digits)}%`;
const signed = (fraction: number, digits = 2) => `${fraction >= 0 ? '+' : ''}${pct(fraction, digits)}`;

/** One market in the words the instructions use. What is not known is named, never guessed. */
export function describeMarket(symbol: string, facts: MarketFacts | null, exchange: ExchangeFacts): string {
  const parts = facts
    ? [
        `ATR(1h)=${pct(facts.atrPct)}`,
        `shockRatio=${facts.shockRatio.toFixed(2)}`,
        `momentum 24h=${signed(facts.momentum24hPct)}`,
        `RangePos=${pct(facts.rangePosition, 0)} (0% = 24h low ${facts.low24h}, 100% = 24h high ${facts.high24h})`,
        `ema20Dist=${signed(facts.ema20DistPct)}`,
        `EMA20 vs EMA50=${signed(facts.ema20VsEma50Pct)}`,
        facts.volumeRatio === null ? null : `last full hour volume=${facts.volumeRatio.toFixed(2)}x its 24h average`,
      ]
    : ['ATR, shockRatio, 24h momentum, RangePos and ema20Dist are NOT AVAILABLE for this market now'];
  parts.push(
    exchange.fundingPerHour === null ? 'funding NOT AVAILABLE' : `funding=${signed(exchange.fundingPerHour, 4)} per hour (buyers pay when positive)`,
    exchange.spreadPct === null ? 'spread NOT AVAILABLE' : `spread=${pct(exchange.spreadPct, 3)}`,
    exchange.feeRate === null ? 'fees NOT AVAILABLE' : `fees for opening and closing=${pct(2 * exchange.feeRate, 3)} of the trade's size`,
  );
  return `${symbol}: ${parts.filter((p) => p !== null).join(' | ')}`;
}

const TITLE = '=== MARKET FACTS (measured now from Hyperliquid prices; these are the figures your rules refer to) ===';
const END = '\n---\n';

/** The facts of every market, to be put in front of the rest of the context. */
export function describeMarkets(lines: readonly string[]): string {
  return lines.length === 0 ? '' : `${TITLE}\n${lines.join('\n')}${END}`;
}

/** The facts at the start of a context, or nothing. */
export function factsOf(context: string): string {
  return context.startsWith(TITLE) ? context.slice(0, context.indexOf(END) + END.length) : '';
}

/** All facts, then the first `length` characters of the rest. */
export function shorten(context: string, length: number): string {
  const facts = factsOf(context);
  return facts + context.slice(facts.length, facts.length + length);
}
