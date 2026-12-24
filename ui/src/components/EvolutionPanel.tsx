import type { CSSProperties } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type { APIData, ArchitectureResponse } from '../types';

interface EvolutionPanelProps {
  live: APIData | null;
  architecture: ArchitectureResponse | null;
}

export function EvolutionPanel({ live, architecture }: EvolutionPanelProps) {
  const trades = (live?.tradeRecords ?? []).slice(-30).reverse();
  const status = live?.status;
  const gov = architecture?.governance;

  return (
    <div className="panel-body">
      <div className="kpi-grid">
        <div className="card">
          <span className="kpi-label">Recent-20 Win Rate</span>
          <span className="kpi-value">
            {status ? `${(status.recent20WinRate * 100).toFixed(1)}%` : '—'}
          </span>
          <span className="kpi-sub">Sample: {status?.recent20Count ?? 0} trades</span>
        </div>
        <div className="card">
          <span className="kpi-label">Execution Fees</span>
          <span className="kpi-value">
            {live?.executionStats ? `$${live.executionStats.totalFees.toFixed(2)}` : '—'}
          </span>
          <span className="kpi-sub">
            Avg slip: {live?.executionStats ? `${live.executionStats.avgSlippageBps.toFixed(1)} bps` : '—'}
          </span>
        </div>
        <div className="card">
          <span className="kpi-label">Judge Layer Integrity</span>
          <span className={`kpi-value ${gov?.judgeLayerIntact ? 'pos' : 'neg'}`} style={{ fontSize: '1.1rem' }}>
            {gov ? (gov.judgeLayerIntact ? 'INTACT' : 'BROKEN') : '—'}
          </span>
          <span className="kpi-sub">se-bootstrap-guard.ts</span>
        </div>
      </div>

      <section className="card">
        <div className="section-header">
          <h2>System Engineer Governance (Opt-In)</h2>
          <span className={`badge ${gov?.judgeLayerIntact ? 'ok' : 'bad'}`}>
            {gov?.judgeLayerIntact ? <ShieldCheck size={13} aria-hidden="true" /> : <ShieldAlert size={13} aria-hidden="true" />}
            Shell-Free execFile
          </span>
        </div>
        <dl className="kv-list">
          <div className="kv-item">
            <dt>SYSTEM_ENGINEER_ENABLED</dt>
            <dd>{gov?.systemEngineerEnabled ? 'true' : 'false (default)'}</dd>
          </div>
          <div className="kv-item">
            <dt>SYSTEM_ENGINEER_SELF_MOD</dt>
            <dd>{gov?.systemEngineerSelfMod ? 'true' : 'false (default)'}</dd>
          </div>
          <div className="kv-item">
            <dt>SYSTEM_ENGINEER_AUTO_COMMIT</dt>
            <dd>{gov?.systemEngineerAutoCommit ? 'true' : 'false (default)'}</dd>
          </div>
        </dl>
        <div className="kpi-sub">
          Allowed scope: <span className="mono">{gov?.allowedPrefixes.join(', ') ?? '—'}</span>
        </div>
        <div className="kpi-sub">
          Forbidden scope: <span className="mono">{gov?.forbiddenPrefixes.join(', ') ?? '—'}</span>
        </div>

        {gov && gov.recentRecommendations.length > 0 && (
          <div className="panel-body" style={{ gap: '0.5rem' }}>
            <h3>Recent Recommendations</h3>
            {gov.recentRecommendations.slice(0, 6).map((rec, idx) => (
              <div key={idx} className="banner">
                <strong>{rec.title ?? 'Untitled'}</strong>{' '}
                <span className="badge">{rec.applied ? 'Applied' : rec.rolledBack ? 'Rolled Back' : 'Skipped'}</span>
                <div className="kpi-sub mono">{rec.file ?? ''} — {rec.reason ?? ''}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      <div tabIndex={0} role="region" aria-labelledby="trades-caption" className="table-wrapper">
        <table
          className="data-table"
          style={
            {
              '--label-2': '"Side"',
              '--label-3': '"Entry"',
              '--label-4': '"Exit"',
              '--label-5': '"Lev"',
              '--label-6': '"PnL"',
              '--label-7': '"Status"',
            } as CSSProperties
          }
        >
          <caption id="trades-caption">Recent Trade History</caption>
          <thead>
            <tr>
              <th scope="col">Symbol</th>
              <th scope="col">Side</th>
              <th scope="col">Entry</th>
              <th scope="col">Exit</th>
              <th scope="col">Lev</th>
              <th scope="col">PnL</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {trades.length === 0 ? (
              <tr>
                <td colSpan={7} className="muted">No trade records available.</td>
              </tr>
            ) : (
              trades.map((t) => (
                <tr key={t.id}>
                  <th scope="row" className="mono">{t.symbol}</th>
                  <td>
                    <span className={`badge ${t.side === 'buy' ? 'ok' : 'bad'}`}>
                      {t.side.toUpperCase()}
                    </span>
                  </td>
                  <td className="mono">{t.entryPrice.toFixed(4)}</td>
                  <td className="mono">{t.exitPrice ? t.exitPrice.toFixed(4) : '—'}</td>
                  <td className="mono">{t.leverage}×</td>
                  <td className={`mono ${t.pnl >= 0 ? 'pos' : 'neg'}`}>
                    ${t.pnl.toFixed(2)} ({(t.pnlPct * 100).toFixed(2)}%)
                  </td>
                  <td><span className="badge">{t.status}</span></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
