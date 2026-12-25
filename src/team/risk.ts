// ─── Arithmetic before opinion ───
// What can be calculated is not asked. These rules bind the leader: a trade that
// breaks one of them is not made, however good its story sounds.

import type { Opinion, Analyst } from './types.ts';
import type { Sheet } from './sheet.ts';

/** With four voices of equal weight: one convinced member and nobody against, or two that agree. */
const LEAST_SUPPORT = 0.12;
/** The probable move of the coming hours must be so many times the cost of a trade. */
const LEAST_MOVE_FOR_COST = 3;
const FEWEST_ANALYSTS = 2;

export type Rule = 'data' | 'record' | 'team' | 'cost' | 'odds';

export interface Voice {
  member: Analyst;
  weight: number;
  opinion: Opinion | undefined;
}

/** What the team thinks of a market: from -1, all down, to +1, all up. A member without an answer has no voice, "none" is a voice for nothing. */
export function teamView(voices: readonly Voice[]): number {
  let sum = 0;
  let weights = 0;
  for (const { weight, opinion } of voices) {
    if (!opinion) continue;
    weights += weight;
    if (opinion.view !== 'none') sum += weight * opinion.strength * (opinion.view === 'up' ? 1 : -1);
  }
  return weights > 0 ? sum / weights : 0;
}

/** Why this trade may not be made; null when nothing speaks against it. */
export function forbidden(sheet: Sheet, side: 'buy' | 'sell', voices: readonly Voice[]): { rule: Rule; why: string } | null {
  if (sheet.expected === null || sheet.condition === null) return { rule: 'data', why: 'there is too little price history to measure this market' };
  if (voices.filter((v) => v.opinion).length < FEWEST_ANALYSTS) return { rule: 'data', why: 'too few of the analysts answered' };
  const support = teamView(voices) * (side === 'buy' ? 1 : -1);
  if (support < LEAST_SUPPORT) {
    return { rule: 'team', why: `the team does not stand behind it: ${support.toFixed(2)} of at least ${LEAST_SUPPORT.toFixed(2)}` };
  }
  if (sheet.expected < LEAST_MOVE_FOR_COST * sheet.cost) {
    return { rule: 'cost', why: `the price will probably move ${(100 * sheet.expected).toFixed(2)}% in four hours, less than ${LEAST_MOVE_FOR_COST} times the ${(100 * sheet.cost).toFixed(2)}% a trade costs` };
  }
  const odds = sheet.oddsHere;
  if (odds?.clear && odds.mean > 0 !== (side === 'buy')) {
    return { rule: 'odds', why: `after hours like this one the price clearly went the other way: ${(100 * odds.mean).toFixed(2)}% on average in ${odds.cases} cases` };
  }
  return null;
}
