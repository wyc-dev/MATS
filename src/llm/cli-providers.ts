// ─── Official CLI OAuth/Subscription Providers ───
// Uses ONLY documented non-interactive CLI commands via shell-free execFile:
//   - OpenAI Codex CLI (`codex login status`, `codex exec`)
//   - Claude Code CLI  (`claude auth status`, `claude -p`)
//   - Antigravity CLI  (`agy login --status`, `agy models`, `agy -p`)
//
// Zero credential scraping, zero shell interpolation.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config/index.ts';
import { AsyncSemaphore } from '../utils/concurrency.ts';
import type {
  LLMMessage,
  LLMProvider,
  LLMProviderType,
  LLMRequest,
  LLMResponse,
  ProviderModelInfo,
  ProviderStatus,
} from './provider.ts';

export type CliExecResult = { stdout: string; stderr: string };
export type CliExecRunner = (
  bin: string,
  args: string[],
  options: { timeout: number; stdin?: string },
) => Promise<CliExecResult>;

const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

export function resolveCliMaxConcurrency(): number {
  const raw = Number(process.env['MATS_CLI_MAX_CONCURRENCY']);
  if (Number.isFinite(raw) && raw >= 1) {
    return Math.min(8, Math.floor(raw));
  }
  return 3;
}

let cliSubprocessSemaphore = new AsyncSemaphore(resolveCliMaxConcurrency());

export function getCliConcurrencyStats(): { maxConcurrency: number; active: number; queued: number } {
  return cliSubprocessSemaphore.stats();
}

export function setCliMaxConcurrencyForTests(limit: number): void {
  cliSubprocessSemaphore = new AsyncSemaphore(limit);
}

export const defaultCliExecRunner: CliExecRunner = (bin, args, options) =>
  new Promise<CliExecResult>((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      {
        shell: false,
        timeout: options.timeout,
        maxBuffer: DEFAULT_MAX_BUFFER,
        encoding: 'utf-8',
      },
      (err, stdout, stderr) => {
        if (err) {
          const enriched = Object.assign(err, { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
          reject(enriched);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
    if (options.stdin !== undefined && child.stdin) {
      child.stdin.write(options.stdin);
      child.stdin.end();
    }
  });

export function formatMessagesForCli(
  messages: readonly LLMMessage[],
  responseFormat: 'json' | 'text',
  options?: { includeSystem?: boolean },
): string {
  const includeSystem = options?.includeSystem ?? true;
  const parts: string[] = [];
  for (const msg of messages) {
    if (msg.role === 'system') {
      if (includeSystem) parts.push(`[SYSTEM]\n${msg.content}`);
    } else if (msg.role === 'assistant') {
      parts.push(`[ASSISTANT]\n${msg.content}`);
    } else {
      parts.push(msg.content);
    }
  }
  if (responseFormat === 'json') {
    parts.push('IMPORTANT: Respond with valid JSON only. No markdown fences or prose outside the JSON object.');
  }
  return parts.join('\n\n').trim();
}

function extractTextFromJsonEnvelope(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    for (const key of ['result', 'response', 'text', 'content']) {
      if (typeof parsed[key] === 'string') return parsed[key] as string;
    }
  } catch {
    // Non-JSON raw output
  }
  return trimmed;
}

// ─── OpenAI Codex CLI ───

export const CODEX_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'gpt-5.4', label: 'GPT-5.4 (Codex)', provider: 'codex', category: 'strong' },
  { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini (Codex)', provider: 'codex', category: 'fast' },
  { id: 'o3', label: 'o3 (Codex)', provider: 'codex', category: 'strong' },
  { id: 'o4-mini', label: 'o4-mini (Codex)', provider: 'codex', category: 'default' },
  { id: 'codex-mini-latest', label: 'Codex Mini Latest', provider: 'codex', category: 'fast' },
];

export class CodexCliProvider implements LLMProvider {
  readonly name = 'Codex CLI (ChatGPT/OpenAI)';
  readonly providerId: LLMProviderType = 'codex';
  private readonly runner: CliExecRunner;
  private readonly semaphore?: AsyncSemaphore;

  constructor(runner: CliExecRunner = defaultCliExecRunner, semaphore?: AsyncSemaphore) {
    this.runner = runner;
    this.semaphore = semaphore;
  }

  getDefaultModel(): string {
    return (process.env['CODEX_MODEL_DEFAULT'] ?? config.providers.codex.modelDefault).trim() || 'gpt-5.4';
  }

  async isAvailable(): Promise<boolean> {
    const status = await this.getStatus();
    return status.connected;
  }

  async getStatus(): Promise<ProviderStatus> {
    try {
      const { stdout, stderr } = await this.runner('codex', ['login', 'status'], { timeout: 5_000 });
      const accountLine = (stdout.trim() || stderr.trim() || 'Logged in').split('\n')[0]!.trim();
      return {
        id: 'codex',
        label: this.name,
        authKind: 'cli_oauth',
        connected: true,
        configured: true,
        defaultModel: this.getDefaultModel(),
        maskedHint: null,
        accountLabel: accountLine,
        loginCommand: 'codex login',
        detail: accountLine,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const notInstalled = /ENOENT/i.test(msg);
      return {
        id: 'codex',
        label: this.name,
        authKind: 'cli_oauth',
        connected: false,
        configured: !notInstalled,
        defaultModel: this.getDefaultModel(),
        maskedHint: null,
        accountLabel: null,
        loginCommand: 'codex login',
        detail: notInstalled ? 'codex CLI not found in PATH' : 'Not signed in — run `codex login`',
      };
    }
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    return [...CODEX_CURATED_MODELS];
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const startTime = performance.now();
    const model = request.model?.trim() || this.getDefaultModel();
    const outFile = join(tmpdir(), `mats-codex-${uuidv4()}.txt`);
    const prompt = formatMessagesForCli(request.messages, request.responseFormat ?? 'json');

    try {
      const sem = this.semaphore ?? cliSubprocessSemaphore;
      const { stdout } = await sem.run(() =>
        this.runner(
          'codex',
          [
            'exec',
            '--ephemeral',
            '--skip-git-repo-check',
            '--sandbox',
            'read-only',
            '--color',
            'never',
            '-o',
            outFile,
            '-m',
            model,
            '-',
          ],
          { timeout: request.timeoutMs ?? 90_000, stdin: prompt },
        ),
      );

      let content = '';
      if (existsSync(outFile)) {
        content = readFileSync(outFile, 'utf-8').trim();
      }
      if (!content) content = stdout.trim();
      return {
        content,
        model,
        provider: 'codex',
        latencyMs: Math.round(performance.now() - startTime),
      };
    } finally {
      if (existsSync(outFile)) {
        try {
          unlinkSync(outFile);
        } catch {
          /* ignore cleanup failure */
        }
      }
    }
  }
}

// ─── Claude Code CLI ───

export const CLAUDE_CODE_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'opus', label: 'Claude Opus (alias)', provider: 'claude-code', category: 'strong' },
  { id: 'sonnet', label: 'Claude Sonnet (alias)', provider: 'claude-code', category: 'default' },
  { id: 'haiku', label: 'Claude Haiku (alias)', provider: 'claude-code', category: 'fast' },
  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', provider: 'claude-code', category: 'strong' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', provider: 'claude-code', category: 'default' },
  { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', provider: 'claude-code', category: 'fast' },
];

export class ClaudeCodeCliProvider implements LLMProvider {
  readonly name = 'Claude Code CLI';
  readonly providerId: LLMProviderType = 'claude-code';
  private readonly runner: CliExecRunner;
  private readonly semaphore?: AsyncSemaphore;

  constructor(runner: CliExecRunner = defaultCliExecRunner, semaphore?: AsyncSemaphore) {
    this.runner = runner;
    this.semaphore = semaphore;
  }

  getDefaultModel(): string {
    return (process.env['CLAUDE_CODE_MODEL_DEFAULT'] ?? config.providers.claudeCode.modelDefault).trim() || 'sonnet';
  }

  async isAvailable(): Promise<boolean> {
    const status = await this.getStatus();
    return status.connected;
  }

  async getStatus(): Promise<ProviderStatus> {
    try {
      const { stdout } = await this.runner('claude', ['auth', 'status'], { timeout: 5_000 });
      const parsed = JSON.parse(stdout.trim()) as {
        loggedIn?: boolean;
        email?: string;
        subscriptionType?: string;
        planTier?: string;
      };
      const connected = parsed.loggedIn === true;
      const tier = parsed.planTier || parsed.subscriptionType || '';
      const accountLabel = connected
        ? `${parsed.email ?? 'Claude account'}${tier ? ` (${tier})` : ''}`
        : null;
      return {
        id: 'claude-code',
        label: this.name,
        authKind: 'cli_oauth',
        connected,
        configured: true,
        defaultModel: this.getDefaultModel(),
        maskedHint: null,
        accountLabel,
        loginCommand: 'claude auth login',
        detail: connected ? (accountLabel ?? 'Connected') : 'Not signed in — run `claude auth login`',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const notInstalled = /ENOENT/i.test(msg);
      return {
        id: 'claude-code',
        label: this.name,
        authKind: 'cli_oauth',
        connected: false,
        configured: !notInstalled,
        defaultModel: this.getDefaultModel(),
        maskedHint: null,
        accountLabel: null,
        loginCommand: 'claude auth login',
        detail: notInstalled ? 'claude CLI not found in PATH' : 'Not signed in — run `claude auth login`',
      };
    }
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    return [...CLAUDE_CODE_CURATED_MODELS];
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const startTime = performance.now();
    const model = request.model?.trim() || this.getDefaultModel();
    const systemPrompt = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const userPrompt = formatMessagesForCli(request.messages, request.responseFormat ?? 'json', {
      includeSystem: false,
    });

    const args = [
      '-p',
      '--output-format',
      'json',
      '--no-session-persistence',
      '--tools',
      '',
      '--model',
      model,
    ];
    if (systemPrompt) {
      args.push('--system-prompt', systemPrompt);
    }
    args.push(userPrompt);

    const sem = this.semaphore ?? cliSubprocessSemaphore;
    const { stdout } = await sem.run(() =>
      this.runner('claude', args, { timeout: request.timeoutMs ?? 90_000 }),
    );
    return {
      content: extractTextFromJsonEnvelope(stdout),
      model,
      provider: 'claude-code',
      latencyMs: Math.round(performance.now() - startTime),
    };
  }
}

// ─── Antigravity CLI (`agy`) ───

export const ANTIGRAVITY_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'gemini-4-neon-xhigh', label: 'Gemini Neon (XHigh)', provider: 'antigravity', category: 'strong' },
  { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)', provider: 'antigravity', category: 'strong' },
  { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)', provider: 'antigravity', category: 'strong' },
  { id: 'gemini-helium-xhigh', label: 'Gemini Helium (XHigh)', provider: 'antigravity', category: 'default' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)', provider: 'antigravity', category: 'fast' },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', provider: 'antigravity', category: 'strong' },
];

const AGY_MODEL_CACHE_TTL_MS = 60_000;

function inferAgyCategory(id: string): 'fast' | 'default' | 'strong' {
  if (id.includes('hydrogen') || id.includes('low')) return 'fast';
  if (id.includes('neon') || id.includes('opus') || id.includes('xhigh') || id.includes('orchestrator')) return 'strong';
  return 'default';
}

export class AntigravityCliProvider implements LLMProvider {
  readonly name = 'Antigravity CLI (Google)';
  readonly providerId: LLMProviderType = 'antigravity';
  private readonly runner: CliExecRunner;
  private readonly semaphore?: AsyncSemaphore;
  private modelCache: { models: ProviderModelInfo[]; ts: number } | null = null;

  constructor(runner: CliExecRunner = defaultCliExecRunner, semaphore?: AsyncSemaphore) {
    this.runner = runner;
    this.semaphore = semaphore;
  }

  getDefaultModel(): string {
    return (
      (process.env['ANTIGRAVITY_MODEL_DEFAULT'] ?? config.providers.antigravity.modelDefault).trim() ||
      'gemini-4-hydrogen-medium'
    );
  }

  async isAvailable(): Promise<boolean> {
    const status = await this.getStatus();
    return status.connected;
  }

  async getStatus(): Promise<ProviderStatus> {
    try {
      const { stdout } = await this.runner('agy', ['login', '--status'], { timeout: 5_000 });
      const line = stdout
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.length > 0) ?? 'Signed in';
      return {
        id: 'antigravity',
        label: this.name,
        authKind: 'cli_oauth',
        connected: true,
        configured: true,
        defaultModel: this.getDefaultModel(),
        maskedHint: null,
        accountLabel: line,
        loginCommand: 'agy login',
        detail: line,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const notInstalled = /ENOENT/i.test(msg);
      return {
        id: 'antigravity',
        label: this.name,
        authKind: 'cli_oauth',
        connected: false,
        configured: !notInstalled,
        defaultModel: this.getDefaultModel(),
        maskedHint: null,
        accountLabel: null,
        loginCommand: 'agy login',
        detail: notInstalled ? 'agy CLI not found in PATH' : 'Not signed in — run `agy login`',
      };
    }
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    if (this.modelCache && Date.now() - this.modelCache.ts < AGY_MODEL_CACHE_TTL_MS) {
      return this.modelCache.models;
    }

    try {
      const { stdout } = await this.runner('agy', ['models'], { timeout: 8_000 });
      const parsed: ProviderModelInfo[] = [];
      for (const rawLine of stdout.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('Fetching')) continue;
        const [id, label] = line.split('\t');
        if (id && label) {
          parsed.push({
            id: id.trim(),
            label: label.trim(),
            provider: 'antigravity',
            category: inferAgyCategory(id.trim()),
          });
        }
      }
      if (parsed.length > 0) {
        this.modelCache = { models: parsed, ts: Date.now() };
        return parsed;
      }
    } catch {
      // Fallback to curated Antigravity catalog
    }
    return [...ANTIGRAVITY_CURATED_MODELS];
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const startTime = performance.now();
    const model = request.model?.trim() || this.getDefaultModel();
    const prompt = formatMessagesForCli(request.messages, request.responseFormat ?? 'json');

    const sem = this.semaphore ?? cliSubprocessSemaphore;
    const { stdout } = await sem.run(() =>
      this.runner(
        'agy',
        ['-p', '--output-format', 'json', '--disable-slash-commands', '--model', model, prompt],
        { timeout: request.timeoutMs ?? 90_000 },
      ),
    );

    return {
      content: extractTextFromJsonEnvelope(stdout),
      model,
      provider: 'antigravity',
      latencyMs: Math.round(performance.now() - startTime),
    };
  }
}
