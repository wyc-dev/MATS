// ─── The ten languages ───
// Those of mats.trading. All words of one language stand in one file, src/words/<language>.json: for the page, the
// daily report, the messages and the window in which MATS runs. An eleventh is one more file and one more line here.

export const LANGUAGES = {
  en: { name: 'English', short: 'EN', forAi: 'English', dates: 'en-GB' },
  'zh-TW': { name: '繁體中文', short: '繁中', forAi: 'Traditional Chinese as written in Taiwan', dates: 'zh-TW' },
  'zh-CN': { name: '简体中文', short: '简中', forAi: 'Simplified Chinese as written in mainland China', dates: 'zh-CN' },
  ja: { name: '日本語', short: 'JA', forAi: 'Japanese', dates: 'ja' },
  ko: { name: '한국어', short: 'KO', forAi: 'Korean', dates: 'ko' },
  vi: { name: 'Tiếng Việt', short: 'VI', forAi: 'Vietnamese', dates: 'vi' },
  id: { name: 'Indonesia', short: 'ID', forAi: 'Indonesian', dates: 'id' },
  th: { name: 'ไทย', short: 'TH', forAi: 'Thai', dates: 'th' },
  es: { name: 'Español', short: 'ES', forAi: 'Spanish', dates: 'es' },
  'pt-BR': { name: 'Português', short: 'PT', forAi: 'Brazilian Portuguese', dates: 'pt-BR' },
} as const satisfies Record<string, { name: string; short: string; forAi: string; dates: string }>;

export type Lang = keyof typeof LANGUAGES;
export const LANGS = Object.keys(LANGUAGES) as Lang[];

/** What was saved. Up to version 3.0 there was one Chinese, that of Taiwan, and it was called `zh`. */
export const savedLanguage = (value: unknown): Lang | undefined => (value === 'zh' ? 'zh-TW' : LANGS.find((lang) => lang === value));

/** The language of a browser: `zh-HK`, `pt`, `es-MX`, `yue-Hant-HK`. scripts/words.mjs has to come to the same answers. */
export function languageOf(tag: string): Lang | undefined {
  const [first, ...rest] = tag.toLowerCase().split('-');
  const has = (...parts: string[]) => rest.some((part) => parts.includes(part));
  // The script says more than the country: `zh-Hans-HK` is Simplified Chinese.
  if (first === 'zh') return has('hans') || !has('hant', 'tw', 'hk', 'mo') ? 'zh-CN' : 'zh-TW';
  if (first === 'yue') return has('hans') || (has('cn') && !has('hant')) ? 'zh-CN' : 'zh-TW';
  return LANGS.find((lang) => lang.split('-')[0] === first);
}
