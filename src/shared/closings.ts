// ─── Why a trade ended ───
// One reading of the records for the page, the daily report and the messages. The words stand in src/words.

import type { TextKey } from './say.ts';

const KNOWN: ReadonlyArray<readonly [RegExp, TextKey & `end_${string}`]> = [
  [/^tp_hit$/, 'end_target'],
  [/^no_stop$/, 'end_no_stop'],
  [/^sl_tp$|stop/, 'end_stop'],
  [/^turned$/, 'end_turned'],
  [/^spike$/, 'end_spike'],
  [/^consensus$/, 'end_team'],
  [/^manual$/, 'end_you'],
  // Words of earlier versions.
  [/^consensus_reversal$/, 'end_mind'],
  [/reconciliation|exchange_closed/, 'end_exchange'],
  [/thesis/, 'end_reason'],
  [/reversal|trend_turned/, 'end_turned'],
  [/lock/, 'end_lock'],
];

export function endOf(reason: string | null | undefined, pnl: number): TextKey {
  const found = KNOWN.find(([pattern]) => reason && pattern.test(reason))?.[1] ?? 'end_unknown';
  // Older records have one word for the stop and the target. With a loss it can only be the stop.
  return found === 'end_stop' && pnl > 0 ? 'end_stop_or_target' : found;
}
