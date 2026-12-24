import { useId, useState, type FormEvent } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, RefreshCw, Terminal } from 'lucide-react';
import type { LLMProviderType, ModelDefinition, ProviderStatus, ProvidersResponse } from '../types';
import { ModalDialog } from './ModalDialog';

interface ProviderHubProps {
  providersData: ProvidersResponse | null;
  availableModels: ModelDefinition[];
  onRefresh: () => Promise<void>;
  onTest: (id: LLMProviderType) => Promise<{ ok: boolean; latencyMs: number; detail: string }>;
  onSetDefault: (id: LLMProviderType, defaultModel?: string) => Promise<void>;
  onConfigure: (payload: {
    provider: LLMProviderType;
    apiKey?: string;
    baseUrl?: string;
    defaultModel?: string;
  }) => Promise<void>;
  onAnnounce: (msg: string) => void;
}

export function ProviderHub({
  providersData,
  availableModels,
  onRefresh,
  onTest,
  onSetDefault,
  onConfigure,
  onAnnounce,
}: ProviderHubProps) {
  const [testingId, setTestingId] = useState<LLMProviderType | null>(null);
  const [testResults, setTestResults] = useState<Record<string, string>>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});
  const [apiModalProvider, setApiModalProvider] = useState<ProviderStatus | null>(null);
  const [cliModalProvider, setCliModalProvider] = useState<ProviderStatus | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const keyInputId = useId();
  const keyHintId = useId();
  const urlInputId = useId();

  const providers = providersData?.providers ?? [];
  const cliProviders = providers.filter((p) => p.authKind === 'cli_oauth');
  const apiProviders = providers.filter((p) => p.authKind !== 'cli_oauth');

  const handleTest = async (id: LLMProviderType) => {
    setTestingId(id);
    try {
      const res = await onTest(id);
      const summary = `${res.ok ? 'OK' : 'FAIL'} · ${res.latencyMs}ms · ${res.detail}`;
      setTestResults((prev) => ({ ...prev, [id]: summary }));
      onAnnounce(`${id}: ${summary}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResults((prev) => ({ ...prev, [id]: `ERROR · ${msg}` }));
    } finally {
      setTestingId(null);
    }
  };

  const openApiConfig = (p: ProviderStatus) => {
    setApiKeyInput('');
    setBaseUrlInput(p.baseUrl ?? '');
    setShowKey(false);
    setApiModalProvider(p);
  };

  const handleSaveApiConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!apiModalProvider) return;
    setSaving(true);
    try {
      const payload: { provider: LLMProviderType; apiKey?: string; baseUrl?: string } = {
        provider: apiModalProvider.id,
      };
      if (apiKeyInput.trim()) payload.apiKey = apiKeyInput.trim();
      if ((apiModalProvider.id === 'ollama' || apiModalProvider.id === 'openai') && baseUrlInput.trim()) {
        payload.baseUrl = baseUrlInput.trim();
      }
      await onConfigure(payload);
      onAnnounce(`Updated configuration for ${apiModalProvider.label}`);
      setApiModalProvider(null);
      setApiKeyInput('');
    } catch (err) {
      onAnnounce(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      onAnnounce(`Copied "${cmd}" to clipboard`);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      onAnnounce(`Run manually: ${cmd}`);
    }
  };

  const renderCard = (p: ProviderStatus) => {
    const isDefault = providersData?.defaultProvider === p.id;
    const providerModels = availableModels.filter((m) => m.provider === p.id);
    const selectedModel = modelDrafts[p.id] ?? p.defaultModel;
    const telemetry = providersData?.telemetry.byProvider[p.id];

    return (
      <article key={p.id} className="card">
        <div className="section-header">
          <h3>{p.label}</h3>
          <div className="row-actions">
            {isDefault && <span className="badge accent">Primary Default</span>}
            <span className={`badge ${p.connected ? 'ok' : p.configured ? 'caution' : 'bad'}`}>
              {p.connected ? 'Connected' : p.configured ? 'Not Signed In' : 'Unconfigured'}
            </span>
          </div>
        </div>

        <div className="kpi-sub">
          {p.accountLabel ?? p.maskedHint ?? p.detail}
          {telemetry?.calls ? ` · ${telemetry.calls} calls (${telemetry.avgLatencyMs}ms avg)` : ''}
        </div>

        <div className="field" style={{ marginBlockEnd: '0.25rem' }}>
          <label htmlFor={`default-model-${p.id}`}>Default model</label>
          <select
            id={`default-model-${p.id}`}
            className="select select-sm mono"
            value={selectedModel}
            onChange={(e) => setModelDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
          >
            {!providerModels.some((m) => m.id === selectedModel) && (
              <option value={selectedModel}>{selectedModel}</option>
            )}
            {providerModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} ({m.category})
              </option>
            ))}
          </select>
        </div>

        <div className="row-actions">
          <button
            type="button"
            className={`btn btn-sm ${isDefault ? '' : 'btn-primary'}`}
            onClick={() => void onSetDefault(p.id, selectedModel)}
          >
            {isDefault ? 'Save Default Model' : 'Set as Primary'}
          </button>

          <button
            type="button"
            className="btn btn-sm"
            disabled={testingId === p.id}
            onClick={() => void handleTest(p.id)}
          >
            <RefreshCw size={13} aria-hidden="true" />
            {testingId === p.id ? 'Testing...' : 'Test'}
          </button>

          {p.authKind === 'cli_oauth' ? (
            <>
              <button type="button" className="btn btn-sm" onClick={() => void copyCommand(p.loginCommand ?? '')}>
                <Copy size={13} aria-hidden="true" />
                Copy Login
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setCliModalProvider(p)}>
                <Terminal size={13} aria-hidden="true" />
                Guide
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-sm" onClick={() => openApiConfig(p)}>
              <KeyRound size={13} aria-hidden="true" />
              Configure
            </button>
          )}
        </div>

        {testResults[p.id] && <div className="kpi-sub mono">{testResults[p.id]}</div>}
      </article>
    );
  };

  return (
    <div className="panel-body">
      <div className="section-header">
        <div>
          <h2>Official CLI Subscriptions &amp; OAuth</h2>
          <p className="kpi-sub" style={{ margin: '0.2rem 0 0' }}>
            Uses official shell-free CLI auth (`codex login`, `claude auth login`, `agy login`). Zero credential scraping.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void onRefresh()}>
          <RefreshCw size={14} aria-hidden="true" />
          Re-check All
        </button>
      </div>

      <div className="card-grid">{cliProviders.map(renderCard)}</div>

      <div className="section-header" style={{ marginBlockStart: '0.5rem' }}>
        <div>
          <h2>Direct API Keys &amp; Local Engines</h2>
          <p className="kpi-sub" style={{ margin: '0.2rem 0 0' }}>
            API keys are stored only in <code>.env</code> (mode <code>0600</code>) and never written to JSON state or returned raw over HTTP.
          </p>
        </div>
      </div>

      <div className="card-grid">{apiProviders.map(renderCard)}</div>

      <ModalDialog
        open={apiModalProvider !== null}
        title={`Configure ${apiModalProvider?.label ?? ''}`}
        onClose={() => setApiModalProvider(null)}
      >
        {apiModalProvider && (
          <form onSubmit={(e) => void handleSaveApiConfig(e)}>
            <div className="field">
              <label htmlFor={keyInputId}>API Key (leave blank to keep existing)</label>
              <span id={keyHintId} className="field-hint">
                Current: {apiModalProvider.maskedHint ?? 'not set'}. Stored securely in .env (0600).
              </span>
              <div className="secret-row">
                <input
                  id={keyInputId}
                  name="apiKey"
                  type={showKey ? 'text' : 'password'}
                  className="input mono"
                  aria-describedby={keyHintId}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="Enter new key..."
                  autoFocus
                />
                <button
                  type="button"
                  className="btn"
                  aria-pressed={showKey}
                  aria-label={showKey ? 'Hide API key' : 'Show API key'}
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                </button>
              </div>
            </div>

            {(apiModalProvider.id === 'ollama' || apiModalProvider.id === 'openai') && (
              <div className="field">
                <label htmlFor={urlInputId}>Base URL</label>
                <input
                  id={urlInputId}
                  name="baseUrl"
                  type="url"
                  className="input mono"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  required
                />
              </div>
            )}

            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setApiModalProvider(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving...' : 'Save Configuration'}
              </button>
            </div>
          </form>
        )}
      </ModalDialog>

      <ModalDialog
        open={cliModalProvider !== null}
        title={`Sign in to ${cliModalProvider?.label ?? ''}`}
        onClose={() => setCliModalProvider(null)}
      >
        {cliModalProvider && (
          <div className="panel-body">
            <p style={{ margin: 0 }}>
              Run the official CLI login command in your terminal, complete sign-in in the browser, then re-check status below:
            </p>
            <div className="code-block">
              <code>{cliModalProvider.loginCommand}</code>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void copyCommand(cliModalProvider.loginCommand ?? '')}
              >
                {copiedCmd ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                {copiedCmd ? 'Copied' : 'Copy'}
              </button>
            </div>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setCliModalProvider(null)}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void handleTest(cliModalProvider.id);
                  setCliModalProvider(null);
                }}
              >
                Re-check Status
              </button>
            </div>
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
