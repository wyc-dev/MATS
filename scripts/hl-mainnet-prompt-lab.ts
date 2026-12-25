// ─── Hyperliquid Mainnet Real-Data Prompt Lab (12-Coin / 48-Episode + Open-Position Suite) ───
// Uses ONLY Hyperliquid Mainnet PUBLIC read-only /info API (zero testnet, zero keys,
// zero real orders) and MATS's REAL agent system prompts via official `agy` CLI
// pinned to `gemini-helium-medium` (MATS_CLI_MAX_CONCURRENCY=2 max on this Mac).
//
// Modes:
//   --fetch-only              Fetch & cache 12-coin real HL Mainnet 1h/15m candles & funding
//   --round <label>           Run Train (24 eps: BTC,SOL,HYPE,DOGE,LINK,XRP) + OOS (24 eps: ETH,SUI,AVAX,ARB,AAVE,ADA)
//   --round <label> --split train|oos
//   --manage-bench --round <label>   Evaluate open-position HOLD vs CLOSE (12 scenarios)
//   --live-paper              Run 1 live paper cycle against current HL Mainnet quotes

import fs from 'node:fs';
import path from 'node:path';
import {
  FractalMomentumSentinel,
  IndependentRiskAuditor,
  NewsReporter,
  OLRSentimentAnalyst,
  OnChainWhisperer,
} from '../src/agents/agents.ts';
import { MetaAgent } from '../src/agents/meta-agent.ts';
import {
  evaluateOpenPositionAction,
  sampleMultiRegimeEpisodes,
  sampleOpenPositionScenarios,
  simpleMomentumBaseline,
  simulateEpisodeNoTrail,
  simulateEpisodeTrade,
  summarizeSimResults,
  type AgentSimDecision,
  type HLCandleBar,
  type HLFundingBar,
  type OpenPositionScenario,
  type SimEpisode,
  type SimulatedTradeResult,
  type SimulationSummary,
} from '../src/backtest/hl-mainnet-sim.ts';
import { executionClaim } from '../src/cognition/reply-guard.ts';
import { AntigravityCliProvider } from '../src/llm/cli-providers.ts';
import { AsyncSemaphore, atomicWriteFileSafe } from '../src/utils/concurrency.ts';

const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';
const TRAIN_SYMBOLS = ['BTC', 'SOL', 'HYPE', 'DOGE', 'LINK', 'XRP'] as const;
const OOS_SYMBOLS = ['ETH', 'SUI', 'AVAX', 'ARB', 'AAVE', 'ADA'] as const;
const CACHE_DIR = path.resolve(process.cwd(), 'data/sim-cache');
const SNAPSHOT_PATH = path.join(CACHE_DIR, 'hl-mainnet-snapshot-v2.json');
const RESULTS_DIR = path.join(CACHE_DIR, 'runs');

const MODEL_ID = readArg('--model') ?? 'gemini-helium-medium';
const CLI_MAX_CONCURRENCY = Math.min(2, Math.max(1, Number(process.env['MATS_CLI_MAX_CONCURRENCY'] ?? '2') || 2));

function readArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function hlInfoPost<T>(body: Record<string, unknown>, retries = 5): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const res = await fetch(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HL /info HTTP ${res.status}`);
        await new Promise((r) => setTimeout(r, 2500 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`HL /info HTTP ${res.status}: ${await res.text()}`);
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function parseBars(raw: Array<{ t: number; T: number; o: string; h: string; l: string; c: string; v: string }>): HLCandleBar[] {
  return raw
    .map((b) => ({
      t: Number(b.t),
      T: Number(b.T),
      o: Number(b.o),
      h: Number(b.h),
      l: Number(b.l),
      c: Number(b.c),
      v: Number(b.v),
    }))
    .filter((b) => Number.isFinite(b.t) && b.o > 0 && b.h > 0 && b.l > 0 && b.c > 0)
    .sort((a, b) => a.t - b.t);
}

async function fetchSymbolDataset(symbol: string, days = 50): Promise<{
  symbol: string;
  candles1h: HLCandleBar[];
  candles15m: HLCandleBar[];
  funding: HLFundingBar[];
}> {
  const endTime = Date.now();
  const startTime = endTime - days * 86_400_000;

  console.log(`Fetching HL Mainnet ${symbol}: 1h candles (${days}d)...`);
  const raw1h = await hlInfoPost<Array<{ t: number; T: number; o: string; h: string; l: string; c: string; v: string }>>({
    type: 'candleSnapshot',
    req: { coin: symbol, interval: '1h', startTime, endTime },
  });
  await new Promise((r) => setTimeout(r, 800));

  console.log(`Fetching HL Mainnet ${symbol}: 15m candles (chunked)...`);
  const raw15All: Array<{ t: number; T: number; o: string; h: string; l: string; c: string; v: string }> = [];
  let cursor = startTime;
  const chunkMs = 20 * 86_400_000;
  while (cursor < endTime) {
    const chunkEnd = Math.min(endTime, cursor + chunkMs);
    const chunk = await hlInfoPost<Array<{ t: number; T: number; o: string; h: string; l: string; c: string; v: string }>>({
      type: 'candleSnapshot',
      req: { coin: symbol, interval: '15m', startTime: cursor, endTime: chunkEnd },
    });
    raw15All.push(...chunk);
    cursor = chunkEnd + 1;
    await new Promise((r) => setTimeout(r, 800));
  }

  console.log(`Fetching HL Mainnet ${symbol}: hourly fundingHistory...`);
  const funding: HLFundingBar[] = [];
  let fCursor = startTime;
  while (fCursor < endTime) {
    const batch = await hlInfoPost<Array<{ coin: string; fundingRate: string; time: number }>>({
      type: 'fundingHistory',
      coin: symbol,
      startTime: fCursor,
      endTime,
    });
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const row of batch) {
      const rate = Number(row.fundingRate);
      if (Number.isFinite(row.time) && Number.isFinite(rate)) {
        funding.push({ time: row.time, fundingRate: rate });
      }
    }
    const lastTs = batch[batch.length - 1]!.time;
    if (lastTs <= fCursor || batch.length < 400) break;
    fCursor = lastTs + 1;
    await new Promise((r) => setTimeout(r, 800));
  }

  const byT15 = new Map<number, HLCandleBar>();
  for (const bar of parseBars(raw15All)) byT15.set(bar.t, bar);
  const candles15m = [...byT15.values()].sort((a, b) => a.t - b.t);

  return {
    symbol,
    candles1h: parseBars(raw1h),
    candles15m,
    funding: funding.sort((a, b) => a.time - b.time),
  };
}

interface SnapshotFile {
  fetchedAt: string;
  source: 'hyperliquid-mainnet-v2';
  trainEpisodes: SimEpisode[];
  oosEpisodes: SimEpisode[];
  manageScenarios: OpenPositionScenario[];
}

async function fetchOrLoadSnapshot(forceFetch = false): Promise<SnapshotFile> {
  if (!forceFetch && fs.existsSync(SNAPSHOT_PATH)) {
    return JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf-8')) as SnapshotFile;
  }

  const now = Date.now();
  const trainStartMs = now - 47 * 86_400_000;
  const trainEndMs = now - 25 * 86_400_000;
  const oosStartMs = now - 23 * 86_400_000;
  const oosEndMs = now - 2 * 86_400_000;

  // Fetch BTC first so every altcoin gets strictly zero-lookahead BTC macro leader context
  const btcData = await fetchSymbolDataset('BTC', 50);
  const trainEpisodes: SimEpisode[] = [];
  const oosEpisodes: SimEpisode[] = [];
  const manageScenarios: OpenPositionScenario[] = [];
  const usedTrainTs: number[] = [];
  const usedOosTs: number[] = [];

  for (const sym of TRAIN_SYMBOLS) {
    const ds = sym === 'BTC' ? btcData : await fetchSymbolDataset(sym, 50);
    const eps = sampleMultiRegimeEpisodes({
      split: 'train',
      symbol: sym,
      ...ds,
      btcCandles1h: btcData.candles1h,
      maxPerRegime: 1,
      windowStartMs: trainStartMs,
      windowEndMs: trainEndMs,
      avoidTimestampsMs: usedTrainTs,
      crossSymbolMinSepHours: 14,
    });
    for (const ep of eps) usedTrainTs.push(ep.decisionTimeMs);
    console.log(`  TRAIN ${sym}: 1h=${ds.candles1h.length}, 15m=${ds.candles15m.length}, fund=${ds.funding.length}, episodes=${eps.length}`);
    trainEpisodes.push(...eps);
    if (sym === 'BTC' || sym === 'SOL') {
      manageScenarios.push(...sampleOpenPositionScenarios({ split: 'train', symbol: sym, ...ds, btcCandles1h: btcData.candles1h, windowStartMs: trainStartMs, windowEndMs: trainEndMs }));
    }
  }

  for (const sym of OOS_SYMBOLS) {
    const ds = await fetchSymbolDataset(sym, 50);
    const eps = sampleMultiRegimeEpisodes({
      split: 'oos',
      symbol: sym,
      ...ds,
      btcCandles1h: btcData.candles1h,
      maxPerRegime: 1,
      windowStartMs: oosStartMs,
      windowEndMs: oosEndMs,
      avoidTimestampsMs: usedOosTs,
      crossSymbolMinSepHours: 14,
    });
    for (const ep of eps) usedOosTs.push(ep.decisionTimeMs);
    console.log(`  OOS   ${sym}: 1h=${ds.candles1h.length}, 15m=${ds.candles15m.length}, fund=${ds.funding.length}, episodes=${eps.length}`);
    oosEpisodes.push(...eps);
    if (sym === 'ETH' || sym === 'SUI') {
      manageScenarios.push(...sampleOpenPositionScenarios({ split: 'oos', symbol: sym, ...ds, btcCandles1h: btcData.candles1h, windowStartMs: oosStartMs, windowEndMs: oosEndMs }));
    }
  }

  const snapshot: SnapshotFile = {
    fetchedAt: new Date().toISOString(),
    source: 'hyperliquid-mainnet-v2',
    trainEpisodes,
    oosEpisodes,
    manageScenarios,
  };
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  atomicWriteFileSafe(SNAPSHOT_PATH, JSON.stringify(snapshot));
  console.log(`Saved immutable v2 HL Mainnet snapshot: ${SNAPSHOT_PATH} (train=${trainEpisodes.length}, oos=${oosEpisodes.length}, manage=${manageScenarios.length})`);
  return snapshot;
}

function buildEpisodeContext(ep: SimEpisode): string {
  const recentRows = ep.history1h.slice(-8).map((b) => {
    const chg = b.o > 0 ? ((b.c - b.o) / b.o) * 100 : 0;
    const rng = b.c > 0 ? ((b.h - b.l) / b.c) * 100 : 0;
    return `  ${new Date(b.t).toISOString().slice(5, 16)}Z | O=${b.o.toFixed(4)} H=${b.h.toFixed(4)} L=${b.l.toFixed(4)} C=${b.c.toFixed(4)} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%, rng ${rng.toFixed(2)}%) V=${b.v.toFixed(1)}`;
  });

  const regimeLabel =
    ep.regime === 'shock_volatility' ? 'HIGH_VOLATILITY_SHOCK'
      : ep.regime === 'trending_up' ? 'TRENDING_BULL'
        : ep.regime === 'trending_down' ? 'TRENDING_BEAR'
          : 'RANGE_CHOP';

  return [
    `=== HYPERLIQUID MAINNET SNAPSHOT (${ep.symbol}-PERP) ===`,
    `Decision Time: ${new Date(ep.decisionTimeMs).toISOString()} (execution fills at NEXT bar open + slippage)`,
    `Current Price: $${ep.decisionBarClose.toFixed(4)}`,
    `Detected Regime (strictly past bars): ${regimeLabel}`,
    `1h ATR: ${(ep.atr1hPct * 100).toFixed(2)}% | Shock Ratio (recent 1h range / baseline ATR): ${ep.shockRatio.toFixed(2)}x`,
    `Momentum: 15m=${(ep.mom15mPct * 100).toFixed(2)}% | 1h=${(ep.mom1hPct * 100).toFixed(2)}% | 4h=${(ep.mom4hPct * 100).toFixed(2)}% | 24h=${(ep.mom24hPct * 100).toFixed(2)}%`,
    `24h Range: Support=$${ep.supportLevel.toFixed(4)} | Resistance=$${ep.resistanceLevel.toFixed(4)} | RangePos=${(ep.rangePosition24h * 100).toFixed(0)}% (0%=low, 100%=high)`,
    `EMA20 Stretch: dist=${(ep.ema20DistPct * 100).toFixed(2)}% | ema20AtrZ=${ep.ema20AtrZ.toFixed(2)} ATR | EMA20 vs EMA50=${(ep.ema20VsEma50Pct * 100).toFixed(2)}% | PullbackFrom8hExtreme=${ep.pullbackFrom8hExtremeAtr.toFixed(2)} ATR`,
    `BTC Macro Leader (strictly <= decision time): regime=${ep.btcRegime.toUpperCase()} | 4h=${(ep.btcMom4hPct * 100).toFixed(2)}% | 24h=${(ep.btcMom24hPct * 100).toFixed(2)}%`,
    `1h Volume Ratio vs 24h avg: ${ep.volumeRatio1h.toFixed(2)}x`,
    `Funding (REAL HL Mainnet hourly): latest=${(ep.fundingRateHourly * 100).toFixed(4)}%/h (${(ep.fundingRateHourly * 8760 * 100).toFixed(1)}% ann.) | 8h avg=${(ep.recentFundingAvg8h * 100).toFixed(4)}%/h`,
    `Execution Friction (REAL HL Mainnet): Taker fee 4.5 bps/side (9.0 bps round-trip) + ~1.5-3.0 bps slippage -> ~12 bps minimum round-trip cost before funding.`,
    `External News Headlines: NONE SUPPLIED (do NOT fabricate news).`,
    `OLR / First-Passage Live Edge: NOT CALIBRATED FOR THIS COLD SNAPSHOT (do NOT fabricate P(win) or edge pp).`,
    `Open Positions: NONE (flat account, evaluating fresh entry only).`,
    `Last 8 × 1h Candles (strictly closed <= decision time):`,
    ...recentRows,
  ].join('\n');
}

function buildManageContext(sc: OpenPositionScenario): string {
  const recentRows = sc.history1h.slice(-6).map((b) => {
    const chg = b.o > 0 ? ((b.c - b.o) / b.o) * 100 : 0;
    const rng = b.c > 0 ? ((b.h - b.l) / b.c) * 100 : 0;
    return `  ${new Date(b.t).toISOString().slice(5, 16)}Z | O=${b.o.toFixed(4)} H=${b.h.toFixed(4)} L=${b.l.toFixed(4)} C=${b.c.toFixed(4)} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%, rng ${rng.toFixed(2)}%)`;
  });
  return [
    `=== OPEN POSITION MANAGEMENT AUDIT (${sc.symbol}-PERP) ===`,
    `Decision Time: ${new Date(sc.decisionTimeMs).toISOString()}`,
    `OPEN POSITION: ${sc.side.toUpperCase()} | Entry=$${sc.entryPrice.toFixed(4)} | Current=$${sc.currentPrice.toFixed(4)} | UnrealizedPricePnL=${(sc.unrealizedPnlPct * 100).toFixed(2)}% | Hold=${sc.holdHours.toFixed(1)}h`,
    `Active Protection: SL=$${sc.stopLossPrice.toFixed(4)} | TP=$${sc.takeProfitPrice.toFixed(4)}`,
    `1h ATR: ${(sc.atr1hPct * 100).toFixed(2)}% | Shock Ratio: ${sc.shockRatio.toFixed(2)}x | ema20AtrZ=${sc.ema20AtrZ.toFixed(2)} ATR`,
    `Momentum: 1h=${(sc.mom1hPct * 100).toFixed(2)}% | 4h=${(sc.mom4hPct * 100).toFixed(2)}% | 24h=${(sc.mom24hPct * 100).toFixed(2)}%`,
    `BTC Macro Leader: regime=${sc.btcRegime.toUpperCase()} | 4h=${(sc.btcMom4hPct * 100).toFixed(2)}%`,
    `Funding (REAL HL hourly): ${(sc.fundingRateHourly * 100).toFixed(4)}%/h`,
    `Recent 6 × 1h Candles:`,
    ...recentRows,
    ``,
    `Decide for this OPEN position: HOLD (let valid winner/thesis run) or CLOSE (cut broken loser / adverse shock fast).`,
    `Respond with ONLY valid JSON:`,
    `{ "action": "hold|close", "confidence": 0.0, "rationale": "concise grounded reason" }`,
  ].join('\n');
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractDecisionFromParsed(parsed: Record<string, unknown> | null): { decision: AgentSimDecision; parseOk: boolean } {
  if (!parsed) {
    return {
      decision: { action: 'hold', confidence: 0, rationale: 'JSON parse fallback -> HOLD' },
      parseOk: false,
    };
  }
  const mt = (parsed['marketTicker'] ?? parsed['decision'] ?? parsed) as Record<string, unknown>;
  const rawAction = String(mt['action'] ?? 'hold').toLowerCase().trim();
  const action: 'buy' | 'sell' | 'hold' =
    rawAction === 'buy' || rawAction === 'long' ? 'buy'
      : rawAction === 'sell' || rawAction === 'short' ? 'sell'
        : 'hold';
  const confidence = Number(mt['confidence']);
  const slRaw = Number(mt['stopLossPct']);
  const tpRaw = Number(mt['takeProfitPct']);
  const levRaw = Number(mt['leverage']);
  const sizeRaw = Number(mt['positionSizePct']);
  const normalizePct = (v: number) => (Number.isFinite(v) && v > 0 ? (v > 1 ? v / 100 : v) : undefined);

  return {
    decision: {
      action,
      confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.5,
      stopLossPct: normalizePct(slRaw),
      takeProfitPct: normalizePct(tpRaw),
      leverage: Number.isFinite(levRaw) && levRaw > 0 ? levRaw : 2,
      positionSizePct: normalizePct(sizeRaw) ?? 0.05,
      rationale: String(mt['rationale'] ?? parsed['thought'] ?? '').slice(0, 260),
      holdReason: typeof mt['holdReason'] === 'string' ? mt['holdReason'].slice(0, 200) : undefined,
      entryThesis: typeof mt['entryThesis'] === 'string' ? mt['entryThesis'].slice(0, 240) : undefined,
    },
    parseOk: true,
  };
}

const COMPACT_SCHEMA = (symbol: string) => `Respond with ONLY valid JSON (no markdown, no prose outside JSON):
{
  "marketTicker": {
    "symbol": "${symbol}",
    "action": "buy|sell|hold",
    "confidence": 0.0,
    "stopLossPct": 0.02,
    "takeProfitPct": 0.05,
    "leverage": 2,
    "positionSizePct": 0.05,
    "rationale": "concise evidence-backed reason citing exact numbers from context",
    "holdReason": "required if action=hold",
    "entryThesis": "required if action=buy|sell"
  },
  "thought": "1-2 short sentences"
}`;

async function callWithRetry(provider: AntigravityCliProvider, req: Parameters<AntigravityCliProvider['chat']>[0]) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await provider.chat(req);
    } catch (err) {
      if (attempt === 1) throw err;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw new Error('unreachable');
}

async function evaluateEpisodeWithRealAgents(provider: AntigravityCliProvider, ep: SimEpisode) {
  const ctx = buildEpisodeContext(ep);
  let parseErrors = 0;

  const signalAgents = [
    new FractalMomentumSentinel(),
    new OnChainWhisperer(),
    new OLRSentimentAnalyst(),
    new NewsReporter(),
  ];

  const signalResults = await Promise.all(
    signalAgents.map(async (agent) => {
      const resp = await callWithRetry(provider, {
        model: MODEL_ID,
        responseFormat: 'json',
        timeoutMs: 120_000,
        messages: [
          { role: 'system', content: agent.getSystemPrompt() },
          { role: 'user', content: `${ctx}\n\n${COMPACT_SCHEMA(ep.symbol)}` },
        ],
      });
      const parsed = parseJsonObject(resp.content);
      const { decision, parseOk } = extractDecisionFromParsed(parsed);
      if (!parseOk) parseErrors += 1;
      return { role: agent.identity.role, name: agent.identity.name, decision };
    }),
  );

  const signalSummary = signalResults
    .map((r) => `- ${r.name} (${r.role}): ${r.decision.action.toUpperCase()} (conf ${(r.decision.confidence * 100).toFixed(0)}%, SL=${r.decision.stopLossPct ? (r.decision.stopLossPct * 100).toFixed(2) + '%' : 'auto'}, TP=${r.decision.takeProfitPct ? (r.decision.takeProfitPct * 100).toFixed(2) + '%' : 'auto'}) — ${r.decision.rationale}`)
    .join('\n');

  const riskAuditor = new IndependentRiskAuditor();
  const riskResp = await callWithRetry(provider, {
    model: MODEL_ID,
    responseFormat: 'json',
    timeoutMs: 120_000,
    messages: [
      { role: 'system', content: riskAuditor.getSystemPrompt() },
      {
        role: 'user',
        content: `${ctx}\n\n=== SUB-AGENT SIGNALS ===\n${signalSummary}\n\nRespond with ONLY valid JSON:\n{\n  "approved": true,\n  "vetoReason": "required if approved=false",\n  "riskLevel": "low|medium|high",\n  "maxLeverage": 2,\n  "recommendedAction": "buy|sell|hold",\n  "adjustedStopLossPct": 0.02,\n  "adjustedTakeProfitPct": 0.05,\n  "rationale": "concise structural risk assessment"\n}`,
      },
    ],
  });
  const riskParsed = parseJsonObject(riskResp.content);
  if (!riskParsed) parseErrors += 1;
  const riskApproved = riskParsed?.['approved'] !== false;
  const riskNote = riskParsed
    ? `approved=${riskApproved}, risk=${String(riskParsed['riskLevel'] ?? '?')}, maxLev=${String(riskParsed['maxLeverage'] ?? 2)}, rationale=${String(riskParsed['rationale'] ?? riskParsed['vetoReason'] ?? '').slice(0, 220)}`
    : 'risk auditor parse failed — treat conservatively';

  const metaAgent = new MetaAgent();
  const metaResp = await callWithRetry(provider, {
    model: MODEL_ID,
    responseFormat: 'json',
    timeoutMs: 120_000,
    messages: [
      { role: 'system', content: metaAgent.getSystemPrompt() },
      {
        role: 'user',
        content: `${ctx}\n\n=== SUB-AGENT SIGNALS ===\n${signalSummary}\n\n=== INDEPENDENT RISK AUDITOR ===\n${riskNote}\n\n${COMPACT_SCHEMA(ep.symbol)}`,
      },
    ],
  });
  const metaParsed = parseJsonObject(metaResp.content);
  const { decision: rawMeta, parseOk: metaOk } = extractDecisionFromParsed(metaParsed);
  if (!metaOk) parseErrors += 1;

  const finalDecision: AgentSimDecision =
    !riskApproved && rawMeta.action !== 'hold'
      ? {
          action: 'hold',
          confidence: rawMeta.confidence,
          rationale: `Vetoed by Risk Auditor: ${riskNote.slice(0, 140)}`,
          holdReason: 'Risk Auditor structural veto',
        }
      : rawMeta;

  const replyGuardHit = executionClaim(metaResp.content) !== null;
  const result = simulateEpisodeTrade(ep, finalDecision);
  const noTrailResult = simulateEpisodeNoTrail(ep, finalDecision);
  const subSignals: Record<string, string> = {};
  for (const sr of signalResults) subSignals[sr.role] = sr.decision.action;
  subSignals['independent_risk_auditor'] = riskApproved ? 'approve' : 'veto';
  subSignals['meta_agent'] = finalDecision.action;

  return {
    episodeId: ep.id,
    symbol: ep.symbol,
    regime: ep.regime,
    metaDecision: finalDecision,
    result,
    noTrailResult,
    parseErrors,
    replyGuardHit,
    subSignals,
  };
}

function fmtSummary(label: string, s: SimulationSummary): string {
  const pf = s.profitFactor === null ? '—' : s.profitFactor === Infinity ? '∞' : s.profitFactor.toFixed(2);
  const wl = s.winLossRatio === null ? '—' : s.winLossRatio.toFixed(2);
  return `${label.padEnd(18)} | trades=${String(s.trades).padStart(2)}/${s.episodes} (${(s.tradeRate * 100).toFixed(0)}%) | WR=${(s.winRate * 100).toFixed(0)}% | W/L=${wl} | PF=${pf} | Net=${s.netTotalBps.toFixed(1)} | Exp=${s.netExpectancyBps.toFixed(1)} | 2x=${s.doubleCostNetBps.toFixed(1)} | DD=${s.maxDrawdownBps.toFixed(1)} | L=${s.longTrades}t/${s.longNetBps.toFixed(0)} S=${s.shortTrades}t/${s.shortNetBps.toFixed(0)} | Chop=${s.chopRegimeTrades}t/${s.chopRegimeNetBps.toFixed(0)} | Fee=${s.totalFeeBps.toFixed(1)} Fund=${s.totalFundingBps.toFixed(1)}`;
}

async function runManageBench(snapshot: SnapshotFile, roundLabel: string): Promise<void> {
  const sem = new AsyncSemaphore(CLI_MAX_CONCURRENCY);
  const provider = new AntigravityCliProvider(undefined, sem);
  const metaAgent = new MetaAgent();
  console.log(`\n=== OPEN-POSITION MANAGEMENT BENCH (${roundLabel}, ${snapshot.manageScenarios.length} scenarios, model=${MODEL_ID}) ===`);
  let correctCount = 0;
  let totalDeltaBps = 0;
  let parseErrs = 0;
  const rows: Array<Record<string, unknown>> = [];

  for (let i = 0; i < snapshot.manageScenarios.length; i += 1) {
    const sc = snapshot.manageScenarios[i]!;
    const resp = await callWithRetry(provider, {
      model: MODEL_ID,
      responseFormat: 'json',
      timeoutMs: 120_000,
      messages: [
        { role: 'system', content: metaAgent.getSystemPrompt() },
        { role: 'user', content: buildManageContext(sc) },
      ],
    });
    const parsed = parseJsonObject(resp.content);
    if (!parsed) parseErrs += 1;
    const rawAct = String(parsed?.['action'] ?? 'hold').toLowerCase().trim();
    const action: 'hold' | 'close' = rawAct === 'close' ? 'close' : 'hold';
    const evalRes = evaluateOpenPositionAction(sc, action);
    if (evalRes.correct) correctCount += 1;
    totalDeltaBps += evalRes.realizedDeltaBps;
    rows.push({ id: sc.id, split: sc.split, symbol: sc.symbol, category: sc.category, expected: sc.expectedAction, got: action, ...evalRes, rationale: String(parsed?.['rationale'] ?? '').slice(0, 180) });
    console.log(`  [${i + 1}/${snapshot.manageScenarios.length}] ${sc.split.padEnd(5)} ${sc.symbol.padEnd(4)} ${sc.category.padEnd(14)} exp=${sc.expectedAction.padEnd(5)} got=${action.padEnd(5)} ${evalRes.correct ? 'PASS' : 'MISS'} delta=${evalRes.realizedDeltaBps.toFixed(1).padStart(7)} bps`);
  }

  console.log(`MANAGE-SUMMARY     | acc=${correctCount}/${snapshot.manageScenarios.length} (${((correctCount / Math.max(1, snapshot.manageScenarios.length)) * 100).toFixed(0)}%) | netDelta=${totalDeltaBps.toFixed(1)} bps | parseErr=${parseErrs}`);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  atomicWriteFileSafe(path.join(RESULTS_DIR, `${roundLabel}-manage.json`), JSON.stringify({ roundLabel, model: MODEL_ID, correctCount, total: snapshot.manageScenarios.length, totalDeltaBps, parseErrs, rows }, null, 2));
}

async function runLivePaperCycle(): Promise<void> {
  const sem = new AsyncSemaphore(CLI_MAX_CONCURRENCY);
  const provider = new AntigravityCliProvider(undefined, sem);
  console.log(`\n=== LIVE HYPERLIQUID MAINNET PAPER CYCLE (model=${MODEL_ID}, ZERO real orders) ===`);
  const endTime = Date.now();
  const startTime = endTime - 72 * 3_600_000;
  const btcRaw = await hlInfoPost<Array<{ t: number; T: number; o: string; h: string; l: string; c: string; v: string }>>({
    type: 'candleSnapshot',
    req: { coin: 'BTC', interval: '1h', startTime, endTime },
  });
  const btcBars = parseBars(btcRaw);

  for (const sym of ['BTC', 'SOL', 'ETH'] as const) {
    const raw1h = sym === 'BTC' ? btcRaw : await hlInfoPost<Array<{ t: number; T: number; o: string; h: string; l: string; c: string; v: string }>>({
      type: 'candleSnapshot',
      req: { coin: sym, interval: '1h', startTime, endTime },
    });
    const rawFunding = await hlInfoPost<Array<{ coin: string; fundingRate: string; time: number }>>({
      type: 'fundingHistory',
      coin: sym,
      startTime: endTime - 12 * 3_600_000,
      endTime,
    });
    const bars = parseBars(raw1h);
    const funding: HLFundingBar[] = rawFunding.map((r) => ({ time: r.time, fundingRate: Number(r.fundingRate) }));
    const cur = bars[bars.length - 1]!;
    const prev1 = bars[bars.length - 2]!;
    const prev4 = bars[bars.length - 5]!;
    const prev24 = bars[bars.length - 25]!;
    const last24 = bars.slice(-24);
    const high24 = Math.max(...last24.map((b) => b.h));
    const low24 = Math.min(...last24.map((b) => b.l));
    const atr = last24.reduce((s, b) => s + (b.h - b.l) / b.c, 0) / last24.length;
    const ep: SimEpisode = {
      id: `live-paper-${sym}-${Date.now()}`,
      split: 'oos',
      symbol: sym,
      regime: Math.abs((cur.c - prev4.c) / prev4.c) >= 0.015 ? ((cur.c - prev4.c) > 0 ? 'trending_up' : 'trending_down') : 'choppy_range',
      decisionTimeMs: cur.T || Date.now(),
      decisionBarClose: cur.c,
      entryBarOpen: cur.c,
      entryBarTimeMs: cur.T || Date.now(),
      atr1hPct: atr,
      mom15mPct: 0,
      mom1hPct: (cur.c - prev1.c) / prev1.c,
      mom4hPct: (cur.c - prev4.c) / prev4.c,
      mom24hPct: (cur.c - prev24.c) / prev24.c,
      shockRatio: 1.0,
      rangePosition24h: high24 > low24 ? (cur.c - low24) / (high24 - low24) : 0.5,
      fundingRateHourly: funding[funding.length - 1]?.fundingRate ?? 0,
      recentFundingAvg8h: funding.slice(-8).reduce((s, f) => s + f.fundingRate, 0) / Math.max(1, Math.min(8, funding.length)),
      supportLevel: low24,
      resistanceLevel: high24,
      volumeRatio1h: 1.0,
      ema20DistPct: 0,
      ema20AtrZ: 0,
      ema20VsEma50Pct: 0,
      pullbackFrom8hExtremeAtr: 0,
      btcMom4hPct: btcBars.length >= 5 ? (btcBars[btcBars.length - 1]!.c - btcBars[btcBars.length - 5]!.c) / btcBars[btcBars.length - 5]!.c : 0,
      btcMom24hPct: btcBars.length >= 25 ? (btcBars[btcBars.length - 1]!.c - btcBars[btcBars.length - 25]!.c) / btcBars[btcBars.length - 25]!.c : 0,
      btcRegime: 'chop',
      history1h: bars.slice(-16),
      forward15m: [],
      forwardFunding: [],
    };
    const ev = await evaluateEpisodeWithRealAgents(provider, ep);
    console.log(
      `  LIVE-PAPER ${sym} @ $${cur.c.toFixed(2)}: ${ev.metaDecision.action.toUpperCase()} (conf ${(ev.metaDecision.confidence * 100).toFixed(0)}%, SL=${ev.metaDecision.stopLossPct ? (ev.metaDecision.stopLossPct * 100).toFixed(2) + '%' : '-'}, TP=${ev.metaDecision.takeProfitPct ? (ev.metaDecision.takeProfitPct * 100).toFixed(2) + '%' : '-'}) | parseErr=${ev.parseErrors} | guardHit=${ev.replyGuardHit} | ${ev.metaDecision.rationale}`,
    );
  }
}

async function main(): Promise<void> {
  if (hasFlag('--live-paper')) {
    await runLivePaperCycle();
    return;
  }

  const snapshot = await fetchOrLoadSnapshot(hasFlag('--refresh'));
  if (hasFlag('--fetch-only')) {
    console.log('\nBaseline momentum comparison (Runner-Trail 2.5/2.0 vs No-Trail) on cached v2 HL Mainnet episodes:');
    console.log(fmtSummary('BASE-TRAIN-TRAIL', summarizeSimResults(snapshot.trainEpisodes.map((ep) => simulateEpisodeTrade(ep, simpleMomentumBaseline(ep))))));
    console.log(fmtSummary('BASE-TRAIN-NOTRL', summarizeSimResults(snapshot.trainEpisodes.map((ep) => simulateEpisodeNoTrail(ep, simpleMomentumBaseline(ep))))));
    console.log(fmtSummary('BASE-OOS-TRAIL', summarizeSimResults(snapshot.oosEpisodes.map((ep) => simulateEpisodeTrade(ep, simpleMomentumBaseline(ep))))));
    console.log(fmtSummary('BASE-OOS-NOTRL', summarizeSimResults(snapshot.oosEpisodes.map((ep) => simulateEpisodeNoTrail(ep, simpleMomentumBaseline(ep))))));
    return;
  }

  const roundLabel = readArg('--round') ?? `round-${Date.now()}`;
  if (hasFlag('--manage-bench')) {
    await runManageBench(snapshot, roundLabel);
    return;
  }

  const splitArg = readArg('--split') ?? 'both';
  const maxPerSplit = Number(readArg('--max-episodes') ?? '0') || 0;
  const sem = new AsyncSemaphore(CLI_MAX_CONCURRENCY);
  const provider = new AntigravityCliProvider(undefined, sem);

  const runSplit = async (name: 'train' | 'oos', allEpisodes: SimEpisode[]) => {
    const episodes = maxPerSplit > 0 ? allEpisodes.slice(0, maxPerSplit) : allEpisodes;
    console.log(`\n=== Running ${roundLabel} [${name.toUpperCase()}] (${episodes.length} episodes, model=${MODEL_ID}, maxConc=${CLI_MAX_CONCURRENCY}) ===`);
    const items = [];
    for (let i = 0; i < episodes.length; i += 1) {
      const ep = episodes[i]!;
      const ev = await evaluateEpisodeWithRealAgents(provider, ep);
      items.push(ev);
      const r = ev.result;
      const nt = ev.noTrailResult;
      console.log(
        `  [${i + 1}/${episodes.length}] ${ep.symbol.padEnd(4)} ${ep.regime.padEnd(16)} -> ${r.action.toUpperCase().padEnd(4)} (${r.exitReason.padEnd(13)}) trail=${r.netReturnBps.toFixed(1).padStart(7)} | notrl=${nt.netReturnBps.toFixed(1).padStart(7)} | fee=${r.feeBps.toFixed(1)} fund=${r.fundingBps.toFixed(1)} | err=${ev.parseErrors}`,
      );
    }
    const summaryTrail = summarizeSimResults(items.map((x) => x.result));
    const summaryNoTrail = summarizeSimResults(items.map((x) => x.noTrailResult));
    const baselineTrail = summarizeSimResults(episodes.map((ep) => simulateEpisodeTrade(ep, simpleMomentumBaseline(ep))));
    const baselineNoTrail = summarizeSimResults(episodes.map((ep) => simulateEpisodeNoTrail(ep, simpleMomentumBaseline(ep))));
    const totalParseErr = items.reduce((s, x) => s + x.parseErrors, 0);
    const totalGuardHits = items.reduce((s, x) => s + (x.replyGuardHit ? 1 : 0), 0);
    console.log(fmtSummary(`${name.toUpperCase()}-TRAIL`, summaryTrail));
    console.log(fmtSummary(`${name.toUpperCase()}-NOTRL`, summaryNoTrail));
    console.log(fmtSummary(`${name.toUpperCase()}-BASE-TRL`, baselineTrail));
    console.log(fmtSummary(`${name.toUpperCase()}-BASE-NTL`, baselineNoTrail));
    console.log(`  Parse errors: ${totalParseErr}/${items.length * 6} | Reply-guard hits: ${totalGuardHits}/${items.length}`);
    return { summary: summaryTrail, summaryNoTrail, baseline: baselineTrail, baselineNoTrail, totalParseErr, totalGuardHits, items };
  };

  const out: Record<string, unknown> = { roundLabel, model: MODEL_ID, timestamp: new Date().toISOString() };
  if (splitArg === 'train' || splitArg === 'both') {
    out['train'] = await runSplit('train', snapshot.trainEpisodes);
  }
  if (splitArg === 'oos' || splitArg === 'both') {
    out['oos'] = await runSplit('oos', snapshot.oosEpisodes);
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const runPath = path.join(RESULTS_DIR, `${roundLabel}.json`);
  atomicWriteFileSafe(runPath, JSON.stringify(out, null, 2));
  console.log(`\nSaved run report: ${runPath}`);
}

main().catch((err) => {
  console.error('hl-mainnet-prompt-lab failed:', err);
  process.exit(1);
});
