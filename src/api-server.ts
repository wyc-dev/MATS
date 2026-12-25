// ─── MATS API Server ───
// Lightweight HTTP server exposing system state via REST + SSE for the React UI

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from './observability/logger.ts';
import { tgSignalPusher } from './services/tg-signal.ts';
// v2.0.42: Import normalizeSymbol for manual close symbol normalization.
import { normalizeSymbol } from './trading/portfolio.ts';
import {
  getAllAgentModels,
  getAllAvailableModels,
  setAgentModel,
  resetAgentModel,
  resetAllAgentModels,
  type AgentModelConfig,
  type ModelDefinition,
} from './agents/agent-models.ts';
import {
  getLLMRouter,
  isValidProviderType,
  saveProviderApiKey,
  type LLMProviderType,
} from './llm/index.ts';
import { HL_TAKER_FEE_RATE, FUNDING_SETTLEMENT_HOURS } from './trading/cost-model.ts';
import { RESEARCH_GATES } from './edge/research-gates.ts';
import { assertBootstrappedSource, selfModEnabled } from './evolution/se-bootstrap-guard.ts';
import { getCliConcurrencyStats } from './llm/cli-providers.ts';
import { openBrowserUrl, shouldAutoOpenBrowser } from './utils/open-browser.ts';
import { ALLOWED_PREFIXES, FORBIDDEN_PREFIXES } from './evolution/system-engineer.ts';
import type { EvolutionGovernanceState, RollbackResult } from './evolution/index.ts';
import type { AgentThought, ConsensusResult, DebateRound, Portfolio, MarketState, AgentStatus, CycleProgress, MarketAgentConfig, TopVolumePair, AllSymbolEntry, TradeMode, ExchangeType, HyperliquidAssetType, RiskProfile } from './types/index.ts';
import type { BacktestResult, BacktestProgress } from './backtest/index.ts';

const log = createLogger({ phase: 'api' });

export interface SystemSnapshot {
  cycles: number;
  balance: number | null;
  equity: number | null;
  totalPnl: number | null;
  totalPnlPct: number;
  drawdownPct: number;
  positions: number;
  wsConnected: boolean;
  tradeCount: number;
  winCount: number;
  lossCount: number;
  /** v2.0.42: Win rate from the most recent 20 trades (not all-time). */
  recent20WinRate: number;
  /** v2.0.42: Number of trades used for recent20WinRate (may be < 20 if fewer trades exist). */
  recent20Count: number;
  currentPrice: number;
  regime: string;
  trend: string;
  volatility: number;
  cycleInProgress: boolean;
  lastCycleDuration: number;
}

export interface APIData {
  status: SystemSnapshot;
  agentThoughts: AgentThought[];
  agentStatuses: AgentStatus[];
  consensus: ConsensusResult | null;
  debateRounds: DebateRound[];
  newsHeadlines?: Array<{ symbol: string; headlines: Array<{ title: string; publisher: string; url?: string; pubDate: number | null }> }>;
  tradingMarkets?: string[];
  portfolio: Portfolio | null;
  marketState: MarketState | null;
  agentModels?: { available: ModelDefinition[]; assignments: AgentModelConfig[] };
  cycleProgress?: CycleProgress | null;
  hacpThreshold?: number;
  evolution?: Record<string, unknown>;
  backtest?: BacktestResult | null;
  backtestProgress?: BacktestProgress | null;
  tradeHistory?: Array<{
    cycleNumber: number;
    decision: { action: string; positionSizePct: number; stopLossPct?: number; takeProfitPct?: number };
    entryPrice: number;
    exitPrice?: number;
    regime: string;
    type: string;
    timestamp: number;
  }>;
  /** Trade records with leverage (both open and closed) */
  tradeRecords?: Array<{
    id: string; symbol: string; side: string;
    entryPrice: number; exitPrice: number; quantity: number;
    leverage: number; investment: number;
    pnl: number; pnlPct: number;
    openedAt: number; closedAt: number;
    /** 'hl-fill' = a real Hyperliquid fill synced from the exchange (v2.0.19) */
    status: 'open' | 'closed' | 'hl-fill';
  }>;
  marketAgent?: {
    config: MarketAgentConfig;
    topPairs: TopVolumePair[];
    /** True when background scan has completed and topPairs have real volume data */
    pairsReady?: boolean;
    /** v2.0.821: Fast symbol universe (name + category, NO volume) for instant
     *  market selection. Populated lazily by getAllSymbols(). */
    allSymbols?: AllSymbolEntry[];
    /** v2.0.122: Pending entry theses from Meta-Agent that didn't execute. */
    pendingTheses?: Array<{ symbol: string; action: 'buy' | 'sell'; thesis: string; cycle: number; storedAt: number }>;
  };
  executionStats?: {
    totalTrades: number;
    totalNotional: number;
    avgSlippageBps: number;
    maxSlippageBps: number;
    totalFees: number;
    tradeCount: number;
  };
  correlationSummary?: string;
  srContext?: {
    formatted: string;
    regime: string;
    zoneCount: number;
    strongZones: number;
    nearestSupport: number | null;
    nearestResistance: number | null;
    distanceToSupportBps: number;
    distanceToResistanceBps: number;
    degradedReason: string | null;
  };
  emState?: {
    summaryCount: number;
    convergenceAccuracy: number;
    convergenceChecks: number;
    latestInsight: string | null;
    latestSignal: string | null;
  };
  patternStats?: {
    totalPatterns: number;
    closedTrades: number;
    wins: number;
    losses: number;
    cacheEntries: number;
  };
  /** v2.0.28: Pattern tag tracker stats */
  patternTagStats?: {
    totalRecords: number;
    pending: number;
    closed: number;
    uniqueTags: number;
  };
  patternTagSummary?: {
    stats: Array<{
      tag: string;
      side: 'buy' | 'sell';
      total: number;
      wins: number;
      losses: number;
      winRate: number;
      adjustedWinRate: number;
      avgPnlPct: number;
    }>;
    totalRecords: number;
    uniqueTags: number;
  };
  /** GMM EM clustering model summary (per-symbol) — DEPRECATED, use olrState */
  emClusterState?: {
    symbols: Array<{
      symbol: string;
      clusterCount: number;
      totalSamples: number;
      bic: number;
      clusters: Array<{ index: number; winRate: number; sampleCount: number; weight: number }>;
    }>;
  };
  /** OLR (Online Logistic Regression) + Shadow Trade + First-Passage state */
  olrState?: {
    symbols: Array<{
      symbol: string;
      longSamples: number;
      shortSamples: number;
      longPWin: number;
      shortPWin: number;
      longConfidence: 'high' | 'medium' | 'low';
      shortConfidence: 'high' | 'medium' | 'low';
      longSource?: { shadow: number; paper: number; real: number; backfill: number };
      shortSource?: { shadow: number; paper: number; real: number; backfill: number };
      featureWeights?: Array<{ name: string; longWeight: number; shortWeight: number }>;
    }>;
    pending: Array<{
      symbol: string;
      pending: number;
      needed: number;
      pct: number;
    }>;
    firstPassage?: {
      longPWin: number;
      shortPWin: number;
      drift: number;
      volatility: number;
      slDistance: number;
      tpDistance: number;
      slDistanceShort: number;
      tpDistanceShort: number;
      breakevenPLong: number;
      breakevenPShort: number;
      confidence: 'high' | 'low';
    };
    /** P29-S3: 量條件勝率(放量 vs 縮量入場 edge 觀測) */
    volumeConditioned?: Record<'thin' | 'normal' | 'strong' | 'unknown', { resolved: number; wins: number; winRate: number; avgPnlPct: number }>;
    shadowStats?: Array<{
      symbol: string;
      totalOpened: number;
      openCount: number;
      longWins: number;
      longLosses: number;
      shortWins: number;
      shortLosses: number;
      longWinRate: number;
      shortWinRate: number;
      avgHoldCycles: number;
    }>;
    shadowOpen?: Array<{
      symbol: string;
      side: 'buy' | 'sell';
      entryPrice: number;
      stopLossPrice: number;
      takeProfitPrice: number;
      openCycle: number;
    }>;
  };
  systemPaused?: boolean;
  /** v2.0.128: Decision audit log — tracks every Meta-Agent BUY/SELL decision
   *  and which gate blocked or allowed it. For periodic review of whether
   *  Meta-Agent's decisions are being executed. */
  decisionAudit?: Array<{
    cycle: number;
    symbol: string;
    action: 'buy' | 'sell';
    confidence: number;
    thesis: string;
    gates: Array<{ gate: string; passed: boolean; reason: string }>;
    executed: boolean;
    timestamp: number;
  }>;
  /** v2.0.65: Options Data Layer context for Stocks/Indices */
  optionsData?: {
    symbol: string;
    ivRank: number;
    ivPercentile: number;
    impliedVolatility: number;
    impliedMovePct: number;
    putCallRatio: number;
    putCallOIRatio: number;
    gammaRegime: string;
    highOIStrike: number | null;
    maxPain: number | null;
    skew: number;
    eventRisk: string;
    daysToExpiration: number;
    available: boolean;
    playbook?: {
      playbook: string;
      structure: string;
      targetPOP: number;
      rationale: string;
      vetoNewPositions: boolean;
    };
  };
}

type SSECallback = (data: APIData) => void;

const MAX_REQUEST_BODY_BYTES = 65_536;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return LOOPBACK_HOSTS.has(normalized);
}

export function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!expectedToken || !authHeader) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1]!, 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

export function resolveStaticFile(rootDir: string, requestPathname: string): { status: 200; filePath: string } | { status: 403 } {
  const base = path.resolve(rootDir);
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPathname);
  } catch {
    return { status: 403 };
  }
  const rel = (decoded === '/' ? 'index.html' : decoded).replace(/^\/+/, '');
  const candidate = path.resolve(base, rel);
  if (candidate !== base && !candidate.startsWith(base + path.sep)) {
    return { status: 403 };
  }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return { status: 200, filePath: candidate };
  }
  return { status: 200, filePath: path.resolve(base, 'index.html') };
}

function buildAllowedOrigins(port: number): Set<string> {
  const origins = new Set<string>([
    `http://localhost:5173`,
    `http://127.0.0.1:5173`,
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ]);
  const extra = process.env['CORS_ALLOWED_ORIGINS'] ?? '';
  for (const raw of extra.split(',')) {
    const trimmed = raw.trim();
    if (trimmed) origins.add(trimmed);
  }
  return origins;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload too large');
  }
}

export class APIServer {
  private server: http.Server | null = null;
  private port: number;
  private host: string;
  private apiToken: string;
  private allowedOrigins: Set<string>;
  private sseClients: Set<http.ServerResponse> = new Set();
  private data: APIData | null = null;
  private uiDir: string;
  private onShutdown: (() => void) | null = null;
  private onTriggerCycle: (() => void) | null = null;
  private profitabilityProvider: (() => { holdTime: Record<string, unknown>; bias: Record<string, unknown>; fee: { totalFees: number; trades: number; avgFeePerTrade: number } }) | null = null;
  private dailyPnlProvider: (() => { today: { date: string; paper: unknown; real: unknown }; yesterday: { date: string; paper: unknown; real: unknown }; weekly: { date: string; paper: unknown; real: unknown } }) | null = null;
  private onBacktest: ((params: { years: number; symbol: string; interval: string; maxCandles: number; model?: string; reverse?: boolean }) => void) | null = null;
  private onBacktestPause: (() => void) | null = null;
  private onBacktestResume: (() => void) | null = null;
  private onBacktestStop: (() => void) | null = null;
  private onMarketAgentSetTradeMode: ((mode: TradeMode) => void) | null = null;
  private onMarketAgentSetExchange: ((exchange: ExchangeType) => void) | null = null;
  private onMarketAgentSetAssetType: ((assetType: HyperliquidAssetType) => void) | null = null;
  private onMarketAgentFetchPairs: (() => void) | null = null;
  /** v2.0.821: async handler returning the fast symbol universe (no volume scan). */
  private onMarketAgentGetAllSymbols: (() => Promise<AllSymbolEntry[]>) | null = null;
  private onMarketAgentSetPositionSize: ((pct: number) => void) | null = null;
  /** v2.0.XX: Max portion of balance for all positions combined. */
  private onMarketAgentSetMaxPortion: ((pct: number) => void) | null = null;
  private onMarketAgentSetLeverage: ((lev: number) => void) | null = null;
  private onSetCyclePeriod: ((minutes: number) => void) | null = null;
  /** v2.0.822+: Set the backend account's risk profile. */
  private onMarketAgentSetRiskProfile: ((profile: RiskProfile) => void) | null = null;
  /** v2.0.44: Manual symbol selection from Top Volume Pairs list. */
  private onMarketAgentSelectSymbol: ((symbol: string) => void) | null = null;
  /** v2.0.79: Set trading markets list from UI pills. */
  private onSetTradingMarkets: ((markets: string[]) => void) | null = null;
  /** v2.0.870-P51: bStocks Agentic Wallet sign-in / verify / status. */
  private onBStocksConnect: (() => import('./services/bstocks-wallet.ts').BStocksSignInResult) | null = null;
  private onBStocksVerify: ((qrCodeId: string) => import('./services/bstocks-wallet.ts').BStocksVerifyResult) | null = null;
  private onBStocksStatus: (() => import('./services/bstocks-wallet.ts').BStocksStatusResult) | null = null;
  private onBStocksBalance: (() => import('./services/bstocks-wallet.ts').BStocksBalanceResult) | null = null;
  private onBStocksSwap: ((fromToken: string, toToken: string, qty: string) => import('./services/bstocks-wallet.ts').BStocksSwapResult) | null = null;
  private onBStocksCloseAll: (() => import('./services/bstocks-wallet.ts').BStocksCloseAllResult) | null = null;
  private onBStocksPrices: (() => Promise<import('./services/bstock-data.ts').BStockPrice[]>) | null = null;
  private onCmcCall: ((tool: string, args: Record<string, unknown>) => Promise<import('./services/x402-calls.ts').X402CallResult>) | null = null;
  private onAgentStudioAnalyze: ((symbols: string[]) => Promise<import('./services/x402-calls.ts').X402CallResult>) | null = null;
  private onAgentStudioPoll: ((jobId: string, jobToken: string) => Promise<import('./services/x402-calls.ts').X402CallResult>) | null = null;
  /** v2.0.122: Set per-symbol direction restrictions from UI. */
  private onSetDirectionRestrictions: ((restrictions: Record<string, 'buy' | 'sell'>) => void) | null = null;
  /** v2.0.45: Clear drawdown data to relaunch trading after circuit breaker. */
  private onClearDrawdown: (() => void) | null = null;
  private onManualClosePosition: ((symbol: string) => Promise<{ success: boolean; error?: string }>) | null = null;
  /** v2.0.127: Manual trade execution — bypasses conviction gate + thesis validation. */
  private onManualTrade: ((action: 'buy' | 'sell', symbol: string, positionSizePct: number, leverage: number) => Promise<{ success: boolean; error?: string }>) | null = null;
  private onCandlesRequest: ((symbol: string, interval: string, limit: number) => Promise<Array<{ time: number; open: number; high: number; low: number; close: number }>>) | null = null;
  private onResetTradeHistory: (() => void) | null = null;
  /** v2.0.79: Reset paper engine trades */
  private onResetPaperTrades: (() => void) | null = null;
  /** v2.0.153: Delete a single trade by ID (from paper or real records) */
  private onDeleteTrade: ((tradeId: string) => Promise<boolean>) | null = null;
  /** v2.0.170: Callback for updating a trade field (entryThesis/exitThesis/postReview) */
  private onUpdateTradeField: ((tradeId: string, field: 'entryThesis' | 'exitThesis' | 'postReview', value: string) => Promise<boolean>) | null = null;
  private onPause: (() => void) | null = null;
  private onResume: (() => void) | null = null;
  /** v2.0.116: Settings modal — get/update env vars */
  private onGetEnvSettings: (() => Record<string, string>) | null = null;
  private onUpdateEnvSettings: ((settings: Record<string, string>) => Promise<{ success: boolean; error?: string }>) | null = null;
  /** Terminal Agent — user input → LLM integration → Root Command Prompt */
  private onTerminalAgentInput: ((input: string, currentPrompt: string) => Promise<{ success: boolean; prompt?: string; error?: string }>) | null = null;

  constructor(port = 3456, host?: string) {
    this.port = port;
    this.host = (host ?? process.env['API_HOST'] ?? '').trim() || '127.0.0.1';
    this.apiToken = (process.env['MATS_API_TOKEN'] ?? '').trim();
    this.allowedOrigins = buildAllowedOrigins(port);
    const configuredUiDir = (process.env['MATS_UI_DIR'] ?? '').trim();
    const candidates = [
      ...(configuredUiDir ? [path.resolve(configuredUiDir)] : []),
      path.resolve(process.cwd(), 'ui/dist'),
      path.resolve(import.meta.dirname ?? process.cwd(), '../ui/dist'),
    ];
    this.uiDir = candidates.find(p => fs.existsSync(p)) ?? candidates[0] ?? '';
  }

  private async readBodyText(req: http.IncomingMessage, maxBytes = MAX_REQUEST_BODY_BYTES): Promise<string> {
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new PayloadTooLargeError();
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        throw new PayloadTooLargeError();
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  private async readJsonBody<T>(req: http.IncomingMessage, res: http.ServerResponse, maxBytes = MAX_REQUEST_BODY_BYTES): Promise<T | null> {
    let raw: string;
    try {
      raw = await this.readBodyText(req, maxBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Payload too large' }));
        return null;
      }
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Failed to read request body' }));
      return null;
    }
    if (!raw.trim()) {
      return {} as T;
    }
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    if (contentType && !contentType.includes('application/json')) {
      res.writeHead(415, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Content-Type must be application/json' }));
      return null;
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Invalid JSON', error: 'Invalid JSON' }));
      return null;
    }
  }

  private isAuthorized(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const authRequired = this.apiToken.length > 0 || !isLoopbackHost(this.host);
    if (!authRequired) return true;
    if (this.apiToken.length > 0 && verifyBearerToken(req.headers.authorization, this.apiToken)) {
      return true;
    }
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: false,
      error: this.apiToken.length > 0
        ? 'Unauthorized: invalid or missing Bearer token'
        : 'Unauthorized: MATS_API_TOKEN is required when bound to a non-loopback host',
    }));
    return false;
  }

  /** Register a callback for graceful shutdown */
  setShutdownHandler(cb: () => void): void {
    this.onShutdown = cb;
  }

  /** Register a callback for triggering an immediate cycle */
  setTriggerCycleHandler(cb: () => void): void {
    this.onTriggerCycle = cb;
  }

  /** v2.0.868:Profitability Analyzer 數據 provider(index.ts 注入) */
  setProfitabilityProvider(fn: () => { holdTime: Record<string, unknown>; bias: Record<string, unknown>; fee: { totalFees: number; trades: number; avgFeePerTrade: number } }): void {
    this.profitabilityProvider = fn;
  }

  /** v2.0.868:當日累計 PnL 數據 provider(index.ts 注入) */
  setDailyPnlProvider(fn: () => { today: { date: string; paper: unknown; real: unknown }; yesterday: { date: string; paper: unknown; real: unknown }; weekly: { date: string; paper: unknown; real: unknown } }): void {
    this.dailyPnlProvider = fn;
  }

  /** Register a callback for running a backtest */
  setBacktestHandler(cb: (params: { years: number; symbol: string; interval: string; maxCandles: number; model?: string; reverse?: boolean }) => void): void {
    this.onBacktest = cb;
  }

  /** Register a callback for pausing the running backtest */
  setBacktestPauseHandler(cb: () => void): void {
    this.onBacktestPause = cb;
  }

  /** Register a callback for resuming the paused backtest */
  setBacktestResumeHandler(cb: () => void): void {
    this.onBacktestResume = cb;
  }

  /** Register a callback for stopping/cancelling the running backtest */
  setBacktestStopHandler(cb: () => void): void {
    this.onBacktestStop = cb;
  }

  /** Register a callback for setting trade mode */
  setMarketAgentSetTradeModeHandler(cb: (mode: TradeMode) => void): void {
    this.onMarketAgentSetTradeMode = cb;
  }

  /** Register a callback for setting exchange */
  setMarketAgentSetExchangeHandler(cb: (exchange: ExchangeType) => void): void {
    this.onMarketAgentSetExchange = cb;
  }

  /** Register a callback for setting Hyperliquid asset type */
  setMarketAgentSetAssetTypeHandler(cb: (assetType: HyperliquidAssetType) => void): void {
    this.onMarketAgentSetAssetType = cb;
  }

  /** Register a callback for fetching top pairs */
  setMarketAgentFetchPairsHandler(cb: () => void): void {
    this.onMarketAgentFetchPairs = cb;
  }
  /** v2.0.821: Register the fast symbol-universe provider for instant market selection. */
  setMarketAgentGetAllSymbolsHandler(cb: () => Promise<AllSymbolEntry[]>): void {
    this.onMarketAgentGetAllSymbols = cb;
  }

  /** Register a callback for setting position size */
  setMarketAgentSetPositionSizeHandler(cb: (pct: number) => void): void {
    this.onMarketAgentSetPositionSize = cb;
  }

  /** v2.0.XX: Register a callback for setting max portion */
  setMarketAgentSetMaxPortionHandler(cb: (pct: number) => void): void {
    this.onMarketAgentSetMaxPortion = cb;
  }

  /** Register a callback for manual position close */
  setManualClosePositionHandler(cb: (symbol: string) => Promise<{ success: boolean; error?: string }>): void {
    this.onManualClosePosition = cb;
  }

  /** v2.0.127: Register a callback for manual trade execution */
  setManualTradeHandler(cb: (action: 'buy' | 'sell', symbol: string, positionSizePct: number, leverage: number) => Promise<{ success: boolean; error?: string }>): void {
    this.onManualTrade = cb;
  }

  /** Register a callback for setting leverage */
  setMarketAgentSetLeverageHandler(cb: (lev: number) => void): void {
    this.onMarketAgentSetLeverage = cb;
  }

  /** Register callback for cycle period changes (1-10 minutes) */
  setCyclePeriodHandler(cb: (minutes: number) => void): void {
    this.onSetCyclePeriod = cb;
  }

  /** v2.0.822+: Register callback for risk profile changes. */
  setMarketAgentSetRiskProfileHandler(cb: (profile: RiskProfile) => void): void {
    this.onMarketAgentSetRiskProfile = cb;
  }

  /** v2.0.44: Register a callback for manual symbol selection from Top Volume Pairs */
  setMarketAgentSelectSymbolHandler(cb: (symbol: string) => void): void {
    this.onMarketAgentSelectSymbol = cb;
  }

  /** v2.0.79: Register a callback for setting trading markets list from UI */
  setTradingMarketsHandler(cb: (markets: string[]) => void): void {
    this.onSetTradingMarkets = cb;
  }

  /** v2.0.122: Register a callback for setting per-symbol direction restrictions */
  setDirectionRestrictionsHandler(cb: (restrictions: Record<string, 'buy' | 'sell'>) => void): void {
    this.onSetDirectionRestrictions = cb;
  }

  /** v2.0.45: Register a callback for clearing drawdown data to relaunch trading */
  setClearDrawdownHandler(cb: () => void): void {
    this.onClearDrawdown = cb;
  }

  /** v2.0.116: Register callback for getting env settings */
  setGetEnvSettingsHandler(cb: () => Record<string, string>): void {
    this.onGetEnvSettings = cb;
  }

  /** v2.0.870-P51: Register bStocks Agentic Wallet handlers. */
  setBStocksHandlers(handlers: {
    connect: () => import('./services/bstocks-wallet.ts').BStocksSignInResult;
    verify: (qrCodeId: string) => import('./services/bstocks-wallet.ts').BStocksVerifyResult;
    status: () => import('./services/bstocks-wallet.ts').BStocksStatusResult;
    balance: () => import('./services/bstocks-wallet.ts').BStocksBalanceResult;
    swap: (fromToken: string, toToken: string, qty: string) => import('./services/bstocks-wallet.ts').BStocksSwapResult;
    closeAll: () => import('./services/bstocks-wallet.ts').BStocksCloseAllResult;
    prices: () => Promise<import('./services/bstock-data.ts').BStockPrice[]>;
    cmcCall: (tool: string, args: Record<string, unknown>) => Promise<import('./services/x402-calls.ts').X402CallResult>;
    agentStudioAnalyze: (symbols: string[]) => Promise<import('./services/x402-calls.ts').X402CallResult>;
    agentStudioPoll: (jobId: string, jobToken: string) => Promise<import('./services/x402-calls.ts').X402CallResult>;
  }): void {
    this.onBStocksConnect = handlers.connect;
    this.onBStocksVerify = handlers.verify;
    this.onBStocksStatus = handlers.status;
    this.onBStocksBalance = handlers.balance;
    this.onBStocksSwap = handlers.swap;
    this.onBStocksCloseAll = handlers.closeAll;
    this.onBStocksPrices = handlers.prices;
    this.onCmcCall = handlers.cmcCall;
    this.onAgentStudioAnalyze = handlers.agentStudioAnalyze;
    this.onAgentStudioPoll = handlers.agentStudioPoll;
  }

  /** v2.0.116: Register callback for updating env settings */
  setUpdateEnvSettingsHandler(cb: (settings: Record<string, string>) => Promise<{ success: boolean; error?: string }>): void {
    this.onUpdateEnvSettings = cb;
  }

  /** Register a callback for fetching candle data */
  setCandlesRequestHandler(cb: (symbol: string, interval: string, limit: number) => Promise<Array<{ time: number; open: number; high: number; low: number; close: number }>>): void {
    this.onCandlesRequest = cb;
  }

  /** Register callback for Terminal Agent user input → Root Command Prompt */
  setTerminalAgentInputHandler(cb: (input: string, currentPrompt: string) => Promise<{ success: boolean; prompt?: string; error?: string }>): void {
    this.onTerminalAgentInput = cb;
  }

  /** v2.0.143: Register callback for syncing Root Command Prompt from UI to backend */
  private onTerminalAgentSyncPrompt: ((prompt: string) => void) | null = null;
  setTerminalAgentSyncPromptHandler(cb: (prompt: string) => void): void {
    this.onTerminalAgentSyncPrompt = cb;
  }

  /** Register a callback for resetting trade history */
  setResetTradeHistoryHandler(cb: () => void): void {
    this.onResetTradeHistory = cb;
  }

  /** Register EvolutionOrchestrator governance state & manual rollback handlers */
  private onGetEvolutionState: (() => EvolutionGovernanceState) | null = null;
  private onEvolutionRollback: ((reason: string) => RollbackResult) | null = null;
  setEvolutionHandlers(
    getState: () => EvolutionGovernanceState,
    rollback: (reason: string) => RollbackResult,
  ): void {
    this.onGetEvolutionState = getState;
    this.onEvolutionRollback = rollback;
  }

  /** v2.0.79: Register a callback for resetting paper engine trades */
  setResetPaperTradesHandler(cb: () => void): void {
    this.onResetPaperTrades = cb;
  }

  /** v2.0.153: Register a callback for deleting a single trade by ID */
  setDeleteTradeHandler(cb: (tradeId: string) => Promise<boolean>): void {
    this.onDeleteTrade = cb;
  }

  /** v2.0.170: Register a callback for updating a trade field by ID */
  setUpdateTradeFieldHandler(cb: (tradeId: string, field: 'entryThesis' | 'exitThesis' | 'postReview', value: string) => Promise<boolean>): void {
    this.onUpdateTradeField = cb;
  }

  /** v2.0.189: Register a callback for System Engineer to correct trade records via LLM */
  private onCorrectTrade: ((tradeId: string, instruction: string) => Promise<{ success: boolean; correctedFields: Record<string, string>; reason: string }>) | null = null;
  setCorrectTradeHandler(cb: (tradeId: string, instruction: string) => Promise<{ success: boolean; correctedFields: Record<string, string>; reason: string }>): void {
    this.onCorrectTrade = cb;
  }

  /** v2.0.198: Register a callback for closing all positions (mode switch safety) */
  private onCloseAllPositions: (() => Promise<{ success: boolean; closed: number; errors: string[] }>) | null = null;
  setCloseAllPositionsHandler(cb: () => Promise<{ success: boolean; closed: number; errors: string[] }>): void {
    this.onCloseAllPositions = cb;
  }

  /** Register a callback for pausing the system (RBC only mode) */
  setPauseHandler(cb: () => void): void {
    this.onPause = cb;
  }

  /** Register a callback for resuming the system */
  setResumeHandler(cb: () => void): void {
    this.onResume = cb;
  }

  /** Update the latest system data and broadcast to SSE clients */
  update(data: APIData): void {
    this.data = data;
    this.broadcastSSE(data);
  }

  private broadcastSSE(data: APIData): void {
    const payload = `data: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  start(): void {
    this.server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const pathname = url.pathname;

      // Strict CORS allowlist (never emit wildcard '*')
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      const originAllowed = !origin || this.allowedOrigins.has(origin);
      if (origin && originAllowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.writeHead(originAllowed ? 204 : 403);
        res.end();
        return;
      }

      // Reject cross-origin mutating requests (CSRF / DNS-rebinding protection)
      const isMutating = MUTATING_METHODS.has(req.method ?? '');
      if (isMutating && origin && !originAllowed) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Forbidden origin' }));
        return;
      }

      // Require Bearer auth on all mutating routes and sensitive GET routes
      // (always enforced when MATS_API_TOKEN is set or bound to a non-loopback host).
      const isSensitiveGet =
        pathname.startsWith('/api/settings/') ||
        pathname === '/api/providers' ||
        pathname === '/api/architecture' ||
        pathname === '/api/evolution/state' ||
        pathname === '/api/tg-signal' ||
        pathname === '/api/trades' ||
        pathname === '/api/portfolio' ||
        pathname === '/api/pnl' ||
        pathname === '/api/bstocks/balance' ||
        pathname === '/api/bstocks/status';
      if ((isMutating || isSensitiveGet) && !this.isAuthorized(req, res)) {
        return;
      }

      // ── API Routes ──

      // SSE endpoint for real-time updates
      if (pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        // Send initial data if available
        if (this.data) {
          res.write(`data: ${JSON.stringify(this.data)}\n\n`);
        }

        this.sseClients.add(res);
        log.info(`SSE client connected (total: ${this.sseClients.size})`);

        req.on('close', () => {
          this.sseClients.delete(res);
          log.info(`SSE client disconnected (total: ${this.sseClients.size})`);
        });
        return;
      }

      // REST: system status
      if (pathname === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.data?.status ?? {}));
        return;
      }

      // REST: agent thoughts
      if (pathname === '/api/agents') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          thoughts: this.data?.agentThoughts ?? [],
          statuses: this.data?.agentStatuses ?? [],
        }));
        return;
      }

      // v2.0.867: TG Signal settings(GET 攞設定 / POST 存設定 / discover 攞 group chat id)
      if (pathname === '/api/tg-signal' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(tgSignalPusher.getSettings()));
        return;
      }
      if (pathname === '/api/tg-signal' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const patch = parsedBody as Record<string, unknown>;
            const updated = tgSignalPusher.updateSettings({
              chatId: typeof patch['chatId'] === 'string' ? patch['chatId'] : undefined,
              openEnabled: typeof patch['openEnabled'] === 'boolean' ? patch['openEnabled'] : undefined,
              closeEnabled: typeof patch['closeEnabled'] === 'boolean' ? patch['closeEnabled'] : undefined,
              profitOnlyClose: typeof patch['profitOnlyClose'] === 'boolean' ? patch['profitOnlyClose'] : undefined,
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(updated));
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid body' }));
          }
        return;
      }
      if (pathname === '/api/tg-signal/discover' && req.method === 'POST') {
        void tgSignalPusher.discoverChatId().then((chatId) => {
          if (chatId) {
            const updated = tgSignalPusher.updateSettings({ chatId });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(updated));
          } else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'no group found — 確保 bot 已加入 group 並收到訊息' }));
          }
        }).catch(() => {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'discover failed' }));
        });
        return;
      }

      // REST: portfolio
      // v2.0.868:Profitability Analyzer(hold-time EV / direction bias / fee)
      if (pathname === '/api/profitability' && req.method === 'GET') {
        const data = this.profitabilityProvider
          ? this.profitabilityProvider()
          : { holdTime: {}, bias: {}, fee: { totalFees: 0, trades: 0, avgFeePerTrade: 0 } };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
        return;
      }

      // REST: portfolio
      // v2.0.868:當日累計 PnL(paper/real——PNL dashboard 頁)
      if (pathname === '/api/pnl' && req.method === 'GET') {
        const emptySeries = { points: [], total: 0, trades: 0, wins: 0, list: [] };
        const emptyDay = { date: '', paper: emptySeries, real: emptySeries };
        const data = this.dailyPnlProvider
          ? this.dailyPnlProvider()
          : {
              today: { ...emptyDay, principal: { paper: 1000, real: 0 } },
              yesterday: { ...emptyDay, principal: { paper: 1000, real: 0 } },
              weekly: { ...emptyDay, principal: { paper: 1000, real: 0 } },
              // v2.0.870-pnl-range: 2 WEEK + 1 MONTH
              week2: { ...emptyDay, principal: { paper: 1000, real: 0 } },
              month1: { ...emptyDay, principal: { paper: 1000, real: 0 } },
              // v2.0.873-P9-th-archive: 3 MONTH + 1 YEAR
              month3: { ...emptyDay, principal: { paper: 1000, real: 0 } },
              year1: { ...emptyDay, principal: { paper: 1000, real: 0 } },
            };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
        return;
      }

      // v2.0.867-fix(C):後端 realTrades(UI Trade Incident 讀源——唔靠 Supabase)
      if (pathname === '/api/trades' && req.method === 'GET') {
        const rt = (this.data as { realTrades?: unknown[] } | undefined)?.realTrades ?? [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rt));
        return;
      }

      // v2.0.870-P19': LLM conviction calibration 觀測(ECE + per-bin 表)
      if (pathname === '/api/calibration' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify((this.data as { llmCalibration?: unknown } | undefined)?.llmCalibration ?? null));
        return;
      }

      // v2.0.870-P20-C: direction verifier pipeline 觀測(recorded/verified/dropped 計數)
      if (pathname === '/api/direction' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify((this.data as { llmDirection?: unknown } | undefined)?.llmDirection ?? null));
        return;
      }

      // v2.0.870-P22-A: close-decision calibrator pipeline 觀測
      if (pathname === '/api/close-calibration' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify((this.data as { closeCalibration?: unknown } | undefined)?.closeCalibration ?? null));
        return;
      }

      // v2.0.870-P23-fix: Supabase writer 健康(邊個 cycle 寫入成功/失敗,一眼可見)
      if (pathname === '/api/supabase-writer' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify((this.data as { supabaseWriter?: unknown } | undefined)?.supabaseWriter ?? null));
        return;
      }

      if (pathname === '/api/portfolio') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.data?.portfolio ?? {}));
        return;
      }

      // REST: latest cycle
      if (pathname === '/api/cycle') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          consensus: this.data?.consensus,
          debateRounds: this.data?.debateRounds,
        }));
        return;
      }

      // REST: market state
      if (pathname === '/api/market') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.data?.marketState ?? {}));
        return;
      }

      // ── Multi-Provider AI Auth & Routing APIs ──
      if (pathname === '/api/providers' && req.method === 'GET') {
        const router = getLLMRouter();
        const defaultProvider = router.getDefaultProvider();
        const providers = await router.getAllProviderStatuses();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          defaultProvider,
          defaultModel: router.getDefaultModelForProvider(defaultProvider),
          providers,
          telemetry: router.getTelemetry(),
        }));
        return;
      }

      if (pathname === '/api/providers/default' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
        const provider = parsedBody['provider'];
        const defaultModel = parsedBody['defaultModel'];
        if (!isValidProviderType(provider)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Invalid provider ID' }));
          return;
        }
        if (defaultModel !== undefined && (typeof defaultModel !== 'string' || /[\r\n]/.test(defaultModel))) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Invalid defaultModel' }));
          return;
        }
        const router = getLLMRouter();
        router.setDefaultProvider(provider, typeof defaultModel === 'string' ? defaultModel : undefined);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          defaultProvider: router.getDefaultProvider(),
          defaultModel: router.getDefaultModelForProvider(provider),
          assignments: getAllAgentModels(),
        }));
        return;
      }

      if (pathname === '/api/providers/configure' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
        const provider = parsedBody['provider'];
        if (!isValidProviderType(provider)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Invalid provider ID' }));
          return;
        }
        const apiKeyRaw = parsedBody['apiKey'];
        const baseUrlRaw = parsedBody['baseUrl'];
        const defaultModelRaw = parsedBody['defaultModel'];

        const router = getLLMRouter();
        try {
          if (apiKeyRaw !== undefined) {
            const keyMap: Partial<Record<LLMProviderType, string>> = {
              openai: 'OPENAI_API_KEY',
              anthropic: 'ANTHROPIC_API_KEY',
              gemini: 'GEMINI_API_KEY',
              ollama: 'OLLAMA_API_KEY',
            };
            const envKey = keyMap[provider];
            if (!envKey) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: `Provider "${provider}" uses official CLI login, not an API key` }));
              return;
            }
            if (typeof apiKeyRaw !== 'string' || /[\r\n]/.test(apiKeyRaw) || apiKeyRaw.trim().startsWith('!')) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Invalid apiKey (newlines and ! prefixes are forbidden)' }));
              return;
            }
            saveProviderApiKey(envKey, apiKeyRaw, true);
          }

          if (baseUrlRaw !== undefined) {
            if (provider !== 'ollama' && provider !== 'openai') {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: `baseUrl is only configurable for ollama or openai` }));
              return;
            }
            if (typeof baseUrlRaw !== 'string' || /[\r\n]/.test(baseUrlRaw)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Invalid baseUrl' }));
              return;
            }
            let parsedUrl: URL;
            try {
              parsedUrl = new URL(baseUrlRaw.trim());
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'baseUrl must be a valid http/https URL' }));
              return;
            }
            if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'baseUrl protocol must be http: or https:' }));
              return;
            }
            router.setProviderBaseUrl(provider, parsedUrl.toString());
          }

          if (defaultModelRaw !== undefined) {
            if (typeof defaultModelRaw !== 'string' || defaultModelRaw.trim().length === 0 || /[\r\n]/.test(defaultModelRaw)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Invalid defaultModel' }));
              return;
            }
            router.setProviderDefaultModel(provider, defaultModelRaw.trim());
          }

          const probe = await router.testProvider(provider);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            status: probe.status,
            assignments: getAllAgentModels(),
          }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err instanceof Error ? err.message : String(err) }));
        }
        return;
      }

      if (pathname === '/api/providers/test' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
        const provider = parsedBody['provider'];
        if (!isValidProviderType(provider)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Invalid provider ID' }));
          return;
        }
        const router = getLLMRouter();
        const result = await router.testProvider(provider);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: result.ok, ...result }));
        return;
      }

      // ── Architecture, Safety Rails, & Governance Truth API ──
      if (pathname === '/api/architecture' && req.method === 'GET') {
        const router = getLLMRouter();
        let judgeLayerIntact = false;
        try {
          const sePath = path.resolve(process.cwd(), 'src/evolution/system-engineer.ts');
          if (fs.existsSync(sePath)) {
            judgeLayerIntact = assertBootstrappedSource(fs.readFileSync(sePath, 'utf-8')) === null;
          }
        } catch {
          judgeLayerIntact = false;
        }

        let recentRecommendations: Array<Record<string, unknown>> = [];
        try {
          const recPath = path.resolve(process.cwd(), 'data/evolution/audit-recommendations.jsonl');
          if (fs.existsSync(recPath)) {
            recentRecommendations = fs
              .readFileSync(recPath, 'utf-8')
              .split('\n')
              .filter(Boolean)
              .slice(-10)
              .map((line) => {
                try {
                  return JSON.parse(line) as Record<string, unknown>;
                } catch {
                  return null;
                }
              })
              .filter((item): item is Record<string, unknown> => item !== null)
              .reverse();
          }
        } catch {
          recentRecommendations = [];
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          execution: {
            marginMode: process.env['HL_MARGIN_MODE'] === 'cross' ? 'cross' : 'isolated',
            hlNonceStore: 'monotonic-atomic',
            cloidPrefix: '0x6d617473',
            frontendOpenOrders: true,
            noBlindExchangeRetry: true,
            costModel: {
              takerFeeBps: Number((HL_TAKER_FEE_RATE * 10_000).toFixed(2)),
              fundingSettlementHours: FUNDING_SETTLEMENT_HOURS,
            },
          },
          quant: {
            givebackCutEnabled: process.env['GIVEBACK_CUT_ENABLE'] === 'true',
            breakevenProtectionEnabled: process.env['BREAKEVEN_PROTECTION_ENABLE'] === 'true',
            researchGates: RESEARCH_GATES,
            halfYearProof: { minWeeks: 20, minWeeklyT: 3 },
          },
          governance: {
            systemEngineerEnabled: process.env['SYSTEM_ENGINEER_ENABLED'] === 'true',
            systemEngineerSelfMod: selfModEnabled(),
            systemEngineerAutoCommit: process.env['SYSTEM_ENGINEER_AUTO_COMMIT'] === 'true',
            judgeLayerIntact,
            allowedPrefixes: ALLOWED_PREFIXES,
            forbiddenPrefixes: FORBIDDEN_PREFIXES,
            recentRecommendations,
          },
          replyGuard: this.data?.consensus?.replyGuard ?? null,
          evolution: (() => {
            const govState = this.onGetEvolutionState?.();
            return {
              activeVersion: govState?.activeGenome.version ?? 1,
              promptRevision: govState?.activeGenome.promptRevision ?? 'prompt-v0-baseline',
              episodeCount: govState?.episodeStore.count ?? 0,
              episodeDim: govState?.episodeStore.dim ?? 12,
              externalVectorDb: false,
              cliConcurrency: getCliConcurrencyStats(),
            };
          })(),
          defaultProvider: router.getDefaultProvider(),
          defaultModel: router.getDefaultModelForProvider(router.getDefaultProvider()),
          telemetry: router.getTelemetry(),
        }));
        return;
      }

      // REST: agent model config (all 9 roles across all 7 providers)
      if (pathname === '/api/models' && req.method === 'GET') {
        const router = getLLMRouter();
        const defaultProvider = router.getDefaultProvider();
        const available = await getAllAvailableModels();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          defaultProvider,
          defaultModel: router.getDefaultModelForProvider(defaultProvider),
          available,
          assignments: getAllAgentModels(),
        }));
        return;
      }

      // POST: update agent model (+ optional provider)
      if (pathname === '/api/models/assign' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
        const { role, model, provider } = parsedBody as { role?: string; model?: string; provider?: string };
        if (typeof role !== 'string' || typeof model !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'role and model are required strings' }));
          return;
        }
        if (provider !== undefined && !isValidProviderType(provider)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Invalid provider ID' }));
          return;
        }
        const success = setAgentModel(
          role as any,
          model,
          provider !== undefined ? (provider as LLMProviderType) : undefined,
        );
        res.writeHead(success ? 200 : 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success,
          assignments: getAllAgentModels(),
          message: success ? `Model updated for ${role}` : 'Invalid role or model ID',
        }));
        return;
      }

      // POST: reset single agent model or all 9 back to inherit default
      if (pathname === '/api/models/reset' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
        const { role } = parsedBody as { role?: string };
        if (!role || role === 'all') {
          resetAllAgentModels();
        } else {
          resetAgentModel(role as any);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          assignments: getAllAgentModels(),
        }));
        return;
      }

      // POST: pause/resume system
      if (pathname === '/api/pause' && req.method === 'POST') {
        if (this.onPause) this.onPause();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, paused: true }));
        return;
      }
      if (pathname === '/api/resume' && req.method === 'POST') {
        if (this.onResume) this.onResume();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, paused: false }));
        return;
      }

      // POST: trigger immediate decision cycle
      if (pathname === '/api/cycle/trigger' && req.method === 'POST') {
        if (this.onTriggerCycle) {
          this.onTriggerCycle();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, message: 'Cycle triggered' }));
        } else {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Cycle handler not available' }));
        }
        return;
      }

      // POST: trigger backtest
      if (pathname === '/api/backtest' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const params = parsedBody as { years?: number; symbol?: string; interval?: string; maxCandles?: number; model?: string; reverse?: boolean };
            const years = Math.min(12, Math.max(1, params.years ?? 3)) as 1 | 3 | 5 | 7 | 10 | 12;
            const symbol = (params.symbol ?? 'BTCUSDT').toUpperCase();
            const interval = (params.interval ?? '1d') as '5m' | '1h' | '1d' | '1w';
            const maxCandles = Math.min(5000, params.maxCandles ?? 1000);
            const model = params.model;
            const reverse = params.reverse ?? false;

            // Fire and forget — backtest runs async
            log.info(`Backtest requested: ${years}yr ${symbol} ${interval} (max ${maxCandles} candles)${model ? ` model=${model}` : ''}${reverse ? ' REVERSE' : ''}`);

            res.writeHead(202, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: true,
              message: `Backtest started: ${years}yr ${symbol} ${interval}${reverse ? ' (reverse)' : ''}`,
              params: { years, symbol, interval, maxCandles, model, reverse },
            }));

            // Run backtest asynchronously
            if (this.onBacktest) {
              this.onBacktest({ years, symbol, interval, maxCandles, model, reverse });
            }
          } catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // POST: pause backtest
      if (pathname === '/api/backtest/pause' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Backtest pause requested' }));
        if (this.onBacktestPause) this.onBacktestPause();
        return;
      }

      // POST: resume backtest
      if (pathname === '/api/backtest/resume' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Backtest resume requested' }));
        if (this.onBacktestResume) this.onBacktestResume();
        return;
      }

      // POST: stop/cancel backtest
      if (pathname === '/api/backtest/stop' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Backtest stop requested' }));
        if (this.onBacktestStop) this.onBacktestStop();
        return;
      }

      // GET: EvolutionOrchestrator governance state & EpisodeVectorMemory stats
      if (pathname === '/api/evolution/state' && req.method === 'GET') {
        if (!this.onGetEvolutionState) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Evolution governance state unavailable' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.onGetEvolutionState()));
        return;
      }

      // POST: manual rollback to parent genome version
      if (pathname === '/api/evolution/rollback' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
        if (!this.onEvolutionRollback || !this.onGetEvolutionState) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Evolution rollback handler unavailable' }));
          return;
        }
        const reason = typeof parsedBody['reason'] === 'string' ? parsedBody['reason'] : 'Operator requested rollback';
        const result = this.onEvolutionRollback(reason);
        res.writeHead(result.rolledBack ? 200 : 409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: result.rolledBack,
          ...result,
          state: this.onGetEvolutionState(),
        }));
        return;
      }

      // POST: reset trade history (keeps strategies + generation)
      if (pathname === '/api/evolution/reset-trade-history' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Trade history reset requested' }));
        if (this.onResetTradeHistory) this.onResetTradeHistory();
        return;
      }

      // v2.0.79: POST — reset paper engine trades (clears paper trade records)
      if (pathname === '/api/paper/reset-trades' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Paper trades reset' }));
        if (this.onResetPaperTrades) this.onResetPaperTrades();
        return;
      }

      // v2.0.153: POST — delete a single trade by ID
      if (pathname === '/api/trades/delete' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { tradeId } = parsedBody as { tradeId: string };
            if (!tradeId) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'tradeId required' }));
              return;
            }
            if (this.onDeleteTrade) {
              const deleted = await this.onDeleteTrade(tradeId);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: deleted, message: deleted ? 'Trade deleted' : 'Trade not found', error: deleted ? undefined : 'Trade not found in any records (paper, real, or HL fills)' }));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Delete handler not registered' }));
            }
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: err instanceof Error ? err.message : String(err) }));
          }
        return;
      }

      // v2.0.170: POST — update a trade field (entryThesis / exitThesis / postReview)
      if (pathname === '/api/trades/update-field' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { tradeId, field, value } = parsedBody as { tradeId: string; field: 'entryThesis' | 'exitThesis' | 'postReview'; value: string };
            if (!tradeId || !field) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'tradeId and field required' }));
              return;
            }
            if (!['entryThesis', 'exitThesis', 'postReview'].includes(field)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'field must be entryThesis, exitThesis, or postReview' }));
              return;
            }
            if (this.onUpdateTradeField) {
              const updated = await this.onUpdateTradeField(tradeId, field, value ?? '');
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: updated, message: updated ? 'Trade field updated' : 'Trade not found' }));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Update handler not registered' }));
            }
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: err instanceof Error ? err.message : String(err) }));
          }
        return;
      }

      // v2.0.189: POST — System Engineer corrects trade record via LLM
      if (pathname === '/api/trades/correct' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { tradeId, instruction } = parsedBody as { tradeId: string; instruction: string };
            if (!tradeId || !instruction) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'tradeId and instruction required' }));
              return;
            }
            if (this.onCorrectTrade) {
              const result = await this.onCorrectTrade(tradeId, instruction);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(result));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Correct trade handler not registered' }));
            }
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: err instanceof Error ? err.message : String(err) }));
          }
        return;
      }

      // ── Market Agent API Routes ──

      // GET: market agent state
      if (pathname === '/api/market-agent') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.data?.marketAgent ?? {}));
        return;
      }

      // POST: set trade mode (paper/real)
      if (pathname === '/api/market-agent/trade-mode' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { mode } = parsedBody as { mode: string };
            if (mode === 'paper' || mode === 'real') {
              if (this.onMarketAgentSetTradeMode) this.onMarketAgentSetTradeMode(mode);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, message: `Trade mode set to ${mode}` }));
            } else {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Invalid trade mode. Use "paper" or "real".' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // POST: exchange change (DEPRECATED — exchange is now fixed to hyperliquid)
      if (pathname === '/api/market-agent/exchange' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Exchange fixed to hyperliquid. Ignoring request.' }));
        return;
      }

      // POST: set hyperliquid asset type
      if (pathname === '/api/market-agent/asset-type' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { assetType } = parsedBody as { assetType: string };
            const validTypes = ['crypto_perps', 'tradfi', 'indices', 'stocks', 'commodities', 'fx'];
            if (validTypes.includes(assetType)) {
              if (this.onMarketAgentSetAssetType) this.onMarketAgentSetAssetType(assetType as HyperliquidAssetType);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, message: `Asset type set to ${assetType}` }));
            } else {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Invalid asset type.' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // POST: set position size (0.01-0.20 = 1%-20%)
      if (pathname === '/api/market-agent/position-size' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { pct } = parsedBody as { pct: number };
            const clamped = Math.max(0.01, Math.min(0.50, pct));
            if (this.onMarketAgentSetPositionSize) this.onMarketAgentSetPositionSize(clamped);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: `Position size set to ${(clamped * 100).toFixed(1)}%` }));
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // v2.0.XX: POST: set max portion (0.10-1.00 = 10%-100%)
      if (pathname === '/api/market-agent/max-portion' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { pct } = parsedBody as { pct: number };
            const clamped = Math.max(0.10, Math.min(1.00, pct));
            if (this.onMarketAgentSetMaxPortion) this.onMarketAgentSetMaxPortion(clamped);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: `Max portion set to ${(clamped * 100).toFixed(0)}%` }));
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // POST: manual close position (v2.0.30)
      // Body: { "symbol": "btc" }
      // Closes the position in both local portfolio and (if real mode) on the exchange.
      if (pathname === '/api/positions/close' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { symbol } = parsedBody as { symbol: string };
            if (!symbol || typeof symbol !== 'string') {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Symbol is required' }));
              return;
            }
            if (this.onManualClosePosition) {
              // v2.0.42: Use normalizeSymbol for consistent casing with portfolio.
              const result = await this.onManualClosePosition(normalizeSymbol(symbol));
              res.writeHead(result.success ? 200 : 500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(result));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Close handler not registered' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // v2.0.198: POST — close all positions (used before Trade Mode switch)
      if (pathname === '/api/positions/close-all' && req.method === 'POST') {
        if (this.onCloseAllPositions) {
          try {
            const result = await this.onCloseAllPositions();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(result));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, closed: 0, errors: [err instanceof Error ? err.message : String(err)] }));
          }
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, closed: 0, errors: ['Close-all handler not registered'] }));
        }
        return;
      }

      // v2.0.127: POST — manual trade execution (bypasses conviction gate + thesis validation).
      // Body: { "action": "sell", "symbol": "xyz:SILVER", "positionSizePct": 0.10, "leverage": 5 }
      if (pathname === '/api/positions/manual-trade' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { action, symbol, positionSizePct, leverage } = parsedBody as {
              action: string; symbol: string; positionSizePct?: number; leverage?: number;
            };
            if (!symbol || typeof symbol !== 'string') {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Symbol is required' }));
              return;
            }
            if (action !== 'buy' && action !== 'sell') {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Action must be "buy" or "sell"' }));
              return;
            }
            const size = typeof positionSizePct === 'number' ? Math.max(0.01, Math.min(0.50, positionSizePct)) : 0.10;
            const lev = typeof leverage === 'number' ? Math.max(1, Math.min(10, Math.round(leverage))) : 10;
            if (this.onManualTrade) {
              const result = await this.onManualTrade(action, normalizeSymbol(symbol), size, lev);
              res.writeHead(result.success ? 200 : 500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(result));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Manual trade handler not registered' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // POST: set leverage (1-10)
      if (pathname === '/api/market-agent/leverage' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { leverage } = parsedBody as { leverage: number };
            const clamped = Math.max(1, Math.min(10, Math.round(leverage)));
            if (this.onMarketAgentSetLeverage) this.onMarketAgentSetLeverage(clamped);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: `Leverage set to ${clamped}x` }));
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // POST: set cycle period (1-10 minutes)
      if (pathname === '/api/market-agent/cycle-period' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { minutes } = parsedBody as { minutes: number };
            const clamped = Math.max(1, Math.min(10, Math.round(minutes)));
            if (this.onSetCyclePeriod) this.onSetCyclePeriod(clamped);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: `Cycle period set to ${clamped}m` }));
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // POST: set risk profile (aggressive | moderate | conservative)
      if (pathname === '/api/market-agent/risk-profile' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { profile } = parsedBody as { profile: string };
            // v2.0.857: aggressive/conservative removed — only 'moderate' is
            // valid. Any other value → 400 with a clear message. The endpoint
            // is kept for client compat but always coerces to moderate.
            if (profile === 'moderate') {
              if (this.onMarketAgentSetRiskProfile) this.onMarketAgentSetRiskProfile('moderate');
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, message: 'Risk profile set to moderate' }));
            } else {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'v2.0.857: risk profiles removed. Only "moderate" is supported.' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // POST: refresh top pairs
      if (pathname === '/api/market-agent/refresh' && req.method === 'POST') {
        if (this.onMarketAgentFetchPairs) this.onMarketAgentFetchPairs();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Refreshing top pairs...' }));
        return;
      }

      // POST: Terminal Agent — user input → LLM integration → Root Command Prompt
      if (pathname === '/api/terminal-agent/input' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { input, currentPrompt } = parsedBody as { input: string; currentPrompt?: string };
            if (!input || typeof input !== 'string' || input.length > 5000) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Invalid input. Must be a non-empty string (max 5000 chars).' }));
              return;
            }
            if (this.onTerminalAgentInput) {
              const result = await this.onTerminalAgentInput(input, currentPrompt ?? '');
              res.writeHead(result.success ? 200 : 500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(result));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Terminal Agent handler not registered' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Invalid JSON' }));
          }
        return;
      }

      // v2.0.143: POST — sync Root Command Prompt from UI localStorage to backend.
      // Used when the backend restarts and loses its in-memory rootCommandPrompt,
      // but the UI still has it in localStorage. The UI sends it on mount.
      if (pathname === '/api/terminal-agent/sync-prompt' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { prompt } = parsedBody as { prompt: string };
            if (typeof prompt !== 'string' || prompt.length > 500) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Invalid prompt. Must be a string (max 500 chars).' }));
              return;
            }
            if (this.onTerminalAgentSyncPrompt) {
              this.onTerminalAgentSyncPrompt(prompt);
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true }));
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Invalid JSON' }));
          }
        return;
      }

      // v2.0.44: POST — manual symbol selection from Top Volume Pairs list.
      // Sets the manualSymbolLock so autoSelectTopPair() doesn't override it.
      // The UI triggers this when the user clicks a pair in the Top Volume table.
      if (pathname === '/api/market-agent/select-symbol' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { symbol } = parsedBody as { symbol: string };
            if (!symbol || typeof symbol !== 'string' || symbol.length > 50) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Invalid symbol. Must be a non-empty string (max 50 chars).' }));
              return;
            }
            if (this.onMarketAgentSelectSymbol) {
              this.onMarketAgentSelectSymbol(symbol);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, message: `Symbol set to ${symbol}. Cycle triggered.` }));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Symbol selection handler not registered.' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // v2.0.821: GET — fast symbol universe for instant market selection.
      // Returns all selectable markets (symbol + name + category + dex) from
      // cached metadata ONLY — NO volume/price background scan. The admin can
      // pick up to 10 trading markets immediately without waiting for the
      // DEX 1-8 volume scan that fetchTopPairs triggers. Volume data still
      // loads in the background via topPairs and enriches the display, but
      // selection is never gated on it.
      if (pathname === '/api/market-agent/all-symbols' && req.method === 'GET') {
        try {
          if (!this.onMarketAgentGetAllSymbols) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Handler not registered' }));
            return;
          }
          const symbols = await this.onMarketAgentGetAllSymbols();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, symbols }));
        } catch (err) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: `Failed to load symbols: ${err instanceof Error ? err.message : String(err)}` }));
        }
        return;
      }

      // v2.0.79: POST — set trading markets list (from UI pills).
      // The backend uses this list + open positions to determine which
      // symbols agents should analyze, instead of auto-selecting top pair.
      if (pathname === '/api/market-agent/trading-markets' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { markets } = parsedBody as { markets: string[] };
            if (!Array.isArray(markets)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'markets must be an array' }));
              return;
            }
            const valid = markets.filter(s => typeof s === 'string' && s.length > 0 && s.length <= 50).slice(0, 10);
            if (this.onSetTradingMarkets) {
              this.onSetTradingMarkets(valid);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, message: `Trading markets set: ${valid.join(', ')}` }));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Handler not registered' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // v2.0.122: POST — set per-symbol direction restrictions.
      // Body: { "restrictions": { "xyz:SILVER": "sell", "btc": "buy" } }
      // Keys are symbol names, values are the ONLY allowed direction ('buy' or 'sell').
      // A symbol not in the map has no restriction.
      if (pathname === '/api/market-agent/direction-restrictions' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { restrictions } = parsedBody as { restrictions: Record<string, string> };
            if (!restrictions || typeof restrictions !== 'object' || Array.isArray(restrictions)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'restrictions must be an object mapping symbol → "buy"|"sell"' }));
              return;
            }
            // Validate values — only 'buy' and 'sell' allowed
            const cleaned: Record<string, 'buy' | 'sell'> = {};
            for (const [sym, dir] of Object.entries(restrictions)) {
              if (typeof sym === 'string' && sym.length > 0 && sym.length <= 50 && (dir === 'buy' || dir === 'sell')) {
                cleaned[sym] = dir;
              }
            }
            if (this.onSetDirectionRestrictions) {
              this.onSetDirectionRestrictions(cleaned);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, message: `Direction restrictions set: ${JSON.stringify(cleaned)}` }));
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Handler not registered' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // v2.0.45: POST — clear drawdown data to relaunch trading.
      // Resets peakEquity, currentDrawdownPct, maxDrawdown, dailyPnl.
      // The next decision cycle will pass the SystemGuard drawdown check.
      if (pathname === '/api/clear-drawdown' && req.method === 'POST') {
        if (this.onClearDrawdown) {
          this.onClearDrawdown();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, message: 'Drawdown cleared. Trading will resume on the next cycle.' }));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Clear drawdown handler not registered.' }));
        }
        return;
      }

      // v2.0.116: GET — get current env settings (masked)
      // v2.0.870-P51: bStocks Agentic Wallet sign-in / verify / status
      if (pathname === '/api/bstocks/connect' && req.method === 'POST') {
        if (this.onBStocksConnect) {
          const result = this.onBStocksConnect();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, ...result }));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'bStocks connect handler not registered.' }));
        }
        return;
      }
      if (pathname === '/api/bstocks/verify' && req.method === 'POST') {
        if (this.onBStocksVerify) {
          const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
          if (parsedBody === null) return;
          let qrCodeId = '';
          try { qrCodeId = (parsedBody as { qrCodeId?: string }).qrCodeId ?? ''; } catch { /* keep '' */ }
          const result = this.onBStocksVerify(qrCodeId);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'bStocks verify handler not registered.' }));
        }
        return;
      }
      if (pathname === '/api/bstocks/status' && req.method === 'GET') {
        if (this.onBStocksStatus) {
          const result = this.onBStocksStatus();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'bStocks status handler not registered.' }));
        }
        return;
      }
      if (pathname === '/api/bstocks/balance' && req.method === 'GET') {
        if (this.onBStocksBalance) {
          const result = this.onBStocksBalance();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'bStocks balance handler not registered.' }));
        }
        return;
      }
      if (pathname === '/api/bstocks/cmc-call' && req.method === 'POST') {
        if (this.onCmcCall) {
          const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
          if (parsedBody === null) return;
          let tool = ''; let args: Record<string, unknown> = {};
          try { const j = parsedBody as { tool?: string; args?: Record<string, unknown> }; tool = j.tool ?? ''; args = j.args ?? {}; } catch { /* keep '' */ }
          const result = await this.onCmcCall(tool, args);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'CMC call handler not registered.' }));
        }
        return;
      }
      if (pathname === '/api/bstocks/agent-studio' && req.method === 'POST') {
        if (this.onAgentStudioAnalyze) {
          const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
          if (parsedBody === null) return;
          let symbols: string[] = [];
          try { const j = parsedBody as { symbols?: string[] }; symbols = Array.isArray(j.symbols) ? j.symbols : []; } catch { /* keep [] */ }
          const result = await this.onAgentStudioAnalyze(symbols);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Agent Studio handler not registered.' }));
        }
        return;
      }
      if (pathname === '/api/bstocks/agent-studio/poll' && req.method === 'POST') {
        if (this.onAgentStudioPoll) {
          const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
          if (parsedBody === null) return;
          let jobId = ''; let jobToken = '';
          try { const j = parsedBody as { jobId?: string; jobToken?: string }; jobId = j.jobId ?? ''; jobToken = j.jobToken ?? ''; } catch { /* keep '' */ }
          const result = await this.onAgentStudioPoll(jobId, jobToken);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Agent Studio poll handler not registered.' }));
        }
        return;
      }
      if (pathname === '/api/bstocks/prices' && req.method === 'GET') {
        if (this.onBStocksPrices) {
          try {
            const result = await this.onBStocksPrices();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, prices: result }));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: err instanceof Error ? err.message : String(err) }));
          }
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'bStocks prices handler not registered.' }));
        }
        return;
      }
      if (pathname === '/api/bstocks/swap' && req.method === 'POST') {
        if (this.onBStocksSwap) {
          const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
          if (parsedBody === null) return;
          let fromToken = ''; let toToken = ''; let qty = '';
          try {
            const j = parsedBody as { fromToken?: string; toToken?: string; qty?: string };
            fromToken = j.fromToken ?? ''; toToken = j.toToken ?? ''; qty = j.qty ?? '';
          } catch { /* keep '' */ }
          const result = this.onBStocksSwap(fromToken, toToken, qty);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'bStocks swap handler not registered.' }));
        }
        return;
      }

      // v2.0.870-P66: 全部平倉 bStocks(live → pause 前強制平倉)——賣晒所有 bStock → USDT
      if (pathname === '/api/bstocks/close-all' && req.method === 'POST') {
        if (this.onBStocksCloseAll) {
          const result = this.onBStocksCloseAll();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'bStocks close-all handler not registered.' }));
        }
        return;
      }

      if (pathname === '/api/settings/env' && req.method === 'GET') {
        if (this.onGetEnvSettings) {
          const settings = this.onGetEnvSettings();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, settings }));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Get env settings handler not registered.' }));
        }
        return;
      }

      // v2.0.117: GET — get Ollama plan info (Free/Pro/Max)
      if (pathname === '/api/settings/ollama-plan' && req.method === 'GET') {
        const apiKey = process.env['OLLAMA_API_KEY'] ?? '';
        const modelDefault = process.env['OLLAMA_MODEL_DEFAULT'] ?? '';
        const ollamaBaseUrl = process.env['OLLAMA_BASE_URL'] ?? 'http://localhost:11434';
        const envPlan = process.env['OLLAMA_PLAN'] ?? '';

        // Determine plan by checking:
        // 1. /api/tags — is the Ollama process running?
        // 2. /api/chat with a tiny ping — is the auth valid? (401 = signed out)
        // 3. If tags OK but chat 401 → process running but not authenticated → None
        let plan = 'None';
        let ollamaReachable = false;
        let authValid = false;
        try {
          // Step 1: Check if Ollama process is running
          const tagsController = new AbortController();
          const tagsTimeout = setTimeout(() => tagsController.abort(), 3000);
          const tagsResponse = await fetch(`${ollamaBaseUrl}/api/tags`, { signal: tagsController.signal });
          clearTimeout(tagsTimeout);
          if (tagsResponse.ok) {
            ollamaReachable = true;
            // v2.0.123: Default authValid=true when Ollama is reachable. Only an
            // explicit 401 from the chat ping flips it to false. Transient errors
            // (500/429/503/timeout) must NOT flip to false — that caused the UI
            // to auto-pause the system whenever Ollama was briefly overloaded.
            authValid = true;
            const tagsData = await tagsResponse.json() as { models?: Array<{ name: string }> };
            const modelNames = tagsData.models?.map(m => m.name) ?? [];
            const hasCloudModels = modelNames.some(n => n.includes(':cloud'));

            // Step 2: Ping /api/chat with a minimal request to check auth
            // Use the first available cloud model (or any model) for the ping
            const pingModel = modelNames.find(n => n.includes(':cloud')) ?? modelNames[0] ?? 'kimi-k2.6:cloud';
            let pingStatus: number | null = null;
            try {
              const chatController = new AbortController();
              // v2.0.123: raised from 5s to 15s — when 8 agents are hitting Ollama
              // concurrently, a 5s ping times out and gets treated as auth failure,
              // causing the UI to auto-pause the system. 15s gives headroom.
              const chatTimeout = setTimeout(() => chatController.abort(), 15_000);
              const chatResponse = await fetch(`${ollamaBaseUrl}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: pingModel,
                  messages: [{ role: 'user', content: 'hi' }],
                  stream: false,
                  options: { num_predict: 1 },
                }),
                signal: chatController.signal,
              });
              clearTimeout(chatTimeout);
              pingStatus = chatResponse.status;
              if (chatResponse.ok) {
                authValid = true;
              } else if (chatResponse.status === 401) {
                // Process running but not authenticated (signed out)
                authValid = false;
              }
              // v2.0.123: 500/429/503/timeout are TRANSIENT errors (overload, rate
              // limit, network hiccup) — NOT auth failures. Leave authValid at its
              // default (true if tags OK) so we don't falsely flip to 'None' and
              // trigger the UI auto-pause. Only 401 means actually signed out.
            } catch {
              // Chat ping timed out or network error — transient, not auth failure.
              // v2.0.123: Do NOT set authValid=false here. A timeout when Ollama is
              // busy serving 8 agents is normal and should not pause the system.
              pingStatus = null;
            }

            // Determine plan based on auth + models
            if (!authValid) {
              plan = 'None'; // Process running but signed out
            } else if (envPlan && envPlan !== 'auto') {
              plan = envPlan;
            } else if (apiKey) {
              plan = 'Pro';
            } else if (hasCloudModels) {
              plan = 'Pro';
            } else {
              plan = 'Free';
            }
          } else if (apiKey) {
            plan = 'Pro';
          } else if (envPlan && envPlan !== 'auto') {
            plan = envPlan;
          }
        } catch {
          if (apiKey) plan = 'Pro';
          else if (envPlan && envPlan !== 'auto') plan = envPlan;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, plan, hasApiKey: !!apiKey, model: modelDefault, ollamaReachable, authValid }));
        return;
      }

      // v2.0.116: POST — update env settings
      if (pathname === '/api/settings/env' && req.method === 'POST') {
        const parsedBody = await this.readJsonBody<Record<string, unknown>>(req, res);
        if (parsedBody === null) return;
          try {
            const { settings } = parsedBody as { settings: Record<string, string> };
            if (!settings || typeof settings !== 'object') {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'settings must be an object' }));
              return;
            }
            if (this.onUpdateEnvSettings) {
              this.onUpdateEnvSettings(settings).then(result => {
                res.writeHead(result.success ? 200 : 500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(result));
              }).catch(err => {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: err instanceof Error ? err.message : String(err) }));
              });
            } else {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, message: 'Update env settings handler not registered.' }));
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid JSON' }));
          }
        return;
      }

      // GET: candle data for chart
      if (pathname === '/api/candles' && req.method === 'GET') {
        const symbol = url.searchParams.get('symbol') ?? '';
        const interval = url.searchParams.get('interval') ?? '1h';
        const limit = parseInt(url.searchParams.get('limit') ?? '168', 10);
        if (!symbol) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Missing symbol parameter' }));
          return;
        }
        if (this.onCandlesRequest) {
          try {
            const candles = await this.onCandlesRequest(symbol, interval, limit);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, candles }));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: err instanceof Error ? err.message : String(err) }));
          }
        } else {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Candles handler not available' }));
        }
        return;
      }

      // POST: graceful shutdown
      if (pathname === '/api/shutdown' && req.method === 'POST') {
        log.warn('🚨 Shutdown requested via API');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Shutting down...' }));
        // Delay slightly so the response can be sent before process exits
        setTimeout(() => {
          if (this.onShutdown) this.onShutdown();
          process.exit(0);
        }, 100);
        return;
      }

      // Private /PNL/ dashboard removed from public repository.

      // ── Serve optional static UI directory (MATS_UI_DIR) ──
      if (this.uiDir && fs.existsSync(this.uiDir)) {
        const resolvedStatic = resolveStaticFile(this.uiDir, pathname);
        if (resolvedStatic.status === 403) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Forbidden path' }));
          return;
        }
        const filePath = resolvedStatic.filePath;

        const ext = path.extname(filePath);
        const mimeTypes: Record<string, string> = {
          '.html': 'text/html',
          '.js': 'application/javascript',
          '.css': 'text/css',
          '.json': 'application/json',
          '.png': 'image/png',
          '.jpg': 'image/jpg',
          '.svg': 'image/svg+xml',
          '.ico': 'image/x-icon',
        };

        try {
          const content = fs.readFileSync(filePath);
          res.writeHead(200, { 'Content-Type': mimeTypes[ext] ?? 'application/octet-stream' });
          res.end(content);
        } catch {
          res.writeHead(404);
          res.end('Not found');
        }
      } else {
        // No UI build found — return API info
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'AMACRF API Server',
          version: '1.0.0',
          endpoints: {
            '/api/status': 'System status snapshot',
            '/api/agents': 'Agent thoughts and statuses',
            '/api/portfolio': 'Portfolio state',
            '/api/cycle': 'Latest HACP cycle result',
            '/api/market': 'Current market state',
            '/api/events': 'SSE real-time event stream',
          },
          ui: 'Headless API mode (legacy ui/ removed; set MATS_UI_DIR to serve static assets)',
        }));
      }
    });

    if (!isLoopbackHost(this.host) && !this.apiToken) {
      log.warn(`⚠️ API Server bound to non-loopback host ${this.host} without MATS_API_TOKEN — mutating and sensitive routes fail closed (401).`);
    }

    this.server.listen(this.port, this.host, () => {
      const browserHost = this.host === '0.0.0.0' || this.host === '::' ? 'localhost' : this.host;
      const dashboardUrl = `http://${browserHost}:${this.port}`;
      log.info(`🌐 API Server running on http://${this.host}:${this.port}`);
      log.info(`   SSE: http://${this.host}:${this.port}/api/events`);
      if (this.uiDir && fs.existsSync(this.uiDir)) {
        log.info(`   UI: ${dashboardUrl}`);
      }
      if (shouldAutoOpenBrowser()) {
        const launched = openBrowserUrl(dashboardUrl);
        if (launched) {
          log.info(`🚀 Opening dashboard in browser: ${dashboardUrl}`);
        }
      }
    });

    // Fail cleanly on EADDRINUSE instead of SIGKILLing an unknown process mid-write.
    this.server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        log.error(`Port ${this.port} on ${this.host} is already in use. Stop the existing server cleanly or set API_PORT.`);
      } else {
        log.error(`API Server error: ${err.message}`);
      }
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      // Close all SSE clients
      for (const client of this.sseClients) {
        try { client.end(); } catch { /* ignore */ }
      }
      this.sseClients.clear();

      if (this.server) {
        this.server.close(() => resolve());
      } else {
        resolve();
      }
    });
  }
}
