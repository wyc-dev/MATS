// ─── Installing an AI program ───
// Each provider has an official installer that puts its program into the user's
// own home folder, without a password. MATS runs exactly that one, and only
// after the user pressed the button for it.

import { spawn, type ChildProcess } from 'node:child_process';
import { envForOthers, folderForOthers } from '../config/child-env.ts';
import type { LLMProviderType } from './provider.ts';

/** From https://antigravity.google/docs/cli/install, https://developers.openai.com/codex/cli and https://code.claude.com/docs/en/setup */
const INSTALLERS: Partial<Record<LLMProviderType, { url: string; shell: 'bash' | 'sh' }>> = {
  antigravity: { url: 'https://antigravity.google/cli/install.sh', shell: 'bash' },
  codex: { url: 'https://chatgpt.com/codex/install.sh', shell: 'sh' },
  'claude-code': { url: 'https://claude.ai/install.sh', shell: 'bash' },
};

/** These installers are for macOS and Linux; on Windows the user follows the provider's page. */
export const canInstall = (id: LLMProviderType): boolean => process.platform !== 'win32' && INSTALLERS[id] !== undefined;

export type Installer = (id: LLMProviderType) => ChildProcess;

export const runInstaller: Installer = (id) => {
  const installer = INSTALLERS[id];
  if (!installer) throw new Error(`${id} has no installer`);
  // The whole script arrives before its first line runs: a broken connection never leaves half an installation.
  const command = `script="$(curl -fsSL --proto '=https' ${installer.url})" && printf '%s\\n' "$script" | ${installer.shell}`;
  return spawn('/bin/bash', ['-c', command], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...envForOthers(), CODEX_NON_INTERACTIVE: '1' },
    cwd: folderForOthers(),
    detached: true,
  });
};

/** An installer starts other programs; all of them stop together. */
export function stopInstaller(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // It ended in the meantime
  }
}
