// ─── The words of the report ───

import type { Lang } from '../shared/names.ts';

const TEXT = {
  title: ['Daily result', '當日損益'],
  soFar: ['Today so far', '今天到目前為止'],
  practice: ['Practice money', '練習金'],
  real: ['Real account', '真實帳戶'],
  ofAccount: ['of the account, after all fees', '占帳戶的比例，已扣除所有費用'],
  finished: ['Finished trades', '完成的交易'],
  won: ['Won', '獲利'],
  wonOf: ['{a} of {b}', '{a} / {b}'],
  averageWin: ['Average win', '平均獲利'],
  averageLoss: ['Average loss', '平均虧損'],
  best: ['Best trade', '最佳交易'],
  worst: ['Worst trade', '最差交易'],
  curve: ['The result over the day', '當天的損益變化'],
  curveText: ['From {from} the result went to {highest} at its highest and {lowest} at its lowest, and ended at {result}.', '從 {from} 開始，最高 {highest}，最低 {lowest}，最後 {result}。'],
  none: ['No trade was finished on this day.', '這一天沒有完成的交易。'],
  stillOpen: ['Still open at the end and not counted: {n}', '結束時仍在進行、未計入：{n} 筆'],
  every: ['Every trade of the day', '當天每一筆交易'],
  about: ['About this report', '關於這份報告'],
  rise: ['Long', '看漲'],
  fall: ['Short', '看跌'],
  leverage: ['{n}× leverage', '槓桿 {n} 倍'],
  why: ['Why it was opened', '開倉的理由'],
  review: ['The review', '檢討'],
  basis: [
    'All results are shares of what the account was worth when the day began, after exchange fees and funding.',
    '所有損益都是占當天開始時帳戶價值的比例，已扣除交易所手續費與資金費率。',
  ],
  basisPractice: ['Practice trades use real prices and the real fees, but no real money.', '練習交易使用真實價格與真實費用，但不動用真錢。'],
  risk: ['Trading carries risk. A past result is no promise.', '交易有風險，過去的成績不代表未來。'],
  made: ['Made by MATS, your own AI trading team.', '由 MATS 製作：你自己的 AI 交易團隊。'],
} as const satisfies Record<string, readonly [string, string]>;

export type Words = ReturnType<typeof wordsIn>;

const MINUS = '−';

/** Everything that depends on the language of the reader. */
export function wordsIn(lang: Lang) {
  const zh = lang === 'zh';
  const locale = zh ? 'zh-TW' : 'en-GB';
  const t = (key: keyof typeof TEXT, values: Record<string, string | number> = {}): string =>
    TEXT[key][zh ? 1 : 0].replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const date = new Intl.DateTimeFormat(locale, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const short = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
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
    /** '48 min', '3 h 12 min', '2 d 4 h' */
    lasted(ms: number): string {
      const minutes = Math.max(1, Math.round(ms / 60_000));
      const [d, h, m] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
      const [day, hour, minute] = zh ? [' 天', ' 小時', ' 分鐘'] : [' d', ' h', ' min'];
      const parts = d > 0 ? [`${d}${day}`, h > 0 && `${h}${hour}`] : [h > 0 && `${h}${hour}`, (m > 0 || h === 0) && `${m}${minute}`];
      return parts.filter(Boolean).join(' ');
    },
  };
}

/** 'GMT+8' */
export function zoneOf(at: number): string {
  return new Intl.DateTimeFormat('en-GB', { timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? '';
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Whatever an AI has written is text, never part of the page. */
export const plain = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!);
