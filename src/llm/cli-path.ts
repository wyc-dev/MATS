// ─── Where is the AI program? ───
// A program started from an app or an editor often gets a shorter PATH than
// the user's terminal, so a CLI that is installed can look "not installed".
// Look in PATH first, then in the folders the official installers use.

import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

function installFolders(home: string): string[] {
  return [
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.bun', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Full path of a program, or null when it is on none of the usual paths. */
export function findCliBinary(
  name: string,
  env: { PATH?: string } = process.env,
  home: string = homedir(),
): string | null {
  if (isAbsolute(name)) return isExecutableFile(name) ? name : null;
  const fromPath = (env.PATH ?? '').split(delimiter).filter((dir) => dir.length > 0);
  for (const dir of [...fromPath, ...installFolders(home)]) {
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/** What to hand to `execFile`: the full path, or the bare name so it reports ENOENT itself. */
export function resolveCliBinary(name: string): string {
  if (process.platform === 'win32') return name;
  return findCliBinary(name) ?? name;
}
