// ─── Structured Terminal Agent Transcript Formatter ───
// Pure helpers that render multi-agent HACP discussions as clean,
// human-readable trading-desk briefings instead of raw JSON dumps.

import type { AgentThought, TradingDecision } from '../types/index.ts';

export interface AgentDeskLabel {
  icon: string;
  name: string;
}

export const AGENT_DESK_LABELS: Readonly<Record<string, AgentDeskLabel>> = {
  fractal_momentum_sentinel: { icon: '📈', name: 'Momentum' },
  onchain_whisperer: { icon: '⛓️', name: 'On-Chain' },
  rbc_sentiment_analyst: { icon: '🌡️', name: 'Regime/Sent' },
  news_reporter: { icon: '📰', name: 'News' },
  independent_risk_auditor: { icon: '🛡️', name: 'Risk Auditor' },
  skeptics: { icon: '🔍', name: 'Skeptics' },
  meta_agent: { icon: '🧠', name: 'Meta-Agent' },
  market_agent: { icon: '🌐', name: 'Market' },
  terminal_agent: { icon: '💻', name: 'Terminal' },
};

export function getAgentDeskLabel(role: string): AgentDeskLabel {
  return AGENT_DESK_LABELS[role] ?? { icon: '🤖', name: role || 'Agent' };
}

export function formatAgentLabel(role: string): string {
  const { icon, name } = getAgentDeskLabel(role);
  return `${icon} ${name.padEnd(12)}`;
}

/**
 * Normalize agent prose for single-line terminal/UI display:
 * - Strips code fences, stacked `[Skeptics Modified]` / `[Round N]` tags,
 *   and noisy A2A shorthand prefixes (`OBS:`, `ASSESS:`, `PROP:`, `DIS:`, `CONCERN:`, `CONSENSUS:`).
 * - Collapses newlines and repeated whitespace.
 * - Truncates cleanly at word boundary with `…`.
 */
export function cleanUtterance(text: string | undefined | null, maxLen = 140): string {
  if (!text) return '';
  let s = String(text)
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip repeated leading bracket tags left by previous rounds / skeptics edits
  let prev = '';
  while (s !== prev) {
    prev = s;
    s = s
      .replace(/^\[Skeptics(?:\s+Modified)?\]\s*/i, '')
      .replace(/^\[Round\s+\d+\]\s*/i, '')
      .replace(/^---\s*/, '')
      .trim();
  }

  // Tidy leading A2A protocol keyword prefixes when followed by readable prose
  s = s
    .replace(/^(?:OBS|ASSESS|PROP|DIS|CONCERN|CONSENSUS|FINAL_PROP)\s*:\s*/i, '')
    .trim();

  // If truncated-JSON recovery left a JSON blob as the thought, pull rationale/thought prose out
  if (s.startsWith('{')) {
    const m = s.match(/"(?:thought|rationale|holdReason)"\s*:\s*"((?:\\.|[^"\\])+)"/);
    if (m?.[1]) {
      s = m[1].replace(/\\"/g, '"').replace(/\\n/g, ' ').trim();
    }
  }

  if (maxLen > 0 && s.length > maxLen) {
    const slice = s.slice(0, maxLen);
    const lastSpace = slice.lastIndexOf(' ');
    const cut = lastSpace > Math.floor(maxLen * 0.6) ? slice.slice(0, lastSpace) : slice;
    return `${cut.trimEnd()}…`;
  }
  return s;
}

export function formatCycleHeader(
  symbol: string,
  agentCount: number,
  openPositions: number,
): string {
  const sym = symbol || 'MARKET';
  return `════════ HACP DESK BRIEFING · ${sym} · ${agentCount} analysts · ${openPositions} open ════════`;
}

export function formatPhase1Briefing(thoughts: AgentThought[]): string {
  const lines: string[] = ['── 1. Analyst Views ──'];
  for (const t of thoughts) {
    const decision = t.metadata?.['decision'] as TradingDecision | undefined;
    const action = (decision?.action ?? 'hold').toUpperCase().padEnd(5);
    const conf = `${Math.round((t.confidence ?? 0) * 100)}%`.padStart(4);
    const latencyMs = typeof t.metadata?.['latency'] === 'number' ? t.metadata['latency'] : null;
    const latStr = latencyMs !== null ? `[${(latencyMs / 1000).toFixed(1)}s]` : '[ -- ]';
    const summary = cleanUtterance(t.thought, 128) || 'No rationale provided.';
    lines.push(`  ${formatAgentLabel(t.agentRole)} ${action} (${conf}) ${latStr.padStart(6)}  ${summary}`);
  }
  return lines.join('\n');
}

export function formatSkepticsBriefing(
  reviews: Array<{ agentRole: string; approved: boolean; skepticismRationale: string }>,
): string {
  const lines: string[] = ['── 2. Skeptics Audit ──'];
  if (reviews.length === 0) {
    lines.push('  No analyst proposals required auditing.');
    return lines.join('\n');
  }
  const overrides = reviews.filter((r) => !r.approved);
  if (overrides.length === 0) {
    lines.push(`  ✅ All ${reviews.length} analysts consistent.`);
    return lines.join('\n');
  }
  lines.push(`  ⚠️ ${overrides.length}/${reviews.length} analyst(s) revised:`);
  for (const r of overrides) {
    const { icon, name } = getAgentDeskLabel(r.agentRole);
    lines.push(`    → ${icon} ${name}: ${cleanUtterance(r.skepticismRationale, 140)}`);
  }
  return lines.join('\n');
}

export function formatAdversarialBriefing(
  bull: string,
  bear: string,
  commit: { side: string; rating: string } | null,
): string {
  const lines: string[] = ['── Bull vs Bear Debate ──'];
  lines.push(`  🐂 Bull Case: ${cleanUtterance(bull, 150) || '(none)'}`);
  lines.push(`  🐻 Bear Case: ${cleanUtterance(bear, 150) || '(none)'}`);
  lines.push(
    `  ⚖️ Lean: ${commit ? `${commit.side.toUpperCase()} (${commit.rating})` : 'Balanced / No forced lean'}`,
  );
  return lines.join('\n');
}

export function formatRiskStanceBriefing(
  aggressive: string,
  neutral: string,
  conservative: string,
  disagreement: boolean,
): string {
  const lines: string[] = ['── Risk Stance Check ──'];
  lines.push(`  🔥 Aggressive:   ${cleanUtterance(aggressive, 130) || '(none)'}`);
  lines.push(`  ⚖️ Neutral:      ${cleanUtterance(neutral, 130) || '(none)'}`);
  lines.push(`  🧊 Conservative: ${cleanUtterance(conservative, 130) || '(none)'}`);
  lines.push(`  Alignment: ${disagreement ? 'DISAGREEMENT — weigh downside' : 'ALIGNED'}`);
  return lines.join('\n');
}

const DEBATE_PHASE_TITLES: Readonly<Record<'argument' | 'attack' | 'synthesis', string>> = {
  argument: 'Opening Arguments',
  attack: 'Cross-Examination',
  synthesis: 'Final Synthesis',
};

export function formatDebateRoundBriefing(
  round: number,
  maxRounds: number,
  phase: 'argument' | 'attack' | 'synthesis',
  statements: Array<{
    agentRole: string;
    content: string;
    confidence: number;
    targetAgentRole?: string;
  }>,
): string {
  const title = DEBATE_PHASE_TITLES[phase] ?? phase;
  const lines: string[] = [`── Debate Round ${round}/${maxRounds} · ${title} ──`];
  for (const s of statements) {
    const conf = `${Math.round((s.confidence ?? 0) * 100)}%`.padStart(4);
    const targetSuffix = s.targetAgentRole
      ? ` ⚔️ → ${getAgentDeskLabel(s.targetAgentRole).name}`
      : '';
    lines.push(`  ${formatAgentLabel(s.agentRole)} (${conf})${targetSuffix}: ${cleanUtterance(s.content, 140)}`);
  }
  return lines.join('\n');
}

export function formatFinalVerdictBriefing(params: {
  symbol: string;
  action: string;
  confidence: number;
  reasoning: string;
  votes?: Array<{ action: string }>;
  roundsUsed: number;
  durationMs: number;
  riskVetoed: boolean;
  riskReason?: string;
}): string {
  const action = (params.action || 'hold').toUpperCase();
  const conf = `${Math.round((params.confidence ?? 0) * 100)}%`;
  const dur = `${(params.durationMs / 1000).toFixed(1)}s`;
  const tally = { buy: 0, sell: 0, hold: 0 };
  for (const v of params.votes ?? []) {
    const a = v.action.toLowerCase();
    if (a === 'buy' || a === 'long') tally.buy += 1;
    else if (a === 'sell' || a === 'short') tally.sell += 1;
    else tally.hold += 1;
  }
  const voteLine = params.votes && params.votes.length > 0
    ? `${tally.buy} BUY · ${tally.sell} SELL · ${tally.hold} HOLD`
    : 'n/a';
  const riskLine = params.riskVetoed
    ? `ADVISORY VETO${params.riskReason ? ` (${cleanUtterance(params.riskReason, 100)})` : ''}`
    : 'PASS';

  const lines: string[] = [
    `── Final Verdict · ${params.symbol || 'MARKET'} ──`,
    `  🧠 Meta-Agent: ${action} (${conf}) | Votes: ${voteLine}`,
    `  🛡️ Risk Audit: ${riskLine} | Rounds: ${params.roundsUsed} | Time: ${dur}`,
    `  Reason: ${cleanUtterance(params.reasoning, 180) || 'No rationale recorded.'}`,
    '══════════════════════════════════════════════════════════════════',
  ];
  return lines.join('\n');
}
