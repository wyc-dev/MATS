/// <reference types="vite/client" />
// The words of the page, in the language of its reader. They stand in src/words, one file a language; English comes
// with the page, any other is fetched when it is wanted.

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { languageOf, savedLanguage, type Lang } from '../../src/shared/languages.ts';
import { sayIn, timesIn, type Say, type TextKey, type Words } from '../../src/shared/say.ts';
import en from '../../src/words/en.json';

export type { Lang, TextKey };

const FILES = import.meta.glob<Words>(['../../src/words/*.json', '!**/en.json'], { import: 'default' });
const LANG_KEY = 'mats.lang';

export interface Reader {
  lang: Lang;
  words: Words;
}

async function readerOf(lang: Lang): Promise<Reader> {
  return { lang, words: lang === 'en' ? en : await FILES[`../../src/words/${lang}.json`]!() };
}

/** The language chosen before, else that of the browser. */
export async function firstReader(): Promise<Reader> {
  let saved: Lang | undefined;
  try {
    saved = savedLanguage(localStorage.getItem(LANG_KEY));
  } catch {
    // No storage: follow the browser.
  }
  const lang = saved ?? navigator.languages.map(languageOf).find((one) => one !== undefined) ?? 'en';
  return readerOf(lang).catch(() => ({ lang: 'en', words: en }));
}

export interface I18n {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: Say;
  /** "5 min ago" */
  ago: (at: number, now: number) => string;
  /** "1 min 20 s" */
  span: (ms: number) => string;
  /** "gold, silver, copper" */
  list: (parts: readonly string[]) => string;
  /** The sentence for a refused request. */
  why: (err: unknown) => string;
}

const Context = createContext<I18n | null>(null);

export function I18nProvider({ first, children }: { first: Reader; children: ReactNode }) {
  const [{ lang, words }, setReader] = useState(first);
  // Without an answer the page keeps the language it has.
  const setLang = useCallback((next: Lang) => void readerOf(next).then(setReader, () => undefined), []);

  useLayoutEffect(() => {
    document.documentElement.lang = lang;
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // The choice then lasts until the page closes.
    }
  }, [lang]);

  const value = useMemo<I18n>(() => {
    const t = sayIn(lang, words);
    const { ago, span } = timesIn(t);
    return {
      lang,
      setLang,
      t,
      ago,
      span: (ms) => span(ms),
      list: (parts) => parts.join(t('comma')),
      why: (err) => {
        const code = err !== null && typeof err === 'object' && 'code' in err ? `err_${String(err.code)}` : '';
        if (code in words) return t(code as TextKey);
        return err instanceof Error ? err.message : String(err);
      },
    };
  }, [lang, words, setLang]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(Context);
  if (!value) throw new Error('I18nProvider is missing');
  return value;
}
