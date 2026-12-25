// ─── Portfolio, Daily PnL & Market Description Presenters ───
// Extracted from src/index.ts to isolate display/context formatting cleanly.

import { getLastFearGreedValue } from '../agents/agents.ts';
import type { AdaptiveNoiseFilter, AssetFilterRegistry } from '../analysis/adaptive-filter.ts';
import type { SentimentEngine } from '../analysis/sentiment-engine.ts';
import type { AggregatedMarketState, MarketStateAggregator } from '../data/market-state.ts';
import type { HyperliquidWebSocketManager } from '../data/hyperliquid-websocket.ts';
import { safeNum } from '../evolution/evolution-utils.ts';
import type { ThesisExperience } from '../evolution/thesis-experience.ts';
import type { PaperTradingEngine } from '../trading/paper-engine.ts';
import { normalizeSymbol, type PortfolioTracker } from '../trading/portfolio.ts';
import type { ExchangeAccountInfo, Portfolio, Position } from '../types/index.ts';
import type { PnlSeries } from './config-helpers.ts';

export interface DailyPnlBucket {
  date: string;
  principal: { paper: number; real: number };
  paper: PnlSeries;
  real: PnlSeries;
}

export interface DailyPnlReport {
  today: DailyPnlBucket;
  yesterday: DailyPnlBucket;
  weekly: DailyPnlBucket;
  week2: DailyPnlBucket;
  month1: DailyPnlBucket;
  month3: DailyPnlBucket;
  year1: DailyPnlBucket;
}

export interface SerializePortfolioContext {
  portfolio: Readonly<Portfolio>;
  portfolioTracker: PortfolioTracker;
  paperEngine: PaperTradingEngine;
  isRealMode: boolean;
  cachedExchangeBalance: ExchangeAccountInfo | null;
  expMemory: ThesisExperience | undefined;
}

/** What the page shows of an open trade. A stop that is not known stays empty: a made-up one would look like a safety net. */
const openTrade = (pos: Position) => ({
  id: pos.id,
  symbol: pos.symbol,
  side: pos.side,
  quantity: pos.quantity,
  averageEntryPrice: pos.averageEntryPrice,
  currentPrice: pos.currentPrice,
  unrealizedPnl: pos.unrealizedPnl,
  unrealizedPnlPct: pos.unrealizedPnlPct,
  stopLossPrice: pos.stopLossPrice,
  takeProfitPrice: pos.takeProfitPrice,
  leverage: pos.leverage,
  openedAt: pos.openedAt,
  updatedAt: pos.updatedAt,
  agentId: pos.agentId,
  exchange: pos.exchange ?? 'hyperliquid',
  entryThesis: pos.entryThesis,
  holdReason: pos.holdReason,
  minValueReached: pos.minValueReached,
  maxValueReached: pos.maxValueReached,
});

export function serializePortfolioView(ctx: SerializePortfolioContext): Record<string, unknown> {
  const { portfolio: p, isRealMode } = ctx;
  const positions: Record<string, unknown> = {};
  // Real money and practice money are never shown together.
  for (const pos of isRealMode ? ctx.portfolioTracker.getRealPositions() : p.positions.values()) {
    positions[normalizeSymbol(pos.symbol)] = openTrade(pos);
  }

  const recent20 = ctx.paperEngine.getRecentWinLoss(20);
  const exBal = isRealMode ? ctx.cachedExchangeBalance : null;
  const safeFree = exBal && Number.isFinite(exBal.free) ? exBal.free : null;
  const safeTotal = exBal && Number.isFinite(exBal.total) ? exBal.total : null;
  const displayBalance = isRealMode
    ? safeFree
    : (Number.isFinite(p.balance) ? p.balance : null);
  const displayEquity = isRealMode
    ? safeTotal
    : (Number.isFinite(p.totalEquity) ? p.totalEquity : null);

  return {
    balance: displayBalance as number,
    initialBalance: p.initialBalance,
    totalEquity: displayEquity as number,
    totalPnl: isRealMode ? null : p.totalPnl,
    totalPnlPct: isRealMode ? null : p.totalPnlPct,
    maxDrawdown: isRealMode ? null : p.maxDrawdown,
    maxDrawdownPct: isRealMode ? null : p.currentDrawdownPct ?? p.maxDrawdownPct,
    peakEquity: p.peakEquity,
    dailyPnl: p.dailyPnl,
    dailyLossLimit: p.dailyLossLimit,
    tradeCount: p.tradeCount,
    winCount: p.winCount,
    lossCount: p.lossCount,
    recent20WinRate: recent20.winRate,
    recent20Count: recent20.total,
    lastUpdated: p.lastUpdated,
    positions,
    expDigest: ctx.expMemory?.getDigestSummary() ?? '',
  };
}

export function computeDailyPnlReport(ctx: {
  paperEngine: PaperTradingEngine | undefined;
  portfolioTracker: PortfolioTracker | undefined;
  cachedExchangeBalance: ExchangeAccountInfo | null;
  now?: Date;
}): DailyPnlReport {
  const now = ctx.now ?? new Date();
  const hkParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const hkY = Number(hkParts.find((p) => p.type === 'year')!.value);
  const hkM = Number(hkParts.find((p) => p.type === 'month')!.value);
  const hkD = Number(hkParts.find((p) => p.type === 'day')!.value);
  const todayStart = Date.UTC(hkY, hkM - 1, hkD) - 8 * 3600 * 1000;
  const DAY = 24 * 3600 * 1000;
  const yesterdayStart = todayStart - DAY;

  const toSeries = (trades: Array<Record<string, unknown>>, start: number, end: number): PnlSeries => {
    const filtered = trades
      .filter((t) => Number.isFinite(t['closedAt'] as number) && (t['closedAt'] as number) >= start && (t['closedAt'] as number) < end)
      .sort((a, b) => (a['closedAt'] as number) - (b['closedAt'] as number));
    let cum = 0;
    const points = filtered.map((t) => {
      cum += safeNum(t['pnl'] as number, 0);
      return { t: t['closedAt'] as number, cum };
    });
    const list = filtered.map((t) => ({
      symbol: t['symbol'] ?? '',
      side: t['side'] ?? '',
      entryPrice: t['entryPrice'] ?? null,
      exitPrice: t['exitPrice'] ?? null,
      pnl: safeNum(t['pnl'] as number, 0),
      pnlPct: safeNum(t['pnlPct'] as number, 0),
      leverage: t['leverage'] ?? null,
      openedAt: t['openedAt'] ?? null,
      closedAt: t['closedAt'] ?? null,
      closeReason: t['closeReason'] ?? '',
      entryThesis: t['entryThesis'] ?? '',
      exitThesis: t['exitThesis'] ?? '',
      postReview: t['postReview'] ?? '',
      minValue: t['minValueReached'] ?? null,
      maxValue: t['maxValueReached'] ?? null,
    }));
    return {
      points,
      total: cum,
      trades: filtered.length,
      wins: filtered.filter((t) => safeNum(t['pnl'] as number, 0) > 0).length,
      list,
    };
  };

  const paperAll = Array.from((ctx.paperEngine?.getTrades?.() ?? []) as never as Array<Record<string, unknown>>);
  const realAll = Array.from((ctx.portfolioTracker?.getClosedRealTrades?.() ?? []) as never as Array<Record<string, unknown>>);
  const fmt = (ts: number) => new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Hong_Kong' });

  const initBal = ctx.portfolioTracker?.getPortfolio?.()?.initialBalance;
  const paperPrincipal = typeof initBal === 'number' && Number.isFinite(initBal) && initBal > 0 ? initBal : 1000;
  const realBal = ctx.cachedExchangeBalance?.total;
  const realPrincipal = typeof realBal === 'number' && Number.isFinite(realBal) && realBal > 0 ? realBal : 0;

  const makeBucket = (startOffsetDays: number, endOffsetDays: number): DailyPnlBucket => ({
    date: fmt(todayStart - startOffsetDays * DAY),
    principal: { paper: paperPrincipal, real: realPrincipal },
    paper: toSeries(paperAll, todayStart - startOffsetDays * DAY, todayStart + endOffsetDays * DAY),
    real: toSeries(realAll, todayStart - startOffsetDays * DAY, todayStart + endOffsetDays * DAY),
  });

  return {
    today: makeBucket(0, 1),
    yesterday: {
      date: fmt(yesterdayStart),
      principal: { paper: paperPrincipal, real: realPrincipal },
      paper: toSeries(paperAll, yesterdayStart, todayStart),
      real: toSeries(realAll, yesterdayStart, todayStart),
    },
    weekly: makeBucket(6, 1),
    week2: makeBucket(13, 1),
    month1: makeBucket(29, 1),
    month3: makeBucket(89, 1),
    year1: makeBucket(364, 1),
  };
}

export function buildMarketDescriptionText(ctx: {
  state: AggregatedMarketState;
  marketState: MarketStateAggregator | undefined;
  marketContextMomentumBlock: (symbol: string) => string[];
  sentimentEngine: SentimentEngine | undefined;
  hyperliquidWs: HyperliquidWebSocketManager | undefined;
  assetFilterRegistry: AssetFilterRegistry | undefined;
  adaptiveFilter: AdaptiveNoiseFilter | undefined;
}): string {
  const { state } = ctx;
  const calSummary = ctx.marketState?.calibrator?.getCalibrationSummary?.() ?? '';
  const lines: string[] = [
    '=== Market State ===',
    `Symbol: ${state.primarySymbol}`,
    `Price: $${state.price.toFixed(2)}`,
  ];

  if (state.volume24h > 0) {
    lines.push(`24h Volume: $${(state.volume24h / 1_000_000).toFixed(2)}M`);
  } else {
    lines.push('24h Volume: DATA_UNAVAILABLE — ignoring volume signal this cycle');
  }

  lines.push(`Order Book Imbalance: ${(state.orderBookImbalance * 100).toFixed(1)}%`);

  if (state.volatility > 0) {
    lines.push(`Volatility: ${(state.volatility * 100).toFixed(3)}%`);
  } else {
    lines.push('Volatility: DATA_UNAVAILABLE — ignoring volatility signal this cycle');
  }

  lines.push(
    `Trend: ${state.trend.toUpperCase()}`,
    `Regime: ${state.regime.toUpperCase()}`,
  );
  lines.push(...ctx.marketContextMomentumBlock(state.primarySymbol));

  const priceTrend = ctx.marketState?.getRecentPriceTrend?.(state.primarySymbol, 20);
  if (priceTrend) {
    const arrow = priceTrend.direction === 'up' ? '↑' : priceTrend.direction === 'down' ? '↓' : '→';
    lines.push(
      `Short-term Trend: ${arrow} ${priceTrend.direction.toUpperCase()} ${priceTrend.pctChange >= 0 ? '+' : ''}${priceTrend.pctChange.toFixed(2)}% over last ${priceTrend.ticks} ticks ($${priceTrend.startPrice.toFixed(2)} → $${priceTrend.endPrice.toFixed(2)})`,
    );
    if (state.volatility > 0 && Number.isFinite(state.volatility)) {
      const volZ = (priceTrend.pctChange / 100) / Math.max(0.002, state.volatility);
      lines.push(`Volatility-Normalized Stretch (trend/vol): ${volZ >= 0 ? '+' : ''}${volZ.toFixed(2)} σ`);
    }
    if (Math.abs(priceTrend.pctChange) > 2) {
      lines.push(`⚠️ SIGNIFICANT TREND: Price has moved ${priceTrend.pctChange >= 0 ? 'up' : 'down'} ${Math.abs(priceTrend.pctChange).toFixed(1)}% — verify structural continuation before entry`);
    }
  }

  lines.push(calSummary, `Last Updated: ${new Date(state.updatedAt).toISOString()}`, '---');

  if (ctx.sentimentEngine) {
    const hlOB = ctx.hyperliquidWs?.getOrderBookImbalance() ?? 0;
    const hlSpread = ctx.hyperliquidWs?.getSpread() ?? 0;
    const hlLargeTrades = ctx.hyperliquidWs?.getLargeTradeCount(60_000) ?? 0;
    const hlMarkPrice = ctx.hyperliquidWs?.getLatestMarkPrice();
    const rawOB = hlOB !== 0 ? hlOB : state.orderBookImbalance;
    const activeSymFilter = ctx.assetFilterRegistry?.getFilter(state.primarySymbol ?? '');
    const effectiveOB = activeSymFilter?.filterEMA('orderBookImbalance', rawOB) ?? rawOB;
    const largeTradeNorm = Math.min(1, hlLargeTrades / 10);

    ctx.sentimentEngine.compute({
      price: state.price,
      volume24h: state.volume24h,
      orderBookImbalance: effectiveOB,
      spread: hlSpread > 0 ? hlSpread : 0.0001,
      fearGreedIndex: getLastFearGreedValue(),
      volatilityRegime: state.volatility > 0.02 ? 0.7 : state.volatility > 0.01 ? 0.4 : 0.2,
      fundingRate: hlMarkPrice?.fundingRate,
      largeTradeCount: largeTradeNorm,
    });

    lines.push(ctx.sentimentEngine.formatForAgentContext());
    lines.push('');
    lines.push('=== GA CHROMOSOME (Sentiment Model) ===');
    lines.push(ctx.sentimentEngine.getChromosomeSummary());
  }

  if (ctx.assetFilterRegistry && ctx.assetFilterRegistry.getAllFilters().size > 0) {
    lines.push('');
    lines.push(ctx.assetFilterRegistry.getMetaAgentSummary());
  } else if (ctx.adaptiveFilter) {
    lines.push('');
    lines.push(ctx.adaptiveFilter.getCompactSummary());
  }

  return lines.join('\n');
}
