// ─── Official CLI OAuth/Subscription Providers ───
// Uses ONLY documented non-interactive CLI commands via shell-free execFile:
//   - OpenAI Codex CLI (`codex login status`, `codex exec`)
//   - Claude Code CLI  (`claude auth status`, `claude -p`)
//   - Antigravity CLI  (`agy login --status`, `agy models`, `agy -p`)
//
// Zero credential scraping, zero shell interpolation.
//
// All three can do far more than answer: run commands, read files, use the accounts and servers their owner has
// connected. MATS asks for an opinion on what it wrote down, and part of that are headlines strangers have written. So
// every question is asked without all of it, whatever the owner has allowed the program for other work; a program
// that does not know how to leave it out is not asked at all.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envForOthers, folderForOthers } from '../config/child-env.ts';
import { config } from '../config/index.ts';
import { AsyncSemaphore } from '../utils/concurrency.ts';
import { resolveCliBinary } from './cli-path.ts';
import { CLI_STATUS_TIMEOUT_MS, classifyCliFailure } from './provider-health.ts';
import type {
  LLMMessage,
  LLMProvider,
  LLMProviderType,
  LLMRequest,
  LLMResponse,
  ProviderModelInfo,
  ProviderStatus,
} from './provider.ts';

type CliExecResult = { stdout: string; stderr: string };
export type CliExecRunner = (
  bin: string,
  args: string[],
  options: { timeout: number; stdin?: string; env?: Record<string, string> },
) => Promise<CliExecResult>;

const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

function resolveCliMaxConcurrency(): number {
  const raw = Number(process.env['MATS_CLI_MAX_CONCURRENCY']);
  if (Number.isFinite(raw) && raw >= 1) {
    return Math.min(8, Math.floor(raw));
  }
  return 3;
}

const cliSubprocessSemaphore = new AsyncSemaphore(resolveCliMaxConcurrency());

export const defaultCliExecRunner: CliExecRunner = (bin, args, options) =>
  new Promise<CliExecResult>((resolve, reject) => {
    const child = execFile(
      resolveCliBinary(bin),
      args,
      {
        shell: false,
        timeout: options.timeout,
        maxBuffer: DEFAULT_MAX_BUFFER,
        encoding: 'utf-8',
        env: { ...envForOthers(), ...options.env },
        cwd: folderForOthers(),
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

function formatMessagesForCli(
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

/**
 * Node puts the whole command line, our question included, into the message of
 * a failed call. Keep only what the program said.
 */
export function cliCallError(bin: string, loginCommand: string, timeoutMs: number, err: unknown): Error {
  const say = (message: string) => new Error(message, { cause: err });
  switch (classifyCliFailure(withoutCommandLine(err))) {
    case 'not_installed':
      return say(`${bin} is not installed`);
    case 'signed_out':
      return say(`Not signed in. Run \`${loginCommand}\``);
    case 'timeout':
      return say(`${bin} timed out after ${Math.round(timeoutMs / 1000)} seconds`);
    case 'versions':
      return say(`${bin} and MATS do not fit together. Update both.`);
    default: {
      const e = (err ?? {}) as { stdout?: unknown; stderr?: unknown };
      const lines = `${String(e.stdout ?? '')}\n${String(e.stderr ?? '')}`
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const useful = [...lines].reverse().find((line) => /error|denied|not |invalid|limit|quota|fail/i.test(line)) ?? lines.at(-1);
      return say(useful ? `${bin}: ${useful.slice(0, 300)}` : `${bin} ended with an error`);
    }
  }
}

/** A cut line is back a moment later. A wrong account or an empty quota is not. */
const LINE_WAS_CUT =
  /\bEOF\b|ECONNRESET|ECONNREFUSED|ENETUNREACH|EAI_AGAIN|connection (?:was )?(?:reset|refused|closed)|network is unreachable|handshake timeout|\b50[234]\b|temporarily unavailable/i;

/** Asks the program, and once more if the line was cut and at least half of the time is left. */
async function askCli(
  cli: { bin: string; loginCommand: string; semaphore: AsyncSemaphore; timeoutMs: number },
  ask: (timeout: number) => Promise<CliExecResult>,
): Promise<string> {
  const deadline = Date.now() + cli.timeoutMs;
  try {
    const { stdout } = await cli.semaphore.run(() => ask(cli.timeoutMs)).catch((err: unknown) => {
      const { stdout: out, stderr } = (err ?? {}) as { stdout?: unknown; stderr?: unknown };
      const left = deadline - Date.now();
      if (!LINE_WAS_CUT.test(`${String(out ?? '')}\n${String(stderr ?? '')}`) || left < cli.timeoutMs / 2) throw err;
      return cli.semaphore.run(() => ask(left));
    });
    return stdout;
  } catch (err) {
    throw cliCallError(cli.bin, cli.loginCommand, cli.timeoutMs, err);
  }
}

function withoutCommandLine(err: unknown): unknown {
  const e = (err ?? {}) as { code?: unknown; killed?: unknown; signal?: unknown; stdout?: unknown; stderr?: unknown };
  return { code: e.code, killed: e.killed, signal: e.signal, stdout: e.stdout, stderr: e.stderr, message: '' };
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

/**
 * What Claude Code says beside its answer: whether it is one at all (a used-up limit comes in the same place), and
 * which model has given it. "sonnet" is another model after every release.
 */
function readClaudeCode(raw: string, asked: string): { content: string; model: string } {
  interface Result {
    is_error?: boolean;
    result?: string;
    errors?: string[];
    modelUsage?: Record<string, { outputTokens?: number }>;
  }
  let said: Result;
  try {
    said = JSON.parse(raw) as Result;
  } catch {
    return { content: extractTextFromJsonEnvelope(raw), model: asked };
  }
  if (said.is_error) throw new Error(`claude: ${(said.result || said.errors?.join(' ') || 'ended with an error').slice(0, 300)}`);
  const [most] = Object.entries(said.modelUsage ?? {}).sort(([, a], [, b]) => (b.outputTokens ?? 0) - (a.outputTokens ?? 0));
  return { content: extractTextFromJsonEnvelope(raw), model: most?.[0] ?? asked };
}

interface CliStatusSpec {
  id: LLMProviderType;
  label: string;
  bin: string;
  loginCommand: string;
  helpUrl: string;
  defaultModel: string;
}

/**
 * One sign-in check for every CLI. The CLI's own answer decides; a check that
 * was too slow or crashed is reported as "could not check", never as signed out.
 */
async function probeCliSignIn(
  spec: CliStatusSpec,
  ask: () => Promise<{ signedIn: boolean; account: string | null }>,
): Promise<ProviderStatus> {
  const base = {
    id: spec.id,
    label: spec.label,
    authKind: 'cli_oauth' as const,
    defaultModel: spec.defaultModel,
    maskedHint: null,
    loginCommand: spec.loginCommand,
    helpUrl: spec.helpUrl,
  };
  const signedOut: ProviderStatus = {
    ...base,
    state: 'signed_out',
    connected: false,
    configured: true,
    accountLabel: null,
    detail: `Not signed in. Run \`${spec.loginCommand}\``,
  };
  try {
    const { signedIn, account } = await ask();
    if (!signedIn) return signedOut;
    return {
      ...base,
      state: 'ready',
      connected: true,
      configured: true,
      accountLabel: account,
      detail: account ?? 'Signed in',
    };
  } catch (err) {
    switch (classifyCliFailure(err)) {
      case 'signed_out':
        return signedOut;
      case 'not_installed':
        return {
          ...base,
          state: 'not_installed',
          connected: false,
          configured: false,
          accountLabel: null,
          detail: `${spec.bin} CLI not found in PATH`,
        };
      case 'timeout':
        return {
          ...base,
          state: 'unknown',
          connected: false,
          configured: true,
          accountLabel: null,
          detail: `\`${spec.bin}\` did not answer within ${Math.round(CLI_STATUS_TIMEOUT_MS / 1000)} seconds`,
        };
      default:
        return {
          ...base,
          state: 'unknown',
          connected: false,
          configured: true,
          accountLabel: null,
          detail: `\`${spec.bin}\` could not be checked`,
        };
    }
  }
}

const firstLine = (text: string): string | null =>
  text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? null;

// ─── OpenAI Codex CLI ───

/** Used only when the installed CLI cannot list its own models. */
const CODEX_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (Codex)', provider: 'codex', category: 'default' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna (Codex)', provider: 'codex', category: 'fast' },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra (Codex)', provider: 'codex', category: 'strong' },
];

const CODEX_CACHE_TTL_MS = 10 * 60_000;

/** What gives Codex hands: commands, files, helpers, a browser, the accounts connected to ChatGPT. And what the owner lets run at every start. */
const CODEX_HANDS = ['shell_tool', 'apps', 'plugins', 'browser_use', 'computer_use', 'multi_agent', 'image_generation', 'view_image', 'hooks'];

function inferCodexCategory(id: string): 'fast' | 'default' | 'strong' {
  if (/luna|mini|nano/i.test(id)) return 'fast';
  if (/astra|pro\b/i.test(id)) return 'strong';
  return 'default';
}

/**
 * MATS asks many short questions. Without this it would inherit the thinking
 * level of the user's own Codex sessions, which can be the slowest one.
 */
function codexEffort(): string {
  const raw = (process.env['CODEX_REASONING_EFFORT'] ?? '').trim().toLowerCase();
  return /^(?:minimal|low|medium|high|xhigh)$/.test(raw) ? raw : 'low';
}

export class CodexCliProvider implements LLMProvider {
  readonly name = 'Codex CLI (ChatGPT/OpenAI)';
  readonly providerId: LLMProviderType = 'codex';
  private readonly runner: CliExecRunner;
  private readonly semaphore?: AsyncSemaphore;
  private modelCache: { models: ProviderModelInfo[]; ts: number } | null = null;
  private switches: { args: Promise<string[]>; ts: number } | null = null;

  constructor(runner: CliExecRunner = defaultCliExecRunner, semaphore?: AsyncSemaphore) {
    this.runner = runner;
    this.semaphore = semaphore;
  }

  getDefaultModel(): string {
    return (process.env['CODEX_MODEL_DEFAULT'] ?? config.providers.codex.modelDefault).trim() || 'gpt-6.2-sol';
  }

  async isAvailable(): Promise<boolean> {
    const status = await this.getStatus();
    return status.connected;
  }

  async getStatus(): Promise<ProviderStatus> {
    return probeCliSignIn(
      {
        id: 'codex',
        label: this.name,
        bin: 'codex',
        loginCommand: 'codex login',
        helpUrl: 'https://developers.openai.com/codex/cli/',
        defaultModel: this.getDefaultModel(),
      },
      async () => {
        const { stdout, stderr } = await this.runner('codex', ['login', 'status'], { timeout: CLI_STATUS_TIMEOUT_MS });
        return { signedIn: true, account: firstLine(stdout) ?? firstLine(stderr) };
      },
    );
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    if (this.modelCache && Date.now() - this.modelCache.ts < CODEX_CACHE_TTL_MS) {
      return this.modelCache.models;
    }
    try {
      const { stdout } = await this.runner('codex', ['debug', 'models'], { timeout: CLI_STATUS_TIMEOUT_MS });
      const parsed = JSON.parse(stdout) as {
        models?: Array<{ slug?: unknown; display_name?: unknown; visibility?: unknown; priority?: unknown }>;
      };
      const models = (parsed.models ?? [])
        .filter((m): m is { slug: string; display_name?: unknown; visibility?: unknown; priority?: unknown } =>
          typeof m.slug === 'string' && m.slug.length > 0 && m.visibility === 'list')
        .sort((x, y) => Number(x.priority ?? 99) - Number(y.priority ?? 99))
        .map((m): ProviderModelInfo => ({
          id: m.slug,
          label: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug,
          provider: 'codex',
          category: inferCodexCategory(m.slug),
        }));
      if (models.length > 0) {
        this.modelCache = { models, ts: Date.now() };
        return models;
      }
    } catch {
      // An older CLI has no model list: fall back to the short one
    }
    return [...CODEX_CURATED_MODELS];
  }

  async lacks(model: string): Promise<boolean> {
    await this.listModels();
    return this.modelCache !== null && !this.modelCache.models.some((m) => m.id === model);
  }

  /** The switches that leave it only its head. Codex itself says which it knows, and which servers its owner has connected. */
  private withoutHands(): Promise<string[]> {
    if (this.switches && Date.now() - this.switches.ts < CODEX_CACHE_TTL_MS) return this.switches.args;
    const ask = async (...args: string[]) => (await this.runner('codex', args, { timeout: CLI_STATUS_TIMEOUT_MS })).stdout;
    const args = Promise.all([ask('features', 'list'), ask('exec', '--help'), ask('mcp', 'list', '--json')]).then(([features, help, servers]) => [
      ...CODEX_HANDS.filter((name) => name === 'shell_tool' || new RegExp(`^${name}\\s`, 'm').test(features)).flatMap((name) => ['--disable', name]),
      ...(help.includes('--no-subagents') ? ['--no-subagents'] : []),
      ...(JSON.parse(servers) as Array<{ name: string }>).flatMap(({ name }) => ['-c', `mcp_servers.${name}.enabled=false`]),
    ]);
    this.switches = { args, ts: Date.now() };
    args.catch(() => (this.switches = null));
    return args;
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const startTime = performance.now();
    const model = request.model?.trim() || this.getDefaultModel();
    const outFile = join(tmpdir(), `mats-codex-${randomUUID()}.txt`);
    const prompt = formatMessagesForCli(request.messages, request.responseFormat ?? 'json');

    try {
      const stdout = await askCli(
        {
          bin: 'codex',
          loginCommand: 'codex login',
          semaphore: this.semaphore ?? cliSubprocessSemaphore,
          timeoutMs: request.timeoutMs ?? 90_000,
        },
        async (timeout) =>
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
              '-c',
              `model_reasoning_effort="${codexEffort()}"`,
              ...(await this.withoutHands()),
              '-c',
              'web_search="disabled"',
              '-o',
              outFile,
              '-m',
              model,
              '-',
            ],
            { timeout, stdin: prompt },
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

const CLAUDE_CODE_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'sonnet', label: 'Claude Sonnet (newest)', provider: 'claude-code', category: 'default' },
  { id: 'opus', label: 'Claude Opus (newest)', provider: 'claude-code', category: 'strong' },
  { id: 'haiku', label: 'Claude Haiku (newest)', provider: 'claude-code', category: 'fast' },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', provider: 'claude-code', category: 'default' },
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', provider: 'claude-code', category: 'strong' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', provider: 'claude-code', category: 'fast' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', provider: 'claude-code', category: 'strong' },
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
    return probeCliSignIn(
      {
        id: 'claude-code',
        label: this.name,
        bin: 'claude',
        loginCommand: 'claude auth login',
        helpUrl: 'https://code.claude.com/docs/en/setup',
        defaultModel: this.getDefaultModel(),
      },
      async () => {
        const { stdout } = await this.runner('claude', ['auth', 'status'], { timeout: CLI_STATUS_TIMEOUT_MS });
        const parsed = JSON.parse(stdout.trim()) as {
          loggedIn?: boolean;
          email?: string;
          subscriptionType?: string;
          planTier?: string;
        };
        const tier = parsed.planTier || parsed.subscriptionType || '';
        return {
          signedIn: parsed.loggedIn === true,
          account: `${parsed.email ?? 'Claude account'}${tier ? ` (${tier})` : ''}`,
        };
      },
    );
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
      '--strict-mcp-config',
      // The accounts connected on claude.ai are none of the servers that are left out by the line above.
      '--disallowedTools',
      'mcp__*',
      '--model',
      model,
    ];
    if (systemPrompt) {
      args.push('--system-prompt', systemPrompt);
    }
    args.push(userPrompt);

    const stdout = await askCli(
      {
        bin: 'claude',
        loginCommand: 'claude auth login',
        semaphore: this.semaphore ?? cliSubprocessSemaphore,
        timeoutMs: request.timeoutMs ?? 90_000,
      },
      // Its safe mode leaves out what the owner has added to it: their hooks would run at every question.
      (timeout) => this.runner('claude', args, { timeout, env: { CLAUDE_CODE_SAFE_MODE: '1' } }),
    );
    return {
      ...readClaudeCode(stdout, model),
      provider: 'claude-code',
      latencyMs: Math.round(performance.now() - startTime),
    };
  }
}

// ─── Antigravity CLI (`agy`) ───

const ANTIGRAVITY_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'gemini-4-neon-xhigh', label: 'Gemini Neon (XHigh)', provider: 'antigravity', category: 'strong' },
  { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)', provider: 'antigravity', category: 'strong' },
  { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)', provider: 'antigravity', category: 'strong' },
  { id: 'gemini-helium-xhigh', label: 'Gemini Helium (XHigh)', provider: 'antigravity', category: 'default' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)', provider: 'antigravity', category: 'fast' },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', provider: 'antigravity', category: 'strong' },
];

const AGY_MODEL_CACHE_TTL_MS = 10 * 60_000;

/** For this question only, and never saved. A deny beats every allow, and `strict` also refuses what has no rule of its own. */
const AGY_ONLY_ANSWERS = JSON.stringify({
  toolPermission: 'strict',
  permissions: { allow: [], ask: [], deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)'] },
});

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
    return probeCliSignIn(
      {
        id: 'antigravity',
        label: this.name,
        bin: 'agy',
        loginCommand: 'agy login',
        helpUrl: 'https://antigravity.google/docs/cli/install',
        defaultModel: this.getDefaultModel(),
      },
      async () => {
        const { stdout } = await this.runner('agy', ['login', '--status'], { timeout: CLI_STATUS_TIMEOUT_MS });
        return { signedIn: true, account: firstLine(stdout) ?? 'Signed in' };
      },
    );
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    if (this.modelCache && Date.now() - this.modelCache.ts < AGY_MODEL_CACHE_TTL_MS) {
      return this.modelCache.models;
    }

    try {
      const { stdout } = await this.runner('agy', ['models'], { timeout: CLI_STATUS_TIMEOUT_MS });
      const parsed: ProviderModelInfo[] = [];
      for (const line of stdout.split('\n')) {
        const [id = '', label] = line.split('\t').map((s) => s.trim());
        // Everything else it prints is a sentence.
        if (/^[a-z\d]+(?:[-.:][a-z\d]+)+$/i.test(id)) parsed.push({ id, label: label || id, provider: 'antigravity', category: inferAgyCategory(id) });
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

  async lacks(model: string): Promise<boolean> {
    await this.listModels();
    return this.modelCache !== null && !this.modelCache.models.some((m) => m.id === model);
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const startTime = performance.now();
    const model = request.model?.trim() || this.getDefaultModel();
    const prompt = formatMessagesForCli(request.messages, request.responseFormat ?? 'json');

    const stdout = await askCli(
      {
        bin: 'agy',
        loginCommand: 'agy login',
        semaphore: this.semaphore ?? cliSubprocessSemaphore,
        timeoutMs: request.timeoutMs ?? 90_000,
      },
      (timeout) =>
        this.runner(
          'agy',
          ['--output-format', 'json', '--disable-slash-commands', '--settings', AGY_ONLY_ANSWERS, '--model', model, '-p', prompt],
          { timeout },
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
