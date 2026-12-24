export type LLMProviderType =
  | 'ollama'
  | 'openai'
  | 'codex'
  | 'claude-code'
  | 'anthropic'
  | 'antigravity'
  | 'gemini';

export type ProviderAuthKind = 'local' | 'api_key' | 'cli_oauth';

export interface ProviderStatus {
  id: LLMProviderType;
  label: string;
  authKind: ProviderAuthKind;
  connected: boolean;
  configured: boolean;
  defaultModel: string;
  maskedHint: string | null;
  accountLabel: string | null;
  loginCommand: string | null;
  baseUrl?: string;
  detail: string;
}

export interface ProviderTelemetry {
  calls: number;
  errors: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  lastUsedAt: number | null;
  lastError: string | null;
}

export interface ProvidersResponse {
  defaultProvider: LLMProviderType;
  defaultModel: string;
  providers: ProviderStatus[];
  telemetry: {
    byProvider: Record<string, ProviderTelemetry>;
    byRole: Record<string, ProviderTelemetry>;
  };
}

export interface ModelDefinition {
  id: string;
  label: string;
  provider: LLMProviderType;
  category: 'fast' | 'default' | 'strong';
}

export interface AgentModelConfig {
  role: string;
  title: string;
  department: string;
  description: string;
  provider: LLMProviderType;
  model: string;
  label: string;
  inherited: boolean;
}

export interface ModelsResponse {
  defaultProvider: LLMProviderType;
  defaultModel: string;
  available: ModelDefinition[];
  assignments: AgentModelConfig[];
}

export interface ReplyGuardSummary {
  executionClaim: string | null;
  unsuppliedFigures: string[];
}

export interface ArchitectureResponse {
  execution: {
    marginMode: 'isolated' | 'cross';
    hlNonceStore: string;
    cloidPrefix: string;
    frontendOpenOrders: boolean;
    noBlindExchangeRetry: boolean;
    costModel: {
      takerFeeBps: number;
      fundingSettlementHours: number;
    };
  };
  quant: {
    givebackCutEnabled: boolean;
    breakevenProtectionEnabled: boolean;
    researchGates: {
      minTrades: number;
      falseDiscoveryRate: number;
      deflatedSharpeMin: number;
      costMultiple: number;
      permutations: number;
      blockHours: number;
    };
    halfYearProof: {
      minWeeks: number;
      minWeeklyT: number;
    };
  };
  governance: {
    systemEngineerEnabled: boolean;
    systemEngineerSelfMod: boolean;
    systemEngineerAutoCommit: boolean;
    judgeLayerIntact: boolean;
    allowedPrefixes: string[];
    forbiddenPrefixes: string[];
    recentRecommendations: Array<{
      title?: string;
      file?: string;
      applied?: boolean;
      rolledBack?: boolean;
      reason?: string;
      timestamp?: number;
    }>;
  };
  replyGuard: ReplyGuardSummary | null;
  evolution?: {
    activeVersion: number;
    promptRevision: string;
    episodeCount: number;
    episodeDim: number;
    externalVectorDb: boolean;
    cliConcurrency: {
      maxConcurrency: number;
      active: number;
      queued: number;
    };
  };
  defaultProvider: LLMProviderType;
  defaultModel: string;
  telemetry: {
    byProvider: Record<string, ProviderTelemetry>;
    byRole: Record<string, ProviderTelemetry>;
  };
}

export interface APIData {
  status?: {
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
    recent20WinRate: number;
    recent20Count: number;
    currentPrice: number;
    regime: string;
    trend: string;
    volatility: number;
    cycleInProgress: boolean;
    lastCycleDuration: number;
  };
  agentStatuses?: Array<{
    role: string;
    status: string;
    lastLatencyMs?: number;
    confidence?: number;
  }>;
  agentThoughts?: Array<{
    agentRole: string;
    thought: string;
    confidence: number;
    timestamp: number;
    metadata?: Record<string, unknown>;
  }>;
  consensus?: {
    confidence: number;
    reasoning: string;
    decision?: {
      action: string;
      symbol?: string;
      positionSizePct?: number;
      leverage?: number;
    };
    replyGuard?: ReplyGuardSummary;
    timestamp: number;
  } | null;
  debateRounds?: Array<{
    roundNumber: number;
    phase: string;
    statements: Array<{
      agentRole: string;
      content: string;
      confidence: number;
      type: string;
    }>;
  }>;
  portfolio?: {
    positions?: Record<string, {
      symbol: string;
      side: string;
      quantity: number;
      averageEntryPrice: number;
      currentPrice: number;
      leverage?: number;
      stopLossPrice?: number;
      takeProfitPrice?: number;
      unrealizedPnl?: number;
    }>;
  } | null;
  tradeRecords?: Array<{
    id: string;
    symbol: string;
    side: string;
    entryPrice: number;
    exitPrice: number;
    quantity: number;
    leverage: number;
    pnl: number;
    pnlPct: number;
    status: string;
    openedAt: number;
    closedAt: number;
  }>;
  executionStats?: {
    totalTrades: number;
    totalFees: number;
    avgSlippageBps: number;
    maxSlippageBps: number;
  };
  cycleProgress?: {
    phase?: string;
    round?: number;
    agents?: Array<{
      agentRole: string;
      status: string;
      confidence?: number;
    }>;
  } | null;
  systemPaused?: boolean;
}

export interface StrategyGenome {
  version: number;
  parentVersion: number | null;
  label: string;
  promptRevision: string;
  createdAt: number;
  params: Record<string, number>;
  sourceCandidateId: string | null;
  status: 'active' | 'superseded' | 'rolled_back';
}

export interface EvolutionLedgerEntry {
  ts: number;
  event: 'proposed' | 'evaluated_pass' | 'rejected' | 'shadow_started' | 'promoted' | 'auto_rollback' | 'manual_rollback';
  candidateId?: string;
  fromVersion: number;
  toVersion: number;
  summary: string;
}

export interface EvolutionStateResponse {
  activeGenome: StrategyGenome;
  genomeHistory: StrategyGenome[];
  safetyRails: Record<string, { min: number; max: number; default: number }>;
  immutableInvariants: string[];
  rollbackPolicy: {
    minLiveTrades: number;
    minMeanReturnBps: number;
    maxDrawdownPct: number;
  };
  minShadowTrades: number;
  maxCandidateDrawdownPct: number;
  liveMonitor: {
    trades: number;
    wins: number;
    cumulativeReturnBps: number;
    currentDrawdownPct: number;
  };
  candidates: Array<{
    id: string;
    label: string;
    promptRevision: string;
    status: string;
    reason?: string;
    shadowStats: { trades: number; wins: number; cumulativeReturnBps: number; maxDrawdownPct: number };
  }>;
  ledger: EvolutionLedgerEntry[];
  episodeStore: {
    count: number;
    dim: number;
    maxRecords: number;
    bySide: { buy: number; sell: number };
    byRegime: Record<string, number>;
    avgNetReturnBps: number | null;
    oldestTs: number | null;
    newestTs: number | null;
  };
  externalVectorDb: boolean;
}
