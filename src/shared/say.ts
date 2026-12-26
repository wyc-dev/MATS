// ─── A text with its figures in place ───
// `{name}` is put in as it is; `{n|trade|trades}` is the first word for one and the second for every other number.

import type { Lang } from './languages.ts';

export type Words = typeof import('../words/en.json');
export type TextKey = keyof Words;
export type Values = Readonly<Record<string, string | number>>;
export type Say = (key: TextKey, values?: Values) => string;

/** Chinese and Japanese are set with a space beside Latin letters and numbers: 「每 5 分鐘」. */
const spaced = (text: string) =>
  text.replace(/([\u3040-\u30ff\u4e00-\u9fff])([A-Za-z0-9$+−])/g, '$1 $2').replace(/([A-Za-z0-9%])([\u3040-\u30ff\u4e00-\u9fff])/g, '$1 $2');

export function sayIn(lang: Lang, words: Words): Say {
  const close = lang === 'ja' || lang.startsWith('zh');
  return (key, values = {}) => {
    const text = words[key].replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (whole, name: string, one?: string, many?: string) => {
      const value = values[name];
      if (value === undefined) return whole;
      return one === undefined || many === undefined ? String(value) : Number(value) === 1 ? one : many;
    });
    return close ? spaced(text) : text;
  };
}

const MINUTE = 60;
const HOUR = 3_600;
const DAY = 86_400;

/** Lengths of time in the words of a language. */
export function timesIn(say: Say) {
  // A number never stands at the end of a line without its unit.
  const unit = (key: 'u_s' | 'u_min' | 'u_h' | 'u_day', n: number) => say(key, { n }).replaceAll(' ', '\u00a0');
  const largest = (seconds: number) =>
    seconds < MINUTE
      ? unit('u_s', seconds)
      : seconds < HOUR
        ? unit('u_min', Math.floor(seconds / MINUTE))
        : seconds < DAY
          ? unit('u_h', Math.floor(seconds / HOUR))
          : unit('u_day', Math.floor(seconds / DAY));
  return {
    /** '5 min ago' */
    ago(at: number, now: number): string {
      const seconds = Math.max(0, Math.round((now - at) / 1000));
      return seconds < 10 ? say('justNow') : say('ago', { time: largest(seconds) });
    },
    /** '1 min 20 s', '3 h 12 min', '2 days 4 h': the two largest parts. `round`: to whole minutes, and at least one. */
    span(ms: number, round = false): string {
      const seconds = round ? Math.max(1, Math.round(ms / 60_000)) * MINUTE : Math.max(0, Math.round(ms / 1000));
      const parts = [
        ['u_day', Math.floor(seconds / DAY)],
        ['u_h', Math.floor((seconds % DAY) / HOUR)],
        ['u_min', Math.floor((seconds % HOUR) / MINUTE)],
        ['u_s', seconds % MINUTE],
      ] as const;
      const first = Math.max(0, parts.findIndex(([, n]) => n > 0));
      const shown = parts.slice(first, first + 2).filter(([, n]) => n > 0);
      return shown.length > 0 ? shown.map(([key, n]) => unit(key, n)).join(' ') : unit('u_s', 0);
    },
  };
}
