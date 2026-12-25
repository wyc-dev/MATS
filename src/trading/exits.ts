// ─── When a trade is over ───
// Checked every round and without asking anybody, also while MATS is paused.
// Besides the stop and the target there are three rules:
//
//   turned  The market has turned against a losing trade: admit it, do not wait for the stop.
//   even    Once a trade has gained what it risked, its stop moves to the entry: it cannot lose any more.
//   spike   Within four hours the price has run four times as far as it usually does: take the gift before it is taken back.
//
// Tried on twelve Hyperliquid markets over 100 days against older sets of rules
// (docs/track-record.md): no set beats a plain stop and target clearly, but the
// old ones closed after three hours on average and paid fees five times as often.

import { conditionAt, expectedMove, HOUR, usualHour } from '../team/conditions.ts';
import type { Candle } from '../data/candle-cache.ts';

export type ExitRule = 'turned' | 'spike';

const SPIKE = 4;
const SPIKE_HOURS = 4;
/** A gain counts when it is twice what the whole trade costs. */
const WORTH = 2;

export interface Running {
  side: 'buy' | 'sell';
  entry: number;
  openedAt: number;
  stop: number | undefined;
  /** The stop it was opened with: how much was risked. */
  firstStop: number | undefined;
  /** The best price since the opening. */
  best: number;
}

export interface Around {
  now: number;
  price: number;
  hours: readonly Candle[];
  /** Of one order, as a fraction. */
  feeRate: number;
}

const gainAt = (trade: Running, price: number) => (trade.side === 'buy' ? 1 : -1) * (price / trade.entry - 1);

/** Which rule ends the trade now, with the figures that decide. */
export function endedBy(trade: Running, { now, price, hours, feeRate }: Around): { rule: ExitRule; why: string } | null {
  // Only full hours: the running one says little when it has just begun.
  const full = hours.filter((h) => h.t + HOUR <= now);
  const gain = gainAt(trade, price);
  const condition = conditionAt(full);
  if (gain < 0 && condition === (trade.side === 'buy' ? 'falling' : 'rising')) {
    return { rule: 'turned', why: `the market is ${condition} and the trade stands at ${(100 * gain).toFixed(2)}%` };
  }
  const expected = expectedMove(full, SPIKE_HOURS);
  if (expected === null || usualHour(full) === null) return null;
  const since = now - SPIKE_HOURS * HOUR;
  const before = trade.openedAt >= since ? trade.entry : full.findLast((h) => h.t + HOUR <= since)?.c;
  const run = before ? gain - gainAt(trade, before) : 0;
  if (run >= SPIKE * expected && gain >= WORTH * 2 * feeRate) {
    return { rule: 'spike', why: `the price ran ${(100 * run).toFixed(2)}% within ${SPIKE_HOURS} hours, ${(run / expected).toFixed(1)} times the usual` };
  }
  return null;
}

/** The entry plus the fees, once the trade has gained as much as it risked; null when the stop stays where it is. */
export function stopAtEntry(trade: Running, { price, feeRate }: Pick<Around, 'price' | 'feeRate'>): number | null {
  if (!trade.firstStop) return null;
  const way = trade.side === 'buy' ? 1 : -1;
  const risked = -gainAt(trade, trade.firstStop);
  if (!(risked > 0) || gainAt(trade, trade.best) < risked) return null;
  const even = trade.entry * (1 + way * WORTH * 2 * feeRate);
  // Never away from the price, and never beyond it.
  if (trade.stop !== undefined && way * (even - trade.stop) <= 0) return null;
  return way * (price - even) > 0 ? even : null;
}
