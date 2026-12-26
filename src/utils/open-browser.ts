// ─── Safe Browser Auto-Open Helper ───
// Launches the local MATS dashboard URL without using a shell.
// Silently skipped in test/CI/headless environments or when opted out.

import { execFile } from 'node:child_process';
import { envForOthers } from '../config/child-env.ts';

interface BrowserOpenCommand {
  file: string;
  args: string[];
}

function isTruthy(val: string | undefined): boolean {
  if (!val) return false;
  const v = val.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function isFalsy(val: string | undefined): boolean {
  if (!val) return false;
  const v = val.trim().toLowerCase();
  return v === '0' || v === 'false' || v === 'no';
}

export function shouldAutoOpenBrowser(
  env: NodeJS.ProcessEnv = process.env,
  isTTY: boolean = Boolean(process.stdout.isTTY),
): boolean {
  if (
    isTruthy(env['MATS_NO_OPEN']) ||
    isFalsy(env['MATS_OPEN_BROWSER']) ||
    isFalsy(env['MATS_AUTO_OPEN_BROWSER']) ||
    env['NODE_ENV'] === 'test' ||
    Boolean(env['VITEST']) ||
    Boolean(env['CI'])
  ) {
    return false;
  }
  if (isTruthy(env['MATS_AUTO_OPEN_BROWSER']) || isTruthy(env['MATS_OPEN_BROWSER'])) {
    return true;
  }
  return Boolean(isTTY);
}

export function getBrowserOpenCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): BrowserOpenCommand | null {
  const trimmed = (url ?? '').trim();
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) {
    return null;
  }
  if (platform === 'darwin') {
    return { file: 'open', args: [trimmed] };
  }
  if (platform === 'win32') {
    return { file: 'cmd', args: ['/c', 'start', '', trimmed] };
  }
  return { file: 'xdg-open', args: [trimmed] };
}

export function openBrowserUrl(
  url: string,
  platform: NodeJS.Platform = process.platform,
  runner: typeof execFile = execFile,
): boolean {
  const cmd = getBrowserOpenCommand(url, platform);
  if (!cmd) return false;
  try {
    const child = runner(cmd.file, cmd.args, { windowsHide: true, env: envForOthers() }, () => {});
    child?.unref?.();
    return true;
  } catch {
    return false;
  }
}
