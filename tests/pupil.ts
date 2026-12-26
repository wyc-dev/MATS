// An AI that sits exams the way a test wants it to.

import { makeExam, type Case, type Exam } from '../src/team/exam.ts';
import type { Answer, Question } from '../src/team/team.ts';
import type { Member } from '../src/team/types.ts';

export type Pick = (c: Case) => string;
export const correct: Pick = (c) => c.right[0]!;
/** Always the answer that commits to nothing. */
export const timid = (member: Member): Pick => (c) => (member === 'independent_risk_auditor' || (member === 'meta_agent' && c.sheet.open) ? 'keep' : member === 'meta_agent' ? 'wait' : member === 'skeptics' ? 'pass' : 'none');

/** In the form in which its member has to answer. */
export function answerBy(pick: Pick, exam: Exam, sheets: ReadonlyArray<{ symbol: string }>, why = 'because of the figures'): string {
  const entry = (symbol: string) => {
    const word = pick(exam.cases.find((c) => c.sheet.symbol === symbol)!);
    if (exam.member === 'skeptics') return { market: symbol, refuse: word === 'refuse', why };
    if (exam.member === 'meta_agent' || exam.member === 'independent_risk_auditor') return { market: symbol, action: word, strength: 0.6, why, wrongIf: '' };
    return { market: symbol, view: word, strength: 0.6, why, wrongIf: '' };
  };
  return JSON.stringify({ markets: sheets.map((s) => entry(s.symbol)) });
}

/** `seed` says which exam comes next, so that the pupil knows it as well. */
export function pupil(pick: (question: Question) => Pick, notes: readonly string[] = []) {
  let seeds = 100;
  const asked: Question[] = [];
  const ask = async (question: Question): Promise<Answer> => {
    asked.push(question);
    if (question.system.includes('you write the notes')) return { text: JSON.stringify({ notes }), model: 'model', latencyMs: 1 };
    const exam = makeExam(question.member, seeds);
    const sheets = exam.cases.map((c) => c.sheet).filter((s) => question.user.includes(`### ${s.symbol} (`));
    return { text: answerBy(pick(question), exam, sheets), model: 'model', latencyMs: 1 };
  };
  return { asked, ask, seed: () => ++seeds, free: () => Promise.resolve() };
}
