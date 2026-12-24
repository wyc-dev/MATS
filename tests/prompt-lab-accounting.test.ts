import { describe, expect, it } from 'vitest';
import {
  simulateEpisodeTrade,
  summarizeSimResults,
  type SimEpisode,
} from '../src/backtest/hl-mainnet-sim.ts';

function makeBaseEpisode(overrides?: Partial<SimEpisode>): SimEpisode {
  const t0 = 1_760_000_000_000;
  return {
    id: 'test-ep',
    split: 'train',
    symbol: 'BTC',
    regime: 'trending_up',
    decisionTimeMs: t0,
    decisionBarClose: 100,
    entryBarOpen: 100,
    entryBarTimeMs: t0 + 1,
    atr1hPct: 0.01,
    mom15mPct: 0.004,
    mom1hPct: 0.01,
    mom4hPct: 0.025,
    mom24hPct: 0.05,
    shockRatio: 1.0,
    rangePosition24h: 0.7,
    fundingRateHourly: 0.0001,
    recentFundingAvg8h: 0.0001,
    supportLevel: 95,
    resistanceLevel: 103,
    volumeRatio1h: 1.2,
    ema20DistPct: 0.01,
    history1h: [],
    forward15m: [],
    forwardFunding: [],
    ...overrides,
  };
}

describe('Hyperliquid mainnet realistic paper simulator accounting', () => {
  it('fills at next-bar open, applies worst-case SL gap fill, real HL fees, funding, and 2x stress', () => {
    const t0 = 1_760_000_000_000;
    const ep = makeBaseEpisode({
      decisionBarClose: 100,
      entryBarOpen: 101, // Next bar opens higher — entry MUST use 101, not 100
      entryBarTimeMs: t0,
      forward15m: [
        { t: t0, T: t0 + 900_000, o: 101, h: 101.2, l: 100.5, c: 100.8, v: 10 },
        // Gap down well past 2% SL (98.98) -> fills at 96 (worse open price)
        { t: t0 + 900_000, T: t0 + 1_800_000, o: 96, h: 98, l: 95, c: 97, v: 20 },
      ],
      forwardFunding: [
        { time: t0 + 300_000, fundingRate: 0.0002 }, // Long pays 2 bps
      ],
    });

    const res = simulateEpisodeTrade(ep, {
      action: 'buy',
      confidence: 0.7,
      stopLossPct: 0.02,
      takeProfitPct: 0.05,
      leverage: 2,
      positionSizePct: 0.05,
      rationale: 'test gap fill',
    }, { useTrailingStop: false });

    expect(res.exitReason).toBe('sl_gap');
    expect(res.grossReturnBps).toBeCloseTo(((96 - 101) / 101) * 10_000, 3);
    expect(res.feeBps).toBeCloseTo(4.5 * (1 + 96 / 101), 2);
    expect(res.fundingBps).toBeCloseTo(2.0, 3);
    expect(res.slippageBps).toBeCloseTo(3.0, 3); // entry + market SL exit
    expect(res.doubleCostNetBps).toBeLessThan(res.netReturnBps);
  });

  it('uses conservative same-bar tiebreak (SL before TP) when both touch inside one candle', () => {
    const t0 = 1_760_000_000_000;
    const ep = makeBaseEpisode({
      entryBarOpen: 100,
      entryBarTimeMs: t0,
      forward15m: [
        { t: t0, T: t0 + 900_000, o: 100, h: 108, l: 95, c: 104, v: 50 },
      ],
    });

    const res = simulateEpisodeTrade(ep, {
      action: 'buy',
      confidence: 0.8,
      stopLossPct: 0.02,
      takeProfitPct: 0.05,
      leverage: 2,
      rationale: 'both touched',
    }, { useTrailingStop: false });

    expect(res.exitReason).toBe('sl');
    expect(res.netReturnBps).toBeLessThan(0);
  });

  it('summarizes win/loss asymmetry, profit factor, hold rate, and regime breakdowns accurately', () => {
    const t0 = 1_760_000_000_000;
    const winEp = makeBaseEpisode({
      id: 'w1',
      entryBarOpen: 100,
      entryBarTimeMs: t0,
      forward15m: [{ t: t0, T: t0 + 900_000, o: 100, h: 106, l: 99.5, c: 105.5, v: 10 }],
    });
    const lossEp = makeBaseEpisode({
      id: 'l1',
      regime: 'shock_volatility',
      entryBarOpen: 100,
      entryBarTimeMs: t0,
      forward15m: [{ t: t0, T: t0 + 900_000, o: 100, h: 100.5, l: 97, c: 97.5, v: 10 }],
    });
    const holdEp = makeBaseEpisode({ id: 'h1', regime: 'choppy_range' });

    const r1 = simulateEpisodeTrade(winEp, { action: 'buy', confidence: 0.7, stopLossPct: 0.02, takeProfitPct: 0.05, rationale: 'w' }, { useTrailingStop: false });
    const r2 = simulateEpisodeTrade(lossEp, { action: 'buy', confidence: 0.7, stopLossPct: 0.02, takeProfitPct: 0.05, rationale: 'l' }, { useTrailingStop: false });
    const r3 = simulateEpisodeTrade(holdEp, { action: 'hold', confidence: 0.6, rationale: 'skip chop' });

    const s = summarizeSimResults([r1, r2, r3]);
    expect(s.episodes).toBe(3);
    expect(s.trades).toBe(2);
    expect(s.holds).toBe(1);
    expect(s.winRate).toBeCloseTo(0.5, 4);
    expect(s.winLossRatio).not.toBeNull();
    expect(s.winLossRatio!).toBeGreaterThan(2.0);
    expect(s.profitFactor!).toBeGreaterThan(2.0);
    expect(s.chopRegimeTrades).toBe(0);
    expect(s.shockRegimeNetBps).toBeLessThan(0);
  });
});
