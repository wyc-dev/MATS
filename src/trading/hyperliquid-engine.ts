// ─── Hyperliquid Real Trading Engine ───
// Production-grade real-money trading via Hyperliquid Exchange API.
// Uses EIP-712 secp256k1 signing, dynamic asset index resolution,
// and native TP/SL via trigger orders.
//
// API Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api

import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../observability/logger.ts';
import { hlRateLimitedFetch, hlExchangeFetch } from '../utils/hl-global-limiter.ts';
import { AsyncKeyedLock, SingleFlight } from '../utils/concurrency.ts';
import {
  numberToPlainDecimal,
  roundPrice,
  roundSize,
  triggerMarketLimitPrice,
  type RoundingDirection,
} from './hl-rounding.ts';
import { hlNonceStore } from './hl-nonce.ts';
import { takerFeeRate } from './cost-model.ts';
import { HL_STOP_LOSS_BPS } from '../risk/volatility-protection.ts';
import { halfInitialMarginBps, safePerpLeverage } from '../risk/perp-leverage-safety.ts';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { encode as msgpackEncode } from '@msgpack/msgpack';
import type {
  OrderAnswer,
  Order,
  OrderSide,
  Position,
  RealTradingEngine,
  ExchangeAccountInfo,
  ExchangeClosing,
} from '../types/index.ts';
// v2.0.42: Import normalizeSymbol for consistent symbol casing.
import { normalizeSymbol } from './portfolio.ts';
import { PAUSED_BEFORE_ORDER, safeLeverage } from './position-utils.ts';

const log = createLogger({ phase: 'hyperliquid-real' });

// ─── Constants ───

const HL_EXCHANGE_URL = 'https://api.hyperliquid.xyz/exchange';
const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';
const IS_MAINNET = true;

// ─── HL L1 Action Signing (Phantom Agent) ───
// Implements the official Hyperliquid signing scheme:
// 1. action_hash = keccak256(msgpack(action) + nonce(8 bytes BE) + vault_flag)
// 2. phantom_agent = { source: "a"|"b", connectionId: action_hash }
// 3. EIP-712 sign Agent(string source, bytes32 connectionId)
//    Domain: { name: "Exchange", version: "1", chainId: 1337, verifyingContract: 0x000... }

function keccak256(data: Uint8Array): Uint8Array {
  return keccak_256(data);
}

function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  const bytes = new Uint8Array(h.length / 2);
  for (let i = 0; i < h.length; i += 2) {
    bytes[i / 2] = parseInt(h.slice(i, i + 2), 16);
  }
  return bytes;
}

/**
 * v2.0.32: Format a price for HL API — uses the correct number of decimals
 * based on price magnitude, then strips trailing zeros.
 *
 * HL enforces per-asset tick sizes. From l2Book data analysis across 19 assets:
 *   BTC  ($59,333):  0 decimals  (>= 10000)
 *   ETH  ($1,562.9): 1 decimal    (>= 1000)
 *   SOL  ($66.165):  3 decimals   (>= 10)
 *   ATOM ($1.5976):  4 decimals   (>= 1)
 *   DOGE ($0.073336): 6 decimals  (< 1)
 *
 * Rule: use the max decimals allowed for the price magnitude, then strip
 * trailing zeros with parseFloat().toString(). This ensures the price is
 * always within HL's accepted tick size for any asset.
 */
/** Strip trailing zeros + trailing decimal point from a numeric string so it
 *  matches Hyperliquid's server-side normalization. HL normalizes "0.00100"→"0.001"
 *  and "62062.0"→"62062" before re-msgpacking the action for signature verification.
 *  If the signed payload contains trailing zeros, the recomputed hash diverges from
 *  the signed hash and ECDSA recovery yields a garbage address →
 *  "User or API Wallet <random> does not exist." (intermittent — only triggers when
 *  the size/price rounds to a value ending in zero). v2.0.139 fix.
 *
 *  String-based (not parseFloat) to avoid scientific-notation for tiny values
 *  (e.g. parseFloat("0.0000001").toString() === "1e-7" which HL would reject). */
function stripTrailingZeros(s: string): string {
  if (!s.includes('.')) return s;
  return s.replace(/0+$/, '').replace(/\.$/, '');
}

/** Prefix for all Hyperliquid client order IDs (cloid) placed by MATS: ASCII "mats". */
const MATS_CLOID_PREFIX = '0x6d617473';
const SLTP_DEDUP_REL_TOLERANCE = 0.0005; // 5 bps

function makeMatsCloid(): string {
  return `${MATS_CLOID_PREFIX}${uuidv4().replace(/-/g, '').slice(0, 24)}`;
}

function isMatsCloid(cloid?: string): boolean {
  return typeof cloid === 'string' && cloid.toLowerCase().startsWith(MATS_CLOID_PREFIX);
}

/** One purchase or sale in the account's history. */
interface AccountFill {
  coin: string;
  side: 'A' | 'B';
  px: string;
  sz: string;
  /** The position before it, negative when short. */
  startPosition: string;
  /** In dollars. */
  fee: string;
  time: number;
  oid: number;
  cloid?: string;
}

/**
 * The purchase or sale with which an open position began: before it there was none, or one in the other direction.
 * Undefined when the history (`fills`, newest first) does not go back that far, or does not yet end at the present size.
 */
function beginningOf(fills: readonly AccountFill[], position: { symbol: string; side: string; quantity: number }): AccountFill | undefined {
  const sign = position.side === 'buy' ? 1 : -1;
  const here = fills.filter((f) => f.coin === position.symbol);
  const endsNow = (f: AccountFill) => {
    const after = Number(f.startPosition) + (f.side === 'B' ? 1 : -1) * Number(f.sz);
    return Math.abs(after - sign * position.quantity) <= position.quantity * 1e-6;
  };
  if (!here.some((f) => f.time === here[0]!.time && endsNow(f))) return undefined;
  return here.find((f) => Math.sign(Number(f.startPosition)) !== sign);
}

/** What the answer to the opening order said. The list of open positions can be some seconds behind it. */
export interface JustOpened {
  quantity: number;
  side: 'buy' | 'sell';
  averageEntryPrice: number;
  currentPrice?: number;
}

const asPosition = (symbol: string, opened: JustOpened): Position => ({
  id: symbol,
  symbol: symbol.includes(':') ? symbol : symbol.toUpperCase(),
  side: opened.side,
  quantity: opened.quantity,
  averageEntryPrice: opened.averageEntryPrice,
  currentPrice: opened.currentPrice ?? opened.averageEntryPrice,
  unrealizedPnl: 0,
  unrealizedPnlPct: 0,
  realizedPnl: 0,
  leverage: 1,
  openedAt: Date.now(),
  updatedAt: Date.now(),
  agentId: 'hyperliquid-real',
});

/** The size of a stop that was set on Hyperliquid's own page for the position as a whole. */
const WHOLE_POSITION = 0;

function within5Bps(a: number, b: number): boolean {
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12) < SLTP_DEDUP_REL_TOLERANCE;
}

/**
 * Format a perpetual price according to Hyperliquid's exact tick rules
 * (<= 5 significant figures AND <= 6 - szDecimals decimal places, integer
 * exception preserved, trailing zeros stripped, no scientific notation).
 */
function formatPriceForAsset(price: number, szDecimals: number, direction: RoundingDirection): string {
  return roundPrice(numberToPlainDecimal(price), { kind: 'perp', szDecimals, direction });
}

/** Compute the action hash: keccak256(msgpack(action) + nonce + vault_flag) */
function actionHash(
  action: Record<string, unknown>,
  vaultAddress: string | null,
  nonce: number,
): Uint8Array {
  const actionBytes = msgpackEncode(action);
  const nonceBytes = new Uint8Array(8);
  new DataView(nonceBytes.buffer).setBigUint64(0, BigInt(nonce));

  let vaultBytes: Uint8Array;
  if (vaultAddress) {
    vaultBytes = new Uint8Array(21);
    vaultBytes[0] = 0x01;
    vaultBytes.set(hexToBytes(vaultAddress), 1);
  } else {
    vaultBytes = new Uint8Array([0x00]);
  }

  return keccak256(new Uint8Array([...actionBytes, ...nonceBytes, ...vaultBytes]));
}

/** Build EIP-712 domain separator for HL Exchange */
function buildExchangeDomainSeparator(): Uint8Array {
  const typeHash = keccak256(new TextEncoder().encode(
    'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'
  ));
  const nameHash = keccak256(new TextEncoder().encode('Exchange'));
  const versionHash = keccak256(new TextEncoder().encode('1'));

  const chainIdBytes = new Uint8Array(32);
  new DataView(chainIdBytes.buffer).setBigUint64(24, BigInt(1337));

  const verifyingContractBytes = new Uint8Array(32);

  return keccak256(new Uint8Array([
    ...typeHash,
    ...nameHash,
    ...versionHash,
    ...chainIdBytes,
    ...verifyingContractBytes,
  ]));
}

/**
 * Sign a Hyperliquid L1 action using the phantom agent EIP-712 scheme.
 * Matches the official Python SDK sign_l1_action() implementation.
 */
function signL1Action(
  privateKeyHex: string,
  action: Record<string, unknown>,
  nonce: number,
  vaultAddress: string | null = null,
): { r: string; s: string; v: number } {
  const privateKeyBytes = hexToBytes(privateKeyHex);

  // 1. Compute action hash
  const hash = actionHash(action, vaultAddress, nonce);

  // 2. Construct phantom agent
  const source = IS_MAINNET ? 'a' : 'b';

  // 3. EIP-712 encode Agent(string source, bytes32 connectionId)
  const agentTypeHash = keccak256(
    new TextEncoder().encode('Agent(string source,bytes32 connectionId)')
  );
  const sourceHash = keccak256(new TextEncoder().encode(source));

  const messageHash = keccak256(new Uint8Array([
    ...agentTypeHash,
    ...sourceHash,
    ...hash, // connectionId is the action hash (bytes32)
  ]));

  // 4. Domain separator
  const domainSeparator = buildExchangeDomainSeparator();

  // 5. Final EIP-712 hash: keccak256(0x19 0x01 || domainSeparator || messageHash)
  const finalHash = keccak256(new Uint8Array([
    0x19, 0x01,
    ...domainSeparator,
    ...messageHash,
  ]));

  // 6. Sign with secp256k1
  // format: 'recovered' returns 65 bytes (recoveryByte || r || s)
  // prehash: false because finalHash is already a keccak256 digest
  const sigBytes = secp256k1.sign(finalHash, privateKeyBytes, {
    format: 'recovered',
    prehash: false,
  });

  const recovery = sigBytes[0]!;
  // Convert r and s to BigInt then hex to strip leading zeros (matches Python's to_hex)
  const rBig = BigInt('0x' + Buffer.from(sigBytes.slice(1, 33)).toString('hex'));
  const sBig = BigInt('0x' + Buffer.from(sigBytes.slice(33, 65)).toString('hex'));

  return {
    r: '0x' + rBig.toString(16),
    s: '0x' + sBig.toString(16),
    v: recovery + 27,
  };
}

// ─── Asset Index Cache ───

interface AssetMeta {
  name: string;
  index: number;
  szDecimals: number;
  pxDecimals: number;
  maxLeverage: number;
}

let assetIndexCache: Map<string, AssetMeta> | null = null;
let assetCacheTimestamp = 0;
const ASSET_CACHE_TTL = 300_000; // 5 minutes
const assetMetaFlight = new SingleFlight<Map<string, AssetMeta> | null>();

async function refreshAssetIndexCache(): Promise<Map<string, AssetMeta> | null> {
  try {
    const nextCache = new Map<string, AssetMeta>();

    // Fetch DEX 0 (crypto perps) meta
    const res0 = await hlRateLimitedFetch(HL_INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'meta' }),
    });
    if (res0.ok) {
      const data0 = await res0.json() as {
        universe: Array<{ name: string; szDecimals: number; pxDecimals: number; maxLeverage: number }>;
      };
      data0.universe.forEach((asset, index) => {
        nextCache.set(asset.name.toUpperCase(), {
          name: asset.name,
          index,
          szDecimals: asset.szDecimals,
          pxDecimals: asset.pxDecimals ?? 5,
          maxLeverage: asset.maxLeverage,
        });
      });
    }

    // Fetch xyz DEX (TradFi perps) meta
    // v2.0.32: xyz DEX assets need a global asset index offset of 110000
    // (builder-deployed perp DEXs start at 110000 per HL Python SDK)
    const XYZ_DEX_OFFSET = 110000;
    try {
      const resXyz = await hlRateLimitedFetch(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'meta', dex: 'xyz' }),
      });
      if (resXyz.ok) {
        const dataXyz = await resXyz.json() as {
          universe: Array<{ name: string; szDecimals: number; pxDecimals?: number; maxLeverage: number }>;
        };
        dataXyz.universe.forEach((asset, index) => {
          nextCache.set(asset.name.toUpperCase(), {
            name: asset.name,
            index: index + XYZ_DEX_OFFSET,
            szDecimals: asset.szDecimals,
            pxDecimals: asset.pxDecimals ?? 2,
            maxLeverage: asset.maxLeverage,
          });
        });
      }
    } catch { /* xyz DEX meta optional */ }

    if (nextCache.size > 0) {
      assetIndexCache = nextCache;
      assetCacheTimestamp = Date.now();
      log.info(`Asset index cache refreshed: ${nextCache.size} assets (DEX 0 + xyz)`);
      return nextCache;
    }
    return assetIndexCache;
  } catch (err) {
    log.warn(`Failed to fetch asset meta: ${err instanceof Error ? err.message : String(err)}`);
    return assetIndexCache;
  }
}

async function getAssetIndex(symbol: string): Promise<AssetMeta | null> {
  const now = Date.now();
  if (assetIndexCache && now - assetCacheTimestamp < ASSET_CACHE_TTL) {
    return assetIndexCache.get(symbol.toUpperCase()) ?? null;
  }
  const cache = await assetMetaFlight.do('hl-asset-meta', refreshAssetIndexCache);
  return cache?.get(symbol.toUpperCase()) ?? null;
}

// ─── Hyperliquid Real Engine ───

export class HyperliquidEngine implements RealTradingEngine {
  readonly name = 'hyperliquid';
  private walletAddress: string;
  private privateKeyHex: string;
  /** SL/TP monitoring: positionId → { sl, tp } */
  private stopLossTakeProfit: Map<string, { sl?: number; tp?: number }> = new Map();
  /** Per-symbol FIFO lock preventing concurrent order/SLTP/close races. */
  private readonly symbolLock = new AsyncKeyedLock();
  /** v2.0.65: Pending orders cache — symbol → { slPrice, tpPrice, timestamp }.
   *  Prevents race-condition duplicates when syncSLTP() and hacp adjustPositions()
   *  both call adjustPosition() within the same cycle. Orders are considered
   *  pending for 15 seconds (HL typically processes in < 2s). */
  private pendingOrders: Map<string, { sl?: number; tp?: number; ts: number }> = new Map();
  private readonly PENDING_TTL_MS = 15_000;
  /** Exchange order IDs placed by this process (fallback ownership check alongside cloid). */
  private ownedOrderIds: Set<number> = new Set();

  private isMatsOrder(o: { oid: number; cloid?: string }): boolean {
    return isMatsCloid(o.cloid) || this.ownedOrderIds.has(o.oid);
  }

  constructor(walletAddress: string, privateKeyHex: string) {
    this.walletAddress = walletAddress;
    this.privateKeyHex = privateKeyHex.startsWith('0x') ? privateKeyHex.slice(2) : privateKeyHex;
    log.info(`Hyperliquid Real Engine initialized: ${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}`);
  }

  async isConnected(): Promise<boolean> {
    try {
      const res = await hlRateLimitedFetch(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'spotMeta' }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  // ── Account Info ──

  /** DEX names to query for clearinghouseState ('' = default crypto perps, 'xyz' = TradFi perps) */
  // v2.0.32: HL API rejects dex: 0 (number). Must use '' (empty string) or omit the field.
  private static readonly PERP_DEX_NAMES: string[] = ['', 'xyz'];

  // v2.0.79: Short-lived balance cache — prevents redundant getBalance() calls
  // within the same cycle. Uses inflight promise to prevent cache stampede
  // (multiple concurrent calls all miss the cache and all fetch simultaneously).
  private balanceCache: { value: ExchangeAccountInfo; ts: number } | null = null;
  private static readonly BALANCE_CACHE_TTL_MS = 10_000; // 10s cache
  private balanceInflight: Promise<ExchangeAccountInfo> | null = null;

  /** v2.0.79: Clear all caches — called after position close to force fresh fetch */
  clearCaches(): void {
    this.balanceCache = null;
    this.positionsCache = null;
    this.fillsCache = null;
  }

  /**
   * Fetch REAL Hyperliquid account balance from the exchange API.
   *
   * ═══ 前文後理 (data provenance) ═══
   * This is the REAL account — the ONLY trustworthy source for real-account
   * profitability. Returned fields:
   * - `total` (accountValue): TOTAL account equity = free + marginUsed,
   *   and INCLUDES unrealized PnL on open positions. This is the "Genuine
   *   Balance" the UI displays (serializePortfolio displayEquity).
   * - `free` (withdrawable): available cash after margin — UI shows this as
   *   "Balance" in real mode.
   * - `marginUsed` (totalMarginUsed): collateral locked in open positions.
   * - `unrealizedPnl`: sum of unrealized PnL across open positions.
   *
   * Relationship to paper portfolio: `portfolio.balance`/`totalEquity`/
   * `totalPnl` in portfolio.ts are the PAPER (simulated) numbers — paper
   * trades only. Real positions NEVER touch paper balance/equity. Diagnosing
   * real-account PnL from portfolio-state.json is WRONG; use this.
   */
  async getBalance(): Promise<ExchangeAccountInfo> {
    // v2.0.79: Return cached balance if fresh (< 10s old)
    if (this.balanceCache && (Date.now() - this.balanceCache.ts) < HyperliquidEngine.BALANCE_CACHE_TTL_MS) {
      return this.balanceCache.value;
    }
    // v2.0.79: If a fetch is already in flight, await it instead of starting a new one
    if (this.balanceInflight) {
      return this.balanceInflight;
    }

    this.balanceInflight = this._fetchBalance();
    try {
      return await this.balanceInflight;
    } finally {
      this.balanceInflight = null;
    }
  }

  private async _fetchBalance(): Promise<ExchangeAccountInfo> {
    try {
      let totalAccountValue = 0;
      let totalWithdrawable = 0;
      let totalMarginUsed = 0;
      let totalUnrealizedPnl = 0;
      // A part that did not answer is unknown, not zero: adding the rest up
      // would show, and size orders from, a wrong balance.
      const unanswered: string[] = [];

      // Query each perp DEX clearinghouse
      for (const dex of HyperliquidEngine.PERP_DEX_NAMES) {
        try {
          // v2.0.32: Omit dex field for default DEX ('') — HL API rejects dex: 0 or dex: ''
          const body: Record<string, unknown> = { type: 'clearinghouseState', user: this.walletAddress };
          if (dex) body['dex'] = dex;
          const res = await hlRateLimitedFetch(HL_INFO_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (!res.ok) {
            unanswered.push(dex || 'main');
            continue;
          }
          const data = await res.json() as {
            marginSummary?: { accountValue?: string; totalMarginUsed?: string };
            withdrawable?: string;
            assetPositions?: Array<{ position?: { unrealizedPnl?: string } }>;
          };
          if (!data || data.marginSummary === undefined) continue;

          const acctVal = parseFloat(data.marginSummary.accountValue ?? '0');
          const wdrl = parseFloat(data.withdrawable ?? '0');
          const mgnUsed = parseFloat(data.marginSummary.totalMarginUsed ?? '0');

          totalAccountValue += acctVal;
          totalWithdrawable += wdrl;
          totalMarginUsed += mgnUsed;

          // Sum unrealized PnL from positions
          if (data.assetPositions) {
            for (const ap of data.assetPositions) {
              totalUnrealizedPnl += parseFloat(ap.position?.unrealizedPnl ?? '0');
            }
          }

          log.info(`[getBalance] DEX ${dex}: accountValue=${acctVal}, withdrawable=${wdrl}, marginUsed=${mgnUsed}`);
        } catch (err) {
          log.warn(`[getBalance] DEX ${dex} fetch failed: ${err instanceof Error ? err.message : String(err)}`);
          unanswered.push(dex || 'main');
        }
      }

      // Fetch spot clearinghouse state (USDC held in spot wallet)
      let spotUsdc = 0;
      try {
        const spotRes = await hlRateLimitedFetch(HL_INFO_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'spotClearinghouseState', user: this.walletAddress }),
        });
        if (spotRes.ok) {
          const spotData = await spotRes.json() as {
            balances?: Array<{ coin: string; total: string; hold: string }>;
          };
          const usdcBalance = spotData.balances?.find(b => b.coin === 'USDC');
          if (usdcBalance) {
            spotUsdc = parseFloat(usdcBalance.total) - parseFloat(usdcBalance.hold);
          }
        } else {
          unanswered.push('spot');
        }
      } catch {
        unanswered.push('spot');
      }
      if (unanswered.length > 0) throw new Error(`no answer about: ${unanswered.join(', ')}`);

      // v2.0.32: total = perp accountValue + spot USDC (both are real assets).
      // free = perp withdrawable + spot USDC (total available across both wallets).
      const total = totalAccountValue + spotUsdc;
      const free = totalWithdrawable + spotUsdc;

      log.info(`[getBalance] total(perp)=${total}, free=${free}, marginUsed=${totalMarginUsed}, unrealizedPnl=${totalUnrealizedPnl}, spotUsdc=${spotUsdc}`);

      const result: ExchangeAccountInfo = {
        free,
        locked: totalMarginUsed,
        total,
        unrealizedPnl: totalUnrealizedPnl,
        marginUsed: totalMarginUsed,
      };
      // v2.0.79: Cache the result
      this.balanceCache = { value: result, ts: Date.now() };
      return result;
    } catch (err) {
      throw new Error(`Balance not available: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // v2.0.79: Short-lived positions cache — same reason as balance cache
  private positionsCache: { value: Position[]; ts: number } | null = null;
  private static readonly POSITIONS_CACHE_TTL_MS = 10_000;
  private positionsInflight: Promise<Position[]> | null = null;

  async getPositions(): Promise<Position[]> {
    // v2.0.79: Return cached positions if fresh
    if (this.positionsCache && (Date.now() - this.positionsCache.ts) < HyperliquidEngine.POSITIONS_CACHE_TTL_MS) {
      return this.positionsCache.value;
    }
    // v2.0.79: If a fetch is already in flight, await it
    if (this.positionsInflight) {
      return this.positionsInflight;
    }
    this.positionsInflight = this.readPositions(HyperliquidEngine.PERP_DEX_NAMES).then((value) => {
      this.positionsCache = { value, ts: Date.now() };
      return value;
    });
    try {
      return await this.positionsInflight;
    } finally {
      this.positionsInflight = null;
    }
  }

  /** What is open in this one market, asked now. Only the part of the exchange that lists it has to answer. */
  async positionIn(symbol: string): Promise<Position | null> {
    const dex = symbol.includes(':') ? symbol.split(':')[0]!.toLowerCase() : '';
    const open = await this.readPositions([dex]);
    return open.find((p) => normalizeSymbol(p.symbol) === normalizeSymbol(symbol)) ?? null;
  }

  /** The account's last 2,000 purchases and sales, newest first. Empty when Hyperliquid does not answer. */
  private async lastFills(): Promise<AccountFill[]> {
    try {
      const res = await hlRateLimitedFetch(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'userFills', user: this.walletAddress }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const fills = (await res.json()) as AccountFill[];
      return fills.sort((a, b) => b.time - a.time);
    } catch (err) {
      log.warn(`[getPositions] no history of the account: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /**
   * How a trade was closed, all parts as one: size, average price and whole fee. An order that closed it and opened
   * one in the other direction counts with the part that closed. Undefined when nothing of it was sold since then.
   */
  async closingOf(trade: { symbol: string; side: string }, since: number): Promise<ExchangeClosing | undefined> {
    const sign = trade.side === 'buy' ? 1 : -1;
    const closing: ExchangeClosing = { price: 0, size: 0, fee: 0, endedAt: 0, order: 0 };
    for (const f of await this.lastFills()) {
      const before = Number(f.startPosition);
      const closes = f.side === (sign > 0 ? 'A' : 'B') && Math.sign(before) === sign ? Math.min(Number(f.sz), Math.abs(before)) : 0;
      if (closes <= 0 || f.time < since || normalizeSymbol(f.coin) !== normalizeSymbol(trade.symbol)) continue;
      closing.price = (closing.price * closing.size + Number(f.px) * closes) / (closing.size + closes);
      closing.size += closes;
      closing.fee += (Number(f.fee) * closes) / Number(f.sz);
      if (f.time > closing.endedAt) Object.assign(closing, { endedAt: f.time, order: f.oid });
    }
    return closing.size > 0 ? closing : undefined;
  }

  /** What kind of order closed a trade that MATS did not close itself. Undefined when Hyperliquid does not say. */
  async whyClosed(closing: ExchangeClosing): Promise<'sl_tp' | 'tp_hit' | 'exchange_closed' | undefined> {
    try {
      const res = await hlRateLimitedFetch(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'orderStatus', user: this.walletAddress, oid: closing.order }),
      });
      const { order } = (await res.json()) as { order?: { order?: { orderType?: string } } };
      const kind = order?.order?.orderType;
      if (!kind) return undefined;
      return kind.startsWith('Stop') ? 'sl_tp' : kind.startsWith('Take Profit') ? 'tp_hit' : 'exchange_closed';
    } catch {
      return undefined;
    }
  }

  /** The open positions. Throws when a part of the exchange does not answer: half a list looks like closed trades. */
  private async readPositions(dexes: readonly string[]): Promise<Position[]> {
      const allPositions: Position[] = [];
      const silent: string[] = [];

      // Query each perp DEX clearinghouse
      for (const dex of dexes) {
        try {
          // v2.0.32: Omit dex field for default DEX ('') — HL API rejects dex: 0 or dex: ''
          const body: Record<string, unknown> = { type: 'clearinghouseState', user: this.walletAddress };
          if (dex) body['dex'] = dex;
          const res = await hlRateLimitedFetch(HL_INFO_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json() as {
            assetPositions?: Array<{
              position?: {
                coin: string;
                szi: string;
                entryPx: string;
                leverage?: { value: number };
                unrealizedPnl?: string;
                liquidationPx?: string;
                positionValue?: string;
              };
            }>;
          };
          if (!data?.assetPositions) continue;

          for (const ap of data.assetPositions) {
            const p = ap.position;
            if (!p || parseFloat(p.szi) === 0) continue;

            const size = parseFloat(p.szi);
            const entryPx = parseFloat(p.entryPx);
            const unrealizedPnl = parseFloat(p.unrealizedPnl ?? '0');
            const leverage = safeLeverage(p.leverage?.value ?? 1);

            allPositions.push({
              id: `${p.coin}-${this.walletAddress}`,
              symbol: p.coin,
              side: size > 0 ? 'buy' : 'sell',
              quantity: Math.abs(size),
              averageEntryPrice: entryPx,
              currentPrice: entryPx, // Will be updated by mark price polling
              unrealizedPnl,
              unrealizedPnlPct: entryPx > 0 ? unrealizedPnl / (Math.abs(size) * entryPx / leverage) : 0,
              realizedPnl: 0,
              leverage,
              openedAt: Date.now(), // until the account's history tells
              updatedAt: Date.now(),
              agentId: 'hyperliquid-real',
            } as Position);
          }
        } catch (err) {
          silent.push(dex || 'main');
          log.warn(`[getPositions] ${dex || 'main'} exchange did not answer: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (silent.length > 0) throw new Error(`Hyperliquid did not give the open positions (${silent.join(', ')})`);

      const fills = allPositions.length > 0 ? await this.lastFills() : [];
      for (const pos of allPositions) {
        const first = beginningOf(fills, pos);
        if (!first) continue;
        pos.openedAt = first.time;
        pos.openedByMats = this.isMatsOrder(first);
      }

      // v2.0.869-P2(主神 TG entry=cur 調查):用 allMids 批量更新 currentPrice——
      // 舊邏輯 currentPrice = entryPx(冇更新)——TG 顯示 entry=cur 但 PnL≠0(矛盾)
      // 更深層:SL/TP check 用 entryPx——SL/TP 永遠唔觸發——蝕死!
      // allMids 一次過攞所有 symbol 嘅 mid price——批量(慳 API call)
      // v2.0.870-P33(主神 TG entry=cur 再現調查):allMids 只覆蓋主 dex(948 symbol,
      // 零 xyz)——xyz 資產 currentPrice 永遠 = entryPx。修:逐 dex 攞 allMids
      // (主 dex 冇 dex 欄,xyz 傳 dex='xyz')合併,xyz 資產先有真 mid。
      try {
        const mergedMids: Record<string, string> = {};
        for (const dex of allPositions.length > 0 ? dexes : []) {
          const body: Record<string, unknown> = { type: 'allMids' };
          if (dex) body['dex'] = dex;
          const midsRes = await hlRateLimitedFetch(HL_INFO_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (!midsRes.ok) continue;
          const mids = await midsRes.json() as Record<string, string>;
          Object.assign(mergedMids, mids);
        }
        for (const pos of allPositions) {
          const mid = parseFloat(mergedMids[pos.symbol] ?? '');
          if (Number.isFinite(mid) && mid > 0) {
            pos.currentPrice = mid;
          }
        }
      } catch { /* 非致命——用 entryPx fallback */ }

      return allPositions;
  }

  /**
   * Get the user's most recent N fills from Hyperliquid (v2.0.19).
   * Uses the `userFillsByTime` REST endpoint. Returns fills newest-first.
   * Used to sync the UI Trade Records panel with the real exchange so the
   * user sees their actual Hyperliquid trade history (last 5 by default).
   */
  // v2.0.79: Short-lived fills cache
  private fillsCache: { value: any[]; ts: number; limit: number } | null = null;
  private static readonly FILLS_CACHE_TTL_MS = 10_000;
  private fillsInflight: Promise<any[]> | null = null;

  async getRecentFills(limit = 10): Promise<Array<{
    symbol: string;
    side: 'buy' | 'sell';
    price: number;
    size: number;
    timestamp: number;
    closedPnl: number;
    fee: number;
    dir: string;
  }>> {
    // v2.0.79: Return cached fills if fresh and same limit
    if (this.fillsCache && this.fillsCache.limit >= limit && (Date.now() - this.fillsCache.ts) < HyperliquidEngine.FILLS_CACHE_TTL_MS) {
      return this.fillsCache.value.slice(0, limit);
    }
    // v2.0.79: If a fetch is already in flight, await it
    if (this.fillsInflight) {
      return (await this.fillsInflight).slice(0, limit);
    }
    this.fillsInflight = this._fetchRecentFills(limit);
    try {
      return await this.fillsInflight;
    } finally {
      this.fillsInflight = null;
    }
  }

  private async _fetchRecentFills(limit = 10): Promise<Array<{
    symbol: string;
    side: 'buy' | 'sell';
    price: number;
    size: number;
    timestamp: number;
    closedPnl: number;
    fee: number;
    dir: string;
  }>> {
    try {
      // userFillsByTime requires startTime — HL API fails without it.
      // Query last 7 days to capture all recent fills.
      const startTime = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const res = await hlRateLimitedFetch(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'userFillsByTime', user: this.walletAddress, startTime }),
      });
      if (!res.ok) return [];
      // v2.0.78 FIX: HL userFillsByTime returns a BARE ARRAY, not { fills: [...] }.
      // Previous code read data.fills which was always undefined → empty array →
      // no fills ever reached the UI Trade Records panel.
      const raw = await res.json();
      const fills = (Array.isArray(raw) ? raw : (raw as { fills?: Array<{
        coin: string;
        side: string;
        px: string;
        sz: string;
        time: number;
        closedPnl: string;
        fee: string;
        dir: string;
      }> }).fills) ?? [];
      // Sort newest first (HL returns ascending), take the last `limit`.
      const sorted = fills.sort((a, b) => b.time - a.time).slice(0, limit);
      const result: Array<{ symbol: string; side: 'buy' | 'sell'; price: number; size: number; timestamp: number; closedPnl: number; fee: number; dir: string }> = sorted.map(f => ({
        symbol: f.coin,
        side: (f.side === 'B' ? 'buy' : 'sell') as 'buy' | 'sell',
        price: parseFloat(f.px ?? '0'),
        size: parseFloat(f.sz ?? '0'),
        timestamp: f.time,
        closedPnl: parseFloat(f.closedPnl ?? '0'),
        fee: parseFloat(f.fee ?? '0'),
        dir: f.dir,
      }));
      // v2.0.79: Cache the result
      this.fillsCache = { value: result, ts: Date.now(), limit };
      return result;
    } catch (err) {
      log.error(`_fetchRecentFills failed: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /**
   * v2.0.32: Update leverage for an asset on HL before placing an order.
   * HL uses per-asset leverage settings — the order itself doesn't specify leverage.
   * If we don't call this, HL uses the account's default (which may be 40x).
   */
  async updateLeverage(
    symbol: string,
    leverage: number,
    isCross: boolean = process.env['HL_MARGIN_MODE'] === 'cross',
  ): Promise<boolean> {
    try {
      const asset = await getAssetIndex(symbol);
      if (!asset) {
        log.warn(`updateLeverage: unknown asset ${symbol}`);
        return false;
      }

      const action = {
        type: 'updateLeverage',
        asset: asset.index,
        isCross,
        leverage,
      };

      const nonce = hlNonceStore.next();
      const signature = signL1Action(this.privateKeyHex, action, nonce);

      const res = await hlExchangeFetch(HL_EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, nonce, signature }),
      });

      const result = await res.json() as { status?: string; response?: { data?: { statuses?: Array<string | { error: string }> } } };
      if (result.status === 'ok') {
        log.info(`Leverage set: ${symbol} ${leverage}x ${isCross ? 'cross' : 'isolated'}`);
        return true;
      }
      log.warn(`updateLeverage failed: ${JSON.stringify(result)}`);
      return false;
    } catch (err) {
      log.warn(`updateLeverage error: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** The leverage an order really gets: no more than the market allows, and so that the stop comes before a forced closing. */
  async leverageFor(symbol: string, requested: number, stopLossBps: number): Promise<number | null> {
    const asset = await getAssetIndex(symbol);
    return asset ? (this.safeLeverageIn(asset, symbol, requested, stopLossBps)?.leverage ?? null) : null;
  }

  private safeLeverageIn(asset: AssetMeta, symbol: string, requested: number, stopLossBps: number): ReturnType<typeof safePerpLeverage> {
    return safePerpLeverage({
      requested,
      maxLeverage: asset.maxLeverage,
      maintenanceMarginBps: halfInitialMarginBps(asset.maxLeverage),
      takerFeeBps: Math.ceil(takerFeeRate(symbol) * 10_000),
      stopLossBps,
    });
  }

  /**
   * The answer to an order was lost, which does not mean that nothing was traded. An order at the market's price is
   * filled at once or never, so the account's history tells. Null when nothing was filled, or when it gives no answer.
   */
  private async whatBecameOf(cloid: string): Promise<OrderAnswer | null> {
    for (const wait of [500, 1_500, 3_000]) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      const parts = (await this.lastFills()).filter((f) => f.cloid === cloid);
      const size = parts.reduce((sum, f) => sum + Number(f.sz), 0);
      if (!(size > 0)) continue;
      this.ownedOrderIds.add(parts[0]!.oid);
      const price = parts.reduce((sum, f) => sum + Number(f.sz) * Number(f.px), 0) / size;
      return { success: true, orderId: String(parts[0]!.oid), filled: { size, price } };
    }
    return null;
  }

  async placeOrder(order: Order, stillWanted?: () => boolean): Promise<OrderAnswer> {
    return this.symbolLock.run(normalizeSymbol(order.symbol), () => this.placeOrderUnlocked(order, stillWanted));
  }

  private async placeOrderUnlocked(order: Order, stillWanted: () => boolean = () => true): Promise<OrderAnswer> {
    const cloid = makeMatsCloid();
    let sent = false;
    try {
      const asset = await getAssetIndex(order.symbol);
      if (!asset) {
        return { success: false, error: `Unknown asset: ${order.symbol}. Run meta refresh first.` };
      }

      const isBuy = order.side === 'buy';
      const szDecimals = asset.szDecimals;
      const sltp = this.stopLossTakeProfit.get(order.id as string);
      const isReduceOnly = order.metadata?.['reduceOnly'] === true || Boolean(sltp);

      // Default to isolated margin unless HL_MARGIN_MODE=cross is explicitly set.
      // For fresh entries, enforce liquidation-clears-stop safety before sending.
      if (!isReduceOnly) {
        const useCross = process.env['HL_MARGIN_MODE'] === 'cross';
        const rawDesired = Number(order.metadata?.['leverage'] ?? 10);
        const requestedLeverage = Number.isFinite(rawDesired) && rawDesired >= 1 ? rawDesired : 10;
        const rawStopBps = Number(order.metadata?.['stopLossBps']);
        const stopLossBps = Number.isInteger(rawStopBps) && rawStopBps > 0 && rawStopBps < 10_000
          ? rawStopBps
          : HL_STOP_LOSS_BPS;
        const safe = this.safeLeverageIn(asset, order.symbol, requestedLeverage, stopLossBps);
        if (!safe) {
          return {
            success: false,
            error: `Refused ${order.symbol}: isolated liquidation sits inside ${stopLossBps} bps stop-loss even at 1x leverage`,
          };
        }
        if (safe.lowered !== null) {
          log.warn(`[placeOrder] Leverage lowered for ${order.symbol}: ${requestedLeverage}x -> ${safe.leverage}x (${safe.lowered})`);
        }
        // Hyperliquid would otherwise use the account's old setting: up to 40x, with the whole account as deposit.
        if (!(await this.updateLeverage(order.symbol, safe.leverage, useCross))) {
          return {
            success: false,
            error: `Refused ${order.symbol}: Hyperliquid did not accept ${safe.leverage}x with ${useCross ? 'a shared' : 'its own'} deposit, so no order was sent`,
          };
        }
      }

      // Build order spec with exact Hyperliquid tick/lot rules and MATS cloid
      const orderSpec: Record<string, unknown> = {
        a: asset.index,
        b: isBuy,
        p: formatPriceForAsset(order.price, szDecimals, isBuy ? 'down' : 'up'),
        s: roundSize(numberToPlainDecimal(order.quantity), szDecimals),
        r: order.metadata?.['reduceOnly'] === true,
        t: { limit: { tif: 'Ioc' } }, // IOC for market-like execution
        c: cloid,
      };

      // Handle SL/TP orders
      if (sltp) {
        const triggerPx = sltp.sl ?? sltp.tp;
        const tpsl = sltp.sl ? 'sl' : 'tp';
        if (triggerPx) {
          const triggerDir: RoundingDirection = tpsl === 'sl'
            ? (isBuy ? 'down' : 'up')
            : (isBuy ? 'up' : 'down');
          const triggerPxStr = formatPriceForAsset(triggerPx, szDecimals, triggerDir);
          orderSpec['p'] = triggerMarketLimitPrice(triggerPxStr, isBuy ? 'buy' : 'sell', { kind: 'perp', szDecimals });
          orderSpec['t'] = {
            trigger: {
              isMarket: true,
              triggerPx: triggerPxStr,
              tpsl,
            },
          };
          orderSpec['r'] = true; // Reduce-only for SL/TP
        }
      }

      if (order.type === 'market') {
        // v2.0.136: Use the LIVE l2Book (best bid/ask) as the PRIMARY source for
        // the aggressive price, keyed by the canonical HL coin name (asset.name).
        // The previous code used allMids keyed by order.symbol, but order.symbol is
        // normalizeSymbol()'d to lowercase ('btc'), while HL's l2Book/allMids APIs
        // are CASE-SENSITIVE and require the canonical name ('BTC'). l2Book('btc')
        // returns null and allMids has no 'btc' key, so both price fetches silently
        // returned 0 and the order fell back to the decision price (~= mid). For a
        // SELL that mid sits just above the best bid -> no match -> HL rejected
        // with "Order could not immediately match against any resting orders".
        // xyz:SILVER worked only because normalizeSymbol preserves its case.
        //
        // Fix: use asset.name (canonical HL coin name) for both l2Book and
        // allMids. SELL -> price just below best bid; BUY -> just above best ask.
        // A 0.5% buffer absorbs book movement between fetch and submission.
        const hlCoin = asset.name; // canonical HL coin name (e.g. 'BTC', 'xyz:SILVER')
        let aggressivePx: number | null = null;
        try {
          const l2Res = await hlRateLimitedFetch(HL_INFO_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'l2Book', coin: hlCoin }),
          });
          if (l2Res.ok) {
            const l2Data = await l2Res.json() as { levels?: Array<Array<{ px: string; sz: string; n: number }>> };
            const bids = l2Data.levels?.[0];
            const asks = l2Data.levels?.[1];
            if (bids?.length && asks?.length) {
              const bestBid = parseFloat(bids[0]!.px);
              const bestAsk = parseFloat(asks[0]!.px);
              if (bestBid > 0 && bestAsk > 0) {
                aggressivePx = isBuy ? bestAsk * 1.005 : bestBid * 0.995;
                log.info(`[placeOrder] Using l2Book for ${hlCoin}: bestBid=$${bestBid.toFixed(2)} bestAsk=$${bestAsk.toFixed(2)} -> aggressive $${aggressivePx.toFixed(2)} (${isBuy ? 'BUY' : 'SELL'})`);
              }
            }
          }
        } catch { /* fall through to allMids fallback */ }

        if (aggressivePx === null) {
          const mid = await this.getMidPrice(hlCoin);
          if (mid > 0) {
            aggressivePx = isBuy ? mid * 1.05 : mid * 0.95;
            log.info(`[placeOrder] Using allMids mid for ${hlCoin}: $${mid.toFixed(2)} -> aggressive $${aggressivePx.toFixed(2)} (l2Book unavailable - STALE RISK)`);
          }
        }

        if (aggressivePx !== null) {
          orderSpec['p'] = formatPriceForAsset(aggressivePx, szDecimals, isBuy ? 'down' : 'up');
        }
      }

      if (!stillWanted()) return { success: false, error: PAUSED_BEFORE_ORDER };

      // Build signed action
      const action = {
        type: 'order',
        orders: [orderSpec],
        grouping: 'na',
      };

      const nonce = hlNonceStore.next();
      const signature = signL1Action(this.privateKeyHex, action, nonce);

      const payload: Record<string, unknown> = {
        action,
        nonce,
        signature,
      };

      sent = true;
      const res = await hlExchangeFetch(HL_EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const result = await res.json() as {
        status?: string;
        response?: {
          type?: string;
          data?: {
            statuses?: Array<{
              resting?: { oid: number };
              filled?: { oid: number; totalSz: string; avgPx: string };
              error?: string;
            }>;
          };
        };
      };

      const status = result.response?.data?.statuses?.[0];
      if (status?.error) {
        return { success: false, error: status.error };
      }

      // v2.0.32: Only treat FILLED orders as successful position opens.
      // A RESTING order (limit order on the book) does NOT create a position
      // yet — it may never fill. Returning success for resting orders caused
      // phantom paper mirrors to be created without real exchange positions.
      if (status?.filled?.oid) {
        this.ownedOrderIds.add(status.filled.oid);
        log.info(`Order filled: ${order.side} ${order.quantity} ${order.symbol} oid=${status.filled.oid} avgPx=${status.filled.avgPx}`);
        return {
          success: true,
          orderId: String(status.filled.oid),
          filled: { size: Number(status.filled.totalSz), price: Number(status.filled.avgPx) },
        };
      }

      if (status?.resting?.oid) {
        this.ownedOrderIds.add(status.resting.oid);
        log.info(`Order resting (not filled): ${order.side} ${order.quantity} ${order.symbol} oid=${status.resting.oid} — not creating mirror`);
        return { success: false, error: 'Order placed but not filled (resting on book). No position created.' };
      }

      return { success: false, error: `Unexpected response: ${JSON.stringify(result).slice(0, 200)}` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack?.split('\n').slice(0, 5).join('\n') : '';
      log.error(`placeOrder failed: ${msg}\n  symbol=${order.symbol} price=${order.price} qty=${order.quantity} side=${order.side}\n  ${stack}`);
      const found = sent ? await this.whatBecameOf(cloid) : null;
      if (found) log.warn(`The answer was lost, but the order was carried out: ${order.side} ${found.filled!.size} ${order.symbol} @ ${found.filled!.price}`);
      return found ?? { success: false, error: msg };
    } finally {
      // Whatever came of it: what was remembered about this market no longer counts.
      this.positionsCache = null;
      this.pendingOrders.delete(order.symbol.toLowerCase());
    }
  }

  async cancelOrder(orderId: string, symbol?: string): Promise<boolean> {
    try {
      if (!symbol) {
        log.warn(`cancelOrder(${orderId}): refused — symbol is required (never default to BTC/asset 0)`);
        return false;
      }
      const asset = await getAssetIndex(symbol);
      if (!asset) {
        log.warn(`cancelOrder(${orderId}): refused — unknown asset ${symbol}`);
        return false;
      }
      const oid = parseInt(orderId, 10);
      if (!Number.isSafeInteger(oid) || oid <= 0) {
        log.warn(`cancelOrder(${orderId}): refused — invalid orderId`);
        return false;
      }

      const action = {
        type: 'cancel',
        cancels: [{ a: asset.index, o: oid }],
      };

      const nonce = hlNonceStore.next();
      const signature = signL1Action(this.privateKeyHex, action, nonce);

      const res = await hlExchangeFetch(HL_EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, nonce, signature }),
      });

      const result = await res.json() as {
        response?: { data?: { statuses?: Array<string | { error: string }> } };
      };

      const status = result.response?.data?.statuses?.[0];
      return status === 'success';
    } catch (err) {
      log.error(`cancelOrder failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /**
   * v2.0.32: Cancel a specific order by oid with a known asset index.
   * More efficient than cancelOrder() which looks up the asset index.
   */
  async cancelOrderWithAsset(assetIdx: number, oid: number): Promise<boolean> {
    try {
      const action = {
        type: 'cancel',
        cancels: [{ a: assetIdx, o: oid }],
      };
      const nonce = hlNonceStore.next();
      const signature = signL1Action(this.privateKeyHex, action, nonce);
      const res = await hlExchangeFetch(HL_EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, nonce, signature }),
      });
      const result = await res.json() as {
        response?: { data?: { statuses?: Array<string | { error: string }> } };
      };
      const status = result.response?.data?.statuses?.[0];
      return status === 'success';
    } catch (err) {
      log.warn(`cancelOrderWithAsset failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /**
   * v2.0.32: Cancel all open orders for a specific symbol on HL.
   * Used before placing new SL/TP orders (to avoid duplicates) and before
   * closing a position (to avoid conflicts with existing trigger orders).
   */
  async cancelAllOrdersForSymbol(symbol: string): Promise<number> {
    return this.symbolLock.run(normalizeSymbol(symbol), () => this.cancelAllOrdersForSymbolUnlocked(symbol));
  }

  private async cancelAllOrdersForSymbolUnlocked(symbol: string): Promise<number> {
    try {
      const asset = await getAssetIndex(symbol);
      if (!asset) return 0;

      // Get open orders for both DEXs — only cancel orders owned by MATS (cloid or tracked oid)
      const openOrders = await this.getOpenOrders();
      const symbolAll = openOrders.filter(o =>
        o.coin.toLowerCase() === symbol.toLowerCase()
      );
      const symbolOrders = symbolAll.filter(o => this.isMatsOrder(o));
      const skippedManual = symbolAll.length - symbolOrders.length;
      if (skippedManual > 0) {
        log.warn(`⏭️ Skipping ${skippedManual} non-MATS open order(s) for ${symbol} (never cancel manual orders)`);
      }

      if (symbolOrders.length === 0) return 0;

      const cancels = symbolOrders.map(o => ({ a: asset.index, o: o.oid }));
      const action = {
        type: 'cancel',
        cancels,
      };

      const nonce = hlNonceStore.next();
      const signature = signL1Action(this.privateKeyHex, action, nonce);
      const res = await hlExchangeFetch(HL_EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, nonce, signature }),
      });

      const result = await res.json() as {
        response?: { data?: { statuses?: Array<string | { error: string }> } };
      };

      const cancelled = result.response?.data?.statuses?.filter(
        s => s === 'success'
      ).length ?? 0;

      if (cancelled > 0) {
        log.info(`🗑️ Cancelled ${cancelled} order(s) for ${symbol} on HL`);
      }
      return cancelled;
    } catch (err) {
      log.warn(`cancelAllOrdersForSymbol failed: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    }
  }

  async adjustPosition(
    positionId: string,
    sl?: number,
    tp?: number,
    knownPosition?: JustOpened,
  ): Promise<boolean> {
    // Only acquire symbolLock when positionId looks like a symbol (non-UUID) or normalize safely;
    // UUIDs won't match symbol keys, so serialize under normalized key consistently.
    const lockKey = normalizeSymbol(positionId);
    return this.symbolLock.run(lockKey, () => this.adjustPositionUnlocked(positionId, sl, tp, knownPosition));
  }

  private async adjustPositionUnlocked(
    positionId: string,
    sl?: number,
    tp?: number,
    knownPosition?: JustOpened,
  ): Promise<boolean> {
    if (!sl && !tp) {
      // Remove monitoring
      this.stopLossTakeProfit.delete(positionId);
      return true;
    }

    // Store SL/TP for monitoring
    this.stopLossTakeProfit.set(positionId, { sl, tp });
    log.info(`SL/TP set for ${positionId.slice(0, 8)}: SL=${sl} TP=${tp}`);

    // HL supports native trigger orders — place them if we have the position details
    try {
      const positions = await this.getPositions().catch((err: unknown) => {
        if (knownPosition) return [];
        throw err;
      });
      // v2.0.31: Match by symbol (passed from tradingManager) or by positionId
      let pos = positions.find(p => p.id === positionId)
        ?? positions.find(p => p.symbol.toLowerCase() === positionId.toLowerCase());
      if (!pos) {
        // v2.0.139: HL REST getPositions() has an indexing delay after a fill (WS
        // confirms within ~50ms but REST can lag 2-5s). Previously this returned
        // false → 3 retries failed → safety-close of a position that was actually
        // open + WS-confirmed (and the safety-close itself failed because it also
        // relied on REST). Fall back to the caller-provided knownPosition to place
        // SL/TP on the OPEN cycle without waiting for REST.
        if (knownPosition) {
          pos = asPosition(positionId, knownPosition);
          log.info(`[adjustPosition] ${pos.symbol}: REST lag — using caller-provided knownPosition (qty=${knownPosition.quantity}, side=${knownPosition.side}, entry=${knownPosition.averageEntryPrice}) to place SL/TP without waiting for REST indexing`);
        } else {
          log.warn(`Position ${positionId.slice(0, 20)} not found on exchange for SL/TP placement`);
          return false; // v2.0.33: return false so caller can retry or safety-close
        }
      }

      const asset = await getAssetIndex(pos.symbol);
      if (!asset) {
        log.warn(`Asset meta not found for ${pos.symbol} — cannot place native SL/TP on HL`);
        return false; // v2.0.33: return false so caller can retry or safety-close
      }

      const pxDecimals = asset.pxDecimals;
      const szDecimals = asset.szDecimals;
      log.info(`[adjustPosition] ${pos.symbol}: asset.index=${asset.index} pxDec=${pxDecimals} szDec=${szDecimals} qty=${pos.quantity} sl=${sl} tp=${tp}`);

      // v2.0.32: Safety check — SL must be on the correct side.
      // v2.0.54: SL can be on EITHER side of entry (trailing stop / profit-side
      // SL is allowed), BUT must be on the correct side of CURRENT MARK PRICE
      // to avoid immediate triggering:
      //   BUY (long): SL must be BELOW current price
      //   SELL (short): SL must be ABOVE current price
      // TP must be on the profit side of entry:
      //   BUY (long): TP > entry
      //   SELL (short): TP < entry
      if (sl && sl > 0) {
        const slOnLossSide = pos.side === 'buy' ? sl < pos.averageEntryPrice : sl > pos.averageEntryPrice;
        if (!slOnLossSide) {
          // SL is on profit side of entry — check if it's safe vs current price
          const slSafeVsPrice = pos.side === 'buy' ? sl < pos.currentPrice : sl > pos.currentPrice;
          if (!slSafeVsPrice) {
            // v2.0.71: Don't just reject — calculate a fallback SL at 2% from
            // current price on the correct side. An unprotected position is
            // worse than a slightly wider SL.
            const fallbackSL = pos.side === 'buy'
              ? pos.currentPrice * 0.98   // LONG: 2% below current
              : pos.currentPrice * 1.02;  // SHORT: 2% above current
            log.warn(`⚠️ SL $${sl.toFixed(2)} would trigger immediately for ${pos.side} ${pos.symbol} (current=$${pos.currentPrice.toFixed(2)}) — using fallback SL $${fallbackSL.toFixed(2)} (2% from current)`);
            sl = fallbackSL;
          } else {
            log.info(`📐 SL $${sl} is on profit side of entry $${pos.averageEntryPrice} for ${pos.side} ${pos.symbol} — trailing stop, valid (current=$${pos.currentPrice})`);
          }
        }
      }
      if (tp && tp > 0) {
        const tpCorrect = pos.side === 'buy' ? tp > pos.averageEntryPrice : tp < pos.averageEntryPrice;
        if (!tpCorrect) {
          log.error(`❌ TP $${tp} is on wrong side for ${pos.side} ${pos.symbol} (entry=$${pos.averageEntryPrice}) — NOT placing TP trigger`);
          tp = undefined;
        }
      }

      // v2.0.66: EARLY RETURN if nothing to place. Do NOT cancel existing
      // orders — the position must stay protected. Previously the cancel
      // block ran BEFORE this check, so invalid SL/TP would cancel old
      // orders and leave the position UNPROTECTED.
      if (!sl && !tp) {
        log.info(`⏭️ No valid SL/TP to place for ${pos.symbol} — keeping existing orders`);
        return true;
      }

      // Just placed: Hyperliquid's list of open orders may not show it yet.
      const market = pos.symbol.toLowerCase();
      const recent = this.pendingOrders.get(market);
      if (
        recent && Date.now() - recent.ts < this.PENDING_TTL_MS &&
        (!sl || (recent.sl !== undefined && within5Bps(recent.sl, sl))) &&
        (!tp || (recent.tp !== undefined && within5Bps(recent.tp, tp)))
      ) {
        return true;
      }

      const size = roundSize(numberToPlainDecimal(pos.quantity), asset.szDecimals);
      const closeSide = pos.side === 'buy' ? 'A' : 'B'; // A = selling, B = buying
      // Unknown when Hyperliquid does not answer: then the new order is placed and nothing is taken away.
      const existing = await this.getOpenOrders().catch(() => []);
      const ofThisTrade = existing.filter((o) => o.coin.toLowerCase() === market && o.side === closeSide && o.triggerPx);

      // The new order first, the old one after it: the trade is never without its stop.
      // What nobody asked for stays, and so does every order the user placed.
      const replace = async (kind: 'sl' | 'tp', price: number | undefined): Promise<boolean> => {
        if (!price || price <= 0) return true;
        const present = ofThisTrade.filter((o) => o.tpsl === kind);
        const right = present.find((o) => within5Bps(Number(o.triggerPx), price) && [Number(size), WHOLE_POSITION].includes(Number(o.sz)));
        if (!right && !(await this.placeTrigger(asset, pos, kind, price, size))) return false;
        for (const old of present) {
          if (old !== right && this.isMatsOrder(old)) await this.cancelOrderWithAsset(asset.index, old.oid);
        }
        return true;
      };
      const stopIsThere = await replace('sl', sl);
      const targetIsThere = await replace('tp', tp);
      if (stopIsThere && targetIsThere) this.pendingOrders.set(market, { sl, tp, ts: Date.now() });
      return stopIsThere && targetIsThere;
    } catch (err) {
      log.error(`Native SL/TP placement failed: ${err instanceof Error ? err.message : String(err)}`);
      return false; // v2.0.33: return false so caller can retry or safety-close
    }
  }

  /** One order that waits on the exchange until the price is reached, and can only make the position smaller. */
  private async placeTrigger(asset: AssetMeta, pos: Position, kind: 'sl' | 'tp', price: number, size: string): Promise<boolean> {
    const side = pos.side === 'buy' ? 'sell' : 'buy';
    const direction: RoundingDirection = (kind === 'sl') === (pos.side === 'buy') ? 'up' : 'down';
    const triggerPx = formatPriceForAsset(price, asset.szDecimals, direction);
    const action = {
      type: 'order',
      orders: [{
        a: asset.index,
        b: side === 'buy',
        p: triggerMarketLimitPrice(triggerPx, side, { kind: 'perp', szDecimals: asset.szDecimals }),
        s: size,
        r: true, // reduce-only
        t: { trigger: { isMarket: true, triggerPx, tpsl: kind } },
        c: makeMatsCloid(),
      }],
      grouping: 'na',
    };
    const nonce = hlNonceStore.next();
    const signature = signL1Action(this.privateKeyHex, action, nonce);
    const res = await hlExchangeFetch(HL_EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, nonce, signature }),
    });
    const answer = await res.json() as { response?: { data?: { statuses?: Array<string | { error?: string; resting?: { oid: number } }> } } };
    const status = answer.response?.data?.statuses?.[0];
    if (status === 'success' || (typeof status === 'object' && status.resting)) {
      if (typeof status === 'object' && status.resting) this.ownedOrderIds.add(status.resting.oid);
      log.info(`✅ ${kind === 'sl' ? 'Stop' : 'Target'} placed on Hyperliquid: ${pos.symbol} @ $${triggerPx}`);
      return true;
    }
    log.error(`❌ Hyperliquid refused the ${kind === 'sl' ? 'stop' : 'target'}: ${pos.symbol} @ $${triggerPx}: ${typeof status === 'object' ? status.error : JSON.stringify(answer).slice(0, 200)}`);
    return false;
  }

  async closePosition(symbol: string, justOpened?: JustOpened): Promise<boolean> {
    return this.symbolLock.run(normalizeSymbol(symbol), () => this.closePositionUnlocked(symbol, justOpened));
  }

  private async closePositionUnlocked(symbol: string, justOpened?: JustOpened): Promise<boolean> {
    try {
      let left = (await this.positionIn(symbol)) ?? (justOpened ? asPosition(symbol, justOpened) : null);
      // A thin market may take the order in parts.
      for (let attempt = 0; left && attempt < 3; attempt++) {
        const result = await this.placeOrderUnlocked({
          id: uuidv4(),
          symbol: left.symbol,
          side: left.side === 'buy' ? 'sell' : 'buy',
          type: 'market',
          quantity: left.quantity,
          price: left.currentPrice,
          status: 'pending',
          filledQuantity: 0,
          filledPrice: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          agentId: '' as Order['agentId'],
          metadata: { reduceOnly: true },
        });
        if (!result.success) return false; // the stop is still there
        const open = left.quantity - (result.filled?.size ?? left.quantity);
        if (open < left.quantity * 1e-6) break;
        left = await this.positionIn(symbol);
        if (left && attempt === 2) return false;
      }
      // The position is gone: its own stop and target have nothing left to do.
      await this.cancelAllOrdersForSymbolUnlocked(symbol);
      return true;
    } catch (err) {
      log.error(`closePosition failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /**
   * The stop and target the user set on Hyperliquid's own page for this trade, where MATS has none itself.
   * They count: MATS takes them over instead of putting its own beside them.
   */
  ownersStops(
    orders: Awaited<ReturnType<HyperliquidEngine['getOpenOrders']>>,
    position: { symbol: string; side: string; quantity: number },
  ): { sl?: number; tp?: number } {
    const closeSide = position.side === 'buy' ? 'A' : 'B';
    const here = orders.filter((o) => normalizeSymbol(o.coin) === normalizeSymbol(position.symbol) && o.side === closeSide && o.triggerPx);
    const set = (kind: 'sl' | 'tp') => {
      const ofKind = here.filter((o) => o.tpsl === kind);
      if (ofKind.some((o) => this.isMatsOrder(o))) return undefined;
      const whole = ofKind.find((o) => Number(o.sz) === WHOLE_POSITION || Number(o.sz) >= position.quantity * (1 - 1e-6));
      return whole ? Number(whole.triggerPx) : undefined;
    };
    return { sl: set('sl'), tp: set('tp') };
  }

  /**
   * v2.0.32: Get all open orders (including trigger/SL/TP orders) from HL.
   * Used to check if SL/TP trigger orders already exist on the exchange.
   * Queries both DEX 0 and xyz DEX, and throws when one does not answer: "no stop" must be the truth.
   */
  async getOpenOrders(): Promise<Array<{
    coin: string;
    side: string;
    orderType: string;
    limitPx: string;
    triggerPx?: string;
    tpsl?: string;
    sz: string;
    oid: number;
    cloid?: string;
    reduceOnly?: boolean;
  }>> {
    const allOrders: Array<{
      coin: string;
      side: string;
      orderType: string;
      limitPx: string;
      triggerPx?: string;
      tpsl?: string;
      sz: string;
      oid: number;
      cloid?: string;
      reduceOnly?: boolean;
    }> = [];

    for (const dex of [undefined, 'xyz']) {
        const body: Record<string, unknown> = { type: 'frontendOpenOrders', user: this.walletAddress };
        if (dex) body['dex'] = dex;
        const res = await hlRateLimitedFetch(HL_INFO_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`Hyperliquid did not give the open orders (HTTP ${res.status})`);
        const data = await res.json() as Array<{
          coin: string;
          side: string;
          sz: string;
          oid: number;
          limitPx: string;
          cloid?: string | null;
          reduceOnly?: boolean;
          isTrigger?: boolean;
          triggerPx?: string | null;
          orderType?: string | { limit?: { tif: string }; trigger?: { isMarket: boolean; triggerPx: string; tpsl: string } };
        }>;
        for (const o of data) {
          const triggerObj = typeof o.orderType === 'object' ? o.orderType?.trigger : undefined;
          const isTrig = Boolean(o.isTrigger) || Boolean(triggerObj);
          const rawTrigPx =
            triggerObj?.triggerPx ??
            (isTrig && o.triggerPx && parseFloat(o.triggerPx) > 0 ? o.triggerPx : undefined);
          const orderTypeStr = typeof o.orderType === 'string' ? o.orderType.toLowerCase() : '';
          const tpsl =
            triggerObj?.tpsl ??
            (orderTypeStr.includes('stop') ? 'sl' : orderTypeStr.includes('take profit') ? 'tp' : undefined);
          allOrders.push({
            coin: o.coin,
            side: o.side,
            orderType: isTrig ? 'trigger' : (o.reduceOnly ? 'trigger' : 'limit'),
            limitPx: o.limitPx,
            triggerPx: rawTrigPx ?? (o.reduceOnly ? o.limitPx : undefined),
            tpsl,
            sz: o.sz,
            oid: o.oid,
            cloid: typeof o.cloid === 'string' && o.cloid.length > 0 ? o.cloid : undefined,
            reduceOnly: Boolean(o.reduceOnly),
          });
        }
    }

    return allOrders;
  }

  /**
   * Check if any monitored SL/TP levels have been breached.
   * Called periodically by the trading manager.
   */
  async checkStopLossTakeProfit(currentPrices: Map<string, number>): Promise<Array<{ positionId: string; action: 'close'; reason: string }>> {
    const triggers: Array<{ positionId: string; action: 'close'; reason: string }> = [];

    for (const [positionId, sltp] of this.stopLossTakeProfit) {
      const positions = await this.getPositions();
      const pos = positions.find(p => p.id === positionId);
      if (!pos) {
        this.stopLossTakeProfit.delete(positionId);
        continue;
      }

      const currentPrice = currentPrices.get(pos.symbol) ?? pos.currentPrice;

      if (sltp.sl && pos.side === 'buy' && currentPrice <= sltp.sl) {
        triggers.push({ positionId, action: 'close', reason: `Stop-loss triggered: ${currentPrice} <= ${sltp.sl}` });
        this.stopLossTakeProfit.delete(positionId);
      } else if (sltp.sl && pos.side === 'sell' && currentPrice >= sltp.sl) {
        triggers.push({ positionId, action: 'close', reason: `Stop-loss triggered: ${currentPrice} >= ${sltp.sl}` });
        this.stopLossTakeProfit.delete(positionId);
      } else if (sltp.tp && pos.side === 'buy' && currentPrice >= sltp.tp) {
        triggers.push({ positionId, action: 'close', reason: `Take-profit triggered: ${currentPrice} >= ${sltp.tp}` });
        this.stopLossTakeProfit.delete(positionId);
      } else if (sltp.tp && pos.side === 'sell' && currentPrice <= sltp.tp) {
        triggers.push({ positionId, action: 'close', reason: `Take-profit triggered: ${currentPrice} <= ${sltp.tp}` });
        this.stopLossTakeProfit.delete(positionId);
      }
    }

    return triggers;
  }

  // ── Helpers ──

  private async getMidPrice(symbol: string): Promise<number> {
    try {
      const res = await hlRateLimitedFetch(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'allMids' }),
      });
      if (!res.ok) return 0;
      const data = await res.json() as Record<string, string>;
      return parseFloat(data[symbol] ?? '0');
    } catch {
      return 0;
    }
  }

  /** v2.0.873-P9-sltp-watch-attack: 公開批量 mid price getter——逐 dex allMids
   *  合併（主 DEX + xyz——WS activeAssetCtx 唔支援 xyz: 訂閱, markPriceMap 對
   *  xyz 永遠空——watcher 需要 xyz 權威價先唔會靜默失效）。一次過攞需要嘅
   *  symbols（慳 API call——唔可以 per-symbol 逐個 fetch）。 */
  async getMidPrices(symbols: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!Array.isArray(symbols) || symbols.length === 0) return out;
    const desired = new Set(symbols.map((s) => s.toLowerCase()));
    try {
      for (const dex of HyperliquidEngine.PERP_DEX_NAMES) {
        const body: Record<string, unknown> = { type: 'allMids' };
        if (dex) body['dex'] = dex;
        const res = await hlRateLimitedFetch(HL_INFO_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) continue;
        const data = await res.json() as Record<string, string>;
        for (const [coin, mid] of Object.entries(data)) {
          const k = coin.toLowerCase();
          if (!desired.has(k)) continue;
          const v = parseFloat(mid);
          if (Number.isFinite(v) && v > 0 && !out.has(k)) out.set(k, v);
        }
      }
    } catch { /* 非致命——caller 有 fallback */ }
    return out;
  }
}