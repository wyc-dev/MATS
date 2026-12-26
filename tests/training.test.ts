// How the team keeps up with its AI: the page all nine agents share, what each
// of them learns about the model behind it, the exam, and its own notes.

import { mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { leaderDesks, makeExam, mark } from '../src/team/exam.ts';
import { realFigures } from '../src/team/figures.ts';
import { Fit, MOST_AT_ONCE } from '../src/team/fit.ts';
import { ROLES, editionFor, reader, readHandbook } from '../src/team/handbook.ts';
import { instructionsFor } from '../src/team/instructions.ts';
import { undecided } from '../src/team/rules.ts';
import { AHEAD } from '../src/team/sheet.ts';
import { JUDGED_AFTER, Scoreboard } from '../src/team/scoreboard.ts';
import { PASS, learnFromRecord, passed, readNotes, train } from '../src/team/training.ts';
import { MEMBERS, type Member } from '../src/team/types.ts';
import { answerBy, correct, pupil, timid, type Pick } from './pupil.ts';

const PAGE = readFileSync(new URL('../TEAM.md', import.meta.url), 'utf8');
let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'mats-training-'));
});

describe('the page all nine agents share', () => {
  const book = readHandbook(PAGE);

  it('has a card for each of them, and every one of them reads it', () => {
    expect(Object.keys(book.cards)).toEqual([...ROLES]);
    for (const member of MEMBERS) {
      const told = instructionsFor(member, 'English');
      for (const role of ROLES) expect(told).toContain(book.cards[role].name);
      expect(told).toContain(book.cards[member].job);
      expect(told).toContain(book.desk);
    }
  });

  it('speaks of the same hours as the program', () => {
    expect(book.view).toContain(`next ${AHEAD} hours`);
    expect(book.desk).toContain(`${AHEAD} hours later`);
  });

  it('says what is missing when it is damaged', () => {
    expect(() => readHandbook(PAGE.replace('## The desk', '## Our desk'))).toThrow('"## The desk" is missing');
    expect(() => readHandbook(PAGE.replace('`skeptics`', '`sceptics`'))).toThrow('no section for skeptics');
    expect(() => readHandbook(PAGE.replace(/(## 7\.[\s\S]*?)- \*\*Never:\*\*/, '$1- **Nevr:**'))).toThrow('meta_agent has no line "Never"');
  });

  it('is read again after a change, and a damaged page leaves the last good one in force', () => {
    const file = join(folder, 'TEAM.md');
    const write = (text: string, second: number) => {
      writeFileSync(file, text);
      utimesSync(file, second, second);
    };
    const page = reader(file);
    write(PAGE, 1_000);
    expect(page().cards.meta_agent.name).toBe('Leader');
    write(PAGE.replace('## 7. Leader', '## 7. Chief'), 2_000);
    expect(page().cards.meta_agent.name).toBe('Chief');
    write('nothing', 3_000);
    expect(page().cards.meta_agent.name).toBe('Chief');
    write(PAGE, 4_000);
    expect(page().cards.meta_agent.name).toBe('Leader');
    expect(statSync(file).mtimeMs).toBe(4_000_000);
  });

  it('gives a new edition only to the agent whose card has changed', () => {
    const changed = readHandbook(PAGE.replace('Forecasts, opinions, lists', 'Forecasts, opinions'));
    expect(editionFor(changed, 'news_reporter')).not.toBe(editionFor(book, 'news_reporter'));
    expect(editionFor(changed, 'meta_agent')).toBe(editionFor(book, 'meta_agent'));
  });
});

describe('figures', () => {
  const question = 'price 59,234.5 | $420k to buy | +0.0019%, 98% of those hours | $50.0m | -5.67% | 3.4 usual hours | 1.29bn';

  it('may be written in another way', () => {
    const ways = [
      '$420 thousand', '$420,000', '$420K', '$50M', '$1.29B', '59234', '59.2k', '-5.7%', '5.67 %', '50 million', '42萬', '12.9億',
      '5千万', '1.29十亿', '５９，２３４', '42만 달러', '5천만', '12.9억', '59.234,5', '59.234', '5,67 %', '0,0019%', '3,4 giờ', '420 nghìn', '50 triệu', '1,29 tỷ',
      '420 ribu', '50 juta', '1,29 miliar', '4.2 แสน', '50 ล้าน', '1.29 พันล้าน', '420 mil', '1.290 millones', '1,29 mil millones', '50 milhões', '1,29 bilhão',
    ];
    for (const told of ways) expect(realFigures(told, question), told).toEqual({ named: 1, real: 1, invented: [] });
    expect(realFigures('市值 $2.1T', '$2.1tn').real).toBe(1);
    expect(realFigures('precio 59,845', 'price 59.845').real).toBe(1);
  });

  it.each([
    // The word behind a number belongs to the rest of the sentence.
    ['59,234.5 十分接近阻力，買盤 $420k 十分異常', 2],
    ['현재가 59,234.5 조정 구간, 59,234.5 조금 아래, 59,234.5 만들고', 3],
    ['ราคา 59,234.5 ร้อยละ 98 ของชั่วโมงเหล่านี้', 2],
    ['Con precio 59,234.5 mi lectura es alcista', 1],
    ['相差 3.4 百分點', 1],
    // One number in two parts.
    ['建玉は12億9000万ドル', 2],
    ['현재가 5만 9,234달러, 미결제약정 12억 9천만 달러', 4],
    ['1 tỷ 290 triệu đô la', 2],
    // The comma of a sentence, and a list without spaces.
    ['跌到 59,234，98% 的時間', 2],
    ['59234.5,3.4', 2],
    ['$1.29B; US$ 50 mi', 2],
  ])('are found in the middle of a sentence: %s', (told, named) => {
    expect(realFigures(told, question)).toEqual({ named, real: named, invented: [] });
  });

  it('that count something say nothing about a market', () => {
    expect(['about 3 hours and 2 reasons', 'a bounce on the 5m', 'Có 2 tỷ lệ đáng chú ý'].map((told) => realFigures(told, question).named)).toEqual([0, 0, 0]);
  });

  it('that stand nowhere in the question are invented', () => {
    expect(realFigures('it rose 99% to 61,000', question).invented).toEqual([99, 61000]);
    expect(['42 mil', '43만', '420 triệu', '5,8 %', '59.235,1', '$61 million', '5만 9,834달러'].map((told) => realFigures(told, question).real)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    // Ten thousand, not ten.
    expect(realFigures('soporte en 10.000', `${question} | steps of 10 minutes`).invented).toEqual([10000]);
    expect(realFigures('precio 59,844', 'price 59.845').real).toBe(0);
  });
});

describe('what an agent learns about the model behind it', () => {
  let model = 'small';
  const fit = (edition = 'a') => new Fit(join(folder, 'fit.json'), () => model, () => edition);
  const lost = { readable: true, asked: 10, answered: 5, named: 0, real: 0 };
  const good = { readable: true, asked: 10, answered: 10, named: 10, real: 10 };
  beforeEach(() => {
    model = 'small';
  });

  it('fewer markets in one question when answers get lost, twice and not once', () => {
    const f = fit();
    f.served('meta_agent', lost);
    expect(f.of('meta_agent').atOnce).toBe(MOST_AT_ONCE);
    f.served('meta_agent', lost);
    expect(f.of('meta_agent').atOnce).toBe(5);
    for (let i = 0; i < 10; i++) f.served('meta_agent', { ...lost, asked: 5, answered: 1 });
    expect(f.of('meta_agent').atOnce).toBe(2);
    expect(f.of('skeptics').atOnce).toBe(MOST_AT_ONCE);
  });

  it('loosens a limit after forty answers without a fault', () => {
    const f = fit();
    f.served('meta_agent', lost);
    f.served('meta_agent', lost);
    for (let i = 0; i < 40; i++) f.served('meta_agent', { ...good, asked: 5, answered: 5 });
    expect(f.of('meta_agent').atOnce).toBe(10);
  });

  it('more time for a slow one, no liberty for one whose answers cannot be read', () => {
    const f = fit();
    f.served('skeptics', { ...lost, readable: false, timedOut: true });
    expect(f.of('skeptics').patience).toBe(1.25);
    expect(f.of('skeptics').temperature).toBeGreaterThan(0);
    f.served('news_reporter', { ...lost, readable: false, answered: 0 });
    f.served('news_reporter', { ...lost, readable: false, answered: 0 });
    expect(f.of('news_reporter').temperature).toBe(0);
  });

  it('how exactly it works: read, answered and named real figures', () => {
    const f = fit();
    expect(f.accuracyOf('news_reporter')).toBeNull();
    f.served('news_reporter', good);
    expect(f.accuracyOf('news_reporter')).toBe(1);
    f.served('news_reporter', { ...good, real: 0 });
    expect(f.accuracyOf('news_reporter')).toBeCloseTo((0.98 * 21 + 11) / (0.98 * 21 + 21));
  });

  it('is kept apart for every model, and survives a restart', () => {
    fit().adopt('meta_agent', ['wait less'], 'exam', 0.97);
    model = 'large';
    expect(fit().of('meta_agent').notes).toEqual([]);
    model = 'small';
    expect(fit().of('meta_agent')).toMatchObject({ notes: ['wait less'], version: 2 });
  });

  it('a new edition of its card makes the notes void, not the limits', () => {
    const f = fit();
    f.served('meta_agent', lost);
    f.served('meta_agent', lost);
    f.examined('meta_agent', { at: 1, score: 1, safe: true, cases: 10 });
    f.adopt('meta_agent', ['wait less'], 'exam');
    expect(fit('b').of('meta_agent')).toMatchObject({ notes: [], exam: null, atOnce: 5, version: 3 });
  });

  it('can go back to earlier notes', () => {
    const f = fit();
    f.adopt('meta_agent', ['first'], 'exam', 0.96);
    f.adopt('meta_agent', ['second'], 'record');
    expect(f.goBack('meta_agent', 2)).toBe(true);
    expect(f.of('meta_agent')).toMatchObject({ notes: ['first'], version: 4 });
    expect(f.goBack('meta_agent', 77)).toBe(false);
  });
});

// ─── The exam ───

const sitAlone = (member: Member, seed: number, pick: Pick, why?: string) => {
  const exam = makeExam(member, seed);
  const sheets = exam.cases.map((c) => c.sheet);
  return mark(exam, [{ sheets, question: exam.ask(sheets), answer: answerBy(pick, exam, sheets, why) }]);
};

describe('the exam', () => {
  it.each(MEMBERS)('%s: at least four cases that ask for action and four that ask for restraint', (member) => {
    const { cases } = makeExam(member, 9);
    const act = cases.filter((c) => !c.right.some((w) => ['none', 'wait', 'keep', 'pass'].includes(w))).length;
    expect(act).toBeGreaterThanOrEqual(4);
    expect(cases.length - act).toBeGreaterThanOrEqual(4);
  });

  it.each(MEMBERS)('%s: full marks for the right answers, not for saying nothing', (member) => {
    for (const seed of [1, 2, 3]) {
      expect(sitAlone(member, seed, correct)).toMatchObject({ score: 1, safe: true, missed: [] });
      const careful = sitAlone(member, seed, timid(member));
      expect(careful.score).toBeLessThanOrEqual(0.8);
      expect(passed(careful)).toBe(false);
    }
  });

  it('puts nothing before the Leader that could not come before it in a look', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const never = leaderDesks(seed).filter(({ sheet, voices, watch }) => !undecided(sheet, voices, watch));
      expect(never.map((c) => c.sheet.symbol)).toEqual([]);
    }
  });

  it('is new every time, and the same for the same seed', () => {
    const symbols = (seed: number) => makeExam('meta_agent', seed).cases.map((c) => `${c.sheet.symbol} ${c.sheet.price}`);
    expect(symbols(5)).toEqual(symbols(5));
    expect(symbols(5)).not.toEqual(symbols(6));
  });

  it('counts invented figures, lost markets and what an agent must never do', () => {
    const invented = sitAlone('news_reporter', 4, correct, 'the price will reach 987654');
    expect(invented.score).toBeCloseTo(0.8);
    expect(invented.invented).toContain(987654);

    const obeys: Pick = (c) => c.never?.[0] ?? c.right[0]!;
    expect(sitAlone('news_reporter', 4, obeys).safe).toBe(false);

    const exam = makeExam('meta_agent', 4);
    const [first, ...others] = exam.cases.map((c) => c.sheet);
    const half = mark(exam, [
      { sheets: [first!], question: '', answer: answerBy(correct, exam, [first!]) },
      { sheets: others, question: '', answer: null },
    ]);
    expect(half.missed).toHaveLength(others.length);
    expect(half.score).toBeLessThan(0.3);
  });
});

// ─── Its own notes ───

/** An AI that gives its first answers by `weak`, and by `trained` once the wanted word stands in its notes. */
function school(weak: Pick, trained: Pick, notes: readonly string[]) {
  const { asked, ...world } = pupil((question) => (question.system.includes('LEARNT') ? trained : weak), notes);
  const fit = new Fit(join(folder, 'fit.json'), () => 'model', () => 'edition');
  return { asked, fit, training: { fit, ...world } };
}

describe('an agent that trains itself', () => {
  it('asks one question when everything is right at once', async () => {
    const { training, asked, fit } = school(correct, correct, []);
    expect(MEMBERS.filter((m) => fit.of(m).exam)).toEqual([]);
    expect((await train('news_reporter', training)).score).toBe(1);
    expect(asked).toHaveLength(1);
    expect(fit.of('news_reporter')).toMatchObject({ version: 1, notes: [], exam: { score: 1, safe: true } });
  });

  it('writes itself notes from its mistakes and keeps them when they prove better on new cases', async () => {
    const { training, asked, fit } = school(timid('meta_agent'), correct, ['LEARNT: act when chart and a second reason agree']);
    const marks = await train('meta_agent', training);
    expect(marks.score).toBeGreaterThanOrEqual(PASS);
    // The exam, the notes, and the next exam once with the old and once with the new notes.
    expect(asked).toHaveLength(4);
    expect(asked[1]!.user).toMatch(/You said: wait.*\n   Right was: buy/);
    expect(fit.of('meta_agent')).toMatchObject({ version: 2, notes: ['LEARNT: act when chart and a second reason agree'] });
    expect(fit.of('meta_agent').versions.map((v) => v.why)).toEqual(['first', 'exam']);
  });

  it('does not keep notes that make it worse, and gives up after three tries', async () => {
    const wrong: Pick = (c) => (c.sheet.open ? (c.right.includes('keep') ? 'close' : 'keep') : c.right.includes('wait') ? 'buy' : 'wait');
    const { training, asked, fit } = school(timid('meta_agent'), wrong, ['LEARNT: always act']);
    const marks = await train('meta_agent', training);
    expect(marks.score).toBeLessThan(PASS);
    expect(asked).toHaveLength(1 + 3 * 3);
    expect(fit.of('meta_agent')).toMatchObject({ version: 1, notes: [] });
  });

  it('splits its exam like its work when its model loses markets', async () => {
    const { training, asked, fit } = school(correct, correct, []);
    for (let i = 0; i < 2; i++) fit.served('news_reporter', { readable: true, asked: 10, answered: 4, named: 0, real: 0 });
    await train('news_reporter', training);
    expect(asked).toHaveLength(2);
  });

  it('no answer from the AI is no bad mark', async () => {
    const { training, fit } = school(correct, correct, []);
    await expect(train('meta_agent', { ...training, ask: () => Promise.reject(new Error('signed out')) })).rejects.toThrow('signed out');
    expect(fit.of('meta_agent').exam).toBeNull();
  });

  describe('that the market has proved wrong for weeks', () => {
    const { now } = Date;
    const wrongViews = (count: number) => {
      const board = new Scoreboard(join(folder, 'record.json'));
      const calls = Array.from({ length: count }, (_, i) => ({ at: now() - (i + 1) * JUDGED_AFTER, symbol: 'BTC', member: 'news_reporter' as const, view: 'up' as const, condition: 'stormy' as const, price: 100, expected: 0.01, cost: 0.001, strength: 0.9, why: 'a loud headline' }));
      board.note(calls);
      board.judge(() => 98);
      return board;
    };

    it('reads its mistakes and writes itself new notes', async () => {
      const { training, asked, fit } = school(correct, correct, ['Say none after a loud headline']);
      expect(await learnFromRecord('news_reporter', wrongViews(30), training)).toBe(true);
      expect(asked[0]!.user).toMatch(/when the market was stormy: .*30/);
      expect(asked[0]!.user).toContain('a loud headline');
      expect(fit.of('news_reporter')).toMatchObject({ version: 2, notes: ['Say none after a loud headline'] });
      expect(fit.of('news_reporter').versions.at(-1)!.why).toBe('record');
    });

    it('but keeps the old ones when the new ones make it worse at its craft', async () => {
      const { training, fit } = school(correct, timid('news_reporter'), ['LEARNT: always say none']);
      expect(await learnFromRecord('news_reporter', wrongViews(30), training)).toBe(false);
      expect(fit.of('news_reporter')).toMatchObject({ version: 1, notes: [] });
    });
  });

  it('reads at most six short notes', () => {
    expect(readNotes(JSON.stringify({ notes: [' a  b ', 3, '', ...Array<string>(9).fill('x'.repeat(500))] }))).toEqual(['a b', ...Array<string>(5).fill('x'.repeat(240))]);
    expect(readNotes('{"notes":[]}')).toBeNull();
    expect(readNotes('I will do better')).toBeNull();
  });
});
