// ─── The report as a page ───
// One file that needs nothing else: it can be opened, printed, sent to somebody
// or put on a social network. The first page (4:5) says everything on its own,
// the pages after it hold every trade with its reason and its review.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { closingWords } from '../shared/closings.ts';
import { nameOf, ticker, type Lang } from '../shared/names.ts';
import { chartOf, NARROW, WIDE } from './chart.ts';
import { CODES } from './codes.ts';
import type { DayReport, ReportTrade } from './day.ts';
import { plain, wordsIn, zoneOf, type Words } from './words.ts';

export type Look = 'dark' | 'light';

/** The colours of ui/src/styles/tokens.css. */
export const COLOURS: Record<Look, Record<string, string>> = {
  dark: {
    background: '#0e1719',
    foreground: '#e7efed',
    muted: '#94a5a6',
    accent: '#45c7a8',
    'accent-strong': '#68d7bb',
    'accent-soft': '#1c3935',
    success: '#67c8a9',
    warning: '#e2b568',
    destructive: '#f08078',
    edge: 'rgb(255 255 255 / 0.1)',
    hairline: 'rgb(255 255 255 / 0.07)',
    raised: 'rgb(255 255 255 / 0.05)',
  },
  light: {
    background: '#f5f7f7',
    foreground: '#162329',
    muted: '#56646b',
    accent: '#0a9f87',
    'accent-strong': '#087c6b',
    'accent-soft': '#dff1ec',
    success: '#147e67',
    warning: '#855509',
    destructive: '#b8423d',
    edge: 'rgb(22 35 41 / 0.1)',
    hairline: 'rgb(22 35 41 / 0.09)',
    raised: 'rgb(255 255 255 / 0.9)',
  },
};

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

const styleOf = (look: Look) => `
@font-face { font-family: Sora; src: url(${asset('sora-latin.woff2')}) format('woff2'); font-weight: 100 800; }
@page { size: 1080px 1350px; margin: 0; }
:root { color-scheme: ${look}; ${Object.entries(COLOURS[look]).map(([name, value]) => `--${name}: ${value};`).join(' ')} }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { background: var(--background); print-color-adjust: exact; -webkit-print-color-adjust: exact; -webkit-text-size-adjust: 100%; }
body { width: 1080px; margin: 0 auto; color: var(--foreground); font: 400 26px/1.55 Sora, 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', system-ui, sans-serif; font-variant-numeric: tabular-nums; }
.muted { color: var(--muted); }
.up { color: var(--success); } .down { color: var(--destructive); }
.lockup { width: 252px; height: 56px; background: var(--foreground); mask: url(${asset('mats-lockup.png')}) left center / auto 100% no-repeat; }
.badge { padding: 8px 20px; border-radius: 99px; background: var(--accent-soft); color: var(--accent-strong); font-size: 22px; font-weight: 600; white-space: nowrap; }
.badge-practice { background: color-mix(in srgb, var(--warning) 18%, transparent); color: var(--warning); }

.cover { position: relative; z-index: 0; display: flex; flex-direction: column; height: 1350px; padding: 72px; overflow: hidden; break-after: page;
  background: radial-gradient(760px 520px at 0 0, color-mix(in srgb, var(--accent) 13%, transparent), transparent 70%), radial-gradient(760px 620px at 100% 100%, color-mix(in srgb, var(--accent) 9%, transparent), transparent 70%); }
.net { position: absolute; z-index: -1; inset: 0; width: 100%; height: 760px; }
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 24px; }
h1 { margin-top: 64px; font-size: 30px; font-weight: 600; }
.date { color: var(--muted); font-weight: 400; }
.result { margin: 10px 0 2px -6px; font-size: 172px; font-weight: 600; line-height: 1.08; letter-spacing: -0.045em; }
.cover > figure { margin-top: 30px; }
.cover > .none { flex: 1; display: grid; place-content: center; font-size: 32px; }
.figures { display: grid; grid-template-columns: repeat(3, 1fr); gap: 26px 32px; margin-top: auto; padding-top: 32px; border-top: 1px solid var(--edge); }
.figures dt { color: var(--muted); font-size: 22px; }
.figures dd { font-size: 34px; font-weight: 600; line-height: 1.3; }
.figures small { display: block; overflow-wrap: anywhere; color: var(--muted); font-size: 22px; font-weight: 400; }
.foot { display: flex; justify-content: space-between; gap: 24px; margin-top: 36px; color: var(--muted); font-size: 22px; }

.chart { display: block; width: 100%; height: auto; font-family: Sora, system-ui, sans-serif; } .narrow { display: none; }
.chart .grid { stroke: var(--hairline); stroke-width: 1.5; } .chart .zero { stroke: var(--muted); stroke-opacity: 0.55; stroke-width: 1.5; }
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
.trade { margin-bottom: 22px; padding: 28px 36px; border: 1px solid var(--edge); border-radius: 24px; background: var(--raised); break-inside: avoid; }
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
.codes svg { width: 132px; height: 132px; padding: 12px; border-radius: 16px; background: #fff; fill: #0e1719; }

@media screen and (max-width: 1079px) {
  body { width: auto; font-size: 16px; }
  .cover { height: auto; padding: 24px 20px 32px; } .net { height: 480px; }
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

/** The triangle net of the page, brightest at the upper right. Drawn line by line: not every reader of PDFs repeats a pattern in its true size. */
function net(): string {
  const [side, high, columns, rows] = [84, 72.75, 13, 10];
  let lines = '';
  let knots = '';
  for (let row = 0; row <= rows; row++) {
    const y = row * high;
    const shift = row % 2 === 0 ? 0 : side / 2;
    lines += `M0 ${y}H${side * columns}`;
    for (let x = shift; x <= side * columns; x += side) {
      knots += `M${x - 3} ${y}a3 3 0 1 0 6 0a3 3 0 1 0-6 0`;
      if (row < rows) lines += `M${x} ${y}l${-side / 2} ${high}M${x} ${y}l${side / 2} ${high}`;
    }
  }
  return `<svg class="net" viewBox="0 0 1080 760" preserveAspectRatio="xMaxYMin slice" aria-hidden="true"><defs><radialGradient id="glow" gradientUnits="userSpaceOnUse" cx="1010" cy="40" r="820"><stop stop-color="var(--accent)" stop-opacity=".5"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></radialGradient></defs><path d="${lines}" fill="none" stroke="url(#glow)" stroke-opacity=".6" stroke-width="1.1"/><path d="${knots}" fill="url(#glow)"/></svg>`;
}

function cover(report: DayReport, words: Words): string {
  const { t, change, date } = words;
  const { trades, result, won, averageWin, averageLoss, best, worst, from, until, midnight, mode } = report;
  const figure = (name: string, value: string, note = '') => `<div><dt>${name}</dt><dd>${value}${note && `<small>${plain(note)}</small>`}</dd></div>`;
  const about = (trade: ReportTrade) => nameOf(trade.symbol, words.lang);
  const figures = [
    figure(t('finished'), String(trades.length)),
    figure(t('won'), t('wonOf', { a: won, b: trades.length }), `${Math.round((100 * won) / trades.length)}%`),
    ...(best && worst && trades.length > 1 ? [figure(t('best'), change(best.share), about(best)), figure(t('worst'), change(worst.share), about(worst))] : []),
    ...(averageWin !== null ? [figure(t('averageWin'), change(averageWin))] : []),
    ...(averageLoss !== null ? [figure(t('averageLoss'), change(averageLoss))] : []),
  ];
  return `<section class="cover">${net()}
<div class="top"><div class="lockup" role="img" aria-label="MATS"></div><span class="badge${mode === 'paper' ? ' badge-practice' : ''}">${t(mode === 'paper' ? 'practice' : 'real')}</span></div>
<h1>${t(until < midnight ? 'soFar' : 'title')} <span class="date">${plain(date(from))}</span></h1>
<p class="result ${tone(Number(result.toFixed(4)))}">${change(result)}</p>
<p class="muted">${t('ofAccount')}</p>
${trades.length > 0 ? `<figure>${[WIDE, NARROW].map((shape) => chartOf(report, words, shape)).join('')}</figure><dl class="figures">${figures.join('')}</dl>` : `<p class="none muted">${t('none')}</p>`}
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
<p class="facts">${t(side === 'buy' ? 'rise' : 'fall')} · ${price(entryPrice)} → ${price(exitPrice)} · ${t('leverage', { n: leverage })}<br>${opened} – ${time(closedAt)} · ${lasted(closedAt - openedAt)} · ${closingWords(closed, share, lang)}</p>
${part(t('why'), why, 320)}${part(t('review'), review, 260)}
</article></td></tr>`;
}

export function pageOf(report: DayReport, lang: Lang, look: Look): string {
  const words = wordsIn(lang);
  const { t, date } = words;
  const { trades, mode, from, day, stillOpen } = report;
  const last = `<div class="last-words"><p>${stillOpen > 0 ? `${t('stillOpen', { n: stillOpen })}</p><p>` : ''}${t('basis')}${mode === 'paper' ? `${lang === 'zh' ? '' : ' '}${t('basisPractice')}` : ''}</p><p>${t('risk')} ${t('made')}</p>
<div class="codes">${CODES.map((c) => `<a href="${c.address}"><svg viewBox="0 0 ${c.size} ${c.size}" role="img" aria-label="${c.address}"><path d="${c.path}"/></svg>${c.name}</a>`).join('')}</div></div>`;
  return `<!doctype html>
<html lang="${lang === 'zh' ? 'zh-Hant' : 'en'}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MATS ${day}</title><style>${styleOf(look)}</style></head>
<body>
${cover(report, words)}
<table class="trades">
<thead><tr><th><div class="running"><h2>${t(trades.length > 0 ? 'every' : 'about')}</h2><span>${plain(date(from))} · ${t(mode === 'paper' ? 'practice' : 'real')}</span></div></th></tr></thead>
<tfoot><tr><td><div class="space"></div></td></tr></tfoot>
<tbody>${trades.map((trade) => card(trade, day, words)).join('\n')}
<tr><td>${last}</td></tr></tbody>
</table>
</body>
</html>
`;
}
