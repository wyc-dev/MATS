// Turns the server's words into sentences on the screen.

import { fullName, ticker } from './format';
import type { I18n, TextKey } from './i18n';
import type { Barrier, Decision, Figures, MarketView, Member, ProviderState, ProviderStatus, Role, Rule, TradeRecord } from './types';

/** A file to double-click on a Mac or on Windows, a command elsewhere. */
export function howToStart(t: I18n['t']): string {
  const file = /Macintosh/.test(navigator.userAgent) ? 'start.command' : /Windows/.test(navigator.userAgent) ? 'start.bat' : null;
  return file ? t('startByFile', { file }) : t('startByCommand');
}

/** The nine in the order in which the work goes through their hands. */
export const ROLES: readonly Role[] = [
  'market_agent',
  'fractal_momentum_sentinel',
  'onchain_whisperer',
  'rbc_sentiment_analyst',
  'news_reporter',
  'independent_risk_auditor',
  'meta_agent',
  'skeptics',
  'terminal_agent',
];
export const isMember = (role: Role): role is Member => role !== 'market_agent' && role !== 'terminal_agent';
/** Their voices are weighed; the others decide or check. */
export const hasVoice = (role: Role): boolean => ROLES.indexOf(role) >= 1 && ROLES.indexOf(role) <= 4;

export const nameOf = (symbol: string, lang: I18n['lang']): string => fullName(symbol, lang) ?? ticker(symbol);

const FAILURES = ['signed_out', 'quota', 'timeout', 'offline', 'too_long', 'model', 'unreadable'] as const;

/** Why an AI gave no answer. */
export function whyNoAnswer(failure: string | undefined, t: I18n['t']): string {
  return t(`fail_${FAILURES.find((f) => f === failure) ?? 'other'}`);
}

// ─── Why not ───

const ORDER_REFUSED: Array<[RegExp, TextKey]> = [
  [/paused/i, 'no_paused'],
  [/already has a trade|existing position/i, 'no_open'],
  [/^\[own-trade\]/, 'no_own'],
  [/^\[no-stop\]/, 'no_stop'],
  [/^\[loss-limit\]/, 'no_limit'],
  [/cumulative margin/i, 'no_most'],
  [/insufficient|minimum value/i, 'no_funds'],
  [/does not exist/i, 'no_key'],
];

const percent = (x: unknown) => `${(100 * Math.abs(Number(x))).toFixed(Math.abs(Number(x)) < 0.0995 ? 2 : 1)}%`;

/** Why a trade was not made or cannot be made. `why`: the server's own words, needed for the Doubter and for an order. */
export function because(by: Rule | 'doubter' | 'order' | 'paused', why: string, figures: Figures | undefined, { t, lang }: Pick<I18n, 't' | 'lang'>): string {
  const f = figures ?? {};
  switch (by) {
    case 'limit':
      return t(f['kind'] === 'unknown' ? 'no_unknown' : 'no_limit');
    case 'money':
      return t('no_funds');
    case 'room':
      return t('no_most');
    case 'exam':
      return t('no_exam', { who: t(`role_${f['member'] === 'skeptics' ? 'skeptics' : 'meta_agent'}`) });
    case 'owner':
      return f['text'] ? t('no_rule', { rule: String(f['text']) }) : t('no_rules');
    case 'own':
      return t('no_own');
    case 'rest':
      return t(f['kind'] === 'gain' ? 'no_rest_gain' : f['kind'] === 'two_losses' ? 'no_rest_two' : 'no_rest_loss', { hours: String(f['hours'] ?? 1) });
    case 'losing':
      return t('no_losing', { won: String(f['won'] ?? 0), n: String(f['trades'] ?? 0) });
    case 'same_bet':
      return t('no_same', { market: nameOf(String(f['market'] ?? ''), lang) });
    case 'cost':
      return t('no_cost', { move: percent(f['move']), cost: percent(f['cost']) });
    case 'odds':
      return t('no_odds', { n: String(f['cases'] ?? '') });
    case 'tide':
      return t('no_tide', { move: percent(f['move']) });
    case 'moved':
      return t('no_moved', { move: percent(f['move']) });
    case 'doubter':
      return why.startsWith('the Doubter gave no answer') ? t('no_doubter_silent') : t('no_doubter', { why });
    case 'order':
      return t(ORDER_REFUSED.find(([pattern]) => pattern.test(why))?.[1] ?? 'no_order');
    default:
      return t(`no_${by}`);
  }
}

/** Why nothing can be opened in this market now; null when something can. Both reasons when they differ. */
export function closedNow({ barriers: { buy, sell } }: MarketView, i18n: Pick<I18n, 't' | 'lang'>): string | null {
  if (!buy || !sell) return null;
  const say = (b: Barrier) => because(b.rule, b.why, b.figures, i18n);
  const [first, second] = [say(buy), say(sell)];
  return first === second ? first : i18n.t('no_both', { buy: first, sell: second });
}

/** What came of a decision to act; null when there was nothing to do. */
export function outcomeOf({ action, stopped, outcome }: Decision, i18n: Pick<I18n, 't' | 'lang'>): { done: boolean; text: string } | null {
  if (action === 'hold') return null;
  const closing = action === 'close';
  if (outcome?.done) return { done: true, text: i18n.t(closing ? 'didClose' : 'traded') };
  const why = stopped ? because(stopped.by, stopped.why, stopped.figures, i18n) : outcome ? because(outcome.by, outcome.detail, outcome.figures, i18n) : null;
  return why ? { done: false, text: i18n.t(closing ? 'notClosed' : 'notTraded', { why }) } : null;
}

// ─── Past trades ───

const CLOSE_REASONS: Array<[RegExp, TextKey]> = [
  [/^tp_hit$/, 'cr_target'],
  [/^sl_tp$|stop/, 'cr_stop'],
  [/^turned$/, 'cr_turn'],
  [/^spike$/, 'cr_spike'],
  [/^consensus$/, 'cr_team'],
  [/^manual$/, 'cr_you'],
  // Words of earlier versions.
  [/^consensus_reversal$/, 'cr_mind'],
  [/reconciliation|exchange_closed/, 'cr_exchange'],
  [/thesis/, 'cr_reason'],
  [/reversal|trend_turned/, 'cr_turn'],
  [/lock/, 'cr_lock'],
];

export function closeReason({ closeReason: reason, pnl }: Pick<TradeRecord, 'closeReason' | 'pnl'>): TextKey {
  const key = CLOSE_REASONS.find(([pattern]) => reason && pattern.test(reason))?.[1] ?? 'cr_unknown';
  // Older records have one word for the stop and the target. With a loss it can only be the stop.
  return key === 'cr_stop' && pnl > 0 ? 'cr_stop_or_target' : key;
}

/** Only these closings have a reason that an AI wrote; for the others the badge says it all. */
export const closedByWords = (reason: string | null | undefined): boolean => reason === 'consensus' || reason === 'thesis_invalidation';

/** Earlier versions filled a missing reason with a note to themselves; there is nothing in it for the reader. */
export const saysSomething = (words: string | undefined): words is string => Boolean(words?.trim()) && !/restored thesis fallback/.test(words ?? '');

// ─── The AI in use ───

const LOST: ReadonlySet<ProviderState> = new Set<ProviderState>(['signed_out', 'not_installed', 'no_key', 'key_rejected', 'no_model', 'offline']);

/** Certainly unusable. A check that is still running or got no answer is not. */
export const isLost = (provider: ProviderStatus | undefined): boolean => provider !== undefined && LOST.has(provider.state);
