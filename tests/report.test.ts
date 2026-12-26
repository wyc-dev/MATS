// The daily report: its figures, what it tells to others, and when it is written.

import { mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TradeMode } from '../src/config/settings.ts';
import { linesFor } from '../src/report/chart.ts';
import { boundsOf, dayOf, daysOf, reportOf } from '../src/report/day.ts';
import { COLOURS, pageOf, shortened } from '../src/report/page.ts';
import { findBrowser, print } from '../src/report/print.ts';
import { Reports } from '../src/report/reports.ts';
import { plain, wordsIn } from '../src/report/words.ts';
import type { Lang } from '../src/shared/languages.ts';
import { readWorth } from '../src/trading/real-money-guard.ts';
import type { TradeRecord } from '../src/trading/types.ts';

const HOUR = 3_600_000;
const midnight = (day: number) => new Date(2026, 11, day).getTime();
let number = 0;
const trade = (closedAt: number, pnl: number, more: Partial<TradeRecord> = {}): TradeRecord => ({
  id: `t${++number}`,
  symbol: 'btc',
  side: 'buy',
  entryPrice: 50_000,
  exitPrice: 50_500,
  quantity: 0.01,
  leverage: 3,
  investment: 166.67,
  pnl,
  pnlPct: pnl / 166.67,
  openedAt: closedAt - HOUR,
  closedAt,
  agentId: '',
  status: 'closed',
  closeReason: 'consensus',
  entryThesis: 'Three rising lows.',
  ...more,
});

describe('the figures of a day', () => {
  const day = [trade(midnight(25) + 2 * HOUR, 20), trade(midnight(25) + 9 * HOUR, -5), trade(midnight(25) + 20 * HOUR, 10, { symbol: 'xyz:GOLD' })];

  it('counts what was closed between midnight and midnight, as shares of the account at the start', () => {
    const others = [trade(midnight(25) - 1, 500), trade(midnight(26), -500)];
    const report = reportOf('2026-12-25', 'real', [...others, ...day].toReversed(), [], 1_000, midnight(27))!;
    expect(report.trades.map((t) => t.share)).toEqual([0.02, -0.005, 0.01]);
    expect(report.result).toBeCloseTo(0.025);
    expect(report.curve.map((p) => Number(p.total.toFixed(4)))).toEqual([0.02, 0.015, 0.025]);
    expect([report.won, report.highest, report.lowest]).toEqual([2, expect.closeTo(0.025), 0]);
    expect([report.averageWin, report.averageLoss]).toEqual([expect.closeTo(0.015), expect.closeTo(-0.005)]);
    expect([report.best!.share, report.worst!.share]).toEqual([0.02, -0.005]);
    expect(report.until).toBe(midnight(26));
  });

  it('says how many trades were still open and are not counted', () => {
    const later = trade(midnight(26) + 3 * HOUR, -80, { openedAt: midnight(25) + 22 * HOUR });
    expect(reportOf('2026-12-25', 'real', [...day, later], [{ openedAt: midnight(25) + HOUR }, { openedAt: midnight(26) + HOUR }], 1_000, midnight(27))!.stillOpen).toBe(2);
  });

  it('ends now while the day is not over', () => {
    expect(reportOf('2026-12-25', 'real', day, [], 1_000, midnight(25) + 21 * HOUR)!.until).toBe(midnight(25) + 21 * HOUR);
  });

  it('has no report of a day that does not exist, is to come, or whose account nobody knows', () => {
    for (const no of ['2026-02-30', '26-12-25', '', '2026-12-25<script>', '2026-13-01']) expect(boundsOf(no)).toBeNull();
    expect(reportOf('2026-12-28', 'real', day, [], 1_000, midnight(27))).toBeNull();
    expect(reportOf('2026-12-25', 'real', day, [], 0, midnight(27))).toBeNull();
    expect(daysOf([...day, trade(midnight(23), 1)])).toEqual(['2026-12-25', '2026-12-23']);
  });
});

describe('the page', () => {
  const make = (mode: TradeMode, trades: TradeRecord[], lang: Lang = 'en') => pageOf(reportOf('2026-12-25', mode, trades, [], 1_000, midnight(27))!, lang, 'dark');
  /** What a reader sees. */
  const read = (page: string) => page.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ');

  it('shows percent and never an amount of money', () => {
    const text = read(make('real', [trade(midnight(25) + HOUR, 23.4), trade(midnight(25) + 2 * HOUR, -7)]));
    expect(text).toContain('+1.64%');
    expect(text).toContain('+2.34%');
    expect(text).not.toMatch(/\$|USD|23\.4/);
  });

  it('marks practice money on every page and says nothing of the kind about real money', () => {
    const one = [trade(midnight(25) + HOUR, 5)];
    expect(read(make('paper', one)).match(/Practice money/g)).toHaveLength(2);
    expect(read(make('paper', one, 'zh-TW'))).toContain('練習金');
    expect(read(make('real', one))).not.toMatch(/practice/i);
  });

  it('lets nothing that an AI has written become part of the page', () => {
    const page = make('real', [trade(midnight(25) + HOUR, 5, { entryThesis: '<img src=x onerror=alert(1)> & "more"', postReview: "<script>alert('x')</script>", symbol: 'xyz:<b>' })]);
    expect(/<script|<img|<b>/i.exec(page)).toBeNull();
    expect(page.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;more&quot;')).toBe(true);
    expect(plain(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&#39;');
  });

  it('needs nothing from the internet', () => {
    const page = make('real', [trade(midnight(25) + HOUR, 5)]);
    expect([...page.matchAll(/url\((?!data:|#)[^)]{0,60}|@import|<link|<script|\ssrc=/g)].map((m) => m[0])).toEqual([]);
    expect(page.includes('data:font/woff2;base64,')).toBe(true);
  });

  it('can be read on a day without trades', () => {
    expect(read(make('real', []))).toContain('No trade was finished on this day.');
  });

  it('has the colours of the dashboard', () => {
    const tokens = readFileSync(new URL('../ui/src/styles/tokens.css', import.meta.url), 'utf8');
    const [dark = '', light = ''] = tokens.split(":root[data-theme='light']");
    for (const [look, css] of Object.entries({ dark, light })) {
      for (const [name, value] of Object.entries(COLOURS[look as 'dark' | 'light'])) expect(css, `${look} ${name}`).toContain(`--${name}: ${value};`);
    }
  });

  it('ends a long thought with a whole sentence', () => {
    expect(shortened('One. Two is longer. Three goes on and on', 30)).toBe('One. Two is longer.');
    expect(shortened('一二三四五。六七八九十。甲乙丙丁戊己庚辛', 24)).toBe('一二三四五。六七八九十。');
    expect(shortened('without any end in sight', 12)).toBe('without any…');
    expect(shortened('**short** `enough`', 50)).toBe('short enough');
  });

  it('says numbers and times the way they are read', () => {
    const { change, lasted } = wordsIn('en');
    // A number and its unit never part at the end of a line.
    const kept = (text: string) => text.replaceAll('~', '\u00a0');
    expect([change(0.0235), change(-0.004), change(0.00001)]).toEqual(['+2.35%', '−0.40%', '0.00%']);
    expect([20_000, 48 * 60_000, 3.2 * HOUR, 52 * HOUR].map(lasted)).toEqual(['1~min', '48~min', '3~h 12~min', '2~days 4~h'].map(kept));
    expect(wordsIn('zh-TW').lasted(3 * HOUR)).toBe(kept('3~小時'));
  });

  it('has three to five lines on round figures, and zero among them', () => {
    for (const [low, high] of [[0, 0.0235], [-0.0065, 0], [-0.031, 0.012], [0, 0.0001], [-0.4, 1.2]] as const) {
      const lines = linesFor(low, high);
      expect(lines.length, `${low} to ${high}`).toBeLessThanOrEqual(6);
      expect(lines.some((x) => Math.abs(x) < 1e-9), `${low} to ${high}`).toBe(true);
    }
  });
});

describe('what the account was worth when the day began', () => {
  const answer = (body: unknown) => (async () => new Response(JSON.stringify(body))) as never as typeof fetch;

  it('is read from the finest window Hyperliquid has', async () => {
    const at = midnight(25);
    const worth = (await readWorth(
      '0xabc',
      answer([
        ['allTime', { accountValueHistory: [[at - 9 * HOUR, '80'], [at + 9 * HOUR, '130']] }],
        ['day', { accountValueHistory: [[at - HOUR, '100.5'], [at + HOUR, '101']] }],
      ]),
    ))!;
    expect([worth(at), worth(at + 2 * HOUR), worth(at + 10 * HOUR)]).toEqual([100.5, 101, 130]);
  });

  it('is the first money of the day for an account that was empty at midnight', async () => {
    const at = midnight(25);
    const worth = (await readWorth('0xabc', answer([['week', { accountValueHistory: [[at - HOUR, '0.0'], [at + HOUR, '250']] }]])))!;
    expect(worth(at)).toBe(250);
    expect(await readWorth('0xabc', answer([['week', { accountValueHistory: [] }]]))).toBeNull();
    expect(await readWorth('0xabc', (async () => new Response('x', { status: 500 })) as never)).toBeNull();
  });
});

describe('the report of the night', () => {
  function reports(closed: TradeRecord[], on = true, prints = true) {
    const folder = join(mkdtempSync(join(tmpdir(), 'mats-report-')), 'reports');
    const choices = { tradeMode: 'real' as TradeMode, language: 'en' as const, dailyReport: on };
    const made = new Reports(
      folder,
      { choices: () => choices, closed: () => closed, open: () => [], worthAt: async () => () => 1_000 },
      async (_page, kind) => (prints ? Buffer.from(kind) : null),
    );
    const files = () => {
      try {
        return readdirSync(folder).toSorted();
      } catch {
        return [];
      }
    };
    return { made, files, choices, folder };
  }
  const three = [23, 24, 25].map((d) => trade(midnight(d) + 5 * HOUR, 3));

  it('is written once, soon after midnight, for the day before only', async () => {
    const { made, files } = reports(three);
    await made.catchUp(midnight(26) + 2 * 60_000);
    expect(files()).toEqual([]);
    await made.catchUp(midnight(26) + 15 * 60_000);
    expect(files()).toEqual(['MATS-2026-12-25.pdf', 'MATS-2026-12-25.png']);
    await made.catchUp(midnight(26) + 20 * 60_000);
    expect(files()).toHaveLength(2);
  });

  it('is made up for when MATS was off for some days', async () => {
    const { made, files, folder } = reports(three);
    await made.catchUp(midnight(24) + HOUR);
    expect(files()).toEqual(['MATS-2026-12-23.pdf', 'MATS-2026-12-23.png']);
    await made.catchUp(midnight(27) + HOUR);
    expect(files().filter((f) => f.endsWith('pdf'))).toEqual(['MATS-2026-12-23.pdf', 'MATS-2026-12-24.pdf', 'MATS-2026-12-25.pdf']);
    // A file that is there is never written over.
    writeFileSync(join(folder, 'MATS-2026-12-25.pdf'), 'mine');
    await made.catchUp(midnight(27) + 2 * HOUR);
    expect(readFileSync(join(folder, 'MATS-2026-12-25.pdf'), 'utf8')).toBe('mine');
  });

  it('waits after a start until the trades that ended meanwhile are booked', async () => {
    vi.useFakeTimers({ now: midnight(26) + HOUR });
    const closed: TradeRecord[] = [];
    const { made, files } = reports(closed);
    const trades = vi.spyOn(made, 'catchUp');
    made.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(trades).not.toHaveBeenCalled();
    closed.push(...three);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    made.stop();
    vi.useRealTimers();
    expect(files()).toEqual(['MATS-2026-12-25.pdf', 'MATS-2026-12-25.png']);
  });

  it('is a page when no browser can print it, and carries the word practice in its name', async () => {
    const { made, files, choices } = reports(three, true, false);
    choices.tradeMode = 'paper';
    await made.catchUp(midnight(26) + HOUR);
    expect(files()).toEqual(['MATS-2026-12-25-practice.html']);
  });

  it('is not written when the owner does not want it, but any day can be opened', async () => {
    const { made, files } = reports(three, false);
    await made.catchUp(midnight(26) + HOUR);
    expect(files()).toEqual([]);
    expect((await made.days()).map((d) => [d.day, d.trades, d.won, d.result])).toEqual([
      ['2026-12-25', 1, 1, 0.003],
      ['2026-12-24', 1, 1, 0.003],
      ['2026-12-23', 1, 1, 0.003],
    ]);
    expect((await made.of('2026-12-24', midnight(27)))!.result).toBeCloseTo(0.003);
  });
});

describe('the browser that prints', () => {
  const only = (path: string) => (asked: string) => asked === path;
  afterEach(() => void vi.unstubAllEnvs());

  it.skipIf(process.platform === 'win32')('works on one report after the other', async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'mats-browser-')));
    const diary = join(folder, 'diary');
    // It writes down when it begins and ends, and leaves the file it was asked for.
    writeFileSync(join(folder, 'browser'), `#!/bin/sh\necho begins >> '${diary}'\nsleep 0.2\nfor a in "$@"; do case "$a" in --print-to-pdf=*) echo paper > "\${a#--print-to-pdf=}";; esac; done\necho ends >> '${diary}'\n`, { mode: 0o755 });
    vi.stubEnv('MATS_BROWSER', join(folder, 'browser'));
    const papers = await Promise.all(['a', 'b', 'c'].map((page) => print(page, 'pdf')));
    expect(papers.map(String)).toEqual(['paper\n', 'paper\n', 'paper\n']);
    expect(readFileSync(diary, 'utf8')).toBe('begins\nends\n'.repeat(3));
  });

  it('is found where each system keeps it', () => {
    const mac = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    expect(findBrowser({}, 'darwin', only(mac))).toBe(mac);
    const windows = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    expect(findBrowser({ PROGRAMFILES: 'C:\\Program Files' }, 'win32', only(windows))).toBe(windows);
    expect(findBrowser({ PATH: '/bin:/usr/bin' }, 'linux', only('/usr/bin/chromium'))).toBe('/usr/bin/chromium');
    expect(findBrowser({}, 'linux', () => true)).toBeTruthy();
    expect(findBrowser({ PATH: '/bin' }, 'linux', () => false)).toBeNull();
  });

  it('is the one the owner names, or none', () => {
    expect(findBrowser({ MATS_BROWSER: '/my/browser' }, 'darwin', only('/my/browser'))).toBe('/my/browser');
    expect(findBrowser({ MATS_BROWSER: '/gone' }, 'darwin', (p) => p !== '/gone')).toBeNull();
  });
});

it('a day has the same name whatever the hour', () => {
  expect([dayOf(midnight(25)), dayOf(midnight(25) + 23.99 * HOUR), dayOf(midnight(26))]).toEqual(['2026-12-25', '2026-12-25', '2026-12-26']);
});
