// ─── Market Agent ───
// Selects the highest-volume trading pair from Binance or Hyperliquid,
// manages exchange/trade-mode config, and feeds the selected symbol
// into the HACP decision cycle for all 6 agents to analyse.

import { createLogger } from '../observability/logger.ts';
import { config } from '../config/index.ts';
import { hlRateLimitedFetch } from '../utils/hl-global-limiter.ts';
import { setHLFetchFn } from '../analysis/support-resistance.ts';
import { setHLFetchFnForATR } from '../analysis/atr.ts';
import { loadMarketAgentConfig, saveMarketAgentConfig } from '../evolution/persistence.ts';
import { feeRateOfMarket, rememberFeeRates } from '../trading/cost-model.ts';
import type {
  MarketAgentConfig,
  TopVolumePair,
  AllSymbolEntry,
  TradeMode,
  ExchangeType,
  HyperliquidAssetType,
  RiskLevel,
  RiskProfile,
  TradingWay,
} from '../types/index.ts';

const log = createLogger({ phase: 'market-agent' });

// ─── Default config ───

const DEFAULT_CONFIG: MarketAgentConfig = {
  tradeMode: 'paper',
  exchange: 'hyperliquid',
  selectedSymbol: '',
  hyperliquidAssetType: 'crypto_perps',
  risk: 'balanced',
  positionSizePct: 0.10,
  maxPortionPct: 0.30,
  leverage: 3,
  cyclePeriodMinutes: 5,
  riskProfile: 'moderate',
  updatedAt: Date.now(),
};

/** One choice for the amounts: money per trade, how much of it is borrowed, and how much may be in use at once. */
export const RISK_LEVELS: Record<RiskLevel, { positionSizePct: number; leverage: number; maxPortionPct: number; trend: number }> = {
  calm: { positionSizePct: 0.05, leverage: 2, maxPortionPct: 0.2, trend: 0.5 },
  balanced: { positionSizePct: 0.1, leverage: 3, maxPortionPct: 0.3, trend: 1 },
  bold: { positionSizePct: 0.2, leverage: 5, maxPortionPct: 0.5, trend: 1.5 },
};

// ─── The markets a user can pick ───

type HyperliquidMarkets = [
  { universe: Array<{ name: string; isDelisted?: boolean; deployerFeeScale?: string; growthMode?: string }> },
  Array<{
    markPx?: string | null;
    prevDayPx?: string | null;
    dayNtlVlm?: string | null;
    funding?: string | null;
    midPx?: string | null;
    /** What an order of normal size would get: selling, buying. */
    impactPxs?: string[] | null;
  } | null>,
];

function spreadOf(market: HyperliquidMarkets[1][number] | undefined): number | null {
  const [sell, buy] = (market?.impactPxs ?? []).map(Number);
  const middle = Number(market?.midPx);
  return sell && buy && middle > 0 && buy >= sell ? (buy - sell) / middle : null;
}

type MarketNote = [string, { category?: string; keywords?: string[] }];

const CATEGORY_NAMES: Record<string, string> = {
  crypto: 'crypto',
  stocks: 'stocks',
  stock: 'stocks',
  preipo: 'stocks',
  indices: 'indices',
  commodities: 'commodities',
  fx: 'fx',
  rates: 'fx',
};

export function listTradableMarkets(
  exchanges: readonly HyperliquidMarkets[],
  notes: readonly MarketNote[],
): AllSymbolEntry[] {
  const noteOf = new Map(notes);
  const entries: AllSymbolEntry[] = [];
  exchanges.forEach(([{ universe }, contexts], dex) => {
    universe.forEach((market, i) => {
      const price = Number(contexts[i]?.markPx);
      if (market.isDelisted || !(price > 0)) return;
      const before = Number(contexts[i]?.prevDayPx);
      const symbol = market.name;
      entries.push({
        symbol,
        name: symbol.slice(symbol.indexOf(':') + 1),
        category: dex === 0 ? 'crypto' : (CATEGORY_NAMES[noteOf.get(symbol)?.category?.toLowerCase() ?? ''] ?? 'other'),
        keywords: noteOf.get(symbol)?.keywords ?? [],
        dex,
        price,
        priceChangePercent: before > 0 ? ((price - before) / before) * 100 : 0,
        volume24h: Number(contexts[i]?.dayNtlVlm) || 0,
        funding: contexts[i]?.funding ? Number(contexts[i]?.funding) : null,
        spreadPct: spreadOf(contexts[i]),
        feeRate: feeRateOfMarket(market),
      });
    });
  });
  return entries.sort((a, b) => b.volume24h - a.volume24h || a.name.localeCompare(b.name));
}

// ─── Market Agent Class ───

export class MarketAgent {
  private config: MarketAgentConfig = { ...DEFAULT_CONFIG };
  private topPairs: TopVolumePair[] = [];
  private lastFetchTime = 0;
  private readonly FETCH_COOLDOWN_MS = 30_000;
  private fetchInProgress = false;
  /** Tracks whether exchange has changed since last fetch — forces re-fetch */
  private configDirty = false;
  /**
   * v2.0.44: When true, autoSelectTopPair() will NOT override the user's
   * manual symbol selection. Set by setSelectedSymbolManual(). Cleared by
   * setSelectedSymbol('') or setTradeMode() (mode change resets selection).
   */
  private manualSymbolLock = false;
  /** Cache for allPerpMetas + perpCategories (rarely changes) */
  private static metaCache: { metas: unknown; categories: unknown; ts: number } | null = null;
  private static readonly META_CACHE_TTL = 300_000; // 5 min
  /** Cache for metaAndAssetCtxs (ALL DEX 0 prices, volumes, changes) — shared between fetchTopPairs and fetchPriceForSymbol */
  private static dex0CtxsCache: { timestamp: number; data: Array<{ name: string; price: number; volume24h: number; change24h: number }> } | null = null;

  /**
   * Register the S/R module's HL fetch function with our rate-limited endpoint.
   * Called once during startup.
   */
  static registerSRModule(): void {
    setHLFetchFn((body: unknown) => MarketAgent.hlFetch(body));
    // v2.0.73 S2.3: register ATR module's HL fetch fn too (same rate-limited endpoint)
    setHLFetchFnForATR((body: unknown) => MarketAgent.hlFetch(body));
  }

  /**
   * Rate-limited HL info endpoint fetch.
   * v2.0.XX: Now routes through the GLOBAL rate limiter (hl-global-limiter.ts)
   * instead of the per-class HLRateLimiter. This ensures ALL HL API calls
   * across the entire process share one queue, preventing 429 storms.
   * Exposed for external modules (S/R detector, ATR, etc.) to share the same limiter.
   */
  static async hlFetch(body: unknown): Promise<unknown> {
    const res = await hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`HL fetch failed: ${res.status} ${res.statusText}`);
    }
    return res.json() as Promise<unknown>;
  }
  private static readonly DEX0_CACHE_TTL = 60_000; // 60s — refreshed each cycle's first consumer
  /** Caches previous prices per symbol to compute 24h change for DEX 1-8 assets */
  private previousPriceCache = new Map<string, { price: number; prevDay: number }>();

  /** v2.0.727: Internal cycle counter for direction restriction auto-expiry. */
  private currentCycle = 0;
  /** v2.0.727: Direction restrictions auto-expire after 2 cycles. */
  private static readonly DIRECTION_RESTRICTION_EXPIRY_CYCLES = 2;

  // Callbacks for when the selected symbol changes
  private onSymbolChange: ((symbol: string) => void) | null = null;
  private static marketListCache: { entries: AllSymbolEntry[]; ts: number } | null = null;
  private static readonly MARKET_LIST_TTL = 10_000;

  // Callback for when topPairs are updated (e.g. background scan completed)
  private onPairsUpdated: (() => void) | null = null;

  constructor() {
    // v2.0.78: Load saved config from disk so user settings survive restarts.
    const saved = loadMarketAgentConfig();
    if (saved) {
      this.config = { ...this.config, risk: undefined, ...saved };
      log.info('Market Agent initialized (config restored from disk)', {
        tradeMode: this.config.tradeMode,
        exchange: this.config.exchange,
        symbol: this.config.selectedSymbol,
        positionSizePct: this.config.positionSizePct,
        maxPortionPct: this.config.maxPortionPct,
        leverage: this.config.leverage,
      });
    } else {
      log.info('Market Agent initialized (default config — no saved config found)', {
        exchange: this.config.exchange,
        symbol: this.config.selectedSymbol,
      });
    }
  }

  /** v2.0.78: Persist current config to disk. Called after every config change. */
  private persistConfig(): void {
    saveMarketAgentConfig(this.config);
  }

  // ── Config Getters ──

  getConfig(): Readonly<MarketAgentConfig> {
    return { ...this.config };
  }

  getTradeMode(): TradeMode {
    return this.config.tradeMode;
  }

  getExchange(): ExchangeType {
    return this.config.exchange;
  }

  getSelectedSymbol(): string {
    return this.config.selectedSymbol;
  }


  getTopPairs(): readonly TopVolumePair[] {
    return this.topPairs;
  }

  /**
   * Every market the user can pick, busiest first, with its live price.
   *
   * Only the two exchanges the order code can trade and watch are listed: the
   * main one (crypto) and `xyz` (shares, indices, commodities, currencies).
   * Closed (delisted) markets are left out: nothing can ever be traded there.
   */
  async getAllSymbols(): Promise<AllSymbolEntry[]> {
    const now = Date.now();
    const cached = MarketAgent.marketListCache;
    if (cached && now - cached.ts < MarketAgent.MARKET_LIST_TTL) return cached.entries;

    const ask = async <T>(body: object): Promise<T> => {
      const res = await hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`Hyperliquid answered ${res.status}`);
      return (await res.json()) as T;
    };
    const [main, xyz, notes] = await Promise.all([
      ask<HyperliquidMarkets>({ type: 'metaAndAssetCtxs' }),
      ask<HyperliquidMarkets>({ type: 'metaAndAssetCtxs', dex: 'xyz' }),
      // Without the notes (category, words to search for) the markets can still be picked.
      ask<MarketNote[]>({ type: 'perpConciseAnnotations' }).catch(() => []),
    ]);
    const entries = listTradableMarkets([main, xyz], notes);
    rememberFeeRates(entries);
    MarketAgent.marketListCache = { entries, ts: now };
    return entries;
  }

  /** Returns the timestamp (ms epoch) of the last successful REST fetch */
  getLastFetchTime(): number {
    return this.lastFetchTime;
  }

  /** Returns true if the Market Agent has a valid symbol — allows fallback to previously selected symbol */
  hasValidSymbol(): boolean {
    return this.config.selectedSymbol.length > 0;
  }

  // ── Config Setters ──

  setTradeMode(mode: TradeMode): void {
    if (this.config.tradeMode === mode) return;
    this.config.tradeMode = mode;
    this.config.updatedAt = Date.now();
    this.persistConfig();
    // v2.0.64: Do NOT clear manualSymbolLock on trade mode change.
    // The user's market selection should persist across PAPER↔REAL switches.
    // Only setExchange() and setHyperliquidAssetType() clear the lock (they
    // change the market category, which invalidates the selection).
    log.info(`Trade mode changed: ${mode}`);
  }

  setExchange(exchange: ExchangeType): void {
    if (this.config.exchange === exchange) return;
    this.config.exchange = exchange;
    this.config.updatedAt = Date.now();
    this.config.selectedSymbol = '';
    this.topPairs = [];
    this.configDirty = true;
    this.manualSymbolLock = false;
    this.persistConfig();
    log.info(`Exchange changed: ${exchange}`);
  }

  setHyperliquidAssetType(assetType: HyperliquidAssetType): void {
    if (this.config.hyperliquidAssetType === assetType) return;
    this.config.hyperliquidAssetType = assetType;
    this.config.updatedAt = Date.now();
    this.configDirty = true;
    this.manualSymbolLock = false;
    this.persistConfig();
    log.info(`Hyperliquid asset type changed: ${assetType} (re-fetch queued)`);
  }

  /**
   * v2.0.44: Manual symbol selection — sets the lock flag so autoSelectTopPair()
   * does NOT override this choice on the next cycle. The user explicitly chose
   * this market from the Top Volume Pairs list.
   */
  setSelectedSymbolManual(symbol: string): void {
    this.manualSymbolLock = true;
    this.setSelectedSymbol(symbol);
    this.persistConfig();
  }

  /** v2.0.44: Clear the manual lock (e.g. when switching trade mode). */
  clearManualSymbolLock(): void {
    this.manualSymbolLock = false;
  }

  /** v2.0.44: Returns true if the user has manually locked a symbol. */
  isManualSymbolLocked(): boolean {
    return this.manualSymbolLock;
  }

  setSelectedSymbol(symbol: string): void {
    if (this.config.selectedSymbol === symbol) return;
    this.config.selectedSymbol = symbol;
    this.config.updatedAt = Date.now();
    log.info(`Selected symbol changed: ${symbol}`);
    if (this.onSymbolChange) {
      this.onSymbolChange(symbol);
    }
  }

  setPositionSizePct(pct: number): void {
    // v2.0.XX: Clamp to maxPortionPct (not hardcoded 20%) so position size
    // can go up to the user-configured max portion.
    const maxPct = this.config.maxPortionPct ?? 0.20;
    const clamped = Math.max(0.01, Math.min(maxPct, pct));
    if (Math.abs(this.config.positionSizePct - clamped) < 0.001) return;
    this.config.risk = undefined;
    this.config.positionSizePct = clamped;
    this.config.updatedAt = Date.now();
    this.persistConfig();
    log.info(`Position size changed: ${(clamped * 100).toFixed(1)}%`);
  }

  getWay(): TradingWay {
    return this.config.way ?? 'ai';
  }

  setWay(way: TradingWay): void {
    this.config = { ...this.config, way, updatedAt: Date.now() };
    this.persistConfig();
    log.info(`Way of trading: ${way === 'trend' ? 'with the long trend' : 'the AI team'}`);
  }

  setRisk(risk: RiskLevel): void {
    const { positionSizePct, leverage, maxPortionPct } = RISK_LEVELS[risk];
    this.config = { ...this.config, risk, positionSizePct, leverage, maxPortionPct, updatedAt: Date.now() };
    this.persistConfig();
    log.info(`Amounts: ${risk}`);
  }

  /** How boldly the long-trend rule sizes its trades. Amounts set by hand do not reach it. */
  getTrendBoldness(): number {
    return RISK_LEVELS[this.config.risk ?? 'balanced'].trend;
  }

  /** v2.0.XX: Set max portion of balance for all positions combined (10%-50%). */
  setMaxPortionPct(pct: number): void {
    const clamped = Math.max(0.10, Math.min(1.00, pct));
    if (Math.abs(this.config.maxPortionPct - clamped) < 0.001) return;
    this.config.risk = undefined;
    this.config.maxPortionPct = clamped;
    this.config.updatedAt = Date.now();
    // If current position size exceeds the new max, clamp it down
    if (this.config.positionSizePct > clamped) {
      this.config.positionSizePct = clamped;
      log.info(`Position size clamped to new max portion: ${(clamped * 100).toFixed(1)}%`);
    }
    this.persistConfig();
    log.info(`Max portion changed: ${(clamped * 100).toFixed(1)}%`);
  }

  setLeverage(lev: number): void {
    const clamped = Math.max(1, Math.min(10, Math.round(lev)));
    if (this.config.leverage === clamped) return;
    this.config.risk = undefined;
    this.config.leverage = clamped;
    this.config.updatedAt = Date.now();
    this.persistConfig();
    log.info(`Leverage changed: ${clamped}x`);
  }

  setCyclePeriodMinutes(minutes: number): void {
    const clamped = Math.max(1, Math.min(60, Math.round(minutes)));
    if (this.config.cyclePeriodMinutes === clamped) return;
    this.config.cyclePeriodMinutes = clamped;
    this.config.updatedAt = Date.now();
    this.persistConfig();
    log.info(`Cycle period changed: ${clamped}m`);
  }

  /** v2.0.857: Set the backend account's risk profile — DEPRECATED.
   *  aggressive/conservative removed; accepted for backward compat but
   *  coerced to 'moderate' (live consensus baseline). Position sizing is
   *  controlled by Position Size / Max Portion / Leverage, not profile. */
  setRiskProfile(profile: RiskProfile): void {
    if (profile !== 'moderate') {
      log.warn(`[market-agent] riskProfile=${profile} deprecated (v2.0.857) — coercing to moderate`);
    }
    if (this.config.riskProfile === 'moderate') return;
    this.config.riskProfile = 'moderate';
    this.config.updatedAt = Date.now();
    this.persistConfig();
    log.info('Risk profile set to moderate (v2.0.857: profiles removed)');
  }

  /** v2.0.857: Get the current risk profile — always 'moderate'. */
  getRiskProfile(): RiskProfile {
    return 'moderate';
  }

  // ── v2.0.122: Per-Symbol Direction Restrictions ──

  /** v2.0.727: Update internal cycle counter (called from index.ts each cycle).
   *  Used for direction restriction auto-expiry. */
  updateCycle(cycle: number): void {
    this.currentCycle = cycle;
    // Auto-expire direction restrictions after 2 cycles
    if (this.config.directionRestrictions && this.config.directionRestrictionsSetCycle !== undefined) {
      // v2.0.727: Handle restart case — if setCycle > currentCycle (stale config
      // from a previous process), treat as expired immediately
      const age = this.currentCycle >= this.config.directionRestrictionsSetCycle
        ? this.currentCycle - this.config.directionRestrictionsSetCycle
        : MarketAgent.DIRECTION_RESTRICTION_EXPIRY_CYCLES; // force expire on restart
      if (age >= MarketAgent.DIRECTION_RESTRICTION_EXPIRY_CYCLES) {
        log.info(`[market-agent] Direction restrictions auto-expired (age=${age} cycles) — clearing`);
        this.config.directionRestrictions = undefined;
        this.config.directionRestrictionsSetCycle = undefined;
        this.persistConfig();
      }
    }
  }

  /** Get the current direction restrictions map (normalized symbol → allowed direction).
   *  v2.0.727: Auto-expires after 2 cycles — returns empty if expired. */
  getDirectionRestrictions(): Record<string, 'buy' | 'sell'> {
    // Check expiry
    if (this.config.directionRestrictions && this.config.directionRestrictionsSetCycle !== undefined) {
      const age = this.currentCycle >= this.config.directionRestrictionsSetCycle
        ? this.currentCycle - this.config.directionRestrictionsSetCycle
        : MarketAgent.DIRECTION_RESTRICTION_EXPIRY_CYCLES; // force expire on restart
      if (age >= MarketAgent.DIRECTION_RESTRICTION_EXPIRY_CYCLES) {
        this.config.directionRestrictions = undefined;
        this.config.directionRestrictionsSetCycle = undefined;
        return {};
      }
    }
    return { ...(this.config.directionRestrictions ?? {}) };
  }

  /** Set direction restrictions for symbols. Replaces the entire map.
   *  Keys are normalized internally. Values must be 'buy' or 'sell'.
   *  v2.0.727: Restrictions auto-expire after 2 cycles. */
  setDirectionRestrictions(restrictions: Record<string, 'buy' | 'sell'>): void {
    const normalized: Record<string, 'buy' | 'sell'> = {};
    for (const [sym, dir] of Object.entries(restrictions)) {
      if (dir !== 'buy' && dir !== 'sell') continue;
      const normSym = sym.includes(':')
        ? sym.slice(0, sym.indexOf(':')).toLowerCase() + sym.slice(sym.indexOf(':'))
        : sym.toLowerCase();
      normalized[normSym] = dir;
    }
    this.config.directionRestrictions = Object.keys(normalized).length > 0 ? normalized : undefined;
    // v2.0.727: Record the cycle when restrictions were set (for auto-expiry)
    this.config.directionRestrictionsSetCycle = Object.keys(normalized).length > 0 ? this.currentCycle : undefined;
    this.config.updatedAt = Date.now();
    this.persistConfig();
    log.info(`Direction restrictions set: ${JSON.stringify(this.config.directionRestrictions ?? {})} (will auto-expire after ${MarketAgent.DIRECTION_RESTRICTION_EXPIRY_CYCLES} cycles)`);
  }

  // ── v2.0.124: Trading Markets Persistence ──

  /** Get persisted trading markets list (from config). Max 10 symbols. */
  getTradingMarkets(): string[] {
    return [...(this.config.tradingMarkets ?? [])];
  }

  /** Set trading markets list. Persists to disk so the system resumes with
   *  the correct markets on restart instead of falling back to auto-select.
   *  v2.0.822+: Max 10 symbols (was 3 — caused silent loss of markets 4-10
   *  on save + restart; UI and API already allowed 10). */
  setTradingMarkets(markets: string[]): void {
    const valid = markets.filter(s => typeof s === 'string' && s.length > 0 && s.length <= 50).slice(0, 10);
    this.config.tradingMarkets = valid.length > 0 ? valid : undefined;
    this.config.updatedAt = Date.now();
    this.persistConfig();
    log.info(`Trading markets persisted: ${valid.join(', ') || '(empty)'}`);
  }

  /** Check if a given action is allowed for a symbol given its direction restrictions.
   *  Returns true if allowed (no restriction, or restriction matches action).
   *  Returns false if the symbol has a restriction and the action is the opposite direction. */
  isDirectionAllowed(symbol: string, action: 'buy' | 'sell'): boolean {
    const restrictions = this.config.directionRestrictions;
    if (!restrictions) return true;
    const normSym = symbol.includes(':')
      ? symbol.slice(0, symbol.indexOf(':')).toLowerCase() + symbol.slice(symbol.indexOf(':'))
      : symbol.toLowerCase();
    const allowed = restrictions[normSym];
    if (!allowed) return true; // no restriction for this symbol
    return allowed === action;
  }

  /** Register callback for symbol changes */
  onSymbolChanged(cb: (symbol: string) => void): void {
    this.onSymbolChange = cb;
  }

  /** Register callback for when topPairs are updated (background scan completed) */
  onPairsUpdatedCallback(cb: () => void): void {
    this.onPairsUpdated = cb;
  }

  // ── Top Volume Pair Fetching ──

  /**
   * Fetch top volume pairs from the currently selected exchange.
   * Returns the top N pairs sorted by 24h USDT volume descending.
   */
  async fetchTopPairs(limit = 30): Promise<TopVolumePair[]> {
    // If config is dirty (asset type/exchange just changed), force a fresh fetch
    // even if another fetch is in progress — the old fetch has stale asset type data.
    if (this.fetchInProgress && !this.configDirty) {
      log.debug('Fetch already in progress, returning cached data');
      return this.topPairs;
    }

    const now = Date.now();
    // Skip cooldown if exchange or asset type just changed
    if (!this.configDirty && this.topPairs.length > 0 && now - this.lastFetchTime < this.FETCH_COOLDOWN_MS) {
      return this.topPairs;
    }

    this.fetchInProgress = true;
    const wasDirty = this.configDirty;
    this.configDirty = false;

    // When config is dirty (asset type changed), clear old topPairs immediately
    // so stale data from the previous asset type doesn't bleed through.
    if (wasDirty) {
      this.topPairs = [];
    }
    const oldPairs = wasDirty ? [] : this.topPairs;

    try {
      if (this.config.exchange === 'binance') {
        this.topPairs = await this.fetchBinanceTopPairs(limit);
      } else {
        this.topPairs = await this.fetchHyperliquidTopPairs(limit, wasDirty);
      }
      this.lastFetchTime = Date.now();

      // v2.0.46: Auto-select the top pair — but ONLY if the user hasn't
      // manually locked a symbol. fetchTopPairs() is called from both
      // autoSelectTopPair() and the UI refresh button, so this guard is
      // critical to prevent overriding the user's manual selection.
      if (this.topPairs.length > 0 && !this.manualSymbolLock) {
        const top = this.topPairs[0]!;
        if (this.config.selectedSymbol !== top.symbol) {
          this.config.selectedSymbol = top.symbol;
          log.info(`Auto-selected top pair: ${top.symbol} ($${(top.volume24h / 1_000_000).toFixed(1)}M vol)`);
          if (this.onSymbolChange) {
            this.onSymbolChange(top.symbol);
          }
        }
      }

      log.info(`Fetched ${this.topPairs.length} top pairs from ${this.config.exchange}`);
    } catch (err) {
      log.error(`Failed to fetch top pairs: ${err instanceof Error ? err.message : String(err)}`);
      if (wasDirty && oldPairs.length > 0) {
        this.topPairs = oldPairs;
        log.info('Reverted to previous top pairs after fetch failure');
      }
    } finally {
      this.fetchInProgress = false;
    }

    return this.topPairs;
  }

  /**
   * Fetch top USDT volume pairs from Binance spot.
   * Uses /api/v3/ticker/24hr which returns all tickers.
   */
  private async fetchBinanceTopPairs(limit: number): Promise<TopVolumePair[]> {
    const url = `${config.binance.restUrl}/api/v3/ticker/24hr`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Binance 24hr ticker returned ${res.status}`);
    }

    const allTickers = await res.json() as Array<{
      symbol: string;
      lastPrice: string;
      volume: string;
      quoteVolume: string;
      priceChangePercent: string;
    }>;

    // Filter for USDT pairs only, exclude stablecoins and leveraged tokens
    const stablecoins = new Set(['USDC', 'BUSD', 'TUSD', 'USDP', 'FDUSD', 'DAI', 'USDX']);
    const usdtPairs = allTickers
      .filter(t => {
        if (!t.symbol.endsWith('USDT')) return false;
        const base = t.symbol.replace('USDT', '');
        if (stablecoins.has(base)) return false;
        if (t.symbol.includes('UP') || t.symbol.includes('DOWN') || t.symbol.includes('BULL') || t.symbol.includes('BEAR')) return false;
        return true;
      })
      .map(t => ({
        symbol: t.symbol,
        volume24h: parseFloat(t.quoteVolume) || 0,
        price: parseFloat(t.lastPrice) || 0,
        priceChangePercent: parseFloat(t.priceChangePercent) || 0,
        exchange: 'binance' as const,
      }))
      .sort((a, b) => b.volume24h - a.volume24h)
      .slice(0, limit);

    return usdtPairs;
  }

  /**
   * Fetch top notional volume pairs from ALL Hyperliquid DEXs.
   *
   * Hyperliquid has 9 perp DEXs with 416 total assets across categories:
   *   DEX 0 (first perp): 230 crypto perps
   *   DEX 1 (xyz):  84 assets — stocks, indices, FX, commodities, preIPO
   *   DEX 2 (flx):  16 assets — stocks, crypto, commodities
   *   DEX 3 (vntl): 15 assets — preIPO, indices, commodities, stocks
   *   DEX 4 (hyna): 25 assets — crypto
   *   DEX 5 (km):   23 assets — stocks, indices, commodities, FX
   *   DEX 6 (abcd):  1 asset  — indices
   *   DEX 7 (cash): 17 assets — stocks, indices
   *   DEX 8 (para):  5 assets — crypto
   *
   * Volume source for ALL DEXs: metaAndAssetCtxs (dayNtlVlm = USD notional) for DEX 0,
   * candleSnapshot (v = raw contract units) for DEX 1-8, converted to USD notional (v * price).
   */
  private async fetchHyperliquidTopPairs(limit: number, wasDirty?: boolean): Promise<TopVolumePair[]> {
    // v2.0.XX: Use the global rate limiter instead of per-class HLRateLimiter.
    // This ensures fetchTopPairs shares the same request budget as the HL real
    // engine, candle proxy, REST polling, S/R detector, and ATR — preventing
    // 429 storms when multiple modules fire simultaneously.
    const hlFetch = async (body: object): Promise<Response> => {
      return hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    };

    // ── Step 1: fetch metadata + categories (cached for 5 min) + DEX 0 price/volume ──
    let allMetas: Array<{ universe: Array<{ name: string; szDecimals: number }> }>;
    let categories: Array<[string, string]>;

    const now = Date.now();
    if (MarketAgent.metaCache && now - MarketAgent.metaCache.ts < MarketAgent.META_CACHE_TTL) {
      allMetas = MarketAgent.metaCache.metas as typeof allMetas;
      categories = MarketAgent.metaCache.categories as typeof categories;
      log.info('HL meta cache hit');
    } else {
      const [metaRes, catRes] = await Promise.all([
        hlFetch({ type: 'allPerpMetas' }),
        hlFetch({ type: 'perpCategories' }),
      ]);
      if (!metaRes.ok) throw new Error(`allPerpMetas returned ${metaRes.status}`);
      allMetas = await metaRes.json() as typeof allMetas;
      categories = catRes.ok ? await catRes.json() as typeof categories : [];
      MarketAgent.metaCache = { metas: allMetas, categories, ts: now };
    }

    const ctxsRes = await hlFetch({ type: 'metaAndAssetCtxs' });
    if (!ctxsRes.ok) throw new Error(`metaAndAssetCtxs returned ${ctxsRes.status}`);

    const [dex0Meta, dex0Ctxs] = await ctxsRes.json() as [
      { universe: Array<{ name: string }> },
      Array<{ dayNtlVlm: string; markPx: string; midPx: string; prevDayPx: string }>,
    ];

    // Cache dex0Ctxs for fetchPriceForSymbol — avoids duplicate metaAndAssetCtxs REST calls in the same cycle
    const cachedEntries: Array<{ name: string; price: number; volume24h: number; change24h: number }> = [];
    for (let i = 0; i < dex0Meta.universe.length && i < dex0Ctxs.length; i++) {
      const name = dex0Meta.universe[i]!.name;
      const ctx = dex0Ctxs[i]!;
      const price = parseFloat(ctx.markPx) || parseFloat(ctx.midPx) || 0;
      const volume24h = parseFloat(ctx.dayNtlVlm) || 0;
      const prevDay = parseFloat(ctx.prevDayPx) || price;
      const change24h = prevDay > 0 ? ((price - prevDay) / prevDay) * 100 : 0;
      cachedEntries.push({ name, price, volume24h, change24h });
    }
    MarketAgent.dex0CtxsCache = { timestamp: Date.now(), data: cachedEntries };

    // ── Step 2: build category lookup ──
    const catMap = new Map<string, string>();
    for (const [asset, cat] of categories) {
      catMap.set(asset, cat);
    }

    // ── Step 3: build DEX 0 pairs (has real USD notional volume) ───
    const dex0Names = new Map<string, number>();
    for (let i = 0; i < dex0Meta.universe.length; i++) {
      dex0Names.set(dex0Meta.universe[i]!.name, i);
    }

    const allPairs: TopVolumePair[] = [];

    for (let i = 0; i < dex0Meta.universe.length && i < dex0Ctxs.length; i++) {
      const name = dex0Meta.universe[i]!.name;
      const ctx = dex0Ctxs[i]!;
      const volume = parseFloat(ctx.dayNtlVlm) || 0;
      const price = parseFloat(ctx.markPx) || parseFloat(ctx.midPx) || 0;
      const prevDay = parseFloat(ctx.prevDayPx) || price;
      const changePct = prevDay > 0 ? ((price - prevDay) / prevDay) * 100 : 0;
      allPairs.push({ symbol: name, volume24h: volume, price, priceChangePercent: changePct, exchange: 'hyperliquid' });
    }

    // Fetch 5m volume for top DEX 0 pairs via candleSnapshot
    const top5Pairs = allPairs.slice(0, 5);
    if (top5Pairs.length > 0) {
      try {
        // v2.0.XX: Use global rate limiter instead of per-call bgLimiter
        const bgFetch = async (body: object): Promise<Response> => {
          return hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
        };
        await Promise.all(top5Pairs.map(async (pair) => {
          try {
            const res = await bgFetch({
              type: 'candleSnapshot',
              req: { coin: pair.symbol, interval: '5m', startTime: Date.now() - 3_600_000, endTime: Date.now() },
            });
            if (res.ok) {
              const data = await res.json() as Array<Record<string, string>>;
              if (Array.isArray(data) && data.length > 0) {
                let vol5m = 0;
                for (const c of data) {
                  const v = parseFloat(c['v'] ?? '0');
                  if (!isNaN(v)) vol5m += v;
                }
                if (vol5m > 0 && pair.price > 0) pair.volume5m = vol5m * pair.price;
              }
            }
          } catch { /* 5m volume optional */ }
        }));
      } catch { /* 5m volume is optional */ }
    }

    // ── Step 4: build DEX 1-8 pairs (NON-BLOCKING — background scan)
    // Return DEX 0 pairs immediately so UI doesn't go blank.
    // DEX 1-8 assets are added to allPairs asynchronously.
    const activeType = this.config.hyperliquidAssetType ?? 'crypto_perps';
    const getTargetCategories = (type: string): string[] | null => {
      switch (type) {
        case 'crypto_perps': return ['crypto'];
        case 'tradfi': return ['indices', 'stocks', 'commodities', 'FX', 'fx', 'preipo'];
        case 'indices': return ['indices'];
        case 'stocks': return ['stocks'];
        case 'commodities': return ['commodities'];
        case 'fx': return ['FX', 'fx'];
        default: return null;
      }
    };
    const targetCats = getTargetCategories(activeType);

    const otherAssets: Array<{ name: string; coin: string }> = [];
    for (let d = 1; d < allMetas.length; d++) {
      for (const u of allMetas[d]!.universe) {
        if (!dex0Names.has(u.name)) {
          const cat = catMap.get(u.name);
          if (targetCats === null || (cat && targetCats.includes(cat))) {
            let coin = u.name;
            for (const [catKey] of catMap) {
              if (catKey.endsWith(':' + u.name)) { coin = catKey; break; }
            }
            otherAssets.push({ name: u.name, coin });
          }
        }
      }
    }

    // Kick off DEX 1-8 background scan — does NOT block the return
    const backgroundTask = otherAssets.length > 0
      ? this.scanDEX18AssetsInBackground(otherAssets, allPairs, hlFetch)
      : Promise.resolve();

    // ── Step 5: filter by asset type and sort ──
    const filtered = this.filterHyperliquidPairs(allPairs, catMap);

    const result = filtered.sort((a, b) => {
      if (a.volume24h > 0 && b.volume24h > 0) return b.volume24h - a.volume24h;
      if (a.volume24h > 0) return -1;
      if (b.volume24h > 0) return 1;
      return b.price - a.price;
    }).slice(0, limit);

    // If config just changed (asset type), return preliminary results immediately
    // (DEX 0 pairs + asset names from metadata with volume=0). The background scan
    // will update topPairs with real volumes and push to API when done.
    // Previously this awaited the full background scan, causing unacceptable UI delay.
    if (wasDirty && otherAssets.length > 0) {
      // Add placeholder entries for DEX 1-8 assets (name only, no volume yet)
      for (const asset of otherAssets) {
        if (!allPairs.some(p => p.symbol === asset.coin)) {
          allPairs.push({ symbol: asset.coin, volume24h: 0, price: 0, priceChangePercent: 0, exchange: 'hyperliquid' });
        }
      }
      const preliminary = this.filterHyperliquidPairs(allPairs, catMap).sort((a, b) => {
        if (a.volume24h > 0 && b.volume24h > 0) return b.volume24h - a.volume24h;
        if (a.volume24h > 0) return -1;
        if (b.volume24h > 0) return 1;
        return a.symbol.localeCompare(b.symbol);
      }).slice(0, limit);
      this.topPairs = preliminary;

      // Background scan updates topPairs + pushes to API when done
      backgroundTask.then(async () => {
        const updated = this.filterHyperliquidPairs(allPairs, catMap);
        const sorted = updated.sort((a, b) => {
          if (a.volume24h > 0 && b.volume24h > 0) return b.volume24h - a.volume24h;
          if (a.volume24h > 0) return -1;
          if (b.volume24h > 0) return 1;
          return b.price - a.price;
        }).slice(0, limit);
        this.topPairs = sorted;

        // Fetch real 5m volume for top 5 pairs
        if (sorted.length > 0) {
          const top5 = sorted.slice(0, 5);
          const bgFetch = async (body: object): Promise<Response> => {
            return hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            });
          };
          await Promise.all(top5.map(async (pair) => {
            try {
              const res = await bgFetch({
                type: 'candleSnapshot',
                req: { coin: pair.symbol, interval: '5m', startTime: Date.now() - 3_600_000, endTime: Date.now() },
              });
              if (res.ok) {
                const data = await res.json() as Array<Record<string, string>>;
                if (Array.isArray(data) && data.length > 0) {
                  let vol5m = 0;
                  for (const c of data) {
                    const v = parseFloat(c['v'] ?? '0');
                    if (!isNaN(v)) vol5m += v;
                  }
                  if (vol5m > 0 && pair.price > 0) pair.volume5m = vol5m * pair.price;
                }
              }
            } catch { /* 5m volume optional */ }
          }));
        }

        // Notify UI of updated pairs
        if (this.onPairsUpdated) {
          this.onPairsUpdated();
        }
      }).catch((err: unknown) => {
        log.error(`Background scan after asset type change failed: ${err instanceof Error ? err.message : String(err)}`);
      });

      return preliminary;
    }

    // Background fill for non-dirty fetches
    backgroundTask.then(async () => {
      const updated = this.filterHyperliquidPairs(allPairs, catMap);
      const sorted = updated.sort((a, b) => {
        if (a.volume24h > 0 && b.volume24h > 0) return b.volume24h - a.volume24h;
        if (a.volume24h > 0) return -1;
        if (b.volume24h > 0) return 1;
        return b.price - a.price;
      }).slice(0, limit);
      this.topPairs = sorted;

      // ── Fetch real 5m volume for top 5 pairs ──
      if (sorted.length > 0) {
        const top5 = sorted.slice(0, 5);
        // v2.0.XX: Use global rate limiter
        const bgFetch = async (body: object): Promise<Response> => {
          return hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
        };
        await Promise.all(top5.map(async (pair) => {
          try {
            const res = await bgFetch({
              type: 'candleSnapshot',
              req: { coin: pair.symbol, interval: '5m', startTime: Date.now() - 3_600_000, endTime: Date.now() },
            });
            if (res.ok) {
              const data = await res.json() as Array<Record<string, string>>;
              if (Array.isArray(data) && data.length > 0) {
                let vol5m = 0;
                for (const c of data) {
                  const v = parseFloat(c['v'] ?? '0');
                  if (!isNaN(v)) vol5m += v;
                }
                if (vol5m > 0 && pair.price > 0) pair.volume5m = vol5m * pair.price;
              }
            }
          } catch { /* 5m volume optional */ }
        }));
      }

      // v2.0.46: Auto-select top pair after background scan — respect manual lock.
      if (sorted.length > 0 && !this.manualSymbolLock) {
        const top = sorted[0]!;
        if (this.config.selectedSymbol !== top.symbol) {
          this.config.selectedSymbol = top.symbol;
          log.info(`Background scan: auto-selected top pair: ${top.symbol}`);
          if (this.onSymbolChange) {
            this.onSymbolChange(top.symbol);
          }
        }
      }
    }).catch((err: unknown) => {
      log.error(`Background scan failed: ${err instanceof Error ? err.message : String(err)}`);
    });

    return result;
  }

  /** Background scan of DEX 1-8 assets — completely non-blocking */
  private async scanDEX18AssetsInBackground(assets: Array<{ name: string; coin: string }>, allPairs: TopVolumePair[], hlFetch: (body: object, retries?: number) => Promise<Response>): Promise<void> {
    if (assets.length === 0) return;
    log.info(`DEX 1-8: background-scanning ${assets.length} assets (via candleSnapshot)`);

    // v2.0.XX: Use global rate limiter — no per-scan bgLimiter needed.
    // The global limiter handles 429 retries with exponential backoff.
    const bgFetch = async (body: object): Promise<Response> => {
      return hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    };

    // candleSnapshot gives both price (c=close) and volume (v=raw contracts)
    const scanOne = async (asset: { name: string; coin: string }): Promise<void> => {
      try {
        const snapRes = await bgFetch({
          type: 'candleSnapshot',
          req: { coin: asset.coin, interval: '1d', startTime: Date.now() - 172_800_000, endTime: Date.now() },
        });
        let price = 0;
        let volume = 0;
        if (snapRes.ok) {
          const snapData = await snapRes.json() as Array<Record<string, string>>;
          if (Array.isArray(snapData) && snapData.length > 0) {
            const last = snapData[snapData.length - 1]!;
            price = parseFloat(last['c'] ?? '0');
            for (const c of snapData) {
              const v = parseFloat(c['v'] ?? '0');
              if (!isNaN(v)) volume += v;
            }
            if (volume > 0 && price > 0) volume = volume * price;
          }
        }
        if (price > 0) {
          const stored = this.previousPriceCache.get(asset.name);
          const changePct = stored?.prevDay && stored.prevDay > 0 ? ((price - stored.prevDay) / stored.prevDay) * 100 : 0;
          allPairs.push({ symbol: asset.coin, volume24h: volume, volume5m: 0, price, priceChangePercent: changePct, exchange: 'hyperliquid' });
          this.previousPriceCache.set(asset.name, { price, prevDay: stored?.price ?? price });
        }
      } catch { /* skip individual asset */ }
    };

    // Process in batches of 5 concurrent
    const promises: Promise<void>[] = [];
    for (const asset of assets) {
      promises.push(scanOne(asset));
      if (promises.length >= 5) {
        await Promise.all(promises);
        promises.length = 0;
      }
    }
    if (promises.length > 0) await Promise.all(promises);

    log.info(`DEX 1-8 background: scan complete — ${assets.length} assets processed`);
  }

  /**
   * Filter Hyperliquid pairs by asset type using perpCategories mapping.
   *
   * Mapping from perpCategories endpoint:
   *   indices, stocks, commodities, FX/fx, crypto, preipo
   *
   * Asset naming convention: {dex}:{NAME} e.g. xyz:SP500, flx:NVDA, km:MU
   */
  private filterHyperliquidPairs(pairs: TopVolumePair[], catMap: Map<string, string>): TopVolumePair[] {
    const assetType = this.config.hyperliquidAssetType ?? 'crypto_perps';

    // Build a map of symbol → perpCategories category
    const symCat = new Map<string, string>();
    for (const [asset, cat] of catMap) {
      symCat.set(asset, cat);
    }

    switch (assetType) {
      case 'crypto_perps':
        return pairs.filter(p => {
          const cat = symCat.get(p.symbol);
          // DEX 0 bare symbols (BTC, ETH, SOL) are always crypto
          if (!p.symbol.includes(':')) return true;
          return cat === 'crypto';
        });

      case 'tradfi':
        return pairs.filter(p => {
          const cat = symCat.get(p.symbol);
          return cat === 'indices' || cat === 'stocks' || cat === 'commodities' || cat === 'FX' || cat === 'fx' || cat === 'preipo';
        });

      case 'indices':
        return pairs.filter(p => symCat.get(p.symbol) === 'indices');

      case 'stocks':
        return pairs.filter(p => symCat.get(p.symbol) === 'stocks');

      case 'commodities':
        return pairs.filter(p => symCat.get(p.symbol) === 'commodities');

      case 'fx':
        return pairs.filter(p => {
          const cat = symCat.get(p.symbol);
          return cat === 'FX' || cat === 'fx';
        });

      default:
        return pairs;
    }
  }

  /**
   * Auto-select the top volume pair.
   * Always fetches fresh data and picks #1. Called at the start of each HACP cycle.
   * Returns the selected symbol.
   *
   * v2.0.44: If the user has manually selected a symbol (manualSymbolLock=true),
   * this method will NOT override their choice. It still fetches fresh top pairs
   * data (for the UI table) but keeps the user's selected symbol.
   */
  async autoSelectTopPair(): Promise<string> {
    await this.fetchTopPairs(30);
    // v2.0.44: Respect manual symbol lock — don't override user's choice.
    if (this.manualSymbolLock && this.config.selectedSymbol) {
      log.info(`Manual symbol lock active — keeping user-selected: ${this.config.selectedSymbol}`);
      return this.config.selectedSymbol;
    }
    if (this.topPairs.length > 0) {
      const top = this.topPairs[0]!;
      if (this.config.selectedSymbol !== top.symbol) {
        this.config.selectedSymbol = top.symbol;
        this.config.updatedAt = Date.now();
        log.info(`Auto-selected top pair: ${top.symbol} ($${(top.volume24h / 1_000_000).toFixed(1)}M vol)`);
        if (this.onSymbolChange) {
          this.onSymbolChange(top.symbol);
        }
      }
    } else {
      // If fetch failed (e.g. HL 429), keep previous symbol — don't block the cycle
      if (this.config.selectedSymbol) {
        log.warn(`Top pairs fetch returned empty — keeping previous symbol: ${this.config.selectedSymbol}`);
      } else {
        log.warn('Top pairs fetch returned empty and no previous symbol available');
      }
    }
    return this.config.selectedSymbol;
  }

  /**
   * Fetch current price for any symbol from the active exchange via REST.
   * Works for both first-perp-dex assets (via metaAndAssetCtxs) and 
   * all other DEX assets (via l2Book).
   */
  async fetchPriceForSymbol(symbol: string): Promise<{ price: number; volume24h: number; change24h: number }> {
    // v2.0.XX: Use global rate limiter
    const hlFetch = async (body: object): Promise<Response> => {
      return hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    };

    try {
      // ── Check dex0Ctxs cache FIRST (populated by fetchHyperliquidTopPairs) ──
      if (this.config.exchange !== 'binance') {
        const cached = MarketAgent.dex0CtxsCache;
        if (cached && Date.now() - cached.timestamp < MarketAgent.DEX0_CACHE_TTL) {
          const entry = cached.data.find(e => e.name === symbol.toUpperCase());
          if (entry) {
            log.debug(`[price-cache] HIT for ${symbol} (${(Date.now() - cached.timestamp) / 1000}s old)`);
            // v2.0.869-P4(主神 forget change24h):唔用 change24h——返回 0
            return { price: entry.price, volume24h: entry.volume24h, change24h: 0 };
          }
        }
      }

      if (this.config.exchange === 'binance') {
        let res = await fetch(`${config.binance.futuresRestUrl}/fapi/v1/ticker/24hr?symbol=${symbol.toUpperCase()}`);
        if (!res.ok) {
          res = await fetch(`${config.binance.restUrl}/api/v3/ticker/24hr?symbol=${symbol.toUpperCase()}`);
        }
        if (res.ok) {
          const data = await res.json() as Record<string, string>;
          return {
            price: parseFloat(data['lastPrice'] ?? '0'),
            volume24h: parseFloat(data['quoteVolume'] ?? '0'),
            change24h: 0, // v2.0.869-P4(主神 forget change24h):唔用——返回 0
          };
        }
      } else {
        // Cache miss — fetch fresh metaAndAssetCtxs (single REST call that has ALL prices + volumes)
        const dex0Res = await hlFetch({ type: 'metaAndAssetCtxs' }).catch(() => null);

        // Check DEX 0 first (has dayNtlVlm for bare symbols like BTC, ETH)
        if (dex0Res?.ok && !symbol.includes(':')) {
          const dex0 = await dex0Res.json() as [
            { universe: Array<{ name: string }> },
            Array<{ dayNtlVlm: string; markPx: string; prevDayPx: string }>,
          ];
          // v2.0.870-P67: case-insensitive——'bnb'(細階)要搵到 'BNB'(HL universe 係大寫)
          const idx = dex0[0]?.universe?.findIndex((u: { name: string }) => u.name === symbol.toUpperCase());
          if (idx !== undefined && idx >= 0 && idx < dex0[1]?.length) {
            const ctx = dex0[1][idx]!;
            const price = parseFloat(ctx.markPx) || 0;
            const volume24h = parseFloat(ctx.dayNtlVlm) || 0;
            const prevDay = parseFloat(ctx.prevDayPx) || price;
            const change24h = prevDay > 0 ? ((price - prevDay) / prevDay) * 100 : 0;
            return { price, volume24h, change24h };
          }
        }

        // Colon symbol or not found in DEX 0: candleSnapshot for price + volume
        // v2.0.869-P11(主神 攞錯 data 調查):統一用 candleSnapshot close 價——
        // 同 scanDEX18AssetsInBackground 一致(即市 close ≈ mid)
        if (symbol.includes(':')) {
          const snapRes = await hlFetch({
            type: 'candleSnapshot',
            // candleSnapshot requires FULL coin name (e.g. "xyz:META" not "META")
            req: { coin: symbol, interval: '1d', startTime: Date.now() - 172_800_000, endTime: Date.now() },
          });
          let price = 0;
          let volume = 0;
          if (snapRes.ok) {
            const snapData = await snapRes.json() as Array<Record<string, string>>;
            if (Array.isArray(snapData) && snapData.length > 0) {
              const last = snapData[snapData.length - 1]!;
              price = parseFloat(last['c'] ?? '0');
              for (const c of snapData) {
                const v = parseFloat(c['v'] ?? '0');
                if (!isNaN(v)) volume += v;
              }
              // Convert raw contract volume → USD notional: v * price
              if (volume > 0 && price > 0) volume = volume * price;
            }
          }
          return { price, volume24h: volume, change24h: 0 };
        }
      }
    } catch (err) {
      log.warn(`fetchPriceForSymbol(${symbol}) failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { price: 0, volume24h: 0, change24h: 0 };
  }

  /**
   * v2.0.106: Select the best adaptive noise filter profile for an asset
   * based on its real market characteristics (volatility, liquidity, volume).
   *
   * Market Agent is the AUTHORITY on filter profile selection — it has
   * access to market data (price, volume, 24h change) and can make an
   * informed judgment about which smoothing profile fits each asset.
   *
   * The selected profile determines:
   *   - EMA alpha range (smoothing aggressiveness)
   *   - Sigmoid k range (signal sharpness)
   *   - Conviction gate bounds (entry strictness)
   *   - Trade frequency limits (over-trading prevention)
   *
   * Each asset gets its own independent filter — BTC's filter is tuned
   * differently from xyz:SKHX's because their noise characteristics differ.
   */
  async selectFilterProfile(
    symbol: string,
    marketData?: { price: number; volume24h: number; change24h: number },
  ): Promise<import('../analysis/adaptive-filter.ts').FilterProfileType> {
    // Fetch market data if not provided
    let data = marketData;
    if (!data || data.price <= 0) {
      try {
        data = await this.fetchPriceForSymbol(symbol);
      } catch {
        data = { price: 0, volume24h: 0, change24h: 0 };
      }
    }

    const symLower = symbol.toLowerCase();
    const change24h = Math.abs(data.change24h);
    const volume24h = data.volume24h;

    // ── Step 1: Start with auto-detected profile from symbol naming ──
    let profileType: import('../analysis/adaptive-filter.ts').FilterProfileType;

    if (symLower.startsWith('xyz:')) {
      const asset = symLower.slice(4);
      if (/^(eur|gbp|jpy|aud|cad|chf|nzd|usd)/.test(asset) ||
          /^(eurusd|gbpusd|usdjpy|audusd|usdcad|nzdusd|usdchf)/.test(asset) ||
          /^(sp500|spx|nasdaq|ndx|ni225|nikkei|dax|ftse|hsi|spx500|nas100|ger30|uk100)/.test(asset)) {
        profileType = 'forex_index';
      } else if (/^(xau|gold|silver|xag|oil|wti|brent|copper|natgas|gas)/.test(asset)) {
        profileType = 'commodity';
      } else {
        profileType = 'dex_perp';
      }
    } else if (/^(btc|eth|sol|bnb)$/.test(symLower)) {
      profileType = 'high_vol_crypto';
    } else if (/^(doge|shib|pepe|wif|bonk|floki|meme|pump|wen|bome)/.test(symLower)) {
      profileType = 'high_vol_alt';
    } else if (/^(usdt|usdc|dai|busd|tusd|frax)/.test(symLower)) {
      profileType = 'low_vol_crypto';
    } else {
      profileType = 'high_vol_crypto';
    }

    // ── Step 2: Refine based on real market data ──
    // v2.0.869-P4(主神 forget change24h):change24h 數據唔可靠(btc 0%——
    // 但係 HL API 有值——系統攞唔到)——移除 change24h 影響——
    // 淨係用 volume(有數據支持——低 volume = 更嚴格)
    // 低 volume 資產——更嚴格過濾(薄訂單簿——更多噪音)
    if (volume24h > 0 && volume24h < 1_000_000 && profileType !== 'high_vol_alt') {
      profileType = 'high_vol_alt';
    } else if (volume24h > 0 && volume24h < 10_000_000 && profileType === 'low_vol_crypto') {
      // 唔夠 volume——唔放寬入場
      profileType = 'high_vol_crypto';
    }

    log.info(`Market Agent filter judgment: ${symbol} → ${profileType}`, {
      volume24h: `$${(volume24h / 1_000_000).toFixed(2)}M`,
    });

    return profileType;
  }

  /**
   * v2.0.66: Batch fetch prices for multiple symbols in a single call.
   *
   * DEX 0 symbols (BTC, ETH, etc.) are all fetched from a single
   * `metaAndAssetCtxs` REST call (which returns ALL DEX 0 prices at once).
   * Colon symbols (xyz:SKHX, xyz:MU) are fetched via `l2Book` in parallel.
   *
   * This reduces HL API calls from N×3 (per-symbol metaAndAssetCtxs + l2Book
   * + candleSnapshot) to 1 (metaAndAssetCtxs) + M (l2Book for M colon symbols).
   * At 3 symbols (2 DEX 0 + 1 colon), this saves ~5 API calls per cycle.
   *
   * @param symbols Array of symbols to fetch prices for
   * @returns Map of symbol → { price, volume24h, change24h }
   */
  async fetchPricesForSymbols(symbols: string[]): Promise<Map<string, { price: number; volume24h: number; change24h: number }>> {
    const result = new Map<string, { price: number; volume24h: number; change24h: number }>();

    if (symbols.length === 0) return result;

    // v2.0.79: Update lastFetchTime on successful fetch so SystemGuard's
    // data_freshness check doesn't block cycles. Previously lastFetchTime
    // was only updated by fetchTopPairs(), not by this method — so REST
    // polling could succeed but lastFetchTime stayed stale forever.
    let fetchedAny = false;

    // Split into DEX 0 (bare) and colon symbols
    const dex0Symbols = symbols.filter(s => !s.includes(':'));
    const colonSymbols = symbols.filter(s => s.includes(':'));

    // ── DEX 0: single metaAndAssetCtxs call gets ALL prices ──
    if (dex0Symbols.length > 0 && this.config.exchange !== 'binance') {
      // Check cache first
      const cached = MarketAgent.dex0CtxsCache;
      if (cached && Date.now() - cached.timestamp < MarketAgent.DEX0_CACHE_TTL) {
        for (const sym of dex0Symbols) {
          const entry = cached.data.find(e => e.name === sym.toUpperCase());
          if (entry) {
            result.set(sym, { price: entry.price, volume24h: entry.volume24h, change24h: entry.change24h });
            fetchedAny = true;
          }
        }
      }

      // If any DEX 0 symbols missed the cache, fetch fresh metaAndAssetCtxs
      const missing = dex0Symbols.filter(s => !result.has(s));
      if (missing.length > 0) {
        try {
          // v2.0.XX: Use global rate limiter
          const res = await hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
          });
          if (res.ok) {
            const [meta, ctxs] = await res.json() as [
              { universe: Array<{ name: string }> },
              Array<{ dayNtlVlm: string; markPx: string; midPx: string; prevDayPx: string }>,
            ];
            // Update cache
            const newEntries: Array<{ name: string; price: number; volume24h: number; change24h: number }> = [];
            for (let i = 0; i < meta.universe.length && i < ctxs.length; i++) {
              const name = meta.universe[i]!.name;
              const ctx = ctxs[i]!;
              const price = parseFloat(ctx.markPx) || parseFloat(ctx.midPx) || 0;
              const volume24h = parseFloat(ctx.dayNtlVlm) || 0;
              const prevDay = parseFloat(ctx.prevDayPx) || price;
              const change24h = prevDay > 0 ? ((price - prevDay) / prevDay) * 100 : 0;
              newEntries.push({ name, price, volume24h, change24h });
            }
            MarketAgent.dex0CtxsCache = { timestamp: Date.now(), data: newEntries };

            // Fill in missing symbols from fresh data
            for (const sym of missing) {
              const entry = newEntries.find(e => e.name === sym.toUpperCase());
              if (entry) {
                result.set(sym, { price: entry.price, volume24h: entry.volume24h, change24h: entry.change24h });
                fetchedAny = true;
              }
            }
          }
        } catch (err) {
          log.warn(`[fetchPricesForSymbols] DEX 0 batch fetch failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // ── Colon symbols: parallel candleSnapshot fetch (close price) ──
    // v2.0.869-P11(主神 攞錯 data 調查):統一用 candleSnapshot close 價——
    // 同 scanDEX18AssetsInBackground 一致(即市 close ≈ mid)。之前用 l2Book
    // best bid(買方出價)≠ HL mark/mid 價——攞錯價 → PnL 計錯 → 正負號反轉。
    if (colonSymbols.length > 0) {
      const colonResults = await Promise.allSettled(
        colonSymbols.map(async (sym) => {
          // v2.0.XX: Use global rate limiter
          const res = await hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'candleSnapshot',
              req: { coin: sym, interval: '1d', startTime: Date.now() - 172_800_000, endTime: Date.now() },
            }),
          });
          if (!res.ok) return { symbol: sym, price: 0, volume24h: 0, change24h: 0 };
          const snapData = await res.json() as Array<Record<string, string>>;
          const last = Array.isArray(snapData) && snapData.length > 0 ? snapData[snapData.length - 1]! : null;
          const price = last ? parseFloat(last['c'] ?? '0') : 0;
          return { symbol: sym, price, volume24h: 0, change24h: 0 };
        })
      );
      for (const r of colonResults) {
        if (r.status === 'fulfilled' && r.value.price > 0) {
          result.set(r.value.symbol, { price: r.value.price, volume24h: r.value.volume24h, change24h: r.value.change24h });
          fetchedAny = true;
        }
      }
    }

    // v2.0.79: Update lastFetchTime so SystemGuard data_freshness check passes
    if (fetchedAny) {
      this.lastFetchTime = Date.now();
    }
    return result;
  }

  /**
   * Get a market description string for agent context.
   */
  getMarketDescription(): string {
    const pair = this.topPairs.find(p => p.symbol === this.config.selectedSymbol);
    const lines: string[] = [
      `=== Market Agent Config ===`,
      `Exchange: ${this.config.exchange.toUpperCase()}`,
      `Trade Mode: ${this.config.tradeMode.toUpperCase()}`,
      `Selected Symbol: ${this.config.selectedSymbol || '(none)'}`,
    ];

    if (this.config.exchange === 'hyperliquid') {
      lines.push(`Asset Filter: ${this.config.hyperliquidAssetType ?? 'crypto_perps'}`);
    }

    // v2.0.822+: Inject risk profile so all agents see the account's risk setting.
    // Meta-Agent uses this to calibrate conviction + position sizing.
    const rp = this.config.riskProfile ?? 'moderate';
    const rpLabel = rp === 'aggressive' ? 'AGGRESSIVE (higher conviction tolerance, larger size)'
      : rp === 'conservative' ? 'CONSERVATIVE (dampened conviction, smaller size, stricter gates)'
      : 'MODERATE (baseline live consensus)';
    lines.push(`Risk Profile: ${rpLabel}`);

    if (pair) {
      lines.push(
        `24h Volume: $${(pair.volume24h / 1_000_000).toFixed(2)}M`,
        `Price: $${pair.price.toFixed(2)}`,
        `24h Change: ${pair.priceChangePercent >= 0 ? '+' : ''}${pair.priceChangePercent.toFixed(2)}%`,
      );
    }

    // v2.0.122: Include direction restrictions so agents know which directions
    // are blocked. Agents should not waste a BUY/SELL output on a blocked direction.
    const restrictions = this.config.directionRestrictions;
    if (restrictions && Object.keys(restrictions).length > 0) {
      const restrictionLines = Object.entries(restrictions)
        .map(([sym, dir]) => `${sym}: ${dir.toUpperCase()} only`);
      lines.push(`Direction Restrictions: ${restrictionLines.join(', ')}`);
    }

    lines.push(`---`);
    return lines.join('\n');
  }

  /**
   * Get serializable state for API push.
   */
  getState(): {
    config: MarketAgentConfig;
    topPairs: TopVolumePair[];
    pairsReady: boolean;
  } {
    return {
      config: { ...this.config },
      topPairs: this.topPairs.slice(0, 30),
      pairsReady: this.topPairs.length > 0 && this.topPairs.some(p => p.volume24h > 0),
    };
  }
}
