// What the scripts beside this file share.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as util from 'node:util';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const say = (text = '') => console.log(text);

export function stop(...lines) {
  say();
  for (const line of lines) say(`  ${line}`);
  say();
  process.exit(1);
}

/** From the environment, or from the file `.env`. */
function setting(name) {
  const file = process.env.MATS_ENV_FILE || join(ROOT, '.env');
  // A Node.js that is too old for MATS does not have parseEnv; start.mjs still has to be able to say so.
  const written = existsSync(file) ? util.parseEnv?.(readFileSync(file, 'utf-8'))[name] : undefined;
  return (process.env[name] || written)?.trim();
}

export const port = () => setting('API_PORT') || '3456';

/** Where MATS keeps trades, settings and everything it has learnt. */
export const dataFolder = () => resolve(ROOT, setting('MATS_DATA_DIR') || 'data');

/** Where this computer finds MATS: src/server.ts has to come to the same answer. */
export function addressOfMats() {
  const host = setting('API_HOST');
  const here = !host || ['127.0.0.1', 'localhost', '::1', '0.0.0.0', '::'].includes(host);
  return `http://${here ? 'localhost' : host.includes(':') ? `[${host}]` : host}:${port()}`;
}

export async function isMats(address) {
  try {
    const reply = await fetch(`${address}/api/health`, { signal: AbortSignal.timeout(2_000) });
    return (await reply.json()).app === 'mats';
  } catch {
    return false;
  }
}

/** This folder has a history of its own: not one of a folder above it. */
export const isClone = () => existsSync(join(ROOT, '.git'));

/** And it is the history of MATS, not of something else into whose folder MATS was put. */
export const followsMats = () => isClone() && git('ls-files', '--error-unmatch', 'scripts/update.mjs') !== null;

/** A Mac without Apple's developer tools would open an installer nobody has asked for, so that is looked up first. */
export const hasGit = () => (process.platform !== 'darwin' || spawnSync('xcode-select', ['-p']).status === 0) && git('--version') !== null;

/** Who makes MATS's own commits (src/upgrade/workshop.ts). */
export const MATS_ITSELF = 'mats@localhost';

/** The answer of git without the last line break; null when it refused. */
export function git(...args) {
  const own = ['core.hooksPath=/dev/null', 'commit.gpgsign=false', 'user.name=MATS', `user.email=${MATS_ITSELF}`].flatMap((s) => ['-c', s]);
  const done = spawnSync('git', [...own, ...args], { cwd: ROOT, encoding: 'utf-8', env: { ...process.env, GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0' } });
  return done.status === 0 ? done.stdout.trimEnd() : null;
}

/** Changes the steps MATS has written down about its upgrades. `change` gets each one and returns true when it has changed it. */
export function changeUpgrades(change) {
  const file = join(dataFolder(), 'evolution', 'upgrades.json');
  try {
    const book = JSON.parse(readFileSync(file, 'utf-8'));
    if (book.steps.filter(change).length > 0) writeFileSync(file, JSON.stringify(book, null, 2));
  } catch {
    /* There are none. */
  }
}
