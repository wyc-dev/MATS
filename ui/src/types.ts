// What the MATS server sends. Only the fields this screen uses are listed.

export type ProviderId = 'antigravity' | 'codex' | 'claude-code' | 'ollama' | 'openai' | 'anthropic' | 'gemini';

export type ProviderState =
  | 'ready'
  | 'checking'
  | 'signed_out'
  | 'not_installed'
  | 'no_key'
  | 'key_rejected'
  | 'no_model'
  | 'offline'
  | 'unknown';

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  authKind: 'local' | 'api_key' | 'cli_oauth';
  state: ProviderState;
  connected: boolean;
  defaultModel: string;
  maskedHint: string | null;
  accountLabel: string | null;
  loginCommand: string | null;
  baseUrl?: string;
  detail: string;
  checkedAt?: number;
  checkNote?: string;
  helpUrl?: string;
  /** MATS can run the provider's own installer on this computer. */
  canInstall?: boolean;
}

export interface ProvidersReply {
  defaultProvider: ProviderId;
  defaultModel: string;
  chosenByUser: boolean;
  providers: ProviderStatus[];
}

export interface LoginState {
  provider: ProviderId;
  phase: 'installing' | 'starting' | 'waiting' | 'done' | 'failed' | 'cancelled' | 'timed_out';
  step: 'install' | 'sign_in';
  url: string | null;
  acceptsCode: boolean;
  startedAt: number;
  finishedAt: number | null;
  message: string | null;
}

export interface TestReply {
  ok: boolean;
  model: string;
  asked: boolean;
  latencyMs: number;
  detail: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  provider: ProviderId;
  category: string;
}

export interface RoleModel {
  role: string;
  provider: ProviderId;
  model: string;
  label: string;
  inherited: boolean;
}

export type Category = 'crypto' | 'stocks' | 'indices' | 'commodities' | 'fx' | 'other';

export interface Market {
  symbol: string;
  name: string;
  category: Category;
  keywords: string[];
  price: number;
  priceChangePercent: number;
  volume24h: number;
  /** Hyperliquid's share of every order in this market. */
  feeRate?: number;
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type TradeMode = 'paper' | 'real';
/** The AI team's short trades, or the slow rule that follows the long trend. */
export type Way = 'ai' | 'trend';
export type Risk = 'calm' | 'balanced' | 'bold';
export type Side = 'buy' | 'sell';

export interface Position {
  id: string;
  symbol: string;
  side: Side;
  quantity: number;
  averageEntryPrice: number;
  currentPrice: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  stopLossPrice?: number | null;
  takeProfitPrice?: number | null;
  leverage?: number;
  openedAt: number;
  agentId?: string;
  entryThesis?: string;
  holdReason?: string;
}

export interface TradeRecord {
  id: string;
  symbol: string;
  side: Side;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  leverage: number;
  pnl: number;
  pnlPct: number;
  openedAt: number;
  closedAt: number;
  status: 'open' | 'closed' | 'hl-fill';
  agentId?: string;
  entryThesis?: string;
  exitThesis?: string;
  postReview?: string;
  closeReason?: string | null;
}

export interface AgentThought {
  agentRole: string;
  thought: string;
  confidence: number;
  timestamp: number;
  metadata?: {
    model?: string;
    latency?: number;
    error?: unknown;
    fallback?: unknown;
    failure?: string;
    digestedReason?: string;
  };
}

export interface MarketVerdict {
  symbol: string;
  action: string;
  confidence: number;
  rationale?: string;
  entryThesis?: string;
}

export interface AuditEntry {
  symbol: string;
  action: Side;
  gates: Array<{ gate: string; passed: boolean; reason: string }>;
  executed: boolean;
  timestamp: number;
}

/** Higher than then (1), lower (-1), the same (0), or not that old (null). */
export type Sign = 1 | 0 | -1 | null;

export interface TrendMarket {
  symbol: string;
  month: Sign;
  quarter: Sign;
  year: Sign;
  side: Side | null;
  swing: number;
  week: number;
  /** Why the trade could not be opened. MATS tries again by itself. */
  refused?: string;
}

export interface LiveData {
  /** Why nothing new is opened now, and at which losses that happens. */
  lossLimit?: { stop: 'daily_loss' | 'fall' | 'unknown' | null; dailyPct: number; fallPct: number };
  /** Trades the user opened on Hyperliquid. MATS leaves them alone and stays out of those markets. */
  ownTrades?: Array<{ symbol: string; side: 'buy' | 'sell' }>;
  trend?: TrendMarket[];
  systemPaused?: boolean;
  everStarted?: boolean;
  nextCycleAt?: number | null;
  status?: {
    cycles: number;
    balance: number | null;
    equity: number | null;
    totalPnl: number | null;
    totalPnlPct: number | null;
    cycleInProgress: boolean;
    /** When the look that is running began. */
    cycleStartedAt?: number | null;
    lastCycleDuration: number;
  };
  portfolio?: { initialBalance: number; positions?: Record<string, Position> } | null;
  tradeRecords?: TradeRecord[];
  tradingMarkets?: string[];
  agentThoughts?: AgentThought[];
  consensus?: {
    decision?: { action: string; symbol?: string; rationale?: string };
    perSymbolConsensus?: MarketVerdict[];
    confidence: number;
    votes?: Array<{ agentRole: string; decision?: { action?: string } | string }>;
    timestamp: number;
  } | null;
  decisionAudit?: AuditEntry[];
  marketAgent?: {
    config?: {
      tradeMode: TradeMode;
      positionSizePct: number;
      maxPortionPct: number;
      leverage: number;
      cyclePeriodMinutes: number;
      /** Missing until the user has chosen. */
      way?: Way;
      /** Missing when the amounts were set by hand. */
      risk?: Risk;
    };
  };
  cycleProgress?: {
    phase: 'thinking' | 'debating' | 'voting' | 'auditing' | 'complete';
    agentProgress: Array<{ agentRole: string; status: 'waiting' | 'thinking' | 'done' | 'error'; thought?: string; completedAt?: number }>;
  } | null;
  rootCommandPrompt?: string;
  terminalSideGuide?: string;
  executionStats?: { totalFees: number };
  rilState?: { patternCount: number; tradeCount: number };
  patternTagStats?: { totalRecords: number; uniqueTags: number };
  olrState?: {
    symbols: Array<{ symbol: string; longSamples: number; shortSamples: number }>;
    shadowStats?: Array<{ totalOpened: number; openCount: number }>;
  };
  advancedLearning?: {
    antiPattern?: { clusterCount: number; totalMembers: number };
    replay?: { totalSamples: number };
  };
}

export interface AccountView {
  /** What Hyperliquid said about the saved key; `refused` when it no longer takes it. */
  state: 'none' | 'checking' | 'ready' | 'refused' | 'unreachable';
  address: string | null;
  isApiWallet: boolean | null;
  equity: number | null;
  /** When the permission given with the wallet ends. */
  validUntil: number | null;
}

export interface VersionState {
  activeGenome: { version: number; parentVersion: number | null; promptRevision: string; createdAt: number };
  liveMonitor: { trades: number; wins: number; cumulativeReturnBps: number; currentDrawdownPct: number };
  rollbackPolicy: { minLiveTrades: number; minMeanReturnBps: number; maxDrawdownPct: number };
  ledger: Array<{ ts: number; event: string; fromVersion: number; toVersion: number; summary: string }>;
}

export interface TelegramSettings {
  chatId: string;
  openEnabled: boolean;
  closeEnabled: boolean;
  profitOnlyClose: boolean;
}
