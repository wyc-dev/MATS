// ─── The owner's own rules ───
// The owner writes in their own words, the Assistant turns them into rules
// (assistant.ts). What a program can check is checked here, before anybody is
// asked, and binds everybody. The rest stands in the questions to the Leader and
// the Doubter, who obey it before everything else.

import { existsSync, readFileSync } from 'node:fs';
import { normalizeSymbol } from '../data/symbols.ts';
import { createLogger } from '../observability/logger.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';
import type { Side } from './types.ts';

const log = createLogger({ phase: 'owner-rules' });

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
type Day = (typeof DAYS)[number];

/** Which new trades a rule is about. An empty field means: all of them. */
export interface Check {
  /** 'never': these trades are forbidden. 'only': all others are. */
  kind: 'never' | 'only';
  markets: string[];
  side: Side | null;
  days: Day[];
  /** From this time on, until this time: "22:30", "06:00". */
  from: string | null;
  to: string | null;
  /** The clock it is meant by: "Asia/Hong_Kong". */
  zone: string;
}

export interface OwnerRule {
  /** In the owner's language. */
  text: string;
  /** Null when only the team can judge it. */
  check: Check | null;
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()) : []);
const time = (x: unknown): string | null => (typeof x === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x) ? x : null);
function zoneOf(x: unknown): string | null {
  try {
    return typeof x === 'string' && x ? new Intl.DateTimeFormat('en-US', { timeZone: x }).resolvedOptions().timeZone : null;
  } catch {
    return null;
  }
}

/** What the Assistant wrote, or null when it is no rule a program could check. */
export function readCheck(raw: unknown, ownZone: string): Check | null {
  if (raw === null || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (c['kind'] !== 'never' && c['kind'] !== 'only') return null;
  const days = strings(c['days']).map((d) => d.toLowerCase().slice(0, 3));
  const [from, to] = [time(c['from']), time(c['to'])];
  // Half a condition would forbid the wrong thing: then the team has to judge it.
  if (days.some((d) => !DAYS.includes(d as Day)) || (from === null) !== (to === null) || (c['from'] && !from) || (c['to'] && !to)) return null;
  const zone = c['zone'] ? zoneOf(c['zone']) : ownZone;
  const side = c['side'] === 'buy' || c['side'] === 'sell' ? c['side'] : null;
  if (!zone || (c['side'] && !side)) return null;
  const check: Check = { kind: c['kind'], markets: strings(c['markets']), side, days: days as Day[], from, to, zone };
  // "Only" without saying what would forbid nothing, "never" without it everything.
  return check.kind === 'only' && !check.markets.length && !side && !days.length && !from ? null : check;
}

function clockIn(zone: string, now: number): { day: Day; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { day: parts['weekday']!.toLowerCase().slice(0, 3) as Day, time: `${parts['hour']}:${parts['minute']}` };
}

function isTime({ days, from, to, zone }: Check, now: number): boolean {
  const clock = clockIn(zone, now);
  const hour = from === null || to === null || (from <= to ? clock.time >= from && clock.time < to : clock.time >= from || clock.time < to);
  if (days.length === 0) return hour;
  // The hours after midnight belong to the evening before.
  const night = from !== null && to !== null && from > to && clock.time < to;
  const day = night ? DAYS[(DAYS.indexOf(clock.day) + 6) % 7]! : clock.day;
  return hour && days.includes(day);
}

const nameOf = (symbol: string) => normalizeSymbol(symbol).replace(/^[a-z]+:/i, '').toLowerCase();

/** The rule that forbids to open this now; null when none does. */
export function forbiddenByOwner(rules: readonly OwnerRule[], symbol: string, side: Side, now: number): OwnerRule | null {
  const breaks = ({ check }: OwnerRule): boolean => {
    if (!check) return false;
    const here = check.markets.length === 0 || check.markets.some((m) => nameOf(m) === nameOf(symbol));
    const sameSide = check.side === null || check.side === side;
    if (check.kind === 'never') return here && sameSide && isTime(check, now);
    // "Only bitcoin" speaks about the other markets; "bitcoin: only buy" about bitcoin alone.
    const how = check.side !== null || check.days.length > 0 || check.from !== null;
    if (!how) return !here;
    return here && !(sameSide && isTime(check, now));
  };
  return rules.find(breaks) ?? null;
}

export const rulesText = (rules: readonly OwnerRule[]): string => rules.map((r) => `- ${r.text}`).join('\n');

interface Saved {
  /** The rules as text, one per line: earlier versions kept nothing else. */
  prompt?: unknown;
  sideGuide?: unknown;
  rules?: unknown;
}

export class OwnerRules {
  private readonly file: string;
  private rules: OwnerRule[] = [];
  /** What the Assistant answered last. */
  private words = '';

  constructor(file: string) {
    this.file = file;
    if (!existsSync(file)) return;
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as Saved;
      this.words = typeof saved.sideGuide === 'string' ? saved.sideGuide : '';
      this.rules = Array.isArray(saved.rules)
        ? (saved.rules as Array<Partial<OwnerRule>>).flatMap((r) => (typeof r?.text === 'string' && r.text ? [{ text: r.text, check: readCheck(r.check, 'UTC') }] : []))
        : String(saved.prompt ?? '')
            .split('\n')
            .flatMap((line) => (/^\s*-\s*\S/.test(line) ? [{ text: line.replace(/^\s*-\s*/, '').trim(), check: null }] : []));
    } catch (err) {
      log.warn(`The owner's rules could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  get(): readonly OwnerRule[] {
    return this.rules;
  }

  lastWords(): string {
    return this.words;
  }

  set(rules: OwnerRule[], words: string): void {
    this.rules = rules;
    this.words = words;
    atomicWriteFileSafe(this.file, JSON.stringify({ prompt: rulesText(rules), sideGuide: words, rules, savedAt: Date.now() }, null, 2));
  }
}
