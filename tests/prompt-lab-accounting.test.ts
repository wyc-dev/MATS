import { describe, expect, it } from 'vitest';
import {
  evaluateOpenPositionAction,
  simulateEpisodeNoTrail,
  simulateEpisodeTrade,
  summarizeSimResults,
  type OpenPositionScenario,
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
    ema20AtrZ: 1.0,
    ema20VsEma50Pct: 0.008,
    pullbackFrom8hExtremeAtr: 0.5,
    btcMom4hPct: 0.018,
    btcMom24hPct: 0.03,
    btcRegime: 'bull',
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
    expect(s.longTrades).toBe(2);
    expect(s.shortTrades).toBe(0);
  });

  it('supports No-Trail comparison and evaluates open-position HOLD vs CLOSE accurately', () => {
    const t0 = 1_760_000_000_000;
    const ep = makeBaseEpisode({
      entryBarOpen: 100,
      entryBarTimeMs: t0,
      atr1hPct: 0.01,
      forward15m: [
        { t: t0, T: t0 + 900_000, o: 100, h: 102.2, l: 99.8, c: 102.0, v: 10 },
        { t: t0 + 900_000, T: t0 + 1_800_000, o: 102, h: 102.3, l: 100.3, c: 100.5, v: 10 },
        { t: t0 + 1_800_000, T: t0 + 2_700_000, o: 100.5, h: 105.5, l: 100.4, c: 105.0, v: 10 },
      ],
    });
    const dec = { action: 'buy' as const, confidence: 0.7, stopLossPct: 0.02, takeProfitPct: 0.05, rationale: 'runner' };
    // Runner-Trail (2.5 ATR activate) lets a +2.2% spike pull back to +0.5% without choking it before TP!
    const tr = simulateEpisodeTrade(ep, dec);
    const nt = simulateEpisodeNoTrail(ep, dec);
    expect(tr.exitReason).toBe('tp');
    expect(nt.exitReason).toBe('tp');

    const sc: OpenPositionScenario = {
      id: 'm1',
      split: 'train',
      symbol: 'BTC',
      category: 'broken_loser',
      expectedAction: 'close',
      side: 'buy',
      entryPrice: 100,
      currentPrice: 97,
      unrealizedPnlPct: -0.03,
      stopLossPrice: 94,
      takeProfitPrice: 105,
      holdHours: 4,
      decisionTimeMs: t0,
      atr1hPct: 0.01,
      shockRatio: 1.5,
      mom1hPct: -0.01,
      mom4hPct: -0.03,
      mom24hPct: -0.05,
      ema20AtrZ: -1.8,
      fundingRateHourly: 0.0001,
      btcMom4hPct: -0.03,
      btcRegime: 'bear',
      history1h: [],
      forward15m: [{ t: t0, T: t0 + 900_000, o: 97, h: 97.1, l: 94.5, c: 95, v: 10 }],
      forwardFunding: [],
    };
    const closed = evaluateOpenPositionAction(sc, 'close');
    const held = evaluateOpenPositionAction(sc, 'hold');
    expect(closed.correct).toBe(true);
    expect(closed.realizedDeltaBps).toBeGreaterThan(0);
    expect(held.correct).toBe(false);
    expect(held.realizedDeltaBps).toBeLessThan(0);
  });
});
