// ─── The daily reports ───
// Any day can be opened as a report. With "Daily report" switched on, MATS also
// saves the day before, soon after midnight, in data/reports: as a PDF with a
// picture of its first page, or as a page when no browser can print it.

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TradeMode } from '../config/settings.ts';
import { createLogger } from '../observability/logger.ts';
import type { Lang } from '../shared/languages.ts';
import type { Position, TradeRecord } from '../trading/types.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';
import { boundsOf, dayOf, daysOf, reportOf, type DayReport } from './day.ts';
import { pageOf, type Look } from './page.ts';
import { print } from './print.ts';

const log = createLogger({ phase: 'report' });

const CHECK_EVERY_MS = 5 * 60_000;
/** The last trades of the day still get their review. */
const AFTER_MIDNIGHT_MS = 10 * 60_000;
/** After a few days without MATS. */
const MOST_MADE_UP = 7;
const DAYS_LISTED = 90;

interface ReportSources {
  choices(): { tradeMode: TradeMode; language: Lang; dailyReport: boolean };
  closed(mode: TradeMode): readonly TradeRecord[];
  open(mode: TradeMode): readonly Position[];
  /** What the account was worth at a moment, in dollars; null when that is not known. */
  worthAt(mode: TradeMode): Promise<(at: number) => number | null>;
}

export interface ListedDay {
  day: string;
  trades: number;
  won: number;
  /** Null when it is not known what the account was worth. */
  result: number | null;
}

export type ReportKind = 'html' | 'pdf' | 'png';

export class Reports {
  private readonly folder: string;
  private readonly sources: ReportSources;
  private readonly printed: typeof print;
  private timer: NodeJS.Timeout | null = null;
  private working = false;

  constructor(folder: string, sources: ReportSources, printed: typeof print = print) {
    this.folder = folder;
    this.sources = sources;
    this.printed = printed;
  }

  /** Not at once: trades that ended while MATS was off are booked in its first round. */
  start(): void {
    this.timer = setInterval(() => void this.catchUp(), CHECK_EVERY_MS).unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async days(): Promise<ListedDay[]> {
    const { tradeMode: mode } = this.sources.choices();
    const closed = this.sources.closed(mode);
    const worth = await this.sources.worthAt(mode);
    return daysOf(closed)
      .slice(0, DAYS_LISTED)
      .map((day) => {
        const { from, midnight } = boundsOf(day)!;
        const trades = closed.filter((t) => t.closedAt >= from && t.closedAt < midnight);
        const start = worth(from);
        return { day, trades: trades.length, won: trades.filter((t) => t.pnl > 0).length, result: start && start > 0 ? trades.reduce((sum, t) => sum + t.pnl, 0) / start : null };
      });
  }

  /** Null for a day that does not exist, is still to come, or when nobody knows what the account was worth. */
  async of(day: string, now = Date.now()): Promise<DayReport | null> {
    const { tradeMode: mode } = this.sources.choices();
    const bounds = boundsOf(day);
    if (!bounds) return null;
    const start = (await this.sources.worthAt(mode))(bounds.from);
    return start === null ? null : reportOf(day, mode, this.sources.closed(mode), this.sources.open(mode), start, now);
  }

  nameOf({ day, mode }: Pick<DayReport, 'day' | 'mode'>, kind: ReportKind): string {
    return `MATS-${day}${mode === 'paper' ? '-practice' : ''}.${kind}`;
  }

  /** Null when it cannot be printed on this computer. */
  async file(report: DayReport, kind: ReportKind, language: Lang, look: Look): Promise<string | Buffer | null> {
    const page = pageOf(report, language, look);
    return kind === 'html' ? page : this.printed(page, kind);
  }

  /** Saves the days that are over and have no report yet. */
  async catchUp(now = Date.now()): Promise<void> {
    const { tradeMode: mode, language, dailyReport } = this.sources.choices();
    if (!dailyReport || this.working) return;
    const today = dayOf(now);
    const yesterday = dayOf(boundsOf(today)!.from - 1);
    this.working = true;
    try {
      const saved = existsSync(this.folder) ? readdirSync(this.folder) : [];
      const isSaved = (day: string) => (['pdf', 'html'] as const).some((kind) => saved.includes(this.nameOf({ day, mode }, kind)));
      const days = daysOf(this.sources.closed(mode)).filter((day) => day < today);
      const last = days.find(isSaved);
      // Switched on for the first time: only the day before, not the whole past.
      const missing = days.filter((day) => (last ? day > last : day === yesterday) && !isSaved(day)).slice(0, MOST_MADE_UP);
      for (const day of missing.toReversed()) {
        if (day === yesterday && now - boundsOf(today)!.from < AFTER_MIDNIGHT_MS) continue;
        const report = await this.of(day, now);
        if (!report) continue;
        mkdirSync(this.folder, { recursive: true });
        const pdf = await this.file(report, 'pdf', language, 'dark');
        const picture = pdf && (await this.file(report, 'png', language, 'dark'));
        if (picture) atomicWriteFileSafe(join(this.folder, this.nameOf(report, 'png')), picture);
        const kind = pdf ? 'pdf' : 'html';
        atomicWriteFileSafe(join(this.folder, this.nameOf(report, kind)), pdf ?? (await this.file(report, 'html', language, 'dark'))!);
        log.info(`The report of ${day} is ready: ${join(this.folder, this.nameOf(report, kind))}`);
      }
    } catch (err) {
      log.warn(`The daily report could not be written: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.working = false;
    }
  }
}
