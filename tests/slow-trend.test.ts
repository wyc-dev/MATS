import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RiskEngine } from '../src/risk/engine.ts';
import {
  SlowTrend,
  TREND_LEVERAGE,
  TREND_STOP,
  TREND_TARGET,
  trendOf,
  trendSize,
  weekOf,
  type TrendDesk,
} from '../src/strategy/slow-trend.ts';
import { PaperTradingEngine } from '../src/trading/paper-engine.ts';
import { PortfolioTracker } from '../src/trading/portfolio.ts';

const DAY = 86_400_000;
/** `days` prices that move by the same share each day. */
const path_ = (days: number, daily: number) => Array.from({ length: days }, (_, i) => 100 * (1 + daily) ** i);
const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'slow-trend-')), 'state.json');

const MIDWEEK = Date.UTC(2026, 11, 23, 12);

describe('the rule', () => {
  it('goes with two of three: month, quarter, year', () => {
    expect(trendOf(path_(400, 0.001), false)).toMatchObject({ month: 1, quarter: 1, year: 1, side: 'buy' });
    expect(trendOf(path_(400, -0.001), false)).toMatchObject({ month: -1, quarter: -1, year: -1, side: 'sell' });
    // Up for a year, down for the last 40 days, still above the price of a quarter ago.
    const dip = [...path_(360, 0.003), ...path_(41, -0.002).slice(1).map((p) => (p / 100) * path_(360, 0.003).at(-1)!)];
    expect(trendOf(dip, false)).toMatchObject({ month: -1, quarter: 1, year: 1, side: 'buy' });
  });

  it('never sells shares short', () => {
    expect(trendOf(path_(400, -0.001), true)?.side).toBeNull();
  });

  it('needs a quarter of prices, and without a year both others must agree', () => {
    expect(trendOf(path_(91, 0.01), false)).toBeNull();
    expect(trendOf(path_(200, 0.001), false)).toMatchObject({ year: null, side: 'buy' });
    const turned = [...path_(150, 0.004), ...path_(35, -0.001).slice(1).map((p) => (p / 100) * path_(150, 0.004).at(-1)!)];
    expect(trendOf(turned, false)).toMatchObject({ month: -1, quarter: 1, year: null, side: null });
  });

  it('gives a market that moves a lot less money, and never more than half', () => {
    expect(trendSize(0.8, 1, 1)).toBeCloseTo(0.25);
    expect(trendSize(0.1, 1, 1)).toBe(0.5);
    expect(trendSize(0.1, 2, 1)).toBe(0.5);
    expect(trendSize(0.1, 10, 1)).toBeCloseTo(0.1);
    expect(trendSize(0.1, 2, 0.5)).toBe(0.25);
  });

  it('counts weeks from Monday, UTC', () => {
    const monday = Date.UTC(2026, 11, 21);
    expect(weekOf(monday)).toBe(monday);
    expect(weekOf(monday + 7 * DAY - 1)).toBe(monday);
    expect(weekOf(monday + 7 * DAY)).toBe(monday + 7 * DAY);
  });
});

describe('week by week', () => {
  const NOW = MIDWEEK;

  function setUp() {
    const held = new Map<string, 'buy' | 'sell'>();
    const done: string[] = [];
    const prices = new Map<string, number[] | null>();
    let refuse = false;
    const desk: TrendDesk = {
      closes: async (s) => prices.get(s) ?? null,
      neverShort: async (s) => s === 'xyz:SP500',
      sideOf: (s) => held.get(s) ?? null,
      open: async (s, side, size, why) => {
        if (refuse) return 'Insufficient margin';
        held.set(s, side);
        done.push(`open ${s} ${side} ${size.toFixed(2)} ${why}`);
        return null;
      },
      close: async (s) => {
        held.delete(s);
        done.push(`close ${s}`);
        return true;
      },
    };
    const where = file();
    return { held, done, prices, desk, where, trend: new SlowTrend(desk, where), refuse: (on: boolean) => (refuse = on) };
  }

  it('opens with the trend at once, then leaves it alone until Monday', async () => {
    const t = setUp();
    t.prices.set('btc', path_(400, 0.001));
    await t.trend.round(['btc'], 1, NOW);
    expect(t.done).toEqual(['open btc buy 0.50 Slow trend: month up, quarter up, year up.']);
    // Stopped out on Thursday: nothing more this week, also after a restart.
    t.held.delete('btc');
    await t.trend.round(['btc'], 1, NOW + DAY);
    await new SlowTrend(t.desk, t.where).round(['btc'], 1, NOW + DAY);
    expect(t.done).toHaveLength(1);
    await t.trend.round(['btc'], 1, NOW + 6 * DAY);
    expect(t.done).toHaveLength(2);
  });

  it('closes and turns when the majority turns; shares are only closed', async () => {
    const t = setUp();
    t.held.set('btc', 'buy').set('xyz:SP500', 'buy');
    t.prices.set('btc', path_(400, -0.001)).set('xyz:SP500', path_(400, -0.001));
    await t.trend.round(['btc', 'xyz:SP500'], 1, NOW);
    expect(t.done.map((d) => d.split(' ').slice(0, 3).join(' '))).toEqual(['close btc', 'open btc sell', 'close xyz:SP500']);
    expect(t.trend.view(['btc', 'xyz:SP500']).map((m) => m.side)).toEqual(['sell', null]);
  });

  it('tries again when prices were missing or the order was refused', async () => {
    const t = setUp();
    await t.trend.round(['btc'], 1, NOW);
    expect(t.trend.view(['btc'])).toEqual([]);
    t.prices.set('btc', path_(400, 0.001));
    t.refuse(true);
    await t.trend.round(['btc'], 1, NOW);
    expect(t.trend.view(['btc'])).toMatchObject([{ side: 'buy', month: 1, refused: 'Insufficient margin' }]);
    t.refuse(false);
    await t.trend.round(['btc'], 1, NOW);
    expect(t.done).toHaveLength(1);
    expect(t.trend.view(['btc'])[0]).not.toHaveProperty('refused');
  });

  it('stays out of a market that is too young', async () => {
    const t = setUp();
    t.prices.set('new', path_(50, 0.02));
    await t.trend.round(['new'], 1, NOW);
    expect(t.done).toEqual([]);
    expect(t.trend.view(['new'])).toMatchObject([{ side: null, month: null }]);
  });
});

describe('with practice money', () => {
  const open = async (side: 'buy' | 'sell') => {
    const portfolio = new PortfolioTracker();
    const paper = new PaperTradingEngine(portfolio, new RiskEngine());
    const start = portfolio.getPortfolio().totalEquity;
    paper.updatePrice('btc', 100);
    const [report] = await paper.executeDecision({
      action: side,
      symbol: 'btc',
      positionSizePct: 0.3,
      leverage: TREND_LEVERAGE,
      stopLossPct: TREND_STOP,
      takeProfitPct: TREND_TARGET,
      exact: true,
      rationale: 'Slow trend: month up, quarter up, year up.',
      entryThesis: 'Slow trend: month up, quarter up, year up.',
      urgency: 'soon',
    });
    expect(report!.error).toBeUndefined();
    /** The price goes `share` for the trade (+) or against it (-). What the account made since the start. */
    const move = (share: number) => {
      paper.updatePrice('btc', 100 * (1 + (side === 'buy' ? share : -share)));
      return { isOpen: portfolio.hasPosition('btc'), made: (portfolio.getPortfolio().totalEquity - start) / start };
    };
    return move;
  };

  it.each(['buy', 'sell'] as const)('a %s ends at its stop, and a tenth of its size is lost', async (side) => {
    const move = await open(side);
    expect(move(-0.09).isOpen).toBe(true);
    const { isOpen, made } = move(-0.102);
    expect(isOpen).toBe(false);
    // 30 % of the account, 10 % against it: 3 %, and the fees and the last bit of the fall.
    expect(made).toBeLessThan(-0.03);
    expect(made).toBeGreaterThan(-0.0315);
  });

  it('ends at its stop also when the price jumped far beyond it while the computer was asleep', async () => {
    vi.useFakeTimers({ now: MIDWEEK });
    const move = await open('buy');
    vi.setSystemTime(MIDWEEK + 8 * 3_600_000);
    expect(move(-0.2).isOpen).toBe(true); // one price may be a mistake of the feed
    vi.setSystemTime(MIDWEEK + 8 * 3_600_000 + 30_000);
    const { isOpen, made } = move(-0.21);
    expect(isOpen).toBe(false);
    expect(made).toBeLessThan(-0.06); // what the jump really cost, not what the stop promised
    vi.useRealTimers();
  });

  it.each(['buy', 'sell'] as const)('a %s ends at its target', async (side) => {
    const move = await open(side);
    for (const share of [0.08, 0.16, 0.24]) expect(move(share).isOpen).toBe(true);
    const { isOpen, made } = move(0.252);
    expect(isOpen).toBe(false);
    expect(made).toBeGreaterThan(0.073);
  });
});
