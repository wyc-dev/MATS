// ─── MATS improves its own program ───
// Models learn faster than programs are rewritten. So the strongest one the
// owner has connected (the Assistant's) reads how the team works, how well it
// has done, and what became of earlier changes, and proposes one change. What
// happens to the proposal is decided by tests, not by its author:
//
//   read      only open files, nothing but calculation (edits.ts, inspect.ts)
//   built     in a copy, on a branch of its own (workshop.ts)
//   tested    types, a real start, every test of the present program
//   examined  the same exam with the present and with the new questions
//   merged    only then; and for a week it is on trial (trial.ts)

import { CONDITION_WORDS, trackWords } from '../team/briefs.ts';
import type { Marks } from '../team/exam.ts';
import type { Fit } from '../team/fit.ts';
import type { Scoreboard } from '../team/scoreboard.ts';
import { better, paperOf, sitPaper, trusted, type Paper, type Training } from '../team/training.ts';
import { MEMBERS, type Condition, type Member } from '../team/types.ts';
import { applyEdits, FORM, OPEN_FILES, readProposal, type OpenFile } from './edits.ts';
import { reasonsAgainst } from './inspect.ts';
import type { CodeStep, Step, StepWhy } from './steps.ts';
import type { Bench } from './workshop.ts';

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
export type AskAuthor = (messages: Message[]) => Promise<{ text: string; model: string }>;

/** After so many proposals that do not even pass the tests it is left at that. */
const ROUNDS = 4;
/** Longer questions cost more with every look. */
const LONGER = 1.5;

/** Closed files the author needs to know: what is measured, and what can be calculated from it. */
const TO_READ = ['src/team/sheet.ts', 'src/team/conditions.ts', 'src/team/pick.ts'] as const;

interface Improvement extends Training {
  scoreboard: Scoreboard;
  askAuthor: AskAuthor;
  /** In which the owner reads. */
  language: string;
  /** For the page: what is being done now. */
  stage(stage: Stage): void;
}
export type Stage = 'tests' | 'writing' | 'exam';

type Improved =
  | (Pick<CodeStep, 'title' | 'by' | 'files' | 'detail'> & { scores: { before: number; after: number } })
  | { refused: StepWhy; detail: string; title?: string; by?: string };

const pct = (x: number) => `${(100 * x).toFixed(0)}%`;

function instructions(language: string): string {
  return `You are the Assistant of a small trading desk that runs on its owner's computer: nine agents, each an AI with a job of its own, and a program between them. This time you improve the desk itself. AI models learn faster than programs are rewritten: you may see what the author of this program could not.

Propose ONE change, with one reason, small enough to be judged. In service every view of every agent is compared with the price 4 hours later; a change that does harm is taken back.

What helps:
- a figure that an agent needs for its job and does not get, calculated from what the sheet already holds;
- a figure nobody can use, taken out;
- a rule of an agent's craft that is wrong, missing or unclear;
- a question put together so that what decides is seen first.
What does not help: longer texts, general advice, other words for the same, a figure for its own sake.

Choose by the measured weaknesses. When neither they nor the files call for a change, answer only "TITLE: nothing". That is a good answer.

Open to you: ${OPEN_FILES.join(', ')}. Everything else is closed: the measuring, the rules that bind the Leader, orders, stops, limits, the exam and the records. The program reads the answers of the agents by their present form; it has to stay.

Program text: TypeScript under "strict", "noUncheckedIndexedAccess" and "noUnusedLocals", in the style of the file. It only calculates and writes sentences, and it is read before it is run; anything else in it is refused:
- it is made of constants, functions, "if" and "return". No loops, no "let", no assignment, no classes, no "this", "async", "throw" or "function" expression. Nothing is changed after it was made: map, filter, flatMap and reduce instead of a loop, toSorted instead of sort, [...list, x] instead of push;
- an entry is read by its written name, by pick(list, name) from "./pick.ts", or by .at(number) in a row;
- new imports are only types ("import type") and what sheet.ts, conditions.ts, briefs.ts and pick.ts export;
- no "any", no "as" except "as const", no new regular expression, no files, no network, no clock (the time is given as "now").
It must work when a market is new and has little history.
What the agents read is plain English: short sentences, no names of indicators, every figure measured or calculated, none invented.

Your answer has exactly this form, with a FILE block for every file, and nothing else:
${FORM}
OWNER: <one or two sentences for the owner in ${language}, in everyday words: what will be different>`;
}

const CONDITIONS = Object.keys(CONDITION_WORDS) as Condition[];

/** How well the team has done, measured. No headline, no word from outside: this text goes to somebody who writes program text. */
function weaknesses(fit: Fit, scoreboard: Scoreboard, now: number): string {
  return MEMBERS.map((member) => {
    const { exam, checks, right } = fit.of(member);
    const { refused, passed } = scoreboard.doubter(now);
    const when = CONDITIONS.map((c) => ({ c, track: scoreboard.recordIn(member, c, now) })).filter(({ track }) => track.judged >= 5);
    return [
      `### ${member}`,
      exam ? `exam: ${pct(exam.score)}${exam.missed?.length ? `. Wrong in: ${exam.missed.slice(0, 4).join(' / ')}` : ''}` : 'exam: not sat yet',
      checks > 0 && `exactness of its answers in service: ${pct(right / checks)}`,
      member === 'skeptics'
        ? `trades it refused would have been ${trackWords(refused)}; trades it let pass were ${trackWords(passed)}`
        : `its views against the price: ${trackWords(scoreboard.recordOf(member, now))}; when it was sure: ${trackWords(scoreboard.recordWhenSure(member, now))}`,
      ...when.map(({ c, track }) => `- when the market was ${CONDITION_WORDS[c]}: ${trackWords(track)}`),
    ]
      .filter(Boolean)
      .join('\n');
  }).join('\n\n');
}

const FATE: Record<Step['state'], string> = { offered: 'waits for the owner', testing: 'is being tested', trial: 'is in service, on trial', kept: 'was kept', back: 'was taken back', refused: 'was refused' };

function earlier(steps: readonly Step[]): string {
  const lines = steps.flatMap((s) => (s.kind === 'code' && s.title ? [`- "${s.title}" ${FATE[s.state]}${s.why ? ` (${s.why}${s.detail && s.state === 'back' ? `: ${s.detail}` : ''})` : ''}`] : []));
  return lines.length > 0 ? lines.slice(0, 12).join('\n') : 'none';
}

/** What each of them is asked today, with one market. */
const examples = (now: number) =>
  MEMBERS.map((member) => `### ${member}\n${paperOf({ member, seed: 7, now, notes: [], atOnce: 1 }).questions[0]}`).join('\n\n');

function material({ fit, scoreboard }: Improvement, steps: readonly Step[], bench: Bench, now: number): string {
  const file = (name: string) => `=== ${name}\n${bench.read(name)}`;
  return [
    `# What was measured\n\n${weaknesses(fit, scoreboard, now)}`,
    `# Earlier changes\n\n${earlier(steps)}`,
    `# The open files\n\n${OPEN_FILES.map(file).join('\n\n')}`,
    `# To know, but closed\n\n${TO_READ.map(file).join('\n\n')}`,
    `# What the agents are asked today, one market each, with made-up prices\n\n${examples(now)}`,
  ].join('\n\n\n');
}

/** Throws when MATS is paused or the AI cannot be reached: then nothing is known, and it is tried again. */
export async function improve(work: Improvement, steps: readonly Step[], bench: Bench, now = Date.now()): Promise<Improved> {
  // A yardstick that is broken here would refuse everything: find that out before a question is spent.
  work.stage('tests');
  const broken = (await bench.types()) ?? (await bench.tests());
  if (broken) return { refused: 'failed', detail: `The tests do not pass on this computer, even without a change: ${broken.slice(0, 600)}` };

  const messages: Message[] = [
    { role: 'system', content: instructions(work.language) },
    { role: 'user', content: material(work, steps, bench, now) },
  ];
  const read = (file: OpenFile) => originals.get(file)!;
  const originals = new Map(OPEN_FILES.map((f) => [f, bench.read(f)]));
  let title = '';
  let by = '';
  let wrong: { why: StepWhy; detail: string } = { why: 'unreadable', detail: '' };

  for (let round = 0; round < ROUNDS; round++) {
    work.stage('writing');
    await work.free();
    const answer = await work.askAuthor(messages);
    by = answer.model;
    const proposal = readProposal(answer.text);
    if (proposal && proposal.edits.length === 0) return { refused: 'nothing', detail: proposal.why, by };
    if (proposal) title = proposal.title;

    const made = proposal && applyEdits(proposal.edits, read);
    if (!made) wrong = { why: 'unreadable', detail: 'Your answer does not have the form that was asked for: TITLE, WHY, then a FILE with FIND and REPLACE blocks for every change, then OWNER.' };
    else if ('problem' in made) wrong = { why: 'forbidden', detail: made.problem };
    else {
      const against = (await Promise.all([...made.files].map(([file, text]) => reasonsAgainst(file, text, read(file))))).flat();
      if (against.length > 0) wrong = { why: 'forbidden', detail: against.join('\n') };
      else {
        work.stage('tests');
        await bench.lay(made.files);
        const failed = (await bench.types()) ?? (await bench.starts()) ?? (await bench.tests());
        if (!failed) {
          const judged = await examine(work, bench);
          if ('refused' in judged) return { ...judged, title, by };
          return { title, by, files: [...made.files.keys()], detail: proposal.owner || proposal.why, scores: judged };
        }
        wrong = { why: 'tests', detail: failed };
      }
    }
    messages.push({ role: 'assistant', content: answer.text }, { role: 'user', content: `This cannot be used:\n${wrong.detail}\n\nSend the whole proposal again in the same form, corrected. The FIND pieces refer to the files as you were given them.` });
  }
  return { refused: wrong.why, detail: wrong.detail.slice(0, 600), title, by };
}

const mean = (values: readonly number[]) => values.reduce((sum, x) => sum + x, 0) / (values.length || 1);
const same = (a: Paper, b: Paper) => a.system === b.system && a.questions.join('\n') === b.questions.join('\n');
const length = (papers: readonly Paper[]) => papers.reduce((sum, p) => sum + p.system.length + p.questions.join('').length, 0);

/**
 * Old and new on the same cases, for every agent that would read something else than today. A case more or less on one
 * paper can be luck, so there are up to three. Worse is what does worse on two of them, or on all papers together.
 */
async function examine(work: Improvement, bench: Bench): Promise<{ before: number; after: number } | { refused: StepWhy; detail: string }> {
  work.stage('exam');
  const { fit, seed = () => Math.floor(Math.random() * 2 ** 31) } = work;
  const results = new Map<Member, Array<{ then: Marks; now: Marks }>>();
  const scores = (list: ReadonlyArray<{ then: Marks; now: Marks }>) => ({ before: mean(list.map((r) => r.then.score)), after: mean(list.map((r) => r.now.score)) });

  for (let paper = 1, who: readonly Member[] = MEMBERS; who.length > 0; paper++) {
    const wanted = { seed: seed(), now: Date.now() };
    const members = who.map((member) => ({ member, notes: fit.of(member).notes, edition: fit.of(member).edition, atOnce: fit.of(member).atOnce }));
    const { papers } = await bench.papers({ ...wanted, members });
    const pairs = members.flatMap((m) => {
      const present = { ...wanted, ...m };
      const [old, changed] = [paperOf(present), papers.find((p) => p.member === m.member)!];
      return same(old, changed) ? [] : [{ present, old, changed }];
    });
    if (paper === 1 && pairs.length === 0) return { refused: 'nothing', detail: 'No agent would read anything else than today' };
    if (length(pairs.map((p) => p.changed)) > LONGER * length(pairs.map((p) => p.old))) return { refused: 'forbidden', detail: 'The questions would become much longer' };

    const doubtful: Member[] = [];
    for (const { present, old, changed } of pairs) {
      const { member } = present;
      const list = [...(results.get(member) ?? []), { then: await sitPaper(present, old, work), now: await sitPaper(present, changed, work) }];
      results.set(member, list);
      const worse = list.filter(({ then, now }) => better(then, now));
      if (worse.length === 2 || worse.some(({ now }) => !trusted(now))) {
        const { before, after } = scores(list);
        return { refused: 'exam', detail: `${member}: ${pct(before)} → ${pct(after)}${list.every(({ now }) => now.safe) ? '' : ', not safe'}` };
      }
      if (worse.length === 1 && paper < 3) doubtful.push(member);
    }
    who = doubtful;
  }
  const { before, after } = scores([...results.values()].flat());
  if (better({ score: before, safe: true }, { score: after, safe: true })) return { refused: 'exam', detail: `all papers together: ${pct(before)} → ${pct(after)}` };
  return { before, after };
}

/** Is there something to improve that can be measured? Without that no question is spent. */
export function hasWeakness(fit: Fit, scoreboard: Scoreboard, now: number): boolean {
  return MEMBERS.some((member) => {
    const { exam, checks, right } = fit.of(member);
    const record = scoreboard.recordOf(member, now);
    return (exam && exam.score < 0.95) || (checks >= 50 && right / checks < 0.95) || (member !== 'skeptics' && record.judged >= 40 && record.sure <= -1);
  });
}
