// ─── Is every figure real? ───
// The most dangerous mistake of an AI is a figure that sounds right and stands
// nowhere. Every number an agent quotes is looked up in the question it was
// asked; the share it really found there is a part of its accuracy.
//
// It answers in the language of its owner. There 59,234.5 may be 59.234,5 or
// 5만 9,234, and the word behind a number may belong to it or to the rest of the
// sentence: 5만 is 50,000, 5만큼 is "as much as 5". What can be read in two ways
// is looked up in both.

const NUMBER = /(\$\s?)?(\d+(?:[.,]\d+)*)/g;
/** Counting words: "2 reasons", "4 hours". They say nothing about a market. */
const SMALL = 12;

/** The number words of MATS's languages. Several in a row multiply: 千萬, mil millones, พันล้าน. */
const UNITS: ReadonlyArray<readonly [RegExp, number]> = [
  [/^\s*(?:(?:tn|t|trillion|triliun|trilhão|trilhões|billón|billones)(?!\p{L})|兆|조(?!건))/iu, 1e12],
  [/^\s*(?:(?:bn|b|billion|miliar|milyar|bi|bilhão|bilhões)(?!\p{L})|t[ỷỉ](?!\p{L}|\s+(?:lệ|giá|trọng|suất)))/iu, 1e9],
  [/^\s*[億亿억]/u, 1e8],
  [/^\s*(?:(?:m|million|millón|millones|mi|milhão|milhões|juta|jt|triệu)(?!\p{L})|ล้าน)/iu, 1e6],
  [/^\s*แสน/u, 1e5],
  [/^\s*(?:[萬万]|만(?!큼)|หมื่น)/u, 1e4],
  [/^\s*(?:(?:k|thousand|mil|ribu|rb|nghìn|ngàn)(?!\p{L})|[千천]|พัน)/iu, 1e3],
  [/^\s*(?:[百백](?![分분])|ร้อย(?!ละ)|trăm(?!\p{L}))/iu, 100],
  [/^\s*(?:十(?!分)|십|สิบ)/u, 10],
];
/** Without a dollar sign these are more often something else: 15m is a quarter of an hour, and `mi` is Spanish for "my". */
const DOUBTFUL = /^\s*mi?(?!\p{L})/iu;

interface Reading {
  value: number;
  /** Half a unit of its last digit: 3.4 may stand for anything from 3.35 to 3.45. */
  slack: number;
}

interface Figure {
  /** What it says, the likeliest first. */
  said: Reading[];
  /** What it says if fewer of the words behind it belong to it, or more. */
  other: Reading[];
}

/** What the number words behind a figure make of it: [1, with the first of them, with the first two, …], and where they end. */
function unitsIn(after: string): { times: number[]; end: number } {
  const times = [1];
  let end = 0;
  for (;;) {
    const rest = after.slice(end);
    const unit = UNITS.find(([word]) => word.test(rest));
    if (!unit) return { times, end };
    times.push(times.at(-1)! * unit[1]);
    end += unit[0].exec(rest)![0].length;
  }
}

/** One half of the world writes 1,234.5 and the other 1.234,5, and so may an AI that answers in its language. */
function ways(digits: string, percent: boolean): string[][] {
  // Nobody writes 10.000 for ten.
  if (!percent && /^[1-9]\d{0,2}[.,]\d\d0$/.test(digits)) return [[digits.replace(/[.,]/, '')]];
  if (/^[1-9]\d{0,2},\d{3}$/.test(digits)) return [[digits.replace(',', ''), digits.replace(',', '.')]];
  if (/^[1-9]\d{0,2}\.\d{3}$/.test(digits)) return [[digits, digits.replace('.', '')]];
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(digits)) return [[digits.replaceAll(',', '')]];
  if (/^[1-9]\d{0,2}((\.\d{3})+,\d+|(\.\d{3}){2,})$/.test(digits)) return [[digits.replaceAll('.', '').replace(',', '.')]];
  if (/^\d+([.,]\d+)?$/.test(digits)) return [[digits.replace(',', '.')]];
  // A list without spaces: 1.75,2.85 or 24.12.2026.
  const list = digits.split(',');
  return (list.every((one) => /^\d+(\.\d+)?$/.test(one)) ? list : digits.split(/[.,]/)).map((one) => [one]);
}

function figuresIn(text: string): Figure[] {
  // Full-width digits become ordinary ones. A full-width comma behind an ordinary digit belongs to the sentence.
  const plain = text.replace(/(?<=[０-９])[．，](?=[０-９])|[０-９]/g, (one) => one.normalize('NFKC'));
  const all: Figure[] = [];
  /** The number that may go on with the next figure: 5만 9,234 and 1 tỷ 290 triệu are one number each. */
  let open: { value: number; below: number; end: number; parts: Figure[] } | null = null;
  for (const m of plain.matchAll(NUMBER)) {
    const end = m.index + m[0].length;
    const after = plain.slice(end, end + 40);
    const units = unitsIn(after);
    const doubtful = !m[1] && DOUBTFUL.test(after);
    const likely = doubtful ? 1 : units.times.at(-1)!;
    const read = (digits: string, times: number): Reading => ({ value: Number(digits) * times, slack: (0.5 * 10 ** -(digits.split('.')[1]?.length ?? 0) + 1e-9) * times });
    const figures = ways(m[2]!, /^\s*[%％]/.test(after)).map((digits): Figure => ({
      said: digits.map((d) => read(d, likely)),
      other: units.times.filter((times) => times !== likely).flatMap((times) => digits.map((d) => read(d, times))),
    }));
    all.push(...figures);

    const [first] = figures;
    if (figures.length > 1 || !first) {
      open = null;
      continue;
    }
    let { value } = first.said[0]!;
    let parts = [first];
    if (open && value < open.below && !plain.slice(open.end, m.index).trim()) {
      value += open.value;
      parts = [...open.parts, first];
      const whole = { value, slack: first.said[0]!.slack };
      for (const part of parts) {
        part.other.push(...part.said);
        part.said = [whole];
      }
    }
    open = likely > 1 ? { value, below: likely, end: end + units.end, parts } : null;
  }
  return all;
}

/** How many figures an answer names, and how many of them stand in the question, exactly or rounded. */
export function realFigures(answer: string, question: string): { named: number; real: number; invented: number[] } {
  const asked = figuresIn(question);
  const sure = asked.map(({ said }) => said[0]!.value);
  const all = [...sure, ...asked.flatMap(({ other }) => other.map(({ value }) => value))];
  const isIn = (known: number[]) => ({ value, slack }: Reading) => known.some((k) => Math.abs(k - value) <= slack + 1e-9 * k);
  const named = figuresIn(answer).filter(({ said }) => !said.every(({ value }) => Number.isInteger(value) && value <= SMALL));
  const invented = named.filter(({ said, other }) => !said.some(isIn(all)) && !other.some(isIn(sure))).map(({ said }) => said[0]!.value);
  return { named: named.length, real: named.length - invented.length, invented };
}
