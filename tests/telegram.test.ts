// Messages to Telegram. Nothing here reaches Telegram.

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closedText, openedText, Telegram } from '../src/runtime/telegram.ts';
import { REAL_MONEY, type Position, type TradeRecord } from '../src/trading/types.ts';

const open: Position = {
  id: 'o1', symbol: 'xyz:GOLD', side: 'sell', quantity: 0.03, averageEntryPrice: 3650.5, currentPrice: 3650.5, unrealizedPnl: 0, unrealizedPnlPct: 0,
  stopLossPrice: 3710, takeProfitPrice: 3530, leverage: 3, openedAt: 0, updatedAt: 0, agentId: '', entryThesis: 'Three falling highs.',
};
const closed: TradeRecord = {
  id: 'c1', symbol: 'btc', side: 'buy', entryPrice: 50_000, exitPrice: 51_000, quantity: 0.003, leverage: 3, investment: 50, pnl: 2.9, pnlPct: 0.058,
  openedAt: 0, closedAt: 150 * 60_000, agentId: REAL_MONEY, status: 'closed', closeReason: 'tp_hit', entryThesis: 'Three rising lows.',
};

describe('the words', () => {
  it('say what was opened, with stop and target, and never pass practice money off as real', () => {
    expect(openedText(open, 'en')).toBe('MATS opened a trade: sold short Gold at 3,651\nStop 3,710 · target 3,530 · 3× · practice money\n\nThree falling highs.');
    expect(openedText(open, 'zh-TW')).toContain('看跌 黃金');
    expect(openedText(open, 'zh-TW')).toContain('練習金');
    expect(openedText({ ...open, agentId: REAL_MONEY }, 'en')).toContain('real money');
  });

  it('say what became of it and why it ended', () => {
    expect(closedText(closed, null, 'en')).toBe(
      'MATS closed a trade: Bitcoin (Long) +5.80%. Target reached\n50,000 → 51,000 (price +2.00%, 3×, after fees) · 2\u00a0h 30\u00a0min · real money\n\nThree rising lows.',
    );
    expect(closedText({ ...closed, closeReason: 'turned', pnl: -1 }, '太早進場。', 'zh-TW')).toContain('比特幣（看漲）−2.00%，市場轉向');
    expect(closedText(closed, 'The review.', 'en')).toContain('\n\nThe review.');
    // A price that fell is told as a fall, also when that was what the trade had waited for.
    expect(closedText({ ...closed, side: 'sell', exitPrice: 49_000 }, null, 'en')).toContain('(Short) +5.80%. Target reached\n50,000 → 49,000 (price −2.00%');
  });

  it('fit into one message however long the thoughts are', () => {
    expect(openedText({ ...open, entryThesis: 'x'.repeat(9_000) }, 'en').length).toBe(4_000);
  });
});

describe('sending', () => {
  const sent: string[] = [];
  let answers: Array<{ status: number; ok: boolean; result?: unknown }> = [];
  const pretend = (async (url: string, init?: RequestInit) => {
    sent.push(`${url.split('/').at(-1)} ${init?.body instanceof URLSearchParams ? init.body.get('text')!.split('\n')[0]! : ''}`.trim());
    const { status, ...body } = answers.shift() ?? { status: 200, ok: true };
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  const file = () => join(mkdtempSync(join(tmpdir(), 'mats-telegram-')), 'telegram.json');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('TELEGRAM_BOT_API', 'made-up');
    sent.length = 0;
    answers = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('tells a won trade once, and a lost or an opened one only when the owner wants it', async () => {
    const telegram = new Telegram(file(), pretend);
    telegram.updateSettings({ chatId: ' -100 ' });
    telegram.opened(open, 'en');
    telegram.closed({ ...closed, id: 'lost', pnl: -1 }, null, 'en');
    telegram.closed(closed, null, 'en');
    telegram.closed(closed, null, 'en');
    await vi.runAllTimersAsync();
    expect(sent).toEqual(['sendMessage MATS closed a trade: Bitcoin (Long) +5.80%. Target reached']);
    telegram.updateSettings({ openEnabled: true, profitOnlyClose: false });
    telegram.opened(open, 'en');
    telegram.closed({ ...closed, id: 'lost', pnl: -1 }, null, 'en');
    await vi.runAllTimersAsync();
    expect(sent).toHaveLength(3);
  });

  it('says nothing without a bot or a group', async () => {
    const telegram = new Telegram(file(), pretend);
    telegram.closed(closed, null, 'en');
    telegram.updateSettings({ chatId: '-100' });
    vi.stubEnv('TELEGRAM_BOT_API', '');
    telegram.closed(closed, null, 'en');
    expect(await telegram.discoverChatId()).toBeNull();
    await vi.runAllTimersAsync();
    expect(sent).toEqual([]);
  });

  it('tries again when Telegram is busy, but not when it refuses the message', async () => {
    const telegram = new Telegram(file(), pretend);
    telegram.updateSettings({ chatId: '-100' });
    answers = [{ status: 502, ok: false }];
    telegram.closed(closed, null, 'en');
    await vi.runAllTimersAsync();
    expect(sent).toHaveLength(2);
    answers = [{ status: 400, ok: false }];
    telegram.closed({ ...closed, id: 'c2' }, null, 'en');
    await vi.runAllTimersAsync();
    expect(sent).toHaveLength(3);
  });

  it('keeps the settings, and finds the group in which the bot was last spoken to', async () => {
    const where = file();
    new Telegram(where, pretend).updateSettings({ chatId: '-7', openEnabled: true, somethingElse: 'x' });
    expect(JSON.parse(readFileSync(where, 'utf8'))).toEqual({ chatId: '-7', openEnabled: true, closeEnabled: true, profitOnlyClose: true });
    answers = [{ status: 200, ok: true, result: [{ message: { chat: { id: -1, type: 'group' } } }, { message: { chat: { id: -2, type: 'supergroup' } } }, { message: { chat: { id: 3, type: 'private' } } }] }];
    expect(await new Telegram(where, pretend).discoverChatId()).toBe('-2');
  });
});
