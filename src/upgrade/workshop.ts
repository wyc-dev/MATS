// ─── The workshop ───
// A proposal is built and tested in a copy of the program, on a branch of its
// own. The program that is trading is not touched before everything has passed;
// then the branch is merged, and MATS starts again. Every upgrade is one merge
// in the history, and one command takes it back.

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { envForOthers } from '../config/child-env.ts';
import type { Papers, PapersWanted } from './papers.ts';

/** Who makes the commits: never the owner's name. scripts/update.mjs knows the address. */
export const AUTHOR = { name: 'MATS', email: 'mats@localhost' };

const TYPES_MS = 5 * 60_000;
const TESTS_MS = 20 * 60_000;
const START_MS = 90_000;
/** What a failed test says at its end is enough to understand it. */
const LAST_WORDS = 3_500;

/** Why MATS cannot change its own program here. */
export type Obstacle =
  | 'no_git' // downloaded, and there is no git on this computer; or in a container
  | 'no_branch' // an old state is being looked at
  | 'own_changes' // the owner has changed files and not committed them
  | 'no_keeper'; // not started with "npm start": nobody would start it again

interface Ended {
  ok: boolean;
  out: string;
  /** With what was written about errors. */
  text: string;
}

function run(file: string, args: readonly string[], cwd: string, { timeout = 60_000, env = envForOthers(), gently = false } = {}): Promise<Ended> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { cwd, timeout, env, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: stdout, text: `${stdout}${stderr}${err && !stdout && !stderr ? err.message : ''}`.trim() }),
    );
    // The team and the owner's own work go first.
    if (gently && child.pid) {
      try {
        os.setPriority(child.pid, 10);
      } catch {
        /* It has ended already, or the system does not allow it. */
      }
    }
  });
}

export class Workshop {
  /** The folder MATS runs in. */
  private readonly root: string;
  /** Where the copy is made. */
  private readonly place: string;

  constructor(root: string, place: string) {
    this.root = root;
    this.place = place;
  }

  /** The owner's own hooks and signatures are not for MATS: they could wait for a password nobody types. */
  private async git(args: readonly string[], cwd = this.root): Promise<Ended> {
    const own = ['core.hooksPath=/dev/null', 'commit.gpgsign=false', `user.name=${AUTHOR.name}`, `user.email=${AUTHOR.email}`].flatMap((s) => ['-c', s]);
    return run('git', [...own, ...args], cwd, { env: { ...envForOthers(), GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } });
  }

  private async told(args: readonly string[], cwd?: string): Promise<string> {
    const { ok, text } = await this.git(args, cwd);
    if (!ok) throw new Error(`git ${args[0]}: ${text.slice(0, 300)}`);
    return text;
  }

  async obstacle(): Promise<Obstacle | null> {
    // Not one that belongs to a folder above. Asked without git: a Mac that has none would open an installer.
    if (!existsSync(join(this.root, '.git'))) return 'no_git';
    // Nor the history of something else, into whose folder MATS was put.
    if (!(await this.git(['ls-files', '--error-unmatch', 'TEAM.md'])).ok) return 'no_git';
    if (!(await this.git(['symbolic-ref', '-q', 'HEAD'])).ok) return 'no_branch';
    if ((await this.told(['status', '--porcelain', '--untracked-files=no'])) !== '') return 'own_changes';
    return process.env['MATS_KEEPER'] === '1' ? null : 'no_keeper';
  }

  /** A copy of the running program on a new branch. */
  async open(branch: string): Promise<Bench> {
    await this.clear();
    // Left over from a test that was cut short.
    await this.git(['branch', '-D', branch]);
    const base = await this.told(['rev-parse', 'HEAD']);
    mkdirSync(dirname(this.place), { recursive: true });
    await this.told(['worktree', 'add', '--quiet', '-b', branch, this.place, base]);
    symlinkSync(join(this.root, 'node_modules'), join(this.place, 'node_modules'), 'junction');
    return new Bench(this.place, branch, base, (args, cwd) => this.told(args, cwd));
  }

  /** The copy is not needed any more. The branch lives on in the history, when it was merged. */
  async close({ branch }: Bench): Promise<void> {
    await this.clear();
    await this.git(['branch', '-D', branch]);
  }

  private async clear(): Promise<void> {
    if (existsSync(this.place)) {
      await this.git(['worktree', 'remove', '--force', this.place]);
      rmSync(this.place, { recursive: true, force: true });
    }
    await this.git(['worktree', 'prune']);
  }

  /** The new state of the program, or null when the owner has changed something meanwhile. */
  async merge({ branch, base }: Bench, title: string): Promise<string | null> {
    if ((await this.obstacle()) || (await this.told(['rev-parse', 'HEAD'])) !== base) return null;
    await this.told(['merge', '--no-ff', '--quiet', '-m', `MATS upgrades itself: ${title}`, '-m', `Merges ${branch}. To take it back: git revert -m 1 <this commit>`, branch]);
    return this.told(['rev-parse', 'HEAD']);
  }

  /** False when something later stands on it. */
  async takeBack(merged: string): Promise<boolean> {
    if (!(await this.git(['merge-base', '--is-ancestor', merged, 'HEAD'])).ok) return false;
    if ((await this.git(['revert', '-m', '1', '--no-edit', merged])).ok) return true;
    await this.git(['revert', '--abort']);
    return false;
  }
}

/** One copy of the program, on its branch. */
export class Bench {
  readonly branch: string;
  readonly base: string;
  readonly folder: string;
  private readonly git: (args: readonly string[], cwd: string) => Promise<string>;

  constructor(folder: string, branch: string, base: string, git: (args: readonly string[], cwd: string) => Promise<string>) {
    this.folder = folder;
    this.branch = branch;
    this.base = base;
    this.git = git;
  }

  read(file: string): string {
    return readFileSync(join(this.folder, file), 'utf8');
  }

  /** The copy as the running program is, with these files instead. */
  async lay(files: ReadonlyMap<string, string>): Promise<void> {
    await this.git(['checkout', '--quiet', '--', '.'], this.folder);
    for (const [file, text] of files) writeFileSync(join(this.folder, file), text);
  }

  async commit(files: Iterable<string>, title: string, about: string): Promise<void> {
    await this.git(['add', '--', ...files], this.folder);
    await this.git(['commit', '--quiet', '-m', title, '-m', about], this.folder);
  }

  // ─── Does it work? What is wrong, in words; null when nothing is. ───

  /** Runs one of the programs MATS was installed with, without any key, and in an empty data folder. */
  private async node(args: readonly string[], timeout: number, input?: string): Promise<Ended> {
    const data = mkdtempSync(join(os.tmpdir(), 'mats-upgrade-'));
    try {
      const env = { ...envForOthers(), MATS_DATA_DIR: data, MATS_ENV_FILE: join(data, 'none'), LOG_LEVEL: 'error', NO_COLOR: '1', CI: '1', ...(input !== undefined && { MATS_PAPER: input }) };
      return await run(process.execPath, args, this.folder, { timeout, env, gently: true });
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  }

  async types(): Promise<string | null> {
    const { ok, text } = await this.node(['node_modules/typescript/bin/tsc', '--noEmit', '-p', '.'], TYPES_MS);
    return ok ? null : text.split('\n').filter((l) => /error TS/.test(l)).slice(0, 15).join('\n') || text.slice(-LAST_WORDS);
  }

  async tests(): Promise<string | null> {
    const { ok, text } = await this.node(['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1', '--reporter=dot'], TESTS_MS);
    return ok ? null : text.slice(text.indexOf('Failed Tests') < 0 ? -LAST_WORDS : text.indexOf('Failed Tests')).slice(0, LAST_WORDS);
  }

  /** It is started for real, on another port, and stopped as soon as it answers: before it asks anybody anything. */
  async starts(): Promise<string | null> {
    const port = await freePort();
    const data = mkdtempSync(join(os.tmpdir(), 'mats-upgrade-'));
    const env = { ...envForOthers(), MATS_DATA_DIR: data, MATS_ENV_FILE: join(data, 'none'), API_PORT: String(port), API_HOST: '127.0.0.1', MATS_AUTO_OPEN_BROWSER: '0', NO_COLOR: '1' };
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: this.folder, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let said = '';
    let ended = false;
    child.stdout.on('data', (chunk) => (said += String(chunk)));
    child.stderr.on('data', (chunk) => (said += String(chunk)));
    const over = new Promise<void>((resolve) => child.once('close', () => resolve(void (ended = true))));
    try {
      for (const until = Date.now() + START_MS; Date.now() < until && !ended; ) {
        const health = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2_000) }).then((r) => r.json() as Promise<{ ready?: boolean }>).catch(() => null);
        if (health?.ready) return null;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return `MATS did not start with it:\n${said.slice(-LAST_WORDS)}`;
    } finally {
      child.kill('SIGKILL');
      await over;
      rmSync(data, { recursive: true, force: true });
    }
  }

  /** What the agents would be asked with it (papers.ts). */
  async papers(wanted: PapersWanted): Promise<Papers> {
    const { ok, out, text } = await this.node(['--import', 'tsx', 'src/upgrade/papers.ts'], TYPES_MS, JSON.stringify(wanted));
    if (!ok) throw new Error(`the questions could not be made: ${text.slice(-500)}`);
    return JSON.parse(out.slice(out.lastIndexOf('\n{') + 1)) as Papers;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}
