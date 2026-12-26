// A small Hyperliquid for tests: it keeps positions and orders like the real one, answers the same
// questions, and remembers every moment at which an open position had no stop.

export interface FakeOrder {
  oid: number;
  coin: string;
  side: 'A' | 'B';
  sz: string;
  limitPx: string;
  triggerPx?: string;
  tpsl?: 'sl' | 'tp';
  cloid?: string;
  reduceOnly: boolean;
}

interface OrderAction {
  type: 'order';
  orders: Array<{ a: number; b: boolean; p: string; s: string; r: boolean; c?: string; t: { trigger?: { triggerPx: string; tpsl: 'sl' | 'tp' } } }>;
}
type Action = OrderAction | { type: 'cancel'; cancels: Array<{ a: number; o: number }> } | { type: 'updateLeverage'; asset: number; leverage: number };

export class FakeHyperliquid {
  readonly positions = new Map<string, { size: number; entry: number; leverage: number }>();
  orders: FakeOrder[] = [];
  readonly fills: Array<Record<string, unknown>> = [];
  readonly sent: Action[] = [];
  /** Every action after which an open position had no stop. */
  readonly unprotected: string[] = [];
  /** Return a reason to refuse an action, or 'network' to give no answer. */
  refuse: (action: Action) => string | null = () => null;
  /** Return true to carry an action out and lose the answer. */
  lost: (action: Action) => boolean = () => false;
  /** Return true to answer a question with an error. */
  silent: (question: { type: string; dex?: string }) => boolean = () => false;
  /** Runs while an answer is on its way back: the world moves in the meantime. */
  during: (asked: { type: string; dex?: string; action?: Action }) => unknown = () => undefined;
  /** The share of an order that finds a buyer or seller. */
  filled = 1;
  /** While true, the list of open trades still shows what was open before (the real one can be some seconds late). */
  set late(value: boolean) {
    this.shown = value ? new Map(this.positions) : null;
  }
  private shown: Map<string, { size: number; entry: number; leverage: number }> | null = null;
  private nextId = 1_000;
  private readonly leverage = new Map<string, number>();
  private readonly markets: Array<{ name: string; szDecimals: number; maxLeverage: number; price: number }>;

  constructor(markets: Array<{ name: string; szDecimals: number; maxLeverage?: number; price: number }>, private readonly balance = 1_000) {
    this.markets = markets.map((m) => ({ maxLeverage: 10, ...m }));
  }

  price(coin: string, price?: number): number {
    const market = this.markets.find((m) => m.name === coin)!;
    if (price !== undefined) market.price = price;
    return market.price;
  }

  /** The user trades on the exchange's own page, or with another program. */
  byHand(coin: string, buy: boolean, size: number): void {
    this.fill(coin, buy, size, this.price(coin));
  }

  /** The user's own order, placed on the exchange's page. */
  ownOrder(order: Omit<FakeOrder, 'oid' | 'reduceOnly' | 'limitPx'>): number {
    const oid = this.nextId++;
    this.orders.push({ reduceOnly: true, limitPx: order.triggerPx ?? '0', ...order, oid });
    return oid;
  }

  stops(coin: string): FakeOrder[] {
    return this.orders.filter((o) => o.coin === coin && o.tpsl === 'sl');
  }

  targets(coin: string): FakeOrder[] {
    return this.orders.filter((o) => o.coin === coin && o.tpsl === 'tp');
  }

  /** The stop (or the target) was reached: Hyperliquid closes the position by itself. */
  trigger(coin: string, price: number, kind: 'sl' | 'tp' = 'sl'): void {
    const position = this.positions.get(coin)!;
    const { oid, cloid } = this.orders.find((o) => o.coin === coin && o.tpsl === kind) ?? { oid: this.nextId++, cloid: undefined };
    this.kinds.set(oid, kind === 'sl' ? 'Stop Market' : 'Take Profit Market');
    this.fill(coin, position.size < 0, Math.abs(position.size), price, { oid, cloid });
  }
  private readonly kinds = new Map<number, string>();

  private byIndex(a: number) {
    const dex = a >= 110_000 ? 'xyz' : undefined;
    return this.listed(dex)[a >= 110_000 ? a - 110_000 : a]!;
  }

  private listed(dex?: string) {
    return this.markets.filter((m) => (dex ? m.name.startsWith(`${dex}:`) : !m.name.includes(':')));
  }

  private fill(coin: string, buy: boolean, size: number, price: number, order: { oid?: number; cloid?: string } = {}): void {
    const before = this.positions.get(coin);
    const signed = buy ? size : -size;
    const after = (before?.size ?? 0) + signed;
    const closing = before !== undefined && Math.sign(before.size) !== Math.sign(signed);
    this.fills.push({
      coin, side: buy ? 'B' : 'A', px: String(price), sz: String(size), time: Date.now(), fee: String(size * price * 0.00045),
      startPosition: String(before?.size ?? 0), oid: this.nextId++, ...order,
      closedPnl: closing ? String((price - before.entry) * -signed) : '0',
      dir: `${closing ? 'Close' : 'Open'} ${(closing ? before.size > 0 : buy) ? 'Long' : 'Short'}`,
    });
    if (Math.abs(after) < 1e-9) {
      this.positions.delete(coin);
      this.orders = this.orders.filter((o) => o.coin !== coin || !o.reduceOnly);
    } else {
      this.positions.set(coin, { size: after, entry: closing ? before.entry : price, leverage: this.leverage.get(coin) ?? 20 });
    }
  }

  private act(action: Action): unknown {
    this.sent.push(action);
    const refused = this.refuse(action);
    if (action.type === 'updateLeverage') {
      if (refused) return { status: 'err', response: refused };
      this.leverage.set(this.byIndex(action.asset).name, action.leverage);
      return { status: 'ok', response: { type: 'default' } };
    }
    const done = (statuses: unknown[]) => ({ status: 'ok', response: { type: action.type, data: { statuses } } });
    if (refused) return done([{ error: refused }]);
    if (action.type === 'cancel') {
      const ids = action.cancels.map((c) => ({ id: c.o, coin: this.byIndex(c.a).name }));
      return done(ids.map(({ id, coin }) => {
        const at = this.orders.findIndex((o) => o.oid === id && o.coin === coin);
        if (at < 0) return { error: 'Order was never placed, already canceled, or filled.' };
        this.orders.splice(at, 1);
        return 'success';
      }));
    }
    return done(action.orders.map((o) => {
      const market = this.byIndex(o.a);
      const oid = this.nextId++;
      if (o.t.trigger) {
        this.orders.push({ oid, coin: market.name, side: o.b ? 'B' : 'A', sz: o.s, limitPx: o.p, triggerPx: o.t.trigger.triggerPx, tpsl: o.t.trigger.tpsl, cloid: o.c, reduceOnly: true });
        return { resting: { oid } };
      }
      const size = Number((Number(o.s) * this.filled).toFixed(market.szDecimals));
      this.fill(market.name, o.b, size, market.price, { oid, cloid: o.c });
      return { filled: { oid, totalSz: String(size), avgPx: String(market.price) } };
    }));
  }

  private tell(question: { type: string; dex?: string; coin?: string; oid?: number }): unknown {
    const listed = this.listed(question.dex);
    const mine = (coin: string) => listed.some((m) => m.name === coin);
    switch (question.type) {
      case 'meta':
        return { universe: listed.map(({ name, szDecimals, maxLeverage }) => ({ name, szDecimals, maxLeverage })) };
      case 'allMids':
        return Object.fromEntries(listed.map((m) => [m.name, String(m.price)]));
      case 'l2Book': {
        const price = this.price(question.coin!);
        return { levels: [[{ px: String(price * 0.9999), sz: '1', n: 1 }], [{ px: String(price * 1.0001), sz: '1', n: 1 }]] };
      }
      case 'spotClearinghouseState':
        return { balances: [] };
      case 'clearinghouseState':
        return {
          marginSummary: { accountValue: String(question.dex ? 0 : this.balance), totalMarginUsed: '0' },
          withdrawable: String(question.dex ? 0 : this.balance),
          assetPositions: [...(this.shown ?? this.positions)].filter(([coin]) => mine(coin)).map(([coin, p]) => ({
            position: { coin, szi: String(p.size), entryPx: String(p.entry), leverage: { value: p.leverage }, unrealizedPnl: String((this.price(coin) - p.entry) * p.size) },
          })),
        };
      case 'orderStatus':
        return this.fills.some((f) => f['oid'] === question.oid)
          ? { status: 'order', order: { order: { oid: question.oid, orderType: this.kinds.get(question.oid!) ?? 'Market' }, status: 'filled' } }
          : { status: 'unknownOid' };
      case 'userFillsByTime':
        return this.fills;
      case 'userFills':
        return [...this.fills].reverse();
      case 'frontendOpenOrders':
        return this.orders.filter((o) => mine(o.coin)).map((o) => ({
          ...o, isTrigger: o.tpsl !== undefined, orderType: o.tpsl === 'sl' ? 'Stop Market' : o.tpsl === 'tp' ? 'Take Profit Market' : 'Limit',
        }));
      default:
        return {};
    }
  }

  readonly fetch = async (url: unknown, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { type: string; dex?: string; action?: Action };
    if (!String(url).endsWith('/exchange')) {
      const answer = this.silent(body) ? new Response('error', { status: 500 }) : new Response(JSON.stringify(this.tell(body)));
      await this.during(body);
      return answer;
    }
    if (this.refuse(body.action!) === 'network') throw new Error('no answer');
    const answer = this.act(body.action!);
    for (const [coin] of this.positions) {
      if (this.stops(coin).length === 0) this.unprotected.push(`${body.action!.type} ${coin}`);
    }
    await this.during(body);
    if (this.lost(body.action!)) throw new Error('the answer was lost');
    return new Response(JSON.stringify(answer));
  };
}
