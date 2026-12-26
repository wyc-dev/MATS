// ─── The settings file ───
// Everything in .env can be left out: the page asks for what is needed. A value
// that makes no sense ends the program with a word about it, before anything
// is loaded.

import { z } from 'zod';
import { config as dotenvConfig } from 'dotenv';
import { execFileSync } from 'node:child_process';
import { envFilePath } from './env-file.ts';

dotenvConfig({ path: envFilePath() });

// On a Mac a secret can stay in the Keychain: NAME=!security find-generic-password …
// Only this one program is ever run, and never through a shell.
const SHELL_META_RE = /[;&|`$><\\()\r\n]/;

function tokenizeKeychainArgs(command: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (quote) return null;
  if (current) tokens.push(current);
  return tokens;
}

export function resolveCommandValues(env: Record<string, string | undefined> = process.env): void {
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && value.startsWith('!') && value.length > 1) {
      const cmd = value.slice(1).trim();
      if (!cmd.startsWith('security find-generic-password ') || SHELL_META_RE.test(cmd)) {
        console.warn(`[config] rejected unsafe !command for ${key} (only shell-free "security find-generic-password" is allowed)`);
        env[key] = '';
        continue;
      }
      const tokens = tokenizeKeychainArgs(cmd);
      if (!tokens || tokens.length < 3 || tokens[0] !== 'security' || tokens[1] !== 'find-generic-password') {
        console.warn(`[config] rejected malformed Keychain !command for ${key}`);
        env[key] = '';
        continue;
      }
      try {
        const raw = execFileSync('/usr/bin/security', tokens.slice(1), { encoding: 'utf-8', timeout: 5000 });
        const resolved = raw.split(/\r?\n/)[0]?.trim() ?? '';
        env[key] = resolved;
      } catch (err) {
        console.warn(`[config] failed to resolve Keychain !command for ${key}: ${err instanceof Error ? err.message : String(err)}`);
        env[key] = '';
      }
    }
  }
}
resolveCommandValues();

const envSchema = z.object({
  // Which AI, and which model of it. The keys can also be entered on the page.
  MATS_LLM_PROVIDER: z.enum(['ollama', 'openai', 'codex', 'claude-code', 'anthropic', 'antigravity', 'gemini']).optional(),
  OLLAMA_BASE_URL: z.string().url().default('http://localhost:11434'),
  OLLAMA_MODEL_DEFAULT: z.string().default('deepseek-v4.1-flash:cloud'),
  OPENAI_API_KEY: z.string().default(''),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  OPENAI_MODEL_DEFAULT: z.string().default('gpt-6-luna'),
  ANTHROPIC_API_KEY: z.string().default(''),
  ANTHROPIC_MODEL_DEFAULT: z.string().default('claude-sonnet-5-6'),
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL_DEFAULT: z.string().default('gemini-3.8-flash'),
  CODEX_MODEL_DEFAULT: z.string().default('gpt-6.2-sol'),
  CLAUDE_CODE_MODEL_DEFAULT: z.string().default('sonnet'),
  ANTIGRAVITY_MODEL_DEFAULT: z.string().default('gemini-4-hydrogen-medium'),

  // The account with real money.
  HYPERLIQUID_WALLET_ADDRESS: z.string().default(''),
  HYPERLIQUID_PRIVATE_KEY: z.string().default(''),

  // Practice money, and the loss limits for both kinds of money.
  PAPER_INITIAL_BALANCE: z.coerce.number().positive().default(1000),
  PAPER_MAX_DRAWDOWN_PCT: z.coerce.number().min(0).max(1).default(0.2),
  PAPER_DAILY_LOSS_LIMIT_PCT: z.coerce.number().min(0).max(1).default(0.05),

  API_PORT: z.coerce.number().int().positive().default(3456),
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
});

/** `npm start` (scripts/start.mjs) knows this number. */
const EXIT_BAD_SETTING = 4;

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  for (const issue of parsed.error.issues) console.error(`${issue.path.join('.')}: ${issue.message}`);
  process.exit(EXIT_BAD_SETTING);
}
const raw = parsed.data;

export const config = {
  ollama: { baseUrl: raw.OLLAMA_BASE_URL, modelDefault: raw.OLLAMA_MODEL_DEFAULT },
  providers: {
    preferred: raw.MATS_LLM_PROVIDER,
    openai: { apiKey: raw.OPENAI_API_KEY, baseUrl: raw.OPENAI_BASE_URL, modelDefault: raw.OPENAI_MODEL_DEFAULT },
    anthropic: { apiKey: raw.ANTHROPIC_API_KEY, modelDefault: raw.ANTHROPIC_MODEL_DEFAULT },
    gemini: { apiKey: raw.GEMINI_API_KEY, modelDefault: raw.GEMINI_MODEL_DEFAULT },
    codex: { modelDefault: raw.CODEX_MODEL_DEFAULT },
    claudeCode: { modelDefault: raw.CLAUDE_CODE_MODEL_DEFAULT },
    antigravity: { modelDefault: raw.ANTIGRAVITY_MODEL_DEFAULT },
  },
  realTrading: { hyperliquidWalletAddress: raw.HYPERLIQUID_WALLET_ADDRESS, hyperliquidPrivateKey: raw.HYPERLIQUID_PRIVATE_KEY },
  paper: { initialBalance: raw.PAPER_INITIAL_BALANCE },
  /** For practice and real money: a loss from which on nothing new is opened that day, and a fall after which MATS pauses. */
  limits: { dailyLossPct: raw.PAPER_DAILY_LOSS_LIMIT_PCT, fallPct: raw.PAPER_MAX_DRAWDOWN_PCT },
  system: { apiPort: raw.API_PORT, logLevel: raw.LOG_LEVEL, isProduction: raw.NODE_ENV === 'production' },
} as const;
