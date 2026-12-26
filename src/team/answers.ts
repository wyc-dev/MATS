// ─── Reading what the team says ───
// Only what was asked for counts: a market that was not in the question, an
// unknown word or a missing reason is dropped, never repaired by guessing.

import { readJsonAnswer } from '../llm/json-answer.ts';
import type { Opinion, View } from './types.ts';

type Plan = 'buy' | 'sell' | 'wait' | 'keep' | 'close';

export interface Wish {
  symbol: string;
  action: Plan;
  strength: number;
  why: string;
  wrongIf: string;
}

interface Check {
  symbol: string;
  refuse: boolean;
  why: string;
}

const words = (x: unknown) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '');
const strengthOf = (x: unknown) => {
  const n = typeof x === 'string' ? parseFloat(x) : typeof x === 'number' ? x : NaN;
  // Some models answer in percent.
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n > 1 ? n / 100 : n)) : 0;
};
const bare = (symbol: string) => symbol.slice(symbol.indexOf(':') + 1).toLowerCase();
/** Above every market stands "MU (Micron, stock)", and now and then an AI writes down all of it. */
const codeIn = (said: string) => /[a-z0-9:]+/.exec(said)?.[0] ?? '';

/** The entries of an answer by the market they are about; null when there is no answer in it. */
function entries(answer: string, symbols: readonly string[]): Map<string, Record<string, unknown>> | null {
  const list = readJsonAnswer(answer, 'markets')?.['markets'];
  if (!Array.isArray(list)) return null;
  const found = new Map<string, Record<string, unknown>>();
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object') continue;
    const said = codeIn(words((entry as Record<string, unknown>)['market']).toLowerCase());
    const symbol = symbols.find((s) => s.toLowerCase() === said) ?? symbols.find((s) => bare(s) === bare(said));
    if (symbol && !found.has(symbol)) found.set(symbol, entry as Record<string, unknown>);
  }
  return found.size > 0 ? found : null;
}

const VIEWS: readonly View[] = ['up', 'down', 'none'];

export function readOpinions(answer: string, symbols: readonly string[]): Opinion[] | null {
  const found = entries(answer, symbols);
  return (
    found &&
    [...found].flatMap(([symbol, e]) => {
      const said = VIEWS.find((v) => v === words(e['view']).toLowerCase());
      if (!said) return [];
      const why = words(e['why']);
      const strength = strengthOf(e['strength']);
      // A direction without a reason or without any strength is no direction.
      const view = why && strength > 0 ? said : 'none';
      return [{ symbol, view, strength: view === 'none' ? 0 : strength, why, wrongIf: words(e['wrongIf']) }];
    })
  );
}

/** `open` names the markets in which a trade is running: there the choice is keep or close, elsewhere buy, sell or wait. */
export function readWishes(answer: string, symbols: readonly string[], open: ReadonlySet<string>): Wish[] | null {
  const found = entries(answer, symbols);
  return (
    found &&
    [...found].flatMap(([symbol, e]) => {
      const allowed: readonly Plan[] = open.has(symbol) ? ['keep', 'close'] : ['buy', 'sell', 'wait'];
      const action = allowed.find((a) => a === words(e['action']).toLowerCase());
      if (!action) return [];
      return [{ symbol, action, strength: strengthOf(e['strength']), why: words(e['why']), wrongIf: words(e['wrongIf']) }];
    })
  );
}

export function readChecks(answer: string, symbols: readonly string[]): Check[] | null {
  const found = entries(answer, symbols);
  return (
    found &&
    [...found].flatMap(([symbol, e]) => (typeof e['refuse'] === 'boolean' ? [{ symbol, refuse: e['refuse'], why: words(e['why']) }] : []))
  );
}
