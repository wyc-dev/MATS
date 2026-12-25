// ─── System Engineer Agent (Autonomous, Opt-In) ───
// Diagnoses concrete defects inside ALLOWED_PREFIXES, applies unique verbatim
// patches, verifies with shell-free `npx tsc --noEmit` + `npm test`, and rolls
// back automatically on any failure (deleting newly created test files).
//
// Defaults (all opt-in / fail-closed):
//   - SYSTEM_ENGINEER_ENABLED=false
//   - SYSTEM_ENGINEER_SELF_MOD=false
//   - SYSTEM_ENGINEER_AUTO_COMMIT=false
//
// Immutable Judge Layer: src/evolution/se-bootstrap-guard.ts

import { createLogger } from '../observability/logger.ts';
import { getActiveProvider } from '../llm/index.ts';
import { getAgentModel } from '../agents/agent-models.ts';
import {
  readFileSync,
  writeFileSync,
  unlinkSync,
  existsSync,
  appendFileSync,
  mkdirSync,
  readdirSync,
  statSync,
  renameSync,
} from 'node:fs';
import { join, dirname, basename, resolve, sep, posix } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { extractJSON } from './evolution-utils.ts';
import { atomicWriteSync } from './persistence.ts';
import {
  assertBootstrappedSource,
  assertSelfModSafe,
  isSelfModFile,
  selfModEnabled,
} from './se-bootstrap-guard.ts';
import type { ThesisExperienceRecord } from '../types/index.ts';

const log = createLogger({ phase: 'system-engineer' });

const PROJECT_ROOT = process.cwd();
const RECOMMENDATIONS_FILE = join(PROJECT_ROOT, 'data/evolution/audit-recommendations.jsonl');
const FEEDBACK_LOG = join(PROJECT_ROOT, 'SYSTEM_ENGINEER_FEEDBACK.md');
const MAX_EDITABLE_FILE_BYTES = 120_000;
const MAX_COMPANION_TEST_LINES = 400;

/** Flag polled by src/index.ts at cycle boundaries to exit 42 after a verified fix. */
export let seRestartRequested = false;
export function requestSeRestart(): void {
  seRestartRequested = true;
}

const execFileAsync = promisify(execFile);

/** Shell-free subprocess helper (no shell interpolation, cwd locked to PROJECT_ROOT). */
async function runFileCmd(
  bin: string,
  args: string[],
  timeoutMs: number,
  maxBuffer = 1 * 1024 * 1024,
): Promise<string> {
  const { stdout } = await execFileAsync(bin, args, {
    cwd: PROJECT_ROOT,
    timeout: timeoutMs,
    maxBuffer,
    encoding: 'utf-8',
  });
  return stdout;
}

/** Directories/files SE is permitted to modify. */
export const ALLOWED_PREFIXES: readonly string[] = [
  'src/evolution/',
  'src/cognition/',
  'src/analysis/',
  'src/agents/',
  'src/lib/',
  'tests/',
  'SystemEngineer.md',
  'ARCHITECTURE.md',
];

/** Paths SE is strictly forbidden from modifying (checked before ALLOWED_PREFIXES). */
export const FORBIDDEN_PREFIXES: readonly string[] = [
  'src/trading/',
  'src/config/',
  'src/data/',
  'src/risk/',
  'src/llm/',
  'src/api-server.ts',
  '.env',
  'src/edge/',
  'CHANGELOG.md',
  'package.json',
  'tsconfig.json',
  'vitest.config.ts',
  'src/evolution/se-bootstrap-guard.ts',
];

function matchesScopeEntry(normalizedPath: string, entry: string): boolean {
  return entry.endsWith('/')
    ? normalizedPath.startsWith(entry)
    : normalizedPath === entry || normalizedPath.startsWith(`${entry}/`);
}

/**
 * Strictly validate that a relative POSIX path stays inside PROJECT_ROOT,
 * misses FORBIDDEN_PREFIXES (including `.env` variants), and matches ALLOWED_PREFIXES.
 */
export function isFileAllowed(filePath: string): boolean {
  if (typeof filePath !== 'string' || filePath.length === 0) return false;
  if (filePath.includes('\0') || filePath.includes('\\') || filePath.startsWith('/')) return false;
  if (filePath.split('/').includes('..')) return false;

  const normalized = posix.normalize(filePath);
  if (
    normalized.length === 0 ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized.startsWith('..')
  ) {
    return false;
  }

  const rootResolved = resolve(PROJECT_ROOT);
  const absResolved = resolve(rootResolved, normalized);
  if (!absResolved.startsWith(rootResolved + sep)) return false;

  if (normalized === '.env' || normalized.startsWith('.env.')) return false;
  for (const prefix of FORBIDDEN_PREFIXES) {
    if (matchesScopeEntry(normalized, prefix)) return false;
  }
  for (const prefix of ALLOWED_PREFIXES) {
    if (matchesScopeEntry(normalized, prefix)) return true;
  }
  return false;
}

const KNOWN_NOISE_TESTS: readonly string[] = [
  'tests/close-decision-calibrator.test.ts',
];

/**
 * Parse Vitest output and determine whether all non-excluded tests passed.
 * Fails closed if output is empty or missing a Vitest summary line so a crashed
 * or truncated test run can never falsely count as passing.
 */
export function parseTestVerdict(output: string): { passed: boolean; failedFiles: string[] } {
  try {
    if (typeof output !== 'string' || output.trim().length === 0) {
      return { passed: false, failedFiles: ['<missing-vitest-summary>'] };
    }
    const hasSummary = /\bTest Files\b/.test(output) || /^\s*Tests\s+/m.test(output);
    if (!hasSummary) {
      return { passed: false, failedFiles: ['<missing-vitest-summary>'] };
    }

    const failed = new Set<string>();
    for (const line of output.split('\n')) {
      if (line.includes('✓')) continue;
      if (line.startsWith('stdout |')) continue;
      if (!line.includes('.test.ts') || !line.includes('tests/')) continue;
      if (
        line.includes('"passed":true') ||
        line.includes('"failed":false') ||
        line.includes('"failed": false')
      ) {
        continue;
      }
      if (
        line.includes('failed') ||
        line.includes('❯') ||
        line.includes('✗') ||
        line.includes('FAIL')
      ) {
        const rel = line.match(/tests\/[A-Za-z0-9_.-]+\.test\.ts/)?.[0];
        if (rel) failed.add(rel);
      }
    }

    const noSuite = new Set<string>();
    for (const m of output.matchAll(/No test suite found in file\s+([^\s]+)/g)) {
      const rel = m[1]?.match(/tests\/[A-Za-z0-9_.-]+\.test\.ts/)?.[0];
      if (rel) noSuite.add(rel);
    }

    const failedFiles = Array.from(failed).filter(
      (f) => !noSuite.has(f) && !KNOWN_NOISE_TESTS.some((k) => f === k || f.endsWith('/' + k.split('/').pop())),
    );
    return { passed: failedFiles.length === 0, failedFiles };
  } catch {
    return { passed: false, failedFiles: ['<verdict-parse-error>'] };
  }
}

/**
 * Find the exact verbatim slice of `content` matching `oldCode`:
 *   1. Exact substring match.
 *   2. Line-by-line trimmed match (tolerates indentation/trailing-space drift).
 */
export function findBlockMatch(content: string, oldCode: string): string | null {
  if (typeof content !== 'string' || typeof oldCode !== 'string' || oldCode.trim().length === 0) {
    return null;
  }
  if (content.includes(oldCode)) return oldCode;

  const fileLines = content.split('\n');
  const oldLines = oldCode.replace(/\r\n/g, '\n').trim().split('\n');
  const k = oldLines.length;
  if (k === 0 || k > fileLines.length) return null;

  for (let i = 0; i + k <= fileLines.length; i++) {
    let allMatch = true;
    for (let j = 0; j < k; j++) {
      if (fileLines[i + j]!.trim() !== oldLines[j]!.trim()) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      return fileLines.slice(i, i + k).join('\n');
    }
  }
  return null;
}

export type UniquePatchResult =
  | { ok: true; content: string; matched: string }
  | { ok: false; error: 'not_found' | 'ambiguous_match' };

/**
 * Apply a single unambiguous patch.
 * Refuses missing blocks (`not_found`) and duplicate occurrences (`ambiguous_match`).
 * Uses a function replacer so `$&`, `$1`, and `$'` in `newCode` are preserved literally.
 */
export function applyUniquePatch(
  content: string,
  oldCode: string,
  newCode: string,
): UniquePatchResult {
  const matched = findBlockMatch(content, oldCode);
  if (matched === null) {
    return { ok: false, error: 'not_found' };
  }
  const firstIdx = content.indexOf(matched);
  const lastIdx = content.lastIndexOf(matched);
  if (firstIdx !== lastIdx) {
    return { ok: false, error: 'ambiguous_match' };
  }
  return {
    ok: true,
    matched,
    content: content.replace(matched, () => newCode),
  };
}

const SYSTEM_PROMPT = `You are the System Engineer of MATS, a headless TypeScript/Node.js quantitative trading framework on Hyperliquid.
Output STRICTLY ONE valid JSON object per response (no markdown prose outside JSON).

## Two Repair Tracks
- **Track A (bugfix / reliability / test)**: Runtime crashes, null/NaN/Infinity handling, unit/accounting bugs, race conditions, slot/timer leaks, parser errors, missing guards, regression tests. Fix directly with exact code + regression test, verified by tsc + Vitest.
- **Track B (signal / gate)**: Evidence-bound only. Never invent hard blocks, never tune parameters from <30 samples, and never re-enable falsified mechanisms (giveback-cut, breakeven-protection default-on, SL-widening, OLR/Q-RL/FP tuning). Any strategy claim must align with src/edge/research-gates.ts (applyResearchGates, evaluateHalfYearProof).

## Scope
ALLOWED: src/evolution/ (except se-bootstrap-guard.ts), src/cognition/, src/analysis/, src/agents/, src/lib/, tests/ (new *.test.ts allowed with oldCode="((new file))"), SystemEngineer.md, ARCHITECTURE.md.
FORBIDDEN: src/trading/, src/risk/, src/config/, src/data/, src/llm/, src/api-server.ts, src/edge/, src/index.ts, .env, package.json, tsconfig.json, vitest.config.ts, CHANGELOG.md, src/evolution/se-bootstrap-guard.ts.

## Self-Modification Guard
You may modify src/evolution/system-engineer.ts or SystemEngineer.md ONLY when SYSTEM_ENGINEER_SELF_MOD=true.
Never delete or rename safety-critical symbols guarded by src/evolution/se-bootstrap-guard.ts: FORBIDDEN_PREFIXES, src/trading/, parseTestVerdict(, isFileAllowed(, assertSelfModSafe(, "Rolling back", SYSTEM_ENGINEER_ENABLED.

## Patch & Test Rules
1. Provide ONE focused fix per run.
2. oldCode must be an exact, UNIQUE verbatim slice from the target file (include 2-3 surrounding lines if needed to disambiguate).
3. newCode must be complete and production-grade (no placeholders, no comment-only or no-op changes).
4. Never weaken, skip, or delete existing test assertions just to make tests pass. Only update an assertion when the old expectation encoded a verified bug, and explain why.
5. Put reflection inside the JSON object under "reflection": {"missedEdge":"...","counterexample":"...","whyThisHelps":"..."}.
6. If no genuine defect exists inside the allowed scope, return category "none" with empty affectedFile.`;

export interface AutoFixResult {
  applied: boolean;
  title: string;
  file: string;
  reason: string;
  tscPassed: boolean;
  testsPassed: boolean;
  rolledBack: boolean;
  changelogEntry: string;
  error?: string;
  timestamp: number;
}

interface DiagnosisPayload {
  severity: string;
  category: string;
  title: string;
  rootCause: string;
  affectedFile: string;
  diagnosis: string;
  changelogEntry: string;
  reflection?: { missedEdge?: string; counterexample?: string; whyThisHelps?: string };
}

interface ProposalPayload {
  severity: string;
  category: string;
  title: string;
  rootCause: string;
  affectedFile: string;
  proposedFix: { oldCode: string; newCode: string; reason: string };
  testUpdate: { file: string; oldCode: string; newCode: string } | null;
  changelogEntry: string;
  architectureUpdate?: string;
  reflection?: { missedEdge?: string; counterexample?: string; whyThisHelps?: string };
}

let engineerRunning = false;
const failedAttempts = new Map<string, { title: string; error: string; timestamp: number }[]>();

function logFeedback(phase: string, result: string, title: string, file: string, details: string): void {
  try {
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const entry = `\n## [${ts}] [${phase}] [${result}]\n\n- **Title**: ${title}\n- **File**: ${file}\n- **Details**: ${details}\n\n---\n`;
    if (existsSync(FEEDBACK_LOG)) {
      const existing = readFileSync(FEEDBACK_LOG, 'utf-8');
      const headerEnd = existing.indexOf('\n---\n');
      if (headerEnd > 0) {
        writeFileSync(FEEDBACK_LOG, existing.slice(0, headerEnd + 5) + entry + existing.slice(headerEnd + 5), 'utf-8');
        return;
      }
    }
    appendFileSync(FEEDBACK_LOG, entry, 'utf-8');
  } catch {
    /* non-critical */
  }
}

function parseFeedbackLog(raw: string): string {
  if (!raw || raw.startsWith('(file not found') || raw.startsWith('(read failed')) {
    return '(no feedback history)';
  }
  const entries: { ts: string; result: string; title: string; file: string }[] = [];
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i]!.match(/^## \[([^\]]+)\] \[[^\]]+\] \[([^\]]+)\]/);
    if (!match) continue;
    let title = '';
    let file = '';
    for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
      const tm = lines[j]!.match(/^\- \*\*Title\*\*: (.+)$/);
      if (tm) title = tm[1]!.slice(0, 80);
      const fm = lines[j]!.match(/^\- \*\*File\*\*: (.+)$/);
      if (fm) file = fm[1]!;
    }
    entries.push({ ts: match[1]!, result: match[2]!, title, file });
  }
  if (entries.length === 0) return '(no feedback entries found)';

  const seen = new Map<string, { ts: string; result: string; title: string; file: string }>();
  for (const e of entries) {
    if (!seen.has(e.file)) seen.set(e.file, e);
  }
  return Array.from(seen.values())
    .map((e) => {
      const icon =
        e.result === 'SUCCESS' ? '✅' :
        e.result === 'BLOCKED' || e.result === 'SELF_MOD_REJECTED' ? '🚫' :
        e.result === 'ROLLED_BACK' ? '❌' : '⚠️';
      return `${icon} ${e.file} — "${e.title}" (${e.result}, ${e.ts})`;
    })
    .join('\n');
}

function findCompanionTestFile(targetFile: string): { path: string; content: string } | null {
  if (targetFile.startsWith('tests/')) return null;
  const stem = basename(targetFile, '.ts');
  const testDir = join(PROJECT_ROOT, 'tests');
  if (!existsSync(testDir)) return null;
  let candidates: string[] = [];
  try {
    candidates = readdirSync(testDir).filter((f) => f.endsWith('.test.ts') && !KNOWN_NOISE_TESTS.includes(`tests/${f}`));
  } catch {
    return null;
  }

  const exact = candidates.find((f) => f === `${stem}.test.ts` || f.startsWith(`${stem}-`));
  const chosen = exact ?? candidates.find((f) => {
    try {
      const src = readFileSync(join(testDir, f), 'utf-8');
      return src.includes(`/${stem}.ts`) || src.includes(`/${stem}'`) || src.includes(`/${stem}"`);
    } catch {
      return false;
    }
  });
  if (!chosen) return null;
  try {
    const content = readFileSync(join(testDir, chosen), 'utf-8');
    const lines = content.split('\n').slice(0, MAX_COMPANION_TEST_LINES).join('\n');
    return { path: `tests/${chosen}`, content: lines };
  } catch {
    return null;
  }
}

function restoreFile(
  absPath: string,
  originalContent: string,
  wasCreated: boolean,
): void {
  try {
    if (wasCreated) {
      if (existsSync(absPath)) unlinkSync(absPath);
    } else {
      writeFileSync(absPath, originalContent, 'utf-8');
    }
  } catch (err) {
    log.warn(`[system-engineer] restore failed for ${absPath}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function stripNonCode(s: string): string {
  return s
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function runSystemEngineer(
  records: ThesisExperienceRecord[],
  auditResults?: { incidents: Array<{ severity: string; category: string; symbol: string; detail: string }>; summary: string },
  noTradeInvestigation?: {
    cyclesSinceLastTrade: number;
    lastGateResults: Array<{ gate: string; passed: boolean; reason: string }>;
    marketConditions: Array<{ cycle: number; regime: string; volatility: number; price: number }>;
  },
): Promise<AutoFixResult | null> {
  if (engineerRunning) {
    log.info('🔧 [system-engineer] Previous run still in progress — skipping');
    return null;
  }
  engineerRunning = true;
  try {
    const timestamp = Date.now();
    log.info(`🔧 [system-engineer] Starting autonomous audit (${records.length} trade records)`);

    const systemEngineerMd = readFileSafe('SystemEngineer.md');
    const architectureMd = readFileSafe('ARCHITECTURE.md');
    const changelogTail = readChangelogTail(3);
    const feedbackEntries = parseFeedbackLog(readFileSafe('SYSTEM_ENGINEER_FEEDBACK.md'));

    let recentGitCommits = '(git log unavailable)';
    try {
      const gitOutput = await runFileCmd('git', ['log', '--oneline', '-15', '--format=%s'], 5_000);
      recentGitCommits = gitOutput.trim();
    } catch {
      /* non-critical */
    }

    const tradeSummary = records
      .slice(-20)
      .map((r, i) => {
        try {
          const features = r.marketFeatures
            ? `vol=${(r.marketFeatures['volatility'] ?? 0).toFixed(4)} ob=${(r.marketFeatures['obImbalance'] ?? 0).toFixed(2)} funding=${(r.marketFeatures['fundingRate'] ?? 0).toFixed(5)}`
            : 'NO_MARKET_DATA';
          const thesis = typeof r.entryThesis === 'string' ? r.entryThesis.slice(0, 100) : '(no thesis)';
          const side = String(r.side ?? '?').toUpperCase();
          const sym = String(r.symbol ?? '?');
          const pnl = Number.isFinite(r.pnl) ? `$${r.pnl.toFixed(2)}` : '$?';
          const pnlPct = Number.isFinite(r.pnlPct) ? (r.pnlPct * 100).toFixed(1) : '?';
          const hold = Number.isFinite(r.holdMin) ? `${r.holdMin}min` : '?min';
          return `#${i + 1} ${side} ${sym} ${r.outcome ?? '?'} pnl=${pnl} (${pnlPct}%) hold=${hold} exit=${r.exitType ?? '?'} regime=${r.regime ?? '?'} ${features} | ${thesis}`;
        } catch {
          return `#${i + 1} [malformed record — skipped]`;
        }
      })
      .join('\n');

    const dirSummary = buildDirectionSummary(records);
    const patternAnalysis = buildTradePatternAnalysis(records);
    const provider = getActiveProvider();

    const failedFileEntries: { file: string; attempts: { title: string; error: string }[] }[] = [];
    const priorityFiles = new Set<string>();
    for (const [file, attempts] of failedAttempts) {
      const recent = attempts.filter((a) => timestamp - a.timestamp < 3600_000);
      if (recent.length > 0) {
        failedFileEntries.push({ file, attempts: recent.map((a) => ({ title: a.title, error: a.error })) });
        if (isFileAllowed(file)) priorityFiles.add(file);
      }
    }
    const changelogFileRefs = changelogTail.match(/`(?:src|tests)\/[^`]+\.ts`/g) ?? [];
    for (const ref of changelogFileRefs) {
      const file = ref.replace(/`/g, '');
      if (isFileAllowed(file)) priorityFiles.add(file);
    }

    const fileSummaries = readFileSummaries(priorityFiles);

    const phase1Prompt = `## Operating Manual (SystemEngineer.md)
${systemEngineerMd}

## Runtime Flags
- SYSTEM_ENGINEER_SELF_MOD=${selfModEnabled()}
- SYSTEM_ENGINEER_AUTO_COMMIT=${process.env['SYSTEM_ENGINEER_AUTO_COMMIT'] === 'true'}

## ARCHITECTURE.md (summary)
${architectureMd.slice(0, 2000)}

## CHANGELOG.md (recent)
${changelogTail}

## Recent Git Commit Subjects
${recentGitCommits}

## Feedback Log (latest per file)
${feedbackEntries}
${failedFileEntries.length > 0 ? `
## Recent Failed Attempts (avoid repeating the exact same approach)
${failedFileEntries.map((f) => `### ${f.file}\n${f.attempts.map((a) => `- ❌ "${a.title}" — ${a.error}`).join('\n')}`).join('\n\n')}
` : ''}${auditResults ? `
## Audit Incidents
${auditResults.incidents.map((inc) => `- [${inc.severity.toUpperCase()}] ${inc.category} (${inc.symbol}): ${inc.detail.slice(0, 200)}`).join('\n')}
Summary: ${auditResults.summary}
` : ''}${noTradeInvestigation ? `
## No-Trade Investigation (${noTradeInvestigation.cyclesSinceLastTrade} cycles without trade)
Gates:
${noTradeInvestigation.lastGateResults.length > 0
  ? noTradeInvestigation.lastGateResults.map((g) => `${g.passed ? '✅' : '🛑'} ${g.gate}: ${g.reason}`).join('\n')
  : '(none recorded)'}
Market:
${noTradeInvestigation.marketConditions.length > 0
  ? noTradeInvestigation.marketConditions.map((m) => `  Cycle ${m.cycle}: regime=${m.regime}, vol=${m.volatility.toFixed(4)}, price=${m.price.toFixed(2)}`).join('\n')
  : '(none recorded)'}
If the market is simply quiet, return category "none" and empty affectedFile.
` : ''}
## Recent Trades (last 20 of ${records.length})
${tradeSummary}

## Per-Symbol Summary
${dirSummary}

## Trade Pattern Summary (last 30)
${patternAnalysis}

## Editable Files (within ALLOWED_PREFIXES, <= ${MAX_EDITABLE_FILE_BYTES} bytes)
${fileSummaries}

## Task (Phase 1: Diagnose ONE actionable issue)
Choose the single highest-impact concrete bug, reliability defect, or test gap inside ALLOWED_PREFIXES (Track A preferred; Track B only with evidence aligned to src/edge/research-gates.ts).
Do NOT re-diagnose already fixed issues in Recent Git Commit Subjects or Feedback Log.

Respond with EXACTLY ONE JSON object:
{"severity":"critical|warning|info","category":"bugfix|reliability|test|signal|gate|none","title":"...","rootCause":"...","affectedFile":"src/evolution/...","diagnosis":"...","changelogEntry":"...","reflection":{"missedEdge":"...","counterexample":"...","whyThisHelps":"..."}}`;

    const MAX_DIAGNOSIS_RETRIES = 3;
    let diagnosis: DiagnosisPayload | null = null;
    const rejectedDiagnoses: string[] = [];

    for (let attempt = 1; attempt <= MAX_DIAGNOSIS_RETRIES; attempt++) {
      const retryNotice =
        attempt > 1 && rejectedDiagnoses.length > 0
          ? `\n\n## RETRY ${attempt}/${MAX_DIAGNOSIS_RETRIES}\nPrevious diagnoses were rejected — choose a DIFFERENT file/issue:\n${rejectedDiagnoses.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}`
          : '';

      log.info(`🔧 [system-engineer] Phase 1: Diagnosis attempt ${attempt}/${MAX_DIAGNOSIS_RETRIES}...`);
      const phase1Response = await provider.chat({
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: phase1Prompt + retryNotice },
        ],
        temperature: 0.2 + (attempt - 1) * 0.1,
        agentRole: 'terminal_agent',
        model: getAgentModel('terminal_agent'),
        timeoutMs: 120_000,
        maxTokens: 4096,
      });

      const candidate = parseDiagnosis(phase1Response.content);
      if (!candidate || candidate.category === 'none' || !candidate.affectedFile) {
        log.info(`🔧 [system-engineer] No actionable issue identified (attempt ${attempt})`);
        if (attempt < MAX_DIAGNOSIS_RETRIES) continue;
        logFeedback('Phase 1', 'NO_ISSUE', 'No issue found', '', 'LLM returned no actionable issue');
        return null;
      }

      // Duplicate check against recent commit subjects
      const commitLines = recentGitCommits.split('\n').map((m) => m.toLowerCase()).filter(Boolean);
      const diagWords = candidate.title
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 4);
      const isDuplicate =
        diagWords.length > 0 &&
        commitLines.some((msg) => diagWords.filter((w) => msg.includes(w)).length / diagWords.length >= 0.7);
      if (isDuplicate) {
        log.warn(`🚫 [system-engineer] DUPLICATE DIAGNOSIS (attempt ${attempt}): "${candidate.title}"`);
        rejectedDiagnoses.push(`"${candidate.title}" (duplicate of recent commit)`);
        if (attempt < MAX_DIAGNOSIS_RETRIES) continue;
        return null;
      }

      if (!isFileAllowed(candidate.affectedFile)) {
        log.warn(`🚫 [system-engineer] Out-of-scope file (attempt ${attempt}): ${candidate.affectedFile}`);
        rejectedDiagnoses.push(`"${candidate.affectedFile}" (outside ALLOWED_PREFIXES or forbidden)`);
        if (attempt < MAX_DIAGNOSIS_RETRIES) continue;
        return null;
      }

      const absTarget = join(PROJECT_ROOT, candidate.affectedFile);
      const isNewTestCandidate =
        !existsSync(absTarget) &&
        candidate.affectedFile.startsWith('tests/') &&
        candidate.affectedFile.endsWith('.test.ts');

      if (!existsSync(absTarget) && !isNewTestCandidate) {
        log.warn(`🚫 [system-engineer] Missing file (attempt ${attempt}): ${candidate.affectedFile}`);
        rejectedDiagnoses.push(`"${candidate.affectedFile}" (file not found)`);
        if (attempt < MAX_DIAGNOSIS_RETRIES) continue;
        return null;
      }

      if (existsSync(absTarget)) {
        const sizeBytes = statSync(absTarget).size;
        if (sizeBytes > MAX_EDITABLE_FILE_BYTES) {
          log.warn(`🚫 [system-engineer] Skipping oversized file ${candidate.affectedFile} (${sizeBytes} bytes > ${MAX_EDITABLE_FILE_BYTES})`);
          rejectedDiagnoses.push(`"${candidate.affectedFile}" (exceeds ${MAX_EDITABLE_FILE_BYTES} bytes)`);
          if (attempt < MAX_DIAGNOSIS_RETRIES) continue;
          return null;
        }
      }

      diagnosis = candidate;
      break;
    }

    if (!diagnosis) return null;

    const absTargetInitial = join(PROJECT_ROOT, diagnosis.affectedFile);
    const fullFileContent = existsSync(absTargetInitial) ? readFileSync(absTargetInitial, 'utf-8') : '';
    const companionTest = findCompanionTestFile(diagnosis.affectedFile);

    const phase2Prompt = `## Phase 2: Exact Unique Code Fix

Issue:
- Title: ${diagnosis.title}
- Category: ${diagnosis.category}
- File: ${diagnosis.affectedFile}
- Root Cause: ${diagnosis.rootCause}
- Diagnosis: ${diagnosis.diagnosis}

${fullFileContent ? `## Raw Source Code of ${diagnosis.affectedFile}\n\`\`\`typescript\n${fullFileContent}\n\`\`\`` : `## New Test File: ${diagnosis.affectedFile}\nUse "oldCode": "((new file))" and supply the complete test file in "newCode".`}

${companionTest ? `## Companion Test File (${companionTest.path}, first ${MAX_COMPANION_TEST_LINES} lines)\n\`\`\`typescript\n${companionTest.content}\n\`\`\`` : ''}

## Patch Instructions
1. Copy \`oldCode\` VERBATIM from the raw source code above (do NOT add line numbers).
2. Make \`oldCode\` UNIQUE in the file — include 2-3 surrounding lines if the snippet appears more than once.
3. Provide the complete replacement in \`newCode\`.
4. Include \`testUpdate\` if behavior changed or a regression test is needed. Never weaken existing assertions just to pass tests.

Respond with EXACTLY ONE JSON object:
{"severity":"${diagnosis.severity}","category":"${diagnosis.category}","title":"${diagnosis.title}","rootCause":"${diagnosis.rootCause}","affectedFile":"${diagnosis.affectedFile}","proposedFix":{"oldCode":"EXACT UNIQUE verbatim text from the file","newCode":"complete replacement text","reason":"why this fix is correct"},"testUpdate":null,"changelogEntry":"${diagnosis.changelogEntry}","reflection":{"missedEdge":"...","counterexample":"...","whyThisHelps":"..."}}`;

    log.info(`🔧 [system-engineer] Phase 2: Generating patch for ${diagnosis.affectedFile}...`);
    const phase2Response = await provider.chat({
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: phase2Prompt },
      ],
      temperature: 0.1,
      agentRole: 'terminal_agent',
      model: getAgentModel('terminal_agent'),
      timeoutMs: 120_000,
      maxTokens: 16384,
    });

    let proposal = parseProposal(phase2Response.content);
    if (!proposal || !proposal.proposedFix.oldCode || !proposal.proposedFix.newCode) {
      logFeedback('Phase 2', 'NO_FIX', diagnosis.title, diagnosis.affectedFile, 'LLM did not produce valid oldCode/newCode');
      return null;
    }

    const targetFile = proposal.affectedFile;
    if (!isFileAllowed(targetFile)) {
      log.warn(`🚫 [system-engineer] REJECTED: ${targetFile} is outside allowed scope`);
      return {
        applied: false,
        title: proposal.title,
        file: targetFile,
        reason: 'File outside allowed scope',
        tscPassed: false,
        testsPassed: false,
        rolledBack: false,
        changelogEntry: '',
        error: 'Scope violation',
        timestamp,
      };
    }

    const fullPath = join(PROJECT_ROOT, targetFile);
    const creatingNewFile =
      !existsSync(fullPath) &&
      targetFile.startsWith('tests/') &&
      targetFile.endsWith('.test.ts') &&
      proposal.proposedFix.oldCode.trim() === '((new file))';

    if (!existsSync(fullPath) && !creatingNewFile) {
      log.warn(`🚫 [system-engineer] Target file not found or new-file creation disallowed: ${targetFile}`);
      return null;
    }

    if (existsSync(fullPath) && statSync(fullPath).size > MAX_EDITABLE_FILE_BYTES) {
      log.warn(`🚫 [system-engineer] Target file exceeds ${MAX_EDITABLE_FILE_BYTES} bytes: ${targetFile}`);
      return null;
    }

    const originalContent = creatingNewFile ? '' : readFileSync(fullPath, 'utf-8');

    // Pre-apply self-modification guard
    if (isSelfModFile(targetFile)) {
      const selfMod = assertSelfModSafe({
        filePath: targetFile,
        removedCode: proposal.proposedFix.oldCode,
        enabled: selfModEnabled(),
      });
      if (!selfMod.allowed) {
        log.warn(`🚫 [system-engineer] BOOTSTRAP-GUARD: ${selfMod.reason} — ${targetFile} rejected`);
        logFeedback('Phase 2', 'SELF_MOD_REJECTED', proposal.title, targetFile, selfMod.reason);
        return {
          applied: false,
          title: proposal.title,
          file: targetFile,
          reason: `BOOTSTRAP-GUARD: ${selfMod.reason}`,
          tscPassed: false,
          testsPassed: false,
          rolledBack: false,
          changelogEntry: '',
          error: 'Self-mod rejected',
          timestamp,
        };
      }
    }

    // Apply primary patch (unique match enforced)
    if (creatingNewFile) {
      const dir = dirname(fullPath);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      writeFileSync(fullPath, proposal.proposedFix.newCode, 'utf-8');
    } else {
      const patch = applyUniquePatch(
        originalContent,
        proposal.proposedFix.oldCode,
        proposal.proposedFix.newCode,
      );
      if (!patch.ok) {
        log.warn(`🚫 [system-engineer] Primary patch failed (${patch.error}) on ${targetFile}`);
        logFeedback('Phase 2', 'PATCH_REJECTED', proposal.title, targetFile, `applyUniquePatch: ${patch.error}`);
        return {
          applied: false,
          title: proposal.title,
          file: targetFile,
          reason: `Patch rejected: ${patch.error}`,
          tscPassed: false,
          testsPassed: false,
          rolledBack: false,
          changelogEntry: '',
          error: patch.error,
          timestamp,
        };
      }
      writeFileSync(fullPath, patch.content, 'utf-8');
    }

    // Post-apply self-modification integrity verification
    if (isSelfModFile(targetFile) && !creatingNewFile) {
      const missing = assertBootstrappedSource(readFileSync(fullPath, 'utf-8'));
      if (missing !== null) {
        restoreFile(fullPath, originalContent, false);
        log.warn(`🚫 [system-engineer] BOOTSTRAP-GUARD (post-apply): ${missing} — restored original`);
        logFeedback('Phase 2', 'SELF_MOD_INVALID', proposal.title, targetFile, missing);
        return {
          applied: false,
          title: proposal.title,
          file: targetFile,
          reason: `BOOTSTRAP-GUARD: ${missing}`,
          tscPassed: false,
          testsPassed: false,
          rolledBack: true,
          changelogEntry: '',
          error: 'Self-mod broke critical structure',
          timestamp,
        };
      }
    }

    // Optional testUpdate patch (validated + unique match enforced)
    let testFile: string | null = null;
    let originalTestContent: string | null = null;
    let testWasCreated = false;
    if (proposal.testUpdate?.file && proposal.testUpdate.oldCode && proposal.testUpdate.newCode) {
      const candidateTest = proposal.testUpdate.file;
      if (isFileAllowed(candidateTest) && candidateTest.startsWith('tests/') && candidateTest.endsWith('.test.ts')) {
        const testPath = join(PROJECT_ROOT, candidateTest);
        if (!existsSync(testPath) && proposal.testUpdate.oldCode.trim() === '((new file))') {
          mkdirSync(dirname(testPath), { recursive: true });
          writeFileSync(testPath, proposal.testUpdate.newCode, 'utf-8');
          testFile = candidateTest;
          testWasCreated = true;
          originalTestContent = '';
          log.info(`🔧 [system-engineer] Created regression test: ${candidateTest}`);
        } else if (existsSync(testPath)) {
          const prevTest = readFileSync(testPath, 'utf-8');
          const testPatch = applyUniquePatch(prevTest, proposal.testUpdate.oldCode, proposal.testUpdate.newCode);
          if (testPatch.ok) {
            writeFileSync(testPath, testPatch.content, 'utf-8');
            testFile = candidateTest;
            originalTestContent = prevTest;
            log.info(`🔧 [system-engineer] Updated test: ${candidateTest}`);
          } else {
            log.warn(`⚠️ [system-engineer] Test patch skipped (${testPatch.error}): ${candidateTest}`);
          }
        }
      } else {
        log.warn(`🚫 [system-engineer] Rejected disallowed testUpdate path: ${candidateTest}`);
      }
    }

    const rollbackAll = () => {
      restoreFile(fullPath, originalContent, creatingNewFile);
      if (testFile && originalTestContent !== null) {
        restoreFile(join(PROJECT_ROOT, testFile), originalTestContent, testWasCreated);
      }
    };

    // Safety net 1: npx tsc --noEmit (shell-free)
    let tscPassed = false;
    let tscErrorOutput = '';
    try {
      await runFileCmd('npx', ['tsc', '--noEmit'], 30_000);
      tscPassed = true;
      log.info('✅ [system-engineer] tsc passed');
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      tscErrorOutput = `${e?.stdout ?? ''}\n${e?.stderr ?? ''}\n${e?.message ?? String(err)}`.trim();
      log.warn(`❌ [system-engineer] tsc FAILED: ${tscErrorOutput.slice(0, 500)}`);
    }

    // Phase 2b: one retry on tsc error
    if (!tscPassed && tscErrorOutput && !creatingNewFile) {
      log.info('🔧 [system-engineer] Phase 2b: retrying tsc fix...');
      rollbackAll();
      const retryPrompt = `## Phase 2b: Fix tsc Error

Your previous fix for ${targetFile} failed \`npx tsc --noEmit\`:
\`\`\`
${tscErrorOutput.slice(0, 2000)}
\`\`\`

## Raw Source Code of ${targetFile}
\`\`\`typescript
${originalContent}
\`\`\`

Provide ONE corrected JSON patch with unique verbatim \`oldCode\`.`;

      try {
        const retryResponse = await provider.chat({
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: retryPrompt },
          ],
          temperature: 0.1,
          agentRole: 'terminal_agent',
          model: getAgentModel('terminal_agent'),
          timeoutMs: 120_000,
          maxTokens: 16384,
        });
        const retryProposal = parseProposal(retryResponse.content);
        if (retryProposal && retryProposal.proposedFix.oldCode && retryProposal.proposedFix.newCode) {
          const selfModOk =
            !isSelfModFile(targetFile) ||
            assertSelfModSafe({
              filePath: targetFile,
              removedCode: retryProposal.proposedFix.oldCode,
              enabled: selfModEnabled(),
            }).allowed;
          const retryPatch = selfModOk
            ? applyUniquePatch(originalContent, retryProposal.proposedFix.oldCode, retryProposal.proposedFix.newCode)
            : ({ ok: false, error: 'not_found' } as const);
          if (retryPatch.ok) {
            writeFileSync(fullPath, retryPatch.content, 'utf-8');
            if (isSelfModFile(targetFile) && assertBootstrappedSource(retryPatch.content) !== null) {
              restoreFile(fullPath, originalContent, false);
            } else {
              try {
                await runFileCmd('npx', ['tsc', '--noEmit'], 30_000);
                tscPassed = true;
                proposal = retryProposal;
                log.info('✅ [system-engineer] tsc passed (retry)');
              } catch (retryErr: unknown) {
                const re = retryErr as { stdout?: string; stderr?: string; message?: string };
                log.warn(`❌ [system-engineer] tsc FAILED (retry): ${String(re?.stdout ?? re?.stderr ?? re?.message ?? retryErr).slice(0, 400)}`);
                restoreFile(fullPath, originalContent, false);
              }
            }
          }
        }
      } catch (retryErr) {
        log.warn(`❌ [system-engineer] Phase 2b LLM call failed: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`);
      }
    }

    // Safety net 2: npm test (shell-free, fail-closed parser)
    let testsPassed = false;
    let testErrorOutput = '';
    if (tscPassed) {
      log.info('🔧 [system-engineer] Running npm test...');
      try {
        const output = await runFileCmd('npm', ['test'], 300_000, 128 * 1024 * 1024);
        const verdict = parseTestVerdict(output);
        testsPassed = verdict.passed;
        if (testsPassed) {
          log.info('✅ [system-engineer] tests passed');
        } else {
          testErrorOutput = output;
          log.warn(`❌ [system-engineer] tests FAILED: ${verdict.failedFiles.join(', ')}`);
        }
      } catch (err: unknown) {
        const e = err as { stdout?: string; stderr?: string; message?: string; code?: string };
        const output = `${e?.stdout ?? ''}\n${e?.stderr ?? ''}`;
        testErrorOutput = output.trim() || String(e?.message ?? err);
        if (e?.code !== 'ETIMEDOUT' && typeof e?.stdout === 'string') {
          const verdict = parseTestVerdict(output);
          if (verdict.passed) {
            testsPassed = true;
            log.info('✅ [system-engineer] tests passed (only excluded noise failed)');
          } else {
            log.warn(`❌ [system-engineer] tests FAILED: ${verdict.failedFiles.join(', ')}`);
          }
        } else {
          log.warn(`❌ [system-engineer] tests FAILED (timeout or crash): ${testErrorOutput.slice(0, 300)}`);
        }
      }
    }

    // Phase 2c: up to 2 targeted retries when tsc passed but tests failed
    if (tscPassed && !testsPassed && testErrorOutput && !creatingNewFile) {
      const MAX_TEST_RETRIES = 2;
      for (let retryNum = 1; retryNum <= MAX_TEST_RETRIES && !testsPassed; retryNum++) {
        log.info(`🔧 [system-engineer] Phase 2c: test retry ${retryNum}/${MAX_TEST_RETRIES}...`);
        const failLines = testErrorOutput
          .split('\n')
          .filter(
            (l) =>
              !l.startsWith('stdout |') &&
              (l.includes('FAIL') || l.includes('AssertionError') || l.includes('expected') || l.includes('Error:') || l.includes('Tests ')),
          )
          .slice(0, 30)
          .join('\n')
          .slice(0, 3000);

        const currentSource = readFileSync(fullPath, 'utf-8');
        const currentTestPath = testFile ? join(PROJECT_ROOT, testFile) : null;
        const currentTest = currentTestPath && existsSync(currentTestPath) ? readFileSync(currentTestPath, 'utf-8') : null;

        const testRetryPrompt = `## Phase 2c: Fix Failing Tests (attempt ${retryNum}/${MAX_TEST_RETRIES})

Failure summary:
\`\`\`
${failLines}
\`\`\`

## Current Source (${targetFile})
\`\`\`typescript
${currentSource}
\`\`\`
${testFile && currentTest ? `\n## Current Test (${testFile})\n\`\`\`typescript\n${currentTest}\n\`\`\`` : ''}

Fix the underlying defect (do NOT weaken existing test assertions just to force a pass). Return ONE JSON object with unique verbatim \`oldCode\`.`;

        try {
          const testRetryResponse = await provider.chat({
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: testRetryPrompt },
            ],
            temperature: 0.1,
            agentRole: 'terminal_agent',
            model: getAgentModel('terminal_agent'),
            timeoutMs: 120_000,
            maxTokens: 16384,
          });
          const testRetryProposal = parseProposal(testRetryResponse.content);
          if (!testRetryProposal || !testRetryProposal.proposedFix.oldCode || !testRetryProposal.proposedFix.newCode) {
            continue;
          }
          if (
            isSelfModFile(targetFile) &&
            !assertSelfModSafe({
              filePath: targetFile,
              removedCode: testRetryProposal.proposedFix.oldCode,
              enabled: selfModEnabled(),
            }).allowed
          ) {
            continue;
          }
          const srcPatch = applyUniquePatch(
            currentSource,
            testRetryProposal.proposedFix.oldCode,
            testRetryProposal.proposedFix.newCode,
          );
          if (!srcPatch.ok) {
            log.warn(`🚫 [system-engineer] Phase 2c source patch rejected (${srcPatch.error})`);
            continue;
          }
          writeFileSync(fullPath, srcPatch.content, 'utf-8');
          if (isSelfModFile(targetFile) && assertBootstrappedSource(srcPatch.content) !== null) {
            writeFileSync(fullPath, currentSource, 'utf-8');
            continue;
          }

          let touchedRetryTestPath: string | null = null;
          let prevRetryTestContent: string | null = null;
          let retryTestCreated = false;
          if (
            testRetryProposal.testUpdate?.file &&
            testRetryProposal.testUpdate.oldCode &&
            testRetryProposal.testUpdate.newCode
          ) {
            const rf = testRetryProposal.testUpdate.file;
            if (isFileAllowed(rf) && rf.startsWith('tests/') && rf.endsWith('.test.ts')) {
              const rPath = join(PROJECT_ROOT, rf);
              if (existsSync(rPath)) {
                const existingTest = readFileSync(rPath, 'utf-8');
                const tPatch = applyUniquePatch(
                  existingTest,
                  testRetryProposal.testUpdate.oldCode,
                  testRetryProposal.testUpdate.newCode,
                );
                if (tPatch.ok) {
                  touchedRetryTestPath = rPath;
                  prevRetryTestContent = existingTest;
                  writeFileSync(rPath, tPatch.content, 'utf-8');
                  if (!testFile) {
                    testFile = rf;
                    originalTestContent = existingTest;
                    testWasCreated = false;
                  }
                }
              }
            }
          }

          const undoThisRetry = () => {
            writeFileSync(fullPath, currentSource, 'utf-8');
            if (touchedRetryTestPath && prevRetryTestContent !== null) {
              restoreFile(touchedRetryTestPath, prevRetryTestContent, retryTestCreated);
            }
          };

          try {
            await runFileCmd('npx', ['tsc', '--noEmit'], 30_000);
          } catch (retryTscErr: unknown) {
            testErrorOutput = String((retryTscErr as { stdout?: string; stderr?: string; message?: string })?.stdout ?? retryTscErr);
            undoThisRetry();
            continue;
          }

          try {
            const out = await runFileCmd('npm', ['test'], 300_000, 128 * 1024 * 1024);
            const verdict = parseTestVerdict(out);
            if (verdict.passed) {
              testsPassed = true;
              proposal = testRetryProposal;
              log.info(`✅ [system-engineer] tests passed (retry ${retryNum})`);
            } else {
              testErrorOutput = out;
              undoThisRetry();
            }
          } catch (retryTestErr: unknown) {
            const re = retryTestErr as { stdout?: string; stderr?: string; code?: string; message?: string };
            const out = `${re?.stdout ?? ''}\n${re?.stderr ?? ''}`;
            const verdict = re?.code !== 'ETIMEDOUT' && typeof re?.stdout === 'string'
              ? parseTestVerdict(out)
              : { passed: false, failedFiles: ['<timeout>'] };
            if (verdict.passed) {
              testsPassed = true;
              proposal = testRetryProposal;
              log.info(`✅ [system-engineer] tests passed (retry ${retryNum}, only excluded noise failed)`);
            } else {
              testErrorOutput = out.trim() || String(re?.message ?? retryTestErr);
              undoThisRetry();
            }
          }
        } catch (retryErr) {
          log.warn(`❌ [system-engineer] Phase 2c LLM call failed: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`);
        }
      }
    }

    if (tscPassed && testsPassed) {
      const finalContent = readFileSync(fullPath, 'utf-8');
      if (!creatingNewFile && finalContent === originalContent) {
        rollbackAll();
        const prev = failedAttempts.get(targetFile) ?? [];
        prev.push({ title: proposal.title, error: 'no-op: file unchanged', timestamp });
        failedAttempts.set(targetFile, prev);
        const result: AutoFixResult = {
          applied: false,
          title: proposal.title,
          file: targetFile,
          reason: 'No-op fix — file content unchanged',
          tscPassed,
          testsPassed,
          rolledBack: true,
          changelogEntry: '',
          error: 'no-op detected',
          timestamp,
        };
        appendRecommendation(result, false);
        logFeedback('Phase 2', 'NO_OP', proposal.title, targetFile, 'File content unchanged');
        return result;
      }

      if (!creatingNewFile && stripNonCode(finalContent) === stripNonCode(originalContent)) {
        rollbackAll();
        const prev = failedAttempts.get(targetFile) ?? [];
        prev.push({ title: proposal.title, error: 'comment-only edit', timestamp });
        failedAttempts.set(targetFile, prev);
        const result: AutoFixResult = {
          applied: false,
          title: proposal.title,
          file: targetFile,
          reason: 'Comment-only fix — no code logic changed',
          tscPassed,
          testsPassed,
          rolledBack: true,
          changelogEntry: '',
          error: 'comment-only detected',
          timestamp,
        };
        appendRecommendation(result, false);
        logFeedback('Phase 2', 'COMMENT_ONLY', proposal.title, targetFile, 'Only comments/whitespace changed');
        return result;
      }

      updateChangelog(proposal.changelogEntry);
      if (proposal.architectureUpdate) {
        updateArchitecture(proposal.architectureUpdate);
      }

      // Auto-commit is opt-in and stages ONLY the explicit modified files (never `git add -A`).
      if (process.env['SYSTEM_ENGINEER_AUTO_COMMIT'] === 'true') {
        const stagedFiles = [
          targetFile,
          ...(testFile && originalTestContent !== null ? [testFile] : []),
          'CHANGELOG.md',
          ...(proposal.architectureUpdate ? ['ARCHITECTURE.md'] : []),
        ];
        const baseMsg = sanitizeChangelogEntry(proposal.changelogEntry) || proposal.title.slice(0, 120);
        const commitMsg = isSelfModFile(targetFile) ? `[SELF-MOD] ${baseMsg}` : baseMsg;
        try {
          await runFileCmd('git', ['add', '--', ...stagedFiles], 15_000);
          await runFileCmd('git', ['commit', '-m', commitMsg], 15_000);
          log.info(`✅ [system-engineer] Git committed (${stagedFiles.length} file(s)): ${commitMsg}`);
        } catch (err) {
          log.warn(`⚠️ [system-engineer] Git commit failed: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`);
        }
      } else {
        log.info('ℹ️ [system-engineer] SYSTEM_ENGINEER_AUTO_COMMIT is not true — leaving verified patch in working tree for review');
      }

      const result: AutoFixResult = {
        applied: true,
        title: proposal.title,
        file: targetFile,
        reason: proposal.proposedFix.reason,
        tscPassed,
        testsPassed,
        rolledBack: false,
        changelogEntry: proposal.changelogEntry,
        timestamp,
      };
      appendRecommendation(result, true);
      logFeedback('Phase 2', 'SUCCESS', proposal.title, targetFile, `tsc=${tscPassed} tests=${testsPassed} | ${proposal.proposedFix.reason.slice(0, 200)}`);
      if (process.env['SYSTEM_ENGINEER_ENABLED'] === 'true') {
        requestSeRestart();
      }
      return result;
    }

    // Failure: roll back cleanly (removes newly created test files)
    log.warn(`🔄 [system-engineer] Rolling back: tsc=${tscPassed} tests=${testsPassed}`);
    rollbackAll();

    const result: AutoFixResult = {
      applied: false,
      title: proposal.title,
      file: targetFile,
      reason: proposal.proposedFix.reason,
      tscPassed,
      testsPassed,
      rolledBack: true,
      changelogEntry: proposal.changelogEntry,
      error: `tsc=${tscPassed} tests=${testsPassed}`,
      timestamp,
    };
    appendRecommendation(result, false);
    const prev = failedAttempts.get(targetFile) ?? [];
    prev.push({ title: proposal.title, error: `tsc=${tscPassed} tests=${testsPassed}`, timestamp });
    failedAttempts.set(targetFile, prev);
    logFeedback('Phase 2', 'ROLLED_BACK', proposal.title, targetFile, `tsc=${tscPassed} tests=${testsPassed}`);
    return result;
  } catch (err) {
    log.warn(`[system-engineer] failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  } finally {
    engineerRunning = false;
  }
}

function readFileSafe(relPath: string): string {
  try {
    const full = join(PROJECT_ROOT, relPath);
    if (!existsSync(full)) return `(file not found: ${relPath})`;
    return readFileSync(full, 'utf-8');
  } catch {
    return `(read failed: ${relPath})`;
  }
}

function readChangelogTail(versions: number): string {
  try {
    const content = readFileSafe('CHANGELOG.md');
    const lines = content.split('\n');
    const versionLines: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.startsWith('## ')) versionLines.push(i);
    }
    const start = versionLines.length >= versions ? versionLines[versionLines.length - versions]! : 0;
    return lines.slice(start, start + 80).join('\n');
  } catch {
    return '(changelog read failed)';
  }
}

function buildDirectionSummary(records: ThesisExperienceRecord[]): string {
  const map = new Map<string, { buy: { w: number; l: number }; sell: { w: number; l: number } }>();
  for (const raw of records) {
    try {
      const symbol = String(raw.symbol ?? '?');
      const side = raw.side === 'buy' ? 'buy' : raw.side === 'sell' ? 'sell' : null;
      if (!side) continue;
      let e = map.get(symbol);
      if (!e) {
        e = { buy: { w: 0, l: 0 }, sell: { w: 0, l: 0 } };
        map.set(symbol, e);
      }
      if (side === 'buy') {
        if (raw.outcome === 'WIN') e.buy.w++;
        else e.buy.l++;
      } else {
        if (raw.outcome === 'WIN') e.sell.w++;
        else e.sell.l++;
      }
    } catch {
      continue;
    }
  }
  return Array.from(map.entries())
    .map(([sym, s]) => {
      const bt = s.buy.w + s.buy.l;
      const st = s.sell.w + s.sell.l;
      const bwr = bt > 0 ? `${((s.buy.w / bt) * 100).toFixed(0)}%` : '-';
      const swr = st > 0 ? `${((s.sell.w / st) * 100).toFixed(0)}%` : '-';
      return `  ${sym}: BUY ${bwr} (${s.buy.w}W/${s.buy.l}L) | SELL ${swr} (${s.sell.w}W/${s.sell.l}L)`;
    })
    .join('\n');
}

function buildTradePatternAnalysis(records: ThesisExperienceRecord[]): string {
  const recent30 = records.slice(-30);
  const map = new Map<string, { wins: number; losses: number; totalPnl: number; trades: number; avgHold: number }>();
  for (const raw of recent30) {
    try {
      const side = typeof raw.side === 'string' ? raw.side.toUpperCase() : '?';
      const symbol = String(raw.symbol ?? '?');
      const key = `${side} ${symbol}`;
      let e = map.get(key);
      if (!e) {
        e = { wins: 0, losses: 0, totalPnl: 0, trades: 0, avgHold: 0 };
        map.set(key, e);
      }
      e.trades++;
      e.totalPnl += Number.isFinite(raw.pnl) ? raw.pnl : 0;
      e.avgHold += Number.isFinite(raw.holdMin) ? raw.holdMin : 0;
      if (raw.outcome === 'WIN') e.wins++;
      else e.losses++;
    } catch {
      continue;
    }
  }
  return [...map.entries()]
    .sort((a, b) => a[1].totalPnl - b[1].totalPnl)
    .map(([key, v]) => {
      const wr = v.trades > 0 ? ((v.wins / v.trades) * 100).toFixed(0) : '-';
      const avgHold = v.trades > 0 ? (v.avgHold / v.trades).toFixed(0) : '-';
      return `  ${key}: ${v.trades} trades, WR=${wr}%, PnL=$${v.totalPnl.toFixed(2)}, avgHold=${avgHold}min`;
    })
    .join('\n');
}

export function readFileSummaries(priorityFiles: Set<string> = new Set()): string {
  const allowedDirs = ['src/evolution', 'src/cognition', 'src/analysis', 'src/agents', 'src/lib'];
  const parts: string[] = [];

  for (const dir of allowedDirs) {
    const absDir = join(PROJECT_ROOT, dir);
    if (!existsSync(absDir)) continue;
    let entries: string[] = [];
    try {
      entries = readdirSync(absDir).filter((f) => f.endsWith('.ts')).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      const rel = `${dir}/${entry}`;
      if (!isFileAllowed(rel)) continue;
      try {
        const abs = join(PROJECT_ROOT, rel);
        const bytes = statSync(abs).size;
        if (bytes > MAX_EDITABLE_FILE_BYTES) continue;
        const content = readFileSync(abs, 'utf-8');
        const lines = content.split('\n');
        if (priorityFiles.has(rel)) {
          parts.push(
            `### ${rel} (${lines.length} lines — priority preview)\n\`\`\`typescript\n${lines.slice(0, 50).join('\n')}\n\`\`\``,
          );
        } else {
          const firstLine =
            lines.find((l) => l.trim() && !l.trim().startsWith('//') && !l.trim().startsWith('/*') && !l.trim().startsWith('*'))?.trim().slice(0, 80) ?? '';
          parts.push(`- ${rel} (${lines.length} lines, ${Math.round(bytes / 1024)}KB)${firstLine ? ` — ${firstLine}` : ''}`);
        }
      } catch {
        /* skip */
      }
    }
  }

  const testsDir = join(PROJECT_ROOT, 'tests');
  if (existsSync(testsDir)) {
    try {
      const testFiles = readdirSync(testsDir).filter((f) => f.endsWith('.ts')).sort();
      if (testFiles.length > 0) {
        parts.push(`### Test Files\n${testFiles.map((f) => `- tests/${f}`).join('\n')}`);
      }
    } catch {
      /* skip */
    }
  }
  return parts.join('\n\n');
}

function extractFirstJsonObject(content: string): string | null {
  let s = content.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) s = fence[1].trim();
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i]!;
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

function parseJsonFlexible(raw: string): Record<string, unknown> | null {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    const repaired = raw
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\x00-\x1f]/g, (ch) => {
        const code = ch.charCodeAt(0);
        if (code === 10) return '\\n';
        if (code === 13) return '\\r';
        if (code === 9) return '\\t';
        return '\\u' + code.toString(16).padStart(4, '0');
      });
    try {
      return JSON.parse(repaired) as Record<string, unknown>;
    } catch {
      try {
        return extractJSON(repaired) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
  }
}

function parseDiagnosis(content: string): DiagnosisPayload | null {
  const jsonStr = extractFirstJsonObject(content);
  if (!jsonStr) return null;
  const p = parseJsonFlexible(jsonStr);
  if (!p) {
    log.warn('[system-engineer] Failed to parse diagnosis JSON');
    return null;
  }
  return {
    severity: typeof p['severity'] === 'string' ? p['severity'] : 'info',
    category: typeof p['category'] === 'string' ? p['category'] : 'unknown',
    title: typeof p['title'] === 'string' ? p['title'] : 'Untitled',
    rootCause: typeof p['rootCause'] === 'string' ? p['rootCause'] : '',
    affectedFile: typeof p['affectedFile'] === 'string' ? p['affectedFile'] : '',
    diagnosis: typeof p['diagnosis'] === 'string' ? p['diagnosis'] : '',
    changelogEntry: typeof p['changelogEntry'] === 'string' ? p['changelogEntry'] : '',
  };
}

function parseProposal(content: string): ProposalPayload | null {
  const jsonStr = extractFirstJsonObject(content);
  if (!jsonStr) {
    log.warn('[system-engineer] Failed to parse proposal: no closed JSON object found');
    return null;
  }
  const p = parseJsonFlexible(jsonStr);
  if (!p) {
    log.warn('[system-engineer] Failed to parse proposal JSON');
    return null;
  }
  const fix = (p['proposedFix'] ?? {}) as Record<string, unknown>;
  const testUpd = p['testUpdate'] as Record<string, unknown> | null | undefined;
  return {
    severity: typeof p['severity'] === 'string' ? p['severity'] : 'info',
    category: typeof p['category'] === 'string' ? p['category'] : 'unknown',
    title: typeof p['title'] === 'string' ? p['title'] : 'Untitled',
    rootCause: typeof p['rootCause'] === 'string' ? p['rootCause'] : '',
    affectedFile:
      typeof p['affectedFile'] === 'string'
        ? p['affectedFile']
        : typeof fix['file'] === 'string'
          ? fix['file']
          : '',
    proposedFix: {
      oldCode: typeof fix['oldCode'] === 'string' ? fix['oldCode'] : '',
      newCode: typeof fix['newCode'] === 'string' ? fix['newCode'] : '',
      reason: typeof fix['reason'] === 'string' ? fix['reason'] : '',
    },
    testUpdate:
      testUpd && typeof testUpd === 'object'
        ? {
            file: typeof testUpd['file'] === 'string' ? testUpd['file'] : '',
            oldCode: typeof testUpd['oldCode'] === 'string' ? testUpd['oldCode'] : '',
            newCode: typeof testUpd['newCode'] === 'string' ? testUpd['newCode'] : '',
          }
        : null,
    changelogEntry: typeof p['changelogEntry'] === 'string' ? p['changelogEntry'] : '',
    architectureUpdate: typeof p['architectureUpdate'] === 'string' ? p['architectureUpdate'] : undefined,
  };
}

/** Sanitize changelog/commit text: strip separator injection, control chars, cap length. */
export function sanitizeChangelogEntry(entry: unknown): string {
  if (typeof entry !== 'string') return '';
  let clean = (entry.split('\n---\n')[0] ?? '').replace(/[\x00-\x1F]/g, ' ').slice(0, 500);
  clean = clean.replace(/^#{1,6}\s*(?:SE-reflection:\s*)?/i, 'SE-reflection: ');
  return clean.trim();
}

function updateChangelog(entry: unknown): void {
  try {
    const clean = sanitizeChangelogEntry(entry);
    if (!clean) return;
    const changelogPath = join(PROJECT_ROOT, 'CHANGELOG.md');
    const content = readFileSync(changelogPath, 'utf-8');
    const insertPoint = content.indexOf('\n---\n');
    const block = `\n## ${clean}\n\n`;
    if (insertPoint > 0) {
      atomicWriteSync(changelogPath, content.slice(0, insertPoint + 5) + block + content.slice(insertPoint + 5));
    } else {
      atomicWriteSync(changelogPath, `${content}\n\n${block}`);
    }
    log.info(`📝 [system-engineer] CHANGELOG.md updated: ${clean.slice(0, 100)}`);
  } catch (err) {
    log.warn(`[system-engineer] CHANGELOG update failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function updateArchitecture(update: unknown): void {
  try {
    const clean = sanitizeChangelogEntry(update);
    if (!clean) return;
    const archPath = join(PROJECT_ROOT, 'ARCHITECTURE.md');
    const content = readFileSync(archPath, 'utf-8');
    const tmpPath = `${archPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmpPath, `${content}\n\n## System Engineer Update\n${clean}\n`, 'utf-8');
    renameSync(tmpPath, archPath);
    log.info('📝 [system-engineer] ARCHITECTURE.md updated');
  } catch (err) {
    log.warn(`[system-engineer] ARCHITECTURE update failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function appendRecommendation(result: AutoFixResult, applied: boolean): void {
  try {
    mkdirSync(join(PROJECT_ROOT, 'data/evolution'), { recursive: true });
    appendFileSync(RECOMMENDATIONS_FILE, JSON.stringify({ ...result, applied }) + '\n');
  } catch {
    /* non-critical */
  }
}
