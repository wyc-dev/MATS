// ─── Whose figures say something? ───
// A question whose answer is known beforehand is not asked. Before a look the
// program goes through every market for each analyst: when its own figures there
// are the usual ones, the answer can only be "none", and the program gives it.
// So each analyst reads only the markets in which it has something to say, and
// in a quiet hour nobody is asked at all.

import { paymentNow, tradingNow } from './flow.ts';
import { HOUR } from './conditions.ts';
import type { Sheet } from './sheet.ts';
import type { Analyst } from './types.ts';

/** Why an analyst has nothing to say about a market. The page has a sentence for each. */
export type Quiet = 'middle' | 'usual' | 'chance' | 'no_news';

/** For the Leader and the Doubter. */
export const QUIET_WORDS: Record<Quiet, string> = {
  middle: 'the price goes sideways in the middle of its day',
  usual: 'every figure is usual',
  chance: 'nothing here is clearly different from chance',
  no_news: 'no fresh headline',
};

/** The outer parts of a day's range, on both sides. */
const EDGE = 0.15;
/** Of the hours of a week. */
const RARE = 0.95;
/** Below this an hourly payment is small change, whatever it was before. */
const SMALL_PAYMENT = 0.00002;
/** How much must have come or left since so many hours, as a fraction. */
const COME_OR_LEFT: Record<number, number> = { 1: 0.01, 4: 0.02, 24: 0.05 };
const LARGE = 2;
const LARGE_IN_AN_HOUR = 3;
/** So many trades of its own in a condition are a record that can be read. */
const OWN_TRADES = 5;
const FRESH_NEWS_MS = 24 * HOUR;

function unusualFlow({ payments, listing, changes, hours }: Sheet): boolean {
  const payment = paymentNow(payments, listing.funding);
  const rare = payment && Math.max(payment.lower, payment.higher) >= RARE && Math.abs(payment.now - payment.usual) >= Math.max(LARGE * Math.abs(payment.usual), SMALL_PAYMENT);
  const trading = tradingNow(hours);
  return Boolean(
    rare ||
      changes.some((c) => Math.abs(c.open) >= (COME_OR_LEFT[c.hours] ?? Infinity)) ||
      (trading && (trading.fourHours >= LARGE || trading.lastHour >= LARGE_IN_AN_HOUR || trading.order >= LARGE * trading.usualOrder)),
  );
}

/** Great fear or great greed; 0 to 100 at the beginning of `mood`. */
const extreme = (mood: string) => {
  const value = parseInt(mood, 10);
  return value <= 25 || value >= 75;
};

interface Around {
  now: number;
  mood: string;
}

/** Null when this analyst has something to say here and must be asked. */
export function quiet(analyst: Analyst, sheet: Sheet, { now, mood }: Around): Quiet | null {
  switch (analyst) {
    case 'fractal_momentum_sentinel':
      return sheet.condition === 'sideways' && !sheet.open && sheet.place > EDGE && sheet.place < 1 - EDGE ? 'middle' : null;
    case 'onchain_whisperer':
      return unusualFlow(sheet) ? null : 'usual';
    case 'rbc_sentiment_analyst': {
      const clear = sheet.oddsHere?.clear || sheet.oddsAlways?.clear;
      return clear || sheet.past.length >= OWN_TRADES || (sheet.category === 'crypto' && extreme(mood)) ? null : 'chance';
    }
    case 'news_reporter':
      return sheet.news.some((h) => h.at !== null && now - h.at < FRESH_NEWS_MS) ? null : 'no_news';
  }
}
