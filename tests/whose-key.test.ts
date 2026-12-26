import { describe, expect, it } from 'vitest';
import {
  addressOfPrivateKey,
  lookUpHyperliquidKey,
  normalizePrivateKey,
} from '../src/trading/hyperliquid-account.ts';

// Key number 1: a published test value that belongs to nobody.
const KEY = `0x${'0'.repeat(63)}1`;
const ADDRESS = '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';
const MAIN = `0x${'ab'.repeat(20)}`;

describe('whose key is this?', () => {
  const answering = (body: unknown, httpStatus = 200) => {
    const sent: string[] = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response(JSON.stringify(body), { status: httpStatus });
    }) as typeof fetch;
    return { sent, fetchImpl };
  };

  it('derives the public address and accepts only a real key', () => {
    expect(addressOfPrivateKey(KEY)).toBe(ADDRESS);
    expect(normalizePrivateKey(KEY.slice(2).toUpperCase())).toBe(KEY);
    for (const bad of ['', '0x123', ADDRESS, `0x${'0'.repeat(64)}`, `0x${'f'.repeat(64)}`, 'word '.repeat(12)]) {
      expect(normalizePrivateKey(bad)).toBeNull();
    }
  });

  it('finds the account behind an API wallet, and sends the address only', async () => {
    const { sent, fetchImpl } = answering({ role: 'agent', data: { user: MAIN } });
    expect(await lookUpHyperliquidKey(KEY, fetchImpl)).toEqual({ kind: 'api_wallet', account: MAIN });
    expect(sent).toEqual([JSON.stringify({ type: 'userRole', user: ADDRESS })]);
    expect(sent.join()).not.toContain(KEY.slice(2));
  });

  it('tells the main wallet, an unknown key and no answer apart', async () => {
    expect(await lookUpHyperliquidKey(KEY, answering({ role: 'user' }).fetchImpl)).toEqual({ kind: 'main_wallet', account: ADDRESS });
    expect(await lookUpHyperliquidKey(KEY, answering({ role: 'missing' }).fetchImpl)).toEqual({ kind: 'unknown_key' });
    expect(await lookUpHyperliquidKey(KEY, answering({}, 500).fetchImpl)).toEqual({ kind: 'unreachable' });
    expect(await lookUpHyperliquidKey('hello', answering({ role: 'user' }).fetchImpl)).toEqual({ kind: 'not_a_key' });
  });
});
