// ─── Real orders on Hyperliquid ───
// Tells what is in the account and what is open, sends orders, and keeps the
// stop and the target of a trade on the exchange, where they work even when
// this computer is off. Nothing is decided here.
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api

import { randomUUID } from 'node:crypto';
import { askHyperliquid } from '../data/markets.ts';
import { normalizeSymbol } from '../data/symbols.ts';
import { createLogger } from '../observability/logger.ts';
import { AsyncKeyedLock } from '../utils/concurrency.ts';
import { hlExchangeFetch } from '../utils/hl-global-limiter.ts';
import { depositOf, leverageWithin, safeLeverage } from './amounts.ts';
import { feeRateIn } from './fees.ts';
import { FURTHEST } from './first-stops.ts';
import { hlNonceStore } from './hl-nonce.ts';
import { priceText, sizeText, worstPriceText } from './hl-numbers.ts';
import { signAction } from './hl-signing.ts';
import { PAUSED_BEFORE_ORDER, REAL_MONEY, type AccountBalance, type ExchangeClosing, type Order, type OrderAnswer, type OrderSide, type Position } from './types.ts';

const log = createLogger({ phase: 'hyperliquid' });

const EXCHANGE_URL = 'https://api.hyperliquid.xyz/exchange';
/** The two parts of the exchange MATS trades on: the main one and trade.xyz. */
const PARTS = ['', 'xyz'] as const;
/** The markets of trade.xyz are numbered from here on. */
const XYZ_NUMBERS = 110_000;
const FRESH_MS = 10_000;
const MARKETS_FRESH_MS = 5 * 60_000;
/** Hyperliquid's list of waiting orders can be some seconds behind. */
const JUST_PLACED_MS = 15_000;
/** Every order of MATS carries it: "mats" in front, the rest is random. */
const OUR_MARK = '0x6d617473';
/** Two prices closer than this are the same order. */
const SAME_PRICE = 0.0005;
/** The size of a stop that was set on Hyperliquid's own page for the trade as a whole. */
const WHOLE = 0;
/** An order at the market's price may be filled this far beyond the best offer, or beyond the last known price. */
const SLACK = 0.005;
const SLACK_WITHOUT_BOOK = 0.05;
/** A trade is only opened when the best offer is this close to the price it was sized with. */
const OPENING_WITHIN = 0.01;

const say = (err: unknown) => (err instanceof Error ? err.message : String(err));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const partOf = (symbol: string) => (symbol.includes(':') ? symbol.slice(0, symbol.indexOf(':')).toLowerCase() : '');
const sameMarket = (a: string, b: string) => normalizeSymbol(a) === normalizeSymbol(b);
const near = (a: number, b: number) => Math.abs(a - b) <= SAME_PRICE * Math.max(Math.abs(a), Math.abs(b));

/** One purchase or sale in the account's history. */
interface AccountFill {
  coin: string;
  /** A = sold, B = bought. */
  side: 'A' | 'B';
  px: string;
  sz: string;
  /** The position before it, negative when short. */
  startPosition: string;
  /** In dollars. */
  fee: string;
  closedPnl: string;
  dir: string;
  time: number;
  oid: number;
  cloid?: string;
}

/** An order that waits on the exchange. */
interface OpenOrder {
  coin: string;
  side: 'A' | 'B';
  sz: string;
  oid: number;
  cloid?: string;
  reduceOnly: boolean;
  limitPx: string;
  /** For a stop or a target: the price at which it wakes up. */
  triggerPx?: string;
  tpsl?: 'sl' | 'tp';
}

/** What the answer to the opening order said. The list of open positions can be some seconds behind it. */
export interface JustOpened {
  quantity: number;
  side: OrderSide;
  averageEntryPrice: number;
  currentPrice?: number;
}

const asPosition = (symbol: string, opened: JustOpened): Position => ({
  id: symbol,
  symbol,
  side: opened.side,
  quantity: opened.quantity,
  averageEntryPrice: opened.averageEntryPrice,
  currentPrice: opened.currentPrice ?? opened.averageEntryPrice,
  unrealizedPnl: 0,
  unrealizedPnlPct: 0,
  leverage: 1,
  openedAt: Date.now(),
  updatedAt: Date.now(),
  agentId: REAL_MONEY,
});

/**
 * The purchase or sale with which an open position began: before it there was none, or one in the other direction.
 * Undefined when the history (newest first) does not go back that far, or does not yet end at the present size.
 */
function beginningOf(fills: readonly AccountFill[], position: Pick<Position, 'symbol' | 'side' | 'quantity'>): AccountFill | undefined {
  const sign = position.side === 'buy' ? 1 : -1;
  const here = fills.filter((f) => f.coin === position.symbol);
  const endsNow = (f: AccountFill) => {
    const after = Number(f.startPosition) + (f.side === 'B' ? 1 : -1) * Number(f.sz);
    return Math.abs(after - sign * position.quantity) <= position.quantity * 1e-6;
  };
  if (!here.some((f) => f.time === here[0]!.time && endsNow(f))) return undefined;
  return here.find((f) => Math.sign(Number(f.startPosition)) !== sign);
}

// ─── The numbers of the markets ───

interface Listed {
  name: string;
  number: number;
  szDecimals: number;
  /** The most that may be borrowed here. */
  most: number;
}

const listed = new Map<string, Listed>();
let listedAt = 0;
let listing: Promise<void> | null = null;

async function readListed(): Promise<void> {
  const parts = await Promise.allSettled(PARTS.map((dex) => askHyperliquid({ type: 'meta', ...(dex && { dex }) })));
  parts.forEach((part, i) => {
    if (part.status === 'rejected') return log.warn(`The list of markets did not come: ${say(part.reason)}`);
    const { universe } = part.value as { universe: Array<{ name: string; szDecimals: number; maxLeverage: number }> };
    universe.forEach((m, n) => listed.set(m.name.toLowerCase(), { name: m.name, number: n + (i === 0 ? 0 : XYZ_NUMBERS), szDecimals: m.szDecimals, most: m.maxLeverage }));
  });
  // A part that is missing is asked for again next time.
  if (parts.every((p) => p.status === 'fulfilled')) listedAt = Date.now();
}

async function marketOf(symbol: string): Promise<Listed | null> {
  if (Date.now() - listedAt > MARKETS_FRESH_MS) await (listing ??= readListed().finally(() => (listing = null)));
  return listed.get(symbol.toLowerCase()) ?? null;
}

/** An answer counts for ten seconds, and whoever asks in the meantime gets the same one. */
class Remembered<T> {
  private kept: { at: number; answer: Promise<T> } | null = null;

  constructor(private readonly ask: () => Promise<T>) {}

  get(): Promise<T> {
    if (this.kept && Date.now() - this.kept.at < FRESH_MS) return this.kept.answer;
    const kept = { at: Date.now(), answer: this.ask() };
    this.kept = kept;
    kept.answer.catch(() => {
      if (this.kept === kept) this.kept = null;
    });
    return kept.answer;
  }

  forget(): void {
    this.kept = null;
  }
}

interface ClearingState {
  marginSummary?: { accountValue?: string; totalMarginUsed?: string };
  withdrawable?: string;
  assetPositions?: Array<{ position?: { coin: string; szi: string; entryPx: string; leverage?: { value: number }; unrealizedPnl?: string } }>;
}

export class HyperliquidEngine {
  readonly account: string;
  private readonly privateKey: string;
  /** Opening, closing and moving a stop in one market never overlap. */
  private readonly inMarket = new AsyncKeyedLock();
  private readonly justPlaced = new Map<string, { sl?: number; tp?: number; at: number }>();
  /** Beside the mark: the numbers of the orders this program has sent. */
  private readonly ourOrders = new Set<number>();
  private readonly balance = new Remembered(() => this.readBalance());
  private readonly positions = new Remembered(() => this.readPositions(PARTS));
  private readonly fills = new Remembered(() => this.readFills());

  constructor(account: string, privateKey: string) {
    this.account = account;
    this.privateKey = privateKey;
  }

  /** After something has changed: ask again. */
  clearCaches(): void {
    for (const answer of [this.balance, this.positions, this.fills]) answer.forget();
  }

  // ─── Reading ───

  /** Of the account itself, everything that is open included. */
  getBalance(): Promise<AccountBalance> {
    return this.balance.get();
  }

  /** The open positions. Throws when a part of the exchange does not answer: half a list looks like closed trades. */
  getPositions(): Promise<Position[]> {
    return this.positions.get();
  }

  /** What is open in this one market, asked now. Only the part of the exchange that lists it has to answer. */
  async positionIn(symbol: string): Promise<Position | null> {
    return (await this.readPositions([partOf(symbol)])).find((p) => sameMarket(p.symbol, symbol)) ?? null;
  }

  private state(dex: string): Promise<ClearingState> {
    return askHyperliquid({ type: 'clearinghouseState', user: this.account, ...(dex && { dex }) }) as Promise<ClearingState>;
  }

  /** A part that did not answer is unknown, not zero: adding the rest up would show, and size orders from, a wrong balance. */
  private async readBalance(): Promise<AccountBalance> {
    const spot = askHyperliquid({ type: 'spotClearinghouseState', user: this.account }) as Promise<{ balances?: Array<{ coin: string; total: string; hold: string }> }>;
    const [usdc, ...parts] = await Promise.all([
      spot.then((s) => s.balances?.find((b) => b.coin === 'USDC')),
      ...PARTS.map((dex) => this.state(dex)),
    ]);
    const sum = (read: (part: ClearingState) => string | undefined) => parts.reduce((total, part) => total + (Number(read(part)) || 0), 0);
    const cash = usdc ? Number(usdc.total) - Number(usdc.hold) : 0;
    return {
      free: sum((p) => p.withdrawable) + cash,
      marginUsed: sum((p) => p.marginSummary?.totalMarginUsed),
      total: sum((p) => p.marginSummary?.accountValue) + cash,
      unrealizedPnl: parts.flatMap((p) => p.assetPositions ?? []).reduce((total, p) => total + (Number(p.position?.unrealizedPnl) || 0), 0),
    };
  }

  private async readPositions(dexes: readonly string[]): Promise<Position[]> {
    const states = await Promise.all(dexes.map((dex) => this.state(dex)));
    const open = states.flatMap((s) => s.assetPositions ?? []).flatMap(({ position: p }): Position[] => {
      const size = Number(p?.szi);
      if (!p || !size) return [];
      const entry = Number(p.entryPx);
      const gain = Number(p.unrealizedPnl) || 0;
      const trade = { side: size > 0 ? 'buy' : 'sell', quantity: Math.abs(size), averageEntryPrice: entry, leverage: safeLeverage(p.leverage?.value) } as const;
      return [
        {
          ...trade,
          id: `${p.coin}-${this.account}`,
          symbol: p.coin,
          // Hyperliquid counts the gain at the mark price: that one is meant here.
          currentPrice: entry + gain / size,
          unrealizedPnl: gain,
          unrealizedPnlPct: gain / depositOf(trade),
          openedAt: Date.now(), // until the account's history tells
          updatedAt: Date.now(),
          agentId: REAL_MONEY,
        },
      ];
    });
    const fills = open.length > 0 ? await this.lastFills() : [];
    for (const position of open) {
      const first = beginningOf(fills, position);
      if (!first) continue;
      position.openedAt = first.time;
      position.openedByMats = this.isOurs(first);
    }
    return open;
  }

  private isOurs(order: { oid: number; cloid?: string | null }): boolean {
    return order.cloid?.toLowerCase().startsWith(OUR_MARK) === true || this.ourOrders.has(order.oid);
  }

  /** The account's last 2,000 purchases and sales, newest first. Empty when Hyperliquid does not answer. */
  private async lastFills(): Promise<AccountFill[]> {
    try {
      const fills = (await askHyperliquid({ type: 'userFills', user: this.account })) as AccountFill[];
      return fills.sort((a, b) => b.time - a.time);
    } catch (err) {
      log.warn(`The history of the account did not come: ${say(err)}`);
      return [];
    }
  }

  private async readFills(): Promise<AccountFill[]> {
    const fills = await askHyperliquid({ type: 'userFillsByTime', user: this.account, startTime: Date.now() - 7 * 86_400_000 });
    return (Array.isArray(fills) ? (fills as AccountFill[]) : []).sort((a, b) => b.time - a.time);
  }

  /**
   * How a trade was closed, all parts as one: size, average price and whole fee. An order that closed it and opened
   * one in the other direction counts with the part that closed. It ends where nothing is left of it: what comes after
   * that is another trade. Undefined when nothing of it was sold since then.
   */
  async closingOf(trade: { symbol: string; side: string }, since: number): Promise<ExchangeClosing | undefined> {
    const sign = trade.side === 'buy' ? 1 : -1;
    const closing: ExchangeClosing = { price: 0, size: 0, fee: 0, endedAt: 0, order: 0 };
    const left = (f: AccountFill) => Math.abs(Number(f.startPosition));
    const here = (await this.lastFills()).filter((f) => f.time >= since && sameMarket(f.coin, trade.symbol));
    for (const f of here.toSorted((a, b) => a.time - b.time || left(b) - left(a))) {
      const closes = f.side === (sign > 0 ? 'A' : 'B') && Math.sign(Number(f.startPosition)) === sign ? Math.min(Number(f.sz), left(f)) : 0;
      if (closes <= 0) continue;
      closing.price = (closing.price * closing.size + Number(f.px) * closes) / (closing.size + closes);
      closing.size += closes;
      closing.fee += (Number(f.fee) * closes) / Number(f.sz);
      Object.assign(closing, { endedAt: f.time, order: f.oid });
      if (left(f) - closes <= left(f) * 1e-6) break;
    }
    return closing.size > 0 ? closing : undefined;
  }

  /** What kind of order closed a trade that MATS did not close itself. Undefined when Hyperliquid does not say. */
  async whyClosed(closing: ExchangeClosing): Promise<'sl_tp' | 'tp_hit' | 'exchange_closed' | undefined> {
    try {
      const { order } = (await askHyperliquid({ type: 'orderStatus', user: this.account, oid: closing.order })) as { order?: { order?: { orderType?: string } } };
      const kind = order?.order?.orderType;
      if (!kind) return undefined;
      return kind.startsWith('Stop') ? 'sl_tp' : kind.startsWith('Take Profit') ? 'tp_hit' : 'exchange_closed';
    } catch {
      return undefined;
    }
  }

  /** What waits on the exchange, in all markets or on the side of it that lists this one. Throws when it does not answer: "no stop" must be the truth. */
  async getOpenOrders(symbol?: string): Promise<OpenOrder[]> {
    type Raw = Omit<OpenOrder, 'tpsl'> & { cloid?: string | null; isTrigger?: boolean; orderType?: string };
    const asked = symbol === undefined ? PARTS : [partOf(symbol)];
    const parts = await Promise.all(asked.map((dex) => askHyperliquid({ type: 'frontendOpenOrders', user: this.account, ...(dex && { dex }) }) as Promise<Raw[]>));
    return parts.flat().map(({ coin, side, sz, oid, cloid, reduceOnly, limitPx, isTrigger, triggerPx, orderType = '' }) => ({
      coin,
      side,
      sz,
      oid,
      ...(cloid && { cloid }),
      reduceOnly: Boolean(reduceOnly),
      limitPx,
      ...(isTrigger && Number(triggerPx) > 0 && { triggerPx }),
      ...(isTrigger && /^stop/i.test(orderType) && { tpsl: 'sl' as const }),
      ...(isTrigger && /^take profit/i.test(orderType) && { tpsl: 'tp' as const }),
    }));
  }

  // ─── Orders ───

  private async send(action: Record<string, unknown>): Promise<{ status?: string; response?: unknown }> {
    const nonce = hlNonceStore.next();
    const res = await hlExchangeFetch(EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, nonce, signature: signAction(this.privateKey, action, nonce) }),
    });
    return (await res.json()) as { status?: string; response?: unknown };
  }

  private firstStatus(answer: { response?: unknown }): unknown {
    return (answer.response as { data?: { statuses?: unknown[] } } | undefined)?.data?.statuses?.[0];
  }

  /** What an order may really borrow: no more than the market allows, and so that the stop comes before a forced closing. */
  async leverageFor(symbol: string, asked: number): Promise<number | null> {
    const market = await marketOf(symbol);
    return market && leverageWithin(asked, { most: market.most, feeRate: feeRateIn(symbol) }, FURTHEST);
  }

  /** `stillWanted` is asked before anything is sent, and again as the last thing before the order leaves. */
  placeOrder(order: Order, stillWanted: () => boolean = () => true): Promise<OrderAnswer> {
    return this.inMarket.run(normalizeSymbol(order.symbol), () => this.place(order, stillWanted));
  }

  private async place(order: Order, stillWanted: () => boolean = () => true): Promise<OrderAnswer> {
    const cloid = `${OUR_MARK}${randomUUID().replaceAll('-', '').slice(0, 24)}`;
    let sent = false;
    try {
      const market = await marketOf(order.symbol);
      if (!market) return { success: false, error: `Hyperliquid does not know the market ${order.symbol}` };
      const worst = await this.limitOf(market.name, order);
      if (worst === null) return { success: false, error: `${market.name}: the offers did not come, or are too far from the last known price ${order.price}, so no order was sent` };
      if (!stillWanted()) return { success: false, error: PAUSED_BEFORE_ORDER };
      const refused = order.reduceOnly ? null : await this.setLeverage(market, order);
      if (refused) return { success: false, error: refused };
      const buying = order.side === 'buy';
      const action = {
        type: 'order',
        orders: [
          {
            a: market.number,
            b: buying,
            p: priceText(worst, market.szDecimals, buying ? 'down' : 'up'),
            s: sizeText(order.quantity, market.szDecimals),
            r: order.reduceOnly === true,
            t: { limit: { tif: 'Ioc' } }, // filled at once or not at all
            c: cloid,
          },
        ],
        grouping: 'na',
      };
      if (!stillWanted()) return { success: false, error: PAUSED_BEFORE_ORDER };
      sent = true;
      const answer = await this.send(action);
      const status = this.firstStatus(answer) as { error?: string; filled?: { oid: number; totalSz: string; avgPx: string } } | undefined;
      if (!status?.filled) return { success: false, error: status?.error ?? `Hyperliquid answered: ${JSON.stringify(answer).slice(0, 200)}` };
      const { oid, totalSz, avgPx } = status.filled;
      this.ourOrders.add(oid);
      log.info(`Order filled: ${order.side} ${totalSz} ${market.name} @ ${avgPx}`);
      return { success: true, orderId: String(oid), filled: { size: Number(totalSz), price: Number(avgPx) } };
    } catch (err) {
      log.error(`The order ${order.side} ${order.quantity} ${order.symbol} failed: ${say(err)}`);
      const found = sent ? await this.whatBecameOf(cloid) : null;
      if (found) log.warn(`The answer was lost, but the order was carried out: ${order.side} ${found.filled!.size} ${order.symbol} @ ${found.filled!.price}`);
      return found ?? { success: false, error: say(err) };
    } finally {
      // Whatever came of it: what was remembered no longer counts.
      this.clearCaches();
      this.justPlaced.delete(normalizeSymbol(order.symbol));
    }
  }

  /** Hyperliquid would otherwise use the account's old setting: up to 40x, with the whole account as deposit. */
  private async setLeverage(market: Listed, order: Order): Promise<string | null> {
    const asked = order.leverage ?? 1;
    const leverage = leverageWithin(asked, { most: market.most, feeRate: feeRateIn(market.name) }, FURTHEST);
    if (leverage === null) return `Refused ${market.name}: the exchange would close the trade before its stop, even without borrowed money`;
    if (leverage < asked) log.warn(`${market.name}: ${leverage}x instead of ${asked}x, so that the stop comes before a forced closing`);
    // Every trade has a deposit of its own: the most one trade can lose is that.
    const answer = await this.send({ type: 'updateLeverage', asset: market.number, isCross: false, leverage }).catch((err: unknown) => ({ status: 'err', response: say(err) }));
    if (answer.status === 'ok') return null;
    return `Refused ${market.name}: Hyperliquid did not accept ${leverage}x, so no order was sent (${JSON.stringify(answer.response).slice(0, 120)})`;
  }

  /**
   * The worst price an order takes: a little beyond the best offer of this moment. Closing works without the offers
   * too. Opening does not: null when they do not come, or when the last known price, with which the amount was worked
   * out, turns out to be old. The trade would be larger than the owner allows, and at a price nobody has judged.
   */
  private async limitOf(coin: string, { side, price, reduceOnly }: Order): Promise<number | null> {
    const way = side === 'buy' ? 1 : -1;
    let best = 0;
    try {
      const { levels } = (await askHyperliquid({ type: 'l2Book', coin })) as { levels?: Array<Array<{ px: string }>> };
      best = Number(levels?.[side === 'buy' ? 1 : 0]?.[0]?.px);
    } catch (err) {
      log.warn(`${coin}: the offers did not come: ${say(err)}`);
    }
    if (!reduceOnly && !(Math.abs(best / price - 1) <= OPENING_WITHIN)) return null;
    return best > 0 ? best * (1 + way * SLACK) : price * (1 + way * SLACK_WITHOUT_BOOK);
  }

  /**
   * The answer to an order was lost, which does not mean that nothing was traded. An order at the market's price is
   * filled at once or never, so the account's history tells. Null when nothing was filled, or when it gives no answer.
   */
  private async whatBecameOf(cloid: string): Promise<OrderAnswer | null> {
    for (const pause of [500, 1_500, 3_000]) {
      await wait(pause);
      const parts = (await this.lastFills()).filter((f) => f.cloid === cloid);
      const size = parts.reduce((sum, f) => sum + Number(f.sz), 0);
      if (!(size > 0)) continue;
      this.ourOrders.add(parts[0]!.oid);
      const price = parts.reduce((sum, f) => sum + Number(f.sz) * Number(f.px), 0) / size;
      return { success: true, orderId: String(parts[0]!.oid), filled: { size, price } };
    }
    return null;
  }

  /** Closes what is open in this market. False when some of it stays open; its stop then stays too. */
  closePosition(symbol: string, justOpened?: JustOpened): Promise<boolean> {
    return this.inMarket.run(normalizeSymbol(symbol), async () => {
      try {
        let known = justOpened;
        const stillOpen = async () => (await this.positionIn(symbol)) ?? (known ? asPosition(symbol, known) : null);
        let left = await stillOpen();
        // A thin market may take the order in parts.
        for (let attempt = 0; left && attempt < 3; attempt++) {
          const { symbol: coin, quantity, currentPrice } = left;
          const answer = await this.place({ symbol: coin, side: left.side === 'buy' ? 'sell' : 'buy', quantity, price: currentPrice, reduceOnly: true });
          if (!answer.success) return false;
          const rest = quantity - (answer.filled?.size ?? quantity);
          if (rest < quantity * 1e-6) break;
          // A list that does not show the trade yet does not mean that nothing is left of it.
          if (known) known = { ...known, quantity: rest };
          left = await stillOpen();
          if (left && attempt === 2) return false;
        }
        // The position is gone: its stop and its target have nothing left to do.
        await this.cancelOurOrders(symbol);
        return true;
      } catch (err) {
        log.error(`${symbol} could not be closed: ${say(err)}`);
        return false;
      }
    });
  }

  // ─── The stop and the target ───

  /**
   * Sees to it that exactly this stop and this target wait on the exchange. The new order comes first and the old one
   * goes after it: the trade is never without its stop. Orders the user has placed are never touched.
   */
  setStops(symbol: string, wanted: { sl?: number; tp?: number }, justOpened?: JustOpened): Promise<boolean> {
    return this.inMarket.run(normalizeSymbol(symbol), async () => {
      try {
        const open = await this.getPositions().catch((err: unknown) => {
          if (justOpened) return [];
          throw err;
        });
        const trade = open.find((p) => sameMarket(p.symbol, symbol)) ?? (justOpened ? asPosition(symbol, justOpened) : null);
        const market = await marketOf(symbol);
        if (!trade || !market) {
          log.warn(`${symbol}: there is no open trade on Hyperliquid to protect`);
          return false;
        }
        const { sl, tp } = this.sensible(trade, wanted);
        if (!sl && !tp) return true;
        const key = normalizeSymbol(symbol);
        const recent = this.justPlaced.get(key);
        const same = (a: number | undefined, b: number | undefined) => !b || (a !== undefined && near(a, b));
        if (recent && Date.now() - recent.at < JUST_PLACED_MS && same(recent.sl, sl) && same(recent.tp, tp)) return true;

        const size = sizeText(trade.quantity, market.szDecimals);
        const closing = trade.side === 'buy' ? 'A' : 'B';
        // Unknown when Hyperliquid does not answer: then the new order is placed and nothing is taken away.
        const waiting = (await this.getOpenOrders(symbol).catch(() => [])).filter((o) => sameMarket(o.coin, symbol) && o.side === closing && o.triggerPx);
        const replace = async (kind: 'sl' | 'tp', price: number | undefined): Promise<boolean> => {
          if (!price) return true; // nobody asked to change it
          const present = waiting.filter((o) => o.tpsl === kind);
          const right = present.find((o) => near(Number(o.triggerPx), price) && [Number(size), WHOLE].includes(Number(o.sz)));
          if (!right && !(await this.placeTrigger(market, trade, kind, price, size))) return false;
          const old = present.filter((o) => o !== right && this.isOurs(o));
          if (old.length > 0) await this.cancel(market, old);
          return true;
        };
        const stopIsThere = await replace('sl', sl);
        const targetIsThere = await replace('tp', tp);
        if (stopIsThere && targetIsThere) this.justPlaced.set(key, { sl, tp, at: Date.now() });
        return stopIsThere && targetIsThere;
      } catch (err) {
        log.error(`${symbol}: the stop could not be placed: ${say(err)}`);
        return false;
      }
    });
  }

  /** A stop in the gain that the price has already passed would close the trade at once: it goes 2 % away instead. A target in the loss is none. */
  private sensible(trade: Position, { sl, tp }: { sl?: number; tp?: number }): { sl?: number; tp?: number } {
    const way = trade.side === 'buy' ? 1 : -1;
    const passed = sl !== undefined && way * (sl - trade.averageEntryPrice) >= 0 && way * (trade.currentPrice - sl) <= 0;
    const wrong = tp !== undefined && way * (tp - trade.averageEntryPrice) <= 0;
    if (passed) log.warn(`${trade.symbol}: the price has already passed the new stop ${sl}, it goes 2 % away from the price instead`);
    if (wrong) log.error(`${trade.symbol}: ${tp} is no target for this trade`);
    return { sl: passed ? trade.currentPrice * (1 - way * 0.02) : sl, tp: wrong ? undefined : tp };
  }

  /** One order that waits on the exchange until the price is reached, and can only make the position smaller. */
  private async placeTrigger(market: Listed, trade: Position, kind: 'sl' | 'tp', price: number, size: string): Promise<boolean> {
    const side = trade.side === 'buy' ? 'sell' : 'buy';
    const triggerPx = priceText(price, market.szDecimals, (kind === 'sl') === (trade.side === 'buy') ? 'up' : 'down');
    const answer = await this.send({
      type: 'order',
      orders: [
        {
          a: market.number,
          b: side === 'buy',
          p: worstPriceText(triggerPx, side, market.szDecimals),
          s: size,
          r: true,
          t: { trigger: { isMarket: true, triggerPx, tpsl: kind } },
          c: `${OUR_MARK}${randomUUID().replaceAll('-', '').slice(0, 24)}`,
        },
      ],
      grouping: 'na',
    });
    const status = this.firstStatus(answer) as 'success' | { error?: string; resting?: { oid: number } } | undefined;
    const name = kind === 'sl' ? 'stop' : 'target';
    if (status === 'success' || (typeof status === 'object' && status.resting)) {
      if (typeof status === 'object') this.ourOrders.add(status.resting!.oid);
      log.info(`The ${name} waits on Hyperliquid: ${market.name} @ ${triggerPx}`);
      return true;
    }
    log.error(`Hyperliquid refused the ${name} of ${market.name} @ ${triggerPx}: ${typeof status === 'object' ? status.error : JSON.stringify(answer).slice(0, 200)}`);
    return false;
  }

  /** How many are gone. */
  private async cancel(market: Listed, orders: readonly OpenOrder[]): Promise<number> {
    try {
      const answer = await this.send({ type: 'cancel', cancels: orders.map((o) => ({ a: market.number, o: o.oid })) });
      const statuses = (answer.response as { data?: { statuses?: unknown[] } } | undefined)?.data?.statuses ?? [];
      return statuses.filter((s) => s === 'success').length;
    } catch (err) {
      log.warn(`${market.name}: old orders could not be taken back: ${say(err)}`);
      return 0;
    }
  }

  /** Takes back what MATS has waiting in this market; never an order of the user. */
  async cancelOurOrders(symbol: string): Promise<number> {
    const market = await marketOf(symbol);
    const ours = market ? (await this.getOpenOrders(symbol).catch(() => [])).filter((o) => sameMarket(o.coin, symbol) && this.isOurs(o)) : [];
    return market && ours.length > 0 ? this.cancel(market, ours) : 0;
  }

  /**
   * The stop and target the user set on Hyperliquid's own page for this trade, where MATS has none itself.
   * They count: MATS takes them over instead of putting its own beside them.
   */
  ownersStops(orders: readonly OpenOrder[], trade: Pick<Position, 'symbol' | 'side' | 'quantity'>): { sl?: number; tp?: number } {
    const closing = trade.side === 'buy' ? 'A' : 'B';
    const set = (kind: 'sl' | 'tp') => {
      const present = orders.filter((o) => sameMarket(o.coin, trade.symbol) && o.side === closing && o.tpsl === kind);
      if (present.some((o) => this.isOurs(o))) return undefined;
      const whole = present.find((o) => Number(o.sz) === WHOLE || Number(o.sz) >= trade.quantity * (1 - 1e-6));
      return whole ? Number(whole.triggerPx) : undefined;
    };
    return { sl: set('sl'), tp: set('tp') };
  }
}
