import type { CSSProperties } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type { APIData, ProvidersResponse } from '../types';

interface CommandDeskProps {
  live: APIData | null;
  providers: ProvidersResponse | null;
}

function fmtUsd(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `$${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function CommandDesk({ live, providers }: CommandDeskProps) {
  const status = live?.status;
  const positions = Object.values(live?.portfolio?.positions ?? {});
  const consensus = live?.consensus;
  const replyGuard = consensus?.replyGuard;
  const guardFlagged = Boolean(
    replyGuard && (replyGuard.executionClaim !== null || replyGuard.unsuppliedFigures.length > 0),
  );
  const activeTelemetry = providers
    ? providers.telemetry.byProvider[providers.defaultProvider]
    : undefined;
  const activeAgents = live?.cycleProgress?.agents ?? [];
  const doneAgents = activeAgents.filter((a) => a.status === 'done').length;
  const progressPct = activeAgents.length > 0 ? Math.round((doneAgents / activeAgents.length) * 100) : 0;

  return (
    <div className="panel-body">
      <div className="kpi-grid">
        <div className="card">
          <span className="kpi-label">Equity</span>
          <span className="kpi-value">{fmtUsd(status?.equity)}</span>
          <span className="kpi-sub">Balance: {fmtUsd(status?.balance)}</span>
        </div>

        <div className="card">
          <span className="kpi-label">Total PnL</span>
          <span className={`kpi-value ${(status?.totalPnl ?? 0) >= 0 ? 'pos' : 'neg'}`}>
            {fmtUsd(status?.totalPnl)}
          </span>
          <span className="kpi-sub mono">
            {status ? `${(status.totalPnlPct * 100).toFixed(2)}%` : '—'}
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

      <div className="card-grid">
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
              Waiting for the first HACP decision cycle. Trigger a cycle or connect an AI provider in the Provider Hub.
            </p>
          )}
        </div>

        <div className="card">
          <div className="section-header">
            <h2>HACP Cycle Progress</h2>
            <span className="badge mono">Cycle #{status?.cycles ?? 0}</span>
          </div>
          <div className="kpi-sub">
            Phase: <strong>{live?.cycleProgress?.phase ?? (status?.cycleInProgress ? 'running' : 'idle')}</strong>
            {live?.cycleProgress?.round ? ` · Round ${live.cycleProgress.round}` : ''}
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
          <div className="kpi-sub">
            {doneAgents}/{activeAgents.length || 9} agents reported · Last cycle:{' '}
            {status?.lastCycleDuration ? `${(status.lastCycleDuration / 1000).toFixed(1)}s` : '—'}
          </div>
        </div>
      </div>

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
