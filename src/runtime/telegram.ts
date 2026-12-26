// ─── Messages to Telegram ───
// When a trade is opened or closed, if the owner wants that. A message that does
// not arrive never holds up a trade.
//
// Earlier versions also wrote after every look, up to 288 times a day; nobody
// can read that, so it is gone.

import { existsSync, readFileSync } from 'node:fs';
import type { Language } from '../config/settings.ts';
import { createLogger } from '../observability/logger.ts';
import { closingWords } from '../shared/closings.ts';
import { nameOf } from '../shared/names.ts';
import { depositOf } from '../trading/amounts.ts';
import { REAL_MONEY, type Position, type TradeRecord } from '../trading/types.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';

const log = createLogger({ phase: 'telegram' });

const PATIENCE_MS = 30_000;
const LONGEST = 4_000;
const TOLD_KEPT = 200;

export interface TelegramSettings {
  chatId: string;
  openEnabled: boolean;
  closeEnabled: boolean;
  /** Say nothing about a trade that lost. */
  profitOnlyClose: boolean;
}

const price = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: x >= 1000 ? 0 : x >= 1 ? 2 : 6 });
const pct = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(100 * x).toFixed(2)}%`;
const lasted = (ms: number, zh: boolean) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 120) return zh ? `${minutes} 分鐘` : `${minutes} minutes`;
  return zh ? `${(minutes / 60).toFixed(1)} 小時` : `${(minutes / 60).toFixed(1)} hours`;
};

export function openedText(t: Position, language: Language): string {
  const real = t.agentId === REAL_MONEY;
  const lines =
    language === 'zh'
      ? [
          `MATS 開倉：${t.side === 'buy' ? '看漲' : '看跌'} ${nameOf(t.symbol, 'zh')}，價格 ${price(t.averageEntryPrice)}`,
          `停損 ${t.stopLossPrice ? price(t.stopLossPrice) : '—'} · 停利 ${t.takeProfitPrice ? price(t.takeProfitPrice) : '—'} · ${t.leverage} 倍 · ${real ? '真錢' : '練習金'}`,
        ]
      : [
          `MATS opened a trade: ${t.side === 'buy' ? 'bought' : 'sold short'} ${nameOf(t.symbol, 'en')} at ${price(t.averageEntryPrice)}`,
          `Stop ${t.stopLossPrice ? price(t.stopLossPrice) : '—'} · target ${t.takeProfitPrice ? price(t.takeProfitPrice) : '—'} · ${t.leverage}× · ${real ? 'real money' : 'practice money'}`,
        ];
  return [...lines, t.entryThesis && `\n${t.entryThesis}`].filter(Boolean).join('\n').slice(0, LONGEST);
}

export function closedText(t: TradeRecord, review: string | null, language: Language): string {
  const zh = language === 'zh';
  const real = t.agentId === REAL_MONEY;
  const move = (t.side === 'buy' ? 1 : -1) * (t.exitPrice / t.entryPrice - 1);
  const result = pct(t.pnl / depositOf({ ...t, averageEntryPrice: t.entryPrice }));
  const why = closingWords(t.closeReason, t.pnl, language);
  const lines = zh
    ? [
        `MATS 平倉：${nameOf(t.symbol, 'zh')}（${t.side === 'buy' ? '看漲' : '看跌'}）${result}，${why}`,
        `${price(t.entryPrice)} → ${price(t.exitPrice)}（價格 ${pct(move)}，${t.leverage} 倍，已扣費用）· ${lasted(t.closedAt - t.openedAt, true)} · ${real ? '真錢' : '練習金'}`,
      ]
    : [
        `MATS closed a trade: ${nameOf(t.symbol, 'en')} (${t.side === 'buy' ? 'long' : 'short'}) ${result}. ${why}`,
        `${price(t.entryPrice)} → ${price(t.exitPrice)} (price ${pct(move)}, ${t.leverage}×, after fees) · ${lasted(t.closedAt - t.openedAt, false)} · ${real ? 'real money' : 'practice money'}`,
      ];
  const words = review ?? t.entryThesis;
  return [...lines, words && `\n${words}`].filter(Boolean).join('\n').slice(0, LONGEST);
}

export class Telegram {
  private readonly file: string;
  private readonly fetchImpl: typeof fetch;
  private settings: TelegramSettings = { chatId: process.env['TELEGRAM_CHAT_ID'] ?? '', openEnabled: false, closeEnabled: true, profitOnlyClose: true };
  /** Trades that have been told: a real one can be reported twice. */
  private readonly told = new Set<string>();

  constructor(file: string, fetchImpl: typeof fetch = fetch) {
    this.file = file;
    this.fetchImpl = fetchImpl;
    if (!existsSync(file)) return;
    try {
      this.take(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
    } catch (err) {
      log.warn(`The Telegram settings could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private take(change: Record<string, unknown>): void {
    const { chatId } = change;
    if (typeof chatId === 'string') this.settings.chatId = chatId.trim().slice(0, 64);
    for (const name of ['openEnabled', 'closeEnabled', 'profitOnlyClose'] as const) {
      const value = change[name];
      if (typeof value === 'boolean') this.settings[name] = value;
    }
  }

  getSettings(): TelegramSettings {
    return { ...this.settings };
  }

  updateSettings(change: Record<string, unknown>): TelegramSettings {
    this.take(change);
    atomicWriteFileSafe(this.file, JSON.stringify(this.settings, null, 2));
    return this.getSettings();
  }

  private async call(method: string, body?: Record<string, string>): Promise<{ status: number; ok: boolean; result?: unknown; description?: string }> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${process.env['TELEGRAM_BOT_API']}/${method}`, {
      ...(body && { method: 'POST', body: new URLSearchParams(body) }),
      signal: AbortSignal.timeout(PATIENCE_MS),
    });
    return { ...((await res.json()) as { ok: boolean; result?: unknown; description?: string }), status: res.status };
  }

  /** The group in which the bot was last spoken to; null when there is none. */
  async discoverChatId(): Promise<string | null> {
    if (!process.env['TELEGRAM_BOT_API']) return null;
    try {
      const { result } = await this.call('getUpdates');
      const updates = Array.isArray(result) ? (result as Array<{ message?: { chat?: { id: number; type?: string } } }>) : [];
      const group = updates.findLast((u) => u.message?.chat?.type?.endsWith('group'))?.message?.chat;
      return group ? String(group.id) : null;
    } catch (err) {
      log.warn(`Telegram did not answer: ${err instanceof Error ? err.name : 'unknown'}`);
      return null;
    }
  }

  opened(trade: Position, language: Language): void {
    if (this.settings.openEnabled) void this.send(`open ${trade.id}`, openedText(trade, language));
  }

  closed(trade: TradeRecord, review: string | null, language: Language): void {
    const { closeEnabled, profitOnlyClose } = this.settings;
    if (closeEnabled && !(profitOnlyClose && trade.pnl < 0)) void this.send(`close ${trade.id}`, closedText(trade, review, language));
  }

  /** Tried twice, then given up. */
  private async send(about: string, text: string): Promise<void> {
    const { chatId } = this.settings;
    if (!chatId || !process.env['TELEGRAM_BOT_API'] || this.told.has(about)) return;
    this.told.add(about);
    for (const old of [...this.told].slice(0, Math.max(0, this.told.size - TOLD_KEPT))) this.told.delete(old);
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const answer = await this.call('sendMessage', { chat_id: chatId, text, disable_web_page_preview: 'true' });
        if (answer.ok) return;
        log.warn(`Telegram refused the message: ${answer.status} ${answer.description ?? ''}`);
        if (answer.status === 400) return;
      } catch (err) {
        // The address holds the bot's token: only the kind of the error is written down.
        log.warn(`Telegram did not answer: ${err instanceof Error ? err.name : 'unknown'}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}
