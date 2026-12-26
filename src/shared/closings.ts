// ─── Why a trade ended ───
// One set of words for the page, the daily report and the messages.

import type { Lang } from './names.ts';

const WORDS = {
  target: ['Target reached', '達到停利'],
  stop: ['Stop-loss reached', '觸及停損'],
  stop_or_target: ['Stop-loss or target reached', '觸及停損或停利'],
  turned: ['The market turned against it', '市場轉向'],
  spike: ['A sudden run was taken as profit', '急漲急跌時獲利了結'],
  team: ['The AI team chose to close', 'AI 團隊決定平倉'],
  you: ['Closed by hand', '手動平倉'],
  exchange: ['Closed at Hyperliquid', '在 Hyperliquid 平倉'],
  no_stop: ['Closed at once: Hyperliquid took no stop-loss', 'Hyperliquid 不接受停損，立即平倉'],
  // Words of earlier versions.
  mind: ['The AI team changed its mind', 'AI 團隊改變看法'],
  reason: ['The reason for the trade was gone', '開倉的理由不再成立'],
  lock: ['Profit was secured', '鎖定獲利'],
  unknown: ['Reason not recorded', '沒有記錄原因'],
} as const satisfies Record<string, readonly [string, string]>;

const KNOWN: ReadonlyArray<readonly [RegExp, keyof typeof WORDS]> = [
  [/^tp_hit$/, 'target'],
  [/^no_stop$/, 'no_stop'],
  [/^sl_tp$|stop/, 'stop'],
  [/^turned$/, 'turned'],
  [/^spike$/, 'spike'],
  [/^consensus$/, 'team'],
  [/^manual$/, 'you'],
  [/^consensus_reversal$/, 'mind'],
  [/reconciliation|exchange_closed/, 'exchange'],
  [/thesis/, 'reason'],
  [/reversal|trend_turned/, 'turned'],
  [/lock/, 'lock'],
];

export function closingWords(reason: string | null | undefined, pnl: number, lang: Lang): string {
  const found = KNOWN.find(([pattern]) => reason && pattern.test(reason))?.[1] ?? 'unknown';
  // Older records have one word for the stop and the target. With a loss it can only be the stop.
  return WORDS[found === 'stop' && pnl > 0 ? 'stop_or_target' : found][lang === 'zh' ? 1 : 0];
}
