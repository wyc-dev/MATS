/**
 * Mechanical checks on LLM-written prose before it is trusted or displayed.
 * Ported from app.mats.trading (wyc-dev/mats_platform src/lib/ai/reply-guard.ts).
 *
 * Pure and zero-dependency:
 *   - figuresIn(text): extracts numeric tokens (including full-width / Thai / CJK numerals)
 *   - unsuppliedFigures(text, supplied): catches hallucinated figures absent from prompt context
 *   - executionClaim(text): catches false claims that an order was placed, filled, or is running
 */

const THAI_DIGITS = new RegExp('[\\u0E50-\\u0E59]', 'g');
const FULL_WIDTH = new RegExp('[\\uFF0C\\uFF0E\\uFF10-\\uFF19]', 'g');
const CURLY_APOSTROPHE = new RegExp('[\\u2018\\u2019]', 'g');

const CJK_DIGIT: Readonly<Record<string, number>> = {
  〇: 0, 零: 0, 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CJK_UNIT: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1_000 };
const CJK_GROUP: Readonly<Record<string, number>> = { 萬: 10_000, 万: 10_000, 億: 100_000_000, 亿: 100_000_000 };
const CJK_RUN = /[〇零一二兩两三四五六七八九十百千萬万億亿]+/g;

function normalised(text: string): string {
  return text
    .replace(FULL_WIDTH, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(THAI_DIGITS, (digit) => String(digit.charCodeAt(0) - 0x0e50))
    .replace(CURLY_APOSTROPHE, "'");
}

function cjkValue(run: string): number | null {
  const start = run.search(/[〇零一二兩两三四五六七八九十]/);
  if (start === -1) return null;
  const figure = run.slice(start);
  if (figure.length < 2) return null;
  if ([...figure].every((char) => char in CJK_DIGIT)) {
    return Number([...figure].map((char) => CJK_DIGIT[char]).join(''));
  }
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const char of figure) {
    if (char in CJK_DIGIT) digit = CJK_DIGIT[char]!;
    else if (char in CJK_UNIT) {
      section += (digit || 1) * CJK_UNIT[char]!;
      digit = 0;
    } else {
      total += (section + digit) * CJK_GROUP[char]!;
      section = 0;
      digit = 0;
    }
  }
  return total + section + digit;
}

/** Extract every figure in a text; list markers ("1. ") are ignored. */
export function figuresIn(text: string): string[] {
  const plain = normalised(text).replace(/^(\s*)\d{1,2}[.)](?=\s)/gm, '$1');
  const digits = plain.match(/\d+(?:[.,]\d+)*/g) ?? [];
  const numerals = (plain.replace(/百分之/g, ' ').match(CJK_RUN) ?? [])
    .map(cjkValue)
    .filter((value): value is number => value !== null);
  return [...digits, ...numerals.map(String)];
}

function readings(figure: string): string[] {
  const read = new Set<string>();
  const add = (candidate: string) => {
    if (/^\d+(?:\.\d+)?$/.test(candidate)) read.add(String(Number(candidate)));
  };
  add(figure.replace(/,/g, ''));
  add(figure.replace(/\./g, '').replace(',', '.'));
  if (/^\d+,\d+$/.test(figure)) add(figure.replace(',', '.'));
  return [...read];
}

/** Figures present in `text` that do not appear anywhere in `supplied`. */
export function unsuppliedFigures(text: string, supplied: string): string[] {
  const known = new Set(figuresIn(supplied).flatMap(readings));
  const missing = figuresIn(text).filter((figure) => !readings(figure).some((reading) => known.has(reading)));
  return [...new Set(missing)];
}

const CLAIMS: readonly RegExp[] = [
  /\b(?:has|have)\s+(?:now\s+|already\s+|just\s+)?been\s+(?:placed|submitted|filled|executed|opened|bought|sent|started|launched|activated)\b/,
  /\b(?:was|were)\s+(?:just\s+|already\s+)?(?:placed|submitted|filled|executed|opened|bought|sent)\b/,
  /\b(?:is|are)\s+(?:now|already)\s+(?:placed|submitted|filled|executed|open|opened|live|running|active|trading|started|on)\b/,
  /\b(?:your|the|this)\s+(?:first\s+)?(?:order|buy|trade|position)s?\s+(?:is|are)\s+(?:placed|submitted|filled|executed|live|open|resting)\b/,
  /\b(?:your|the|this)\s+trader\s+(?:is|has)\s+(?:been\s+)?(?:live|running|started|launched|activated|trading|turned on|switched on)\b/,
  /\b(?:i|we|mats)(?:'ve|\s+have|\s+has|\s+just|\s+already)*\s+(?:placed|bought|executed|filled|submitted|opened|started|launched|sold|activated)\b(?!\s+(?:no|nothing|none)\b)/,
  /已(?:經|经)?(?:為你|为你|幫你|帮你|替你|給你|给你)?(?:下單|下单|落單|落单|落咗單|落咗|掛單|挂单|成交|買入|买入|買咗|開倉|开仓|開咗倉|啟動|启动|開始咗|開始運行|开始运行|開始交易|开始交易|上線|上线|執行|执行|送出|提交|運行|运行)(?![的嘅之])/,
  /(?:幫你|帮你|替你|為你|为你)(?:買咗|落咗單|落咗|下咗單|開咗倉|買入了|买入了|下單了|下单了|買了|买了)/,
  /正在(?:運行|运行|交易|執行|执行|下單|下单)|已(?:經|经)?(?:在|喺)(?:運行|运行|交易|跑)/,
];

const NEGATED: readonly RegExp[] = [
  /\b(?:no|not|never|nothing|none|neither|until|unless|once|after|before|when|whenever|if|only|would|will|can|cannot|could|may|might|should)\b|n't\b/,
  /[不沒没未無无唔冇]|直到|之前|以前|之後|之后|以後|以后|一旦|如果|假如|若|除非|才/,
];

const CLAUSE_END = /[.!?。！？;；:：,，、\n]/;

/**
 * First phrase claiming an order is placed/filled/open or running, unless negated
 * or conditional earlier in the same clause. Returns null when clean.
 */
export function executionClaim(
  text: string,
  excused?: (clauseBefore: string, claim: string) => boolean,
): string | null {
  const plain = normalised(text).toLowerCase();
  for (const pattern of CLAIMS) {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    for (const match of plain.matchAll(global)) {
      const before = plain.slice(0, match.index);
      const clause = before.slice(
        Math.max(...[...before].map((char, index) => (CLAUSE_END.test(char) ? index + 1 : 0)), 0),
      );
      if (NEGATED.some((negation) => negation.test(clause))) continue;
      if (excused?.(clause, match[0])) continue;
      return match[0];
    }
  }
  return null;
}
