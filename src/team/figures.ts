// ─── Is every figure real? ───
// The most dangerous mistake of an AI is a figure that sounds right and stands
// nowhere. Every number an agent quotes is looked up in the question it was
// asked; the share it really found there is a part of its accuracy.

const NUMBER = /[-+−]?\$?\d+(?:[.,]\d+)*/g;
/** Counting words: "2 reasons", "4 hours". They say nothing about a market. */
const SMALL = 12;

/** The number words of MATS's languages. Several in a row multiply: 千萬, mil millones, พันล้าน. */
const UNITS: ReadonlyArray<readonly [RegExp, number]> = [
  [/^(?:tn|t|trillion|triliun|trilhão|trilhões|billón|billones)(?!\p{L})|^兆|^조(?!건)/u, 1e12],
  [/^(?:bn|b|billion|miliar|milyar|bi|bilhão|bilhões|tỷ|tỉ)(?!\p{L})/u, 1e9],
  [/^[億亿억]/u, 1e8],
  [/^(?:m|million|millón|millones|mi|milhão|milhões|juta|jt|triệu)(?!\p{L})|^ล้าน/u, 1e6],
  [/^แสน/u, 1e5],
  [/^[萬万]|^만(?!큼)|^หมื่น/u, 1e4],
  [/^(?:k|thousand|mil|ribu|rb|nghìn|ngàn)(?!\p{L})|^[千천]|^พัน/u, 1e3],
  [/^[百백](?![分분])|^ร้อย|^trăm(?!\p{L})/u, 100],
  [/^[十십]|^สิบ/u, 10],
];

/** What the number words after a figure make of it. */
function timesOf(after: string): number {
  const rest = after.trimStart().toLowerCase();
  for (const [unit, times] of UNITS) {
    const word = unit.exec(rest)?.[0];
    if (word) return times * timesOf(rest.slice(word.length));
  }
  return 1;
}

interface Reading {
  value: number;
  /** Half a unit of its last digit: 3.4 may stand for anything from 3.35 to 3.45. */
  slack: number;
}
/** All that a figure can mean, the likeliest first. */
type Figure = [Reading, ...Reading[]];

/** MATS writes 1,234.5. Half of the world writes 1.234,5, and so may an AI that answers in its language. */
function ways(digits: string): Array<[string, ...string[]]> {
  if (/^[1-9]\d{0,2},\d{3}$/.test(digits)) return [[digits.replace(',', ''), digits.replace(',', '.')]];
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(digits)) return [[digits.replaceAll(',', '')]];
  if (/^[1-9]\d{0,2}((\.\d{3})+,\d+|(\.\d{3}){2,})$/.test(digits)) return [[digits.replaceAll('.', '').replace(',', '.')]];
  if (/^[1-9]\d{0,2}\.\d{3}$/.test(digits)) return [[digits, digits.replace('.', '')]];
  if (/^\d+([.,]\d+)?$/.test(digits)) return [[digits.replace(',', '.')]];
  // A list without spaces.
  return digits.split(/[.,]/).map((one): [string] => [one]);
}

function figuresIn(text: string): Figure[] {
  const plain = text.normalize('NFKC');
  return [...plain.matchAll(NUMBER)].flatMap((m) => {
    const times = timesOf(plain.slice(m.index + m[0].length, m.index + m[0].length + 24));
    const reading = (digits: string): Reading => ({ value: Number(digits) * times, slack: (0.5 * 10 ** -(digits.split('.')[1]?.length ?? 0) + 1e-9) * times });
    return ways(m[0].replace(/[-+−$]/g, '')).map(([first, ...others]): Figure => [reading(first), ...others.map(reading)]);
  });
}

/** How many figures an answer names, and how many of them stand in the question, exactly or rounded. */
export function realFigures(answer: string, question: string): { named: number; real: number; invented: number[] } {
  const known = figuresIn(question).map(([{ value }]) => value);
  const named = figuresIn(answer).filter(([{ value }]) => !(Number.isInteger(value) && value <= SMALL));
  const invented = named.filter((figure) => !figure.some(({ value, slack }) => known.some((k) => Math.abs(k - value) <= slack + 1e-9 * k))).map(([{ value }]) => value);
  return { named: named.length, real: named.length - invented.length, invented };
}
