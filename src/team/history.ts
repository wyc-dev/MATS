// ─── What Hyperliquid remembers about a market ───
// A hundred days of hours, a year of days and a week of hourly payments between
// buyers and sellers. Loaded once, then only what is new. Prices from before a
// split are told in today's shares.

import type { Candle } from '../data/candle-cache.ts';
import { inTodaysShares, isShare, splitBetween } from '../data/splits.ts';
import { createLogger } from '../observability/logger.ts';
import { HOUR } from './conditions.ts';

const log = createLogger({ phase: 'team-history' });

const DAY = 24 * HOUR;
const HOURS_KEPT = 100 * 24;
const DAYS_KEPT = 370;
const PAYMENTS_KEPT_MS = 7 * DAY;
const DAYS_FRESH_MS = 6 * HOUR;

export interface Bar extends Candle {
  /** How many trades there were. */
  n: number;
}

/** One hourly payment: positive when buyers pay sellers. `premium`: how far the price stood above the index. */
export interface Payment {
  at: number;
  rate: number;
  premium: number;
}

type Raw = Record<string, unknown>;
export type AskHyperliquid = (body: unknown) => Promise<unknown>;

interface Known {
  hours: Bar[];
  /** Older days as the exchange tells them, the last hundred made of the hours: only there is a split in the middle of a day seen. */
  days: Bar[];
  daysTold: Bar[];
  daysAt: number;
  payments: Payment[];
}

const toBar = (raw: Raw): Bar => ({
  t: Number(raw['t']),
  o: Number(raw['o']),
  h: Number(raw['h']),
  l: Number(raw['l']),
  c: Number(raw['c']),
  v: Number(raw['v']) || 0,
  n: Number(raw['n']) || 0,
});
const rows = (answer: unknown): Raw[] => (Array.isArray(answer) ? (answer as Raw[]) : []);

/** Old entries, with the new ones in place of those from the same time on. */
function joined<T>(old: readonly T[], fresh: readonly T[], timeOf: (x: T) => number, oldest: number): T[] {
  const from = fresh.length > 0 ? timeOf(fresh[0]!) : Infinity;
  return [...old.filter((x) => timeOf(x) < from), ...fresh].filter((x) => timeOf(x) >= oldest);
}

/** Whole days made of hours, the running one last. */
export function daysOf(hours: readonly Bar[]): Bar[] {
  const days = new Map<number, Bar>();
  for (const { t, o, h, l, c, v, n } of hours) {
    const start = t - (t % DAY);
    const day = days.get(start);
    if (day) Object.assign(day, { h: Math.max(day.h, h), l: Math.min(day.l, l), c, v: day.v + v, n: day.n + n });
    else days.set(start, { t: start, o, h, l, c, v, n });
  }
  const from = hours[0]?.t ?? 0;
  return [...days.values()].filter((d) => d.t >= from);
}

/** The price at a past moment, between the open and the close of its hour. */
export function priceIn(hours: readonly Candle[], at: number): number | null {
  const bar = hours.findLast((b) => b.t <= at);
  if (!bar || at >= bar.t + HOUR) return null;
  return bar.o + (bar.c - bar.o) * ((at - bar.t) / HOUR);
}

export class MarketHistory {
  private readonly known = new Map<string, Known>();
  private readonly ask: AskHyperliquid;

  constructor(ask: AskHyperliquid) {
    this.ask = ask;
  }

  /** Brings one market up to date. What cannot be loaded stays as it was. */
  async refresh(coin: string, now = Date.now()): Promise<void> {
    const old = this.known.get(coin) ?? { hours: [], days: [], daysTold: [], daysAt: 0, payments: [] };
    const bars = async (interval: '1h' | '1d', startTime: number) =>
      rows(await this.ask({ type: 'candleSnapshot', req: { coin, interval, startTime, endTime: now } }))
        .map(toBar)
        .filter((b) => b.c > 0 && b.h >= b.l);
    const load = async <T>(what: string, run: () => Promise<T[]>): Promise<T[] | null> => {
      try {
        return await run();
      } catch (err) {
        log.warn(`${coin}: ${what} could not be loaded: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    };
    const daysDue = now - old.daysAt > DAYS_FRESH_MS;
    const [hours, days, payments] = await Promise.all([
      load('hours', () => bars('1h', old.hours.at(-1)?.t ?? now - HOURS_KEPT * HOUR)),
      daysDue ? load('days', () => bars('1d', now - DAYS_KEPT * DAY)) : null,
      load('payments', async () =>
        rows(await this.ask({ type: 'fundingHistory', coin, startTime: (old.payments.at(-1)?.at ?? now - PAYMENTS_KEPT_MS) + 1 })).map((raw) => ({
          at: Number(raw['time']),
          rate: Number(raw['fundingRate']),
          premium: Number(raw['premium']),
        })),
      ),
    ]);
    const allHours = inTodaysShares(coin, joined(old.hours, hours ?? [], (b) => b.t, now - HOURS_KEPT * HOUR));
    const daysTold = days?.length ? days : old.daysTold;
    const lastDays = daysOf(allHours);
    const older = daysTold.filter((d) => d.t < (lastDays[0]?.t ?? Infinity));
    this.known.set(coin, {
      hours: allHours,
      days: inTodaysShares(coin, [...older, ...lastDays]),
      daysTold,
      daysAt: days?.length ? now : old.daysAt,
      payments: joined(old.payments, payments ?? [], (p) => p.at, now - PAYMENTS_KEPT_MS),
    });
  }

  /** The hours, the running one last. */
  hours(coin: string): readonly Bar[] {
    return this.known.get(coin)?.hours ?? [];
  }

  days(coin: string): readonly Bar[] {
    return this.known.get(coin)?.days ?? [];
  }

  payments(coin: string): readonly Payment[] {
    return this.known.get(coin)?.payments ?? [];
  }

  priceAt(coin: string, at: number): number | null {
    return priceIn(this.hours(coin), at);
  }

  /** What a price noted at that time counts in today's shares, as a factor; nearly always 1. */
  splitSince(coin: string, price: number, at: number): number {
    const then = isShare(coin) && this.hours(coin).findLast((b) => b.t <= at);
    return then ? splitBetween(coin, price, then.c) : 1;
  }
}
