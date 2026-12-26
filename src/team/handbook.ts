// ─── The page every agent reads ───
// TEAM.md tells who does what. It is written for people and read by the
// program: the rules of the desk, one card for each of the nine, and how each of
// them works. What may never be changed by a text stands in the code instead:
// the form of the answers (instructions.ts) and what binds the leader (rules.ts).

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../observability/logger.ts';

const log = createLogger({ phase: 'team' });

export const ROLES = [
  'market_agent',
  'fractal_momentum_sentinel',
  'onchain_whisperer',
  'rbc_sentiment_analyst',
  'news_reporter',
  'independent_risk_auditor',
  'meta_agent',
  'skeptics',
  'terminal_agent',
] as const;
export type Role = (typeof ROLES)[number];

interface Card {
  role: Role;
  name: string;
  job: string;
  reads: string;
  handsTo: string;
  never: string;
  measuredBy: string;
  /** The rules of its craft. */
  how: string;
}

export interface Handbook {
  desk: string;
  view: string;
  cards: Record<Role, Card>;
}

const FIELDS = { job: 'Job', reads: 'Reads', handsTo: 'Hands to', never: 'Never', measuredBy: 'Measured by' } as const;

/** Throws and says what is missing, so that a damaged page is never used in part. */
export function readHandbook(text: string): Handbook {
  const sections = new Map(
    text
      .replace(/\r/g, '')
      .split(/^## /m)
      .slice(1)
      .map((s) => [s.slice(0, s.indexOf('\n')).trim(), s.slice(s.indexOf('\n') + 1).trim()] as const),
  );
  const section = (title: string) => {
    const found = sections.get(title);
    if (!found) throw new Error(`"## ${title}" is missing`);
    return found;
  };
  const cards = ROLES.map((role): [Role, Card] => {
    const entry = [...sections].find(([title]) => title.endsWith(`· \`${role}\``));
    if (!entry) throw new Error(`there is no section for ${role}`);
    const [title, body] = entry;
    const field = (label: string) => {
      const found = new RegExp(`^- \\*\\*${label}:\\*\\* (.+)$`, 'm').exec(body)?.[1]?.trim();
      if (!found) throw new Error(`${role} has no line "${label}"`);
      return found;
    };
    const card = Object.fromEntries(Object.entries(FIELDS).map(([key, label]) => [key, field(label)])) as Omit<Card, 'role' | 'name' | 'how'>;
    const how = body.replace(/^- \*\*[^*]+:\*\* .+$/gm, '').trim();
    return [role, { role, name: title.replace(/^\d+\.\s*/, '').replace(/\s*·.*$/, ''), ...card, how }];
  });
  return { desk: section('The desk'), view: section('A view'), cards: Object.fromEntries(cards) as Record<Role, Card> };
}

/** Read again when the page has changed. A page that cannot be used leaves the last good one in force. */
export function reader(file: string): () => Handbook {
  let known: { at: number; book: Handbook } | null = null;
  return () => {
    try {
      const at = statSync(file).mtimeMs;
      if (known?.at !== at) known = { at, book: readHandbook(readFileSync(file, 'utf8')) };
    } catch (err) {
      if (!known) throw new Error(`TEAM.md cannot be used: ${err instanceof Error ? err.message : String(err)}. "git checkout TEAM.md" brings it back.`);
      log.error(`TEAM.md cannot be used, the team works on by the last good one: ${err instanceof Error ? err.message : String(err)}`);
      known.at = 0;
    }
    return known.book;
  };
}

/** The page as it is now. It takes no other file: an upgrade may use it, and has no business with one. */
export const handbook = reader(fileURLToPath(new URL('../../TEAM.md', import.meta.url)));

/** One line for each of the nine. */
export const whoDoesWhat = (book: Handbook): string => ROLES.map((r) => book.cards[r]).map((c) => `- ${c.name}: ${c.job}. Hands to: ${c.handsTo}.`).join('\n');

/** Changes when anything changes that this agent works by. */
export function editionFor(book: Handbook, role: Role): string {
  return createHash('sha256').update([book.desk, book.view, JSON.stringify(book.cards[role])].join('\n')).digest('hex').slice(0, 10);
}
