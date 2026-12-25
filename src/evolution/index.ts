// ─── Evolution Systems ───
// Dual memory, survival fitness, evolutionary pressure, and adaptation orchestrator

import { v4 as uuidv4 } from 'uuid';
import fs from 'node:fs';
import { createLogger } from '../observability/logger.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';
import {
  applyResearchGates,
  evaluateHalfYearProof,
  RESEARCH_GATES,
  type CandidateGates,
  type GateCandidate,
  type HalfYearProofResult,
  type ResearchGateThresholds,
} from '../edge/research-gates.ts';
import { AgentOutcomeTracker } from './agent-outcomes.ts';
import { AgentEvolutionEngine } from './agent-evolution.ts';
import { EpisodeVectorMemory, type EpisodeVectorStats } from './episode-vector-memory.ts';
import type {
  AgentRole,
  MultiSymbolDecision,
  MarketRegime,
  MemoryEntry,
  EvolutionaryStrategy,
  StrategyParameters,
  StrategyPerformance,
  SurvivalFitness,
  GAPopulation,
} from '../types/index.ts';
import { TradeHistory } from './trade-history.ts';
import { saveEvolution, loadEvolution } from './persistence.ts';

const log = createLogger({ phase: 'evolution' });

// ─── Dual Memory System ───
// Short-term (episodic) + long-term (semantic) memory for experience retention

const MAX_SHORT_TERM = 100;
const MAX_LONG_TERM = 1000;

export class DualMemory {
  private shortTerm: MemoryEntry[] = [];
  private longTerm: MemoryEntry[] = [];

  /** Load memories from saved state (restore after restart) */
  load(shortTerm: MemoryEntry[], longTerm: MemoryEntry[]): void {
    this.shortTerm = shortTerm.slice(-MAX_SHORT_TERM);
    this.longTerm = longTerm.slice(-MAX_LONG_TERM);
    log.info(`DualMemory loaded: ${this.shortTerm.length}ST / ${this.longTerm.length}LT`);
  }

  /** Get raw short-term memories for serialization */
  getShortTermMemories(): MemoryEntry[] {
    return [...this.shortTerm];
  }

  /** Get raw long-term memories for serialization */
  getLongTermMemories(): MemoryEntry[] {
    return [...this.longTerm];
  }

  store(entry: Omit<MemoryEntry, 'id' | 'timestamp' | 'accessCount' | 'lastAccessed'>): void {
    const memory: MemoryEntry = {
      ...entry,
      id: uuidv4(),
      timestamp: Date.now(),
      accessCount: 0,
      lastAccessed: Date.now(),
    };

    // Store in short-term, consolidate to long-term if important
    this.shortTerm.push(memory);
    if (this.shortTerm.length > MAX_SHORT_TERM) {
      this.consolidate();
    }
  }

  recall(regime: MarketRegime, limit = 10): MemoryEntry[] {
    const relevant = [...this.longTerm, ...this.shortTerm]
      .filter((m) => m.tags.includes(regime) || m.marketState?.regime === regime)
      .sort((a, b) => b.importance - a.importance)
      .slice(0, limit);

    // Update access counts
    for (const m of relevant) {
      m.accessCount++;
      m.lastAccessed = Date.now();
    }

    return relevant;
  }

  recallByTag(tag: string, limit = 10): MemoryEntry[] {
    return [...this.longTerm, ...this.shortTerm]
      .filter((m) => m.tags.includes(tag))
      .sort((a, b) => b.importance - a.importance)
      .slice(0, limit);
  }

  private consolidate(): void {
    // Move most important short-term to long-term
    const sorted = [...this.shortTerm].sort((a, b) => b.importance - a.importance);
    const toPromote = sorted.slice(0, Math.ceil(MAX_SHORT_TERM * 0.3));

    for (const m of toPromote) {
      if (!this.longTerm.some((lm) => lm.id === m.id)) {
        this.longTerm.push(m);
      }
    }

    // Prune short-term to capacity
    this.shortTerm = this.shortTerm.slice(-Math.floor(MAX_SHORT_TERM * 0.7));

    // Prune long-term
    if (this.longTerm.length > MAX_LONG_TERM) {
      this.longTerm.sort((a, b) => {
        const scoreA = a.importance * (a.accessCount + 1);
        const scoreB = b.importance * (b.accessCount + 1);
        return scoreB - scoreA;
      });
      this.longTerm = this.longTerm.slice(0, MAX_LONG_TERM);
    }

    log.info(`Memory consolidated: ${this.shortTerm.length} short-term, ${this.longTerm.length} long-term`);
  }

  getStats(): { shortTerm: number; longTerm: number } {
    return {
      shortTerm: this.shortTerm.length,
      longTerm: this.longTerm.length,
    };
  }
}

// ─── Survival Fitness Function ───
// Evaluates agent/strategy performance holistically

export class SurvivalFitnessCalculator {
  /**
   * Production-grade scalping fitness function.
   *
   * Core principle: profit per trade > win rate.
   * A strategy that wins 40% of trades but makes 5% on winners and loses 1% on losers
   * is FAR superior to one that wins 90% but makes 0.01% each.
   *
   * Weight allocation reflects scalping priorities:
   *   Profit Efficiency (35%): avgWin/avgLoss ratio + profitFactor + expectancy
   *   Return Generation (25%): totalReturn + sharpeRatio — absolute performance
   *   Capital Preservation (20%): maxDrawdown penalty — leverage amplifies losses
   *   Win Quality (10%): avgWin magnitude — penalizes microscopic wins
   *   Consistency (5%): winRate stability
   *   Adaptability (5%): trade count — more trades = more proof
   *
   * Minimum profit threshold: avgWin < 0.5% → 0.7× penalty.
   *   Rationale: a scalping system with 5-10x leverage should earn ≥0.5% per winning trade
   *   (2.5-5% on margin). Strategies that "win" but make nothing are wasting capital.
   */
  calculate(performance: StrategyPerformance): SurvivalFitness {
    // ─── Profit Efficiency (35%) ───
    // Measures how efficiently the strategy converts risk into reward.
    // avgWin/avgLoss ratio: how much bigger are wins than losses?
    // profitFactor: totalWin / totalLoss
    // expectancy: expected value per trade
    const avgWinLossRatio = performance.avgWin / (Math.abs(performance.avgLoss) + 0.0001);
    const profitEfficiency = this.normalize(
      this.normalize(avgWinLossRatio / 5) * 0.4 +   // 5:1 win/loss ratio = perfect
      this.normalize(performance.profitFactor / 3) * 0.3 +
      this.normalize(performance.expectancy * 20) * 0.3  // 5% expectancy = perfect
    );

    // ─── Return Generation (25%) ───
    // Absolute performance: how much money did this strategy make?
    const returnGen = this.normalize(
      (performance.sharpeRatio / 2) * 0.35 +       // Sharpe 2.0 = perfect
      (performance.totalReturn / 50) * 0.35 +       // 50% return = perfect (scalping target)
      (performance.winRate) * 0.30
    );

    // ─── Capital Preservation (20%) ───
    // Drawdown control — critical for leveraged scalping.
    // maxDrawdown > 15% → heavy penalty (0.5× on entire score)
    const capitalPreservation = this.normalize(1 - Math.abs(performance.maxDrawdown / 0.3));
    const drawdownPenalty = performance.maxDrawdown > 0.15 ? 0.5 : 1.0;

    // ─── Win Quality (10%) ───
    // Penalizes strategies that "win" but make microscopic profits.
    // avgWin >= 2% = perfect, avgWin < 0.5% = heavily penalized.
    const winQuality = this.normalize(performance.avgWin / 0.02);
    // Minimum profit threshold: if avgWin < 0.5%, apply 0.7× penalty
    const minProfitPenalty = performance.avgWin < 0.005 && performance.trades > 5 ? 0.7 : 1.0;

    // ─── Consistency (5%) ──
    // v2.0.22 fix: previously used raw sortinoRatio/2 + calmarRatio/3 which are
    // unbounded — once the strategy performs well these exceed 1.0 and normalize
    // clamps to 1.0, making consistency permanently 100%. Now uses bounded
    // transforms (x / (x + k)) so the ratios asymptote to 1.0 instead of
    // blowing past it. winRate is already 0-1.
    // sortino: k=2 (sortino 2.0 → 0.5, 4.0 → 0.67, ∞ → 1.0)
    // calmar: k=3 (calmar 3.0 → 0.5, 6.0 → 0.67, ∞ → 1.0)
    const consistency = this.normalize(
      (performance.winRate) * 0.5 +
      (performance.sortinoRatio / (performance.sortinoRatio + 2)) * 0.3 +
      (performance.calmarRatio / (performance.calmarRatio + 3)) * 0.2
    );

    // ─── Adaptability (5%) ──
    // v2.0.22 fix: previously used Math.min(trades/100, 1) which saturates to
    // 1.0 once cumulative trades exceed 100 — so adaptability was permanently
    // 100% after the first 100 trades, regardless of recent performance.
    // Now combines trade sufficiency (≥50 trades = full sample) with actual
    // win rate, so a strategy with 500 trades but 20% win rate gets low
    // adaptability (it's NOT adapting to the market), while a strategy with
    // 50 trades and 60% win rate gets high adaptability.
    const tradeSufficiency = Math.min(performance.trades / 50, 1);
    const adaptability = this.normalize(tradeSufficiency * performance.winRate);

    // ─── Composite Score ───
    const score = (
      profitEfficiency * 0.35 +
      returnGen * 0.25 +
      capitalPreservation * 0.20 +
      winQuality * 0.10 +
      consistency * 0.05 +
      adaptability * 0.05
    ) * drawdownPenalty * minProfitPenalty;

    return {
      score: parseFloat(score.toFixed(4)),
      capitalPreservation: parseFloat(capitalPreservation.toFixed(4)),
      returnGeneration: parseFloat(returnGen.toFixed(4)),
      adaptability: parseFloat(adaptability.toFixed(4)),
      consistency: parseFloat(consistency.toFixed(4)),
      riskManagement: parseFloat(profitEfficiency.toFixed(4)),
      decisionQuality: parseFloat(winQuality.toFixed(4)),
    };
  }

  private normalize(value: number): number {
    return Math.max(0, Math.min(1, value));
  }
}

// ─── Evolutionary Pressure Engine ───
// Applies evolutionary pressure to strategies, mutates, selects, and retires

export class EvolutionaryPressureEngine {
  private generation = 1;
  private strategies: EvolutionaryStrategy[] = [];
  private readonly maxActiveStrategies = 5;

  constructor() {
    // Initialize with a default strategy
    this.initializeDefaultStrategy();
  }

  /** Load strategies from saved state (restore after restart) */
  load(strategies: EvolutionaryStrategy[], generation: number): void {
    this.strategies = strategies;
    this.generation = generation;
    log.info(`EvolutionaryPressureEngine loaded: ${this.strategies.length} strategies, Gen ${this.generation}`);
  }

  /** Get raw strategies for serialization */
  getAllStrategies(): EvolutionaryStrategy[] {
    return [...this.strategies];
  }

  private initializeDefaultStrategy(): void {
    const defaultStrat: EvolutionaryStrategy = {
      id: uuidv4(),
      generation: 1,
      fitness: 0.5,
      parameters: {
        momentumWindow: 20,
        volatilityThreshold: 0.02,
        regimeWeights: {
          trending_bull: 0.8,
          trending_bear: 0.3,
          high_volatility: 0.2,
          low_volatility: 0.6,
          mean_reverting: 0.5,
          unknown: 0.3,
          breakout: 0.6,
          accumulation: 0.5,
          distribution: 0.2,
          chaotic: 0.1,
        },
        positionSizingModel: 'volatility_adjusted',
        riskAversion: 0.6,
        signalThreshold: 0.5,
        confirmationRequired: 2,
        // v2.0.62: Default options params — used when asset type is stocks/indices.
        // These represent a balanced starting point: moderate IV thresholds,
        // positive gamma preference, conservative event risk tolerance.
        optionsParams: {
          minIVRankForPremiumSell: 40,
          maxIVRankForDebit: 50,
          gammaRegimePreference: 'positive',
          maxImpliedMovePct: 0.05,    // 5% max implied move
          putCallOIThreshold: 1.2,    // P/C > 1.2 = bearish
          eventRiskTolerance: 'opex', // v2.0.870-P63: OPEX tolerated — LLM judges breakout vs failure; earnings/FOMC still veto
          targetPOP: 0.55,            // 55% target probability of profit
        },
      },
      performance: {
        sharpeRatio: 0,
        sortinoRatio: 0,
        calmarRatio: 0,
        winRate: 0,
        profitFactor: 0,
        maxDrawdown: 0,
        totalReturn: 0,
        trades: 0,
        avgWin: 0,
        avgLoss: 0,
        expectancy: 0,
      },
      status: 'active',
      createdAt: Date.now(),
      lineage: [],
    };

    this.strategies.push(defaultStrat);
  }

  evolve(
    performanceMetrics: Partial<StrategyPerformance>,
    tradeHistory?: TradeHistory
  ): EvolutionaryStrategy {
    this.generation++;

    // If trade history is available, use cumulative performance instead of per-cycle
    let cumulativePerf: StrategyPerformance | null = null;
    if (tradeHistory) {
      const hist = tradeHistory.computePerformance();
      cumulativePerf = {
        sharpeRatio: hist.sharpeRatio,
        sortinoRatio: hist.sortinoRatio,
        calmarRatio: hist.calmarRatio,
        winRate: hist.winRate,
        profitFactor: hist.profitFactor,
        maxDrawdown: hist.maxDrawdown,
        totalReturn: hist.totalReturn,
        trades: hist.trades,
        avgWin: hist.avgWin,
        avgLoss: hist.avgLoss,
        expectancy: hist.expectancy,
      };
    }

    // Evaluate current strategies
    for (const strat of this.strategies) {
      if (strat.status === 'active') {
        // Use cumulative performance when available, fallback to per-cycle metrics
        strat.performance = cumulativePerf ?? { ...strat.performance, ...performanceMetrics };
        const calculator = new SurvivalFitnessCalculator();
        const fitness = calculator.calculate(strat.performance);
        strat.fitness = fitness.score;
        // Store the full breakdown so mutate() can guide the next child toward
        // fixing the weakest dimension (v2.0.15 directional mutation).
        strat.fitnessBreakdown = fitness;

        // Retire low-fitness strategies
        if (fitness.score < 0.2) {
          strat.status = 'retired';
          log.info(`Strategy ${strat.id.slice(0, 8)} retired (fitness: ${fitness.score.toFixed(4)})`);
        }
      } else if (strat.status === 'evaluating') {
        // Evaluating strategies: after 1 generation, compare vs parent
        // 🐛 FIX v2.0.8: Reduced from 3→1 gen incubation. In fast-moving markets,
        // 3 generations of delay means the child strategy never gets a chance to
        // adapt to current conditions before being compared against the parent's
        // stale performance. 1 generation is enough to evaluate viability while
        // still allowing rapid adaptation to regime changes.
        if (this.generation - strat.generation >= 1) {
          strat.performance = cumulativePerf ?? { ...strat.performance, ...performanceMetrics };
          const calculator = new SurvivalFitnessCalculator();
          const fitness = calculator.calculate(strat.performance);
          strat.fitness = fitness.score;

          // Find parent strategy to compare against
          const parent = strat.parentId
            ? this.strategies.find(s => s.id === strat.parentId)
            : null;
          const parentFitness = parent?.fitness ?? 0;

          if (fitness.score >= 0.2 && fitness.score > parentFitness) {
            // Child beats parent → promote child, retire parent
            if (parent && parent.status === 'active') {
              parent.status = 'retired';
              log.info(`Strategy ${parent.id.slice(0, 8)} retired (outperformed by child ${strat.id.slice(0, 8)}, f=${parentFitness.toFixed(4)} → ${fitness.score.toFixed(4)})`);
            }
            strat.status = 'active';
            log.info(`Strategy ${strat.id.slice(0, 8)} promoted to active (fitness: ${fitness.score.toFixed(4)} > parent ${parentFitness.toFixed(4)})`);
          } else if (fitness.score >= 0.2) {
            // Child is viable but didn't beat parent — keep as active for diversity
            strat.status = 'active';
            log.info(`Strategy ${strat.id.slice(0, 8)} promoted to active (viable, f=${fitness.score.toFixed(4)}, parent f=${parentFitness.toFixed(4)})`);
          } else {
            strat.status = 'retired';
            log.info(`Strategy ${strat.id.slice(0, 8)} retired after evaluation (fitness: ${fitness.score.toFixed(4)} < 0.2)`);
          }
        }
      }
    }

    // ─── Production-Grade Evolution Gate ───
    // Two triggers for creating a new child strategy:
    //
    // TRIGGER 1 (Loss-Adaptation): The most recent completed cycle lost money.
    //   Real quant firms have loss-triggered circuit breakers that force immediate
    //   strategy review. Every losing trade is a signal that the current parameters
    //   are misaligned with market conditions — adapt now, don't wait.
    //
    // TRIGGER 2 (Scheduled Evolution): 3+ countedTrades accumulated.
    //   Once there's enough data for basic evaluation, evolve on schedule.
    //   Low threshold (3) ensures rapid adaptation in scalping environments.
    //
    const best = this.getBestStrategy();
    const activeCount = this.strategies.filter(s => s.status === 'active').length;
    const evalCount = this.strategies.filter(s => s.status === 'evaluating').length;
    const hasCapacity = (activeCount + evalCount) < this.maxActiveStrategies * 2;

    // Check if the most recent completed cycle was a losing trade
    let lastTradeWasLoss = false;
    if (tradeHistory) {
      const allEntries = tradeHistory.getAll();
      // The last entry is the CURRENT cycle (just recorded, no PnL yet).
      // The SECOND-TO-LAST entry is the PREVIOUS completed cycle with PnL computed.
      const lastCompleted = allEntries.length >= 2 ? allEntries[allEntries.length - 2] : null;
      if (lastCompleted) {
        const lastPnl = lastCompleted.realisedPnl ?? lastCompleted.simulatedPnl ?? 0;
        lastTradeWasLoss = lastPnl < 0;
      }
    }

    const minTradesForScheduledEvo = 3;
    const hasEnoughData = cumulativePerf && cumulativePerf.trades >= minTradesForScheduledEvo;
    const shouldEvolve = (lastTradeWasLoss || hasEnoughData) && hasCapacity && best && best.fitness > 0.3;

    if (shouldEvolve) {
      const trigger = lastTradeWasLoss ? 'loss-triggered' : 'scheduled';
      const child = this.mutate(best);
      child.status = 'evaluating';
      // Child inherits parent's performance as baseline (not zero)
      child.performance = { ...best.performance };
      child.fitness = best.fitness;
      this.strategies.push(child);

      log.info(`🧬 New incubating strategy [${trigger}]: Gen ${child.generation} (parent f=${(best.fitness * 100).toFixed(1)}%, countedTrades=${cumulativePerf?.trades ?? 0})`);
      this.prune();
      return child;
    }

    if (!hasEnoughData && !lastTradeWasLoss && best && best.fitness > 0.3) {
      log.info(`🧬 Evolution deferred: ${cumulativePerf?.trades ?? 0} countedTrades (need ${minTradesForScheduledEvo} or a loss), no recent loss`);
    }

    // No evolution this cycle — return current best (stays active, accumulates track record)
    if (best) return best;
    return this.strategies[0]!;
  }

  getBestStrategy(): EvolutionaryStrategy | undefined {
    const active = this.strategies
      .filter((s) => s.status === 'active')
      .sort((a, b) => b.fitness - a.fitness);
    return active[0];
  }

  /**
   * Regime-aware best strategy selection (v2.0.15).
   *
   * Instead of always returning the globally-highest-fitness strategy, score
   * each active strategy by how well its regimeWeights align with the current
   * regime, then pick the best. A strategy tuned for trending_bull (weight 0.8)
   * is a poor fit for a chaotic regime (weight 0.1) even if its overall
   * fitness is high.
   *
   * Score = fitness × regimeWeight[currentRegime] (normalised by the max
   * regimeWeight so a strategy with all-low weights isn't unfairly penalised).
   * Falls back to getBestStrategy() when no regime is provided or no active
   * strategies have a weight for the regime.
   */
  getBestStrategyForRegime(regime?: MarketRegime): EvolutionaryStrategy | undefined {
    if (!regime) return this.getBestStrategy();
    const active = this.strategies.filter((s) => s.status === 'active');
    if (active.length === 0) return undefined;

    let best: EvolutionaryStrategy | undefined;
    let bestScore = -Infinity;
    for (const strat of active) {
      const regimeWeight = strat.parameters.regimeWeights[regime] ?? 0.3;
      // Normalise: scale by the strategy's own max regime weight so a
      // uniformly-conservative strategy isn't always deprioritised.
      const maxRW = Math.max(...Object.values(strat.parameters.regimeWeights), 0.01);
      const normalisedRW = regimeWeight / maxRW;
      const score = strat.fitness * normalisedRW;
      if (score > bestScore) {
        bestScore = score;
        best = strat;
      }
    }
    return best ?? this.getBestStrategy();
  }

  getStrategyParameters(regime?: MarketRegime): StrategyParameters {
    const best = regime ? this.getBestStrategyForRegime(regime) : this.getBestStrategy();
    return best?.parameters ?? this.strategies[0]!.parameters;
  }

  getGeneration(): number {
    return this.generation;
  }

  /**
   * Directional mutation (v2.0.15): guide the child's parameter changes toward
   * fixing the parent's weakest fitness dimension, instead of blind random
   * noise. This is how institutional quant funds mutate — gradient-guided by
   * the fitness breakdown, not undirected search.
   *
   * For each weak dimension (breakdown < 0.4), apply a targeted parameter
   * shift in the direction that should improve it. A small random noise is
   * still added so the search doesn't collapse to a single gradient line.
   *
   * If no breakdown is available (legacy/loaded strategy), fall back to the
   * original random ±10% mutation.
   */
  private mutate(parent: EvolutionaryStrategy): EvolutionaryStrategy {
    const params = { ...parent.parameters };
    const noise = () => (Math.random() - 0.5) * 0.2; // ±10% residual noise
    const fb = parent.fitnessBreakdown;

    if (!fb) {
      // Legacy fallback: undirected mutation
      params.momentumWindow = Math.max(5, Math.round(params.momentumWindow * (1 + noise())));
      params.volatilityThreshold = Math.max(0.005, params.volatilityThreshold * (1 + noise()));
      params.riskAversion = Math.max(0, Math.min(1, params.riskAversion * (1 + noise())));
      params.signalThreshold = Math.max(0.1, Math.min(0.95, params.signalThreshold * (1 + noise())));
    } else {
      // Directional shifts: each weak dimension (< 0.4) nudges a parameter
      // in the remediation direction, plus residual noise for exploration.
      const weak = (v: number) => v < 0.4;
      const nudge = (base: number, direction: number, magnitude = 0.15) =>
        Math.max(0, Math.min(1, base * (1 + direction * magnitude + noise())));

      // capitalPreservation low → raise riskAversion (more conservative)
      if (weak(fb.capitalPreservation)) {
        params.riskAversion = Math.min(1, params.riskAversion * (1 + 0.15 + noise() * 0.5));
        log.info(`🧬 directional mutate: capitalPreservation=${fb.capitalPreservation.toFixed(2)} → raise riskAversion`);
      }
      // decisionQuality low (microscopic wins) → raise signalThreshold (pickier)
      if (weak(fb.decisionQuality)) {
        params.signalThreshold = Math.min(0.95, params.signalThreshold * (1 + 0.12 + noise() * 0.5));
        log.info(`🧬 directional mutate: decisionQuality=${fb.decisionQuality.toFixed(2)} → raise signalThreshold`);
      }
      // adaptability low (few trades) → lower signalThreshold + confirmationRequired
      if (weak(fb.adaptability)) {
        params.signalThreshold = Math.max(0.1, params.signalThreshold * (1 - 0.10 + noise() * 0.5));
        params.confirmationRequired = Math.max(1, (params.confirmationRequired ?? 2) - 1);
        log.info(`🧬 directional mutate: adaptability=${fb.adaptability.toFixed(2)} → lower signalThreshold + confirmationRequired`);
      }
      // consistency low → raise riskAversion + narrow volatilityThreshold
      if (weak(fb.consistency)) {
        params.riskAversion = Math.min(1, (params.riskAversion + 0.05) * (1 + noise() * 0.3));
        params.volatilityThreshold = Math.max(0.005, params.volatilityThreshold * (1 - 0.08 + noise() * 0.3));
        log.info(`🧬 directional mutate: consistency=${fb.consistency.toFixed(2)} → raise riskAversion + narrow volThreshold`);
      }
      // returnGeneration low → lower riskAversion (more aggressive) + widen volThreshold
      if (weak(fb.returnGeneration)) {
        params.riskAversion = Math.max(0, params.riskAversion * (1 - 0.10 + noise() * 0.5));
        params.volatilityThreshold = Math.max(0.005, params.volatilityThreshold * (1 + 0.10 + noise() * 0.3));
        log.info(`🧬 directional mutate: returnGeneration=${fb.returnGeneration.toFixed(2)} → lower riskAversion + widen volThreshold`);
      }
      // riskManagement low (poor win/loss ratio) → raise signalThreshold (only high-quality signals)
      if (weak(fb.riskManagement)) {
        params.signalThreshold = Math.min(0.95, params.signalThreshold * (1 + 0.08 + noise() * 0.3));
        log.info(`🧬 directional mutate: riskManagement=${fb.riskManagement.toFixed(2)} → raise signalThreshold`);

      }

      // Always apply a small residual mutation to momentumWindow for exploration
      params.momentumWindow = Math.max(5, Math.round(params.momentumWindow * (1 + noise())));

      // v2.0.62: Options-specific mutation for Stocks/Indices strategies.
      // Only mutates if the strategy has optionsParams (set when asset type
      // is stocks/indices/tradfi). Each weak options dimension nudges a
      // specific options parameter in the remediation direction.
      if (params.optionsParams && fb.optionsAlpha !== undefined) {
        const op = { ...params.optionsParams };
        const oNoise = () => (Math.random() - 0.5) * 0.15; // ±7.5% noise

        // optionsAlpha low → tighten IV Rank thresholds + reduce max implied move
        if (weak(fb.optionsAlpha)) {
          op.minIVRankForPremiumSell = Math.min(90, op.minIVRankForPremiumSell * (1 + 0.10 + oNoise() * 0.5));
          op.maxIVRankForDebit = Math.max(10, op.maxIVRankForDebit * (1 - 0.10 + oNoise() * 0.5));
          op.maxImpliedMovePct = Math.max(0.01, op.maxImpliedMovePct * (1 - 0.08 + oNoise() * 0.3));
          log.info(`🧬 directional mutate: optionsAlpha=${fb.optionsAlpha.toFixed(2)} → tighten IV thresholds + reduce max implied move`);
        }

        // optionsAlpha high → relax thresholds slightly (explore more opportunities)
        if (fb.optionsAlpha > 0.7) {
          op.minIVRankForPremiumSell = Math.max(20, op.minIVRankForPremiumSell * (1 - 0.05 + oNoise() * 0.3));
          op.targetPOP = Math.max(0.30, Math.min(0.75, op.targetPOP * (1 + oNoise() * 0.2)));
          log.info(`🧬 directional mutate: optionsAlpha=${fb.optionsAlpha.toFixed(2)} (strong) → relax IV thresholds, tune POP`);
        }

        // Clamp options params to valid ranges
        op.minIVRankForPremiumSell = Math.max(0, Math.min(100, op.minIVRankForPremiumSell));
        op.maxIVRankForDebit = Math.max(0, Math.min(100, op.maxIVRankForDebit));
        op.maxImpliedMovePct = Math.max(0.005, op.maxImpliedMovePct);
        op.putCallOIThreshold = Math.max(0.5, Math.min(3.0, op.putCallOIThreshold));
        op.targetPOP = Math.max(0.25, Math.min(0.80, op.targetPOP));

        params.optionsParams = op;
      }

      // Clamp all params to valid ranges
      params.riskAversion = Math.max(0, Math.min(1, params.riskAversion));
      params.signalThreshold = Math.max(0.1, Math.min(0.95, params.signalThreshold));
      params.volatilityThreshold = Math.max(0.005, params.volatilityThreshold);
    }

    return {
      id: uuidv4(),
      generation: this.generation,
      parentId: parent.id,
      fitness: 0, // will be evaluated
      parameters: params,
      performance: {
        sharpeRatio: 0, sortinoRatio: 0, calmarRatio: 0,
        winRate: 0, profitFactor: 0, maxDrawdown: 0,
        totalReturn: 0, trades: 0, avgWin: 0, avgLoss: 0, expectancy: 0,
      },
      status: 'evaluating',
      createdAt: Date.now(),
      lineage: [...parent.lineage, parent.id],
    };
  }

  getStrategies(): EvolutionaryStrategy[] {
    return [...this.strategies];
  }

  private prune(): void {
    this.strategies.sort((a, b) => {
      if (a.status === 'active' && b.status !== 'active') return -1;
      if (a.status !== 'active' && b.status === 'active') return 1;
      return b.fitness - a.fitness;
    });

    if (this.strategies.length > this.maxActiveStrategies * 3) {
      this.strategies = this.strategies.slice(0, this.maxActiveStrategies * 3);
    }
  }
}

// ─── Evolution Governance Rails & Types ───
// Upgrades the existing EvolutionOrchestrator with statistical promotion gates,
// versioned strategy/prompt genomes, and deterministic auto-rollback.

export const GENOME_SAFETY_RAILS = Object.freeze({
  convictionThreshold: { min: 0.45, max: 0.80, default: 0.55 },
  slAtrMultiplier: { min: 1.5, max: 4.0, default: 2.2 },
  tpAtrMultiplier: { min: 2.0, max: 6.0, default: 3.5 },
  trailingActivationAtr: { min: 1.2, max: 4.0, default: 2.0 },
  maxHoldMinutes: { min: 60, max: 1440, default: 480 },
  cooldownAfterLossStreakMin: { min: 60, max: 720, default: 360 },
  minEpisodeSimilarity: { min: 0.45, max: 0.90, default: 0.60 },
} as const);

export const IMMUTABLE_HARD_INVARIANTS = Object.freeze([
  'isolated_margin_leverage_cap',
  'no_blind_exchange_retry',
  'falsified_exits_opt_in_only',
  'se_bootstrap_guard_intact',
] as const);

export type StrategyGenomeParamKey = keyof typeof GENOME_SAFETY_RAILS;
export type StrategyGenomeParams = Record<StrategyGenomeParamKey, number>;

export interface StrategyGenome {
  version: number;
  parentVersion: number | null;
  label: string;
  promptRevision: string;
  createdAt: number;
  params: StrategyGenomeParams;
  sourceCandidateId: string | null;
  status: 'active' | 'superseded' | 'rolled_back';
}

export interface EvolutionCandidate {
  id: string;
  baseVersion: number;
  label: string;
  hypothesis: string;
  promptRevision: string;
  createdAt: number;
  proposedParams: Partial<StrategyGenomeParams>;
  resolvedParams: StrategyGenomeParams;
  status: 'proposed' | 'rejected_safety' | 'rejected_gates' | 'evaluated_pass' | 'shadow' | 'promoted' | 'abandoned';
  safetyViolations: string[];
  gateResult?: CandidateGates;
  halfYearProof?: HalfYearProofResult;
  maxDrawdownPct?: number;
  shadowStats: {
    trades: number;
    wins: number;
    cumulativeReturnBps: number;
    maxDrawdownPct: number;
  };
  reason?: string;
}

export interface EvolutionLedgerEntry {
  ts: number;
  event: 'proposed' | 'evaluated_pass' | 'rejected' | 'shadow_started' | 'promoted' | 'auto_rollback' | 'manual_rollback';
  candidateId?: string;
  fromVersion: number;
  toVersion: number;
  summary: string;
}

export interface RollbackPolicy {
  minLiveTrades: number;
  minMeanReturnBps: number;
  maxDrawdownPct: number;
}

export interface LiveMonitorWindow {
  trades: number;
  wins: number;
  cumulativeReturnBps: number;
  currentDrawdownPct: number;
}

export interface RollbackResult {
  rolledBack: boolean;
  fromVersion: number;
  toVersion: number;
  reason: string;
}

export interface EvolutionGovernanceState {
  activeGenome: StrategyGenome;
  genomeHistory: StrategyGenome[];
  safetyRails: typeof GENOME_SAFETY_RAILS;
  immutableInvariants: readonly string[];
  rollbackPolicy: RollbackPolicy;
  minShadowTrades: number;
  maxCandidateDrawdownPct: number;
  liveMonitor: LiveMonitorWindow;
  candidates: EvolutionCandidate[];
  ledger: EvolutionLedgerEntry[];
  episodeStore: EpisodeVectorStats;
  externalVectorDb: false;
}

export interface EvolutionOrchestratorOptions {
  ledgerPath?: string;
  episodePath?: string;
  maxEpisodeRecords?: number;
  rollbackPolicy?: Partial<RollbackPolicy>;
  minShadowTrades?: number;
  maxCandidateDrawdownPct?: number;
  initialPromptRevision?: string;
}

const DEFAULT_LEDGER_PATH = 'data/evolution/evolution-ledger.json';
const DEFAULT_ROLLBACK_POLICY: RollbackPolicy = {
  minLiveTrades: 10,
  minMeanReturnBps: -15,
  maxDrawdownPct: 6.0,
};

function defaultGenomeParams(): StrategyGenomeParams {
  return {
    convictionThreshold: GENOME_SAFETY_RAILS.convictionThreshold.default,
    slAtrMultiplier: GENOME_SAFETY_RAILS.slAtrMultiplier.default,
    tpAtrMultiplier: GENOME_SAFETY_RAILS.tpAtrMultiplier.default,
    trailingActivationAtr: GENOME_SAFETY_RAILS.trailingActivationAtr.default,
    maxHoldMinutes: GENOME_SAFETY_RAILS.maxHoldMinutes.default,
    cooldownAfterLossStreakMin: GENOME_SAFETY_RAILS.cooldownAfterLossStreakMin.default,
    minEpisodeSimilarity: GENOME_SAFETY_RAILS.minEpisodeSimilarity.default,
  };
}

// ─── Evolution Orchestrator ───
// Ties memory, episode vector recall, fitness, evolutionary pressure,
// statistical promotion gates, and deterministic auto-rollback together.

export class EvolutionOrchestrator {
  readonly memory: DualMemory;
  readonly fitnessCalculator: SurvivalFitnessCalculator;
  readonly pressureEngine: EvolutionaryPressureEngine;
  readonly tradeHistory: TradeHistory;
  readonly agentOutcomes: AgentOutcomeTracker;
  /** v2.0.15: per-agent dynamic weight engine (regime-aware). */
  readonly agentEvolution: AgentEvolutionEngine;
  /** In-process zero-lookahead Float32Array episodic vector memory (no external DB). */
  readonly episodeMemory: EpisodeVectorMemory;

  private readonly ledgerPath: string;
  private readonly rollbackPolicy: RollbackPolicy;
  private readonly minShadowTrades: number;
  private readonly maxCandidateDrawdownPct: number;
  private activeGenome: StrategyGenome;
  private genomeHistory: StrategyGenome[] = [];
  private candidates: EvolutionCandidate[] = [];
  private ledger: EvolutionLedgerEntry[] = [];
  private liveMonitor: LiveMonitorWindow = { trades: 0, wins: 0, cumulativeReturnBps: 0, currentDrawdownPct: 0 };

  constructor(options?: EvolutionOrchestratorOptions) {
    this.memory = new DualMemory();
    this.fitnessCalculator = new SurvivalFitnessCalculator();
    this.pressureEngine = new EvolutionaryPressureEngine();
    this.tradeHistory = new TradeHistory();
    this.agentOutcomes = new AgentOutcomeTracker();
    this.agentEvolution = new AgentEvolutionEngine(this.agentOutcomes);
    this.episodeMemory = new EpisodeVectorMemory({
      persistPath: options?.episodePath,
      maxRecords: options?.maxEpisodeRecords,
    });
    this.ledgerPath = options?.ledgerPath ?? DEFAULT_LEDGER_PATH;
    this.rollbackPolicy = {
      minLiveTrades: Math.max(3, Math.floor(options?.rollbackPolicy?.minLiveTrades ?? DEFAULT_ROLLBACK_POLICY.minLiveTrades)),
      minMeanReturnBps: Number.isFinite(options?.rollbackPolicy?.minMeanReturnBps)
        ? (options!.rollbackPolicy!.minMeanReturnBps as number)
        : DEFAULT_ROLLBACK_POLICY.minMeanReturnBps,
      maxDrawdownPct: Number.isFinite(options?.rollbackPolicy?.maxDrawdownPct) && (options!.rollbackPolicy!.maxDrawdownPct as number) > 0
        ? (options!.rollbackPolicy!.maxDrawdownPct as number)
        : DEFAULT_ROLLBACK_POLICY.maxDrawdownPct,
    };
    this.minShadowTrades = Math.max(1, Math.floor(options?.minShadowTrades ?? 20));
    this.maxCandidateDrawdownPct = Number.isFinite(options?.maxCandidateDrawdownPct) && (options!.maxCandidateDrawdownPct as number) > 0
      ? (options!.maxCandidateDrawdownPct as number)
      : 8.0;
    this.activeGenome = {
      version: 1,
      parentVersion: null,
      label: 'baseline-v1',
      promptRevision: options?.initialPromptRevision ?? 'prompt-v1-quant-redesign',
      createdAt: Date.now(),
      params: defaultGenomeParams(),
      sourceCandidateId: null,
      status: 'active',
    };

    // Restore evolution state from disk (if any)
    this.restoreState();
    this.loadGovernance();
    this.episodeMemory.load();
  }

  // ─── Gate-Verified Self-Evolution Governance ───

  validateGenomeParams(
    proposed: Partial<StrategyGenomeParams>,
    base: StrategyGenomeParams = this.activeGenome.params,
  ): { valid: boolean; violations: string[]; resolved: StrategyGenomeParams } {
    const violations: string[] = [];
    const resolved: StrategyGenomeParams = { ...base };

    for (const key of Object.keys(GENOME_SAFETY_RAILS) as StrategyGenomeParamKey[]) {
      if (!(key in proposed) || proposed[key] === undefined) continue;
      const val = proposed[key] as number;
      const rail = GENOME_SAFETY_RAILS[key];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        violations.push(`${key} must be a finite number`);
        continue;
      }
      if (val < rail.min || val > rail.max) {
        violations.push(`${key}=${val} outside safety rail [${rail.min}, ${rail.max}]`);
        continue;
      }
      resolved[key] = val;
    }

    if (resolved.tpAtrMultiplier <= resolved.slAtrMultiplier) {
      violations.push(
        `tpAtrMultiplier (${resolved.tpAtrMultiplier}) must exceed slAtrMultiplier (${resolved.slAtrMultiplier})`,
      );
    }

    return { valid: violations.length === 0, violations, resolved };
  }

  private appendLedger(entry: Omit<EvolutionLedgerEntry, 'ts'>): void {
    this.ledger.push({ ts: Date.now(), ...entry });
    if (this.ledger.length > 200) {
      this.ledger = this.ledger.slice(-200);
    }
  }

  proposeCandidate(input: {
    label: string;
    hypothesis: string;
    promptRevision?: string;
    params: Partial<StrategyGenomeParams>;
  }): EvolutionCandidate {
    const check = this.validateGenomeParams(input.params);
    const candidate: EvolutionCandidate = {
      id: uuidv4(),
      baseVersion: this.activeGenome.version,
      label: input.label.trim().slice(0, 80) || 'unnamed-candidate',
      hypothesis: input.hypothesis.trim().slice(0, 300),
      promptRevision: input.promptRevision?.trim() || this.activeGenome.promptRevision,
      createdAt: Date.now(),
      proposedParams: { ...input.params },
      resolvedParams: check.resolved,
      status: check.valid ? 'proposed' : 'rejected_safety',
      safetyViolations: check.violations,
      shadowStats: { trades: 0, wins: 0, cumulativeReturnBps: 0, maxDrawdownPct: 0 },
      ...(check.valid ? {} : { reason: `Safety rail violation: ${check.violations.join('; ')}` }),
    };

    this.candidates.push(candidate);
    if (this.candidates.length > 100) {
      this.candidates = this.candidates.slice(-100);
    }
    this.appendLedger({
      event: check.valid ? 'proposed' : 'rejected',
      candidateId: candidate.id,
      fromVersion: this.activeGenome.version,
      toVersion: this.activeGenome.version,
      summary: check.valid
        ? `Proposed "${candidate.label}" (prompt=${candidate.promptRevision})`
        : `Rejected "${candidate.label}" at safety rails: ${check.violations.join('; ')}`,
    });
    this.saveGovernance();
    return candidate;
  }

  evaluateCandidate(
    candidateId: string,
    input: {
      gateCandidate: GateCandidate;
      thresholds?: ResearchGateThresholds;
      priorPValues?: readonly number[];
      weeklyGains?: readonly number[];
      maxDrawdownPct: number;
    },
  ): EvolutionCandidate {
    const candidate = this.candidates.find((c) => c.id === candidateId);
    if (!candidate) throw new Error(`Evolution candidate not found: ${candidateId}`);
    if (candidate.status !== 'proposed') {
      throw new Error(`Candidate ${candidateId} cannot be evaluated from status '${candidate.status}'`);
    }

    const [gateResult] = applyResearchGates(
      [input.gateCandidate],
      input.thresholds ?? RESEARCH_GATES,
      { priorPValues: input.priorPValues },
    );
    candidate.gateResult = gateResult;
    candidate.maxDrawdownPct = input.maxDrawdownPct;

    const reasons: string[] = [];
    if (!gateResult?.passes) {
      reasons.push(`failed gates: ${(gateResult?.failed ?? ['missing']).join(', ')}`);
    }
    if (!Number.isFinite(input.maxDrawdownPct) || input.maxDrawdownPct < 0 || input.maxDrawdownPct > this.maxCandidateDrawdownPct) {
      reasons.push(`maxDrawdownPct=${input.maxDrawdownPct} exceeds limit ${this.maxCandidateDrawdownPct}%`);
    }
    if (input.weeklyGains) {
      const proof = evaluateHalfYearProof({ weeklyGains: input.weeklyGains });
      candidate.halfYearProof = proof;
      if (!proof.accepted) {
        reasons.push(`half-year proof failed: ${proof.reason} (weeks=${proof.weeks}, t=${proof.t.toFixed(2)})`);
      }
    }

    if (reasons.length > 0) {
      candidate.status = 'rejected_gates';
      candidate.reason = reasons.join('; ');
      this.appendLedger({
        event: 'rejected',
        candidateId: candidate.id,
        fromVersion: this.activeGenome.version,
        toVersion: this.activeGenome.version,
        summary: `Rejected "${candidate.label}": ${candidate.reason}`,
      });
    } else {
      candidate.status = 'evaluated_pass';
      candidate.reason = 'Cleared all research gates and drawdown checks';
      this.appendLedger({
        event: 'evaluated_pass',
        candidateId: candidate.id,
        fromVersion: this.activeGenome.version,
        toVersion: this.activeGenome.version,
        summary: `Candidate "${candidate.label}" passed research gates (dd=${input.maxDrawdownPct.toFixed(2)}%)`,
      });
    }
    this.saveGovernance();
    return candidate;
  }

  startShadowTrial(candidateId: string): EvolutionCandidate {
    const candidate = this.candidates.find((c) => c.id === candidateId);
    if (!candidate) throw new Error(`Evolution candidate not found: ${candidateId}`);
    if (candidate.status !== 'evaluated_pass') {
      throw new Error(`Candidate ${candidateId} must pass research gates before shadow trial (status='${candidate.status}')`);
    }
    candidate.status = 'shadow';
    this.appendLedger({
      event: 'shadow_started',
      candidateId: candidate.id,
      fromVersion: this.activeGenome.version,
      toVersion: this.activeGenome.version,
      summary: `Shadow trial started for "${candidate.label}" (requires >= ${this.minShadowTrades} trades)`,
    });
    this.saveGovernance();
    return candidate;
  }

  recordShadowTrade(candidateId: string, returnBps: number, drawdownPct: number): void {
    const candidate = this.candidates.find((c) => c.id === candidateId);
    if (!candidate || candidate.status !== 'shadow') return;
    if (!Number.isFinite(returnBps) || !Number.isFinite(drawdownPct)) return;
    candidate.shadowStats.trades += 1;
    if (returnBps > 0) candidate.shadowStats.wins += 1;
    candidate.shadowStats.cumulativeReturnBps += returnBps;
    candidate.shadowStats.maxDrawdownPct = Math.max(candidate.shadowStats.maxDrawdownPct, Math.max(0, drawdownPct));
    this.saveGovernance();
  }

  promoteCandidate(candidateId: string): { promoted: boolean; reason: string; genome?: StrategyGenome } {
    const candidate = this.candidates.find((c) => c.id === candidateId);
    if (!candidate) return { promoted: false, reason: `Candidate not found: ${candidateId}` };
    if (candidate.status !== 'shadow') {
      return { promoted: false, reason: `Candidate status must be 'shadow', got '${candidate.status}'` };
    }
    if (candidate.shadowStats.trades < this.minShadowTrades) {
      return {
        promoted: false,
        reason: `Insufficient shadow trades: ${candidate.shadowStats.trades}/${this.minShadowTrades}`,
      };
    }
    const meanShadowBps = candidate.shadowStats.cumulativeReturnBps / candidate.shadowStats.trades;
    if (!(meanShadowBps > 0)) {
      return { promoted: false, reason: `Shadow expectancy not positive (${meanShadowBps.toFixed(2)} bps)` };
    }
    if (candidate.shadowStats.maxDrawdownPct > this.maxCandidateDrawdownPct) {
      return {
        promoted: false,
        reason: `Shadow drawdown ${candidate.shadowStats.maxDrawdownPct.toFixed(2)}% exceeds ${this.maxCandidateDrawdownPct}%`,
      };
    }

    const prev = { ...this.activeGenome, status: 'superseded' as const, params: { ...this.activeGenome.params } };
    this.genomeHistory.push(prev);
    const nextVersion = Math.max(prev.version, ...this.genomeHistory.map((g) => g.version)) + 1;
    const promotedGenome: StrategyGenome = {
      version: nextVersion,
      parentVersion: prev.version,
      label: candidate.label,
      promptRevision: candidate.promptRevision,
      createdAt: Date.now(),
      params: { ...candidate.resolvedParams },
      sourceCandidateId: candidate.id,
      status: 'active',
    };
    this.activeGenome = promotedGenome;
    candidate.status = 'promoted';
    candidate.reason = `Promoted to v${nextVersion} (shadow mean ${meanShadowBps.toFixed(2)} bps over ${candidate.shadowStats.trades} trades)`;
    this.liveMonitor = { trades: 0, wins: 0, cumulativeReturnBps: 0, currentDrawdownPct: 0 };
    this.appendLedger({
      event: 'promoted',
      candidateId: candidate.id,
      fromVersion: prev.version,
      toVersion: nextVersion,
      summary: candidate.reason,
    });
    this.saveGovernance();
    log.info(`🧬 [evolution] Promoted v${prev.version} -> v${nextVersion}: ${candidate.label}`);
    return { promoted: true, reason: candidate.reason, genome: promotedGenome };
  }

  recordLivePerformance(returnBps: number, currentDrawdownPct: number): RollbackResult {
    if (Number.isFinite(returnBps)) {
      this.liveMonitor.trades += 1;
      if (returnBps > 0) this.liveMonitor.wins += 1;
      this.liveMonitor.cumulativeReturnBps += returnBps;
    }
    if (Number.isFinite(currentDrawdownPct) && currentDrawdownPct >= 0) {
      this.liveMonitor.currentDrawdownPct = Math.max(this.liveMonitor.currentDrawdownPct, currentDrawdownPct);
    }
    const result = this.checkAutoRollback();
    if (!result.rolledBack) {
      this.saveGovernance();
    }
    return result;
  }

  checkAutoRollback(): RollbackResult {
    const current = this.activeGenome;
    if (current.parentVersion === null) {
      return { rolledBack: false, fromVersion: current.version, toVersion: current.version, reason: 'Already on base v1' };
    }
    if (this.liveMonitor.currentDrawdownPct > this.rollbackPolicy.maxDrawdownPct) {
      return this.executeRollback(
        'auto_rollback',
        `Drawdown breach: ${this.liveMonitor.currentDrawdownPct.toFixed(2)}% > ${this.rollbackPolicy.maxDrawdownPct}%`,
      );
    }
    if (this.liveMonitor.trades >= this.rollbackPolicy.minLiveTrades) {
      const meanBps = this.liveMonitor.cumulativeReturnBps / this.liveMonitor.trades;
      if (meanBps < this.rollbackPolicy.minMeanReturnBps) {
        return this.executeRollback(
          'auto_rollback',
          `Live expectancy breach: ${meanBps.toFixed(2)} bps < ${this.rollbackPolicy.minMeanReturnBps} bps over ${this.liveMonitor.trades} trades`,
        );
      }
    }
    return { rolledBack: false, fromVersion: current.version, toVersion: current.version, reason: 'Within policy' };
  }

  manualRollback(reason = 'Operator requested rollback'): RollbackResult {
    if (this.activeGenome.parentVersion === null) {
      return {
        rolledBack: false,
        fromVersion: this.activeGenome.version,
        toVersion: this.activeGenome.version,
        reason: 'Already on base v1 — no parent genome to restore',
      };
    }
    return this.executeRollback('manual_rollback', reason.trim().slice(0, 200) || 'Operator requested rollback');
  }

  private executeRollback(event: 'auto_rollback' | 'manual_rollback', reason: string): RollbackResult {
    const failed = this.activeGenome;
    const parentIdx = this.genomeHistory.findIndex((g) => g.version === failed.parentVersion);
    if (parentIdx === -1) {
      return {
        rolledBack: false,
        fromVersion: failed.version,
        toVersion: failed.version,
        reason: `Parent version v${failed.parentVersion} missing from history`,
      };
    }
    const parent = this.genomeHistory.splice(parentIdx, 1)[0]!;
    this.genomeHistory.push({ ...failed, status: 'rolled_back', params: { ...failed.params } });
    this.activeGenome = { ...parent, status: 'active', params: { ...parent.params } };
    this.liveMonitor = { trades: 0, wins: 0, cumulativeReturnBps: 0, currentDrawdownPct: 0 };
    this.appendLedger({
      event,
      candidateId: failed.sourceCandidateId ?? undefined,
      fromVersion: failed.version,
      toVersion: parent.version,
      summary: reason,
    });
    this.saveGovernance();
    log.warn(`⚠️ [evolution] ${event.toUpperCase()} v${failed.version} -> v${parent.version}: ${reason}`);
    return { rolledBack: true, fromVersion: failed.version, toVersion: parent.version, reason };
  }

  getActiveGenome(): StrategyGenome {
    return { ...this.activeGenome, params: { ...this.activeGenome.params } };
  }

  getGovernanceState(): EvolutionGovernanceState {
    return {
      activeGenome: this.getActiveGenome(),
      genomeHistory: this.genomeHistory.slice(-25).map((g) => ({ ...g, params: { ...g.params } })),
      safetyRails: GENOME_SAFETY_RAILS,
      immutableInvariants: IMMUTABLE_HARD_INVARIANTS,
      rollbackPolicy: { ...this.rollbackPolicy },
      minShadowTrades: this.minShadowTrades,
      maxCandidateDrawdownPct: this.maxCandidateDrawdownPct,
      liveMonitor: { ...this.liveMonitor },
      candidates: this.candidates.slice(-30),
      ledger: this.ledger.slice(-50).reverse(),
      episodeStore: this.episodeMemory.getStats(),
      externalVectorDb: false,
    };
  }

  saveGovernance(): void {
    try {
      const payload = {
        version: 1,
        savedAt: Date.now(),
        activeGenome: this.activeGenome,
        genomeHistory: this.genomeHistory,
        candidates: this.candidates,
        ledger: this.ledger,
        liveMonitor: this.liveMonitor,
      };
      atomicWriteFileSafe(this.ledgerPath, JSON.stringify(payload, null, 2));
    } catch {
      // Non-fatal in read-only test contexts
    }
  }

  loadGovernance(): void {
    try {
      if (!fs.existsSync(this.ledgerPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.ledgerPath, 'utf-8')) as Partial<{
        activeGenome: StrategyGenome;
        genomeHistory: StrategyGenome[];
        candidates: EvolutionCandidate[];
        ledger: EvolutionLedgerEntry[];
        liveMonitor: LiveMonitorWindow;
      }>;
      if (parsed.activeGenome && typeof parsed.activeGenome.version === 'number' && parsed.activeGenome.params) {
        const check = this.validateGenomeParams(parsed.activeGenome.params, defaultGenomeParams());
        if (check.valid) {
          this.activeGenome = {
            ...parsed.activeGenome,
            params: check.resolved,
            status: 'active',
          };
        }
      }
      if (Array.isArray(parsed.genomeHistory)) this.genomeHistory = parsed.genomeHistory.slice(-50);
      if (Array.isArray(parsed.candidates)) this.candidates = parsed.candidates.slice(-100);
      if (Array.isArray(parsed.ledger)) this.ledger = parsed.ledger.slice(-200);
      if (parsed.liveMonitor && typeof parsed.liveMonitor.trades === 'number') {
        this.liveMonitor = {
          trades: Math.max(0, Math.floor(parsed.liveMonitor.trades)),
          wins: Math.max(0, Math.floor(parsed.liveMonitor.wins ?? 0)),
          cumulativeReturnBps: Number.isFinite(parsed.liveMonitor.cumulativeReturnBps) ? parsed.liveMonitor.cumulativeReturnBps : 0,
          currentDrawdownPct: Number.isFinite(parsed.liveMonitor.currentDrawdownPct) ? Math.max(0, parsed.liveMonitor.currentDrawdownPct) : 0,
        };
      }
    } catch {
      // Corrupt ledger falls back safely to v1 defaults
    }
  }

  /** Restore all evolution state from disk */
  private restoreState(): void {
    const saved = loadEvolution();
    if (saved) {
      this.tradeHistory.load(saved.tradeHistory);
      this.memory.load(saved.shortTermMemory, saved.longTermMemory);
      this.pressureEngine.load(saved.strategies, saved.generation);
      log.info(`🧬 Evolution state restored: ${saved.tradeHistory.length} trades, Gen ${saved.generation}`);
    }
  }

  /** Attach a Sigmoid·GA sentiment engine for persistent GA state */
  private sentimentEngineRef: { getGAPopulation(): GAPopulation; loadGAPopulation(p: GAPopulation): void } | null = null;

  /** Register the sentiment engine so GA state is persisted with evolution */
  attachSentimentEngine(engine: { getGAPopulation(): GAPopulation; loadGAPopulation(p: GAPopulation): void }): void {
    this.sentimentEngineRef = engine;
    // If restored evolution has a GA population, feed it to the engine
    const saved = loadEvolution();
    if (saved?.gaPopulation) {
      engine.loadGAPopulation(saved.gaPopulation);
      log.info(`🧬 GA population restored: Gen ${saved.gaPopulation.generation}, ${saved.gaPopulation.chromosomes.length} chromosomes`);
    }
  }

  /** Persist all evolution state to disk */
  persistState(): void {
    saveEvolution({
      tradeHistory: this.tradeHistory.getAllEntries(),
      shortTermMemory: this.memory.getShortTermMemories(),
      longTermMemory: this.memory.getLongTermMemories(),
      strategies: this.pressureEngine.getAllStrategies(),
      generation: this.pressureEngine.getGeneration(),
      gaPopulation: this.sentimentEngineRef?.getGAPopulation(),
    });
  }

  getStatus(): Record<string, unknown> {
    return {
      generation: this.pressureEngine.getGeneration(),
      memory: this.memory.getStats(),
      tradeHistory: this.tradeHistory.getStats(),
      bestStrategy: this.pressureEngine.getBestStrategy()?.fitness ?? 0,
    };
  }

  /** Reset trade history without affecting strategies, generation, or memory */
  resetTradeHistory(): void {
    const prevCount = this.tradeHistory.getStats().totalEntries;
    this.tradeHistory.clear();
    this.agentOutcomes.clear();
    log.info(`🧹 Trade history reset: ${prevCount} entries cleared (strategies + generation preserved)`);
  }

  // v2.0.139: Trimmed to generation only. The aggregate trade-history stats
  // (winRate/Sharpe/maxDrawdown/etc.), fitness breakdown, memory counts, and
  // strategy list were pure UI display with no functional consumer — removed.
  // OLR/shadow-trade state is served separately via the top-level olrState field.
  getEvolutionData(): Record<string, unknown> {
    return {
      generation: this.pressureEngine.getGeneration(),
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // v2.0.41: Evolution params now have DETERMINISTIC ENFORCEMENT.
  //
  // signalThreshold → directly overrides HACP consensusThreshold.
  //   The Evolution Engine's best strategy signalThreshold (0.1-0.95)
  //   is applied as the HACP consensus threshold via
  //   hacpEngine.setEvolutionThreshold() every cycle.
  //   This means: if Evolution says "be pickier" (high signalThreshold),
  //   the consensus threshold actually rises — agents need stronger
  //   directional agreement to pass.
  //
  // riskAversion → no longer controls position size (Market Agent does).
  //   riskAversion is still used in getContextForAgent() as informational
  //   context for the LLM, but it does NOT deterministically enforce
  //   any position size cap.
  //
  // ⚠️ MAINTENANCE NOTE: If you add new Evolution param enforcement,
  // you MUST update this comment AND add the enforcement code in the
  // appropriate runtime location (HACP, Risk Engine, etc.). Evolution
  // params without deterministic enforcement are just decoration.
  // ═══════════════════════════════════════════════════════════════

  getContextForAgent(regime: MarketRegime): string {
    const memories = this.memory.recall(regime, 5);
    const bestStrat = this.pressureEngine.getBestStrategy();
    const tradeSummary = this.tradeHistory.getSummary(3);
    const allAgentRoles: AgentRole[] = [
      'fractal_momentum_sentinel', 'onchain_whisperer', 'rbc_sentiment_analyst',
      'news_reporter', 'independent_risk_auditor',
    ];

    // v2.0.41: Changed label from "HARD CONSTRAINTS" to "STRATEGY CONTEXT"
    // because maxPositionSize is no longer enforced (Market Agent controls
    // size). Only signalThreshold has deterministic enforcement (via
    // setEvolutionThreshold in HACP). Other params are informational.
    let ctx = `=== EVOLUTION STRATEGY CONTEXT ===\n`;
    ctx += `signalThreshold is DETERMINISTICALLY ENFORCED as the HACP consensus threshold.\n`;
    ctx += `Other params are informational — Market Agent controls position size.\n\n`;

    if (bestStrat) {
      const p = bestStrat.parameters;
      const minConfForTrade = (0.3 + p.signalThreshold * 0.5).toFixed(2);

      ctx += `  riskAversion=${p.riskAversion.toFixed(2)}  (0=aggro, 1=conservative) [informational]\n`;
      ctx += `  signalThreshold=${p.signalThreshold.toFixed(2)}  [ENFORCED as consensus threshold]\n`;
      ctx += `  ── DERIVED ──\n`;
      ctx += `  minConfidenceForTrade=${minConfForTrade}  (informational — LLM should consider)\n`;
      ctx += `  momentumWindow=${p.momentumWindow}  (informational — signals inside this window get more weight)\n`;
      ctx += `  volatilityThreshold=${p.volatilityThreshold.toFixed(4)}  (informational — vol > this suggests caution)\n`;

      // v2.0.62: Options-specific strategy context for Stocks/Indices.
      // Only shown when the strategy has optionsParams (set when asset type
      // is stocks/indices/tradfi). These parameters guide the agents' use
      // of options data (IV Rank, Gamma, P/C ratio, Event Risk).
      if (p.optionsParams) {
        const op = p.optionsParams;
        ctx += `  ── OPTIONS STRATEGY (Stocks/Indices) ──\n`;
        ctx += `  minIVRankForPremiumSell=${op.minIVRankForPremiumSell.toFixed(0)}/100  [ENFORCED — veto premium sell below this IVR]\n`;
        ctx += `  maxIVRankForDebit=${op.maxIVRankForDebit.toFixed(0)}/100  [ENFORCED — veto debit spreads above this IVR]\n`;
        ctx += `  gammaRegimePreference=${op.gammaRegimePreference}  [informational — prefer this gamma regime]\n`;
        ctx += `  maxImpliedMovePct=${(op.maxImpliedMovePct * 100).toFixed(1)}%  [ENFORCED — veto if implied move exceeds this]\n`;
        ctx += `  putCallOIThreshold=${op.putCallOIThreshold.toFixed(2)}  [informational — P/C OI > this = bearish]\n`;
        ctx += `  eventRiskTolerance=${op.eventRiskTolerance}  [informational — OPEX tolerated (LLM judges breakout vs failure); earnings/FOMC veto]\n`;
        ctx += `  targetPOP=${(op.targetPOP * 100).toFixed(0)}%  [informational — target probability of profit]\n`;
      }

      ctx += `\n`;
      ctx += `Generation: ${this.pressureEngine.getGeneration()}\n`;
      ctx += `Best Strategy Fitness: ${(bestStrat.fitness * 100).toFixed(1)}%\n`;
    } else {
      ctx += `  (no best strategy yet — using default constraints)\n`;
      ctx += `  minConfidenceForTrade=0.50\n`;
      ctx += `\n`;
      ctx += `Generation: ${this.pressureEngine.getGeneration()}\n`;
    }

    ctx += `\n${tradeSummary}\n`;

    // Per-agent outcome summary
    ctx += `\n=== Agent Track Records (recent) ===\n`;
    for (const role of allAgentRoles) {
      ctx += this.agentOutcomes.getContextSummary(role, 3) + '\n';
    }
    ctx += `\n`;

    if (memories.length > 0) {
      ctx += `Relevant Past Experiences:\n`;
      for (const m of memories.slice(0, 3)) {
        ctx += `- [${m.type}] ${m.lessons.join(', ')}\n`;
      }
    }

    return ctx;
  }
}