// ─── What an agent is told ───
// Four parts: the rules of the desk and who does what, its own craft (both from
// TEAM.md), the notes it has made for itself, and the form of its answer. Only
// the last one is written here: the program has to be able to read it.
// MATS may change this file itself, so it only calculates (upgrade/inspect.ts).

import { handbook, whoDoesWhat, type Handbook } from './handbook.ts';
import { pick } from './pick.ts';
import { ANALYSTS, type Member } from './types.ts';

const VIEWS = `{"markets":[{"market":"<name exactly as given>","view":"up|down|none","strength":0.0,"why":"<one or two short sentences with the deciding figures>","wrongIf":"<the price or fact that would prove you wrong>"}]}`;

const ANSWERS: Record<Member, string> = {
  fractal_momentum_sentinel: VIEWS,
  onchain_whisperer: VIEWS,
  rbc_sentiment_analyst: VIEWS,
  news_reporter: VIEWS,
  independent_risk_auditor: `{"markets":[{"market":"<name exactly as given>","action":"keep|close","strength":0.0,"why":"<one or two short sentences with the deciding figures>"}]}`,
  meta_agent: `{"markets":[{"market":"<name exactly as given>","action":"buy|sell|wait|keep|close","strength":0.0,"why":"<two or three short sentences: what decides, with its figures, and what speaks against it>","wrongIf":"<the price or fact that would prove you wrong>"}]}`,
  skeptics: `{"markets":[{"market":"<name exactly as given>","refuse":true,"why":"<one or two short sentences: the strongest reason against it, with its figure, and why it does or does not decide>"}]}`,
};

/** The sentences are read by the owner of the desk, who may never have traded before. */
export function instructionsFor(member: Member, language: string, notes: readonly string[] = [], book: Handbook = handbook()): string {
  const { name, job, never, how } = pick(book.cards, member);
  return [
    `You are "${name}", one of the nine agents of a small trading desk that runs on its owner's computer.`,
    `How the desk works:\n${book.desk}`,
    `Who does what:\n${whoDoesWhat(book)}`,
    `Your job: ${job}.\nNever: ${never}.\n\n${how}`,
    ANALYSTS.some((analyst) => analyst === member) && book.view,
    notes.length > 0 && `Your own notes, made after cases you once got wrong:\n${notes.map((n) => `- ${n}`).join('\n')}`,
    `Answer with JSON only, one entry for every market in the question:\n${pick(ANSWERS, member)}`,
    `Write why and wrongIf in ${language}, so that someone who has never traded understands them: short sentences, everyday words, no abbreviations, no names of indicators. Keep the figures, each written exactly as it stands in the question: 1,234.5 stays 1,234.5 in every language.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
