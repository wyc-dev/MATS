// ─── The result over the day ───
// One line from midnight to midnight. It moves in steps, because only a finished
// trade changes the result.

import { nameOf } from '../shared/names.ts';
import type { DayReport } from './day.ts';
import { plain, type Words } from './words.ts';

/** Every measure in the units of the picture; `text` is the size of the figures at the edges. */
interface Shape {
  name: string;
  width: number;
  height: number;
  left: number;
  /** Room for the last figure. */
  right: number;
  text: number;
  /** Radius of a finished trade. */
  dot: number;
}
/** For paper and a wide window. */
export const WIDE: Shape = { name: 'wide', width: 936, height: 372, left: 84, right: 128, text: 20, dot: 6 };
/** For a phone. */
export const NARROW: Shape = { name: 'narrow', width: 350, height: 236, left: 42, right: 76, text: 12, dot: 3.5 };

const STEPS = [0.0005, 0.001, 0.002, 0.0025, 0.005, 0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25, 0.5, 1];

/** Three to five lines on round figures. */
export function linesFor(low: number, high: number): number[] {
  const span = Math.max(high - low, 0.0005);
  const step = STEPS.find((s) => span / s <= 4) ?? span / 4;
  const lines: number[] = [];
  for (let i = Math.ceil(low / step - 1e-9); i * step <= high + 1e-9; i++) lines.push(i * step);
  return lines;
}

const n = (x: number) => String(Math.round(x * 10) / 10);

export function chartOf(report: DayReport, words: Words, { name, width, height, left, right: beside, text, dot }: Shape): string {
  const { t, lang, change, time } = words;
  const { from, midnight, until, curve, highest, lowest, result, trades } = report;
  const right = width - beside;
  const [ceiling, floor] = [text * 1.6, height - text * 2.1];
  const room = Math.max(highest - lowest, 0.0005) * 0.12;
  const [bottom, top] = [lowest < 0 ? lowest - room : -room / 2, highest > 0 ? highest + room : room / 2];
  const x = (at: number) => left + ((at - from) / (midnight - from)) * (right - left);
  const y = (total: number) => ceiling + ((top - total) / (top - bottom)) * (floor - ceiling);

  const zero = y(0);
  let path = `M${n(x(from))} ${n(zero)}`;
  for (const { at, total } of curve) path += `H${n(x(at))}V${n(y(total))}`;
  path += `H${n(x(until))}`;

  const grid = linesFor(bottom, top)
    .map((total) => {
      const digits = Math.abs(total * 100 - Math.round(total * 100)) < 1e-6 ? 0 : Math.abs(total * 1000 - Math.round(total * 1000)) < 1e-6 ? 1 : 2;
      const isZero = Math.abs(total) < 1e-9;
      return `<line class="${isZero ? 'zero' : 'grid'}" x1="${left}" x2="${right}" y1="${n(y(total))}" y2="${n(y(total))}"/><text class="tick" x="${left - text * 0.7}" y="${n(y(total) + text * 0.36)}" text-anchor="end">${total < -1e-9 ? '−' : ''}${Math.abs(100 * total).toFixed(digits)}%</text>`;
    })
    .join('');
  const hours = (name === 'wide' ? [0, 6, 12, 18, 24] : [0, 12, 24])
    .map((h) => {
      const at = from + ((midnight - from) * h) / 24;
      return `<text class="tick" x="${n(x(at))}" y="${n(height - text * 0.3)}" text-anchor="${h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}">${h === 24 ? time(at).replace(/^00/, '24') : time(at)}</text>`;
    })
    .join('');

  const radius = curve.length > 30 ? dot * 0.65 : dot;
  const dots = curve
    .map(({ at, total }, i) => `<circle class="dot" cx="${n(x(at))}" cy="${n(y(total))}" r="${radius}"><title>${time(at)} · ${plain(nameOf(trades[i]!.symbol, lang))} ${change(trades[i]!.share)}</title></circle>`)
    .join('');

  // The last figure stands beside the line; the highest and the lowest only when they are news and there is room.
  const end = { x: x(until), y: y(result) };
  const label = (total: number, above: boolean) => {
    const point = curve.find((p) => p.total === total);
    if (!point || total === result) return '';
    const spot = { x: x(point.at), y: y(total) + text * (above ? -0.85 : 1.6) };
    const tooClose = Math.abs(spot.y - end.y) < text * 1.5 && Math.abs(spot.x - end.x) < text * 7;
    const half = text * 2.4;
    return tooClose ? '' : `<text class="mark" x="${n(Math.min(Math.max(spot.x, left + half), right - half))}" y="${n(spot.y)}" text-anchor="middle">${change(total)}</text>`;
  };

  const said = t('rep_curveText', { from: time(from), highest: change(highest), lowest: change(lowest), result: change(result) });
  return `<svg class="chart ${name} ${result < 0 ? 'down' : 'up'}" viewBox="0 0 ${width} ${height}" font-size="${text}" role="img" aria-label="${said}">
${grid}${hours}
<path class="area" d="${path}V${n(zero)}Z"/><path class="line" d="${path}"/>${dots}
${highest > 0 ? label(highest, true) : ''}${lowest < 0 ? label(lowest, false) : ''}
<circle class="end" cx="${n(end.x)}" cy="${n(end.y)}" r="${dot * 1.5}"/><text class="last" x="${n(end.x + text)}" y="${n(end.y + text * 0.46)}">${change(result)}</text>
</svg>`;
}
