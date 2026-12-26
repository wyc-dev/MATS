// ─── The Assistant ───
// The one agent that talks with the owner. It turns their words into rules, and
// it looks back on every closed trade: the next look reads what it found.

import { readJsonAnswer } from '../llm/json-answer.ts';
import type { CloseReason, TradeRecord } from '../trading/types.ts';
import { handbook } from './handbook.ts';
import { readCheck, type OwnerRule } from './owner-rules.ts';

/** One question to the AI of the Assistant. */
export type AskAssistant = (question: { system: string; user: string; json: boolean }) => Promise<string>;

const MOST_RULES = 12;
const LONGEST_RULE = 240;
const LONGEST_REPLY = 600;
const LONGEST_REVIEW = 500;

const HOUR = 3_600_000;

const who = () => {
  const { name, job, never, how } = handbook().cards.terminal_agent;
  return `You are "${name}", one of the nine agents of a small trading desk that runs on its owner's computer.\nYour job: ${job}.\nNever: ${never}.\n\n${how}`;
};

/** What the owner said, as the new list of rules, and a reply to them. */
export async function takeWords(
  words: string,
  known: readonly OwnerRule[],
  { language, zone, chosen }: { language: string; zone: string; chosen: readonly string[] },
  ask: AskAssistant,
): Promise<{ rules: OwnerRule[]; reply: string }> {
  const system = `${who()}

The owner writes to you. Turn what they want into the complete new list of their rules, and answer them.

A rule says HOW the desk may trade: which markets, which side, at which times, after which events. Take over every rule of the present list that the owner has not changed. A new wish goes before an old one that contradicts it. Never invent a rule nobody asked for.

No rule, but a setting on the page: amounts, leverage, how often the team looks, practice or real money, which markets are chosen. Write no rule for them; tell the owner to change it under "Risk and amounts", "Settings" or in the list of markets.
A question, a greeting, an opinion: no rule either. Answer it from what stands here; what you do not know you say you do not know.
When something decisive is missing, write no rule yet and ask one short question. The clock of the owner is ${zone}: do not ask for a time zone.

Whenever a program could check a rule, describe it in "check"; it then forbids to OPEN such trades (closing is always possible):
- kind "never": these trades are forbidden. kind "only": nothing else is allowed.
- markets: names from the owner's words or from their list; [] = all. side: "buy", "sell" or null = both.
- days: ["mon","tue","wed","thu","fri","sat","sun"], [] = every day. from, to: "HH:MM" or null = the whole day. zone: "${zone}" unless the owner names another clock.
"Only trade bitcoin": {"kind":"only","markets":["BTC"],"side":null,"days":[],"from":null,"to":null,"zone":"${zone}"}
"Never sell gold": {"kind":"never","markets":["GOLD"],"side":"sell","days":[],"from":null,"to":null,"zone":"${zone}"}
"No trades at the weekend": {"kind":"never","markets":[],"side":null,"days":["sat","sun"],"from":null,"to":null,"zone":"${zone}"}
"Be careful before big news" cannot be checked by a program: "check": null. The Leader and the Doubter read it and obey it.

Answer with JSON only: {"rules":[{"text":"<one short sentence>","check":{...} or null}],"reply":"<one to three short sentences>"}
Write text and reply in the language of the owner's message; if that is not clear, in ${language}. The owner may never have traded: everyday words, no abbreviations.`;
  const user = [`The present rules:\n${known.length > 0 ? JSON.stringify(known) : 'none'}`, `The owner's markets: ${chosen.join(', ') || 'none chosen yet'}`, `The owner writes:\n${words}`].join('\n\n');
  const answer = readJsonAnswer(await ask({ system, user, json: true }), 'rules');
  const list = answer?.['rules'];
  if (!answer || !Array.isArray(list)) throw new Error('the answer holds no readable JSON');
  const rules = (list as Array<{ text?: unknown; check?: unknown } | null>).flatMap((r): OwnerRule[] =>
    typeof r?.text === 'string' && r.text.trim() ? [{ text: r.text.replace(/\s+/g, ' ').trim().slice(0, LONGEST_RULE), check: readCheck(r.check, zone) }] : [],
  );
  return { rules: rules.slice(0, MOST_RULES), reply: typeof answer['reply'] === 'string' ? answer['reply'].trim().slice(0, LONGEST_REPLY) : '' };
}

const pct = (x: number) => `${x >= 0 ? '+' : ''}${(100 * x).toFixed(2)}%`;
const lasted = (ms: number) => (ms >= 2 * HOUR ? `${(ms / HOUR).toFixed(1)} hours` : `${Math.max(1, Math.round(ms / 60_000))} minutes`);

/** From `reconciliation` on they are words of earlier versions. */
const ENDINGS: Record<CloseReason, string> = {
  sl_tp: 'its stop',
  tp_hit: 'its target',
  turned: 'MATS, because the market had turned against a losing trade',
  spike: 'MATS, which took the gain of a sudden run',
  consensus: 'the team',
  manual: 'the owner, by hand',
  exchange_closed: 'the exchange or the owner, outside of MATS',
  no_stop: 'MATS at once, because the exchange refused its stop',
  reconciliation: 'the exchange or the owner, outside of MATS',
  consensus_reversal: 'the team, which had changed its mind',
  thesis_invalidation: 'MATS, because its reason was gone',
  exit_price_lock: 'MATS, to keep a small gain',
  regime_reversal_lock: 'MATS, to keep a small gain',
  reversal_point: 'MATS, at a turning point',
  reversal_point_exit: 'MATS, at a turning point',
  profit_lock: 'MATS, to keep a small gain',
};

/** Who or what ended a trade, for the team. */
export function howItEnded({ closeReason, originalStopLossPrice: first, finalStopLossPrice: last }: TradeRecord): string {
  if (closeReason === 'sl_tp' && first && last && first !== last) return 'its stop, which had been moved to the entry before';
  return closeReason ? ENDINGS[closeReason] : 'not known';
}

/** What is known about a closed trade, in words. Moves are those of the price, in the direction of the trade. */
export function storyOf(trade: TradeRecord): string {
  const way = trade.side === 'buy' ? 1 : -1;
  const move = (price: number | undefined) => (price ? pct(way * (price / trade.entryPrice - 1)) : 'not known');
  return [
    `${trade.symbol}, ${trade.side === 'buy' ? 'bought' : 'sold'} and closed after ${lasted(trade.closedAt - trade.openedAt)}`,
    `the price moved ${move(trade.exitPrice)} in its direction; at best ${move(trade.bestPrice)}, at worst ${move(trade.worstPrice)}; the first stop stood at ${move(trade.originalStopLossPrice)}`,
    `result after all costs: ${pct(trade.pnl / (trade.entryPrice * trade.quantity))} of its size`,
    `ended by: ${howItEnded(trade)}${trade.exitThesis ? ` (${trade.exitThesis})` : ''}`,
    `opened because: ${trade.entryThesis || 'no reason was written down'}`,
    trade.wrongIf && `wrong if: ${trade.wrongIf}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Two or three sentences the next look can learn from. */
export async function reviewTrade(trade: TradeRecord, language: string, ask: AskAssistant): Promise<string> {
  const system = `${who()}

You look back on one closed trade. In two or three short sentences: was the reason right, was it opened and closed at a good moment, and what exactly to do differently next time in a case like this. Name the figures that show it, exactly as they are given; invent none. No dollar amounts. If nothing should be done differently, say so.
Answer with the sentences only, in ${language}, so that someone who has never traded understands them.`;
  const text = (await ask({ system, user: storyOf(trade), json: false })).replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('the answer is empty');
  return text.length > LONGEST_REVIEW ? `${text.slice(0, LONGEST_REVIEW)}…` : text;
}

