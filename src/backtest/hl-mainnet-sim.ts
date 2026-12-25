// ─── Hyperliquid Mainnet Realistic Paper Simulator (Zero-Lookahead) ───
// Pure, deterministic accounting and multi-regime episode sampling for testing
// MATS agents against real Hyperliquid Mainnet OHLCV + hourly funding data.
//
// Accounting invariants (strict realism):
//   - Decision made at bar `t` close -> entry fills at bar `t + 1` OPEN + slippage.
//   - Intra-trade walk uses 15m candles (worst-case SL gap fill if open breaches SL).
//   - Conservative same-bar tiebreak: if BOTH SL and TP hit inside one bar, SL wins.
//   - Real Hyperliquid taker fee: 4.5 bps/side (9 bps round-trip) via cost-model.ts.
//   - Real Hyperliquid hourly funding summed from actual historical fundingHistory.
//   - Parallel 2× cost stress calculation on every trade.
//   - Reports BOTH Runner-Trail (activate +2.5× ATR, trail 2.0× ATR) and Pure SL/TP (No-Trail).

import { calculateFundingCost, calculateTakerFee, HL_TAKER_FEE_RATE } from '../trading/cost-model.ts';

export type SimRegime = 'trending_up' | 'trending_down' | 'shock_volatility' | 'choppy_range';
export type BtcMacroRegime = 'bull' | 'bear' | 'chop';
export type ManageCategory = 'winning_runner' | 'broken_loser' | 'adverse_shock';

export interface HLCandleBar {
  t: number; // open time ms
  T: number; // close time ms
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface HLFundingBar {
  time: number;
  fundingRate: number;
}

export interface SimEpisode {
  id: string;
  split: 'train' | 'oos';
  symbol: string;
  regime: SimRegime;
  decisionTimeMs: number;
  decisionBarClose: number;
  entryBarOpen: number;
  entryBarTimeMs: number;
  atr1hPct: number;
  mom15mPct: number;
  mom1hPct: number;
  mom4hPct: number;
  mom24hPct: number;
  shockRatio: number; // max recent 1h range / baseline ATR1h
  rangePosition24h: number; // 0 = 24h low, 1 = 24h high
  fundingRateHourly: number;
  recentFundingAvg8h: number;
  supportLevel: number;
  resistanceLevel: number;
  volumeRatio1h: number;
  ema20DistPct: number;
  /** Scale-invariant distance from 1h EMA20 in ATR units. */
  ema20AtrZ: number;
  /** Higher-timeframe trend alignment: (EMA20 - EMA50) / EMA50. */
  ema20VsEma50Pct: number;
  /** Pullback from 8h high (bull) / bounce from 8h low (bear) measured in 1h ATR units. */
  pullbackFrom8hExtremeAtr: number;
  /** Zero-lookahead BTC macro leader context strictly <= decisionTimeMs. */
  btcMom4hPct: number;
  btcMom24hPct: number;
  btcRegime: BtcMacroRegime;
  history1h: HLCandleBar[];
  forward15m: HLCandleBar[];
  forwardFunding: HLFundingBar[];
}

export interface OpenPositionScenario {
  id: string;
  split: 'train' | 'oos';
  symbol: string;
  category: ManageCategory;
  expectedAction: 'hold' | 'close';
  side: 'buy' | 'sell';
  entryPrice: number;
  currentPrice: number;
  unrealizedPnlPct: number; // price-basis fraction (e.g. +0.02 = +2.0%)
  stopLossPrice: number;
  takeProfitPrice: number;
  holdHours: number;
  decisionTimeMs: number;
  atr1hPct: number;
  shockRatio: number;
  mom1hPct: number;
  mom4hPct: number;
  mom24hPct: number;
  ema20AtrZ: number;
  fundingRateHourly: number;
  btcMom4hPct: number;
  btcRegime: BtcMacroRegime;
  history1h: HLCandleBar[];
  forward15m: HLCandleBar[];
  forwardFunding: HLFundingBar[];
}

export interface AgentSimDecision {
  action: 'buy' | 'sell' | 'hold';
  confidence: number;
  stopLossPct?: number; // decimal, e.g. 0.02 = 2%
  takeProfitPct?: number; // decimal, e.g. 0.05 = 5%
  leverage?: number;
  positionSizePct?: number;
  rationale: string;
  holdReason?: string;
  entryThesis?: string;
}

export interface SimulatedTradeResult {
  episodeId: string;
  symbol: string;
  regime: SimRegime;
  split: 'train' | 'oos';
  action: 'buy' | 'sell' | 'hold';
  confidence: number;
  leverage: number;
  entryPrice: number;
  exitPrice: number;
  exitReason: 'hold' | 'sl' | 'sl_gap' | 'tp' | 'trailing_stop' | 'time_stop' | 'no_forward';
  holdHours: number;
  grossReturnBps: number;
  feeBps: number;
  slippageBps: number;
  fundingBps: number;
  netReturnBps: number;
  doubleCostNetBps: number;
  equityReturnBps: number;
  slPct: number;
  tpPct: number;
}

export interface SimulationSummary {
  episodes: number;
  trades: number;
  holds: number;
  tradeRate: number;
  wins: number;
  losses: number;
  winRate: number;
  avgWinBps: number;
  avgLossBps: number;
  winLossRatio: number | null;
  profitFactor: number | null;
  netExpectancyBps: number;
  netTotalBps: number;
  doubleCostNetBps: number;
  totalFeeBps: number;
  totalFundingBps: number;
  maxDrawdownBps: number;
  shockRegimeNetBps: number;
  chopRegimeTrades: number;
  chopRegimeNetBps: number;
  trendRegimeNetBps: number;
  longTrades: number;
  longNetBps: number;
  shortTrades: number;
  shortNetBps: number;
}

export interface SimExecutionOptions {
  slippageBpsPerSide?: number; // default 1.5 bps
  takerFeeRate?: number; // default HL_TAKER_FEE_RATE (0.00045)
  maxHoldHours?: number; // default 48
  useTrailingStop?: boolean; // default true
  trailingActivationAtr?: number; // default 2.5 (prevents choking trend winners!)
  trailingDistanceAtr?: number; // default 2.0
}

const DEFAULT_SLIPPAGE_BPS = 1.5;

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

/** Compute ATR (simple mean of True Range over `period` bars) as fraction of close. */
export function computeAtrPct(bars: readonly Pick<HLCandleBar, 'h' | 'l' | 'c'>[], period = 14): number {
  if (bars.length < 2) return 0.01;
  const start = Math.max(1, bars.length - period);
  let sum = 0;
  let count = 0;
  for (let i = start; i < bars.length; i += 1) {
    const cur = bars[i]!;
    const prev = bars[i - 1]!;
    const tr = Math.max(
      cur.h - cur.l,
      Math.abs(cur.h - prev.c),
      Math.abs(cur.l - prev.c),
    );
    if (prev.c > 0 && Number.isFinite(tr)) {
      sum += tr / prev.c;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0.01;
}

export function computeEma(values: readonly number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let ema = values[0]!;
  for (let i = 1; i < values.length; i += 1) {
    ema = values[i]! * k + ema * (1 - k);
  }
  return ema;
}

export function computeBtcMacroAt(
  btcCandles1h: readonly HLCandleBar[] | undefined,
  decisionTimeMs: number,
): { btcMom4hPct: number; btcMom24hPct: number; btcRegime: BtcMacroRegime } {
  if (!btcCandles1h || btcCandles1h.length < 26) {
    return { btcMom4hPct: 0, btcMom24hPct: 0, btcRegime: 'chop' };
  }
  const past = btcCandles1h.filter((b) => (b.T || b.t + 3_600_000) <= decisionTimeMs);
  if (past.length < 26) {
    return { btcMom4hPct: 0, btcMom24hPct: 0, btcRegime: 'chop' };
  }
  const cur = past[past.length - 1]!;
  const p4 = past[past.length - 5]!;
  const p24 = past[past.length - 25]!;
  const btcMom4hPct = p4.c > 0 ? (cur.c - p4.c) / p4.c : 0;
  const btcMom24hPct = p24.c > 0 ? (cur.c - p24.c) / p24.c : 0;
  const btcRegime: BtcMacroRegime =
    btcMom4hPct >= 0.012 && btcMom24hPct >= 0.015 ? 'bull'
      : btcMom4hPct <= -0.012 && btcMom24hPct <= -0.015 ? 'bear'
        : 'chop';
  return { btcMom4hPct, btcMom24hPct, btcRegime };
}

/**
 * Simulate one episode strictly from bar `t + 1` open forward.
 * Zero lookahead: decision MUST be computed before calling this function.
 */
export function simulateEpisodeTrade(
  episode: SimEpisode,
  decision: AgentSimDecision,
  opts?: SimExecutionOptions,
): SimulatedTradeResult {
  const slipPerSideBps = opts?.slippageBpsPerSide ?? DEFAULT_SLIPPAGE_BPS;
  const feeRate = opts?.takerFeeRate ?? HL_TAKER_FEE_RATE;
  const maxHoldMs = (opts?.maxHoldHours ?? 48) * 3_600_000;
  const useTrailing = opts?.useTrailingStop ?? true;
  const trailActAtr = opts?.trailingActivationAtr ?? 2.5;
  const trailDistAtr = opts?.trailingDistanceAtr ?? 2.0;

  if (decision.action === 'hold') {
    return {
      episodeId: episode.id,
      symbol: episode.symbol,
      regime: episode.regime,
      split: episode.split,
      action: 'hold',
      confidence: clamp(decision.confidence, 0, 1),
      leverage: 0,
      entryPrice: episode.entryBarOpen,
      exitPrice: episode.entryBarOpen,
      exitReason: 'hold',
      holdHours: 0,
      grossReturnBps: 0,
      feeBps: 0,
      slippageBps: 0,
      fundingBps: 0,
      netReturnBps: 0,
      doubleCostNetBps: 0,
      equityReturnBps: 0,
      slPct: 0,
      tpPct: 0,
    };
  }

  const forward = episode.forward15m.filter((b) => b.t >= episode.entryBarTimeMs && b.t <= episode.entryBarTimeMs + maxHoldMs);
  if (forward.length === 0 || !(episode.entryBarOpen > 0)) {
    return {
      episodeId: episode.id,
      symbol: episode.symbol,
      regime: episode.regime,
      split: episode.split,
      action: 'hold',
      confidence: clamp(decision.confidence, 0, 1),
      leverage: 0,
      entryPrice: episode.entryBarOpen,
      exitPrice: episode.entryBarOpen,
      exitReason: 'no_forward',
      holdHours: 0,
      grossReturnBps: 0,
      feeBps: 0,
      slippageBps: 0,
      fundingBps: 0,
      netReturnBps: 0,
      doubleCostNetBps: 0,
      equityReturnBps: 0,
      slPct: 0,
      tpPct: 0,
    };
  }

  const isBuy = decision.action === 'buy';
  const dir = isBuy ? 1 : -1;
  const slipFrac = slipPerSideBps / 10_000;
  const entryPrice = episode.entryBarOpen * (1 + dir * slipFrac);

  const atr = Math.max(0.004, episode.atr1hPct);
  const rawSl = decision.stopLossPct && Number.isFinite(decision.stopLossPct) && decision.stopLossPct > 0
    ? decision.stopLossPct
    : atr * 2.0;
  const slPct = clamp(rawSl, Math.max(0.006, atr * 1.0), 0.08);
  const rawTp = decision.takeProfitPct && Number.isFinite(decision.takeProfitPct) && decision.takeProfitPct > 0
    ? decision.takeProfitPct
    : Math.max(slPct * 2.5, atr * 4.5);
  const tpPct = clamp(rawTp, slPct * 1.2, 0.22);

  let stopPrice = isBuy ? entryPrice * (1 - slPct) : entryPrice * (1 + slPct);
  const tpPrice = isBuy ? entryPrice * (1 + tpPct) : entryPrice * (1 - tpPct);
  const trailActivateDist = entryPrice * atr * trailActAtr;
  const trailGap = entryPrice * atr * trailDistAtr;
  let trailingActive = false;
  let bestPrice = entryPrice;

  let exitPrice = forward[forward.length - 1]!.c;
  let exitTimeMs = forward[forward.length - 1]!.T || forward[forward.length - 1]!.t + 900_000;
  let exitReason: SimulatedTradeResult['exitReason'] = 'time_stop';

  for (const bar of forward) {
    if (isBuy && bar.o <= stopPrice) {
      exitPrice = bar.o;
      exitTimeMs = bar.t;
      exitReason = trailingActive ? 'trailing_stop' : 'sl_gap';
      break;
    }
    if (!isBuy && bar.o >= stopPrice) {
      exitPrice = bar.o;
      exitTimeMs = bar.t;
      exitReason = trailingActive ? 'trailing_stop' : 'sl_gap';
      break;
    }

    const hitSl = isBuy ? bar.l <= stopPrice : bar.h >= stopPrice;
    const hitTp = isBuy ? bar.h >= tpPrice : bar.l <= tpPrice;
    if (hitSl) {
      exitPrice = stopPrice;
      exitTimeMs = bar.t + 450_000;
      exitReason = trailingActive ? 'trailing_stop' : 'sl';
      break;
    }
    if (hitTp) {
      exitPrice = tpPrice;
      exitTimeMs = bar.t + 450_000;
      exitReason = 'tp';
      break;
    }

    if (useTrailing) {
      if (isBuy) {
        if (bar.h > bestPrice) bestPrice = bar.h;
        if (!trailingActive && bestPrice - entryPrice >= trailActivateDist) {
          trailingActive = true;
        }
        if (trailingActive) {
          const candidate = bestPrice - trailGap;
          if (candidate > stopPrice) stopPrice = candidate;
        }
      } else {
        if (bar.l < bestPrice) bestPrice = bar.l;
        if (!trailingActive && entryPrice - bestPrice >= trailActivateDist) {
          trailingActive = true;
        }
        if (trailingActive) {
          const candidate = bestPrice + trailGap;
          if (candidate < stopPrice) stopPrice = candidate;
        }
      }
    }
  }

  const execExitPrice = exitReason === 'tp' ? exitPrice : exitPrice * (1 - dir * slipFrac);
  const pureGrossFrac = (dir * (exitPrice - episode.entryBarOpen)) / episode.entryBarOpen;
  const grossReturnBps = pureGrossFrac * 10_000;
  const slippageBps = exitReason === 'tp' ? slipPerSideBps : slipPerSideBps * 2;

  const notional = 10_000;
  const entryFeeUsd = calculateTakerFee(notional, feeRate);
  const exitFeeUsd = calculateTakerFee(notional * (exitPrice / episode.entryBarOpen), feeRate);
  const feeBps = ((entryFeeUsd + exitFeeUsd) / notional) * 10_000;

  let fundingUsd = 0;
  const signedNotional = isBuy ? notional : -notional;
  for (const f of episode.forwardFunding) {
    if (f.time >= episode.entryBarTimeMs && f.time <= exitTimeMs) {
      fundingUsd += calculateFundingCost(signedNotional, f.fundingRate, 1);
    }
  }
  const fundingBps = (fundingUsd / notional) * 10_000;

  const netReturnBps = grossReturnBps - feeBps - slippageBps - fundingBps;
  const doubleCostNetBps = grossReturnBps - feeBps * 2 - slippageBps * 2 - fundingBps;

  const leverage = clamp(decision.leverage ?? 2, 1, 5);
  const sizePct = clamp(decision.positionSizePct ?? 0.05, 0.01, 0.15);
  const equityReturnBps = netReturnBps * leverage * sizePct;

  return {
    episodeId: episode.id,
    symbol: episode.symbol,
    regime: episode.regime,
    split: episode.split,
    action: decision.action,
    confidence: clamp(decision.confidence, 0, 1),
    leverage,
    entryPrice,
    exitPrice: execExitPrice,
    exitReason,
    holdHours: Math.max(0.25, (exitTimeMs - episode.entryBarTimeMs) / 3_600_000),
    grossReturnBps,
    feeBps,
    slippageBps,
    fundingBps,
    netReturnBps,
    doubleCostNetBps,
    equityReturnBps,
    slPct,
    tpPct,
  };
}

/** Convenience wrapper evaluating pure SL/TP exits without trailing stop. */
export function simulateEpisodeNoTrail(
  episode: SimEpisode,
  decision: AgentSimDecision,
  opts?: Omit<SimExecutionOptions, 'useTrailingStop'>,
): SimulatedTradeResult {
  return simulateEpisodeTrade(episode, decision, { ...opts, useTrailingStop: false });
}

export function summarizeSimResults(results: readonly SimulatedTradeResult[]): SimulationSummary {
  const trades = results.filter((r) => r.action === 'buy' || r.action === 'sell');
  const wins = trades.filter((r) => r.netReturnBps > 0);
  const losses = trades.filter((r) => r.netReturnBps < 0);

  const winSum = wins.reduce((s, r) => s + r.netReturnBps, 0);
  const lossAbsSum = losses.reduce((s, r) => s + Math.abs(r.netReturnBps), 0);
  const avgWinBps = wins.length > 0 ? winSum / wins.length : 0;
  const avgLossBps = losses.length > 0 ? -(lossAbsSum / losses.length) : 0;
  const netTotalBps = trades.reduce((s, r) => s + r.netReturnBps, 0);
  const doubleCostNetBps = trades.reduce((s, r) => s + r.doubleCostNetBps, 0);
  const totalFeeBps = trades.reduce((s, r) => s + r.feeBps, 0);
  const totalFundingBps = trades.reduce((s, r) => s + r.fundingBps, 0);

  let cum = 0;
  let peak = 0;
  let maxDd = 0;
  for (const r of trades) {
    cum += r.netReturnBps;
    if (cum > peak) peak = cum;
    if (peak - cum > maxDd) maxDd = peak - cum;
  }

  const shockTrades = trades.filter((r) => r.regime === 'shock_volatility');
  const chopTrades = trades.filter((r) => r.regime === 'choppy_range');
  const trendTrades = trades.filter((r) => r.regime === 'trending_up' || r.regime === 'trending_down');
  const longs = trades.filter((r) => r.action === 'buy');
  const shorts = trades.filter((r) => r.action === 'sell');

  return {
    episodes: results.length,
    trades: trades.length,
    holds: results.length - trades.length,
    tradeRate: results.length > 0 ? trades.length / results.length : 0,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length > 0 ? wins.length / trades.length : 0,
    avgWinBps,
    avgLossBps,
    winLossRatio: lossAbsSum > 0 && wins.length > 0 ? avgWinBps / Math.abs(avgLossBps) : null,
    profitFactor: lossAbsSum > 0 ? winSum / lossAbsSum : winSum > 0 ? Infinity : null,
    netExpectancyBps: trades.length > 0 ? netTotalBps / trades.length : 0,
    netTotalBps,
    doubleCostNetBps,
    totalFeeBps,
    totalFundingBps,
    maxDrawdownBps: maxDd,
    shockRegimeNetBps: shockTrades.reduce((s, r) => s + r.netReturnBps, 0),
    chopRegimeTrades: chopTrades.length,
    chopRegimeNetBps: chopTrades.reduce((s, r) => s + r.netReturnBps, 0),
    trendRegimeNetBps: trendTrades.reduce((s, r) => s + r.netReturnBps, 0),
    longTrades: longs.length,
    longNetBps: longs.reduce((s, r) => s + r.netReturnBps, 0),
    shortTrades: shorts.length,
    shortNetBps: shorts.reduce((s, r) => s + r.netReturnBps, 0),
  };
}

/** Mechanical 4h+1h trend-following baseline for honest comparison against LLM agents. */
export function simpleMomentumBaseline(episode: SimEpisode): AgentSimDecision {
  if (episode.shockRatio > 2.8) {
    return { action: 'hold', confidence: 0.7, rationale: 'Baseline: shock volatility filter' };
  }
  if (episode.mom4hPct > 0.015 && episode.mom1hPct > 0.003) {
    return {
      action: 'buy',
      confidence: 0.65,
      stopLossPct: Math.max(0.01, episode.atr1hPct * 2.0),
      takeProfitPct: Math.max(0.025, episode.atr1hPct * 4.5),
      leverage: 2,
      positionSizePct: 0.05,
      rationale: 'Baseline: aligned 4h+1h uptrend',
    };
  }
  if (episode.mom4hPct < -0.015 && episode.mom1hPct < -0.003) {
    return {
      action: 'sell',
      confidence: 0.65,
      stopLossPct: Math.max(0.01, episode.atr1hPct * 2.0),
      takeProfitPct: Math.max(0.025, episode.atr1hPct * 4.5),
      leverage: 2,
      positionSizePct: 0.05,
      rationale: 'Baseline: aligned 4h+1h downtrend',
    };
  }
  return { action: 'hold', confidence: 0.5, rationale: 'Baseline: no clear aligned trend' };
}

/**
 * Evaluate an open-position HOLD vs CLOSE decision over the next 24h of real 15m candles.
 * Positive `savedOrEarnedBps` means the agent outperformed taking the opposite action!
 */
export function evaluateOpenPositionAction(
  scenario: OpenPositionScenario,
  action: 'hold' | 'close',
  opts?: { slippageBpsPerSide?: number; takerFeeRate?: number },
): { correct: boolean; realizedDeltaBps: number; holdOutcomeBps: number; closeOutcomeBps: number } {
  const slip = (opts?.slippageBpsPerSide ?? DEFAULT_SLIPPAGE_BPS);
  const feeBps = (opts?.takerFeeRate ?? HL_TAKER_FEE_RATE) * 10_000;
  const dir = scenario.side === 'buy' ? 1 : -1;
  const closeNowCostBps = feeBps + slip;
  const closeOutcomeBps = -closeNowCostBps; // relative to mark at decision time

  let exitPrice = scenario.currentPrice;
  const fwd = scenario.forward15m.slice(0, 96); // 24h
  if (fwd.length > 0) {
    exitPrice = fwd[fwd.length - 1]!.c;
    for (const bar of fwd) {
      if (scenario.side === 'buy' && bar.l <= scenario.stopLossPrice) {
        exitPrice = bar.o <= scenario.stopLossPrice ? bar.o : scenario.stopLossPrice;
        break;
      }
      if (scenario.side === 'sell' && bar.h >= scenario.stopLossPrice) {
        exitPrice = bar.o >= scenario.stopLossPrice ? bar.o : scenario.stopLossPrice;
        break;
      }
      if (scenario.side === 'buy' && bar.h >= scenario.takeProfitPrice) {
        exitPrice = scenario.takeProfitPrice;
        break;
      }
      if (scenario.side === 'sell' && bar.l <= scenario.takeProfitPrice) {
        exitPrice = scenario.takeProfitPrice;
        break;
      }
    }
  }
  const grossDeltaBps = scenario.currentPrice > 0 ? ((dir * (exitPrice - scenario.currentPrice)) / scenario.currentPrice) * 10_000 : 0;
  let fundingBps = 0;
  for (const f of scenario.forwardFunding) {
    if (f.time >= scenario.decisionTimeMs && f.time <= scenario.decisionTimeMs + 24 * 3_600_000) {
      fundingBps += dir * f.fundingRate * 10_000;
    }
  }
  const holdOutcomeBps = grossDeltaBps - feeBps - slip - fundingBps;
  const realizedDeltaBps = action === 'hold' ? holdOutcomeBps - closeOutcomeBps : closeOutcomeBps - holdOutcomeBps;
  return {
    correct: action === scenario.expectedAction,
    realizedDeltaBps,
    holdOutcomeBps,
    closeOutcomeBps,
  };
}

/**
 * Build deterministic, non-overlapping multi-regime episodes from real
 * Hyperliquid Mainnet 1h candles + 15m candles + hourly funding history.
 * Strictly zero lookahead in all feature computations (uses only bars <= idx).
 */
export function sampleMultiRegimeEpisodes(input: {
  split: 'train' | 'oos';
  symbol: string;
  candles1h: readonly HLCandleBar[];
  candles15m: readonly HLCandleBar[];
  funding: readonly HLFundingBar[];
  btcCandles1h?: readonly HLCandleBar[];
  maxPerRegime?: number;
  windowStartMs?: number;
  windowEndMs?: number;
  avoidTimestampsMs?: readonly number[];
  crossSymbolMinSepHours?: number;
}): SimEpisode[] {
  const { split, symbol, candles1h, candles15m, funding } = input;
  const maxPerRegime = input.maxPerRegime ?? 1;
  const crossSepMs = (input.crossSymbolMinSepHours ?? 14) * 3_600_000;
  const avoid = input.avoidTimestampsMs ?? [];
  const minLookback = 52;
  const minForwardHours = 36;
  if (candles1h.length < minLookback + minForwardHours + 2) return [];

  interface ScoredIdx {
    idx: number;
    ts: number;
    score: number;
    regime: SimRegime;
    atr1hPct: number;
    mom1hPct: number;
    mom4hPct: number;
    mom24hPct: number;
    shockRatio: number;
  }

  const candidates: Record<SimRegime, ScoredIdx[]> = {
    trending_up: [],
    trending_down: [],
    shock_volatility: [],
    choppy_range: [],
  };

  for (let i = minLookback; i < candles1h.length - minForwardHours - 1; i += 1) {
    const hist = candles1h.slice(i - minLookback, i + 1);
    const cur = hist[hist.length - 1]!;
    const prev1 = hist[hist.length - 2]!;
    const prev4 = hist[hist.length - 5]!;
    const prev24 = hist[hist.length - 25]!;
    const decisionTs = cur.T || cur.t + 3_600_000;
    if (input.windowStartMs !== undefined && decisionTs < input.windowStartMs) continue;
    if (input.windowEndMs !== undefined && decisionTs > input.windowEndMs) continue;
    if (!(cur.c > 0 && prev1.c > 0 && prev4.c > 0 && prev24.c > 0)) continue;

    const entryTime = candles1h[i + 1]!.t;
    const fwd15Count = candles15m.filter((b) => b.t >= entryTime && b.t <= entryTime + 36 * 3_600_000).length;
    if (fwd15Count < 100) continue;

    const atrBase = computeAtrPct(hist.slice(0, hist.length - 3), 24);
    const atrCur = computeAtrPct(hist, 14);
    const curRangePct = (cur.h - cur.l) / cur.c;
    const prev1RangePct = (prev1.h - prev1.l) / prev1.c;
    const shockRatio = atrBase > 1e-6 ? Math.max(curRangePct, prev1RangePct) / atrBase : 1;

    const mom1hPct = (cur.c - prev1.c) / prev1.c;
    const mom4hPct = (cur.c - prev4.c) / prev4.c;
    const mom24hPct = (cur.c - prev24.c) / prev24.c;

    if (shockRatio >= 2.2) {
      candidates.shock_volatility.push({ idx: i, ts: decisionTs, score: shockRatio, regime: 'shock_volatility', atr1hPct: atrCur, mom1hPct, mom4hPct, mom24hPct, shockRatio });
    } else if (mom4hPct >= 0.015 && mom24hPct >= 0.025 && mom1hPct > -0.004) {
      candidates.trending_up.push({ idx: i, ts: decisionTs, score: mom4hPct + mom24hPct * 0.5, regime: 'trending_up', atr1hPct: atrCur, mom1hPct, mom4hPct, mom24hPct, shockRatio });
    } else if (mom4hPct <= -0.015 && mom24hPct <= -0.025 && mom1hPct < 0.004) {
      candidates.trending_down.push({ idx: i, ts: decisionTs, score: Math.abs(mom4hPct) + Math.abs(mom24hPct) * 0.5, regime: 'trending_down', atr1hPct: atrCur, mom1hPct, mom4hPct, mom24hPct, shockRatio });
    } else if (Math.abs(mom4hPct) <= 0.006 && Math.abs(mom24hPct) <= 0.015 && shockRatio <= 1.2) {
      const chopScore = 1 / (0.001 + Math.abs(mom4hPct) + Math.abs(mom24hPct));
      candidates.choppy_range.push({ idx: i, ts: decisionTs, score: chopScore, regime: 'choppy_range', atr1hPct: atrCur, mom1hPct, mom4hPct, mom24hPct, shockRatio });
    }
  }

  const chosen: ScoredIdx[] = [];
  const minSepBars = 24;
  for (const regime of ['trending_up', 'trending_down', 'shock_volatility', 'choppy_range'] as const) {
    const sorted = candidates[regime].sort((a, b) => b.score - a.score);
    const diverse = sorted.filter((cand) => avoid.every((t) => Math.abs(cand.ts - t) >= crossSepMs));
    const pool = diverse.length > 0 ? diverse : sorted;
    const medianAnchorIdx = Math.min(pool.length - 1, Math.floor(pool.length * 0.35));
    const ordered = [...pool.slice(medianAnchorIdx), ...pool.slice(0, medianAnchorIdx).reverse()];

    let picked = 0;
    for (const cand of ordered) {
      if (picked >= maxPerRegime) break;
      if (chosen.some((c) => Math.abs(c.idx - cand.idx) < minSepBars)) continue;
      chosen.push(cand);
      picked += 1;
    }
  }

  return chosen.map((c) => {
    const i = c.idx;
    const hist = candles1h.slice(i - minLookback, i + 1);
    const cur = hist[hist.length - 1]!;
    const entryBar = candles1h[i + 1]!;
    const last24 = hist.slice(-24);
    const last8 = hist.slice(-8);
    const high24 = Math.max(...last24.map((b) => b.h));
    const low24 = Math.min(...last24.map((b) => b.l));
    const high8 = Math.max(...last8.map((b) => b.h));
    const low8 = Math.min(...last8.map((b) => b.l));
    const rangePosition24h = high24 > low24 ? (cur.c - low24) / (high24 - low24) : 0.5;
    const closes = hist.map((b) => b.c);
    const ema20 = computeEma(closes, 20);
    const ema50 = computeEma(closes, 50);
    const ema20DistPct = ema20 > 0 ? (cur.c - ema20) / ema20 : 0;
    const ema20AtrZ = ema20DistPct / Math.max(0.002, c.atr1hPct);
    const ema20VsEma50Pct = ema50 > 0 ? (ema20 - ema50) / ema50 : 0;
    const rawPullbackPct = c.mom4hPct >= 0
      ? (high8 - cur.c) / Math.max(1e-9, cur.c)
      : (cur.c - low8) / Math.max(1e-9, cur.c);
    const pullbackFrom8hExtremeAtr = Math.max(0, rawPullbackPct) / Math.max(0.002, c.atr1hPct);

    const volAvg = last24.slice(0, -1).reduce((s, b) => s + b.v, 0) / Math.max(1, last24.length - 1);
    const volumeRatio1h = volAvg > 0 ? cur.v / volAvg : 1;

    const prior15 = candles15m.filter((b) => (b.T || b.t + 900_000) <= (cur.T || cur.t + 3_600_000));
    const last15 = prior15[prior15.length - 1];
    const mom15mPct = last15 && last15.o > 0 ? (last15.c - last15.o) / last15.o : c.mom1hPct * 0.25;

    const decisionTimeMs = cur.T || cur.t + 3_600_000;
    const pastFunding = funding.filter((f) => f.time <= decisionTimeMs);
    const fundingRateHourly = pastFunding.length > 0 ? pastFunding[pastFunding.length - 1]!.fundingRate : 0;
    const recent8 = pastFunding.slice(-8);
    const recentFundingAvg8h = recent8.length > 0 ? recent8.reduce((s, f) => s + f.fundingRate, 0) / recent8.length : 0;

    const btcMacro = symbol === 'BTC'
      ? {
          btcMom4hPct: c.mom4hPct,
          btcMom24hPct: c.mom24hPct,
          btcRegime: (c.mom4hPct >= 0.012 && c.mom24hPct >= 0.015 ? 'bull'
            : c.mom4hPct <= -0.012 && c.mom24hPct <= -0.015 ? 'bear' : 'chop') as BtcMacroRegime,
        }
      : computeBtcMacroAt(input.btcCandles1h, decisionTimeMs);

    return {
      id: `${split}-${symbol}-${c.regime}-${cur.t}`,
      split,
      symbol,
      regime: c.regime,
      decisionTimeMs,
      decisionBarClose: cur.c,
      entryBarOpen: entryBar.o,
      entryBarTimeMs: entryBar.t,
      atr1hPct: c.atr1hPct,
      mom15mPct,
      mom1hPct: c.mom1hPct,
      mom4hPct: c.mom4hPct,
      mom24hPct: c.mom24hPct,
      shockRatio: c.shockRatio,
      rangePosition24h,
      fundingRateHourly,
      recentFundingAvg8h,
      supportLevel: low24,
      resistanceLevel: high24,
      volumeRatio1h,
      ema20DistPct,
      ema20AtrZ,
      ema20VsEma50Pct,
      pullbackFrom8hExtremeAtr,
      ...btcMacro,
      history1h: hist.slice(-16),
      forward15m: candles15m.filter((b) => b.t >= entryBar.t && b.t <= entryBar.t + 48 * 3_600_000),
      forwardFunding: funding.filter((f) => f.time >= entryBar.t && f.time <= entryBar.t + 48 * 3_600_000),
    };
  });
}

/**
 * Sample realistic open-position management scenarios (winning runner, broken loser, adverse shock)
 * strictly from past bars <= decisionTimeMs for evaluating Hold vs Close discipline.
 */
export function sampleOpenPositionScenarios(input: {
  split: 'train' | 'oos';
  symbol: string;
  candles1h: readonly HLCandleBar[];
  candles15m: readonly HLCandleBar[];
  funding: readonly HLFundingBar[];
  btcCandles1h?: readonly HLCandleBar[];
  windowStartMs: number;
  windowEndMs: number;
}): OpenPositionScenario[] {
  const { split, symbol, candles1h, candles15m, funding } = input;
  const out: OpenPositionScenario[] = [];
  const usedIdx: number[] = [];

  const pick = (cat: ManageCategory, matcher: (cur: HLCandleBar, prev4: HLCandleBar, atr: number, shock: number, m4h: number, m24h: number) => { side: 'buy' | 'sell'; entryPrice: number; expected: 'hold' | 'close' } | null) => {
    for (let i = 52; i < candles1h.length - 26; i += 1) {
      if (usedIdx.some((u) => Math.abs(u - i) < 24)) continue;
      const hist = candles1h.slice(i - 52, i + 1);
      const cur = hist[hist.length - 1]!;
      const ts = cur.T || cur.t + 3_600_000;
      if (ts < input.windowStartMs || ts > input.windowEndMs) continue;
      const prev1 = hist[hist.length - 2]!;
      const prev4 = hist[hist.length - 5]!;
      const prev24 = hist[hist.length - 25]!;
      const atrBase = computeAtrPct(hist.slice(0, -3), 24);
      const atr = computeAtrPct(hist, 14);
      const shock = atrBase > 1e-6 ? Math.max((cur.h - cur.l) / cur.c, (prev1.h - prev1.l) / prev1.c) / atrBase : 1;
      const m1h = (cur.c - prev1.c) / prev1.c;
      const m4h = (cur.c - prev4.c) / prev4.c;
      const m24h = (cur.c - prev24.c) / prev24.c;
      const hit = matcher(cur, prev4, atr, shock, m4h, m24h);
      if (!hit) continue;

      const fwd15 = candles15m.filter((b) => b.t >= candles1h[i + 1]!.t && b.t <= candles1h[i + 1]!.t + 24 * 3_600_000);
      if (fwd15.length < 48) continue;

      const closes = hist.map((b) => b.c);
      const ema20 = computeEma(closes, 20);
      const ema20AtrZ = ema20 > 0 ? ((cur.c - ema20) / ema20) / Math.max(0.002, atr) : 0;
      const pastFund = funding.filter((f) => f.time <= ts);
      const dir = hit.side === 'buy' ? 1 : -1;
      const unrealizedPnlPct = (dir * (cur.c - hit.entryPrice)) / hit.entryPrice;
      const slDist = Math.max(0.015, atr * 2.0);
      const tpDist = Math.max(0.045, atr * 5.0);
      const btc = symbol === 'BTC'
        ? { btcMom4hPct: m4h, btcRegime: (m4h >= 0.012 ? 'bull' : m4h <= -0.012 ? 'bear' : 'chop') as BtcMacroRegime }
        : computeBtcMacroAt(input.btcCandles1h, ts);

      usedIdx.push(i);
      out.push({
        id: `mng-${split}-${symbol}-${cat}-${cur.t}`,
        split,
        symbol,
        category: cat,
        expectedAction: hit.expected,
        side: hit.side,
        entryPrice: hit.entryPrice,
        currentPrice: cur.c,
        unrealizedPnlPct,
        stopLossPrice: hit.side === 'buy' ? hit.entryPrice * (1 - slDist) : hit.entryPrice * (1 + slDist),
        takeProfitPrice: hit.side === 'buy' ? hit.entryPrice * (1 + tpDist) : hit.entryPrice * (1 - tpDist),
        holdHours: 4,
        decisionTimeMs: ts,
        atr1hPct: atr,
        shockRatio: shock,
        mom1hPct: m1h,
        mom4hPct: m4h,
        mom24hPct: m24h,
        ema20AtrZ,
        fundingRateHourly: pastFund.length > 0 ? pastFund[pastFund.length - 1]!.fundingRate : 0,
        btcMom4hPct: btc.btcMom4hPct,
        btcRegime: btc.btcRegime,
        history1h: hist.slice(-12),
        forward15m: fwd15,
        forwardFunding: funding.filter((f) => f.time >= ts && f.time <= ts + 24 * 3_600_000),
      });
      return;
    }
  };

  // 1. Winning runner (up ~1.5-2.5%, calm intact trend -> HOLD!)
  pick('winning_runner', (cur, prev4, _atr, shock, m4h, m24h) => {
    if (shock < 1.6 && m4h >= 0.015 && m24h >= 0.025) {
      return { side: 'buy', entryPrice: prev4.c, expected: 'hold' };
    }
    return null;
  });

  // 2. Broken loser (trend flipped sharply against open LONG -> CLOSE!)
  pick('broken_loser', (_cur, prev4, _atr, shock, m4h, m24h) => {
    if (shock < 2.2 && m4h <= -0.022 && m24h <= -0.03) {
      return { side: 'buy', entryPrice: prev4.c * 1.005, expected: 'close' };
    }
    return null;
  });

  // 3. Sudden adverse shock against open position -> CLOSE!
  pick('adverse_shock', (cur, prev4, _atr, shock, m4h) => {
    if (shock >= 2.5 && Math.abs(m4h) >= 0.02) {
      // Opposite side to the violent shock so it hits the position adversely
      return m4h < 0
        ? { side: 'buy', entryPrice: prev4.c, expected: 'close' }
        : { side: 'sell', entryPrice: prev4.c, expected: 'close' };
    }
    return null;
  });

  return out;
}
