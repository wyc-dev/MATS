// ─── The words of a language, for the program ───
// The page brings its own along; the report, the messages and the window read the file.

import { readFileSync } from 'node:fs';
import type { Lang } from '../shared/languages.ts';
import { sayIn, type Say, type Words } from '../shared/say.ts';

const known = new Map<Lang, Say>();

export function sayer(lang: Lang): Say {
  let say = known.get(lang);
  if (!say) known.set(lang, (say = sayIn(lang, JSON.parse(readFileSync(new URL(`../words/${lang}.json`, import.meta.url), 'utf8')) as Words)));
  return say;
}
