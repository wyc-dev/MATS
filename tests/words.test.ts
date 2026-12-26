// The ten languages: every one says everything, with the same figures in it.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sayer } from '../src/config/words.ts';
import { languageOf, LANGS, LANGUAGES, savedLanguage } from '../src/shared/languages.ts';
import { timesIn } from '../src/shared/say.ts';

const folder = new URL('../src/words/', import.meta.url);
const words = (lang: string) => JSON.parse(readFileSync(new URL(`${lang}.json`, folder), 'utf8')) as Record<string, string>;
const english = words('en');
const keys = Object.keys(english);
/** The figures of a text; a word that only follows a number is not one. */
const figures = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();

describe('the words of a language', () => {
  it('stand in one file for every language, and in no other', () => {
    expect(readdirSync(folder).sort()).toEqual(LANGS.map((lang) => `${lang}.json`).sort());
  });

  it.each(LANGS)('say everything, with every figure in its place: %s', (lang) => {
    const own = words(lang);
    expect(Object.keys(own)).toEqual(keys);
    expect(keys.filter((key) => figures(own[key]!).join() !== figures(english[key]!).join())).toEqual([]);
    // Straight quotation marks are for programs. English, Spanish and Portuguese have a plural, the others have none.
    const plural = ['en', 'es', 'pt-BR'].includes(lang);
    expect(keys.filter((key) => !own[key]!.trim() || /"|!/.test(own[key]!) || (!plural && own[key]!.includes('|')))).toEqual([]);
  });

  it('are all said somewhere', () => {
    const files = (path: string): string[] =>
      readdirSync(new URL(path, import.meta.url), { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(`${path}${f.name}/`) : /\.(tsx?|mjs)$/.test(f.name) ? [`${path}${f.name}`] : []));
    const program = ['../src/', '../ui/src/', '../scripts/'].flatMap(files).map((path) => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
    // A text whose name is put together of two parts: `fail_${reason}`.
    const starts = [...program.matchAll(/`(\w{3,})\$\{[^}]+\}`/g)].map(([, start]) => start!);
    expect(keys.filter((key) => !new RegExp(`['"]${key}['"]`).test(program) && !starts.some((start) => key.startsWith(start)))).toEqual([]);
  });
});

describe('the language of a reader', () => {
  it('is that of the browser when MATS has it', () => {
    expect(['zh-HK', 'zh-Hant', 'zh-CN', 'zh', 'pt-PT', 'es-MX', 'EN-us', 'ja', 'fr'].map(languageOf)).toEqual(['zh-TW', 'zh-TW', 'zh-CN', 'zh-CN', 'pt-BR', 'es', 'en', 'ja', undefined]);
    // The script says more than the country.
    expect(['zh-Hans-HK', 'zh-Hant-CN', 'yue-Hans-HK', 'yue-Hant-CN', 'yue-CN', 'yue'].map(languageOf)).toEqual(['zh-CN', 'zh-TW', 'zh-CN', 'zh-TW', 'zh-CN', 'zh-TW']);
  });

  it('is the same in the window as on the page', async () => {
    const inWindow = (await import(new URL('../scripts/words.mjs', import.meta.url).href)) as { languageOf: (tag: string) => string };
    for (const tag of [...LANGS, 'zh-Hant-HK', 'zh-Hans-CN', 'zh-Hans-HK', 'zh-Hant-CN', 'yue-Hant-HK', 'yue-Hans-HK', 'yue-Hant-CN', 'yue-CN', 'pt-PT', 'es-419', 'en-US']) expect(inWindow.languageOf(tag)).toBe(languageOf(tag));
  });

  it.each([
    ['ja', 'ja'],
    ['zh', 'zh-TW'],
    // A damaged setting must not keep MATS from starting: the window then speaks the language of the computer.
    ['../../package', 'es'],
    ['nul', 'es'],
    [{ toString: null }, 'es'],
    [null, 'es'],
  ])('is found in the settings by the window: %j', (language, spoken) => {
    const data = mkdtempSync(join(tmpdir(), 'mats-window-'));
    mkdirSync(join(data, 'evolution'));
    writeFileSync(join(data, 'evolution', 'market-agent-config.json'), JSON.stringify({ language }));
    const said = execFileSync(process.execPath, ['--input-type=module', '-e', "import { t } from './scripts/words.mjs'; console.log(t('win_starting'))"], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, MATS_DATA_DIR: data, LC_ALL: 'es_MX.UTF-8' },
      encoding: 'utf8',
    });
    expect(said.trim()).toBe(words(spoken)['win_starting']);
  });

  it('is kept from the versions that had one Chinese', () => {
    expect(['zh', 'zh-CN', 'th', 'xx', null].map(savedLanguage)).toEqual(['zh-TW', 'zh-CN', 'th', undefined, undefined]);
  });
});

describe('a text', () => {
  it('takes the word that fits the number', () => {
    const say = sayer('en');
    expect([say('tradesN', { n: 1 }), say('tradesN', { n: 0 }), say('tradesN', { n: '1,200' })]).toEqual(['1 trade', '0 trades', '1,200 trades']);
    expect(sayer('es')('tradesN', { n: 1 })).toBe('1 operación');
  });

  it('says how long and how long ago', () => {
    const { ago, span } = timesIn(sayer('en'));
    const plainly = (text: string) => text.replaceAll('\u00a0', ' ');
    expect([0, 59_000, 80_000, 7_200_000, 93_600_000, 86_400_000 + 60_000].map((ms) => plainly(span(ms)))).toEqual(['0 s', '59 s', '1 min 20 s', '2 h', '1 day 2 h', '1 day']);
    expect([3_000, 59_000, 300_000, 172_800_000].map((ms) => plainly(ago(0, ms)))).toEqual(['just now', '59 s ago', '5 min ago', '2 days ago']);
    for (const lang of LANGS) expect(timesIn(sayer(lang)).ago(0, 300_000), LANGUAGES[lang].name).toMatch(/5/);
  });
});
