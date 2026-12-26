import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inTodaysShares, splitBetween } from '../src/data/splits.ts';
import { HOUR, longWay } from '../src/team/conditions.ts';
import { FlowRecord } from '../src/team/flow.ts';
import { daysOf, MarketHistory, type Bar } from '../src/team/history.ts';
import { JUDGED_AFTER, Scoreboard } from '../src/team/scoreboard.ts';
import { Books } from '../src/trading/books.ts';

const DAY = 24 * HOUR;
const SNDK = 'xyz:SNDK';
/** The last hour in the old shares was the 21st of the day before; the market stood still for three hours. */
const SPLIT_AT = Date.UTC(2026, 10, 20, 1);
const NOW = SPLIT_AT + 5 * HOUR;
let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'mats-split-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const bar = (t: number, o: number, c: number): Bar => ({ t, o, c, h: Math.max(o, c) * 1.01, l: Math.min(o, c) * 0.99, v: 800, n: 10 });
/** 95 days that rise slowly to 753, three empty hours, then an eighth of it. The exchange never corrects the old ones. */
function hoursAsTold(until = NOW): Bar[] {
  const told: Bar[] = [];
  const last = SPLIT_AT - 4 * HOUR;
  for (let t = SPLIT_AT - 95 * DAY; t <= last; t += HOUR) {
    const at = (x: number) => 753 * (1 - (0.0001 * (last - x)) / HOUR);
    told.push(bar(t, at(t - HOUR), at(t)));
  }
  for (let t = SPLIT_AT; t <= until; t += HOUR) told.push({ ...bar(t, t === SPLIT_AT ? 92.6 : 93, 93), v: 6_400 });
  return told;
}
/** What Hyperliquid would answer at this moment. */
const told = (now: () => number) => (body: unknown) => {
  const { type, req } = body as { type: string; req?: { interval: string; startTime: number } };
  if (type !== 'candleSnapshot') return Promise.resolve([]);
  const hours = hoursAsTold(now()).filter((b) => b.t <= now());
  return Promise.resolve((req!.interval === '1h' ? hours : daysOf(hours)).filter((b) => b.t >= req!.startTime));
};

describe('a price in the shares of the next one', () => {
  it('is changed by what companies do, not by what markets do', () => {
    expect(splitBetween(SNDK, 753.69, 92.58)).toBe(1 / 8);
    expect(splitBetween(SNDK, 100, 68)).toBe(1 / 1.5);
    expect(splitBetween(SNDK, 100, 34)).toBe(1 / 3);
    expect(splitBetween(SNDK, 2, 19.5)).toBe(10);
    expect(splitBetween(SNDK, 100, 75)).toBe(1);
    expect(splitBetween(SNDK, 100, 135)).toBe(1);
    // A number no company chooses is taken as it is.
    expect(splitBetween(SNDK, 1000, 1)).toBeCloseTo(0.001);
    for (const wrong of [0, NaN, -5]) expect([splitBetween(SNDK, wrong, 100), splitBetween(SNDK, 100, wrong)]).toEqual([1, 1]);
  });

  it('is never changed for a coin, which can really lose half of its value', () => {
    expect(splitBetween('HYPE', 100, 40)).toBe(1);
    const crash = [bar(0, 100, 100), bar(HOUR, 45, 44)];
    expect(inTodaysShares('HYPE', crash)).toEqual(crash);
  });

  it('brings every older bar down, also over two splits, and leaves the value traded as it was', () => {
    const bars = [bar(0, 1600, 1600), bar(HOUR, 800, 808), bar(2 * HOUR, 101, 100), bar(3 * HOUR, 100, 99)];
    const [first, second, third, last] = inTodaysShares(SNDK, bars);
    expect(first).toMatchObject({ o: 100, c: 100, v: 800 * 16 });
    expect(second).toMatchObject({ o: 100, c: 101, v: 6_400 });
    expect(second!.h).toBeCloseTo(102.01);
    expect([third, last]).toEqual(bars.slice(2));
  });
});

describe('the history of a market whose shares were split', () => {
  it('is told in today’s shares, loaded at once or while MATS runs', async () => {
    let now = SPLIT_AT - 5 * HOUR;
    const running = new MarketHistory(told(() => now));
    await running.refresh(SNDK, now);
    expect(running.hours(SNDK).at(-1)!.c).toBeGreaterThan(740);
    for (now = SPLIT_AT; now <= NOW; now += HOUR / 2) await running.refresh(SNDK, now);
    now = NOW;
    const fresh = new MarketHistory(told(() => now));
    await fresh.refresh(SNDK, now);
    for (const history of [running, fresh]) {
      const closes = history.hours(SNDK).map((h) => h.c);
      expect(Math.max(...closes)).toBeLessThan(95);
      expect(history.priceAt(SNDK, SPLIT_AT - 4.5 * HOUR)).toBeCloseTo(753 / 8, 0);
      expect(history.splitSince(SNDK, 753, SPLIT_AT - 4 * HOUR)).toBe(1 / 8);
      // In the hours without a trade the last bar before counts.
      expect(history.splitSince(SNDK, 753, SPLIT_AT - HOUR)).toBe(1 / 8);
      expect(history.splitSince(SNDK, 93, NOW)).toBe(1);
      // Up over a month and a quarter, not down by 85 %.
      expect(longWay(history.days(SNDK), 93)).toMatchObject({ way: 1 });
    }
    expect(running.hours(SNDK)).toEqual(fresh.hours(SNDK));
  });

  it('makes days of the hours, so that a split in the middle of a day does not hide in one bar', async () => {
    const at = SPLIT_AT + 11 * HOUR;
    const hours = [...Array.from({ length: 10 * 24 }, (_, i) => bar(at - (10 * 24 - i) * HOUR, 750, 750)), bar(at, 94, 94)];
    const days = [{ ...bar(at - (at % DAY), 750, 94), l: 94 }, ...Array.from({ length: 200 }, (_, i) => bar(at - (at % DAY) - (i + 1) * DAY, 750, 750))].toReversed();
    const history = new MarketHistory((b) => Promise.resolve((b as { req?: { interval: string } }).req?.interval === '1h' ? hours : (b as { type: string }).type === 'candleSnapshot' ? days : []));
    await history.refresh(SNDK, at + 60_000);
    const all = history.days(SNDK);
    expect(all).toHaveLength(201);
    expect(all.every((d) => d.c > 90 && d.c < 95 && d.h < 100)).toBe(true);
    // Twelve hours of the running day in old shares, one in new ones.
    expect(all.at(-1)).toMatchObject({ c: 94, v: 12 * 6_400 + 800 });
  });
});

describe('what MATS has written down before the split', () => {
  it('judges a view by the shares of its time', () => {
    const board = new Scoreboard(join(folder, 'record.json'), () => 'some-ai');
    const at = SPLIT_AT - 4.5 * HOUR;
    board.note([{ at, symbol: SNDK, member: 'fractal_momentum_sentinel', view: 'up', strength: 0.6, condition: 'rising', price: 752, expected: 0.01, cost: 0.0002 }], at);
    // 94 then, 94.94 four hours later: one probable move up, not a fall of 87 %.
    board.judge((_, when) => (when === at ? 94 : 94.94), at + JUDGED_AFTER);
    expect(board.recordOf('fractal_momentum_sentinel', at + JUDGED_AFTER)).toMatchObject({ judged: 1, right: 1 });
  });

  it('compares how much is open in the same shares', () => {
    const flow = new FlowRecord(join(folder, 'flow.json'));
    flow.note(SNDK, 1_000, 752, NOW - 24 * HOUR);
    flow.note(SNDK, 1_100, 752, NOW - 4 * HOUR);
    flow.restate(SNDK, (price) => splitBetween(SNDK, price, 93));
    flow.restate(SNDK, (price) => splitBetween(SNDK, price, 93));
    const day = flow.since(SNDK, 24, 8_800, 94, NOW)!;
    expect(day.open).toBeCloseTo(0.1);
    expect(day.price).toBeCloseTo(0);
  });
});

describe('an open trade whose shares are split', () => {
  const opened = () => {
    const books = new Books();
    books.open({ symbol: SNDK, side: 'buy', quantity: 1, price: 740, leverage: 3, stops: { sl: 720, tp: 780 } });
    books.price(SNDK, 752);
    return books;
  };

  it('is not lost: it waits, then goes on in the new shares, worth the same', () => {
    const books = opened();
    const before = books.equity();
    for (const price of [92.6, 92.7, 92.6]) books.price(SNDK, price);
    expect(books.fits(SNDK, 92.6)).toBe(false);
    expect(books.tradeIn(SNDK, 'paper')).toMatchObject({ currentPrice: 752 });
    books.split(SNDK, 'paper', 1 / 8);
    expect(books.tradeIn(SNDK, 'paper')).toMatchObject({ quantity: 8, averageEntryPrice: 92.5, currentPrice: 94, stopLossPrice: 90, takeProfitPrice: 97.5, originalStopLossPrice: 90, bestPrice: 94, worstPrice: 92.5 });
    expect(books.equity()).toBeCloseTo(before);
    expect(books.fits(SNDK, 92.6)).toBe(true);
    books.price(SNDK, 93);
    expect(books.tradeIn(SNDK, 'paper')).toMatchObject({ currentPrice: 93 });
    books.price(SNDK, 89.9);
    expect(books.closedTrades('paper')).toMatchObject([{ closeReason: 'sl_tp', entryPrice: 92.5, quantity: 8 }]);
  });

  it('is closed after a quarter of an hour when nobody has split anything: the market has really fallen', () => {
    const books = opened();
    const clock = Date.now;
    try {
      books.price(SNDK, 400);
      Date.now = () => clock() + 14 * 60_000;
      books.price(SNDK, 400);
      expect(books.openTrades('paper')).toHaveLength(1);
      Date.now = () => clock() + 16 * 60_000;
      books.price(SNDK, 400);
      expect(books.closedTrades('paper')).toMatchObject([{ closeReason: 'sl_tp', exitPrice: 400 }]);
    } finally {
      Date.now = clock;
    }
  });
});
