// ─── Who is buying, who is leaving? ───
// Hyperliquid tells how much is open in a market now, but not how much it was.
// MATS writes it down every round; two days are enough to see money come and go.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { HOUR } from './conditions.ts';
import type { Bar, Payment } from './history.ts';
import type { Side } from './types.ts';

const KEPT_MS = 48 * HOUR;
const EVERY_MS = 4 * 60_000;

interface Reading {
  at: number;
  /** Everything open in this market, in coins, ounces or shares. */
  open: number;
  price: number;
}

export interface OpenChange {
  hours: number;
  open: number;
  price: number;
}

/** What a change of the open amount together with the price means. */
export function meaningOf({ open, price }: OpenChange): string {
  if (Math.abs(open) < 0.005) return 'hardly anybody came or left';
  if (open > 0) return price >= 0 ? 'new buyers push the price up' : 'new sellers push the price down';
  return price >= 0 ? 'sellers give up and buy back' : 'buyers give up and sell';
}

const mean = (values: readonly number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;

/** So long at most a payment goes on as it is now. */
const HELD_HOURS = 8;

/**
 * What a side pays the other one while it holds a trade for some hours, as a fraction of its value; 0 for the side that
 * is paid. The last hour alone promises about twice what then comes: the smaller of it and the mean of a day counts.
 */
export function costOfHolding(payments: readonly Payment[], now: number | null): Record<Side, number> {
  const day = payments.slice(-24).map((p) => p.rate);
  const paid = (way: 1 | -1) => (now === null || day.length === 0 ? 0 : HELD_HOURS * Math.max(0, Math.min(way * now, way * mean(day))));
  return { buy: paid(1), sell: paid(-1) };
}

export interface Payments {
  now: number;
  /** The mean of the last seven days. */
  usual: number;
  /** Share of those hours in which it was lower, and higher, than now. */
  lower: number;
  higher: number;
}

/** The hourly payment now against those of a week; null without a week. */
export function paymentNow(payments: readonly Payment[], now: number | null): Payments | null {
  const past = payments.map((p) => p.rate);
  if (now === null || past.length <= 24) return null;
  const share = (is: (r: number) => boolean) => past.filter(is).length / past.length;
  return { now, usual: mean(past), lower: share((r) => r < now), higher: share((r) => r > now) };
}

export interface Trading {
  /** Of the last full hour and of the last four, as multiples of the average hour of 14 days. */
  lastHour: number;
  fourHours: number;
  /** The value of an average order in dollars: in the last four hours, and usually. */
  order: number;
  usualOrder: number;
}

/** How much is traded, and in what sizes. The running hour is not finished and does not count. */
export function tradingNow(hours: readonly Bar[]): Trading | null {
  if (hours.length <= 200) return null;
  const full = hours.slice(0, -1);
  const usual = mean(full.slice(-14 * 24).map((h) => h.v)) || 1;
  const size = (bars: readonly Bar[]) => bars.reduce((sum, h) => sum + h.v * h.c, 0) / (bars.reduce((sum, h) => sum + h.n, 0) || 1);
  const four = full.slice(-4);
  return { lastHour: full.at(-1)!.v / usual, fourHours: mean(four.map((h) => h.v)) / usual, order: size(four), usualOrder: size(full.slice(-14 * 24)) };
}

export class FlowRecord {
  private readonly file: string;
  private readings: Record<string, Reading[]> = {};

  constructor(file: string) {
    this.file = file;
    if (!existsSync(file)) return;
    try {
      this.readings = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Reading[]>;
    } catch {
      /* A damaged file only costs two days of readings. */
    }
  }

  note(symbol: string, open: number | null, price: number, now = Date.now()): void {
    if (!open || !(price > 0)) return;
    const known = (this.readings[symbol] ?? []).filter((r) => now - r.at < KEPT_MS);
    if (now - (known.at(-1)?.at ?? 0) >= EVERY_MS) known.push({ at: now, open, price });
    this.readings[symbol] = known;
  }

  /** After a split everything noted before is told in today's shares. `factor` says what a price of that time counts now. */
  restate(symbol: string, factor: (price: number, at: number) => number): void {
    this.readings[symbol] = (this.readings[symbol] ?? []).map((r) => {
      const f = factor(r.price, r.at);
      return f === 1 ? r : { at: r.at, open: r.open / f, price: r.price * f };
    });
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.readings));
  }

  /** Since `hours` ago; null when MATS was not running then. */
  since(symbol: string, hours: number, open: number | null, price: number, now = Date.now()): OpenChange | null {
    if (!open) return null;
    const then = now - hours * HOUR;
    const nearest = (this.readings[symbol] ?? []).reduce<Reading | null>(
      (best, r) => (!best || Math.abs(r.at - then) < Math.abs(best.at - then) ? r : best),
      null,
    );
    if (!nearest || Math.abs(nearest.at - then) > Math.max(10 * 60_000, 0.15 * hours * HOUR)) return null;
    return { hours, open: open / nearest.open - 1, price: price / nearest.price - 1 };
  }
}
