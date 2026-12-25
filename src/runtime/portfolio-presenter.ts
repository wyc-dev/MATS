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
import type { PortfolioTracker } from '../trading/portfolio.ts';
import { safeLeverage } from '../trading/position-utils.ts';
import type { ExchangeAccountInfo, Portfolio } from '../types/index.ts';
import type { PnlSeries } from './config-helpers.ts';

export interface CachedExchangePositionView {
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  averageEntryPrice: number;
  currentPrice: number;
  unrealizedPnl: number;
  leverage: number;
  openedAt: number;
}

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
  cachedExchangePositions: readonly CachedExchangePositionView[] | null;
  cachedExchangeBalance: ExchangeAccountInfo | null;
  cachedPriceMap: ReadonlyMap<string, number>;
  legacyPositionModes: ReadonlyMap<string, 'paper' | 'real'>;
  expMemory: ThesisExperience | undefined;
}

export function serializePortfolioView(ctx: SerializePortfolioContext): Record<string, unknown> {
  const { portfolio: p, isRealMode, cachedExchangePositions } = ctx;
  const positions: Record<string, unknown> = {};

  const hlSymbols = new Set<string>();
  if (isRealMode && cachedExchangePositions) {
    for (const ep of cachedExchangePositions) {
      hlSymbols.add(ep.symbol.includes(':') ? ep.symbol : ep.symbol.toLowerCase());
    }
  }

  for (const [key, pos] of p.positions) {
    if (isRealMode && cachedExchangePositions) {
      const isLegacyPaper = ctx.legacyPositionModes.get(key) === 'paper';
      if (!hlSymbols.has(key) && !isLegacyPaper) continue;
    }

    const exPos = isRealMode && cachedExchangePositions
      ? cachedExchangePositions.find((ep) => ep.symbol.toLowerCase() === key.toLowerCase())
      : undefined;
    const livePrice = pos.currentPrice;
    if (exPos) {
      const margin = exPos.averageEntryPrice > 0
        ? (exPos.quantity * exPos.averageEntryPrice) / safeLeverage(exPos.leverage)
        : 0;
      positions[key] = {
        id: pos.id,
        symbol: pos.symbol,
        side: pos.side,
        quantity: exPos.quantity,
        averageEntryPrice: exPos.averageEntryPrice,
        currentPrice: livePrice,
        unrealizedPnl: exPos.unrealizedPnl,
        unrealizedPnlPct: margin > 0 ? exPos.unrealizedPnl / margin : 0,
        stopLossPrice: pos.stopLossPrice,
        takeProfitPrice: pos.takeProfitPrice,
        leverage: exPos.leverage,
        openedAt: pos.openedAt,
        updatedAt: Date.now(),
        agentId: pos.agentId,
        exchange: pos.exchange ?? 'hyperliquid',
        entryThesis: pos.entryThesis,
        holdReason: pos.holdReason,
        minValueReached: pos.minValueReached,
        maxValueReached: pos.maxValueReached,
      };
    } else {
      positions[key] = {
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
      };
    }
  }

  if (isRealMode) {
    for (const pos of ctx.portfolioTracker.getRealPositions()) {
      const key = pos.symbol.includes(':') ? pos.symbol : pos.symbol.toLowerCase();
      if (positions[key]) continue;
      positions[key] = {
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
        updatedAt: pos.updatedAt ?? Date.now(),
        agentId: pos.agentId ?? 'hyperliquid-real',
        exchange: pos.exchange ?? 'hyperliquid',
        entryThesis: pos.entryThesis,
        holdReason: pos.holdReason,
        minValueReached: pos.minValueReached,
        maxValueReached: pos.maxValueReached,
      };
    }
  }

  if (isRealMode && cachedExchangePositions) {
    const realPositions = ctx.portfolioTracker.getRealPositions();
    for (const exPos of cachedExchangePositions) {
      const key = exPos.symbol.includes(':') ? exPos.symbol : exPos.symbol.toLowerCase();
      if (positions[key]) continue;
      const localPos = p.positions.get(key);
      const baseSym = exPos.symbol.includes(':')
        ? (exPos.symbol.split(':').slice(-1)[0] ?? exPos.symbol)
        : exPos.symbol;
      const cachedLive = ctx.cachedPriceMap.get(exPos.symbol.toLowerCase())
        ?? ctx.cachedPriceMap.get(baseSym.toLowerCase())
        ?? 0;
      const livePrice = localPos?.currentPrice || cachedLive || exPos.currentPrice;
      const margin = exPos.averageEntryPrice > 0
        ? (exPos.quantity * exPos.averageEntryPrice) / safeLeverage(exPos.leverage)
        : 0;
      const safeOpenedAt = exPos.openedAt > 0
        ? exPos.openedAt
        : (localPos?.openedAt ?? Date.now());
      const realPos = realPositions.find((rp) => rp.symbol.toLowerCase() === key.toLowerCase());
      const fallbackSL = exPos.side === 'buy'
        ? exPos.averageEntryPrice * (1 - 0.02)
        : exPos.averageEntryPrice * (1 + 0.02);
      const fallbackTP = exPos.side === 'buy'
        ? exPos.averageEntryPrice * (1 + 0.05)
        : exPos.averageEntryPrice * (1 - 0.05);
      positions[key] = {
        id: `hl-${exPos.symbol}-${safeOpenedAt}`,
        symbol: exPos.symbol,
        side: exPos.side,
        quantity: exPos.quantity,
        averageEntryPrice: exPos.averageEntryPrice,
        currentPrice: livePrice,
        unrealizedPnl: exPos.unrealizedPnl,
        unrealizedPnlPct: margin > 0 ? exPos.unrealizedPnl / margin : 0,
        stopLossPrice: realPos?.stopLossPrice ?? fallbackSL,
        takeProfitPrice: realPos?.takeProfitPrice ?? fallbackTP,
        leverage: exPos.leverage,
        openedAt: safeOpenedAt,
        updatedAt: Date.now(),
        agentId: 'hyperliquid-real',
        exchange: 'hyperliquid',
        entryThesis: realPos?.entryThesis,
        holdReason: realPos?.holdReason,
        minValueReached: realPos?.minValueReached,
        maxValueReached: realPos?.maxValueReached,
      };
    }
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
    `24h Change: ${state.change24h >= 0 ? '+' : ''}${state.change24h.toFixed(2)}%`,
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
