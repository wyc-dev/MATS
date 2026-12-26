// ─── Figures and dates of the report, in the language of its reader ───

import { sayer } from '../config/words.ts';
import { LANGUAGES, type Lang } from '../shared/languages.ts';
import { timesIn } from '../shared/say.ts';

export type Words = ReturnType<typeof wordsIn>;

const MINUS = '−';

/** Everything that depends on the language of the reader. */
export function wordsIn(lang: Lang) {
  const { dates } = LANGUAGES[lang];
  const t = sayer(lang);
  const { span } = timesIn(t);
  const clock = new Intl.DateTimeFormat(dates, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const date = new Intl.DateTimeFormat(dates, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const short = new Intl.DateTimeFormat(dates, { month: 'short', day: 'numeric' });
  return {
    lang,
    t,
    /** 0.0235 becomes +2.35% */
    change(share: number): string {
      const text = `${(100 * Math.abs(share)).toFixed(2)}%`;
      if (Number((100 * share).toFixed(2)) === 0) return text;
      return `${share > 0 ? '+' : MINUS}${text}`;
    },
    price: (n: number): string => new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 }).format(n),
    time: (at: number): string => clock.format(at),
    date: (at: number): string => date.format(at),
    shortDate: (at: number): string => short.format(at),
    /** '48 min', '3 h 12 min', '2 days 4 h' */
    lasted: (ms: number): string => span(ms, true),
  };
}

/** 'GMT+8' */
export function zoneOf(at: number): string {
  return new Intl.DateTimeFormat('en-GB', { timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? '';
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Whatever an AI has written is text, never part of the page. */
export const plain = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!);
