// What the window says, in the language chosen for MATS; before that, in the one of this computer.
// The words are those of src/words. Plain JavaScript: it also has to run on a Node.js that is too old for MATS.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataFolder, ROOT } from './common.mjs';

const fileOf = (lang) => join(ROOT, 'src', 'words', `${lang}.json`);

/** src/shared/languages.ts has to come to the same answers. */
export function languageOf(tag) {
  const [first, ...rest] = String(tag).toLowerCase().split('-');
  const has = (...parts) => rest.some((part) => parts.includes(part));
  // The script says more than the country: `zh-Hans-HK` is Simplified Chinese.
  if (first === 'zh') return has('hans') || !has('hant', 'tw', 'hk', 'mo') ? 'zh-CN' : 'zh-TW';
  if (first === 'yue') return has('hans') || (has('cn') && !has('hant')) ? 'zh-CN' : 'zh-TW';
  return first === 'pt' ? 'pt-BR' : first;
}

function chosen() {
  try {
    const { language } = JSON.parse(readFileSync(join(dataFolder(), 'evolution', 'market-agent-config.json'), 'utf-8'));
    // The one Chinese of the versions before 3.1.
    return language === 'zh' ? 'zh-TW' : language;
  } catch {
    return undefined;
  }
}

/** Whatever stands in a damaged file of settings, MATS has to start. */
const isKnown = (lang) => typeof lang === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(lang) && existsSync(fileOf(lang));

let words;
function load() {
  const lang = [chosen(), languageOf(Intl.DateTimeFormat().resolvedOptions().locale)].find(isKnown) ?? 'en';
  return JSON.parse(readFileSync(fileOf(lang), 'utf-8'));
}

/** `{file}` in a text is replaced by `values.file`; what has no value stays as it is written. */
export function t(key, values = {}) {
  if (!words) words = load();
  return words[key].replace(/\{(\w+)\}/g, (whole, name) => values[name] ?? whole);
}
