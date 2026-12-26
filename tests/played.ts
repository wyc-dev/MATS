// The world around MATS, played: three markets, their prices, the news and an AI
// that says what the test wants it to say. Everything between is the real program.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Market, Markets } from '../src/data/markets.ts';
import type { Headline } from '../src/data/news.ts';
import type { Outside } from '../src/runtime/mats.ts';
import { HOUR } from '../src/team/conditions.ts';
import type { Sources } from '../src/team/desk.ts';
import type { Question } from '../src/team/team.ts';

/** 60 days up and down that end at 100, the upper edge: here Price trend has something to say, and buying as well as selling is possible. */
const HOURS = 60 * 24;
const swing = (hours: number) => (i: number) => 98.4 + 1.6 * Math.cos((2 * Math.PI * (i - HOURS + 1)) / hours);
const closeAt = swing(24);
/** Another rhythm: a market that does not move together with the others. */
const otherAt = swing(17);
/** Three times the usual volume at the end: Money flow has something to say as well. */
const volumeAt = (i: number) => (i >= HOURS - 5 ? 300 : 100);

export const NAMES = ['BTC', 'ETH', 'xyz:GOLD'];

export const listing = (symbol: string, over: Partial<Market> = {}): Market => ({
  symbol, name: symbol.replace(/^.*:/, ''), category: symbol.includes(':') ? 'commodities' : 'crypto', keywords: [], price: 100, priceChangePercent: 0,
  volume24h: 1e7, funding: 0.00001, premium: 0, openInterest: 1000, spreadPct: 0.0001, feeRate: 0.00045, ...over,
});

/** What the Leader wants, by market. The others follow it. */
export interface Script {
  leader: Record<string, 'buy' | 'sell' | 'wait' | 'keep' | 'close'>;
  strength: Record<string, number>;
  refuse: string[];
}

export function playedWorld(now: () => number = Date.now) {
  const state = { price: Object.fromEntries(NAMES.map((n) => [n, 100])) as Record<string, number>, news: [] as Headline[], silent: false };
  const script: Script = { leader: {}, strength: {}, refuse: [] };
  const asked: Question[] = [];
  /** Runs before every answer: the world moves while the team thinks. */
  const during: { answer: (question: Question) => void | Promise<void> } = { answer: () => undefined };

  const bars = (symbol: string) => {
    const shape = symbol === 'xyz:GOLD' ? otherAt : closeAt;
    const last = Math.floor(now() / HOUR) * HOUR;
    return Array.from({ length: HOURS }, (_, i) => {
      const [o, c] = [shape(i - 1), i === HOURS - 1 ? state.price[symbol]! : shape(i)];
      return { t: last - (HOURS - 1 - i) * HOUR, o, c, h: Math.max(o, c) * 1.004, l: Math.min(o, c) * 0.996, v: volumeAt(i), n: 50 };
    });
  };
  const all = () => NAMES.map((n) => listing(n, { price: state.price[n] }));
  const markets = {
    all: async () => all(),
    find: (name: string) => all().find((m) => [m.symbol, m.name].some((n) => n.toLowerCase() === name.toLowerCase())),
    officialName: (name: string) => markets.find(name)?.symbol ?? name,
  };
  const sources: Omit<Sources, 'markets'> = {
    ask: async (body) => {
      const { type, req, coin } = body as { type: string; req?: { coin: string; interval: string }; coin?: string };
      if (type === 'candleSnapshot') return req!.interval === '1h' ? bars(req!.coin) : [];
      if (type === 'l2Book') return { levels: [[{ px: String(0.999 * state.price[coin!]!), sz: '10' }], [{ px: String(1.001 * state.price[coin!]!), sz: '10' }]] };
      return [];
    },
    minutes: async () => [],
    news: async () => state.news,
    worldNews: async () => [],
    mood: async () => '',
  };

  const askMember: Outside['askMember'] = async (question) => {
    asked.push(question);
    await during.answer(question);
    if (state.silent) throw new Error('timed out');
    const names = [...new Set([...question.user.matchAll(/^#+ ([A-Za-z]+:?[A-Z]*)/gm)].map((m) => m[1]!).filter((s) => NAMES.includes(s)))];
    const line = (m: string) => {
      const wish = script.leader[m] ?? 'wait';
      const strength = script.strength[m] ?? 0.8;
      if (question.member === 'skeptics') return { market: m, refuse: script.refuse.includes(m), why: script.refuse.includes(m) ? 'the reason does not hold' : 'sound' };
      if (question.member === 'meta_agent') return { market: m, action: wish, strength, why: `the leader wants to ${wish}`, wrongIf: 'the floor breaks' };
      if (question.member === 'independent_risk_auditor') return { market: m, action: wish === 'close' ? 'close' : 'keep', strength: 0.5, why: `the reason ${wish === 'close' ? 'is broken' : 'stands'}`, wrongIf: 'x' };
      const view = wish === 'buy' ? 'up' : wish === 'sell' ? 'down' : 'none';
      return { market: m, view, strength, why: `${question.member} sees ${view}`, wrongIf: 'x' };
    };
    return { text: JSON.stringify({ markets: names.map(line) }), model: 'played', latencyMs: 5 };
  };

  return { state, script, asked, during, markets: markets as unknown as Markets, sources, askMember };
}

/** Like data/evolution: other things, for example the reports, are kept beside it. */
export const newFolder = () => join(mkdtempSync(join(tmpdir(), 'mats-played-')), 'evolution');

/** The whole program in a new folder, or in one it has worked in before. */
export async function playedMats(folder = newFolder(), prepare: (outside: Outside) => void = () => undefined) {
  const { Mats } = await import('../src/runtime/mats.ts');
  const world = playedWorld();
  const reviews: string[] = [];
  const outside: Outside = {
    markets: world.markets,
    sources: world.sources,
    askMember: world.askMember,
    askAssistant: async ({ user }) => {
      reviews.push(user);
      return 'The reason held; the stop was too near.';
    },
    askAuthor: async () => ({ text: 'TITLE: nothing', model: 'played' }),
    modelOf: () => 'played/one',
    shop: { inUse: () => [], offered: async () => [], instead: async () => null, replace: () => undefined },
    // No folder of a program: MATS cannot change itself in a test.
    program: { root: tmpdir(), again: () => undefined },
    account: { walletAddress: '', privateKey: '' },
  };
  prepare(outside);
  let told = 0;
  const mats = new Mats(folder, () => void told++, outside);
  // No line to the exchange: the prices come from the played world.
  mats.feed.priceOf = (symbol) => world.state.price[world.markets.officialName(symbol)] ?? null;
  return { ...world, folder, mats, reviews, told: () => told };
}
