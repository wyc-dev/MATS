// ─── Is every figure real? ───
// The most dangerous mistake of an AI is a figure that sounds right and stands
// nowhere. Every number an agent quotes is looked up in the question it was
// asked; the share it really found there is a part of its accuracy.

const NUMBER = /[-+−]?\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[-+−]?\$?\d+(?:\.\d+)?/g;
/** Counting words: "2 reasons", "4 hours". They say nothing about a market. */
const SMALL = 12;

const UNITS: ReadonlyArray<[RegExp, number]> = [
  [/^(?:bn\b|billion)/, 1e9],
  [/^億/, 1e8],
  [/^(?:m\b|million)/, 1e6],
  [/^萬/, 1e4],
  [/^(?:k\b|thousand|千)/, 1e3],
];

interface Figure {
  value: number;
  /** Half a unit of its last digit: 3.4 may stand for anything from 3.35 to 3.45. */
  slack: number;
}

function figuresIn(text: string): Figure[] {
  return [...text.matchAll(NUMBER)].flatMap((m) => {
    const digits = m[0].replace(/[-+−$,]/g, '');
    const value = Number(digits);
    if (!Number.isFinite(value)) return [];
    const next = text.slice(m.index + m[0].length).trimStart().toLowerCase();
    const times = UNITS.find(([unit]) => unit.test(next))?.[1] ?? 1;
    const decimals = digits.split('.')[1]?.length ?? 0;
    return [{ value: value * times, slack: (0.5 * 10 ** -decimals + 1e-9) * times }];
  });
}

/** How many figures an answer names, and how many of them stand in the question, exactly or rounded. */
export function realFigures(answer: string, question: string): { named: number; real: number; invented: number[] } {
  const known = figuresIn(question).map((f) => f.value);
  const named = figuresIn(answer).filter((f) => !(Number.isInteger(f.value) && f.value <= SMALL));
  const invented = named.filter((f) => !known.some((k) => Math.abs(k - f.value) <= f.slack + 1e-9 * k)).map((f) => f.value);
  return { named: named.length, real: named.length - invented.length, invented };
}
