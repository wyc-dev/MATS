// ─── One-click sign-in ───
// Runs the provider's own official sign-in command. That command opens the
// provider's page in the user's browser and receives the answer itself: MATS
// never sees a password or a token. Afterwards MATS asks the CLI whether it
// is signed in, and only that answer counts.
//
// Fixed commands, one sign-in at a time per provider, with a time limit. When the
// provider's program is not on this computer yet, it is installed first.

import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { envForOthers, folderForOthers } from '../config/child-env.ts';
import { canInstall, runInstaller, stopInstaller, type Installer } from './cli-install.ts';
import { findCliBinary, resolveCliBinary } from './cli-path.ts';
import type { LLMProviderType, ProviderStatus } from './provider.ts';

export type LoginPhase = 'installing' | 'starting' | 'waiting' | 'done' | 'failed' | 'cancelled' | 'timed_out';

export interface LoginSnapshot {
  provider: LLMProviderType;
  phase: LoginPhase;
  /** What it was busy with, also when it failed there. */
  step: 'install' | 'sign_in';
  /** The provider's page, in case the browser did not open by itself. */
  url: string | null;
  /** True when the command can take a code copied from that page. */
  acceptsCode: boolean;
  startedAt: number;
  finishedAt: number | null;
  message: string | null;
}

interface LoginSpec {
  bin: string;
  args: readonly string[];
  /** Hosts whose links may be shown to the user. */
  hosts: readonly string[];
  acceptsCode: boolean;
}

export const LOGIN_COMMANDS: Partial<Record<LLMProviderType, LoginSpec>> = {
  antigravity: { bin: 'agy', args: ['login'], hosts: ['accounts.google.com'], acceptsCode: false },
  codex: { bin: 'codex', args: ['login'], hosts: ['auth.openai.com'], acceptsCode: false },
  'claude-code': { bin: 'claude', args: ['auth', 'login'], hosts: ['claude.ai', 'claude.com', 'platform.claude.com'], acceptsCode: true },
  ollama: { bin: 'ollama', args: ['signin'], hosts: ['ollama.com'], acceptsCode: false },
};

export const LOGIN_TIMEOUT_MS = 5 * 60_000;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const POLL_MS = 2_000;
const MAX_OUTPUT_CHARS = 20_000;

export type LoginSpawner = (bin: string, args: readonly string[]) => ChildProcessWithoutNullStreams;

const defaultSpawner: LoginSpawner = (bin, args) =>
  spawn(resolveCliBinary(bin), [...args], { shell: false, stdio: ['pipe', 'pipe', 'pipe'], env: envForOthers(), cwd: folderForOthers() });

/** First link in the output that belongs to the provider. */
export function findLoginUrl(output: string, hosts: readonly string[]): string | null {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b\]8;[^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '');
  for (const match of plain.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const url = new URL(match[0]);
      if (url.protocol === 'https:' && hosts.includes(url.hostname)) return url.toString();
    } catch {
      // Half a link: more output is on its way
    }
  }
  return null;
}

/** Why a program stopped: usually its last line. */
function lastWords(output: string): string | null {
  // The error may stand on the same line as the question it answers: "Paste code here if prompted > Error: …".
  const line = output.trim().split('\n').pop()?.replace(/^.*if prompted\s*>/i, '').trim() ?? '';
  return line.slice(0, 200) || null;
}

interface Session {
  snapshot: LoginSnapshot;
  child: ChildProcess | null;
  output: string;
  timer: NodeJS.Timeout | null;
  poll: NodeJS.Timeout | null;
}

export class CliLoginManager {
  private readonly sessions = new Map<LLMProviderType, Session>();
  private readonly checkStatus: (id: LLMProviderType) => Promise<ProviderStatus>;
  private readonly spawner: LoginSpawner;
  private readonly timeoutMs: number;
  private readonly pollMs: number;
  private readonly installer: Installer;
  private readonly isMissing: (id: LLMProviderType, bin: string) => boolean;

  constructor(
    checkStatus: (id: LLMProviderType) => Promise<ProviderStatus>,
    options: {
      spawner?: LoginSpawner;
      timeoutMs?: number;
      pollMs?: number;
      installer?: Installer;
      isMissing?: (id: LLMProviderType, bin: string) => boolean;
    } = {},
  ) {
    this.checkStatus = checkStatus;
    this.spawner = options.spawner ?? defaultSpawner;
    this.installer = options.installer ?? runInstaller;
    this.isMissing = options.isMissing ?? ((id, bin) => canInstall(id) && findCliBinary(bin) === null);
    this.timeoutMs = options.timeoutMs ?? LOGIN_TIMEOUT_MS;
    this.pollMs = options.pollMs ?? POLL_MS;
  }

  static supports(id: LLMProviderType): boolean {
    return LOGIN_COMMANDS[id] !== undefined;
  }

  get(id: LLMProviderType): LoginSnapshot | null {
    const session = this.sessions.get(id);
    return session ? { ...session.snapshot } : null;
  }

  start(id: LLMProviderType): LoginSnapshot {
    const spec = LOGIN_COMMANDS[id];
    if (!spec) throw new Error(`${id} has no sign-in command`);
    const running = this.sessions.get(id);
    if (running && running.snapshot.finishedAt === null) return { ...running.snapshot };

    const missing = this.isMissing(id, spec.bin);
    const session: Session = {
      snapshot: {
        provider: id,
        phase: missing ? 'installing' : 'starting',
        step: missing ? 'install' : 'sign_in',
        url: null,
        acceptsCode: spec.acceptsCode,
        startedAt: Date.now(),
        finishedAt: null,
        message: null,
      },
      child: null,
      output: '',
      timer: null,
      poll: null,
    };
    this.sessions.set(id, session);
    if (missing) this.install(session, spec);
    else this.signIn(session, spec);
    return { ...session.snapshot };
  }

  private install(session: Session, spec: LoginSpec): void {
    const id = session.snapshot.provider;
    const child = this.installer(id);
    session.child = child;
    const onOutput = (chunk: Buffer | string) => {
      session.output = (session.output + String(chunk)).slice(-MAX_OUTPUT_CHARS);
    };
    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);
    child.on('error', (err) => this.finish(session, 'failed', err.message));
    child.on('close', () => {
      session.child = null;
      if (session.snapshot.finishedAt !== null) return;
      if (this.isMissing(id, spec.bin)) {
        this.finish(session, 'failed', lastWords(session.output));
        return;
      }
      if (session.timer) clearTimeout(session.timer);
      void this.afterInstall(session, spec);
    });
    session.timer = setTimeout(() => this.finish(session, 'timed_out', null), INSTALL_TIMEOUT_MS);
  }

  /** A sign-in from an earlier installation is still good. */
  private async afterInstall(session: Session, spec: LoginSpec): Promise<void> {
    const status = await this.checkStatus(session.snapshot.provider).catch(() => null);
    if (session.snapshot.finishedAt !== null) return;
    Object.assign(session.snapshot, { step: 'sign_in', phase: 'starting', startedAt: Date.now() });
    session.output = '';
    if (status?.connected) this.finish(session, 'done', status.accountLabel);
    else this.signIn(session, spec);
  }

  private signIn(session: Session, spec: LoginSpec): void {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawner(spec.bin, spec.args);
    } catch (err) {
      this.finish(session, 'failed', err instanceof Error ? err.message : String(err));
      return;
    }
    session.child = child;
    // A closed pipe is normal here: the command may end before we write to it.
    child.stdin.on('error', () => undefined);

    const onOutput = (chunk: Buffer | string) => {
      session.output = (session.output + String(chunk)).slice(-MAX_OUTPUT_CHARS);
      if (session.snapshot.finishedAt !== null) return;
      session.snapshot.url ??= findLoginUrl(session.output, spec.hosts);
      if (session.snapshot.phase === 'starting') session.snapshot.phase = 'waiting';
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    child.on('error', (err: NodeJS.ErrnoException) => {
      this.finish(session, 'failed', err.code === 'ENOENT' ? 'not_installed' : err.message);
    });
    child.on('close', (code) => {
      session.child = null;
      if (session.snapshot.finishedAt !== null) return;
      void this.confirm(session, code);
    });

    session.timer = setTimeout(() => {
      this.finish(session, 'timed_out', null);
    }, this.timeoutMs);
  }

  submitCode(id: LLMProviderType, code: string): boolean {
    const session = this.sessions.get(id);
    const trimmed = code.trim();
    if (!session?.child?.stdin || session.snapshot.finishedAt !== null || !session.snapshot.acceptsCode) return false;
    if (!trimmed || trimmed.length > 4_096 || /[\r\n]/.test(trimmed)) return false;
    session.child.stdin.write(`${trimmed}\n`);
    return true;
  }

  cancel(id: LLMProviderType): LoginSnapshot | null {
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.snapshot.finishedAt === null) this.finish(session, 'cancelled', null);
    return { ...session.snapshot };
  }

  /** Stop every sign-in that is still open (used at shutdown). */
  cancelAll(): void {
    for (const id of this.sessions.keys()) this.cancel(id);
  }

  /** The command has ended: ask the CLI itself whether the user is signed in. */
  private async confirm(session: Session, exitCode: number | null): Promise<void> {
    const status = await this.checkStatus(session.snapshot.provider).catch(() => null);
    if (session.snapshot.finishedAt !== null) return;
    if (status?.connected) {
      this.finish(session, 'done', status.accountLabel);
      return;
    }
    // `ollama signin` opens the page and ends at once: keep asking until the time limit.
    if (exitCode === 0) {
      session.snapshot.phase = 'waiting';
      session.poll = setTimeout(() => void this.confirm(session, exitCode), this.pollMs);
      return;
    }
    this.finish(session, 'failed', lastWords(session.output));
  }

  private finish(session: Session, phase: LoginPhase, message: string | null): void {
    if (session.snapshot.finishedAt !== null) return;
    session.snapshot.phase = phase;
    session.snapshot.message = message;
    session.snapshot.finishedAt = Date.now();
    if (session.timer) clearTimeout(session.timer);
    if (session.poll) clearTimeout(session.poll);
    session.timer = null;
    session.poll = null;
    const child = session.child;
    session.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (session.snapshot.step === 'install') stopInstaller(child);
    else child.kill('SIGTERM');
  }
}
