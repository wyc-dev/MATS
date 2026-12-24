import { useState, type CSSProperties } from 'react';
import { RotateCcw } from 'lucide-react';
import type {
  APIData,
  AgentModelConfig,
  LLMProviderType,
  ModelDefinition,
  ModelsResponse,
  ProvidersResponse,
} from '../types';

interface AgentMatrixProps {
  modelsData: ModelsResponse | null;
  providersData: ProvidersResponse | null;
  live: APIData | null;
  onAssign: (role: string, provider: LLMProviderType, model: string) => Promise<void>;
  onReset: (role?: string) => Promise<void>;
  onAnnounce: (msg: string) => void;
}

const PROVIDER_LABELS: Record<LLMProviderType, string> = {
  ollama: 'Ollama',
  openai: 'OpenAI API',
  codex: 'Codex CLI',
  'claude-code': 'Claude Code CLI',
  anthropic: 'Anthropic API',
  antigravity: 'Antigravity CLI',
  gemini: 'Gemini API',
};

interface RowDraft {
  inherit: boolean;
  provider: LLMProviderType;
  model: string;
}

export function AgentMatrix({
  modelsData,
  providersData,
  live,
  onAssign,
  onReset,
  onAnnounce,
}: AgentMatrixProps) {
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [busyRole, setBusyRole] = useState<string | null>(null);

  const assignments = modelsData?.assignments ?? [];
  const available = modelsData?.available ?? [];
  const allProviders = (providersData?.providers ?? []).map((p) => p.id);
  const providerList: LLMProviderType[] =
    allProviders.length > 0
      ? allProviders
      : ['ollama', 'codex', 'openai', 'claude-code', 'anthropic', 'antigravity', 'gemini'];

  const getDraft = (a: AgentModelConfig): RowDraft =>
    drafts[a.role] ?? {
      inherit: a.inherited,
      provider: a.provider,
      model: a.model,
    };

  const setDraft = (role: string, next: RowDraft) => {
    setDrafts((prev) => ({ ...prev, [role]: next }));
  };

  const handleApply = async (a: AgentModelConfig) => {
    const draft = getDraft(a);
    setBusyRole(a.role);
    try {
      if (draft.inherit) {
        await onReset(a.role);
        onAnnounce(`${a.title} reset to inherit primary default`);
      } else {
        await onAssign(a.role, draft.provider, draft.model.trim() || a.model);
        onAnnounce(`${a.title} pinned to ${draft.provider} · ${draft.model}`);
      }
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[a.role];
        return copy;
      });
    } finally {
      setBusyRole(null);
    }
  };

  const handleResetAll = async () => {
    setBusyRole('all');
    try {
      await onReset('all');
      setDrafts({});
      onAnnounce('All 9 agents reset to inherit primary default');
    } finally {
      setBusyRole(null);
    }
  };

  const handlePinAllHelium = async () => {
    setBusyRole('preset-helium');
    try {
      for (const a of assignments) {
        await onAssign(a.role, 'antigravity', 'gemini-helium-medium');
      }
      setDrafts({});
      onAnnounce('All 9 agents pinned to Antigravity · gemini-helium-medium');
    } finally {
      setBusyRole(null);
    }
  };

  const statusMap = new Map((live?.agentStatuses ?? []).map((s) => [s.role, s]));
  const debateRounds = live?.debateRounds ?? [];

  return (
    <div className="panel-body">
      <div className="section-header">
        <div>
          <h2>9-Agent Provider &amp; Model Matrix</h2>
          <p className="kpi-sub" style={{ margin: '0.2rem 0 0' }}>
            Every agent defaults to your active primary provider (
            <span className="mono">
              {modelsData?.defaultProvider ?? '—'} · {modelsData?.defaultModel ?? '—'}
            </span>
            ). Pin individual specialists without changing global defaults.
          </p>
        </div>
        <div className="row-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyRole === 'preset-helium' || assignments.length === 0}
            onClick={() => void handlePinAllHelium()}
          >
            Preset: All 9 → Helium Medium
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyRole === 'all'}
            onClick={() => void handleResetAll()}
          >
            <RotateCcw size={14} aria-hidden="true" />
            Reset All 9 to Default
          </button>
        </div>
      </div>

      <div tabIndex={0} role="region" aria-labelledby="agent-matrix-caption" className="table-wrapper">
        <table
          className="data-table"
          style={
            {
              '--label-2': '"Dept"',
              '--label-3': '"Mode"',
              '--label-4': '"Provider"',
              '--label-5': '"Model"',
              '--label-6': '"Live / Latency"',
              '--label-7': '"Actions"',
            } as CSSProperties
          }
        >
          <caption id="agent-matrix-caption">Per-Role Model Routing (9 Specialized MATS Agents)</caption>
          <thead>
            <tr>
              <th scope="col">Agent</th>
              <th scope="col">Dept</th>
              <th scope="col">Mode</th>
              <th scope="col">Provider</th>
              <th scope="col">Model</th>
              <th scope="col">Live / Latency</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {assignments.map((a) => {
              const draft = getDraft(a);
              const modelsForProvider: ModelDefinition[] = available.filter(
                (m) => m.provider === draft.provider,
              );
              const roleTel = providersData?.telemetry.byRole[a.role];
              const liveStatus = statusMap.get(a.role);

              return (
                <tr key={a.role}>
                  <th scope="row">
                    <div>{a.title}</div>
                    <div className="kpi-sub" style={{ fontWeight: 400 }}>{a.description}</div>
                  </th>
                  <td><span className="badge">{a.department}</span></td>
                  <td>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.82rem' }}>
                      <input
                        type="checkbox"
                        checked={draft.inherit}
                        onChange={(e) =>
                          setDraft(a.role, {
                            ...draft,
                            inherit: e.target.checked,
                          })
                        }
                      />
                      Inherit
                    </label>
                  </td>
                  <td>
                    <label className="visually-hidden" htmlFor={`prov-${a.role}`}>
                      Provider for {a.title}
                    </label>
                    <select
                      id={`prov-${a.role}`}
                      className="select select-sm"
                      disabled={draft.inherit}
                      value={draft.provider}
                      onChange={(e) => {
                        const nextProv = e.target.value as LLMProviderType;
                        const firstModel = available.find((m) => m.provider === nextProv)?.id ?? draft.model;
                        setDraft(a.role, { inherit: false, provider: nextProv, model: firstModel });
                      }}
                    >
                      {providerList.map((pid) => (
                        <option key={pid} value={pid}>
                          {PROVIDER_LABELS[pid]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <label className="visually-hidden" htmlFor={`model-${a.role}`}>
                      Model for {a.title}
                    </label>
                    <input
                      id={`model-${a.role}`}
                      className="input input-sm mono"
                      list={`list-${a.role}`}
                      disabled={draft.inherit}
                      value={draft.model}
                      onChange={(e) => setDraft(a.role, { ...draft, inherit: false, model: e.target.value })}
                    />
                    <datalist id={`list-${a.role}`}>
                      {modelsForProvider.map((m) => (
                        <option key={m.id} value={m.id}>{m.label}</option>
                      ))}
                    </datalist>
                  </td>
                  <td className="mono">
                    <span className={`badge ${a.inherited ? '' : 'accent'}`}>
                      {a.inherited ? 'Default' : 'Pinned'}
                    </span>
                    <div className="kpi-sub">
                      {liveStatus?.status ?? 'idle'}
                      {roleTel?.calls ? ` · ${roleTel.avgLatencyMs}ms` : ''}
                    </div>
                  </td>
                  <td>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busyRole === a.role}
                        onClick={() => void handleApply(a)}
                      >
                        Apply
                      </button>
                      {!a.inherited && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busyRole === a.role}
                          onClick={() => void onReset(a.role)}
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <section className="card">
        <h2>HACP Debate Inspector</h2>
        {debateRounds.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No debate rounds recorded yet in this session.</p>
        ) : (
          <div className="card-grid">
            {debateRounds.map((round) => (
              <div key={`${round.roundNumber}-${round.phase}`} className="card">
                <h3>Round {round.roundNumber} · {round.phase.toUpperCase()}</h3>
                {round.statements.slice(0, 6).map((s, idx) => (
                  <div key={idx} className="kpi-sub">
                    <strong className="mono">{s.agentRole}</strong> ({(s.confidence * 100).toFixed(0)}%): {s.content}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
