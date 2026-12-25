// ─── Configuration Management ───
// Validated, typed configuration with env overrides and sensible defaults

import { z } from 'zod';
import { config as dotenvConfig } from 'dotenv';
import { execFileSync } from 'node:child_process';
import { envFilePath } from './env-file.ts';

dotenvConfig({ path: envFilePath() });

// Restrict !command resolution strictly to macOS Keychain lookups via execFileSync
// (no shell interpretation, zero arbitrary command execution).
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

/** "false", "0", "no" and "off" mean no. (`z.coerce.boolean()` takes every text for a yes.) */
const onOff = (normally: boolean) =>
  z
    .string()
    .optional()
    .transform((text) => {
      const word = text?.trim().toLowerCase();
      return word ? !['false', '0', 'no', 'off'].includes(word) : normally;
    });

const envSchema = z.object({
  // Binance (optional — only used when exchange='binance')
  BINANCE_API_KEY: z.string().optional().default(''),
  BINANCE_WS_URL: z.string().url().default('wss://stream.binance.com:9443/ws'),
  BINANCE_FUTURES_WS_URL: z.string().url().default('wss://fstream.binance.com/ws'),
  BINANCE_REST_URL: z.string().url().default('https://api.binance.com'),
  BINANCE_FUTURES_REST_URL: z.string().url().default('https://fapi.binance.com'),

  // Ollama (Primary local/cloud LLM provider)
  OLLAMA_BASE_URL: z.string().url().default('http://localhost:11434'),
  OLLAMA_MODEL_DEFAULT: z.string().default('glm-5.3-flash:cloud'),

  // Multi-Provider AI configuration (all API keys optional; CLI OAuth uses official CLIs)
  MATS_LLM_PROVIDER: z
    .enum(['ollama', 'openai', 'codex', 'claude-code', 'anthropic', 'antigravity', 'gemini'])
    .optional(),
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  OPENAI_MODEL_DEFAULT: z.string().default('gpt-6-luna'),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  ANTHROPIC_MODEL_DEFAULT: z.string().default('claude-sonnet-5-6'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL_DEFAULT: z.string().default('gemini-3.8-flash'),
  CODEX_MODEL_DEFAULT: z.string().default('gpt-6.2-sol'),
  CLAUDE_CODE_MODEL_DEFAULT: z.string().default('sonnet'),
  ANTIGRAVITY_MODEL_DEFAULT: z.string().default('gemini-4-hydrogen-medium'),

  // Paper Trading
  PAPER_INITIAL_BALANCE: z.coerce.number().positive().default(1000),
  PAPER_MAX_POSITION_SIZE_PCT: z.coerce.number().min(0).max(1).default(0.20),
  PAPER_MAX_DRAWDOWN_PCT: z.coerce.number().min(0).max(1).default(0.20),
  PAPER_DAILY_LOSS_LIMIT_PCT: z.coerce.number().min(0).max(1).default(0.05),

  // Risk
  RISK_MAX_LEVERAGE: z.coerce.number().positive().default(1),
  RISK_STOP_LOSS_PCT: z.coerce.number().min(0).default(0.02),
  RISK_TAKE_PROFIT_PCT: z.coerce.number().min(0).default(0.05),
  RISK_TRAILING_STOP_PCT: z.coerce.number().min(0).default(0.015),
  RISK_VETO_THRESHOLD: z.coerce.number().min(0).max(1).default(0.85),

  // HACP
  // v2.0.73 S2.1: widened LLM thinking timeout 15s→30s for deeper reasoning
  HACP_PARALLEL_THINKING_TIMEOUT_MS: z.coerce.number().positive().default(30000),
  HACP_MAX_DEBATE_ROUNDS: z.coerce.number().int().positive().default(3),
  // v2.0.73 S2.2: consensus threshold 0.60→0.70 (stricter — requires direction consistency)
  HACP_CONSENSUS_THRESHOLD: z.coerce.number().min(0).max(1).default(0.50),
  HACP_TOTAL_TIMEOUT_MS: z.coerce.number().positive().default(120000),
  HACP_STAGGER_DELAY_MS: z.coerce.number().positive().default(4000),
  // Real Trading — Binance
  BINANCE_SECRET_KEY: z.string().optional().default(''),
  BINANCE_USE_FUTURES: onOff(true),

  // Real Trading — Hyperliquid
  HYPERLIQUID_WALLET_ADDRESS: z.string().optional().default(''),
  HYPERLIQUID_PRIVATE_KEY: z.string().optional().default(''),

  // System
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().positive().default(30000),
  DECISION_INTERVAL_MS: z.coerce.number().positive().default(60000),
  API_PORT: z.coerce.number().positive().default(3456),

  // Sigmoid·GA
  GA_POPULATION_SIZE: z.coerce.number().int().positive().default(20),
  GA_MUTATION_RATE: z.coerce.number().min(0).max(1).default(0.15),
  GA_CROSSOVER_RATE: z.coerce.number().min(0).max(1).default(0.70),

  // v2.0.58: Massive.com Options Data API key for Stocks/RWA options data layer
  MASSIVE_API_KEY: z.string().optional().default(''),

  // v2.0.870-P63: Options Playbook deterministic veto.
  // true = earnings/FOMC/high event risk still veto new positions (capital preservation);
  // false = disable the deterministic veto entirely (LLM judges all event risk).
  // OPEX alone NEVER vetoes since P63 — LLM judges breakout vs failure.
  OPTIONS_PLAYBOOK_VETO: onOff(true),

  // v2.0.873-P9-sltp-watch: Real SL/TP 本地兜底 watcher（#5 深挖——DRAM 單
  // price 真穿 SL 而 HL trigger 冇觸發 + 本地 check 死碼 = 雙裸奔）。
  // true = 每 cycle 用 HL 權威價檢查 real 倉位擊穿 SL/TP（HL trigger 存在時唔爭）;
  // false = 回滾（只靠 HL native trigger）。
  LOCAL_SLT_WATCH: onOff(true),

  // Telegram Bot for IM notifications
  TELEGRAM_BOT_API: z.string().optional().default(''),
  TELEGRAM_CHAT_ID: z.string().optional().default(''),

  // v2.0.138: EXP — Thesis Experience Vector Memory (Skeptics Phase 1.8a)
  EXP_ENABLED: onOff(false),
  EXP_EMBED_MODEL: z.string().default('Xenova/all-MiniLM-L6-v2'),
  EXP_EMBED_DIM: z.coerce.number().int().positive().default(384),
  // v2.0.843: EXP_MAX_RECORDS 1000 → 10,000. The ANN index (src/evolution/ann-index.ts)
  // keeps query latency O(Nprobe × bucketSize) instead of O(N), so 10k records
  // are feasible. Each record has 2-5 rationale vectors × 384 dims, so 10k records
  // = ~30k vectors. IVF with K=64 centroids + Nprobe=8 scans ~3.7k vectors per
  // query (~12% of brute-force) at >95% recall@10. Memory: ~46 MB for vectors.
  EXP_MAX_RECORDS: z.coerce.number().int().positive().default(10_000),
  EXP_MATCH_THRESHOLD: z.coerce.number().min(0).max(1).default(0.4), // v2.0.873-E2: 0.55→0.40（留一驗證: 0.40 → 98% 樣本有 ≥3 同向 match, 0.55 → 93%——降低 silent pass）
  EXP_WIN_PROB_THRESHOLD: z.coerce.number().min(0).max(1).default(0.6),
  EXP_LOSS_PROB_THRESHOLD: z.coerce.number().min(0).max(1).default(0.4),
  // v2.0.873-E1: 樣本時間衰減——近期樣本主導（同 shadow/OLR decay 一脈相承）
  // τ=168h(7日) 加權 + 硬 cutoff 336h(14日)——舊樣本 fade,唔再被 8 月初盈利時代綁架
  // 攻擊輪（2026-08-28 A1/A2 CRITICAL）: 下限 clamp——env=1e-9 → τ≈0 → 所有樣本
  // weight≈0 → EXP pWin 全滅 DoS。decay ≥1h、cutoff ≥24h 且 cutoff ≥ decay×2。
  EXP_TIME_DECAY_HOURS: z.coerce.number().min(1).max(24 * 30).default(168),
  EXP_TIME_CUTOFF_HOURS: z.coerce.number().min(24).max(24 * 60).default(336),
  EXP_DELTA_THRESHOLD: z.coerce.number().min(0).max(1).default(0.55),
  EXP_MIN_DELTA_SAMPLES: z.coerce.number().int().positive().default(2),
  EXP_DELTA_WIN_RATE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.6),
  EXP_DELTA_LOSS_RATE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.4),
  EXP_ALLOW_REVERSE: onOff(false), // v2.0.215: disabled — reverse direction creates feedback loop
  EXP_BREAKEVEN_IS: z.enum(['win', 'loss', 'exclude']).default('exclude'),
  EXP_SIMILARITY_MODE: z.enum(['asymmetric', 'symmetric']).default('asymmetric'),

  // v2.0.140: A2A Experience Digestion — 濃縮精簡向量做數據分類
  EXP_DIGEST_ENABLED: onOff(true),
  EXP_DIGEST_CLASSIFY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.72),
  EXP_DIGEST_CLUSTER_THRESHOLD: z.coerce.number().min(0).max(1).default(0.80),
  EXP_DIGEST_MIN_CLASS_SIZE: z.coerce.number().int().positive().default(2),
  EXP_DIGEST_CLASS_WIN_THRESHOLD: z.coerce.number().min(0).max(1).default(0.6),
  EXP_DIGEST_CLASS_LOSS_THRESHOLD: z.coerce.number().min(0).max(1).default(0.4),
  EXP_DIGEST_MAX_CACHE: z.coerce.number().int().positive().default(300),
  EXP_JSONL_PATH: z.string().default('data/exp/trades.jsonl'),
  EXP_EXPMD_PATH: z.string().default('data/EXP.md'),
  EXP_INCIDENTS_PATH: z.string().default('data/exp/incidents.jsonl'),
  EXP_REPAIR_ENABLED: onOff(true),
  EXP_REPAIR_MAX_RETRIES: z.coerce.number().int().positive().default(1),
  EXP_REPAIR_BACKOFF_MS: z.coerce.number().positive().default(800),
  // ─── RIL (Reason Intelligence Layer) — v2.0.141 ───
  RIL_ENABLED: onOff(true),
  RIL_CLUSTER_THRESHOLD: z.coerce.number().min(0).max(1).default(0.75),
  RIL_MIN_CLUSTER_SIZE: z.coerce.number().int().positive().default(3),
  RIL_MAX_PATTERNS_DISPLAY: z.coerce.number().int().positive().default(10),
  RIL_SIMILAR_TRADE_COUNT: z.coerce.number().int().positive().default(5),
  RIL_SUBTLE_DIFF_ENABLED: onOff(true),
  RIL_REBUILD_ON_STARTUP: onOff(true),
  RIL_MAX_CLUSTERS: z.coerce.number().int().positive().default(100),
});

/** `npm start` (scripts/start.mjs) knows this number. */
const EXIT_BAD_SETTING = 4;

function parseEnv() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    for (const issue of result.error.issues) {
      console.error(`${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(EXIT_BAD_SETTING);
  }
  return result.data;
}

const raw = parseEnv();

export const config = {
  binance: {
    apiKey: raw.BINANCE_API_KEY,
    wsUrl: raw.BINANCE_WS_URL,
    futuresWsUrl: raw.BINANCE_FUTURES_WS_URL,
    restUrl: raw.BINANCE_REST_URL,
    futuresRestUrl: raw.BINANCE_FUTURES_REST_URL,
  },
  ollama: {
    baseUrl: raw.OLLAMA_BASE_URL,
    modelDefault: raw.OLLAMA_MODEL_DEFAULT,
  },
  providers: {
    preferred: raw.MATS_LLM_PROVIDER,
    openai: {
      apiKey: raw.OPENAI_API_KEY,
      baseUrl: raw.OPENAI_BASE_URL,
      modelDefault: raw.OPENAI_MODEL_DEFAULT,
    },
    anthropic: {
      apiKey: raw.ANTHROPIC_API_KEY,
      modelDefault: raw.ANTHROPIC_MODEL_DEFAULT,
    },
    gemini: {
      apiKey: raw.GEMINI_API_KEY,
      modelDefault: raw.GEMINI_MODEL_DEFAULT,
    },
    codex: {
      modelDefault: raw.CODEX_MODEL_DEFAULT,
    },
    claudeCode: {
      modelDefault: raw.CLAUDE_CODE_MODEL_DEFAULT,
    },
    antigravity: {
      modelDefault: raw.ANTIGRAVITY_MODEL_DEFAULT,
    },
  },
  paper: {
    initialBalance: raw.PAPER_INITIAL_BALANCE,
    maxPositionSizePct: raw.PAPER_MAX_POSITION_SIZE_PCT,
    maxDrawdownPct: raw.PAPER_MAX_DRAWDOWN_PCT,
    dailyLossLimitPct: raw.PAPER_DAILY_LOSS_LIMIT_PCT,
  },
  risk: {
    maxLeverage: raw.RISK_MAX_LEVERAGE,
    stopLossPct: raw.RISK_STOP_LOSS_PCT,
    takeProfitPct: raw.RISK_TAKE_PROFIT_PCT,
    trailingStopPct: raw.RISK_TRAILING_STOP_PCT,
    vetoThreshold: raw.RISK_VETO_THRESHOLD,
  },
  hacp: {
    parallelThinkingTimeoutMs: raw.HACP_PARALLEL_THINKING_TIMEOUT_MS,
    maxDebateRounds: raw.HACP_MAX_DEBATE_ROUNDS,
    consensusThreshold: raw.HACP_CONSENSUS_THRESHOLD,
    totalTimeoutMs: raw.HACP_TOTAL_TIMEOUT_MS,
    staggerDelayMs: raw.HACP_STAGGER_DELAY_MS,
  },
  realTrading: {
    binanceSecretKey: raw.BINANCE_SECRET_KEY,
    binanceUseFutures: raw.BINANCE_USE_FUTURES,
    hyperliquidWalletAddress: raw.HYPERLIQUID_WALLET_ADDRESS,
    hyperliquidPrivateKey: raw.HYPERLIQUID_PRIVATE_KEY,
  },
  system: {
    logLevel: raw.LOG_LEVEL,
    nodeEnv: raw.NODE_ENV,
    heartbeatIntervalMs: raw.HEARTBEAT_INTERVAL_MS,
    decisionIntervalMs: raw.DECISION_INTERVAL_MS,
    apiPort: raw.API_PORT,
    isProduction: raw.NODE_ENV === 'production',
    isDevelopment: raw.NODE_ENV === 'development',
  },
  ga: {
    populationSize: raw.GA_POPULATION_SIZE,
    mutationRate: raw.GA_MUTATION_RATE,
    crossoverRate: raw.GA_CROSSOVER_RATE,
  },
  // v2.0.58: Massive.com Options Data key
  massiveApiKey: raw.MASSIVE_API_KEY,
  // v2.0.870-P63: Options Playbook deterministic veto (earnings/FOMC/high only; OPEX never vetoes)
  optionsPlaybookVeto: raw.OPTIONS_PLAYBOOK_VETO,
  // v2.0.138: EXP thesis-experience vector memory
  exp: {
    enabled: raw.EXP_ENABLED,
    embedModel: raw.EXP_EMBED_MODEL,
    embedDim: raw.EXP_EMBED_DIM,
    maxRecords: raw.EXP_MAX_RECORDS,
    matchThreshold: raw.EXP_MATCH_THRESHOLD,
    winProbThreshold: raw.EXP_WIN_PROB_THRESHOLD,
    lossProbThreshold: raw.EXP_LOSS_PROB_THRESHOLD,
    // v2.0.873-E1: 時間衰減（同 shadow/OLR 一脈相承）
    timeDecayHours: raw.EXP_TIME_DECAY_HOURS,
    timeCutoffHours: raw.EXP_TIME_CUTOFF_HOURS,
    deltaThreshold: raw.EXP_DELTA_THRESHOLD,
    minDeltaSamples: raw.EXP_MIN_DELTA_SAMPLES,
    deltaWinRateThreshold: raw.EXP_DELTA_WIN_RATE_THRESHOLD,
    deltaLossRateThreshold: raw.EXP_DELTA_LOSS_RATE_THRESHOLD,
    allowReverse: raw.EXP_ALLOW_REVERSE,
    breakevenIs: raw.EXP_BREAKEVEN_IS,
    similarityMode: raw.EXP_SIMILARITY_MODE,
    jsonlPath: raw.EXP_JSONL_PATH,
    expMdPath: raw.EXP_EXPMD_PATH,
    incidentsPath: raw.EXP_INCIDENTS_PATH,
    repair: {
      enabled: raw.EXP_REPAIR_ENABLED,
      maxRetries: raw.EXP_REPAIR_MAX_RETRIES,
      backoffMs: raw.EXP_REPAIR_BACKOFF_MS,
    },
    // v2.0.140: A2A Experience Digestion (三層經驗消化)
    digest: {
      enabled: raw.EXP_DIGEST_ENABLED,
      classifyThreshold: raw.EXP_DIGEST_CLASSIFY_THRESHOLD,
      clusterThreshold: raw.EXP_DIGEST_CLUSTER_THRESHOLD,
      minClassSize: raw.EXP_DIGEST_MIN_CLASS_SIZE,
      classWinThreshold: raw.EXP_DIGEST_CLASS_WIN_THRESHOLD,
      classLossThreshold: raw.EXP_DIGEST_CLASS_LOSS_THRESHOLD,
      maxDigestCache: raw.EXP_DIGEST_MAX_CACHE,
    } as const,
    /** Per-symbol asset-category override. Symbols not listed are inferred by assetCategory(). */
    assetCategoryMap: {
      BTC: 'crypto',
      ETH: 'crypto',
      'xyz:MU': 'equity',
      'xyz:SILVER': 'commodity',
      XAU: 'commodity',
      SILVER: 'commodity',
    } as Record<string, 'crypto' | 'commodity' | 'equity' | 'forex' | 'other'>,
  },
  // ─── RIL (Reason Intelligence Layer) — v2.0.141 ───
  ril: {
    enabled: raw.RIL_ENABLED ?? true,
    clusterThreshold: raw.RIL_CLUSTER_THRESHOLD ?? 0.75,
    minClusterSize: raw.RIL_MIN_CLUSTER_SIZE ?? 3,
    maxPatternsDisplay: raw.RIL_MAX_PATTERNS_DISPLAY ?? 10,
    similarTradeCount: raw.RIL_SIMILAR_TRADE_COUNT ?? 5,
    subtleDiffEnabled: raw.RIL_SUBTLE_DIFF_ENABLED ?? true,
    rebuildOnStartup: raw.RIL_REBUILD_ON_STARTUP ?? true,
    maxClusters: raw.RIL_MAX_CLUSTERS ?? 100,
  } as const,
  // ─── Telegram (IM notifications) — v2.0.214 ───
  telegram: {
    botApi: raw.TELEGRAM_BOT_API ?? '',
    chatId: raw.TELEGRAM_CHAT_ID ?? '',
  } as const,
} as const;

