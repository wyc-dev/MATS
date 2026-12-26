// ─── The report as a page ───
// One file that needs nothing else: it can be opened, printed, sent to somebody
// or put on a social network. The first page (4:5) says everything on its own,
// the pages after it hold every trade with its reason and its review.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { endOf } from '../shared/closings.ts';
import type { Lang } from '../shared/languages.ts';
import { nameOf, ticker } from '../shared/names.ts';
import { chartOf, NARROW, WIDE } from './chart.ts';
import { CODES } from './codes.ts';
import type { DayReport, ReportTrade } from './day.ts';
import { plain, wordsIn, zoneOf, type Words } from './words.ts';

export type Look = 'dark' | 'light';

/** The colours of ui/src/styles/tokens.css. */
export const COLOURS: Record<Look, Record<string, string>> = {
  dark: { background: '#0d0d0e', foreground: '#ececec', surface: '#151516', border: '#2b2b2d', muted: '#a8a8a8', up: '#3ddc84', down: '#ff7070' },
  light: { background: '#f5f5f5', foreground: '#141414', surface: '#ffffff', border: '#e0e0e0', muted: '#525252', up: '#14803c', down: '#c8302c' },
};

/** The letters of the computer beside Sora, which has the Latin ones. It lacks some of Vietnamese. */
const LETTERS: Partial<Record<Lang, string>> = {
  'zh-CN': "Sora, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei'",
  ja: "Sora, 'Hiragino Sans', 'Noto Sans JP', 'Yu Gothic UI', Meiryo",
  ko: "Sora, 'Apple SD Gothic Neo', 'Noto Sans KR', 'Malgun Gothic'",
  th: "Sora, Thonburi, 'Noto Sans Thai', 'Leelawadee UI'",
  vi: "system-ui, 'Segoe UI', Roboto, 'Noto Sans'",
};
const lettersOf = (lang: Lang) => `${LETTERS[lang] ?? "Sora, 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei'"}, system-ui, sans-serif`;

const ROOT = join(import.meta.dirname, '../..');

/** A file of the page, as text inside the report. Without it the report uses the letters of the computer. */
function asset(name: string): string {
  const [stem = '', kind = ''] = name.split('.');
  for (const folder of ['ui/src/assets', 'ui/dist/assets']) {
    try {
      const file = readdirSync(join(ROOT, folder)).find((f) => f.startsWith(stem) && f.endsWith(kind));
      if (file) return `data:${kind === 'png' ? 'image/png' : 'font/woff2'};base64,${readFileSync(join(ROOT, folder, file)).toString('base64')}`;
    } catch {
      // Not in this folder.
    }
  }
  return '';
}

const styleOf = (look: Look, lang: Lang) => `
@font-face { font-family: Sora; src: url(${asset('sora-latin.woff2')}) format('woff2'); font-weight: 100 800; }
@page { size: 1080px 1350px; margin: 0; }
:root { color-scheme: ${look}; ${Object.entries(COLOURS[look]).map(([name, value]) => `--${name}: ${value};`).join(' ')} }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { background: var(--background); print-color-adjust: exact; -webkit-print-color-adjust: exact; -webkit-text-size-adjust: 100%; }
body { width: 1080px; margin: 0 auto; color: var(--foreground); font: 400 26px/1.55 ${lettersOf(lang)}; font-variant-numeric: tabular-nums; }
.muted { color: var(--muted); }
.up { color: var(--up); } .down { color: var(--down); }
.lockup { width: 252px; height: 56px; background: var(--foreground); mask: url(${asset('mats-lockup.png')}) left center / auto 100% no-repeat; clip-path: inset(0 0 1px); }
.badge { padding: 8px 20px; border: 1px solid var(--foreground); border-radius: 99px; background: var(--foreground); color: var(--background); font-size: 22px; font-weight: 600; white-space: nowrap; }
.badge-practice { border-color: var(--muted); background: var(--background); color: var(--foreground); }

.cover { position: relative; z-index: 0; display: flex; flex-direction: column; height: 1350px; padding: 72px; overflow: hidden; break-after: page; }
.sky { position: absolute; z-index: -1; inset: 0; width: 100%; height: 100%; }
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 24px; }
h1 { margin-top: 64px; font-size: 30px; font-weight: 600; }
.date { color: var(--muted); font-weight: 400; }
.result { margin: 10px 0 2px -6px; font-size: 172px; font-weight: 600; line-height: 1.08; letter-spacing: -0.045em; }
.cover > figure { margin-top: 30px; }
.cover > .none { flex: 1; display: grid; place-content: center; font-size: 32px; }
.figures { display: grid; grid-template-columns: repeat(3, 1fr); gap: 26px 32px; margin-top: auto; padding-top: 32px; border-top: 1px solid var(--border); }
.figures dt { color: var(--muted); font-size: 22px; }
.figures dd { font-size: 34px; font-weight: 600; line-height: 1.3; }
.figures small { display: block; overflow-wrap: anywhere; color: var(--muted); font-size: 22px; font-weight: 400; }
.foot { display: flex; justify-content: space-between; gap: 24px; margin-top: 36px; color: var(--muted); font-size: 22px; }

.chart { display: block; width: 100%; height: auto; } .narrow { display: none; }
.chart .grid { stroke: color-mix(in srgb, var(--foreground) 9%, transparent); stroke-width: 1.5; } .chart .zero { stroke: var(--muted); stroke-opacity: 0.55; stroke-width: 1.5; }
.chart .tick { fill: var(--muted); } .chart .mark { fill: var(--foreground); font-size: 1.1em; } .chart .last { fill: var(--foreground); font-size: 1.35em; font-weight: 600; }
.chart .line { fill: none; stroke: currentColor; stroke-width: 4; stroke-linejoin: round; } .chart .area { fill: currentColor; opacity: 0.13; }
.chart .dot { fill: currentColor; stroke: var(--background); stroke-width: 3; } .chart .end { fill: currentColor; stroke: var(--background); stroke-width: 4; }
.narrow .line { stroke-width: 2; } .narrow .dot { stroke-width: 1.5; } .narrow .end { stroke-width: 2; } .narrow :is(.grid, .zero) { stroke-width: 1; }

.trades { width: 100%; border-collapse: collapse; }
.running { display: flex; align-items: baseline; justify-content: space-between; gap: 24px; padding: 46px 72px 22px; text-align: start; }
.running h2 { font-size: 30px; font-weight: 600; } .running span { color: var(--muted); font-size: 22px; font-weight: 400; }
.space { height: 46px; }
.trades td { padding: 0 72px; }
.trades tr { break-inside: avoid; }
.trade { margin-bottom: 22px; padding: 28px 36px; border: 1px solid var(--border); border-radius: 24px; background: var(--surface); break-inside: avoid; }
.trade header { display: flex; align-items: baseline; justify-content: space-between; gap: 24px; }
h3 { font-size: 34px; font-weight: 600; line-height: 1.3; }
h3 small { color: var(--muted); font-size: 24px; font-weight: 400; }
.share { font-size: 40px; font-weight: 600; white-space: nowrap; }
.facts { color: var(--muted); font-size: 24px; }
.trade section { margin-top: 14px; }
h4 { color: var(--muted); font-size: 22px; font-weight: 500; }
.trade p { overflow-wrap: anywhere; }
.last-words { break-inside: avoid; padding: 20px 0 8px; font-size: 22px; }
.last-words p { color: var(--muted); } .last-words p + p { margin-top: 8px; }
.codes { display: flex; flex-wrap: wrap; gap: 40px; margin-top: 32px; }
.codes a { display: grid; justify-items: center; gap: 10px; color: var(--muted); font-size: 20px; text-decoration: none; }
.codes svg { width: 132px; height: 132px; padding: 12px; border-radius: 16px; background: #fff; fill: #0d0d0e; }

@media screen and (max-width: 1079px) {
  body { width: auto; font-size: 16px; }
  .cover { height: auto; padding: 24px 20px 32px; }
  .lockup { width: 172px; height: 38px; } .badge { padding: 4px 12px; font-size: 12px; }
  h1 { margin-top: 40px; font-size: 17px; } .date { display: block; } .result { margin-left: -2px; font-size: clamp(64px, 21vw, 132px); }
  .cover > .none { padding: 72px 0; font-size: 18px; } .wide { display: none; } .narrow { display: block; max-width: 560px; }
  .figures { grid-template-columns: repeat(2, 1fr); gap: 18px 20px; margin-top: 22px; padding-top: 22px; } .figures dt, .figures small { font-size: 13px; } .figures dd { font-size: 21px; }
  .foot { margin-top: 28px; font-size: 13px; }
  .trades td { padding: 0 20px; } .running { display: block; padding: 32px 20px 14px; } .running h2 { font-size: 21px; } .running span { font-size: 13px; } .space { height: 24px; }
  .trade { margin-bottom: 14px; padding: 18px; border-radius: 16px; } .trade header { gap: 14px; }
  h3 { font-size: 20px; } h3 small, .facts { font-size: 14px; } .share { font-size: 23px; } h4, .last-words { font-size: 13px; } .trade section { margin-top: 12px; }
  .codes { gap: 16px; margin-top: 20px; } .codes a { font-size: 12px; } .codes svg { width: 88px; height: 88px; padding: 8px; border-radius: 10px; }
}
`;

/** A long thought ends with a whole sentence. A Chinese character takes the room of two letters. */
export function shortened(text: string, most: number): string {
  const words = text.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  let used = 0;
  for (let i = 0; i < words.length; i++) {
    used += words.charCodeAt(i) > 0x2e7f ? 2 : 1;
    if (used <= most) continue;
    const head = words.slice(0, i);
    const stop = Math.max(...['. ', '。', '！', '？', '; ', '；'].map((mark) => head.lastIndexOf(mark)));
    return stop > i * 0.5 ? head.slice(0, stop + 1) : `${head.trimEnd()}…`;
  }
  return words;
}

const tone = (share: number) => (share > 0 ? 'up' : share < 0 ? 'down' : '');

/** The sky of the page, and its lens at rest at the upper right: outside it there are only stars, inside it lies the triangle net.
    Drawn line by line: not every reader of PDFs repeats a pattern in its true size. */
function sky(): string {
  const [cx, cy, radius] = [900, 256, 306];
  const [side, high] = [84, 72.75];
  let lines = '';
  let knots = '';
  for (let row = -5; row <= 5; row++) {
    const y = cy + row * high;
    lines += `M${cx - radius} ${y}h${2 * radius}`;
    for (let column = -5; column <= 5; column++) {
      const x = cx + (column + (row % 2 === 0 ? 0 : 0.5)) * side;
      lines += `M${x} ${y}l${-side / 2} ${high}M${x} ${y}l${side / 2} ${high}`;
      knots += `M${x - 2.5} ${y}a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0`;
    }
  }
  let marks = '';
  for (let i = 0; i < 90; i++) {
    const [across, down] = [Math.cos((i * Math.PI) / 45), Math.sin((i * Math.PI) / 45)];
    const inner = radius - (i % 5 === 0 ? 18 : 12);
    marks += `M${(cx + across * inner).toFixed(1)} ${(cy + down * inner).toFixed(1)}L${(cx + across * (radius - 7)).toFixed(1)} ${(cy + down * (radius - 7)).toFixed(1)}`;
  }
  // Chance, but the same sky every day. No star stands among the words and figures: there it would pass for a decimal point.
  let state = 20261226;
  const any = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  let stars = '';
  for (let i = 0; i < 520; i++) {
    const [x, y, r] = [any() * 1080, any() * 1350, any() > 0.94 ? 1.8 : 0.6 + any() * 0.6];
    const free = y < 60 || y > 1290 || x < 60 || x > 1020 || (y < 185 && x > 340) || (y > 900 && y < 940);
    if (free && Math.hypot(x - cx, y - cy) > radius) stars += `M${(x - r).toFixed(1)} ${y.toFixed(1)}a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(2 * r).toFixed(2)} 0a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0-${(2 * r).toFixed(2)} 0`;
  }
  const ink = (opacity: number, stroke = 0) => (stroke ? `fill="none" stroke="var(--foreground)" stroke-opacity="${opacity}" stroke-width="${stroke}"` : `fill="var(--foreground)" fill-opacity="${opacity}"`);
  return `<svg class="sky" viewBox="0 0 1080 1350" preserveAspectRatio="xMaxYMin slice" aria-hidden="true"><defs><clipPath id="lens"><circle cx="${cx}" cy="${cy}" r="${radius}"/></clipPath></defs>
<path d="${stars}" ${ink(0.5)}/><g clip-path="url(#lens)"><path d="${lines}" ${ink(0.14, 1)}/><path d="${knots}" ${ink(0.3)}/></g><path d="${marks}" ${ink(0.4, 1.4)}/><circle cx="${cx}" cy="${cy}" r="${radius}" ${ink(0.45, 1.4)}/></svg>`;
}

function cover(report: DayReport, words: Words): string {
  const { t, change, date } = words;
  const { trades, result, won, averageWin, averageLoss, best, worst, from, until, midnight, mode } = report;
  const figure = (name: string, value: string, note = '') => `<div><dt>${name}</dt><dd>${value}${note && `<small>${plain(note)}</small>`}</dd></div>`;
  const about = (trade: ReportTrade) => nameOf(trade.symbol, words.lang);
  const figures = [
    figure(t('rep_finished'), String(trades.length)),
    figure(t('rep_won'), t('winnersValue', { a: won, b: trades.length }), `${Math.round((100 * won) / trades.length)}%`),
    ...(best && worst && trades.length > 1 ? [figure(t('rep_best'), change(best.share), about(best)), figure(t('rep_worst'), change(worst.share), about(worst))] : []),
    ...(averageWin !== null ? [figure(t('rep_averageWin'), change(averageWin))] : []),
    ...(averageLoss !== null ? [figure(t('rep_averageLoss'), change(averageLoss))] : []),
  ];
  return `<section class="cover">${sky()}
<div class="top"><div class="lockup" role="img" aria-label="MATS"></div><span class="badge${mode === 'paper' ? ' badge-practice' : ''}">${t(mode === 'paper' ? 'rep_practice' : 'rep_real')}</span></div>
<h1>${t(until < midnight ? 'rep_soFar' : 'rep_title')} <span class="date">${plain(date(from))}</span></h1>
<p class="result ${tone(Number(result.toFixed(4)))}">${change(result)}</p>
<p class="muted">${t('rep_ofAccount')}</p>
${trades.length > 0 ? `<figure>${[WIDE, NARROW].map((shape) => chartOf(report, words, shape)).join('')}</figure><dl class="figures">${figures.join('')}</dl>` : `<p class="none muted">${t('rep_none')}</p>`}
<div class="foot"><span>mats.trading</span><span>${zoneOf(from)}</span></div>
</section>`;
}

function card(trade: ReportTrade, day: string, words: Words): string {
  const { t, lang, change, price, time, lasted, shortDate } = words;
  const { symbol, side, share, entryPrice, exitPrice, leverage, openedAt, closedAt, why, review, closed } = trade;
  const name = nameOf(symbol, lang);
  const code = ticker(symbol);
  // A trade can have been opened days before.
  const opened = `${closedAt - openedAt > 86_400_000 || time(openedAt) > time(closedAt) ? `${shortDate(openedAt)} ` : ''}${time(openedAt)}`;
  const part = (title: string, text: string | undefined, most: number) => (text?.trim() ? `<section><h4>${title}</h4><p>${plain(shortened(text, most))}</p></section>` : '');
  return `<tr><td><article class="trade" data-day="${day}">
<header><h3>${plain(name)}${code === name ? '' : ` <small>${plain(code)}</small>`}</h3><span class="share ${tone(Number(share.toFixed(4)))}">${change(share)}</span></header>
<p class="facts">${t(side === 'buy' ? 'rep_rise' : 'rep_fall')} · ${price(entryPrice)} → ${price(exitPrice)} · ${t('rep_leverage', { n: leverage })}<br>${opened} – ${time(closedAt)} · ${lasted(closedAt - openedAt)} · ${t(endOf(closed, share))}</p>
${part(t('rep_why'), why, 320)}${part(t('rep_review'), review, 260)}
</article></td></tr>`;
}

/** Sentences one after the other. A Chinese or Japanese full stop brings its own space. */
const together = (...all: Array<string | false>) => all.filter(Boolean).join(' ').replaceAll('。 ', '。');

export function pageOf(report: DayReport, lang: Lang, look: Look): string {
  const words = wordsIn(lang);
  const { t, date } = words;
  const { trades, mode, from, day, stillOpen } = report;
  const last = `<div class="last-words"><p>${stillOpen > 0 ? `${t('rep_stillOpen', { n: stillOpen })}</p><p>` : ''}${together(t('rep_basis'), mode === 'paper' && t('rep_basisPractice'))}</p><p>${together(t('rep_risk'), t('rep_made'))}</p>
<div class="codes">${CODES.map((c) => `<a href="${c.address}"><svg viewBox="0 0 ${c.size} ${c.size}" role="img" aria-label="${c.address}"><path d="${c.path}"/></svg>${c.name}</a>`).join('')}</div></div>`;
  return `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MATS ${day}</title><style>${styleOf(look, lang)}</style></head>
<body>
${cover(report, words)}
<table class="trades">
<thead><tr><th><div class="running"><h2>${t(trades.length > 0 ? 'rep_every' : 'rep_about')}</h2><span>${plain(date(from))} · ${t(mode === 'paper' ? 'rep_practice' : 'rep_real')}</span></div></th></tr></thead>
<tfoot><tr><td><div class="space"></div></td></tr></tfoot>
<tbody>${trades.map((trade) => card(trade, day, words)).join('\n')}
<tr><td>${last}</td></tr></tbody>
</table>
</body>
</html>
`;
}
