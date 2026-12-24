import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EpisodeVectorMemory,
  EPISODE_FEATURE_DIM,
  encodeEpisodeFeatures,
} from '../src/evolution/episode-vector-memory.ts';
import { EvolutionOrchestrator } from '../src/evolution/index.ts';
import { assertBootstrappedSource } from '../src/evolution/se-bootstrap-guard.ts';
import {
  checkRootCommandPromptRules,
  parseRiskPreference,
  verifyDecisionAgainstRootPrompt,
} from '../src/runtime/root-prompt-rules.ts';
import type { GateCandidate } from '../src/edge/research-gates.ts';

function makePassingGateCandidate(): GateCandidate {
  // 40 strongly positive low-variance trades yielding high DSR + passing all 4 gates
  const returns = Array.from({ length: 40 }, (_, i) => (i % 5 === 0 ? -0.4 : 2.2));
  return {
    id: 'strong-candidate',
    trials: 2,
    sharpeVariance: 0.05,
    venues: [
      {
        venue: 'hyperliquid',
        trades: 40,
        expectancyPct: 1.68,
        expectancyUsd: 16.8,
        tradeReturnsPct: returns,
        timing: { statistic: 4.5, pValue: 0.001 },
        doubleCosts: { trades: 40, expectancyPct: 1.4, expectancyUsd: 14.0 },
      },
    ],
  };
}

function makeNoiseGateCandidate(): GateCandidate {
  const returns = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 0.5 : -0.6));
  return {
    id: 'noise-candidate',
    trials: 10,
    sharpeVariance: 0.5,
    venues: [
      {
        venue: 'hyperliquid',
        trades: 40,
        expectancyPct: -0.05,
        expectancyUsd: -0.5,
        tradeReturnsPct: returns,
        timing: { statistic: -0.2, pValue: 0.6 },
        doubleCosts: { trades: 40, expectancyPct: -0.25, expectancyUsd: -2.5 },
      },
    ],
  };
}

describe('EpisodeVectorMemory, EvolutionOrchestrator governance, and runtime helpers', () => {
  it('enforces strict zero-lookahead, cosine ranking, time-decay, dedup, and persistence', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mats-epvec-'));
    try {
      const storePath = path.join(dir, 'episodes.json');
      const mem = new EpisodeVectorMemory({ persistPath: storePath, maxRecords: 50, dim: EPISODE_FEATURE_DIM });
      const baseTs = 1_760_000_000_000;
      const queryVec = encodeEpisodeFeatures({ momentum4h: 0.05, momentum24h: 0.08, fundingRate: 0.0001, conviction: 0.8, timestampMs: baseTs });
      const arr = Array.from(queryVec);

      // Identical future episode MUST NEVER be returned when queryTimestamp <= record.timestamp
      expect(mem.add({ id: 'future-same', timestamp: baseTs, symbol: 'BTC', side: 'buy', regime: 'trending_bull', vector: arr, netReturnBps: 500, holdMinutes: 60, exitReason: 'tp', genomeVersion: 1 })).toBe(true);
      expect(mem.add({ id: 'future-later', timestamp: baseTs + 60_000, symbol: 'BTC', side: 'buy', regime: 'trending_bull', vector: arr, netReturnBps: 900, holdMinutes: 60, exitReason: 'tp', genomeVersion: 1 })).toBe(true);
      // Past old vs past fresh identical episode -> fresh ranks higher due to time decay
      expect(mem.add({ id: 'past-old', timestamp: baseTs - 30 * 86_400_000, symbol: 'BTC', side: 'buy', regime: 'trending_bull', vector: arr, netReturnBps: -100, holdMinutes: 120, exitReason: 'sl', genomeVersion: 1 })).toBe(true);
      expect(mem.add({ id: 'past-fresh', timestamp: baseTs - 3_600_000, symbol: 'BTC', side: 'buy', regime: 'trending_bull', vector: arr, netReturnBps: 220, holdMinutes: 90, exitReason: 'tp', genomeVersion: 1 })).toBe(true);
      // Different side filtered out
      expect(mem.add({ id: 'past-sell', timestamp: baseTs - 1_800_000, symbol: 'BTC', side: 'sell', regime: 'trending_bull', vector: arr, netReturnBps: -50, holdMinutes: 30, exitReason: 'sl', genomeVersion: 1 })).toBe(true);
      // Deduplicate by id
      expect(mem.add({ id: 'past-fresh', timestamp: baseTs - 3_600_000, symbol: 'BTC', side: 'buy', regime: 'trending_bull', vector: arr, netReturnBps: 240, holdMinutes: 90, exitReason: 'tp', genomeVersion: 1 })).toBe(true);
      expect(mem.size()).toBe(5);

      const res = mem.query(queryVec, { queryTimestamp: baseTs, side: 'buy', topK: 5 });
      const ids = res.matches.map((m) => m.record.id);
      expect(ids).toEqual(['past-fresh', 'past-old']);
      expect(ids).not.toContain('future-same');
      expect(ids).not.toContain('future-later');
      expect(res.effectiveSampleSize).toBeGreaterThan(1);

      mem.save();
      const reloaded = new EpisodeVectorMemory({ persistPath: storePath, maxRecords: 50, dim: EPISODE_FEATURE_DIM });
      expect(reloaded.load()).toBe(5);
      expect(reloaded.getStats().bySide).toEqual({ buy: 4, sell: 1 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects safety/gate failures, promotes proven candidates, and auto-rolls back on breach', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mats-evo-'));
    try {
      const ledgerPath = path.join(dir, 'ledger.json');
      const episodePath = path.join(dir, 'episodes.json');
      const evo = new EvolutionOrchestrator({
        ledgerPath,
        episodePath,
        minShadowTrades: 5,
        rollbackPolicy: { minLiveTrades: 4, minMeanReturnBps: -15, maxDrawdownPct: 5.0 },
      });

      // 1. Out-of-rail safety rejection
      const badSafety = evo.proposeCandidate({
        label: 'unsafe-sl-tp',
        hypothesis: 'invalid risk/reward',
        params: { slAtrMultiplier: 3.0, tpAtrMultiplier: 2.5 },
      });
      expect(badSafety.status).toBe('rejected_safety');
      expect(evo.getActiveGenome().version).toBe(1);

      // 2. Noise candidate rejected by research gates
      const noiseCand = evo.proposeCandidate({
        label: 'noise',
        hypothesis: 'random tweak',
        params: { convictionThreshold: 0.58 },
      });
      expect(noiseCand.status).toBe('proposed');
      const evaluatedNoise = evo.evaluateCandidate(noiseCand.id, {
        gateCandidate: makeNoiseGateCandidate(),
        maxDrawdownPct: 3.0,
      });
      expect(evaluatedNoise.status).toBe('rejected_gates');
      expect(() => evo.startShadowTrial(noiseCand.id)).toThrow();

      // 3. Proven candidate clears gates + half-year proof -> shadow -> promoted v2
      const goodCand = evo.proposeCandidate({
        label: 'asymmetric-trend-v2',
        hypothesis: 'wider TP / disciplined entry improves net expectancy',
        promptRevision: 'prompt-v2',
        params: { convictionThreshold: 0.62, slAtrMultiplier: 2.0, tpAtrMultiplier: 4.5 },
      });
      const weeklyGains = Array.from({ length: 22 }, (_, i) => (i % 6 === 0 ? -0.1 : 0.8));
      const evaluatedGood = evo.evaluateCandidate(goodCand.id, {
        gateCandidate: makePassingGateCandidate(),
        weeklyGains,
        maxDrawdownPct: 2.5,
      });
      expect(evaluatedGood.status).toBe('evaluated_pass');
      evo.startShadowTrial(goodCand.id);

      // Premature promotion refused before minShadowTrades=5
      expect(evo.promoteCandidate(goodCand.id).promoted).toBe(false);
      for (let i = 0; i < 5; i += 1) {
        evo.recordShadowTrade(goodCand.id, 35, 1.2);
      }
      const promo = evo.promoteCandidate(goodCand.id);
      expect(promo.promoted).toBe(true);
      expect(evo.getActiveGenome().version).toBe(2);
      expect(evo.getActiveGenome().promptRevision).toBe('prompt-v2');

      // 4. Deterministic auto-rollback on drawdown breach
      const rb = evo.recordLivePerformance(-200, 6.5);
      expect(rb.rolledBack).toBe(true);
      expect(rb.fromVersion).toBe(2);
      expect(rb.toVersion).toBe(1);
      expect(evo.getActiveGenome().version).toBe(1);

      // Manual rollback on v1 is a safe no-op
      expect(evo.manualRollback('test').rolledBack).toBe(false);

      // Persistence round-trip preserves history & ledger
      const reloaded = new EvolutionOrchestrator({ ledgerPath, episodePath });
      const state = reloaded.getGovernanceState();
      expect(state.activeGenome.version).toBe(1);
      expect(state.ledger.some((e) => e.event === 'auto_rollback')).toBe(true);
      expect(state.ledger.some((e) => e.event === 'promoted')).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates extracted root-prompt-rules helpers and preserves se-bootstrap-guard', () => {
    expect(checkRootCommandPromptRules('- exclude DOGE', { activeSymbol: 'BTC', tradingMarkets: ['BTC', 'DOGE'] }).passed).toBe(false);
    expect(verifyDecisionAgainstRootPrompt('- buy only', 'sell', 'BTC').allowed).toBe(false);
    expect(verifyDecisionAgainstRootPrompt('- buy only', 'buy', 'BTC').allowed).toBe(true);
    expect(parseRiskPreference('保守 trading')?.preference).toBe('conservative');

    const seSource = fs.readFileSync(path.resolve(process.cwd(), 'src/evolution/system-engineer.ts'), 'utf-8');
    expect(assertBootstrappedSource(seSource)).toBeNull();
  });
});
