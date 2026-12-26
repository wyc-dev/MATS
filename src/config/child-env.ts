// ─── What another program gets to see ───
// MATS starts the AI programs of others, and their installers. They inherit the
// environment, and with it every key from `.env`, unless the keys are taken out.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Every key, token and account of the user that MATS knows. A test compares this list with the source code.
 * Some names belong to earlier versions: they may still stand in the owner's `.env`.
 */
export const PRIVATE_SETTINGS: readonly string[] = [
  'HYPERLIQUID_PRIVATE_KEY',
  'HYPERLIQUID_WALLET_ADDRESS',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'OLLAMA_API_KEY',
  'MASSIVE_API_KEY',
  'BINANCE_API_KEY',
  'BINANCE_SECRET_KEY',
  'SUPABASE_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_USER_ID',
  'TELEGRAM_BOT_API',
  'TELEGRAM_CHAT_ID',
  'MATS_API_TOKEN',
];

export function envForOthers(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !PRIVATE_SETTINGS.includes(name)));
}

/**
 * An empty folder for the AI programs. They look around where they are started: in the folder of MATS they would
 * find `.env`, and read pages of instructions that are not meant for them.
 */
export function folderForOthers(parent: string = os.tmpdir()): string {
  const me = process.getuid?.();
  const dir = path.join(parent, `mats-ai-${me ?? 'user'}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // On a shared computer somebody else may have made it first, and put something in it.
  const about = fs.lstatSync(dir);
  const mine = about.isDirectory() && (me === undefined || (about.uid === me && (about.mode & 0o022) === 0));
  return mine ? dir : fs.mkdtempSync(`${dir}-`);
}
