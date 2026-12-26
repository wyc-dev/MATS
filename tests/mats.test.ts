// The whole program with a played world around it: what a look leads to, what
// never waits for the team, and what the page may ask.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { candleCache } from '../src/data/candle-cache.ts';
import { routesOf } from '../src/runtime/routes.ts';
import { Refusal } from '../src/server.ts';
import { HOUR } from '../src/team/conditions.ts';
import { PAUSED_BEFORE_ORDER } from '../src/trading/types.ts';
import { newFolder, playedMats } from './played.ts';

beforeEach(() => {
  vi.spyOn(candleCache, 'getCandles').mockResolvedValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type Played = Awaited<ReturnType<typeof playedMats>>;
/** With markets chosen and running, but without its clock: the tests make the rounds. */
async function running(markets = ['BTC', 'ETH', 'xyz:GOLD'], folder?: string): Promise<Played> {
  const played = await playedMats(folder);
  played.mats.settings.setMarkets(markets);
  played.mats.run.start();
  vi.spyOn(played.mats.school, 'open').mockResolvedValue();
  return played;
}
const decisionOf = ({ mats }: Played, symbol: string) => mats.view().look.markets.find((m) => m.symbol === symbol)?.decision;
const held = ({ mats }: Played, symbol: string) => mats.books.tradeIn(symbol, 'paper');

describe('a look', () => {
  it('opens what the team has decided, with its reason, its stop and its target, and writes it down', async () => {
    const played = await running();
    played.script.leader = { BTC: 'buy' };
    await played.mats.trader.round(true);
    expect(held(played, 'BTC')).toMatchObject({ side: 'buy', leverage: 3, entryThesis: 'the leader wants to buy', wrongIf: 'the floor breaks', stopLossPrice: expect.any(Number), takeProfitPrice: expect.any(Number) });
    // A fifth of a thousand practice dollars.
    expect(held(played, 'BTC')!.quantity * 100).toBeCloseTo(200, 0);
    expect(decisionOf(played, 'BTC')).toMatchObject({ action: 'buy', outcome: { done: true } });
    expect(decisionOf(played, 'ETH')).toMatchObject({ action: 'hold' });
    const saved = JSON.parse(readFileSync(join(played.folder, 'portfolio-state.json'), 'utf8')) as { positions: unknown[] };
    expect(saved.positions).toHaveLength(1);
    // After a restart everything is still there.
    const again = await playedMats(played.folder);
    expect(held(again, 'BTC')).toMatchObject({ side: 'buy' });
    expect(decisionOf(again, 'BTC')).toMatchObject({ outcome: { done: true } });
  });

  it('opens nothing the Doubter has refused', async () => {
    const played = await running(['BTC']);
    played.script.leader = { BTC: 'buy' };
    played.script.refuse = ['BTC'];
    await played.mats.trader.round(true);
    expect(held(played, 'BTC')).toBeUndefined();
    expect(decisionOf(played, 'BTC')).toMatchObject({ action: 'buy', stopped: { by: 'doubter' } });
  });

  it('opens nothing when it was paused while the team was thinking', async () => {
    const played = await running(['BTC']);
    played.script.leader = { BTC: 'buy' };
    played.during.answer = ({ member }) => {
      if (member === 'skeptics') played.mats.run.pause();
    };
    await played.mats.trader.round(true);
    expect(held(played, 'BTC')).toBeUndefined();
    expect(decisionOf(played, 'BTC')).toMatchObject({ outcome: { done: false, by: 'paused', detail: PAUSED_BEFORE_ORDER } });
  });

  it('asks nobody else and decides nothing once it was paused, and begins anew after the next start', async () => {
    for (const [paused, asked] of [['onchain_whisperer', 2], ['meta_agent', 3]] as const) {
      const played = await running(['BTC']);
      played.script.leader = { BTC: 'buy' };
      played.during.answer = ({ member }) => {
        if (member === paused) played.mats.run.pause();
      };
      await played.mats.trader.round(true);
      expect(played.asked).toHaveLength(asked);
      expect(decisionOf(played, 'BTC')).toBeNull();
      played.during.answer = () => undefined;
      played.mats.run.start();
      await played.mats.trader.round(true);
      expect(held(played, 'BTC')).toBeDefined();
    }
  });

  it('opens nothing at a price the team has never seen', async () => {
    const played = await running(['BTC']);
    played.script.leader = { BTC: 'buy' };
    played.during.answer = ({ member }) => {
      if (member === 'skeptics') played.state.price['BTC'] = 103;
    };
    await played.mats.trader.round(true);
    expect(held(played, 'BTC')).toBeUndefined();
    expect(decisionOf(played, 'BTC')).toMatchObject({ outcome: { done: false, by: 'moved', figures: { move: expect.closeTo(0.03, 6) } } });
  });

  it('opens nothing at a price that is as old as the question, when no live one comes', async () => {
    const played = await running(['BTC']);
    const { markets, state } = played;
    played.script.leader = { BTC: 'buy' };
    played.mats.feed.priceOf = () => null;
    // The list of the markets is as old as the last time somebody has asked for it.
    let listed = 100;
    const [all, find] = [markets.all, markets.find];
    markets.all = async () => {
      if (state.silent) throw new Error('no answer');
      listed = state.price['BTC']!;
      return all();
    };
    markets.find = (name) => {
      const market = find(name);
      return market && { ...market, price: listed };
    };
    played.during.answer = ({ member }) => {
      if (member === 'skeptics') state.price['BTC'] = 103;
    };
    await played.mats.trader.round(true);
    expect(held(played, 'BTC')).toBeUndefined();
    expect(decisionOf(played, 'BTC')).toMatchObject({ outcome: { done: false, by: 'moved' } });
  });

  it('takes only the stronger one of two that are the same bet', async () => {
    const played = await running();
    played.script.leader = { BTC: 'buy', ETH: 'buy', 'xyz:GOLD': 'buy' };
    played.script.strength = { BTC: 0.7, ETH: 0.9, 'xyz:GOLD': 0.6 };
    await played.mats.trader.round(true);
    expect(held(played, 'ETH')).toBeDefined();
    expect(held(played, 'BTC')).toBeUndefined();
    expect(held(played, 'xyz:GOLD')).toBeDefined();
    expect(decisionOf(played, 'BTC')).toMatchObject({ outcome: { done: false, by: 'same_bet' } });
  });

  it('closes on the word of the Leader, and says why', async () => {
    const played = await running(['BTC']);
    played.script.leader = { BTC: 'buy' };
    await played.mats.trader.round(true);
    // A trade needs an hour before the team may end it.
    held(played, 'BTC')!.openedAt -= 2 * HOUR;
    played.script.leader = { BTC: 'keep' };
    await played.mats.trader.round(true, true);
    // The reason stands: the Leader need not be asked, and the word of Risk check is kept.
    expect(held(played, 'BTC')).toMatchObject({ holdReason: 'the reason stands' });
    played.script.leader = { BTC: 'close' };
    await played.mats.trader.round(true, true);
    expect(held(played, 'BTC')).toBeUndefined();
    expect(played.mats.books.closedTrades('paper')).toMatchObject([{ closeReason: 'consensus', exitThesis: 'the leader wants to close', entryThesis: 'the leader wants to buy' }]);
  });

  it('that is cut short is told to those who look after the upgrades', async () => {
    const played = await running(['BTC']);
    const broke = vi.spyOn(played.mats.upgrades, 'broke');
    const err = new TypeError("Cannot read properties of undefined (reading 'v')");
    vi.spyOn(played.mats.desk, 'look').mockRejectedValueOnce(err);
    await played.mats.trader.round(true);
    expect(broke).toHaveBeenCalledWith(err);
    await played.mats.trader.round(true);
    expect(broke).toHaveBeenCalledOnce();
  });

  it('is only shown as thinking while somebody is asked', async () => {
    const played = await running(['BTC']);
    const seen: Array<number | null> = [];
    played.during.answer = () => void seen.push(played.mats.view().look.since);
    await played.mats.trader.round(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s !== null)).toBe(true);
    expect(played.mats.view().look).toMatchObject({ since: null, progress: {} });
    // Nothing has happened since: nobody is asked.
    played.asked.length = 0;
    await played.mats.trader.round(true);
    expect(played.asked).toEqual([]);
    expect(played.mats.view().look.reasons).toEqual([]);
  });

  it('does not take place while MATS is paused or without a market', async () => {
    const paused = await running(['BTC']);
    paused.mats.run.pause();
    await paused.mats.trader.round(true);
    expect(paused.asked).toEqual([]);
    const without = await running([]);
    await without.mats.trader.round(true);
    expect(without.asked).toEqual([]);
  });
});

describe('what never waits for the team', () => {
  const withTrade = async () => {
    const played = await running(['BTC']);
    played.script.leader = { BTC: 'buy' };
    await played.mats.trader.round(true);
    played.mats.run.pause();
    played.asked.length = 0;
    return played;
  };

  it('a sudden run is taken, also while MATS is paused, and no AI is asked', async () => {
    const played = await withTrade();
    held(played, 'BTC')!.takeProfitPrice = 200;
    played.state.price['BTC'] = 112;
    played.mats.books.price('BTC', 112);
    held(played, 'BTC')!.currentPrice = 112;
    await played.mats.desk.prepare(['BTC'], ['BTC'], Date.now() + 2 * 60_000);
    await played.mats.trader.care();
    expect(held(played, 'BTC')).toBeUndefined();
    expect(played.mats.books.closedTrades('paper')).toMatchObject([{ closeReason: 'spike', exitThesis: expect.stringMatching(/./) }]);
    expect(played.asked).toEqual([]);
  });

  it('a trade that has gained what it risked cannot lose any more', async () => {
    const played = await withTrade();
    const trade = held(played, 'BTC')!;
    const risk = trade.averageEntryPrice - trade.stopLossPrice!;
    trade.takeProfitPrice = 200;
    trade.bestPrice = trade.averageEntryPrice + 1.05 * risk;
    played.state.price['BTC'] = trade.averageEntryPrice + 0.8 * risk;
    await played.mats.trader.care();
    expect(held(played, 'BTC')!.stopLossPrice!).toBeGreaterThan(trade.averageEntryPrice);
    expect(played.mats.view().open[0]).toMatchObject({ stopLossPrice: trade.stopLossPrice });
  });

  it('a trade whose shares are split is worth as much as before, and nobody closes it', async () => {
    const GOLD = 'xyz:GOLD';
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    // Until the split everything costs ten times as much; afterwards the exchange leaves the old bars as they were.
    let split = false;
    const played = await playedMats(undefined, (outside) => {
      const { ask } = outside.sources;
      outside.sources.ask = async (body) => {
        const answer = await ask(body);
        if ((body as { type: string }).type !== 'candleSnapshot') return answer;
        const bars = answer as Array<{ o: number; h: number; l: number; c: number }>;
        const times = (b: (typeof bars)[number], n: number) => ({ ...b, o: b.o * n, h: b.h * n, l: b.l * n, c: b.c * n });
        return bars.map((b, i) => (i < bars.length - 1 ? times(b, 10) : split ? { ...b, o: b.c } : { ...times(b, 10), c: b.c }));
      };
    });
    played.state.price[GOLD] = 1_000;
    played.mats.settings.setMarkets([GOLD]);
    played.mats.run.start();
    vi.spyOn(played.mats.school, 'open').mockResolvedValue();
    played.script.leader = { [GOLD]: 'buy' };
    await played.mats.trader.round(true);
    const before = { ...held(played, GOLD)! };
    expect(before.currentPrice).toBeCloseTo(1_000, 0);
    const worth = played.mats.books.equity();

    split = true;
    played.state.price[GOLD] = 100;
    vi.setSystemTime(Date.now() + 2 * 60_000);
    played.mats.books.price(GOLD, 100);
    vi.setSystemTime(Date.now() + 20_000);
    played.mats.books.price(GOLD, 100);
    await played.mats.trader.care();
    expect(played.mats.trades.livePrice(GOLD)).toBeNull();
    expect(held(played, GOLD)).toMatchObject({ currentPrice: before.currentPrice, stopLossPrice: before.stopLossPrice });

    await played.mats.trader.round(false);
    played.mats.books.price(GOLD, 100);
    expect(played.mats.trades.livePrice(GOLD)).toBe(100);
    const after = held(played, GOLD)!;
    expect(after.quantity).toBeCloseTo(before.quantity * 10);
    expect(after.averageEntryPrice).toBeCloseTo(before.averageEntryPrice / 10);
    expect(after.stopLossPrice).toBeCloseTo(before.stopLossPrice! / 10);
    expect(played.mats.books.equity()).toBeCloseTo(worth, 0);
    expect(played.mats.books.closedTrades('paper')).toEqual([]);
  });

  it('a real trade counts in the shares the exchange says, also while the bars are still in the old ones', async () => {
    const GOLD = 'xyz:GOLD';
    const { mats } = await running([GOLD]);
    vi.spyOn(mats.trades, 'kind', 'get').mockReturnValue('real');
    // Ten new shares for an old one: the trade is told in new ones, the bars still cost a hundred.
    mats.books.addReal({ symbol: GOLD, side: 'buy', quantity: 10, price: 10, leverage: 2, openedAt: Date.now() - 2 * 3_600_000, stops: { sl: 9.8, tp: 10.4 } });
    await mats.trader.round(false);
    expect(mats.books.openTrades('real')).toMatchObject([{ quantity: 10, averageEntryPrice: 10, stopLossPrice: 9.8 }]);
  });

  it('a real trade that ended while MATS was off is booked with all it has cost to hold it', async () => {
    const now = Date.now();
    const { mats } = await playedMats(undefined, (outside) => {
      const { ask } = outside.sources;
      const payments = Array.from({ length: 6 }, (_, i) => ({ time: now - (i + 0.25) * HOUR, fundingRate: '0.001', premium: '0' }));
      outside.sources.ask = async (body) => ((body as { type: string }).type === 'fundingHistory' ? payments : ask(body));
    });
    vi.spyOn(mats.trades, 'kind', 'get').mockReturnValue('real');
    mats.books.addReal({ symbol: 'BTC', side: 'buy', quantity: 10, price: 100, leverage: 2, openedAt: now - 5 * HOUR, stops: { sl: 98, tp: 104 } });
    // The exchange tells at the first look that its stop was reached two hours ago.
    vi.spyOn(mats.real, 'sync').mockImplementation(async () => {
      mats.books.closeReal('BTC', 98, { price: 98, size: 10, fee: 0, endedAt: now - 2 * HOUR }, 'sl_tp');
    });
    await mats.trader.round(false);
    expect(mats.books.closedTrades('real')).toMatchObject([{ closedAt: now - 2 * HOUR, held: expect.closeTo(3, 6), pnl: expect.closeTo(-23, 6) }]);
  });

  it('nothing is decided on a price that is not known', async () => {
    const played = await withTrade();
    played.mats.feed.priceOf = () => null;
    held(played, 'BTC')!.stopLossPrice = 99;
    await played.mats.trader.care();
    expect(held(played, 'BTC')).toBeDefined();
  });

  it('after a deep fall MATS pauses itself, and goes on only when it is started again', async () => {
    const played = await running(['BTC']);
    const { mats } = played;
    mats.books.open({ symbol: 'BTC', side: 'buy', quantity: 30, price: 100, leverage: 10, stops: { sl: 80, tp: 200 } });
    mats.books.close('BTC', 91, 'manual');
    expect(mats.trader.lossStop()).toBe('fall');
    await mats.trader.round(true);
    expect(mats.run.paused).toBe(true);
    expect(played.asked).toEqual([]);
    const { routes } = routesOf(mats, () => undefined);
    vi.spyOn(mats.trader, 'lookSoon').mockReturnValue();
    await routes['POST /api/start']!({ query: new URLSearchParams(), body: {} });
    expect(mats.run.paused).toBe(false);
    expect(mats.trader.lossStop()).toBeNull();
  });
});

describe('looking back', () => {
  it('every closed trade is reviewed once; those of a pause after the next start', async () => {
    const played = await running(['BTC']);
    const { mats, reviews } = played;
    const trade = { symbol: 'BTC', side: 'buy' as const, quantity: 1, price: 100, leverage: 2, stops: { sl: 97, tp: 106 }, why: 'the floor held' };
    mats.books.open(trade);
    mats.books.close('BTC', 103, 'consensus');
    await vi.waitFor(() => expect(mats.books.closedTrades('paper')[0]!.postReview).toMatch(/reason held/));
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toContain('the floor held');
    mats.run.pause();
    mats.books.open(trade);
    mats.books.close('BTC', 98, 'manual');
    await new Promise((r) => setTimeout(r, 20));
    expect(reviews).toHaveLength(1);
    mats.run.start();
    await mats.trader.round(false);
    await vi.waitFor(() => expect(mats.books.closedTrades('paper')[1]!.postReview).toBeTruthy());
    expect(reviews).toHaveLength(2);
    expect(reviews[1]).toContain('ended by: the owner, by hand');
  });
});

describe('what the page may ask', () => {
  const desk = async () => {
    const played = await running(['BTC']);
    vi.spyOn(played.mats.trader, 'lookSoon').mockReturnValue();
    const { routes } = routesOf(played.mats, () => undefined);
    const post = async (path: string, body: Record<string, unknown> = {}) => routes[`POST ${path}`]!({ query: new URLSearchParams(), body });
    const refused = async (path: string, body: Record<string, unknown> = {}) => {
      const err = await post(path, body).then(() => null, (e: unknown) => e);
      expect(err, `${path} ${JSON.stringify(body)}`).toBeInstanceOf(Refusal);
      return (err as Refusal).code;
    };
    return { ...played, post, refused };
  };

  it('settings: only known ones, only sensible values', async () => {
    const { mats, post, refused } = await desk();
    await post('/api/settings', { risk: 'bold' });
    expect(mats.settings.get()).toMatchObject({ risk: 'bold', leverage: 5 });
    await post('/api/settings', { leverage: 2, dailyReport: true, language: 'zh-TW' });
    expect(mats.settings.get()).toMatchObject({ leverage: 2, dailyReport: true, language: 'zh-TW' });
    expect(mats.settings.get().risk).toBeUndefined();
    for (const body of [{}, { risk: 'wild' }, { leverage: 11 }, { leverage: '5' }, { positionSizePct: 0 }, { positionSizePct: NaN }, { maxPortionPct: 2 }, { cyclePeriodMinutes: 0 }, { language: 'fr' }, { dailyReport: 'yes' }, { tradeMode: 'real' }, { constructor: 1 }, { __proto__x: 1 }]) {
      expect(await refused('/api/settings', body)).toBe('bad_value');
    }
    expect(mats.settings.get().tradeMode).toBe('paper');
  });

  it('markets: written as the exchange writes them, unknown ones left out', async () => {
    const { mats, post, refused } = await desk();
    await post('/api/markets', { markets: ['gold', 'eth', 'NOPE'] });
    expect(mats.settings.get().tradingMarkets).toEqual(['xyz:GOLD', 'ETH']);
    expect(await refused('/api/markets', { markets: ['NOPE'] })).toBe('bad_value');
    expect(await refused('/api/markets', { markets: 'BTC' })).toBe('bad_value');
    expect(await refused('/api/markets', { markets: Array.from({ length: 11 }, () => 'BTC') })).toBe('bad_value');
    await post('/api/markets', { markets: [] });
    expect(mats.settings.get().tradingMarkets).toEqual([]);
  });

  it('real money needs an account that Hyperliquid accepts, and no open practice trade', async () => {
    const { mats, refused } = await desk();
    expect(await refused('/api/trade-mode', { mode: 'real' })).toBe('needs_account');
    vi.spyOn(mats.account, 'get').mockReturnValue({ state: 'ready', address: null, isApiWallet: true, equity: 1, validUntil: null });
    mats.books.open({ symbol: 'BTC', side: 'buy', quantity: 1, price: 100, leverage: 2, stops: { sl: 97, tp: 106 } });
    expect(await refused('/api/trade-mode', { mode: 'real' })).toBe('open_trades');
    expect(mats.settings.get().tradeMode).toBe('paper');
    expect(await refused('/api/trade-mode', { mode: 'gold' })).toBe('bad_value');
  });

  it('a look by hand, a pause, and what is said when it cannot be', async () => {
    const { mats, post, refused } = await desk();
    await post('/api/look');
    expect(mats.trader.lookSoon).toHaveBeenLastCalledWith(true);
    mats.trader.lookingSince = Date.now();
    expect(await refused('/api/look')).toBe('busy');
    await post('/api/pause');
    expect(mats.view()).toMatchObject({ paused: true, everStarted: true, nextLookAt: null });
    expect(await refused('/api/look')).toBe('paused');
    expect(await refused('/api/agents/exam', { role: 'skeptics' })).toBe('paused');
    await post('/api/start', { language: 'zh-TW' });
    expect(mats.view()).toMatchObject({ paused: false, settings: { language: 'zh-TW' } });
  });

  it('closes, deletes and starts over', async () => {
    const { mats, post, refused } = await desk();
    const trade = { symbol: 'BTC', side: 'buy' as const, quantity: 1, price: 100, leverage: 2, stops: { sl: 97, tp: 106 } };
    expect(await refused('/api/trades/close', { symbol: 'BTC' })).toBe('not_closed');
    mats.books.open(trade);
    await post('/api/trades/close', { symbol: 'BTC' });
    mats.books.open(trade);
    expect(await post('/api/trades/close-all')).toEqual({ closed: 1 });
    const [first] = mats.books.closedTrades('paper');
    expect(first).toMatchObject({ closeReason: 'manual' });
    const stamp = mats.view().closedStamp;
    await post('/api/trades/delete', { id: first!.id });
    expect(mats.books.closedTrades('paper')).toHaveLength(1);
    expect(mats.view().closedStamp).not.toBe(stamp);
    expect(await refused('/api/trades/delete', { id: first!.id })).toBe('not_found');
    mats.books.open(trade);
    await post('/api/start-over');
    expect(mats.view()).toMatchObject({ open: [], money: { balance: 1000, equity: 1000, start: 1000, fees: 0 } });
    expect(mats.books.closedTrades('paper')).toEqual([]);
  });

  it("the owner's rules are taken from their words and can be taken away one by one", async () => {
    const { mats, post, refused } = await desk();
    mats.rules.set([{ text: 'Never at night', check: null }, { text: 'Only bitcoin', check: { kind: 'only', markets: ['BTC'], side: null, days: [], from: null, to: null, zone: 'UTC' } }], 'done');
    expect(mats.view()).toMatchObject({ rules: [{ text: 'Never at night', enforced: false }, { text: 'Only bitcoin', enforced: true }], reply: 'done' });
    await post('/api/rules/remove', { text: 'Never at night' });
    expect(mats.view().rules.map((r) => r.text)).toEqual(['Only bitcoin']);
    // The played Assistant answers without JSON.
    expect(await refused('/api/rules', { words: 'buy gold' })).toBe('ai_failed');
    expect(await refused('/api/rules', { words: '  ' })).toBe('bad_value');
    expect(mats.view().rules).toHaveLength(1);
  });

  it('shows all nine agents, seven of them with an exam', async () => {
    const { mats } = await desk();
    mats.desk.fit.examined('skeptics', { at: 5, score: 0.98, safe: true, cases: 10 });
    const { team } = mats.view();
    expect(team).toHaveLength(9);
    expect(team[0]).toMatchObject({ role: 'market_agent', provider: null, model: null });
    expect(team.find((a) => a.role === 'skeptics')).toMatchObject({ exam: { score: 0.98, safe: true }, version: 1, atOnce: 10, record: null });
    expect(team.filter((a) => a.versions.length > 0)).toHaveLength(7);
  });
});

describe('a new installation and an old one', () => {
  it('begins paused, and with practice money', async () => {
    const { mats, folder } = await playedMats();
    expect(mats.view()).toMatchObject({ paused: true, everStarted: false, settings: { tradeMode: 'paper', tradingMarkets: [] }, open: [], rules: [], school: null });
    expect(existsSync(folder)).toBe(true);
  });

  it('does not begin by itself after a restart when markets were chosen but Start was never pressed', async () => {
    const { mats, folder } = await playedMats();
    mats.settings.setMarkets(['BTC']);
    const again = await playedMats(folder);
    expect(again.mats.view()).toMatchObject({ paused: true, everStarted: false, settings: { tradingMarkets: ['BTC'] } });
    // Pressed once, it goes on after the next restart, until somebody presses Pause.
    again.mats.run.start();
    const third = await playedMats(folder);
    expect(third.mats.view()).toMatchObject({ paused: false, everStarted: true });
    third.mats.run.pause();
    expect((await playedMats(folder)).mats.view()).toMatchObject({ paused: true, everStarted: true });
  });

  it('goes back to practice money when the key is gone', async () => {
    const folder = newFolder();
    const first = await playedMats(folder);
    first.mats.settings.setTradeMode('real');
    const { mats } = await playedMats(folder);
    expect(mats.view().settings.tradeMode).toBe('paper');
  });
});
