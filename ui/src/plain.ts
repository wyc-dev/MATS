// Turns the server's internal words into the plain ones on the screen.

import type { I18n, TextKey } from './i18n';
import type { AgentThought, AuditEntry, Position, ProviderState, ProviderStatus, TradeMode, TradeRecord } from './types';

/** A file to double-click on a Mac or on Windows, a command elsewhere. */
export function howToStart(t: I18n['t']): string {
  const file = /Macintosh/.test(navigator.userAgent) ? 'start.command' : /Windows/.test(navigator.userAgent) ? 'start.bat' : null;
  return file ? t('startByFile', { file }) : t('startByCommand');
}

export type Action = 'buy' | 'sell' | 'hold' | 'close';

export function toAction(action: string | undefined): Action {
  return action === 'buy' || action === 'sell' || action === 'close' ? action : 'hold';
}

/** The team in the order it speaks. The leader comes first on the screen, because the leader decides. */
export const TEAM = [
  'meta_agent',
  'fractal_momentum_sentinel',
  'onchain_whisperer',
  'rbc_sentiment_analyst',
  'news_reporter',
  'skeptics',
  'independent_risk_auditor',
] as const;

export type TeamRole = (typeof TEAM)[number];

const FAILURES = ['signed_out', 'quota', 'timeout', 'offline', 'too_long', 'model', 'unreadable'] as const;

/** Why an AI gave no answer. */
export function whyNoAnswer(thought: AgentThought | undefined, t: I18n['t']): string {
  const known = FAILURES.find((f) => f === thought?.metadata?.failure);
  return known ? t(`fail_${known}`) : (thought?.metadata?.digestedReason ?? '');
}

const CLOSE_REASONS: Array<[RegExp, TextKey]> = [
  [/^tp_hit$/, 'cr_target'],
  [/^sl_tp$|stop/, 'cr_stop'],
  [/^consensus_reversal$/, 'cr_mind'],
  [/^consensus$/, 'cr_team'],
  [/^manual$/, 'cr_you'],
  [/reconciliation|exchange_closed/, 'cr_exchange'],
  [/thesis/, 'cr_reason'],
  [/^trend_turned$/, 'cr_trend'],
  [/reversal/, 'cr_turn'],
  [/lock/, 'cr_lock'],
];

export function closeReason({ closeReason: reason, pnl }: Pick<TradeRecord, 'closeReason' | 'pnl'>): TextKey {
  const key = CLOSE_REASONS.find(([pattern]) => reason && pattern.test(reason))?.[1] ?? 'cr_unknown';
  // Older records have one word for the stop and the target. With a loss it can only be the stop.
  return key === 'cr_stop' && pnl > 0 ? 'cr_stop_or_target' : key;
}

/**
 * MATS writes some notes itself, always in the same form. They are put into the
 * reader's language here; only what an AI wrote needs an AI to explain it.
 */
export function ownNote(words: string, { t, list }: Pick<I18n, 't' | 'list'>): string | undefined {
  if (words.startsWith('Slow trend:')) {
    // "Slow trend: month up, quarter down, year unknown."
    const answers = [...words.matchAll(/\b(month|quarter|year) (up|down)\b/g)].map(([, span, way]) =>
      t(way === 'up' ? 'trendHigher' : 'trendLower', { then: t(`trend_${span as 'month' | 'quarter' | 'year'}`) }),
    );
    return answers.length ? t('trendWhy', { parts: list(answers) }) : t('trendTurned');
  }
  const most = /^Majority: ([A-Z]+) \(/.exec(words)?.[1];
  if (most) return t('noteMajority', { action: t(`short_${toAction(most.toLowerCase())}`) });
  const checked = /^Reviewed (\d+) agents .*No logical inconsistencies detected\.$/s.exec(words)?.[1];
  if (checked) return t('noteChecked', { n: checked });
  if (words === 'No argument provided.') return t('noteNothing');
  return undefined;
}

/** Only these closings have a reason that an AI wrote; for the others the badge says it all. */
export const closedByWords = (reason: string | null | undefined): boolean => reason === 'consensus' || reason === 'thesis_invalidation';

/** The server fills a missing reason with a note to itself; there is nothing in it for the reader. */
export const saysSomething = (words: string | undefined): words is string => Boolean(words?.trim()) && !/restored thesis fallback/.test(words ?? '');

const BLOCKED_BY: Array<[RegExp, TextKey]> = [
  [/^vol-gate/, 'gate_data'],
  [/direction-restrict/, 'gate_direction'],
  [/terminal-agent/, 'gate_yourwords'],
  [/loss-streak|macro|mae-pattern/, 'gate_losses'],
  [/throttle|reentry|reopen|churn/, 'gate_toosoon'],
  [/premature|p9-|flip-profit|close-validation|trend-hold|giveback/, 'gate_keep'],
  [/trend|four-window|direction-flip|momentum/, 'gate_trend'],
  [/sl-volatility|regime-sl/, 'gate_stop'],
  [/(^|-)ev(-|$)|equilibrium|expectancy|olr|fp-|convexity/, 'gate_odds'],
  [/entry-gate|conviction|trust|consensus|pwin/, 'gate_unsure'],
];

const ORDER_REFUSED: Array<[RegExp, TextKey]> = [
  [/paused/i, 'gate_paused'],
  [/existing position remains/, 'gate_open'],
  [/^\[own-trade\]/, 'gate_own'],
  [/^\[no-stop\]/, 'gate_nostop'],
  [/^\[loss-limit\]|daily loss limit|trading halted/i, 'gate_limit'],
  [/^tail-watchdog/, 'gate_losses'],
  [/^\[reentry-cooldown\]/, 'gate_toosoon'],
  [/^SL too tight/, 'gate_stop'],
  [/cumulative margin|^correlation-budget|^atomic-reserve/i, 'gate_most'],
  [/insufficient|minimum value/i, 'gate_money'],
  [/does not exist/i, 'gate_key'],
];

/** Why Hyperliquid, or MATS itself, did not take an order. */
export const orderRefused = (reason: string): TextKey => ORDER_REFUSED.find(([pattern]) => pattern.test(reason))?.[1] ?? 'gate_order';

/** Why the AI's wish to trade was not carried out, and the server's own words for it. */
export function blockedBy(entry: AuditEntry): { key: TextKey; detail: string } | null {
  if (entry.executed) return null;
  const gate = entry.gates.find((g) => !g.passed);
  if (!gate) return { key: 'gate_other', detail: '' };
  const detail = `${gate.gate}: ${gate.reason}`;
  if (gate.gate === 'execution') return { key: orderRefused(gate.reason), detail };
  if (/^(mom24-guard|chase-tail):/.test(gate.reason)) return { key: 'gate_norise', detail };
  return { key: BLOCKED_BY.find(([pattern]) => pattern.test(gate.gate))?.[1] ?? 'gate_other', detail };
}

/** Practice and real trades arrive mixed. */
export function ofMode<T extends Pick<TradeRecord | Position, 'agentId'>>(items: readonly T[], mode: TradeMode): T[] {
  return items.filter((item) => (item.agentId === 'hyperliquid-real') === (mode === 'real'));
}

const LOST: ReadonlySet<ProviderState> = new Set<ProviderState>([
  'signed_out',
  'not_installed',
  'no_key',
  'key_rejected',
  'no_model',
  'offline',
]);

/** Certainly unusable. A check that is still running or got no answer is not. */
export const isLost = (provider: ProviderStatus | undefined): boolean => provider !== undefined && LOST.has(provider.state);
