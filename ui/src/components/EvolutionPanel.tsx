import { useState, type CSSProperties } from 'react';
import { RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { APIData, ArchitectureResponse, EvolutionStateResponse } from '../types';
import { ModalDialog } from './ModalDialog';

interface EvolutionPanelProps {
  live: APIData | null;
  architecture: ArchitectureResponse | null;
  evolutionState: EvolutionStateResponse | null;
  onRollback: (reason: string) => Promise<void>;
}

export function EvolutionPanel({
  live,
  architecture,
  evolutionState,
  onRollback,
}: EvolutionPanelProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);

  const trades = (live?.tradeRecords ?? []).slice(-30).reverse();
  const status = live?.status;
  const gov = architecture?.governance;
  const genome = evolutionState?.activeGenome;
  const ep = evolutionState?.episodeStore;
  const cli = architecture?.evolution?.cliConcurrency;
  const canRollback = Boolean(genome && genome.parentVersion !== null);

  const handleConfirmRollback = async () => {
    setRollingBack(true);
    try {
      await onRollback('Operator initiated rollback from UI');
      setConfirmOpen(false);
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <div className="panel-body">
      <div className="kpi-grid">
        <div className="card">
          <span className="kpi-label">Active Genome</span>
          <span className="kpi-value">v{genome?.version ?? architecture?.evolution?.activeVersion ?? 1}</span>
          <span className="kpi-sub mono">
            {genome?.promptRevision ?? architecture?.evolution?.promptRevision ?? 'prompt-v0-baseline'}
          </span>
        </div>

        <div className="card">
          <span className="kpi-label">Episode Vector Memory</span>
          <span className="kpi-value">{ep?.count ?? architecture?.evolution?.episodeCount ?? 0}</span>
          <span className="kpi-sub">
            {ep?.dim ?? 12}-d Float32Array · Zero-Lookahead · No External DB
          </span>
        </div>

        <div className="card">
          <span className="kpi-label">CLI Subprocess Pool</span>
          <span className="kpi-value">
            {cli ? `${cli.active}/${cli.maxConcurrency}` : '—'}
          </span>
          <span className="kpi-sub">
            Queued: {cli?.queued ?? 0} · Mac safe cap
          </span>
        </div>

        <div className="card">
          <span className="kpi-label">Recent-20 Win Rate</span>
          <span className="kpi-value">
            {status ? `${(status.recent20WinRate * 100).toFixed(1)}%` : '—'}
          </span>
          <span className="kpi-sub">Sample: {status?.recent20Count ?? 0} trades</span>
        </div>

        <div className="card">
          <span className="kpi-label">Judge Layer Integrity</span>
          <span className={`kpi-value ${gov?.judgeLayerIntact ? 'pos' : 'neg'}`} style={{ fontSize: '1.1rem' }}>
            {gov ? (gov.judgeLayerIntact ? 'INTACT' : 'BROKEN') : '—'}
          </span>
          <span className="kpi-sub">se-bootstrap-guard.ts</span>
        </div>
      </div>

      {/* Active Strategy Genome & Immutable Safety Rails */}
      <section className="card">
        <div className="section-header">
          <div>
            <h2>Evolution Governance &amp; Auto-Rollback</h2>
            <p className="kpi-sub" style={{ margin: '0.2rem 0 0' }}>
              Promotions require passing <code>applyResearchGates</code> + shadow trades. Auto-rollback triggers if live DD &gt;{' '}
              {evolutionState?.rollbackPolicy.maxDrawdownPct ?? 6}% or mean return &lt;{' '}
              {evolutionState?.rollbackPolicy.minMeanReturnBps ?? -15} bps after{' '}
              {evolutionState?.rollbackPolicy.minLiveTrades ?? 10} live trades.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canRollback || rollingBack}
            onClick={() => setConfirmOpen(true)}
          >
            <RotateCcw size={14} aria-hidden="true" />
            Rollback to Parent
          </button>
        </div>

        {evolutionState && (
          <div tabIndex={0} role="region" aria-labelledby="genome-caption" className="table-wrapper">
            <table
              className="data-table"
              style={
                {
                  '--label-2': '"Active Value"',
                  '--label-3': '"Safety Rail Min"',
                  '--label-4': '"Safety Rail Max"',
                } as CSSProperties
              }
            >
              <caption id="genome-caption">Active Genome Parameters vs Immutable Safety Rails</caption>
              <thead>
                <tr>
                  <th scope="col">Parameter</th>
                  <th scope="col">Active Value</th>
                  <th scope="col">Safety Rail Min</th>
                  <th scope="col">Safety Rail Max</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(evolutionState.safetyRails).map(([key, rail]) => (
                  <tr key={key}>
                    <th scope="row" className="mono">{key}</th>
                    <td className="mono">{genome?.params[key] ?? rail.default}</td>
                    <td className="mono">{rail.min}</td>
                    <td className="mono">{rail.max}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Evolution Ledger */}
      {evolutionState && (
        <div tabIndex={0} role="region" aria-labelledby="ledger-caption" className="table-wrapper">
          <table
            className="data-table"
            style={
              {
                '--label-2': '"Event"',
                '--label-3': '"Version"',
                '--label-4': '"Summary"',
              } as CSSProperties
            }
          >
            <caption id="ledger-caption">Promotion &amp; Rollback Ledger</caption>
            <thead>
              <tr>
                <th scope="col">Timestamp</th>
                <th scope="col">Event</th>
                <th scope="col">Version</th>
                <th scope="col">Summary</th>
              </tr>
            </thead>
            <tbody>
              {evolutionState.ledger.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">No evolution transitions recorded yet. Baseline v1 active.</td>
                </tr>
              ) : (
                evolutionState.ledger.slice(0, 20).map((entry, idx) => (
                  <tr key={`${entry.ts}-${idx}`}>
                    <th scope="row" className="mono">{new Date(entry.ts).toLocaleString()}</th>
                    <td>
                      <span
                        className={`badge ${
                          entry.event === 'promoted' || entry.event === 'evaluated_pass'
                            ? 'ok'
                            : entry.event.includes('rollback') || entry.event === 'rejected'
                              ? 'bad'
                              : ''
                        }`}
                      >
                        {entry.event}
                      </span>
                    </td>
                    <td className="mono">
                      v{entry.fromVersion} → v{entry.toVersion}
                    </td>
                    <td>{entry.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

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

      <ModalDialog
        open={confirmOpen}
        title="Confirm Genome Rollback"
        onClose={() => setConfirmOpen(false)}
      >
        <div className="panel-body">
          <p style={{ margin: 0 }}>
            Roll back active genome from <strong>v{genome?.version ?? 1}</strong> to parent{' '}
            <strong>v{genome?.parentVersion ?? 1}</strong>? The live monitor window will reset and an audit entry will be recorded in the ledger.
          </p>
          <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setConfirmOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={rollingBack}
              onClick={() => void handleConfirmRollback()}
            >
              {rollingBack ? 'Rolling back...' : 'Confirm Rollback'}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
