// Turns the server's words into sentences on the screen.

import { nameOf } from '../../src/shared/names.ts';
import { pctChange } from './format';
import type { I18n, TextKey } from './i18n';
import type { Barrier, Decision, Figures, LiveData, MarketView, Member, ProviderState, ProviderStatus, Role, Rule } from './types';

export { closingWords } from '../../src/shared/closings.ts';
export { nameOf };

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

const FAILURES = ['signed_out', 'versions', 'quota', 'timeout', 'offline', 'too_long', 'model', 'unreadable'] as const;

/** What went wrong when the last look ended without a word of the Leader because somebody got no answer. */
export function missingAnswer({ at, members }: LiveData['look']): string | undefined {
  const answers = members.filter((m) => m.at >= at);
  return answers.some((m) => m.member === 'meta_agent' && !m.failure) ? undefined : answers.find((m) => m.failure)?.failure;
}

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

const signedPercent = (x: unknown) => pctChange(100 * Number(x), 1);
const percent = (x: unknown) => `${(100 * Math.abs(Number(x))).toFixed(Math.abs(Number(x)) < 0.0995 ? 2 : 1)}%`;

/** Why a trade was not made or cannot be made. `why`: the server's own words, needed for the Doubter and for an order. */
function because(by: Rule | 'doubter' | 'silence' | 'order' | 'paused', why: string, figures: Figures | undefined, { t, lang }: Pick<I18n, 't' | 'lang'>): string {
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
    case 'doubted':
      return t('no_doubted', { minutes: String(f['minutes'] ?? '') });
    case 'long':
      return t('no_long', { month: signedPercent(f['month']), quarter: signedPercent(f['quarter']) });
    case 'odds':
      return t('no_odds', { n: String(f['cases'] ?? '') });
    case 'tide':
      return t('no_tide', { move: percent(f['move']) });
    case 'moved':
      return t('no_moved', { move: percent(f['move']) });
    case 'doubter':
      return t('no_doubter', { why });
    case 'order':
      return t(ORDER_REFUSED.find(([pattern]) => pattern.test(why))?.[1] ?? 'no_order');
    default:
      return t(`no_${by}`);
  }
}

/** Fees so high that a trade pays at no hour of the day, whichever way it goes. */
export const tooDear = ({ barriers: { buy, sell } }: MarketView): boolean => [buy, sell].every((b) => b?.rule === 'cost' && b.figures?.['kind'] === 'always');

/** Why nothing can be opened in this market now, both reasons when they differ; null when something can. */
export function closedNow(view: MarketView, i18n: Pick<I18n, 't' | 'lang'>): string | null {
  const { buy, sell } = view.barriers;
  if (!buy || !sell) return null;
  const { t } = i18n;
  const say = (b: Barrier) => because(b.rule, b.why, b.figures, i18n);
  if (buy.rule === 'cost' && sell.rule === 'cost') {
    // The two sides cost a little more or less: the cheaper one says enough.
    const cheaper = Number(buy.figures?.['cost']) <= Number(sell.figures?.['cost']) ? buy : sell;
    const { cost, liveliest } = cheaper.figures ?? {};
    return tooDear(view) ? t('closedAlways', { cost: percent(cost), move: percent(liveliest) }) : t('closedNow', { why: say(cheaper) });
  }
  const [first, second] = [say(buy), say(sell)];
  return t('closedNow', { why: first === second ? first : t('no_both', { buy: first, sell: second }) });
}

/** What came of a decision to act; null when there was nothing to do. */
export function outcomeOf({ action, stopped, outcome }: Decision, i18n: Pick<I18n, 't' | 'lang'>): { done: boolean; text: string } | null {
  if (action === 'hold') return null;
  const closing = action === 'close';
  if (outcome?.done) return { done: true, text: i18n.t(closing ? 'didClose' : 'traded') };
  const why = stopped ? because(stopped.by, stopped.why, stopped.figures, i18n) : outcome ? because(outcome.by, outcome.detail, outcome.figures, i18n) : null;
  return why ? { done: false, text: i18n.t(closing ? 'notClosed' : 'notTraded', { why }) } : null;
}

export type Short = Decision['action'] | 'keep' | 'not';

/** The same in one word: what is wanted, or that nothing came of it. */
export function shortOf({ action, stopped, outcome }: Decision, holds: boolean): Short {
  const refused = Boolean(stopped) || outcome?.done === false;
  if (action === 'hold' || (action === 'close' && refused)) return holds ? 'keep' : 'hold';
  return refused ? 'not' : action;
}

// ─── Past trades ───

/** Only these closings have a reason that an AI wrote; for the others the badge says it all. */
export const closedByWords = (reason: string | null | undefined): boolean => reason === 'consensus' || reason === 'thesis_invalidation';

/** Earlier versions filled a missing reason with a note to themselves; there is nothing in it for the reader. */
export const saysSomething = (words: string | undefined): words is string => Boolean(words?.trim()) && !/restored thesis fallback/.test(words ?? '');

// ─── The AI in use ───

const LOST: ReadonlySet<ProviderState> = new Set<ProviderState>(['signed_out', 'not_installed', 'no_key', 'key_rejected', 'no_model', 'offline']);

/** Certainly unusable. A check that is still running or got no answer is not. */
export const isLost = (provider: ProviderStatus | undefined): boolean => provider !== undefined && LOST.has(provider.state);
