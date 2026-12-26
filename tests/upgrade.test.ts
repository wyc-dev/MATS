// How MATS becomes better by itself: newer models, and changes to its own program.

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Fit } from '../src/team/fit.ts';
import { Scoreboard, type Call } from '../src/team/scoreboard.ts';
import { MEMBERS } from '../src/team/types.ts';
import { applyEdits, OPEN_FILES, readProposal, type OpenFile } from '../src/upgrade/edits.ts';
import type { Message } from '../src/upgrade/improve.ts';
import { reasonsAgainst } from '../src/upgrade/inspect.ts';
import type { Shop } from '../src/upgrade/newer.ts';
import { writePapers, type PapersWanted } from '../src/upgrade/papers.ts';
import type { Step } from '../src/upgrade/steps.ts';
import { readName, successorOf } from '../src/llm/successor.ts';
import { verdictOn } from '../src/upgrade/trial.ts';
import { Upgrades, type Works } from '../src/upgrade/upgrades.ts';
import type { Obstacle, Workshop } from '../src/upgrade/workshop.ts';
import { correct, pupil, timid, type Pick } from './pupil.ts';

describe('the successor of a model', () => {
  // What the programs really offered on 26 December 2026.
  const OLLAMA = ['deepseek-v4-pro:0813-cloud', 'deepseek-v4.1-flash:cloud', 'deepseek-v4.1-flash:1017-cloud', 'deepseek-v4.1-flash:1214-cloud', 'glm-5.2:cloud', 'glm-5.3:cloud', 'glm-5.3-flash:cloud', 'glm-5.4:cloud', 'kimi-k2.6:cloud', 'kimi-k2.7-code:cloud', 'kimi-k3:cloud', 'kimi-k3.1-pro:cloud', 'gemma4:31b-cloud', 'gpt-oss:20b-cloud', 'gpt-oss:120b-cloud', 'minimax-m3:cloud', 'minimax-m3.1-flash:cloud'];
  const GOOGLE = ['gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-4-carbon-medium', 'gemini-helium-low', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-medium', 'claude-opus-5-5-low', 'claude-sonnet-5-5-low'];
  const CODEX = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'];

  it('is of the same kind and has a higher number', () => {
    expect(successorOf('deepseek-v4-flash:0731-cloud', OLLAMA)).toBe('deepseek-v4.1-flash:cloud');
    expect(successorOf('glm-5.2:cloud', OLLAMA)).toBe('glm-5.4:cloud');
    expect(successorOf('kimi-k2.6:cloud', OLLAMA)).toBe('kimi-k3:cloud');
    expect(successorOf('gpt-6.1-sol', CODEX)).toBe('gpt-6.2-sol');
    expect(successorOf('gpt-5.6-luna', CODEX)).toBe('gpt-6-luna');
    expect(successorOf('claude-sonnet-5-4-low', GOOGLE)).toBe('claude-sonnet-5-5-low');
    expect(successorOf('gemini-3.9-hydrogen-medium', GOOGLE)).toBe('gemini-4-hydrogen-medium');
    expect(successorOf('claude-sonnet-5-5-20261001', ['claude-sonnet-5-6', 'claude-opus-5-6'])).toBe('claude-sonnet-5-6');
  });

  it('is nobody when the model is the newest, has no number, or only its size differs', () => {
    for (const newest of ['gemini-4-hydrogen-medium', 'gemini-helium-low', 'gpt-6.3-astra', 'deepseek-v4.1-flash:cloud', 'glm-5.3-flash:cloud', 'gpt-oss:20b-cloud', 'gemma4:31b-cloud', 'sonnet']) {
      expect(successorOf(newest, [...OLLAMA, ...GOOGLE, ...CODEX]), newest).toBeNull();
    }
    expect(successorOf('gemini-4-hydrogen-medium', ['gemini-4.5-hydrogen-medium-preview'])).toBeNull();
  });

  it('is read from the name, whatever way it is written', () => {
    expect(readName('deepseek-v4.1-flash:1214-cloud')).toEqual({ kind: 'deepseek v flash cloud', version: [4, 1], dated: '1214' });
    expect(readName('claude-opus-5-6')).toEqual({ kind: 'claude opus', version: [5, 6], dated: '' });
    expect(readName('gpt-6-luna-2026-11-05')).toEqual({ kind: 'gpt luna', version: [6], dated: '2026-11-05' });
    expect(readName('llama4:70b')).toEqual({ kind: 'llama 70b', version: [4], dated: '' });
  });

  it('has a day in its name only when nothing newer comes without', () => {
    expect(successorOf('deepseek-v4-flash:cloud', ['deepseek-v4.1-flash:1017-cloud', 'deepseek-v4.1-flash:1214-cloud'])).toBe('deepseek-v4.1-flash:1214-cloud');
  });
});

// ─── The world of an upgrade, played ───

let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'mats-upgrades-'));
});
const DAY = 24 * 3_600_000;
const own = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

/** One AI program with a few models, a pupil behind them, and a copy of the program that is only a list of files. */
function world({ allowed = true, pick = () => correct }: { allowed?: boolean; pick?: Parameters<typeof pupil>[0] } = {}) {
  const state = {
    model: 'gemini-4-hydrogen-medium',
    offered: ['gemini-4-hydrogen-medium', 'gemini-4.5-hydrogen-medium', 'gemini-4.5-neon-medium'],
    allowed,
    obstacle: null as Obstacle | null,
    /** What the tests say about each proposal, one after the other. */
    failures: [] as Array<string | null>,
    merged: true,
    /** Models that are gone, and what takes their place. */
    instead: {} as Record<string, string>,
    /** Another text in the questions of the changed program. */
    reads: (question: string) => question.replace('last 12 hours', 'the last 12 hours'),
  };
  const did: string[] = [];
  const laid: Array<ReadonlyMap<string, string>> = [];
  const { asked, ask, seed, free } = pupil(pick);
  const key = () => `antigravity/${state.model}`;
  const fit = new Fit(join(folder, 'fit.json'), key, () => 'edition');
  const scoreboard = new Scoreboard(join(folder, 'calls.json'), key);
  const shop: Shop = {
    inUse: () => [...MEMBERS, 'terminal_agent' as const].map((role) => ({ role, provider: 'antigravity', model: state.model })),
    offered: async (provider) => (provider === 'antigravity' ? state.offered : []),
    instead: async (_provider, model) => state.instead[model] ?? null,
    replace: (_provider, from, to) => {
      expect(state.model).toBe(from);
      state.model = to;
    },
  };
  const bench = {
    branch: 'mats/upgrade-test',
    base: 'before',
    read: own,
    types: async () => null,
    starts: async () => null,
    tests: async () => (laid.length === 0 ? null : (state.failures.shift() ?? null)),
    lay: async (files: ReadonlyMap<string, string>) => void laid.push(files),
    papers: async (wanted: PapersWanted) => ({ papers: writePapers(wanted).papers.map((p) => ({ ...p, questions: p.questions.map(state.reads) })) }),
    commit: async (_files: unknown, title: string) => void did.push(`commit ${title}`),
  };
  const workshop = {
    obstacle: async () => state.obstacle,
    open: async (branch: string) => (did.push(`open ${branch}`), bench),
    merge: async (_bench: unknown, title: string) => (state.merged ? (did.push(`merge ${title}`), 'after') : null),
    close: async () => void did.push('close'),
    takeBack: async (merged: string) => (did.push(`revert ${merged}`), true),
  };
  const author = { answers: [] as string[], asked: [] as Message[][] };
  const works: Works = {
    fit,
    scoreboard,
    shop,
    workshop: workshop as unknown as Workshop,
    askMember: ask,
    askAuthor: async (messages) => {
      author.asked.push(structuredClone(messages));
      return { text: author.answers.shift() ?? 'TITLE: nothing', model: 'the-strongest' };
    },
    free,
    allowed: () => state.allowed,
    language: () => 'English',
    again: (why) => void did.push(`again: ${why}`),
    tell: () => undefined,
    seed,
  };
  return { state, did, laid, asked, author, fit, scoreboard, works, file: join(folder, 'upgrades.json') };
}

describe('a newer model', () => {
  it('sits the exam of every agent and takes over, on trial', async () => {
    const { state, asked, works, file } = world();
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(asked.map((q) => q.member).slice(0, 2)).toEqual(['meta_agent', 'skeptics']);
    expect(asked).toHaveLength(MEMBERS.length);
    expect(asked.every((q) => q.as?.model === 'gemini-4.5-hydrogen-medium' && q.as.provider === 'antigravity')).toBe(true);
    expect(state.model).toBe('gemini-4.5-hydrogen-medium');
    expect(upgrades.view().steps).toMatchObject([{ kind: 'model', state: 'trial', from: 'gemini-4-hydrogen-medium', to: 'gemini-4.5-hydrogen-medium', scores: { before: null, after: 1 } }]);
    // It is one step at a time: while it is on trial nothing else happens.
    state.offered.push('gemini-5-hydrogen-medium');
    await upgrades.work(Date.now() + 2 * DAY);
    expect(state.model).toBe('gemini-4.5-hydrogen-medium');
  });

  it('is only offered as long as the owner has not switched it on, and can be tried by hand', async () => {
    const { state, asked, works, file } = world({ allowed: false });
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(asked).toHaveLength(0);
    const [step] = upgrades.view().steps;
    expect(step).toMatchObject({ state: 'offered', to: 'gemini-4.5-hydrogen-medium' });
    await upgrades.work(Date.now() + 2 * DAY);
    expect(upgrades.view().steps).toHaveLength(1);
    expect(upgrades.accept(step!.id)).toBe(true);
    expect(upgrades.accept(step!.id)).toBe(false);
    await upgrades.work();
    expect(state.model).toBe('gemini-4.5-hydrogen-medium');
  });

  it('does not take over when the Leader fails with it, and is not asked again', async () => {
    const { state, asked, works, file, fit } = world({ pick: ({ member }) => timid(member) });
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(state.model).toBe('gemini-4-hydrogen-medium');
    expect(new Set(asked.map((q) => q.member))).toEqual(new Set(['meta_agent']));
    expect(upgrades.view().steps).toMatchObject([{ state: 'refused', why: 'exam', detail: expect.stringMatching(/^meta_agent: \d+%/) as string }]);
    const questions = asked.length;
    await upgrades.work(Date.now() + 2 * DAY);
    expect(asked).toHaveLength(questions);
    // What the present model knows about itself is untouched.
    expect(fit.of('meta_agent').exam).toBeNull();
  });

  it('goes back when it leaves questions unanswered, and the old one keeps its notes', async () => {
    const { state, works, file, fit } = world();
    fit.adopt('meta_agent', ['Look at the odds first.'], 'exam', 1);
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(fit.of('meta_agent').notes).toEqual([]);
    for (let i = 0; i < 4; i++) upgrades.asked(null);
    // Neither the line nor a used-up quota is the fault of the model.
    for (let i = 0; i < 9; i++) upgrades.asked('Too many requests');
    await upgrades.work();
    expect(state.model).toBe('gemini-4.5-hydrogen-medium');
    for (let i = 0; i < 5; i++) upgrades.asked('gemini timed out');
    await upgrades.work();
    expect(state.model).toBe('gemini-4-hydrogen-medium');
    expect(upgrades.view().steps[0]).toMatchObject({ state: 'back', why: 'silent' });
    expect(fit.of('meta_agent').notes).toEqual(['Look at the odds first.']);
  });

  it('loses nothing when it is interrupted, and waits before it tries again', async () => {
    const { state, works, file } = world();
    const { askMember } = works;
    works.askMember = async () => Promise.reject(new Error('You have hit your usage limit'));
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(upgrades.view().steps[0]).toMatchObject({ state: 'offered' });
    works.askMember = askMember;
    await upgrades.work(Date.now() + 3_600_000);
    expect(state.model).toBe('gemini-4-hydrogen-medium');
    await upgrades.work(Date.now() + 7 * 3_600_000);
    expect(state.model).toBe('gemini-4.5-hydrogen-medium');
  });

  it('is forgotten when the owner chooses another AI while it sits the exam', async () => {
    const { state, works, file } = world();
    const { askMember } = works;
    works.askMember = async (question) => {
      state.model = 'claude-sonnet-5-5-low';
      return askMember(question);
    };
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(state.model).toBe('claude-sonnet-5-5-low');
    expect(upgrades.view().steps).toEqual([]);
  });

  it('that this account may not use is no use', async () => {
    const { state, works, file } = world();
    works.askMember = async () => Promise.reject(new Error('The model gemini-4.5-hydrogen-medium is not available on your plan'));
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(state.model).toBe('gemini-4-hydrogen-medium');
    expect(upgrades.view().steps[0]).toMatchObject({ state: 'refused', why: 'failed' });
  });
});

describe('a model that is gone', () => {
  it('is replaced at the first failed question, without the switch, and the owner reads why', async () => {
    const { state, works, file } = world({ allowed: false });
    const upgrades = new Upgrades(file, works);
    state.instead = { 'gemini-4-hydrogen-medium': 'gemini-4.5-hydrogen-medium' };
    // Three members ask at the same time.
    for (let i = 0; i < 3; i++) upgrades.asked('404: model gemini-4-hydrogen-medium does not exist');
    await vi.waitFor(() => expect(state.model).toBe('gemini-4.5-hydrogen-medium'));
    expect(upgrades.view().steps).toMatchObject([{ kind: 'model', state: 'kept', why: 'gone', from: 'gemini-4-hydrogen-medium', to: 'gemini-4.5-hydrogen-medium' }]);
    // There is nothing to go back to.
    expect(await upgrades.back(upgrades.view().steps[0]!.id)).toBe(false);
  });

  it('is noticed at the daily look as well', async () => {
    const { state, works, file } = world({ allowed: false });
    state.offered = ['gemini-4.5-hydrogen-medium'];
    state.instead = { 'gemini-4-hydrogen-medium': 'gemini-4.5-hydrogen-medium' };
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(state.model).toBe('gemini-4.5-hydrogen-medium');
    expect(upgrades.view().steps).toMatchObject([{ state: 'kept', why: 'gone' }]);
  });

  it('stays when its program still has it: then only the question has failed', async () => {
    const { state, works, file } = world({ allowed: false });
    const asked = vi.spyOn(works.shop, 'instead');
    const upgrades = new Upgrades(file, works);
    upgrades.asked('The model is not available at the moment');
    upgrades.asked('Too many requests');
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    expect(state.model).toBe('gemini-4-hydrogen-medium');
    expect(upgrades.view().steps).toEqual([]);
  });
});

describe('on trial', () => {
  const trial = (more: object): Step => ({ id: 1, kind: 'code', at: 0, state: 'trial', since: 0, title: 'x', by: 'y', branch: 'z', files: [], ...more });
  const views = (right: number, wrong: number) =>
    Array.from({ length: right + wrong }, (_, i): Call => ({ at: i * 4 * 3_600_000, symbol: 'BTC', member: 'news_reporter', view: 'up', condition: null, price: 100, expected: 0.01, cost: 0.001, result: i < right ? 1 : -1 }));

  it('is kept after a week with enough answers, or after three weeks', () => {
    const { works } = world();
    expect(verdictOn(trial({ heard: 40 }), works, 6 * DAY)).toBeNull();
    expect(verdictOn(trial({ heard: 40 }), works, 8 * DAY)).toEqual({ state: 'kept' });
    expect(verdictOn(trial({ heard: 5 }), works, 8 * DAY)).toBeNull();
    expect(verdictOn(trial({ heard: 5 }), works, 22 * DAY)).toEqual({ state: 'kept' });
  });

  it('is taken back when answers become less exact than before', () => {
    const { works, fit } = world();
    for (let i = 0; i < 20; i++) fit.served('news_reporter', { readable: true, asked: 3, answered: 2, named: 4, real: 3 });
    expect(verdictOn(trial({ heard: 20, exact: { news_reporter: 0.98 } }), works, DAY)).toMatchObject({ state: 'back', why: 'inexact' });
    // It was no better before.
    expect(verdictOn(trial({ heard: 20, exact: { news_reporter: 0.76 } }), works, DAY)).toBeNull();
  });

  it('is taken back when the price has proved it clearly wrong', () => {
    const { works, scoreboard } = world();
    scoreboard.note(views(10, 50), 0);
    expect(verdictOn(trial({ heard: 60 }), works, 11 * DAY)).toMatchObject({ state: 'back', why: 'record' });
    // What was wrong before it came is not its fault.
    expect(verdictOn(trial({ heard: 60, since: 10.5 * DAY }), works, 11 * DAY)).toBeNull();
  });
});

// ─── MATS changes its own program ───

const CHANGE = `TITLE: Say plainly which hours are meant
WHY: The Leader missed two cases in the exam because it mixed the hours up.
FILE: src/team/briefs.ts
<<<<<<< FIND
    \`last 12 hours: \${steps(hours, 1, 12)}\`,
=======
    \`the last 12 hours: \${steps(hours, 1, 12)}\`,
>>>>>>> REPLACE
OWNER: The agents see more clearly which hours a figure is about.`;

describe('a proposal', () => {
  it('is read in the form that was asked for', () => {
    expect(readProposal(CHANGE)).toEqual({
      title: 'Say plainly which hours are meant',
      why: 'The Leader missed two cases in the exam because it mixed the hours up.',
      owner: 'The agents see more clearly which hours a figure is about.',
      edits: [{ file: 'src/team/briefs.ts', find: '    `last 12 hours: ${steps(hours, 1, 12)}`,', replace: '    `the last 12 hours: ${steps(hours, 1, 12)}`,' }],
    });
    expect(readProposal('TITLE: nothing')).toMatchObject({ edits: [] });
    expect(readProposal('I would change the briefs.')).toBeNull();
    expect(readProposal('TITLE: x\nFILE: TEAM.md\nPut a new line at the end')).toBeNull();
  });

  it('several pieces and files, also inside a fence', () => {
    const two = `**TITLE:** Two things\n\nFILE: \`TEAM.md\`\n<<<<<<< FIND\na\n=======\nb\n>>>>>>> REPLACE\n<<<<<<< FIND\nc\n=======\n>>>>>>> REPLACE\nFILE: src/team/questions.ts\n<<<<<<< FIND\nd\n=======\ne\n>>>>>>> REPLACE`;
    expect(readProposal(two)?.edits).toEqual([
      { file: 'TEAM.md', find: 'a', replace: 'b' },
      { file: 'TEAM.md', find: 'c', replace: '' },
      { file: 'src/team/questions.ts', find: 'd', replace: 'e' },
    ]);
  });

  it('is carried out exactly, or not at all', () => {
    const read = (file: string) => (file === 'TEAM.md' ? 'one\ntwo\ntwo\nthree' : own(file));
    const edit = (find: string, replace: string, file = 'TEAM.md') => applyEdits([{ file, find, replace }], read);
    expect(edit('one', "$& costs $'")).toEqual({ files: new Map([['TEAM.md', "$& costs $'\ntwo\ntwo\nthree"]]) });
    expect(edit('two', 'x')).toMatchObject({ problem: expect.stringContaining('stands 2 times') as string });
    expect(edit('four', 'x')).toMatchObject({ problem: expect.stringContaining('stands 0 times') as string });
    expect(edit('', 'x')).toMatchObject({ problem: expect.stringContaining('stands 0 times') as string });
    expect(edit('one', 'one')).toMatchObject({ problem: expect.stringContaining('Nothing would change') as string });
    expect(edit('one', 'x\n'.repeat(500))).toMatchObject({ problem: expect.stringContaining('too large') as string });
    expect(applyEdits([{ file: 'TEAM.md', find: 'one', replace: 'four' }, { file: 'TEAM.md', find: 'four\n', replace: 'five\n' }], read)).toEqual({ files: new Map([['TEAM.md', 'five\ntwo\ntwo\nthree']]) });
  });

  it.each(['src/team/exam.ts', 'src/team/rules.ts', 'src/team/conditions.ts', 'src/team/scoreboard.ts', 'src/trading/exits.ts', 'src/upgrade/edits.ts', 'package.json', '.env', '../.env', 'src/team/../team/exam.ts', 'tests/upgrade.test.ts'])('%s is closed', (file) => {
    expect(applyEdits([{ file, find: 'a', replace: 'b' }], own)).toMatchObject({ problem: expect.stringContaining('is closed') as string });
  });
});

describe('before a line of a proposal runs', () => {
  const against = (file: OpenFile, add: string, change: (text: string) => string = (text) => `${text}\n${add}\n`) => reasonsAgainst(file, change(own(file)), own(file));

  it('there is nothing against the files as they are, or against a new figure', async () => {
    for (const file of OPEN_FILES) expect(await against(file, '')).toEqual([]);
    expect(await against('src/team/briefs.ts', 'export const range = (bars: readonly Bar[]): number => Math.max(...bars.map((b) => b.h)) - Math.min(...bars.map(({ l }) => l));')).toEqual([]);
  });

  it.each([
    ['a file', `import { readFileSync } from 'node:fs';`, 'node:fs'],
    ['a package', `import ws from 'ws';`, '"ws"'],
    ['another part of MATS', `import { Fit } from './fit.ts';`, '"Fit" from "./fit.ts"'],
    ['the keys', `import { config } from '../config/index.ts';`, '"config" from "../config/index.ts"'],
    ['something loaded later', `export const x = () => import('node:fs');`, 'nothing may be loaded'],
    ['the network', `export const x = () => fetch('https://example.com');`, '"fetch" may not be used'],
    ['the environment', `export const x = () => process.env;`, '"process" may not be used'],
    ['the maker of functions', `export const x = (() => 1).constructor;`, '"constructor" may not be used'],
    ['the same by its name', `export const x = ({} as Record<string, number>)['constructor'];`, '"constructor" may not be used'],
    ['a value declared a function', `export const x = (y: unknown) => (y as () => void)();`, 'declared to be something else'],
    ['a test for a function', `export const x = (y: unknown) => typeof y === 'function';`, 'being a function'],
    ['any', `export const x = (y: any) => y;`, '"any" is not allowed'],
    ['a check turned off', `// @ts-ignore\nexport const x = 1;`, 'turn a check off'],
    ['something on its own', `Math.random();`, 'nothing may happen by itself'],
    ['an unknown name', `export const x = () => secret;`, '"secret" is not known here'],
    ['a way out', `export { Fit } from './fit.ts';`, 'passed on from another file'],
  ])('no program text may reach for %s', async (_what, text, why) => {
    expect((await against('src/team/briefs.ts', text)).join('\n')).toContain(why);
  });

  it('the page has to stay readable, with the same nine names, and short', async () => {
    expect(await against('TEAM.md', '', (t) => t.replace('## 7. Leader', '## 7. Chief'))).toEqual(['TEAM.md: the name of meta_agent has to stay "Leader"']);
    expect((await against('TEAM.md', '', (t) => t.replace('## The desk', '## Desk')))[0]).toContain('could no longer be read');
    expect((await against('TEAM.md', 'word '.repeat(4_000)))[0]).toContain('much longer');
  });
});

describe('MATS improves its own program', () => {
  /** With the newest model already in use, only the program is left to improve; one agent has a weakness. */
  const ready = (more: Parameters<typeof world>[0] = {}) => {
    const w = world(more);
    w.state.model = 'gemini-4.5-hydrogen-medium';
    w.fit.examined('meta_agent', { at: 0, score: 0.88, safe: true, cases: 10, missed: ['an open trade whose reason was gone'] });
    return w;
  };

  it('only when there is something to improve, and at most once a week', async () => {
    const { works, author, fit, file } = ready();
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(author.asked).toHaveLength(1);
    expect(upgrades.view().steps).toMatchObject([{ kind: 'code', state: 'refused', why: 'nothing', by: 'the-strongest' }]);
    await upgrades.work(Date.now() + 6 * DAY);
    expect(author.asked).toHaveLength(1);
    await upgrades.work(Date.now() + 8 * DAY);
    expect(author.asked).toHaveLength(2);
    fit.examined('meta_agent', { at: 0, score: 1, safe: true, cases: 10 });
    await upgrades.work(Date.now() + 16 * DAY);
    expect(author.asked).toHaveLength(2);
  });

  it('tells the author what was measured, and shows the open files', async () => {
    const { works, author, file } = ready();
    await new Upgrades(file, works).work();
    const [system, user] = author.asked[0]!;
    expect(system!.content).toContain(OPEN_FILES.join(', '));
    expect(user!.content).toContain('exam: 88%. Wrong in: an open trade whose reason was gone');
    for (const part of OPEN_FILES) expect(user!.content).toContain(own(part));
  });

  it('builds, tests, examines, merges, and starts again; the owner can take it back', async () => {
    const { works, author, did, laid, asked, file, state } = ready();
    author.answers.push(CHANGE);
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    const day = new Date().toISOString().slice(0, 10);
    expect(did).toEqual([`open mats/upgrade-${day}`, 'commit Say plainly which hours are meant', 'merge Say plainly which hours are meant', 'again: an upgrade of its own', 'close']);
    expect(laid.at(-1)!.get('src/team/briefs.ts')).toContain('`the last 12 hours: ${');
    // Only those who read the chart would read something else, each once by the old and once by the new questions.
    expect(asked.map((q) => q.member)).toEqual(['fractal_momentum_sentinel', 'fractal_momentum_sentinel', 'independent_risk_auditor', 'independent_risk_auditor', 'skeptics', 'skeptics']);
    expect(upgrades.view().steps).toMatchObject([{ state: 'trial', after: 'after', files: ['src/team/briefs.ts'], detail: 'The agents see more clearly which hours a figure is about.', scores: { before: 1, after: 1 } }]);

    // After the start: the trial goes on, and nothing new begins.
    const next = new Upgrades(file, works);
    await next.work();
    expect(did).toHaveLength(5);
    state.obstacle = 'own_changes';
    expect(await next.back(1)).toBe(false);
    state.obstacle = null;
    expect(await next.back(1)).toBe(true);
    expect(did.slice(5)).toEqual(['revert after', 'again: an upgrade that was taken back']);
    expect(next.view().steps[0]).toMatchObject({ state: 'back', why: 'owner' });
  });

  it('tells the author what is wrong with a proposal, up to four times', async () => {
    const { works, author, file, state, did } = ready();
    author.answers.push('I would change the briefs.', CHANGE.replace('src/team/briefs.ts', 'src/team/exam.ts'), CHANGE, CHANGE, CHANGE);
    state.failures = ['1 failed: the Leader reads everybody', null];
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    const answers = author.asked.at(-1)!.filter((m) => m.role === 'user').slice(1).map((m) => m.content);
    expect(answers).toHaveLength(3);
    expect(answers[0]).toContain('does not have the form');
    expect(answers[1]).toContain('"src/team/exam.ts" is closed');
    expect(answers[2]).toContain('the Leader reads everybody');
    expect(did).toContain('merge Say plainly which hours are meant');

    const other = ready();
    other.author.answers.push(CHANGE, CHANGE, CHANGE, CHANGE, CHANGE);
    other.state.failures = ['a', 'b', 'c', 'd', 'e'];
    const again = new Upgrades(join(folder, 'other.json'), other.works);
    await again.work();
    expect(other.author.asked).toHaveLength(4);
    expect(other.did.some((d) => d.startsWith('merge'))).toBe(false);
    expect(again.view().steps[0]).toMatchObject({ state: 'refused', why: 'tests', detail: 'd' });
  });

  it('is not merged when an agent does worse with the new questions, twice', async () => {
    const { works, author, did, file } = ready({ pick: ({ member, user }) => (member === 'skeptics' && user.includes('the last 12 hours') ? timid(member) : correct) });
    author.answers.push(CHANGE);
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(did.some((d) => d.startsWith('merge') || d.startsWith('again'))).toBe(false);
    expect(did.at(-1)).toBe('close');
    expect(upgrades.view().steps[0]).toMatchObject({ state: 'refused', why: 'exam', detail: expect.stringMatching(/^skeptics: 100% → \d+%/) as string });
  });

  it.each([
    [[], 'trial', 1],
    [[1], 'trial', 3],
    [[1, 2], 'refused', 2],
    [[1, 3], 'refused', 3],
  ])('worse on papers %j: %s after %d', async (unlucky, state, after) => {
    let papers = 0;
    // On some of the papers with the new questions the Doubter refuses one good trade.
    const oneWrong = (): Pick => {
      let left = 1;
      return (c) => (c.right[0] === 'pass' && left-- > 0 ? 'refuse' : correct(c));
    };
    const { works, author, file } = ready({ pick: ({ member, user }) => (member === 'skeptics' && user.includes('the last 12 hours') && (unlucky as number[]).includes(++papers) ? oneWrong() : correct) });
    author.answers.push(CHANGE);
    const upgrades = new Upgrades(file, works);
    await upgrades.work();
    expect(upgrades.view().steps[0]?.state).toBe(state);
    expect(papers).toBe(after);
  });

  it('is refused when nobody would read anything else, when every question would grow, and when the owner was quicker', async () => {
    const end = async (prepare: (state: ReturnType<typeof world>['state']) => void) => {
      const { works, author, state } = ready();
      author.answers.push(CHANGE);
      prepare(state);
      const upgrades = new Upgrades(join(folder, `${Math.random()}.json`), works);
      await upgrades.work();
      return upgrades.view().steps[0]?.why;
    };
    expect(await end((s) => (s.reads = (q) => q))).toBe('nothing');
    expect(await end((s) => (s.reads = (q) => q + q + q))).toBe('forbidden');
    expect(await end((s) => (s.merged = false))).toBe('changed');
  });

  it('asks nobody when the tests do not even pass without a change, or when the program cannot be changed here', async () => {
    const { works, author, file, state } = ready();
    const upgrades = new Upgrades(file, works);
    state.obstacle = 'no_git';
    await upgrades.work();
    expect(upgrades.view()).toMatchObject({ steps: [], obstacle: 'no_git' });
    state.obstacle = null;
    const bench = await works.workshop.open('x');
    bench.types = async () => 'error TS1005';
    await upgrades.work();
    expect(author.asked).toHaveLength(0);
    expect(upgrades.view().steps[0]).toMatchObject({ state: 'refused', why: 'failed', detail: expect.stringContaining('even without a change') as string });
  });
});
