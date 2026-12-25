import type { CSSProperties } from 'react';
import {
  Activity,
  ArrowRight,
  Bot,
  Cpu,
  MessageSquare,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { APIData, ArchitectureResponse, ProvidersResponse } from '../types';

const DESK_AGENT_NAMES: Readonly<Record<string, string>> = {
  fractal_momentum_sentinel: 'Momentum',
  onchain_whisperer: 'On-Chain',
  rbc_sentiment_analyst: 'Regime/Sent',
  news_reporter: 'News',
  independent_risk_auditor: 'Risk Auditor',
  skeptics: 'Skeptics',
  meta_agent: 'Meta-Agent',
  market_agent: 'Market',
  terminal_agent: 'Terminal',
};

const DEBATE_PHASE_LABEL: Readonly<Record<string, string>> = {
  argument: 'Opening Arguments',
  attack: 'Cross-Examination',
  synthesis: 'Final Synthesis',
};

function deskAgentName(role: string): string {
  return DESK_AGENT_NAMES[role] ?? role;
}

function cleanAgentText(raw: string, maxLen = 190): string {
  let s = String(raw ?? '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  let prev = '';
  while (s !== prev) {
    prev = s;
    s = s
      .replace(/^\[Skeptics(?:\s+Modified)?\]\s*/i, '')
      .replace(/^\[Round\s+\d+\]\s*/i, '')
      .replace(/^---\s*/, '')
      .trim();
  }
  s = s.replace(/^(?:OBS|ASSESS|PROP|DIS|CONCERN|CONSENSUS|FINAL_PROP)\s*:\s*/i, '').trim();
  if (s.length > maxLen) {
    return `${s.slice(0, maxLen).trimEnd()}…`;
  }
  return s;
}

function extractThoughtAction(metadata?: Record<string, unknown>): string | null {
  const decision = metadata?.['decision'] as { action?: unknown } | undefined;
  if (decision && typeof decision.action === 'string' && decision.action.trim()) {
    return decision.action.trim().toUpperCase();
  }
  return null;
}

function actionBadgeClass(action: string | null): string {
  if (action === 'BUY' || action === 'LONG') return 'badge ok mono';
  if (action === 'SELL' || action === 'SHORT') return 'badge bad mono';
  return 'badge mono';
}

interface CommandDeskProps {
  live: APIData | null;
  providers: ProvidersResponse | null;
  architecture: ArchitectureResponse | null;
  onJumpToTab: (tab: 'providers' | 'agents' | 'safety' | 'evolution') => void;
}

function fmtUsd(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `$${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

interface EquityMetrics {
  points: number[];
  netPnl: number;
  winRate: number;
  profitFactor: number | null;
  winLossRatio: number | null;
  maxDrawdown: number;
  tradeCount: number;
}

function computeEquityMetrics(trades: NonNullable<APIData['tradeRecords']>): EquityMetrics {
  const closed = trades
    .filter((t) => t.status === 'closed' || t.status === 'hl-fill')
    .sort((a, b) => (a.closedAt || a.openedAt) - (b.closedAt || b.openedAt));

  let cum = 0;
  let peak = 0;
  let maxDd = 0;
  let winSum = 0;
  let lossSum = 0;
  let wins = 0;
  let losses = 0;
  const points = [0];

  for (const t of closed) {
    const pnl = Number.isFinite(t.pnl) ? t.pnl : 0;
    cum += pnl;
    points.push(cum);
    if (cum > peak) peak = cum;
    if (peak - cum > maxDd) maxDd = peak - cum;
    if (pnl > 0) {
      winSum += pnl;
      wins += 1;
    } else if (pnl < 0) {
      lossSum += Math.abs(pnl);
      losses += 1;
    }
  }

  const avgWin = wins > 0 ? winSum / wins : 0;
  const avgLoss = losses > 0 ? lossSum / losses : 0;

  return {
    points,
    netPnl: cum,
    winRate: closed.length > 0 ? wins / closed.length : 0,
    profitFactor: lossSum > 0 ? winSum / lossSum : winSum > 0 ? Infinity : null,
    winLossRatio: avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? Infinity : null,
    maxDrawdown: maxDd,
    tradeCount: closed.length,
  };
}

function EquitySparkChart({ points }: { points: number[] }) {
  if (points.length < 2) {
    return (
      <div className="equity-empty muted">
        Complete at least 1 simulated or live trade to render the cumulative net PnL curve.
      </div>
    );
  }
  const width = 560;
  const height = 148;
  const padX = 12;
  const padY = 14;
  const minVal = Math.min(...points, 0);
  const maxVal = Math.max(...points, 0);
  const span = Math.max(maxVal - minVal, 1e-6);

  const toX = (i: number) => padX + (i / (points.length - 1)) * (width - padX * 2);
  const toY = (v: number) => height - padY - ((v - minVal) / span) * (height - padY * 2);

  const polyline = points.map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
  const zeroY = toY(0).toFixed(1);
  const area = `${toX(0).toFixed(1)},${zeroY} ${polyline} ${toX(points.length - 1).toFixed(1)},${zeroY}`;
  const last = points[points.length - 1] ?? 0;
  const positive = last >= 0;

  return (
    <svg
      className="equity-svg"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Cumulative net PnL curve ending at ${fmtUsd(last)} across ${points.length - 1} closed trades`}
    >
      <line x1={padX} y1={zeroY} x2={width - padX} y2={zeroY} className="equity-zero" />
      <polygon points={area} className={positive ? 'equity-area pos' : 'equity-area neg'} />
      <polyline points={polyline} className={positive ? 'equity-line pos' : 'equity-line neg'} />
      <circle cx={toX(points.length - 1)} cy={toY(last)} r={4} className={positive ? 'equity-dot pos' : 'equity-dot neg'} />
    </svg>
  );
}

export function CommandDesk({ live, providers, architecture, onJumpToTab }: CommandDeskProps) {
  const status = live?.status;
  const positions = Object.values(live?.portfolio?.positions ?? {});
  const consensus = live?.consensus;
  const replyGuard = consensus?.replyGuard;
  const guardFlagged = Boolean(
    replyGuard && (replyGuard.executionClaim !== null || replyGuard.unsuppliedFigures.length > 0),
  );
  const primaryStatus = providers?.providers.find((p) => p.id === providers.defaultProvider);
  const activeTelemetry = providers
    ? providers.telemetry.byProvider[providers.defaultProvider]
    : undefined;
  const activeAgents = live?.cycleProgress?.agents ?? [];
  const doneAgents = activeAgents.filter((a) => a.status === 'done').length;
  const progressPct = activeAgents.length > 0 ? Math.round((doneAgents / activeAgents.length) * 100) : 0;
  const metrics = computeEquityMetrics(live?.tradeRecords ?? []);
  const latestThoughts = (live?.agentThoughts ?? []).slice(-9);
  const evo = architecture?.evolution;

  return (
    <div className="panel-body">
      {/* Quick-Start Readiness Strip */}
      <section className="readiness-strip" aria-label="System readiness overview">
        <button
          type="button"
          className="readiness-pill"
          onClick={() => onJumpToTab('providers')}
        >
          <Cpu size={15} aria-hidden="true" />
          <span className="readiness-text">
            <strong>AI Provider:</strong>{' '}
            {primaryStatus
              ? `${primaryStatus.id} (${primaryStatus.connected ? 'Ready' : 'Sign in needed'})`
              : 'Connect'}
          </span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="readiness-pill"
          onClick={() => onJumpToTab('safety')}
        >
          <ShieldCheck size={15} aria-hidden="true" />
          <span className="readiness-text">
            <strong>Fees &amp; Margin:</strong>{' '}
            {architecture?.execution.marginMode ?? 'isolated'} ·{' '}
            {architecture?.execution.costModel.takerFeeBps ?? 4.5} bps taker
          </span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="readiness-pill"
          onClick={() => onJumpToTab('evolution')}
        >
          <Sparkles size={15} aria-hidden="true" />
          <span className="readiness-text">
            <strong>Genome:</strong> v{evo?.activeVersion ?? 1} · {evo?.episodeCount ?? 0} episodes
          </span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="readiness-pill"
          onClick={() => onJumpToTab('agents')}
        >
          <Activity size={15} aria-hidden="true" />
          <span className="readiness-text">
            <strong>Engine:</strong>{' '}
            {live?.systemPaused ? 'Paused' : status?.cycleInProgress ? `Cycle #${status.cycles} Running` : 'Standby'}
          </span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>
      </section>

      <div className="kpi-grid">
        <div className="card">
          <span className="kpi-label">Equity</span>
          <span className="kpi-value">{fmtUsd(status?.equity)}</span>
          <span className="kpi-sub">Balance: {fmtUsd(status?.balance)}</span>
        </div>

        <div className="card">
          <span className="kpi-label">Total Net PnL</span>
          <span className={`kpi-value ${(status?.totalPnl ?? metrics.netPnl) >= 0 ? 'pos' : 'neg'}`}>
            {fmtUsd(status?.totalPnl ?? (metrics.tradeCount > 0 ? metrics.netPnl : null))}
          </span>
          <span className="kpi-sub mono">
            {status ? `${(status.totalPnlPct * 100).toFixed(2)}%` : '—'}
          </span>
        </div>

        <div className="card">
          <span className="kpi-label">Win / Loss Ratio</span>
          <span className="kpi-value">
            {metrics.winLossRatio === null
              ? '—'
              : metrics.winLossRatio === Infinity
                ? '∞'
                : `${metrics.winLossRatio.toFixed(2)}×`}
          </span>
          <span className="kpi-sub">
            PF:{' '}
            {metrics.profitFactor === null
              ? '—'
              : metrics.profitFactor === Infinity
                ? '∞'
                : metrics.profitFactor.toFixed(2)}{' '}
            · WR {(metrics.winRate * 100).toFixed(0)}%
          </span>
        </div>

        <div className="card">
          <span className="kpi-label">Drawdown</span>
          <span className={`kpi-value ${(status?.drawdownPct ?? 0) > 0.1 ? 'warn' : ''}`}>
            {status ? `${(status.drawdownPct * 100).toFixed(2)}%` : '—'}
          </span>
          <span className="kpi-sub">Open positions: {positions.length}</span>
        </div>

        <div className="card">
          <span className="kpi-label">Market Regime</span>
          <span className="kpi-value" style={{ fontSize: '1.08rem' }}>
            {status?.regime ?? 'Waiting'}
          </span>
          <span className="kpi-sub">
            Trend: {status?.trend ?? '—'} · Vol: {status ? `${(status.volatility * 100).toFixed(2)}%` : '—'}
          </span>
        </div>

        <div className="card">
          <span className="kpi-label">Primary AI Latency</span>
          <span className="kpi-value">
            {activeTelemetry?.calls ? `${activeTelemetry.avgLatencyMs} ms` : '—'}
          </span>
          <span className="kpi-sub">
            {providers ? `${providers.defaultProvider} (${activeTelemetry?.calls ?? 0} calls)` : 'Auth to load'}
          </span>
        </div>
      </div>

      {/* Equity Curve + Payoff Asymmetry */}
      <div className="card-grid">
        <div className="card">
          <div className="section-header">
            <h2>
              <TrendingUp size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginInlineEnd: '0.35rem' }} />
              Cumulative Net Equity Curve
            </h2>
            <span className="badge mono">
              {metrics.tradeCount} trades · Fees {fmtUsd(live?.executionStats?.totalFees)}
            </span>
          </div>
          <EquitySparkChart points={metrics.points} />
          <div className="kpi-sub">
            Max Closed DD: <strong className="mono">{fmtUsd(metrics.maxDrawdown)}</strong> · Avg Slip:{' '}
            <strong className="mono">
              {live?.executionStats ? `${live.executionStats.avgSlippageBps.toFixed(1)} bps` : '—'}
            </strong>
          </div>
        </div>

        <div className="card">
          <div className="section-header">
            <h2>Latest Meta-Agent Verdict</h2>
            {replyGuard ? (
              <span className={`badge ${guardFlagged ? 'caution' : 'ok'}`}>
                {guardFlagged ? <ShieldAlert size={13} aria-hidden="true" /> : <ShieldCheck size={13} aria-hidden="true" />}
                {guardFlagged ? 'Reply-Guard Flagged' : 'Reply-Guard Clean'}
              </span>
            ) : (
              <span className="badge">No audit yet</span>
            )}
          </div>
          {consensus ? (
            <>
              <div className="row-actions">
                <span className="badge accent mono">
                  {(consensus.decision?.action ?? 'HOLD').toUpperCase()} {consensus.decision?.symbol ?? ''}
                </span>
                <span className="badge mono">
                  Conf {(consensus.confidence * 100).toFixed(0)}%
                </span>
                {consensus.decision?.leverage !== undefined && (
                  <span className="badge mono">{consensus.decision.leverage}× isolated</span>
                )}
              </div>
              <p style={{ margin: 0 }}>{consensus.reasoning}</p>
              {guardFlagged && (
                <div className="banner warn">
                  {replyGuard?.executionClaim && <div>Execution claim detected: "{replyGuard.executionClaim}"</div>}
                  {replyGuard && replyGuard.unsuppliedFigures.length > 0 && (
                    <div>Unsupplied figures: {replyGuard.unsuppliedFigures.join(', ')}</div>
                  )}
                </div>
              )}
            </>
          ) : (
            <p className="muted" style={{ margin: 0 }}>
              Waiting for the first HACP decision cycle. Trigger a cycle or connect an AI provider in AI Providers.
            </p>
          )}
          <div className="kpi-sub" style={{ marginBlockStart: 'auto' }}>
            Cycle progress: {doneAgents}/{activeAgents.length || 9} agents reported ({progressPct}%) · Last:{' '}
            {status?.lastCycleDuration ? `${(status.lastCycleDuration / 1000).toFixed(1)}s` : '—'}
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-label="Agent cycle completion"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPct}
          >
            <div className="progress-fill" style={{ inlineSize: `${progressPct}%` }} />
          </div>
        </div>
      </div>

      {/* Readable 9-Agent Reasoning Snapshot */}
      {latestThoughts.length > 0 && (
        <section className="card">
          <div className="section-header">
            <h2>
              <Bot size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginInlineEnd: '0.35rem' }} />
              Latest Agent Reasoning Snapshot
            </h2>
            <button type="button" className="btn btn-sm" onClick={() => onJumpToTab('agents')}>
              Configure 9 Models
            </button>
          </div>
          <div className="thought-grid">
            {latestThoughts.map((t, idx) => {
              const action = extractThoughtAction(t.metadata);
              return (
                <article key={`${t.agentRole}-${idx}`} className="thought-card">
                  <div className="section-header">
                    <strong>{deskAgentName(t.agentRole)}</strong>
                    <div className="row-actions" style={{ gap: '0.3rem' }}>
                      {action && <span className={actionBadgeClass(action)}>{action}</span>}
                      <span className="badge mono">{(t.confidence * 100).toFixed(0)}%</span>
                    </div>
                  </div>
                  <p className="kpi-sub" style={{ margin: 0 }}>
                    {cleanAgentText(t.thought, 190)}
                  </p>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Structured Agent Debate Transcript */}
      {(live?.debateRounds?.length ?? 0) > 0 && (
        <section className="card">
          <div className="section-header">
            <h2>
              <MessageSquare size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginInlineEnd: '0.35rem' }} />
              Agent Debate Transcript
            </h2>
            <span className="badge mono">{live!.debateRounds!.length} round(s)</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {live!.debateRounds!.map((r) => (
              <div key={r.roundNumber} style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <div className="kpi-label">
                  Round {r.roundNumber} · {DEBATE_PHASE_LABEL[r.phase] ?? r.phase}
                </div>
                {r.statements.map((s, sIdx) => (
                  <div
                    key={`${r.roundNumber}-${s.agentRole}-${sIdx}`}
                    className="thought-card"
                    style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}
                  >
                    <div className="section-header">
                      <strong>{deskAgentName(s.agentRole)}</strong>
                      <span className="badge mono">{(s.confidence * 100).toFixed(0)}%</span>
                    </div>
                    <p className="kpi-sub" style={{ margin: 0 }}>
                      {cleanAgentText(s.content, 220)}
                    </p>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="positions-caption"
        className="table-wrapper"
      >
        <table
          className="data-table"
          style={
            {
              '--label-2': '"Side"',
              '--label-3': '"Qty"',
              '--label-4': '"Entry"',
              '--label-5': '"Current"',
              '--label-6': '"SL / TP"',
              '--label-7': '"Unrealized PnL"',
            } as CSSProperties
          }
        >
          <caption id="positions-caption">Open Positions (Isolated Margin Enforcement)</caption>
          <thead>
            <tr>
              <th scope="col">Symbol</th>
              <th scope="col">Side</th>
              <th scope="col">Qty</th>
              <th scope="col">Entry</th>
              <th scope="col">Current</th>
              <th scope="col">SL / TP</th>
              <th scope="col">Unrealized PnL</th>
            </tr>
          </thead>
          <tbody>
            {positions.length === 0 ? (
              <tr>
                <td colSpan={7} className="muted">No open positions.</td>
              </tr>
            ) : (
              positions.map((pos) => (
                <tr key={pos.symbol}>
                  <th scope="row" className="mono">{pos.symbol}</th>
                  <td>
                    <span className={`badge ${pos.side === 'buy' ? 'ok' : 'bad'}`}>
                      {pos.side.toUpperCase()} {pos.leverage ?? 1}×
                    </span>
                  </td>
                  <td className="mono">{pos.quantity}</td>
                  <td className="mono">{pos.averageEntryPrice.toFixed(4)}</td>
                  <td className="mono">{pos.currentPrice.toFixed(4)}</td>
                  <td className="mono">
                    {pos.stopLossPrice ? pos.stopLossPrice.toFixed(4) : '—'} /{' '}
                    {pos.takeProfitPrice ? pos.takeProfitPrice.toFixed(4) : '—'}
                  </td>
                  <td className={`mono ${(pos.unrealizedPnl ?? 0) >= 0 ? 'pos' : 'neg'}`}>
                    {fmtUsd(pos.unrealizedPnl)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
