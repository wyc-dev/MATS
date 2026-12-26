import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Settings } from '../src/config/settings.ts';
import { AccountDesk } from '../src/trading/account-desk.ts';
import { addressOfPrivateKey } from '../src/trading/hyperliquid-account.ts';
import { readRealResult, RealMoneyGuard, type RealResult } from '../src/trading/real-money-guard.ts';

const KEY = `0x${'0'.repeat(63)}1`; // a published test value that belongs to nobody
const ACCOUNT = `0x${'ab'.repeat(20)}`;
const OTHER = `0x${'cd'.repeat(20)}`;
const SIGNATURE = `0x${'11'.repeat(32)}${'22'.repeat(32)}1b`;

/** Hyperliquid as far as an account is concerned: it remembers which keys may trade for whom. */
function hyperliquid(accounts: string[]) {
  const agents = new Map<string, { account: string; validUntil: number }>();
  const sent: Array<Record<string, any>> = [];
  let down: (body: Record<string, any>) => boolean = () => false;
  let signer = ACCOUNT;
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, any>;
    if (down(body)) throw new Error('no answer');
    sent.push(body);
    const answer = (value: unknown) => new Response(JSON.stringify(value));
    if (String(url).endsWith('/exchange')) {
      const end = Number(/valid_until (\d+)$/.exec(body['action'].agentName)?.[1]);
      agents.set(body['action'].agentAddress, { account: signer, validUntil: end });
      return answer({ status: 'ok', response: { type: 'default' } });
    }
    if (body['type'] === 'userRole') {
      const agent = agents.get(body['user']);
      return answer(agent ? { role: 'agent', data: { user: agent.account } } : { role: accounts.includes(body['user']) ? 'user' : 'missing' });
    }
    if (body['type'] === 'extraAgents') return answer([...agents].filter(([, a]) => a.account === body['user']).map(([address, a]) => ({ name: 'MATS', address, validUntil: a.validUntil })));
    return answer({});
  }) as typeof fetch;
  return {
    agents,
    sent,
    fetchImpl,
    setDown: (value: boolean | typeof down) => (down = typeof value === 'function' ? value : () => value),
    /** The account with which the wallet really signs. */
    signWith: (account: string) => (signer = account),
  };
}

function desk(accounts = [ACCOUNT], account = { walletAddress: '', privateKey: '' }) {
  const exchange = hyperliquid(accounts);
  const saved: Record<string, string> = {};
  let mode: 'paper' | 'real' = 'paper';
  let trades = false;
  const manager = {
    getHyperliquidAccount: () => account,
    setHyperliquidAccount: (walletAddress: string, privateKey: string) => (account = { walletAddress, privateKey }),
    getTradeMode: () => mode,
    hasRealTrades: () => trades,
    engine: { getBalance: async () => ({ total: 123 }) },
    lastBalance: null,
  };
  const view = new AccountDesk(manager, exchange.fetchImpl, (values) => Object.assign(saved, values), async () => undefined);
  return { ...exchange, desk: view, saved, setMode: (m: 'paper' | 'real') => (mode = m), setTrades: (open: boolean) => (trades = open) };
}

describe('connecting Hyperliquid with one signature', () => {
  it('makes a key here, lets the wallet approve it, and saves it only after Hyperliquid has said yes', async () => {
    const t = desk();
    const offer = await t.desk.beginWallet(ACCOUNT, '0xa4b1');
    if (!offer.success) throw new Error('no offer');
    expect(offer.typedData.domain).toMatchObject({ name: 'HyperliquidSignTransaction', chainId: 42161 });
    expect(offer.typedData.message['agentName']).toMatch(/^MATS valid_until \d{13}$/);
    expect(t.saved).toEqual({});
    const done = await t.desk.finishWallet(SIGNATURE);
    expect(done).toMatchObject({ success: true, account: { state: 'ready', address: ACCOUNT, isApiWallet: true, equity: 123 } });
    if (!done.success) throw new Error('not connected');
    expect(done.account.validUntil! - Date.now()).toBeGreaterThan(178 * 86_400_000);
    expect(t.saved['HYPERLIQUID_WALLET_ADDRESS']).toBe(ACCOUNT);
    expect(addressOfPrivateKey(t.saved['HYPERLIQUID_PRIVATE_KEY']!)).toBe(offer.typedData.message['agentAddress']);
    // The key itself is never sent anywhere, and the page never sees it.
    const key = t.saved['HYPERLIQUID_PRIVATE_KEY']!.slice(2);
    expect(JSON.stringify([t.sent, offer, done])).not.toContain(key);
    expect(t.sent.find((b) => b['action'])!['signature']).toEqual({ r: `0x${'11'.repeat(32)}`, s: `0x${'22'.repeat(32)}`, v: 27 });
  });

  it('says what is wrong: no deposit yet, no answer, no offer, not an address', async () => {
    const t = desk([]);
    expect(await t.desk.beginWallet(ACCOUNT, '0x1')).toMatchObject({ code: 'no_deposit' });
    expect(await t.desk.beginWallet('0x123', '0x1')).toMatchObject({ success: false });
    expect(await t.desk.finishWallet(SIGNATURE)).toMatchObject({ code: 'expired' });
    t.setDown(true);
    expect(await t.desk.beginWallet(ACCOUNT, '0x1')).toMatchObject({ code: 'unreachable' });
    expect(t.saved).toEqual({});
  });

  it('is only called connected as long as Hyperliquid accepts the key', async () => {
    const t = desk();
    await t.desk.beginWallet(ACCOUNT, '0x1');
    await t.desk.finishWallet(SIGNATURE);
    t.setDown(true);
    await t.desk.ask();
    expect(t.desk.get()).toMatchObject({ state: 'ready' }); // no answer is not a refusal
    t.setDown(false);
    const [mine] = t.agents.values();
    mine!.validUntil = Date.now() - 1;
    await t.desk.ask();
    expect(t.desk.get()).toMatchObject({ state: 'refused' }); // it has run out
    mine!.validUntil = Date.now() + 86_400_000;
    await t.desk.ask();
    expect(t.desk.get()).toMatchObject({ state: 'ready' });
    t.agents.clear();
    await t.desk.ask();
    expect(t.desk.get()).toMatchObject({ state: 'refused', address: ACCOUNT });
  });

  it('a saved key is not called connected before Hyperliquid has said so', async () => {
    const owner = addressOfPrivateKey(KEY);
    const t = desk([owner], { walletAddress: owner, privateKey: KEY });
    t.setDown(true);
    expect(t.desk.get()).toMatchObject({ state: 'checking' });
    await t.desk.ask();
    expect(t.desk.get()).toMatchObject({ state: 'unreachable' });
    t.setDown(false);
    await t.desk.ask();
    expect(t.desk.get()).toMatchObject({ state: 'ready', isApiWallet: false });

    const broken = desk([owner], { walletAddress: owner, privateKey: '0x12' });
    await broken.desk.ask();
    expect(broken.desk.get()).toMatchObject({ state: 'refused' });
    const foreign = desk([owner], { walletAddress: OTHER, privateKey: KEY });
    await foreign.desk.ask();
    expect(foreign.desk.get()).toMatchObject({ state: 'refused' });
  });

  it('a key that trades for another account, or that nobody confirms, replaces nothing', async () => {
    const t = desk([ACCOUNT, OTHER]);
    await t.desk.beginWallet(ACCOUNT, '0x1');
    await t.desk.finishWallet(SIGNATURE);
    const before = { ...t.saved };
    t.signWith(OTHER); // the wallet showed one account and signed with another
    await t.desk.beginWallet(ACCOUNT, '0x1');
    expect(await t.desk.finishWallet(SIGNATURE)).toMatchObject({ success: false, code: 'other_account' });
    t.signWith(ACCOUNT);
    await t.desk.beginWallet(ACCOUNT, '0x1');
    t.setDown((body) => body['type'] === 'userRole');
    expect(await t.desk.finishWallet(SIGNATURE)).toMatchObject({ success: false, code: 'unreachable' });
    expect(t.saved).toEqual(before);
    expect(t.desk.get()).toMatchObject({ state: 'ready', address: ACCOUNT });
  });

  it('while real money is on, the key can be renewed for the same account only', async () => {
    const t = desk([ACCOUNT, OTHER]);
    await t.desk.beginWallet(ACCOUNT, '0x1');
    await t.desk.finishWallet(SIGNATURE);
    t.setMode('real');
    expect(await t.desk.beginWallet(OTHER, '0x1')).toMatchObject({ code: 'real_mode' });
    expect(await t.desk.remove()).toMatchObject({ code: 'real_mode' });
    const before = t.saved['HYPERLIQUID_PRIVATE_KEY'];
    expect(await t.desk.beginWallet(ACCOUNT, '0x1')).toMatchObject({ success: true });
    expect(await t.desk.finishWallet(SIGNATURE)).toMatchObject({ success: true });
    expect(t.saved['HYPERLIQUID_PRIVATE_KEY']).not.toBe(before);
    t.setMode('paper');
    // A real trade that is still open would lose the one who looks after it.
    t.setTrades(true);
    expect(await t.desk.remove()).toMatchObject({ success: false, code: 'open_trades' });
    expect(await t.desk.beginWallet(OTHER, '0x1')).toMatchObject({ code: 'open_trades' });
    t.setTrades(false);
    expect(await t.desk.remove()).toEqual({ success: true });
    expect(t.saved).toEqual({ HYPERLIQUID_WALLET_ADDRESS: '', HYPERLIQUID_PRIVATE_KEY: '' });
    expect(t.desk.get()).toMatchObject({ state: 'none', address: null, equity: null });
  });

  it('a lost key can be connected again while its trades are open', async () => {
    const t = desk();
    t.setTrades(true);
    expect(await t.desk.beginWallet(ACCOUNT, '0x1')).toMatchObject({ success: true });
    expect(await t.desk.finishWallet(SIGNATURE)).toMatchObject({ success: true });
  });

  it('takes a pasted key as well', async () => {
    const t = desk([addressOfPrivateKey(KEY)]);
    expect(await t.desk.connect(KEY)).toMatchObject({ success: true, account: { isApiWallet: false, address: addressOfPrivateKey(KEY) } });
    expect(await t.desk.connect('hello')).toMatchObject({ code: 'not_a_key' });
  });
});

describe('the loss limit for real money', () => {
  const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'real-money-')), 'real-money.json');
  const limits = { dailyLossPct: 0.05, fallPct: 0.2 };
  const guard = (at = file()) => {
    let result: RealResult | null = { day: 0, total: 0 };
    const g = new RealMoneyGuard(at, limits, async () => result);
    let now = Date.UTC(2026, 11, 26);
    return { at, g, say: (day: number, total: number, equity: number) => ((result = { day, total }), g.check(ACCOUNT, equity, (now += 60_000))), silent: () => ((result = null), g.check(ACCOUNT, 1_000, (now += 60_000))) };
  };

  it('stops at 5 % lost within a day, and goes on by itself when that has passed', async () => {
    const t = guard();
    expect(await t.say(0, 0, 1_000)).toBeNull();
    expect(await t.say(-49, -49, 951)).toBeNull();
    expect(await t.say(-50, -50, 950)).toBe('daily_loss');
    expect(t.g.view()).toEqual({ day: -50, since: -50, stop: 'daily_loss' });
    expect(await t.say(-3, -50, 950)).toBeNull();
  });

  it('stops at 20 % below the best moment until the user starts again, also after a restart', async () => {
    const t = guard();
    await t.say(0, 0, 1_000);
    await t.say(0, 250, 1_250);
    expect(await t.say(-10, 1, 1_001)).toBeNull();
    expect(await t.say(-10, 0, 1_000)).toBe('fall');
    const again = guard(t.at);
    expect(await again.say(-1, 0, 1_000)).toBe('fall');
    again.g.begin();
    expect(await again.say(-1, 0, 1_000)).toBeNull();
  });

  it('does not count what was lost before MATS began, nor money taken out', async () => {
    const t = guard();
    expect(await t.say(-400, -5_000, 600)).toBeNull();
    expect(await t.say(-400, -5_000, 60)).toBeNull(); // 540 dollars withdrawn, nothing lost
    expect(await t.say(-404, -5_004, 56)).toBe('daily_loss');
  });

  it('opens nothing when the result is not known', async () => {
    const t = guard();
    await t.say(0, 0, 1_000);
    expect(await t.silent()).toBe('unknown');
  });

  it("reads Hyperliquid's own sums", async () => {
    const windows = [
      ['day', { pnlHistory: [[1, '0.0'], [2, '-12.5']] }],
      ['allTime', { pnlHistory: [[1, '0.0'], [2, '340.25']] }],
    ];
    expect(await readRealResult(ACCOUNT, (async () => new Response(JSON.stringify(windows))) as never)).toEqual({ day: -12.5, total: 340.25 });
    expect(await readRealResult(ACCOUNT, (async () => new Response('null')) as never)).toBeNull();
    expect(await readRealResult(ACCOUNT, (async () => new Response('x', { status: 500 })) as never)).toBeNull();
  });
});

describe('how careful MATS is', () => {
  it('remembers the level, and forgets it when an amount is set by hand', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'risk-')), 'choices.json');
    const first = new Settings(file);
    expect(first.get()).toMatchObject({ risk: 'balanced', leverage: 3, tradeMode: 'paper', dailyReport: false, autoUpgrade: false });
    first.setRisk('calm');
    const second = new Settings(file);
    expect(second.get()).toMatchObject({ risk: 'calm', positionSizePct: 0.1, leverage: 2, maxPortionPct: 0.2 });
    second.setLeverage(4);
    const third = new Settings(file).get();
    expect(third).toMatchObject({ leverage: 4, positionSizePct: 0.1 });
    expect(third.risk).toBeUndefined();
  });

  it('never makes the trades of an owner larger because an update gives a level other amounts', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'risk-')), 'choices.json');
    // "Balanced" as it was in version 2.1.
    const before = { tradeMode: 'real', risk: 'balanced', positionSizePct: 0.1, leverage: 3, maxPortionPct: 0.3 };
    fs.writeFileSync(file, JSON.stringify(before));
    const settings = new Settings(file);
    expect(settings.get()).toMatchObject({ positionSizePct: 0.1, leverage: 3, maxPortionPct: 0.3 });
    expect(settings.get().risk).toBeUndefined();
    settings.setRisk('balanced');
    expect(new Settings(file).get()).toMatchObject({ risk: 'balanced', positionSizePct: 0.2 });
  });

  it('makes something usable of whatever an older version has left behind', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'risk-')), 'choices.json');
    fs.writeFileSync(file, JSON.stringify({ tradeMode: 'other', tradingMarkets: ['BTC', 'BTC', 7, ''], leverage: 99, cyclePeriodMinutes: null, positionSizePct: 'x', exchange: 'hyperliquid' }));
    expect(new Settings(file).get()).toEqual({
      tradeMode: 'paper', tradingMarkets: ['BTC'], positionSizePct: 0.2, maxPortionPct: 0.3, leverage: 10, cyclePeriodMinutes: 5, language: 'en', dailyReport: false, autoUpgrade: false,
    });
    fs.writeFileSync(file, 'broken');
    expect(new Settings(file).get().risk).toBe('balanced');
    // One trade is never larger than everything together.
    const settings = new Settings(file);
    settings.setMaxPortion(0.2);
    settings.setSize(0.5);
    expect(settings.get()).toMatchObject({ maxPortionPct: 0.2, positionSizePct: 0.2 });
  });
});
