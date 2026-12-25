// ─── Saving a setting to .env ───
// One place that writes `.env`, so every value is checked the same way and the
// file stays readable by its owner only.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';

const KEY_RE = /^[A-Z][A-Z0-9_]*$/;
/** Characters that dotenv reads as they are, without quotes. */
const PLAIN_VALUE_RE = /^[\w./:@%+=,~-]*$/;

/** Why a value cannot be written to `.env`, or null when it can. */
export function envValueProblem(value: string): string | null {
  if (/[\r\n]/.test(value)) return 'must be one line';
  if (value.trimStart().startsWith('!')) return 'must not start with "!"';
  if (value.includes("'")) return "must not contain the character '";
  if (value.length > 4_096) return 'is too long';
  return null;
}

/** MATS_ENV_FILE lets the tests, and a second copy of MATS, stay away from the owner's `.env`. */
export function envFilePath(): string {
  return process.env['MATS_ENV_FILE']?.trim() || join(process.cwd(), '.env');
}

/** A Supabase key opens one project. With another address the old key goes, and is never sent there. */
export function withKeyOfItsAddress(values: Readonly<Record<string, string>>): Record<string, string> {
  const next = { ...values };
  const before = process.env['SUPABASE_URL'];
  const host = (url: string) => (URL.canParse(url) ? new URL(url).host : '');
  if (before && next['SUPABASE_URL'] !== undefined && host(next['SUPABASE_URL']) !== host(before)) next['SUPABASE_SERVICE_ROLE_KEY'] ??= '';
  return next;
}

/** Write settings to `.env` in one step and use them at once. An empty value clears the setting. */
export function saveEnvValues(
  values: Readonly<Record<string, string>>,
  filePath: string = envFilePath(),
): void {
  const entries = Object.entries(values).map(([key, raw]) => {
    if (!KEY_RE.test(key)) throw new Error(`Invalid setting name: ${key}`);
    const value = raw.trim();
    const problem = envValueProblem(value);
    if (problem) throw new Error(`${key} ${problem}`);
    return [key, value] as const;
  });

  let text = existsSync(filePath) ? readFileSync(filePath, 'utf-8') : '';
  for (const [key, value] of entries) {
    const line = `${key}=${PLAIN_VALUE_RE.test(value) ? value : `'${value}'`}`;
    const existing = new RegExp(`^${key}=.*$`, 'm');
    // A function as the replacement: "$" in a value must stay a "$".
    if (existing.test(text)) text = text.replace(existing, () => line);
    else text += `${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`;
  }
  atomicWriteFileSafe(filePath, text, { mode: 0o600 });

  for (const [key, value] of entries) process.env[key] = value;
}
