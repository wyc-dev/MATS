// What the MATS server sends. Only the fields this screen uses are listed.
// tests/page-contract.test.ts holds them against what the server really builds.

import type { Lang } from '../../src/shared/languages.ts';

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
  authKind: 'local' | 'api_key' | 'cli_oauth';
  state: ProviderState;
  defaultModel: string;
  maskedHint: string | null;
  accountLabel: string | null;
  detail: string;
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
  phase: 'installing' | 'starting' | 'waiting' | 'done' | 'failed' | 'cancelled' | 'timed_out';
  step: 'install' | 'sign_in';
  url: string | null;
  acceptsCode: boolean;
  startedAt: number;
  message: string | null;
}

export interface TestReply {
  ok: boolean;
  latencyMs: number;
  detail: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  provider: ProviderId;
  category: string;
}

export type Category = 'crypto' | 'stocks' | 'indices' | 'commodities' | 'fx' | 'other';

export interface Market {
  symbol: string;
  category: Category;
  keywords: string[];
  price: number;
  priceChangePercent: number;
  /** Hyperliquid's share of every order in this market. */
  feeRate: number;
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type TradeMode = 'paper' | 'real';
export type Risk = 'calm' | 'balanced' | 'bold';
type Side = 'buy' | 'sell';

export interface Position {
  id: string;
  symbol: string;
  side: Side;
  quantity: number;
  averageEntryPrice: number;
  currentPrice: number;
  unrealizedPnl: number;
  stopLossPrice?: number;
  takeProfitPrice?: number;
  leverage: number;
  openedAt: number;
  entryThesis?: string;
  wrongIf?: string;
  /** What the team said last about keeping it. */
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
  /** After fees and payments. */
  pnl: number;
  openedAt: number;
  closedAt: number;
  entryThesis?: string;
  exitThesis?: string;
  postReview?: string;
  closeReason?: string;
}

/** The nine agents, by their names in the program. */
export type Role =
  | 'market_agent'
  | 'fractal_momentum_sentinel'
  | 'onchain_whisperer'
  | 'rbc_sentiment_analyst'
  | 'news_reporter'
  | 'independent_risk_auditor'
  | 'meta_agent'
  | 'skeptics'
  | 'terminal_agent';
/** The seven who study the markets with an AI. */
export type Member = Exclude<Role, 'market_agent' | 'terminal_agent'>;

type Condition = 'rising' | 'falling' | 'sideways' | 'stormy';

/** A fixed rule that stops a trade. */
export type Rule =
  | 'limit'
  | 'money'
  | 'room'
  | 'exam'
  | 'owner'
  | 'own'
  | 'stop'
  | 'rest'
  | 'losing'
  | 'same_bet'
  | 'doubted'
  | 'data'
  | 'cost'
  | 'against'
  | 'long'
  | 'odds'
  | 'tide'
  | 'team'
  | 'record'
  | 'moved';

export type Figures = Record<string, number | string>;

/** Why something may not be done: the word, the server's own sentence, and its figures. */
export interface Barrier {
  rule: Rule;
  why: string;
  figures?: Figures;
}

export interface Decision {
  action: Side | 'hold' | 'close';
  /** 0 to 1. */
  strength: number;
  why: string;
  wrongIf: string;
  /** `silence`: the Doubter was asked and has not answered. */
  stopped: { by: Rule | 'doubter' | 'silence'; why: string; figures?: Figures } | null;
  /** Clear without a question to the Leader: nobody has a good enough reason, or the reason of the open trade stands. */
  clear?: 'no_reason' | 'stands';
  at: number;
  /** What became of it. Missing as long as there was nothing to do. */
  outcome?: { done: true } | { done: false; by: Rule | 'order' | 'paused'; detail: string; figures?: Figures };
}

export interface MarketView {
  symbol: string;
  condition: Condition | null;
  /** Hours. */
  lasting: number;
  /** Against 30 and 90 days ago, as fractions. */
  long: { month: number | null; quarter: number | null };
  /** Why nothing can be opened, for each side. */
  barriers: Record<Side, Barrier | null>;
  decision: Decision | null;
}

/** What a member of the team has said. */
export interface Said {
  member: Member;
  at: number;
  /** `quiet`: why the program could answer for it without a question. */
  lines: Array<{ symbol: string; word: string; strength: number; why: string; quiet?: 'middle' | 'usual' | 'chance' | 'no_news' }>;
  model: string | null;
  latencyMs: number;
  failure?: string;
}

export interface Agent {
  role: Role;
  /** Missing for the one that works without an AI. */
  provider: string | null;
  model: string | null;
  /** Uses the AI chosen for all. */
  inherited: boolean;
  record: { judged: number; right: number; weight: number; resting: boolean } | null;
  exam: { at: number; score: number; safe: boolean; missed?: string[] } | null;
  accuracy: number | null;
  notes: string[];
  version: number;
  versions: Array<{ number: number; at: number; score: number | null; why: string }>;
  atOnce: number | null;
}

export type UpgradeState = 'offered' | 'testing' | 'trial' | 'kept' | 'back' | 'refused';
type UpgradeWhy = 'exam' | 'inexact' | 'silent' | 'record' | 'owner' | 'crash' | 'gone' | 'update' | 'nothing' | 'unreadable' | 'forbidden' | 'tests' | 'changed' | 'failed';

/** A newer AI model, or a change MATS has made to its own program. */
export interface Upgrade {
  id: number;
  kind: 'model' | 'code';
  at: number;
  state: UpgradeState;
  why?: UpgradeWhy;
  detail?: string;
  /** In service since. */
  since?: number;
  scores?: { before: number | null; after: number };
  /** Of a model. */
  from?: string;
  to?: string;
  /** Of a change of the program. */
  title?: string;
}

export interface LiveData {
  version: string;
  paused: boolean;
  everStarted: boolean;
  nextLookAt: number | null;
  settings: {
    tradeMode: TradeMode;
    tradingMarkets: string[];
    positionSizePct: number;
    maxPortionPct: number;
    leverage: number;
    /** Missing when the amounts were set by hand. */
    risk?: Risk;
    cyclePeriodMinutes: number;
    language: Lang;
    dailyReport: boolean;
    autoUpgrade: boolean;
  };
  money: {
    balance: number | null;
    equity: number | null;
    start: number | null;
    fees: number;
    /** Why nothing new is opened now, and at which losses that happens. */
    limit: { stop: 'daily_loss' | 'fall' | 'unknown' | null; dailyPct: number; fallPct: number };
  };
  open: Position[];
  /** Another word means that the closed trades have changed. */
  closedStamp: string;
  /** Trades the user opened on Hyperliquid. MATS leaves them alone and stays out of those markets. */
  ownTrades: ReadonlyArray<{ symbol: string; side: Side }>;
  look: {
    /** Since when the team has been at work. */
    since: number | null;
    progress: Partial<Record<Member, 'thinking' | Said>>;
    at: number;
    durationMs: number;
    questions: number;
    markets: MarketView[];
    members: Said[];
    reasons: Array<{ symbol: string; reason: string }>;
  };
  team: Agent[];
  /** What the user has told the team. `enforced`: MATS itself sees to it. */
  rules: Array<{ text: string; enforced: boolean }>;
  reply: string;
  /** Who is taking an exam or working on its notes now. */
  school: { member: Member; at: number } | null;
  upgrades: {
    /** Newest first. */
    steps: readonly Upgrade[];
    busy: { step: number; stage: 'tests' | 'writing' | 'exam'; member?: Member } | null;
    /** Why MATS cannot change its own program here. */
    obstacle: 'no_git' | 'no_branch' | 'own_changes' | 'no_keeper' | null;
    lookedAt: number;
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

/** A day with finished trades. */
export interface ReportDay {
  /** '2026-12-26' */
  day: string;
  trades: number;
  won: number;
  /** Share of the account; null when nobody knows what it was worth. */
  result: number | null;
}

export interface TelegramSettings {
  /** Masked; empty when there is none. */
  token: string;
  chatId: string;
  openEnabled: boolean;
  closeEnabled: boolean;
  profitOnlyClose: boolean;
}
