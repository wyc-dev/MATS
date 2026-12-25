import { describe, it, expect } from 'vitest';
import {
  reentryNet,
  shouldAllowWinnerReentry,
  sideTurned,
  evaluateMarketReentry,
} from '../src/lib/market-reentry.ts';
import {
  benjaminiHochberg,
  deflatedSharpe,
  blockPermutationTest,
  applyResearchGates,
  evaluateHalfYearProof,
} from '../src/edge/research-gates.ts';
import { shouldApplyBreakeven } from '../src/lib/breakeven-protection.ts';
import { HL_TAKER_FEE_RATE } from '../src/trading/cost-model.ts';

describe('platform gates, market-reentry, and fee-adjusted breakeven', () => {
  it('evaluates winner re-entry and loss cooldown deterministically', () => {
    const goodExit = { reopen: 'buy' as const, backBps: 30, minutes: 20 };
    expect(reentryNet(goodExit, 9, [2, 5])).toBe(16);
    expect(shouldAllowWinnerReentry(goodExit, 9, 60, 5)).toBe(true);
    expect(shouldAllowWinnerReentry({ reopen: 'buy', backBps: 10, minutes: 20 }, 9, 60, 5)).toBe(false);
    expect(shouldAllowWinnerReentry(goodExit, 9, 10, 5)).toBe(false);

    // Loss cooldown symmetric check for short ('sell')
    const shortLoss = { reopen: 'sell' as const, minutes: 120, netBps: -40, run: 1 };
    expect(sideTurned({ hourPct: -0.5, h4Pct: -1.5, dayPct: -2.0, atrBps: 80 }, shortLoss, 60, 10)).toBe(true);
    expect(sideTurned({ hourPct: 0.5, h4Pct: -1.5, dayPct: -2.0, atrBps: 80 }, shortLoss, 60, 10)).toBe(false);

    expect(
      evaluateMarketReentry({
        side: 'sell',
        horizonMinutes: 60,
        costBps: 10,
        recentLoss: shortLoss,
        tape: { hourPct: -0.1, h4Pct: -0.2, dayPct: -0.5, atrBps: 80 },
      }),
    ).toMatchObject({ allowed: false, reason: 'loss_cooldown' });

    expect(
      evaluateMarketReentry({
        side: 'sell',
        horizonMinutes: 60,
        costBps: 10,
        recentLoss: shortLoss,
        tape: { hourPct: -0.5, h4Pct: -1.5, dayPct: -2.0, atrBps: 80 },
      }),
    ).toMatchObject({ allowed: true, reason: 'loss_cooldown_cleared' });

    expect(
      evaluateMarketReentry({
        side: 'buy',
        horizonMinutes: 60,
        costBps: 10,
        impactBps: 2,
        exit: { reopen: 'buy', backBps: 8, minutes: 15 },
      }),
    ).toMatchObject({ allowed: false, reason: 'worse_than_exit', reentryNetBps: -4 });

    expect(
      evaluateMarketReentry({
        side: 'buy',
        horizonMinutes: 60,
        costBps: 10,
        exit: { reopen: 'buy', backBps: 25, minutes: 15 },
      }),
    ).toMatchObject({ allowed: true, reason: 'winner_reentry_net_positive', reentryNetBps: 15 });

    expect(
      evaluateMarketReentry({ side: 'buy', horizonMinutes: 60, costBps: 10 }),
    ).toMatchObject({ allowed: true, reason: 'no_reentry_restriction', reentryNetBps: null });
  });

  it('runs BH FDR, DSR, seeded block permutation, and joint research gates', () => {
    const bh = benjaminiHochberg([0.001, 0.02, 0.25, 0.8], 0.05);
    expect(bh.rejected).toEqual([true, true, false, false]);
    expect(bh.adjusted[0]!).toBeLessThan(0.01);

    // DSR returns null under minObservations
    expect(deflatedSharpe({ returns: [1, 2, 3], trials: 5, sharpeVariance: 0.1 })).toBeNull();
    const strongReturns = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 1.5 : 1.0));
    const strongDsr = deflatedSharpe({ returns: strongReturns, trials: 5, sharpeVariance: 0.05 });
    expect(strongDsr).not.toBeNull();
    expect(strongDsr!.deflated).toBeGreaterThan(0.95);

    const flatPerm = blockPermutationTest(
      [{ exposure: [0, 0, 0, 0], returns: [0.01, -0.02, 0.03, -0.01] }],
      { blockLength: 2, permutations: 200, seed: 42 },
    );
    expect(flatPerm.pValue).toBe(1);

    // Aligned blocks yield reproducible low p-value
    const exposure = Array.from({ length: 96 }, (_, i) => (Math.floor(i / 24) % 2 === 0 ? 1 : -1));
    const returns = exposure.map((e, i) => e * (0.01 + (i % 3) * 0.001));
    const p1 = blockPermutationTest([{ exposure, returns }], { blockLength: 24, permutations: 200, seed: 7 });
    const p2 = blockPermutationTest([{ exposure, returns }], { blockLength: 24, permutations: 200, seed: 7 });
    expect(p1).toEqual(p2);
    expect(p1.pValue).toBeLessThan(0.5);

    const [passCand, failDoubleCost] = applyResearchGates([
      {
        id: 'strong',
        trials: 2,
        sharpeVariance: 0.02,
        venues: [
          {
            venue: 'hl',
            trades: 40,
            expectancyPct: 0.8,
            expectancyUsd: 120,
            tradeReturnsPct: strongReturns,
            timing: { statistic: 0.4, pValue: 0.001 },
            doubleCosts: { trades: 40, expectancyPct: 0.4, expectancyUsd: 60 },
          },
        ],
      },
      {
        id: 'weak-costs',
        trials: 2,
        sharpeVariance: 0.02,
        venues: [
          {
            venue: 'hl',
            trades: 40,
            expectancyPct: 0.3,
            expectancyUsd: 40,
            tradeReturnsPct: strongReturns,
            timing: { statistic: 0.3, pValue: 0.002 },
            doubleCosts: { trades: 40, expectancyPct: -0.1, expectancyUsd: -10 },
          },
        ],
      },
    ]);
    expect(passCand!.passes).toBe(true);
    expect(failDoubleCost!.passes).toBe(false);
    expect(failDoubleCost!.failed).toContain('twice the costs');
  });

  it('enforces half-year proof thresholds (>=20 weeks and weekly t >= 3)', () => {
    const strongWeeks = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 1.2 : 0.8));
    expect(evaluateHalfYearProof({ weeklyGains: strongWeeks })).toMatchObject({
      accepted: true,
      weeks: 20,
      reason: 'passed',
    });
    expect(evaluateHalfYearProof({ weeklyGains: strongWeeks.slice(0, 10) })).toMatchObject({
      accepted: false,
      reason: 'insufficient_weeks',
    });
    expect(evaluateHalfYearProof({ weeklyGains: [...strongWeeks.slice(0, 19), Number.NaN] })).toMatchObject({
      accepted: false,
      reason: 'non_finite',
    });
    const noisyWeeks = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 1.0 : -0.9));
    expect(evaluateHalfYearProof({ weeklyGains: noisyWeeks })).toMatchObject({
      accepted: false,
      reason: 'below_min_t',
    });
  });

  it('adds round-trip taker fee buffer to breakeven-protection stops', () => {
    const entry = 100;
    const expectedLongSL = entry * (1 + 2 * HL_TAKER_FEE_RATE);
    const expectedShortSL = entry * (1 - 2 * HL_TAKER_FEE_RATE);

    const longMove = shouldApplyBreakeven({
      side: 'buy',
      profitMarginPct: 0.02,
      peakMarginPct: 0.025,
      isTrendAligned: false,
      currentStopLoss: 98,
      entryPrice: entry,
    });
    expect(longMove.shouldMove).toBe(true);
    expect(longMove.newStopLoss).toBeCloseTo(expectedLongSL, 10);

    const shortMove = shouldApplyBreakeven({
      side: 'sell',
      profitMarginPct: 0.02,
      peakMarginPct: 0.025,
      isTrendAligned: false,
      currentStopLoss: 102,
      entryPrice: entry,
    });
    expect(shortMove.shouldMove).toBe(true);
    expect(shortMove.newStopLoss).toBeCloseTo(expectedShortSL, 10);

    // Respects trend-aligned bypass
    expect(
      shouldApplyBreakeven({
        side: 'buy',
        profitMarginPct: 0.03,
        peakMarginPct: 0.04,
        isTrendAligned: true,
        currentStopLoss: 98,
        entryPrice: entry,
      }).shouldMove,
    ).toBe(false);

    // Already at fee-adjusted breakeven -> no move
    expect(
      shouldApplyBreakeven({
        side: 'buy',
        profitMarginPct: 0.03,
        peakMarginPct: 0.04,
        isTrendAligned: false,
        currentStopLoss: expectedLongSL,
        entryPrice: entry,
      }).shouldMove,
    ).toBe(false);
  });
});
