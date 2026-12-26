// ─── The report as a PDF and a picture ───
// Printed by a browser that is on this computer anyway: started without a
// window, with an empty profile of its own, and it opens nothing but our file.

import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { envForOthers } from '../config/child-env.ts';
import { createLogger } from '../observability/logger.ts';
import { AsyncMutex } from '../utils/concurrency.ts';

const log = createLogger({ phase: 'report' });

const PATIENCE_MS = 45_000;

const MAC = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`);
const WINDOWS = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'];
const LINUX = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];

/** A browser that can print without a window; null when there is none. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform = process.platform, exists: (path: string) => boolean = existsSync): string | null {
  const wanted = env['MATS_BROWSER']?.trim();
  if (wanted) return exists(wanted) ? wanted : null;
  const places =
    platform === 'darwin'
      ? [...MAC, ...MAC.map((path) => join(homedir(), path))]
      : platform === 'win32'
        ? ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].flatMap((name) => (env[name] ? WINDOWS.map((path) => `${env[name]}\\${path}`) : []))
        : (env['PATH'] ?? '').split(delimiter).flatMap((folder) => LINUX.map((name) => join(folder, name)));
  return places.find((path) => exists(path)) ?? null;
}

const FLAGS = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--hide-scrollbars', '--mute-audio'];

/** A browser is heavy: one after the other. */
const press = new AsyncMutex();

/** All pages as a PDF, or the first page as a picture. Null when no browser could do it. */
export const print = (html: string, as: 'pdf' | 'png'): Promise<Buffer | null> => press.runExclusive(() => printNow(html, as));

async function printNow(html: string, as: 'pdf' | 'png'): Promise<Buffer | null> {
  const browser = findBrowser();
  if (!browser) return null;
  const folder = mkdtempSync(join(tmpdir(), 'mats-report-'));
  const page = join(folder, 'report.html');
  const file = join(folder, `report.${as}`);
  writeFileSync(page, html);
  const wish = as === 'pdf' ? ['--no-pdf-header-footer', `--print-to-pdf=${file}`] : ['--window-size=1080,1350', `--screenshot=${file}`];
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(browser, [...FLAGS, `--user-data-dir=${join(folder, 'profile')}`, ...wish, pathToFileURL(page).href], { timeout: PATIENCE_MS, env: envForOthers() }, (err) => (err ? reject(err) : resolve()));
    });
    return readFileSync(file);
  } catch (err) {
    log.warn(`The report could not be printed: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    return null;
  } finally {
    // The browser may still be putting its profile away.
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
