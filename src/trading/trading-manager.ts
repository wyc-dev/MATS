// ─── Real Trading Manager ───
// Orchestrates paper trading and Hyperliquid real engine.
// Provides a unified interface for the HACP system to execute trades.

import { createLogger } from '../observability/logger.ts';
import { config } from '../config/index.ts';
import { PortfolioTracker, normalizeSymbol } from './portfolio.ts';
import { RiskEngine } from '../risk/engine.ts';
import { PaperTradingEngine } from './paper-engine.ts';
import { HyperliquidEngine } from './hyperliquid-engine.ts';
import { PAUSED_BEFORE_ORDER, computeSLTP, safeLeverage, setFirstStops } from './position-utils.ts';
import { AsyncMutex } from '../utils/concurrency.ts';
import type { RealMoneyGuard } from './real-money-guard.ts';
import { getATR, computeATRSLTP, getMomentum } from '../analysis/atr.ts';
import { computeSmartSLTP, fetchCandleHighLow } from '../analysis/smart-sltp.ts';
import { getOptionsDataManager } from '../analysis/options-data.ts';
import { estimateStopSlippageBps } from './execution-tracker.ts';
import { getMfeCalibration } from '../analysis/mfe-calibrator.ts';
import type {
  TradeMode,
  ExchangeType,
  TradingDecision,
  Order,
  OrderSide,
  Position,
  ExchangeAccountInfo,
  RealTradingEngine,
  EntryFeatures,
  TradeRecord,
  ExchangeClosing,
} from '../types/index.ts';

const log = createLogger({ phase: 'real-trading' });

interface RealTradeAnswer {
  success: boolean;
  orderId?: string;
  error?: string;
  paperReports?: any[];
}

export interface TradingManagerConfig {
  tradeMode: TradeMode;
  exchange: ExchangeType;
  hyperliquidWalletAddress: string;
  hyperliquidPrivateKey: string;
}

const differs = (a: number, b: number): boolean => Math.abs(a - b) > Math.abs(b) * 1e-6;

/** A trade that is gone from the exchange ends after this time also when the history does not tell how. */
const NO_HISTORY_MS = 3_600_000;

/** So long MATS stays out of a market where its stop was refused: each new try would cost the fees again. */
const NO_STOP_PAUSE_MS = 24 * 3_600_000;

/** The widest stop the AI team's trades may get (`computeSmartSLTP` ends there). */
const WIDEST_STOP = 0.05;

export class TradingManager {
  /** P81: per-symbol MAE p95 provider（PAEL 分佈——SL floor 校準）。
   *  Injected by index.ts。冷啟動 null → no-op。 */
  private maeMfeP95Provider: ((symbol: string) => number | null) | null = null;
  setMaeMfeP95Provider(fn: (symbol: string) => number | null): void {
    this.maeMfeP95Provider = fn;
  }
  private config: TradingManagerConfig;
  private paperEngine: PaperTradingEngine;
  private portfolio: PortfolioTracker;
  private riskEngine: RiskEngine;
  private hyperliquidEngine: HyperliquidEngine | null = null;
  /** v2.0.XX: Max portion of TOTAL equity for all positions combined (10%-100%).
   *  Synced from MarketAgent config via setMaxPortionPct(). Checked BEFORE
   *  placing real orders so we don't send a trade to HL that exceeds the cap.
   *  v2.0.131: Uses TOTAL equity (not free balance) — free balance is reduced
   *  by existing position margin, so comparing against free balance blocks
   *  all new trades when an existing position uses most of the margin.
   *  v2.0.131: Clamp raised from 50% to 100% to allow users to set higher
   *  when they have existing positions using most of the margin. */
  private maxPortionPct = 0.20;
  private realMoneyGuard: RealMoneyGuard | null = null;
  /** One real order at a time: they share the same money and the same limit. */
  private readonly oneOrder = new AsyncMutex();
  /** Trades that are gone from the exchange while the history does not tell how, and since when. */
  private readonly goneSince = new Map<string, number>();
  /** Markets where the exchange refused the stop, and until when they are left alone. */
  private readonly noStopUntil = new Map<string, number>();
  /** Open trades on the account that MATS did not open. */
  private usersTrades: ReadonlyArray<{ symbol: string; side: Position['side'] }> = [];
  /** v2.0.857: Backend account risk profile — only 'moderate' used (aggressive/
   *  conservative removed). Field kept for backward compat; always moderate. */
  private riskProfile: 'aggressive' | 'moderate' | 'conservative' = 'moderate';
  /** v2.0.66: Per-symbol debounce lock — prevents duplicate SL/TP placement
   *  when multiple code paths (syncSLTP, hacp adjustPositions, per-symbol
   *  consensus) all call adjustPosition() within the same cycle. */
  private lastSLTPPlacement: Map<string, { sl?: number; tp?: number; ts: number }> = new Map();
  private readonly SLTP_DEBOUNCE_MS = 10_000;
  /** v2.0.852 (fix #C): SL/TP values that failed to place on HL and were
   *  rolled back from the local mirror. syncSLTP() retries them each cycle so
   *  a transient HL failure does not permanently desync UI/cache vs exchange. */
  private pendingSLTPRetry: Map<string, { sl?: number; tp?: number }> = new Map();

  constructor(
    config: TradingManagerConfig,
    portfolio: PortfolioTracker,
    riskEngine: RiskEngine,
    paperEngine: PaperTradingEngine,
  ) {
    this.config = config;
    this.portfolio = portfolio;
    this.riskEngine = riskEngine;
    this.paperEngine = paperEngine;

    // Initialize Hyperliquid engine if keys are provided
    if (config.hyperliquidWalletAddress && config.hyperliquidPrivateKey) {
      this.hyperliquidEngine = new HyperliquidEngine(
        config.hyperliquidWalletAddress,
        config.hyperliquidPrivateKey,
      );
    }

    log.info('Real Trading Manager initialized', {
      tradeMode: config.tradeMode,
      exchange: config.exchange,
      hyperliquidReady: !!this.hyperliquidEngine,
    });
  }

  /** Get the active engine based on current config */
  private getActiveEngine(): RealTradingEngine | null {
    if (this.config.tradeMode === 'paper') return null;
    return this.hyperliquidEngine;
  }

  /** Get the engine for a specific exchange (for data fetching regardless of trade mode) */
  getEngineForExchange(exchange: ExchangeType): RealTradingEngine | null {
    return this.hyperliquidEngine;
  }

  // ── Config Management ──

  /**
   * Ensure the Hyperliquid real engine is initialized when switching to real mode.
   * If the engine was not created at startup (e.g. wallet keys were added to .env
   * after startup, or the user switched to real mode via UI), this method creates
   * it on demand using the stored wallet address + private key.
   *
   * Returns true if the engine is ready (or already was), false if keys are missing.
   */
  ensureHyperliquidEngine(): boolean {
    if (this.hyperliquidEngine) return true;

    const wallet = this.config.hyperliquidWalletAddress;
    const privKey = this.config.hyperliquidPrivateKey;

    if (!wallet || !privKey || wallet.length === 0 || privKey.length === 0) {
      log.warn('Cannot initialize Hyperliquid engine: wallet address or private key is empty. Set HYPERLIQUID_WALLET_ADDRESS + HYPERLIQUID_PRIVATE_KEY in .env');
      return false;
    }

    this.hyperliquidEngine = new HyperliquidEngine(wallet, privKey);
    log.info('✓ Hyperliquid real engine initialized on demand', {
      wallet: `${wallet.slice(0, 6)}...${wallet.slice(-4)}`,
    });
    return true;
  }

  getHyperliquidAccount(): { walletAddress: string; privateKey: string } {
    return {
      walletAddress: this.config.hyperliquidWalletAddress.trim(),
      privateKey: this.config.hyperliquidPrivateKey.trim(),
    };
  }

  /** Use another account (or none) without a restart. While real trading is on, only a new key for the same account. */
  setHyperliquidAccount(walletAddress: string, privateKey: string): void {
    const same = walletAddress.toLowerCase() === this.config.hyperliquidWalletAddress.trim().toLowerCase();
    if (this.config.tradeMode === 'real' && !same) throw new Error('Cannot change the account while real trading is on');
    this.config = { ...this.config, hyperliquidWalletAddress: walletAddress, hyperliquidPrivateKey: privateKey };
    this.hyperliquidEngine = walletAddress && privateKey ? new HyperliquidEngine(walletAddress, privateKey) : null;
  }

  /** Runs when no order is on its way, and none is sent meanwhile. */
  betweenOrders<T>(work: () => T): Promise<T> {
    return this.oneOrder.runExclusive(async () => work());
  }

  /** Real trades that MATS opened and still looks after. */
  hasRealTrades(): boolean {
    return this.portfolio.getRealPositions().length > 0;
  }

  setRealMoneyGuard(guard: RealMoneyGuard): void {
    this.realMoneyGuard = guard;
  }

  setTradeMode(mode: TradeMode): void {
    this.config.tradeMode = mode;
    log.info(`Trade mode set to: ${mode}`);

    // When switching to real mode, ensure the exchange engine is initialized.
    // The engine may not have been created at startup if .env keys were empty
    // at that time, or if the user is switching via the UI.
    if (mode === 'real' && this.config.exchange === 'hyperliquid') {
      this.ensureHyperliquidEngine();
    }
  }

  setExchange(exchange: ExchangeType): void {
    this.config.exchange = exchange;
    log.info(`Exchange set to: ${exchange}`);
  }

  getTradeMode(): TradeMode {
    return this.config.tradeMode;
  }

  getExchange(): ExchangeType {
    return this.config.exchange;
  }

  /** v2.0.XX: Set max portion of balance for all positions combined.
   *  Checked BEFORE placing real orders on HL. */
  setMaxPortionPct(pct: number): void {
    this.maxPortionPct = Math.max(0.10, Math.min(1.00, pct));
  }

  /** v2.0.857: Set backend risk profile — DEPRECATED. aggressive/conservative
   *  removed; accepted for backward compat but coerced to moderate (no-op). */
  setRiskProfile(profile: 'aggressive' | 'moderate' | 'conservative'): void {
    if (profile !== 'moderate') {
      log.warn(`[trading-manager] riskProfile=${profile} deprecated (v2.0.857) — coerced to moderate`);
    }
    this.riskProfile = 'moderate';
  }

  // ── Balance & Positions ──

  /** The real account, or null when Hyperliquid gave no usable answer. */
  private async getRealBalance(): Promise<ExchangeAccountInfo | null> {
    if (!this.hyperliquidEngine) return null;
    try {
      const balance = await this.hyperliquidEngine.getBalance();
      return Number.isFinite(balance.total) ? balance : null;
    } catch (err) {
      log.error(`Failed to read the real balance: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * Get account balance: the REAL HL account in real mode (throws when it
   * cannot be read), the practice portfolio in paper mode.
   *
   * ═══ 前文後理 (data provenance) ═══
   * - Real mode: returns the REAL Hyperliquid account (total = accountValue
   *   incl. unrealized PnL, free = withdrawable). This is the "Genuine
   *   Balance".
   * - Paper mode: returns the PAPER (simulated) portfolio numbers. These are
   *   NOT real money.
   * - The two are completely independent: real positions never touch paper
   *   balance/equity; paper trades never touch the HL account.
   */
  async getBalance(): Promise<ExchangeAccountInfo> {
    if (this.config.tradeMode === 'real') {
      const real = await this.getRealBalance();
      // Practice money must never be shown, or used, as if it were real money.
      if (!real) throw new Error('The real account balance could not be read');
      return real;
    }

    const p = this.portfolio.getPortfolio();
    return {
      free: p.balance,
      locked: 0,
      total: p.totalEquity,
      unrealizedPnl: p.totalPnl,
      marginUsed: 0,
    };
  }

  /**
   * Get the user's most recent N fills from the active exchange (v2.0.19).
   * Only HyperliquidEngine supports this; returns [] for paper mode.
   * Used to sync the UI Trade Records panel with the real exchange.
   */
  async getRecentFills(limit = 5): Promise<Array<{
    symbol: string;
    side: 'buy' | 'sell';
    price: number;
    size: number;
    timestamp: number;
    closedPnl: number;
    fee: number;
    dir: string;
  }>> {
    const engine = this.getActiveEngine();
    if (engine instanceof HyperliquidEngine) {
      try {
        return await engine.getRecentFills(limit);
      } catch (err) {
        log.warn(`getRecentFills failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return [];
  }

  /**
   * Who opened this trade? What the user opened on Hyperliquid's own page (or with another program) belongs to the
   * user: MATS does not close it, gives it no stop, and opens nothing in the same market.
   */
  private isOurs(position: Position): boolean {
    const known = this.portfolio.getPosition(normalizeSymbol(position.symbol));
    const ours = known?.agentId === 'hyperliquid-real';
    if (ours && known.side === position.side && !differs(known.averageEntryPrice, position.averageEntryPrice)) return true;
    return position.openedByMats ?? ours;
  }

  /** The trades of MATS that are open on Hyperliquid. Throws when Hyperliquid does not answer. */
  private async openTrades(engine: RealTradingEngine): Promise<Position[]> {
    const all = await engine.getPositions();
    const ours = all.filter((p) => this.isOurs(p));
    this.usersTrades = all.filter((p) => !ours.includes(p)).map(({ symbol, side }) => ({ symbol: normalizeSymbol(symbol), side }));
    return ours;
  }

  private async isUsersTrade(engine: RealTradingEngine, symbol: string): Promise<boolean> {
    const open = await engine.positionIn(symbol);
    return open !== null && !this.isOurs(open);
  }

  /** What is open in a market into which MATS wants to go. A trade that ended a moment ago can stay in the list for some seconds. */
  private async stillOpenIn(engine: RealTradingEngine, symbol: string): Promise<Position | null> {
    let open = await engine.positionIn(symbol);
    for (let i = 0; open && i < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      open = await engine.positionIn(symbol);
    }
    return open;
  }

  /**
   * Books a real trade that is gone from the exchange: its stop, its target or the user closed it there.
   * Null while its sale is not in the history yet (that can take a few seconds): then the next round looks again.
   */
  async bookEnded(engine: RealTradingEngine, pos: Position): Promise<TradeRecord | null> {
    const closing = await engine.closingOf(pos, pos.openedAt);
    const since = this.goneSince.get(pos.symbol) ?? Date.now();
    if (!closing && Date.now() - since < NO_HISTORY_MS) {
      this.goneSince.set(pos.symbol, since);
      log.warn(`⚠️ ${pos.symbol} is not among the open positions, but no closing fill was found — looking again next round`);
      return null;
    }
    this.goneSince.delete(pos.symbol);
    log.info(`📉 Exchange position closed on HL: ${pos.symbol} @ ${closing?.price ?? 'unknown price'} — closing local mirror`);
    return this.portfolio.closeExchangePosition(pos.symbol, closing?.price ?? pos.currentPrice, closing, closing && (await engine.whyClosed(closing)));
  }

  /** Trades the user opened, as seen the last time MATS looked. */
  getUsersTrades(): ReadonlyArray<{ symbol: string; side: Position['side'] }> {
    return this.usersTrades;
  }

  /** The trades of MATS that are open on Hyperliquid, also while practice money is used. */
  async getRealTrades(): Promise<Position[]> {
    return this.hyperliquidEngine ? this.openTrades(this.hyperliquidEngine) : [];
  }

  /**
   * Get positions from the active exchange.
   * Falls back to paper portfolio if in paper mode.
   */
  async getPositions(): Promise<Position[]> {
    const engine = this.getActiveEngine();
    if (engine) {
      try {
        return await this.openTrades(engine);
      } catch (err) {
        // Never the practice trades instead: they would be shown, and imported, as real ones.
        log.error(`Failed to get positions from ${engine.name}: ${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
    }

    // Fallback to paper portfolio
    return Array.from(this.portfolio.getPortfolio().positions.values());
  }

  // ── Order Execution ──

  /** Stop and target from the market's own levels, seen from the price the order really got. */
  async smartStops(
    decision: TradingDecision,
    actualEntryPrice: number,
    actualLeverage: number,
    entryData?: EntryFeatures,
  ): Promise<{ sl: number; tp: number }> {
    // v2.0.832: SMART SL/TP — priority: S/R zones → 50-candle 頂底 → ATR floor → config.
    // SL = below nearest support (or candle low), TP = at nearest resistance (or candle high).
    // ATR only ensures SL ≥ 1.5×ATR (prevents noise stop-out); TP is at least twice as far as SL.
    const srSupport = (decision as any).srSupport as number | null | undefined;
    const srResistance = (decision as any).srResistance as number | null | undefined;
    const srSupportStrength = (decision as any).srSupportStrength as 'strong' | 'moderate' | 'weak' | null | undefined;
    const srResistanceStrength = (decision as any).srResistanceStrength as 'strong' | 'moderate' | 'weak' | null | undefined;
    const slPctDefault = 0.015; // 1.5% default
    const tpPctDefault = 0.03;  // 3% default

    // v2.0.832: Fetch 50-candle high/low for SL/TP (non-blocking, fail-open)
    let candleHigh: number | null = null;
    let candleLow: number | null = null;
    try {
      const hl = await fetchCandleHighLow(decision.symbol, 50);
      candleHigh = hl.high;
      candleLow = hl.low;
    } catch { /* non-critical — fall back to S/R or ATR */ }

    // v2.0.832: Fetch ATR for SL floor (non-blocking, fail-open)
    let atrForSmartSLTP = 0;
    try {
      atrForSmartSLTP = await getATR(decision.symbol);
    } catch { /* non-critical — SL floor falls back to 0.5% */ }

    // v2.0.852: Fetch MFE calibration (data-driven TP target/cap + SL
    // floor) from candle-derived price-extension distributions. Cached
    // 15 min per symbol; fail-open → null falls back to default SL/TP.
    let mfeCal: import('../analysis/mfe-calibrator.ts').MfeCalibrationResult | null = null;
    try {
      mfeCal = await getMfeCalibration(decision.symbol);
    } catch { /* non-critical — MFE calibration falls back to defaults */ }

    // v2.0.849: Fetch short-term momentum for momentum-adaptive SL
    // (v2.0.207 #C: SL ≥ 2.5×adverseMomentum). Non-blocking, fail-open.
    // getMomentum is the same 1h-candle data source as getATR so the
    // momentum is consistent with the ATR floor. Previously this widening
    // only lived in the DEAD computeATRSLTP — now wired into the live path.
    //
    // v2.0.849-fix: getMomentum returns SIGNED momentum (positive = rising,
    // negative = falling). computeSmartSLTP expects adverseMomentum = a
    // NON-NEGATIVE magnitude of the move AGAINST this position. We must
    // convert per-side here, exactly like computeATRSLTP does internally:
    //   BUY  adverse = max(0, -momentum)  (a rising market is FAVOURABLE)
    //   SELL adverse = max(0, +momentum)  (a falling market is FAVOURABLE)
    // Otherwise BUY trades lost their down-move protection entirely (the
    // sign flip zeroed it) and got spurious widening on favourable up-moves.
    let signedMomentum = 0;
    try {
      signedMomentum = await getMomentum(decision.symbol, 5);
    } catch { /* non-critical — no momentum floor */ }
    const adverseMomentum = (decision.action === 'buy')
      ? Math.max(0, -signedMomentum)
      : Math.max(0, signedMomentum);

    // v2.0.849: OLR P(win) confidence for confidence-scaled SL (v2.0.231).
    // High confidence (>0.8) → wider SL to avoid premature stops; low (<0.5)
    // → tighter SL. The TRUE entry-time P(win) flows through `entryData`
    // (EntryFeatures.olrPWin), NOT on the decision object — reading it from
    // decision.olrPWin would always be undefined, silently disabling this
    // protection. Fall back to decision.entryOlrPWin only if entryData is
    // absent (older callers).
    const entryOlrConfidence = entryData?.olrPWin
      ?? (decision as unknown as Record<string, unknown>)['olrPWin'] as number | undefined
      ?? (decision as unknown as Record<string, unknown>)['entryOlrPWin'] as number | undefined;

    // v2.0.832: Compute smart SL/TP
    // v2.0.849: Pass adverseMomentum + olrConfidence for momentum-adaptive
    //           + execution-lens + confidence SL widening
    // v2.0.852: Pass MFE calibration (data-driven TP target/cap + SL floor).
    const smartSLTP = computeSmartSLTP({
      entryPrice: actualEntryPrice,
      side: decision.action as 'buy' | 'sell',
      srSupport: srSupport ?? null,
      srResistance: srResistance ?? null,
      srSupportStrength: srSupportStrength ?? null,
      srResistanceStrength: srResistanceStrength ?? null,
      candleHigh,
      candleLow,
      atr: atrForSmartSLTP,
      stopLossPct: decision.stopLossPct ?? slPctDefault,
      takeProfitPct: decision.takeProfitPct ?? tpPctDefault,
      riskProfile: this.riskProfile,
      // P21-B: P21-C 實測 stop-slip → SL 地板(冷啟動 null → undefined → no-op)
      stopSlippageBps: estimateStopSlippageBps(decision.symbol, decision.action as 'buy' | 'sell') ?? undefined,
      adverseMomentum,
      olrConfidence: entryOlrConfidence,
      // v2.0.852: Pass the ACTUAL fill leverage so computeSmartSLTP can
      // widen the SL floor on high-leverage positions (prevents normal
      // volatility from stopping out a 10x position at a 0.81% structural
      // SL — the SILVER SELL defect).
      leverage: actualLeverage,
      // v2.0.852: MFE calibration (fail-open — null falls back to defaults).
      // Cached 15 min per symbol so it does not re-fetch every trade.
      mfeCalibration: mfeCal ?? undefined,
      // v2.0.870-P65-attack(E1 盈利提升): OPEX 期間 SL 加闊 ×1.5(widen-only)
      eventRisk: getOptionsDataManager().getOptionsContext(decision.symbol).eventRisk,
      // P81: per-symbol MAE p95 floor（widen-only——只加闊唔收窄）
      maeMfeP95: this.maeMfeP95Provider?.(decision.symbol) ?? undefined,
    });
    return smartSLTP;
  }

  /**
   * Execute a trading decision through the active engine or paper trading.
   *
   * v2.0.127: In real mode, the paper engine mirror is called with
   * forceMirror=true to bypass canTrade() drawdown/daily-loss guards.
   * The real trade already executed on HL — the mirror must not be blocked
   * by paper portfolio guards. Previously, a 21.74% paper drawdown blocked
   * the mirror, causing positions to exist on HL but not in the local
   * portfolio (UI showed "No Open Positions").
   *
   * v2.0.131: The cumulative margin check uses TOTAL equity (exBal.total),
   * not free balance (exBal.free). Free balance is reduced by existing
   * position margin, so comparing total margin against free balance * maxPortion
   * blocks all new trades when an existing position uses most of the margin.
   *
   * Gate stack (in order):
   *   1. Symbol overlap guard (no duplicate positions)
   *   2. Price check (> 0)
   *   3. HL minimum notional floor ($10)
   *   4. Cumulative margin check (total margin vs maxPortion * total equity)
   *   5. HL engine.placeOrder() (actual exchange order)
   *   6. Paper engine mirror (forceMirror=true, bypasses canTrade)
   *   7. Post-trade sync (fetch actual fill price + leverage from HL)
   *   8. SL/TP placement (using actual fill price, not decision price)
   */
  async executeDecision(
    decision: TradingDecision,
    entryData?: EntryFeatures,
    /** Asked right before the order is sent. */
    stillWanted: () => boolean = () => true,
  ): Promise<RealTradeAnswer> {
    return this.oneOrder.runExclusive(() => this.executeDecisionAlone(decision, stillWanted, entryData));
  }

  private async executeDecisionAlone(decision: TradingDecision, stillWanted: () => boolean, entryData?: EntryFeatures): Promise<RealTradeAnswer> {
    const engine = this.getActiveEngine();

    if (engine) {
      // Real trading mode
      if (decision.action === 'hold') {
        log.info('HOLD — no real trade executed.');
        return { success: true };
      }

      // v2.0.78: Symbol overlap guard (defence-in-depth).
      // index.ts has its own guard, but if the symbol normalization mismatches
      // or a different code path reaches here, we must NOT open a duplicate
      // position on the same symbol. HL would increase the position size,
      // effectively doubling the exposure without the system knowing.
      const sym = normalizeSymbol(decision.symbol);
      if (this.portfolio.hasPosition(sym)) {
        const existing = this.portfolio.getPosition(sym);
        if (existing && existing.side === decision.action) {
          log.warn(`🚫 Real engine symbol-guard: ${sym.toUpperCase()} already has ${existing.side.toUpperCase()} position. Blocking duplicate ${decision.action.toUpperCase()} trade.`);
          return { success: false, error: `Symbol overlap: ${sym} already positioned (${existing.side}).` };
        }
      }

      const price = decision.entryPrice ?? 0;
      // v2.0.854: Guard against NaN/Infinity — the old `price <= 0` check is
      // insufficient because `NaN <= 0` is `false`, so a NaN entryPrice (from
      // corrupt market data) slipped through, produced quantity = positionSize/NaN
      // = NaN, and reached the exchange as a garbage order. Number.isFinite is
      // the correct guard (rejects NaN, ±Infinity, and 0/negative together).
      if (!Number.isFinite(price) || price <= 0) {
        return { success: false, error: 'No valid price available for real trade' };
      }

      // The size is a share of the REAL account. `portfolio.getEquity()` is the
      // practice account (1,000 dollars at first): sizing from it made "10 %" mean
      // 100 dollars whatever the user really has.
      const equity = (await this.getRealBalance())?.total;
      if (equity === undefined) {
        return { success: false, error: 'Could not read the real account balance — no order was sent' };
      }
      // One market holds one position: an order would be added to what is open there, or close it.
      try {
        const open = await this.stillOpenIn(engine, sym);
        if (open) {
          return {
            success: false,
            error: this.isOurs(open)
              ? `${decision.symbol} is still open on Hyperliquid — no second order was sent`
              : `[own-trade] ${decision.symbol}: you have a trade of your own here, MATS leaves this market alone`,
          };
        }
      } catch (err) {
        return { success: false, error: `Could not read the open trades — no order was sent (${err instanceof Error ? err.message : String(err)})` };
      }
      if ((this.noStopUntil.get(sym) ?? 0) > Date.now()) {
        return { success: false, error: `[no-stop] ${decision.symbol}: the exchange refused the stop-loss of the last trade, so MATS stays out for a day` };
      }
      // Enough lost: nothing new is opened. What is already open may still be closed.
      if (this.realMoneyGuard && !this.portfolio.hasPosition(sym)) {
        const stop = await this.realMoneyGuard.check(this.config.hyperliquidWalletAddress, equity);
        if (stop) {
          log.warn(`⛔ No new real trade in ${decision.symbol}: ${stop}`);
          return { success: false, error: `[loss-limit] ${stop}` };
        }
      }
      const positionSize = decision.positionSizePct * equity;
      let quantity = positionSize / price;

      // v2.0.32: HL minimum notional floor — if position size is below HL's
      // minimum order notional ($10), bump it up to the minimum so the trade
      // can still execute. If balance can't even cover the minimum, stop.
      const HL_MIN_NOTIONAL_USD = 10;
      const notional = quantity * price;
      if (notional < HL_MIN_NOTIONAL_USD && (decision.action === 'buy' || decision.action === 'sell')) {
        if (equity < HL_MIN_NOTIONAL_USD) {
          log.warn(`⛔ Balance $${equity.toFixed(2)} too low for HL minimum notional $${HL_MIN_NOTIONAL_USD} — skipping trade`);
          return { success: false, error: `Insufficient balance for minimum notional ($${equity.toFixed(2)} < $${HL_MIN_NOTIONAL_USD})` };
        }
        quantity = HL_MIN_NOTIONAL_USD / price;
        log.info(`Position notional $${notional.toFixed(2)} below HL min $${HL_MIN_NOTIONAL_USD} — floored to ${quantity.toFixed(6)} ($${HL_MIN_NOTIONAL_USD} notional)`);
      }

      if (quantity <= 0) {
        return { success: false, error: 'Position size too small' };
      }

      // The deposit must last beyond the stop, or Hyperliquid would close the trade first. That, and the
      // market's own limit, can mean less leverage than asked for, and so a larger deposit.
      const stopLossBps = Math.round(Math.max(decision.stopLossPct ?? 0, decision.exact ? 0 : WIDEST_STOP) * 10_000);
      const leverage = (await engine.leverageFor(decision.symbol, decision.leverage ?? 10, stopLossBps).catch(() => null)) ?? decision.leverage ?? 10;

      // v2.0.XX: Cumulative margin check BEFORE sending the order to HL.
      // In real mode, the exchange holds the actual margin — but we check
      // locally first so we don't send an order that exceeds the user's
      // configured max portion. Uses realPositions (actual HL positions)
      // + the new position's margin. Margin = notional / leverage.
      // v2.0.131: Use TOTAL equity (not free balance) for the max portion
      // check. Free balance is reduced by existing position margin, so
      // comparing total margin against free balance * maxPortion blocks
      // all new trades when an existing position uses most of the margin.
      // The correct comparison is: total margin after new trade vs
      // maxPortion * total equity.
      const realPositions = this.portfolio.getRealPositions();
      let totalMarginExposure = 0;
      for (const pos of realPositions) {
        // v2.0.854-ATTACK: safeLeverage guards leverage=0/NaN/negative/>50
        // which would make margin Infinity/NaN and bypass the cap check.
        totalMarginExposure += (pos.quantity * pos.averageEntryPrice) / safeLeverage(pos.leverage);
      }
      const newMargin = (quantity * price) / safeLeverage(leverage);
      const totalMarginAfter = totalMarginExposure + newMargin;
      const checkBalance = equity;
      const maxMargin = checkBalance * this.maxPortionPct;

      if (totalMarginAfter > maxMargin && !decision.exact) {
        const allowedNewMargin = Math.max(0, maxMargin - totalMarginExposure);
        if (allowedNewMargin > 0) {
          // Scale down to fit within limit
          const scaledQty = (allowedNewMargin * leverage) / price;
          if (scaledQty * price >= HL_MIN_NOTIONAL_USD) {
            log.info(`Real position scaled down: ${quantity.toFixed(6)} → ${scaledQty.toFixed(6)} (cumulative margin ${((totalMarginAfter / checkBalance) * 100).toFixed(1)}% > ${(this.maxPortionPct * 100).toFixed(0)}%)`);
            quantity = scaledQty;
          } else {
            const err = `Real cumulative margin $${totalMarginAfter.toFixed(2)} exceeds ${(this.maxPortionPct * 100).toFixed(0)}% of balance $${checkBalance.toFixed(2)}. Scaled order below HL min notional — rejecting.`;
            log.warn(err);
            return { success: false, error: err };
          }
        } else {
          const err = `Real cumulative margin $${totalMarginAfter.toFixed(2)} exceeds ${(this.maxPortionPct * 100).toFixed(0)}% of balance $${checkBalance.toFixed(2)}. Cannot open new position.`;
          log.warn(err);
          return { success: false, error: err };
        }
      }

      const order: Order = {
        id: '' as any,
        symbol: decision.symbol,
        side: decision.action as OrderSide,
        type: 'market',
        quantity,
        price,
        status: 'pending',
        filledQuantity: 0,
        filledPrice: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        agentId: '' as any,
        // v2.0.32: Pass leverage via metadata so placeOrder() can call
        // updateLeverage() on HL before placing the order.
        metadata: { leverage, stopLossBps },
      };

      if (!stillWanted()) return { success: false, error: PAUSED_BEFORE_ORDER };
      const result = await engine.placeOrder(order, stillWanted);

      if (result.success && result.orderId) {
        // What was really bought, at the price it was really bought for.
        const { size: filledSize, price: filledPrice } = result.filled ?? { size: quantity, price };
        log.info(`Real trade executed: ${decision.action.toUpperCase()} ${filledSize} ${decision.symbol} @ ${filledPrice} via ${engine.name}`);

        // v2.0.153: Mirror via importExchangePosition — stores in realPositions
        // WITHOUT deducting margin from paper balance. The old code called
        // paperEngine.executeDecision(decisionWithLev, true) which went through
        // openPosition() → portfolio.balance -= margin + entryFee, permanently
        // contaminating the paper balance on every real trade.
        this.portfolio.importExchangePosition(
          decision.symbol,
          decision.action as 'buy' | 'sell',
          filledSize,
          filledPrice,
          leverage,
          Date.now(),
          entryData,
        );
        // A fixed rule knows its stop already; the AI team's is worked out from the price below.
        const mirror = this.portfolio.getPosition(sym);
        if (mirror && decision.exact) setFirstStops(mirror, computeSLTP(filledPrice, decision.action, decision.stopLossPct, decision.takeProfitPct));

        // v2.0.136: Tag is already set by importExchangePosition (agentId='hyperliquid-real').
        // No need to re-tag here.

        // v2.0.33: PRO ALGO FIRM PATTERN — place SL/TP immediately after fill,
        // using the ACTUAL fill price (not the decision price). Retry on failure.
        // The position must NEVER be left unprotected — if SL/TP placement fails,
        // retry up to 3 times. If still failing, close the position (safety first).

        // Step 1: Fetch the actual fill price from the exchange
        let actualEntryPrice = filledPrice;
        let actualLeverage = leverage;
        let actualOpenedAt = Date.now();
        try {
          const exchangePositions = await engine.getPositions();
          const exPos = exchangePositions.find(
            p => normalizeSymbol(p.symbol) === normalizeSymbol(decision.symbol),
          );
          if (exPos) {
            actualEntryPrice = exPos.averageEntryPrice;
            actualLeverage = exPos.leverage;
            if (exPos.openedAt > 0) actualOpenedAt = exPos.openedAt;

            // Update the mirror with the real fill price + leverage + openedAt
            if (this.portfolio.hasPosition(sym)) {
              this.portfolio.softUpdatePosition(sym, exPos.currentPrice);
              const mirrorPos = this.portfolio.getPosition(sym);
              if (mirrorPos) {
                mirrorPos.averageEntryPrice = exPos.averageEntryPrice;
                mirrorPos.leverage = exPos.leverage;
                if (exPos.openedAt > 0) mirrorPos.openedAt = exPos.openedAt;
                mirrorPos.agentId = 'hyperliquid-real';
                log.info(`Mirror synced to exchange fill: ${decision.symbol} entry=${exPos.averageEntryPrice.toFixed(2)} lev=${exPos.leverage}x openedAt=${new Date(actualOpenedAt).toISOString()}`); // 🕐 UTC ISO
              }
            }
          } else {
            log.warn(`⚠️ Position ${decision.symbol} not found on exchange after fill — SL/TP will use decision price`);
          }
        } catch (syncErr) {
          log.warn(`Post-trade exchange sync failed: ${syncErr instanceof Error ? syncErr.message : String(syncErr)} — SL/TP will use decision price`);
        }

        // v2.0.854: Final sanity guard on the fill price used for SL/TP.
        // exPos.averageEntryPrice could be NaN/0/negative from a corrupt
        // exchange response. If so, fall back to the already-validated
        // decision `price` (which passed the Number.isFinite guard above).
        // Never let a garbage fill price produce a NaN/0 SL/TP that the
        // engine then places on HL — an unprotected/garbage stop is worse
        // than using the decision price.
        if (!Number.isFinite(actualEntryPrice) || actualEntryPrice <= 0) {
          log.warn(`⚠️ Invalid fill entry price ${actualEntryPrice} for ${decision.symbol} — falling back to decision price ${price}`);
          actualEntryPrice = price;
        }
        if (!Number.isFinite(actualLeverage) || actualLeverage <= 0 || actualLeverage > 50) {
          log.warn(`⚠️ Invalid leverage ${actualLeverage} for ${decision.symbol} — falling back to ${leverage}`);
          actualLeverage = leverage;
        }

        // Step 2: Calculate SL/TP from the ACTUAL fill price
        const { sl: slPrice, tp: tpPrice } = decision.exact
          ? computeSLTP(actualEntryPrice, decision.action, decision.stopLossPct, decision.takeProfitPct)
          : await this.smartStops(decision, actualEntryPrice, actualLeverage, entryData);
        const slPctActual = Math.abs(slPrice - actualEntryPrice) / actualEntryPrice;
        const tpPctActual = Math.abs(tpPrice - actualEntryPrice) / actualEntryPrice;
        log.info(`🎯 SL/TP: ${decision.symbol} entry=$${actualEntryPrice.toFixed(2)} SL=$${slPrice.toFixed(2)} (${(slPctActual*100).toFixed(2)}%) TP=$${tpPrice.toFixed(2)} (${(tpPctActual*100).toFixed(2)}%)`);

        // Step 3: Place SL/TP on the exchange with retry logic
        if (engine instanceof HyperliquidEngine) {
          const justOpened = { quantity: filledSize, side: decision.action, averageEntryPrice: actualEntryPrice, currentPrice: actualEntryPrice };
          let sltpSuccess = false;
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              sltpSuccess = await engine.adjustPosition(
                decision.symbol,
                slPrice,
                tpPrice,
                // v2.0.139: pass known fill data so SL/TP can be placed even when HL
                // REST getPositions() lags behind the fresh fill (WS-confirmed but
                // not yet REST-indexed). Prevents the race that left positions
                // unprotected on the open cycle.
                justOpened,
              );
              if (sltpSuccess) {
                log.info(`✅ SL/TP placed on HL (attempt ${attempt}): ${decision.symbol} SL=$${slPrice.toFixed(2)} TP=$${tpPrice.toFixed(2)}`);
                break;
              }
            } catch (sltpErr) {
              log.error(`❌ SL/TP attempt ${attempt} failed: ${sltpErr instanceof Error ? sltpErr.message : String(sltpErr)}`);
            }
            if (attempt < 3) {
              log.warn(`🔄 Retrying SL/TP placement in 1s (attempt ${attempt + 1}/3)...`);
              await new Promise(resolve => setTimeout(resolve, 1000));
            }
          }

          if (!sltpSuccess) {
            // SAFETY: If SL/TP placement fails after 3 retries, close the position.
            // An unprotected position with 10x leverage is too dangerous to leave open.
            log.error(`🚨 SL/TP placement failed after 3 retries — CLOSING POSITION for safety: ${decision.symbol}`);
            const closed = await engine.closePosition(decision.symbol, justOpened).catch((closeErr: unknown) => {
              log.error(`Safety close failed: ${closeErr instanceof Error ? closeErr.message : String(closeErr)}`);
              return false;
            });
            if (closed) {
              log.warn(`🛡️ Safety close executed: ${decision.symbol} — position closed because SL/TP could not be placed`);
              this.noStopUntil.set(sym, Date.now() + NO_STOP_PAUSE_MS);
              const opened = this.portfolio.getPosition(sym);
              if (opened) await this.bookEnded(engine, opened);
              return { success: false, error: `[no-stop] ${decision.symbol}: the exchange refused the stop-loss, so the trade was closed again` };
            }
            log.error(`🚨🚨 SAFETY CLOSE ALSO FAILED: ${decision.symbol} IS OPEN ON HYPERLIQUID WITHOUT A STOP. The next round tries again.`);
          }
        }

        // Step 4: Update the local mirror's SL/TP with the actual fill-based prices
        const mirrorPos = this.portfolio.getPosition(sym);
        if (mirrorPos) {
          setFirstStops(mirrorPos, { sl: slPrice, tp: tpPrice });
          mirrorPos.agentId = 'hyperliquid-real';
          log.info(`Mirror SL/TP set: ${decision.symbol} SL=$${slPrice.toFixed(2)} TP=$${tpPrice.toFixed(2)}`);
        }

        return {
          success: result.success,
          orderId: result.orderId,
        };
      }

      // v2.0.136: Log placeOrder failures. Previously the HL error was
      // returned silently, making it impossible to diagnose why a trade
      // that passed every gate still failed to execute.
      if (!result.success) {
        log.warn(`❌ [real-trading] placeOrder failed for ${decision.action.toUpperCase()} ${decision.symbol} qty=${quantity.toFixed(6)} @ $${price.toFixed(2)}: ${result.error ?? 'unknown error'}`);
      }
      return {
        success: result.success,
        orderId: result.orderId,
        error: result.error,
      };
    }

    // v2.0.143: Paper mode is no longer handled here. index.ts routes
    // paper trades directly to paperEngine.executeDecision(), and real
    // trades to this method. This ensures clean separation:
    //   - Paper trades never get tagged as 'hyperliquid-real'
    //   - Real trades never lose entryThesis from paper mirror re-imports
    //   - The trade execution pipeline is deterministic by trade mode
    log.warn(`⚠️ TradingManager.executeDecision called but no active engine (tradeMode=${this.config.tradeMode}). Paper trades should go through paperEngine directly.`);
    return { success: false, error: 'No active exchange engine — paper trades should use paperEngine directly' };
  }

  /**
   * Sync positions from the exchange into the local portfolio tracker.
   * Called before each decision cycle so agents see real P&L.
   * v2.0.32: Full sync — when the exchange position differs from the local
   * mirror (side flip, quantity change, entry price change), the mirror is
   * replaced to match the exchange. This prevents stale SL/TP from the old
   * position being pushed to HL via syncSLTP(), which could immediately
   * trigger and close the new position.
   */
  async syncExchangePositions(): Promise<void> {
    const engine = this.getActiveEngine();
    if (!engine) return;

    try {
      // Complete, or an error: half a list would look like closed trades.
      const exchangePositions = await this.openTrades(engine);

      // Build a map of exchange positions by normalized symbol
      const exMap = new Map<string, Position>();
      for (const exPos of exchangePositions) {
        const sym = exPos.symbol.includes(':') ? exPos.symbol : exPos.symbol.toLowerCase();
        exMap.set(sym, exPos);
      }

      const localExchangePositions = this.portfolio.getOpenSymbols().filter(sym => {
        const pos = this.portfolio.getPosition(sym);
        return pos && pos.agentId === 'hyperliquid-real';
      });

      // A trade that is gone from the exchange was closed there: by its stop, its target or the user.
      // The closing fill tells at which price and fee. Without one (a new trade can take a few seconds
      // to appear) the trade is kept, and the next round looks again.
      const gone = localExchangePositions.filter((sym) => !exMap.has(sym)).map((sym) => this.portfolio.getPosition(sym)!);
      for (const pos of gone) await this.bookEnded(engine, pos);

      // Update or import exchange positions
      for (const [sym, exPos] of exMap) {
        if (this.portfolio.hasPosition(sym)) {
          this.goneSince.delete(sym);
          const localPos = this.portfolio.getPosition(sym);
          if (localPos) {
            // v2.0.32: Check if the position has fundamentally changed
            // (side flip, quantity change, or entry price change).
            // If so, replace the mirror entirely with fresh SL/TP.
            const sideChanged = localPos.side !== exPos.side;
            const qtyChanged = differs(localPos.quantity, exPos.quantity);
            const entryChanged = differs(localPos.averageEntryPrice, exPos.averageEntryPrice);

            if (sideChanged || qtyChanged || entryChanged) {
              log.info(`🔄 Position changed on HL: ${sym} side=${localPos.side}→${exPos.side} qty=${localPos.quantity}→${exPos.quantity} entry=${localPos.averageEntryPrice}→${exPos.averageEntryPrice} — updating mirror`);
              // v2.0.32: For exchange-imported positions, just update the fields
              // directly — don't close + re-import (which produces duplicate trade
              // records). For paper positions, close properly + re-import.
              if (localPos.agentId === 'hyperliquid-real') {
                // Update in-place — no trade record, no balance change
                localPos.side = exPos.side;
                localPos.quantity = exPos.quantity;
                localPos.averageEntryPrice = exPos.averageEntryPrice;
                localPos.leverage = exPos.leverage;
                // The other direction is another trade. More or less of the same one keeps its stop and target.
                if (sideChanged) {
                  localPos.openedAt = exPos.openedAt > 0 ? exPos.openedAt : Date.now();
                  const { sl: newSL, tp: newTP } = computeSLTP(exPos.averageEntryPrice, exPos.side);
                  localPos.stopLossPrice = newSL;
                  localPos.takeProfitPrice = newTP;
                }
                this.portfolio.softUpdatePosition(sym, exPos.currentPrice);
                log.info(`  → Exchange mirror updated in-place (no trade record)`);
              } else {
                // Paper position — close properly + re-import as exchange position.
                // v2.0.143: Preserve entryThesis + MAE/MFE from the paper mirror
                // so the system doesn't lose the learning context when the mirror
                // is replaced. Previously the re-import created a blank position
                // with no thesis, causing RIL/EXP to skip the trade entirely.
                const preservedThesis = localPos.entryThesis;
                const preservedMinValue = localPos.minValueReached;
                const preservedMaxValue = localPos.maxValueReached;
                const preservedHoldReason = localPos.holdReason;
                const preservedOriginalSL = localPos.originalStopLossPrice;
                const preservedOriginalTP = localPos.originalTakeProfitPrice;
                this.portfolio.closePosition(sym, localPos.currentPrice);
                log.info(`  → Paper mirror closed: ${localPos.side.toUpperCase()} ${sym} PnL: ${(localPos.unrealizedPnl).toFixed(2)}`);
                // v2.0.50: If exPos.openedAt is 0 (fill not found), preserve
                // the local mirror's openedAt — it's more accurate than 0.
                this.portfolio.importExchangePosition(
                  exPos.symbol,
                  exPos.side,
                  exPos.quantity,
                  exPos.averageEntryPrice,
                  exPos.leverage,
                  exPos.openedAt > 0 ? exPos.openedAt : (localPos.openedAt > 0 ? localPos.openedAt : Date.now()),
                );
                // v2.0.143: Restore preserved fields onto the re-imported position.
                const reimportedPos = this.portfolio.getPosition(sym);
                if (reimportedPos) {
                  if (preservedThesis) reimportedPos.entryThesis = preservedThesis;
                  if (preservedMinValue !== undefined) reimportedPos.minValueReached = preservedMinValue;
                  if (preservedMaxValue !== undefined) reimportedPos.maxValueReached = preservedMaxValue;
                  if (preservedHoldReason) reimportedPos.holdReason = preservedHoldReason;
                  if (preservedOriginalSL !== undefined) reimportedPos.originalStopLossPrice = preservedOriginalSL;
                  if (preservedOriginalTP !== undefined) reimportedPos.originalTakeProfitPrice = preservedOriginalTP;
                  log.info(`  → Preserved entryThesis + MAE/MFE + holdReason on re-imported ${sym}`);
                }
              }
            } else {
              // Only price changed — soft update
              this.portfolio.softUpdatePosition(sym, exPos.currentPrice);
            }
          }
        } else {
          // An order of MATS opened it, but this program does not know it: the answer
          // was lost, or the data folder is new. Practice money is not touched.
          log.info(`📥 Importing exchange position into local mirror: ${exPos.symbol} ${exPos.side.toUpperCase()} qty=${exPos.quantity} entry=${exPos.averageEntryPrice.toFixed(2)} lev=${exPos.leverage}x`);
          // v2.0.33: If getPositions() couldn't find the open fill timestamp
          // (openedAt=0), fall back to Date.now() for new imports only.
          // For existing positions, syncExchangePositions preserves the
          // existing openedAt (see the in-place update fix above).
          this.portfolio.importExchangePosition(
            exPos.symbol,
            exPos.side,
            exPos.quantity,
            exPos.averageEntryPrice,
            exPos.leverage,
            exPos.openedAt > 0 ? exPos.openedAt : Date.now(),
          );
          const mirror = this.portfolio.getPosition(sym);
          if (mirror) {
            const placed = await this.readHLTriggerPrices(sym);
            setFirstStops(mirror, { sl: placed.sl ?? mirror.stopLossPrice!, tp: placed.tp ?? mirror.takeProfitPrice! });
          }
        }
      }
    } catch (err) {
      log.warn(`syncExchangePositions failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Close a position on the active exchange or paper.
   */
  async closePosition(symbol: string, closeReason?: TradeRecord['closeReason']): Promise<boolean> {
    const engine = this.getActiveEngine();
    if (engine) {
      // The trade of MATS may have ended a moment ago, and the user may have opened another one here.
      try {
        if (await this.isUsersTrade(engine, symbol)) {
          log.warn(`${symbol}: the open trade belongs to the user — not closed`);
          return false;
        }
      } catch (err) {
        log.warn(`${symbol} not closed yet: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
      const success = await engine.closePosition(symbol);
      if (success) {
        // v2.0.33: Use closeExchangePosition() for real positions (agentId='hyperliquid-real')
        // instead of closePosition(). closePosition() adds margin back to paper balance
        // and updates paper stats — wrong for real positions. closeExchangePosition()
        // only produces a trade record + triggers learning, without touching paper balance.
        const pos = this.portfolio.getPosition(symbol);
        if (pos) {
          if (pos.agentId === 'hyperliquid-real') {
            // What it was really sold for. The history can be a moment behind the answer to the order; without a
            // new sale in it the trade had ended before, by its stop for example.
            const sentAt = Date.now() - 10_000; // 10 s for a clock that is not exact
            const justSold = (c: ExchangeClosing | undefined) => c !== undefined && c.endedAt >= sentAt;
            let closing = await engine.closingOf(pos, pos.openedAt);
            for (let i = 0; i < 2 && !justSold(closing); i++) {
              await new Promise((resolve) => setTimeout(resolve, 500));
              closing = await engine.closingOf(pos, pos.openedAt);
            }
            if (engine instanceof HyperliquidEngine) engine.clearCaches();
            const reason = closing && !justSold(closing) ? await engine.whyClosed(closing) : closeReason;
            this.portfolio.closeExchangePosition(symbol, closing?.price ?? pos.currentPrice, closing, reason);
          } else {
            // v2.0.143: This should not happen in real mode — paper positions
            // are closed via closeTrade() → portfolio.closePosition() directly.
            // But if a paper mirror exists in real mode, close it properly.
            this.portfolio.closePosition(symbol, pos.currentPrice, closeReason);
          }
        }
      }
      return success;
    }

    // v2.0.143: Paper mode is no longer handled here. index.ts routes
    // paper position closes directly to portfolio.closePosition().
    log.warn(`⚠️ TradingManager.closePosition called but no active engine (tradeMode=${this.config.tradeMode}). Paper positions should be closed via portfolio.closePosition() directly.`);
    return false;
  }

  /**
   * v2.0.31: Adjust SL/TP for a position. In real mode, this calls the HL API
   * to place native trigger orders AND updates the local mirror. In paper mode,
   * only updates the local mirror.
   */
  /**
   * v2.0.54: Adjust position SL/TP — validates BEFORE sending to HL.
   *
   * Previously this method called portfolio.adjustPosition() (which validates
   * and may reject) but then UNCONDITIONALLY sent the raw sl/tp to the HL engine
   * — ignoring the portfolio's rejection. This meant invalid SL/TP (wrong side,
   * widening, too narrow) was placed on HL even though the local mirror rejected it.
   *
   * Now: portfolio.adjustPosition() returns true/false. If it returns false
   * (rejected), we do NOT send the raw values to HL. We read the position's
   * current validated SL/TP from the local mirror and send THOSE to HL instead.
   * This ensures HL always matches the local mirror's validated values.
   *
   * v2.0.129: portfolio.adjustPosition() now also enforces not-too-tight
   * constraints (MIN_SL_DIST_PCT=1%, MIN_TP_DIST_PCT=1.5%) in addition to
   * no-widen, max-narrow-step, and min-gap. This is the HARD SAFETY layer —
   * all callers (HACP adjustPositions, per-symbol consensus, manual trade)
   * go through this validation.
   *
   * v2.0.130: This method is called for ALL open positions (not just the
   * primary symbol). HACP's adjustPositions() now adjusts every position
   * with full market context, so non-primary positions (e.g. SILVER) get
   * proper LLM-driven SL/TP adjustments instead of only sub-agent averages.
   *
   * SL/TP validation chain (hard safety layers):
   *   1. hacp.ts adjustPositions() — LLM retry loop with error feedback
   *      (direction, no-widen, min-distance, min-gap, max-narrow-step)
   *   2. portfolio.ts adjustPosition() — hard safety layer
   *      (direction, no-widen, not-too-tight, min-gap, max-narrow-step)
   *   3. trading-manager.ts adjustPosition() — debounce + HL placement
   *      (uses validated values from layer 2, or existing if rejected)
   *   4. hyperliquid-engine.ts adjustPosition() — HL trigger orders
   *      (cancel existing + place fresh SL + TP)
   */
  async adjustPosition(positionId: string, sl?: number, tp?: number): Promise<void> {
    // ── v2.0.852 (fix #B + #C): HL-FIRST with rollback ────────────────
    // OLD (buggy): local mirror updated FIRST, then best-effort sync to HL.
    //   If HL placement failed or was debounced, the local mirror kept the
    //   new SL/TP → UI showed a value HL never had (the SILVER SELL phantom
    //   SL defect: UI showed SL $57.28 that HL never applied, and the position
    //   was left with a stale/wrong HL order).
    // NEW: compute the desired SL/TP, place on HL FIRST. Only if HL accepts
    //   do we commit to the local mirror. On failure we ROLL BACK the local
    //   mirror to its previous value so UI/cache always reflect reality, and
    //   the change is queued for retry by the next syncSLTP() pass.
    //
    // We still run portfolio.adjustPosition() first to VALIDATE direction/no-
    // widen/gap constraints (it returns the accepted values without committing
    // them permanently — we snapshot prior values to enable rollback).

    // The callers name the trade by its number, by its market, or both.
    const pos = this.portfolio.getPosition(positionId) ?? [...this.portfolio.getRealPositions(), ...this.portfolio.getPaperPositions()].find((p) => p.id === positionId);
    const prevSL = pos?.stopLossPrice;
    const prevTP = pos?.takeProfitPrice;

    // The local books check the new values (direction, no-widen, gap, step) and keep
    // only those they accept: what stands there afterwards is what the exchange gets.
    const accepted = this.portfolio.adjustPosition(pos?.id ?? positionId, sl, tp);
    const desiredSL = pos?.stopLossPrice;
    const desiredTP = pos?.takeProfitPrice;

    // ── Debounce (unchanged) ──
    if (pos) {
      const sym = normalizeSymbol(pos.symbol);
      const last = this.lastSLTPPlacement.get(sym);
      if (last && (Date.now() - last.ts) < this.SLTP_DEBOUNCE_MS) {
        const same = (a: number, b: number) => Math.abs(a - b) <= b * 0.0005;
        const slMatch = desiredSL === undefined || (last.sl !== undefined && same(last.sl, desiredSL));
        const tpMatch = desiredTP === undefined || (last.tp !== undefined && same(last.tp, desiredTP));
        if (slMatch && tpMatch) {
          log.info(`⏭️ SL/TP debounced for ${pos.symbol} — already placed ${Date.now() - last.ts}ms ago (SL=${desiredSL?.toFixed(2) ?? '-'} TP=${desiredTP?.toFixed(2) ?? '-'})`);
          return;
        }
      }
    }

    // ── HL placement first ──
    const engine = this.getActiveEngine();
    let hlOk = false;
    if (engine && pos) {
      try {
        if (desiredSL !== undefined || desiredTP !== undefined) {
          const sym = normalizeSymbol(pos.symbol);
          hlOk = !(await this.isUsersTrade(engine, sym)) && (await engine.adjustPosition(pos.symbol, desiredSL, desiredTP));
          if (hlOk) {
            this.lastSLTPPlacement.set(sym, { sl: desiredSL, tp: desiredTP, ts: Date.now() });
            log.info(`🔧 Real SL/TP placed on HL: ${pos.symbol} SL=${desiredSL?.toFixed(2) ?? '-'} TP=${desiredTP?.toFixed(2) ?? '-'}${accepted ? '' : ' (used existing — input rejected)'}`);
          }
        } else {
          hlOk = true; // nothing to place → nothing to fail
        }
      } catch (err) {
        log.error(`Failed to place SL/TP on HL: ${err instanceof Error ? err.message : String(err)}`);
        hlOk = false;
      }
    } else if (!engine) {
      // Paper mode / no active engine → local mirror is authoritative.
      hlOk = true;
    }

    // ── Commit or roll back the local mirror ──
    if (!hlOk) {
      // HL rejected/failed. The OLD rollback used `prevSL/prevTP` — but that
      // is WRONG on partial success (engine.adjustPosition places SL and TP
      // independently; one can succeed while the other fails, returning false).
      // Rolling back BOTH to prev would then create a REVERSE desync: HL has
      // the new SL, local shows the old SL. Instead, read the ACTUAL trigger
      // orders from HL and sync the local mirror to ground truth. Whatever HL
      // really holds becomes the local value; the failed side stays pending.
      if (pos) {
        try {
          const actual = await this.readHLTriggerPrices(pos.symbol);
          if (actual.sl !== undefined) pos.stopLossPrice = actual.sl;
          else if (prevSL !== undefined) pos.stopLossPrice = prevSL;
          if (actual.tp !== undefined) pos.takeProfitPrice = actual.tp;
          else if (prevTP !== undefined) pos.takeProfitPrice = prevTP;
          pos.updatedAt = Date.now();
          log.warn(`🔁 SL/TP HL placement failed — synced local mirror to HL truth (SL=${pos.stopLossPrice?.toFixed(2) ?? '-'} TP=${pos.takeProfitPrice?.toFixed(2) ?? '-'}); queued desired for retry`);
        } catch (readErr) {
          // Best-effort fallback: if we cannot read HL, keep prev values
          // (never commit the desired — it may not be on HL).
          if (prevSL !== undefined) pos.stopLossPrice = prevSL;
          else delete (pos as any).stopLossPrice;
          if (prevTP !== undefined) pos.takeProfitPrice = prevTP;
          else delete (pos as any).takeProfitPrice;
          log.warn(`🔁 SL/TP HL failure + readback failed (${readErr instanceof Error ? readErr.message : String(readErr)}) — kept prev local values`);
        }
        // Queue desired for retry by the next syncSLTP() pass.
        this.pendingSLTPRetry.set(normalizeSymbol(pos.symbol), { sl: desiredSL, tp: desiredTP });
      }
    } else {
      // HL accepted (or local-only) → local mirror already has the desired
      // values from portfolio.adjustPosition(); clear any pending retry.
      if (pos) this.pendingSLTPRetry.delete(normalizeSymbol(pos.symbol));
    }
  }

  /**
   * v2.0.852 (attack fix #1): Read the ACTUAL SL/TP trigger prices currently
   * placed on HL for a position, and return them. Used to reconcile the local
   * mirror to exchange ground truth after a partial HL placement failure.
   * Returns undefined for any side not currently on HL.
   */
  private async readHLTriggerPrices(symbol: string): Promise<{ sl?: number; tp?: number }> {
    const engine = this.getActiveEngine();
    if (!engine || !(engine instanceof HyperliquidEngine)) return {};
    const pos = this.portfolio.getPosition(symbol);
    if (!pos) return {};
    try {
      const orders = await engine.getOpenOrders();
      const closeSide = pos.side === 'buy' ? 'A' : 'B';
      const myOrders = orders.filter(o =>
        o.coin.toLowerCase() === pos.symbol.toLowerCase() &&
        o.side === closeSide
      );
      const hlSL = myOrders.find(o => o.triggerPx && o.tpsl === 'sl');
      const hlTP = myOrders.find(o => o.triggerPx && o.tpsl === 'tp');
      const result: { sl?: number; tp?: number } = {};
      if (hlSL?.triggerPx) {
        const v = parseFloat(hlSL.triggerPx);
        if (Number.isFinite(v) && v > 0) result.sl = v;
      }
      if (hlTP?.triggerPx) {
        const v = parseFloat(hlTP.triggerPx);
        if (Number.isFinite(v) && v > 0) result.tp = v;
      }
      return result;
    } catch {
      return {};
    }
  }

  /**
   * v2.0.32: Sync SL/TP from local mirror to HL exchange. For each real position
   * that has SL/TP in the local mirror, check if corresponding trigger orders
   * exist on HL. If not, place them. This runs every cycle in real mode to
   * ensure HL always has SL/TP protection.
   */
  /**
   * v2.0.32: Sync SL/TP from local mirror to HL exchange. For each real position
   * that has SL/TP in the local mirror, check if corresponding trigger orders
   * exist on HL. If not, place them. This runs every cycle in real mode to
   * ensure HL always has SL/TP protection.
   *
   * v2.0.51: Now also runs in paper mode for legacy real positions. Uses
   * getEngineForExchange() instead of getActiveEngine() so it works regardless
   * of trade mode. Also called at startup before first pushToAPI() so the UI
   * shows real HL SL/TP values from the start.
   */
  async syncSLTP(): Promise<void> {
    // v2.0.51: Use getEngineForExchange so this works in paper mode too
    // (for legacy real positions that need SL/TP sync).
    const engine = this.getEngineForExchange('hyperliquid');
    if (!engine || !(engine instanceof HyperliquidEngine)) return;

    try {
      const openOrders = await engine.getOpenOrders();
      const held = new Map((await this.openTrades(engine)).map((p) => [normalizeSymbol(p.symbol), p]));

      for (const sym of this.portfolio.getOpenSymbols()) {
        const pos = this.portfolio.getPosition(sym);
        if (!pos || pos.agentId !== 'hyperliquid-real') continue;
        const real = held.get(sym);
        if (!real || real.side !== pos.side) {
          log.warn(`⚠️ ${sym}: the trade on Hyperliquid is ${real ? `a ${real.side}` : 'not there'} — its stop is left alone this round`);
          continue;
        }

        // What the user set on Hyperliquid's own page counts, unless MATS has a stop there itself.
        const own = engine.ownersStops(openOrders, real);
        const waiting = this.pendingSLTPRetry.get(sym);
        const sl = own.sl ?? waiting?.sl ?? pos.stopLossPrice;
        const tp = own.tp ?? waiting?.tp ?? pos.takeProfitPrice;

        // A stop on the wrong side of the price would close the trade at once; a target on the wrong side of
        // the opening price would take a loss.
        const entry = real.averageEntryPrice;
        const long = pos.side === 'buy';
        const slValid = sl !== undefined && sl > 0 && (long ? sl < Math.max(entry, real.currentPrice) : sl > Math.min(entry, real.currentPrice));
        const tpValid = tp !== undefined && tp > 0 && (long ? tp > entry : tp < entry);
        if (!slValid && !tpValid) continue;

        // Places only what is missing, and never takes a stop away before the new one is there.
        if (!(await engine.adjustPosition(pos.symbol, slValid ? sl : undefined, tpValid ? tp : undefined))) {
          this.pendingSLTPRetry.set(sym, { sl, tp });
          continue;
        }
        this.pendingSLTPRetry.delete(sym);
        if (slValid) pos.stopLossPrice = sl;
        if (tpValid) pos.takeProfitPrice = tp;
      }
    } catch (err) {
      log.warn(`syncSLTP failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

}
