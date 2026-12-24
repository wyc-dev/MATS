import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Activity, Bot, Cpu, ShieldCheck, TrendingUp } from 'lucide-react';
import {
  ApiAuthError,
  assignAgentModel,
  configureProvider,
  connectEventStream,
  fetchArchitecture,
  fetchEvolutionState,
  fetchModels,
  fetchProviders,
  getStoredToken,
  postControl,
  resetAgentModel,
  setDefaultProvider,
  setStoredToken,
  testProvider,
  triggerEvolutionRollback,
} from './api/client';
import type {
  APIData,
  ArchitectureResponse,
  EvolutionStateResponse,
  LLMProviderType,
  ModelsResponse,
  ProvidersResponse,
} from './types';
import { HeaderBar, type ThemeMode } from './components/HeaderBar';
import { CommandDesk } from './components/CommandDesk';
import { ProviderHub } from './components/ProviderHub';
import { AgentMatrix } from './components/AgentMatrix';
import { SafetyGatesPanel } from './components/SafetyGatesPanel';
import { EvolutionPanel } from './components/EvolutionPanel';
import { ModalDialog } from './components/ModalDialog';

type TabId = 'desk' | 'providers' | 'agents' | 'safety' | 'evolution';

const TABS: ReadonlyArray<{ id: TabId; label: string; heading: string }> = [
  { id: 'desk', label: 'Command Desk', heading: 'Command Desk' },
  { id: 'providers', label: 'AI Providers', heading: 'Multi-Provider AI Auth Hub' },
  { id: 'agents', label: '9-Agent Matrix', heading: '9-Agent Model Matrix & Debate' },
  { id: 'safety', label: 'Safety & Gates', heading: 'Execution Safety & Research Gates' },
  { id: 'evolution', label: 'Evolution & Audit', heading: 'Evolution & System Engineer Audit' },
];

const THEME_KEY = 'mats_theme_mode';

function readInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
  } catch {
    // ignore storage errors
  }
  return 'system';
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>('desk');
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [live, setLive] = useState<APIData | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [providersData, setProvidersData] = useState<ProvidersResponse | null>(null);
  const [modelsData, setModelsData] = useState<ModelsResponse | null>(null);
  const [archData, setArchData] = useState<ArchitectureResponse | null>(null);
  const [evolutionState, setEvolutionState] = useState<EvolutionStateResponse | null>(null);
  const [tokenModalOpen, setTokenModalOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState(() => getStoredToken());
  const [announcement, setAnnouncement] = useState('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tokenInputId = useId();
  const tokenHintId = useId();

  const announce = useCallback((message: string) => {
    setAnnouncement(message);
  }, []);

  const handleUnauthorized = useCallback(() => {
    setTokenModalOpen(true);
    setErrorBanner('API Bearer token required to access protected routes.');
  }, []);

  useEffect(() => {
    if (theme === 'system') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const loadAll = useCallback(async () => {
    try {
      const [prov, mods, arch, evo] = await Promise.all([
        fetchProviders(handleUnauthorized),
        fetchModels(handleUnauthorized),
        fetchArchitecture(handleUnauthorized),
        fetchEvolutionState(handleUnauthorized).catch(() => null),
      ]);
      setProvidersData(prov);
      setModelsData(mods);
      setArchData(arch);
      if (evo) setEvolutionState(evo);
      setErrorBanner(null);
    } catch (err) {
      if (err instanceof ApiAuthError) return;
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }, [handleUnauthorized]);

  useEffect(() => {
    void loadAll();
    const disconnect = connectEventStream(
      (data) => {
        if (!document.hidden) setLive(data);
      },
      (connected) => setSseConnected(connected),
    );
    const onVisibility = () => {
      if (!document.hidden) void loadAll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      disconnect();
    };
  }, [loadAll]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TABS.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const target = TABS[nextIdx]!;
      setActiveTab(target.id);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  const handleSaveToken = (e: FormEvent) => {
    e.preventDefault();
    setStoredToken(tokenInput);
    setTokenModalOpen(false);
    announce('API token updated in session storage');
    void loadAll();
  };

  const handleSetDefaultProvider = async (provider: LLMProviderType, defaultModel?: string) => {
    await setDefaultProvider(provider, defaultModel, handleUnauthorized);
    announce(`Primary provider set to ${provider}`);
    await loadAll();
  };

  const handleConfigureProvider = async (payload: {
    provider: LLMProviderType;
    apiKey?: string;
    baseUrl?: string;
    defaultModel?: string;
  }) => {
    await configureProvider(payload, handleUnauthorized);
    await loadAll();
  };

  const handleTestProvider = async (provider: LLMProviderType) => {
    const res = await testProvider(provider, handleUnauthorized);
    await loadAll();
    return { ok: res.ok, latencyMs: res.latencyMs, detail: res.detail };
  };

  const handleAssignAgent = async (role: string, provider: LLMProviderType, model: string) => {
    await assignAgentModel(role, provider, model, handleUnauthorized);
    await loadAll();
  };

  const handleResetAgent = async (role?: string) => {
    await resetAgentModel(role, handleUnauthorized);
    await loadAll();
  };

  const handleRollback = async (reason: string) => {
    try {
      const res = await triggerEvolutionRollback(reason, handleUnauthorized);
      setEvolutionState(res.state);
      announce(res.rolledBack ? `Rolled back genome v${res.fromVersion} → v${res.toVersion}` : res.reason);
      await loadAll();
    } catch (err) {
      announce(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTogglePause = async () => {
    try {
      const action = live?.systemPaused ? 'resume' : 'pause';
      await postControl(action, handleUnauthorized);
      announce(action === 'pause' ? 'Trading engine paused' : 'Trading engine resumed');
    } catch (err) {
      announce(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTriggerCycle = async () => {
    try {
      await postControl('cycle', handleUnauthorized);
      announce('Triggered decision cycle');
    } catch (err) {
      announce(err instanceof Error ? err.message : String(err));
    }
  };

  const currentTabMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0]!;
  const tabIcon = (id: TabId) => {
    switch (id) {
      case 'desk': return <Activity size={15} aria-hidden="true" />;
      case 'providers': return <Cpu size={15} aria-hidden="true" />;
      case 'agents': return <Bot size={15} aria-hidden="true" />;
      case 'safety': return <ShieldCheck size={15} aria-hidden="true" />;
      case 'evolution': return <TrendingUp size={15} aria-hidden="true" />;
    }
  };

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>

      <HeaderBar
        sseConnected={sseConnected}
        systemPaused={Boolean(live?.systemPaused)}
        defaultProvider={providersData?.defaultProvider ?? modelsData?.defaultProvider ?? null}
        defaultModel={providersData?.defaultModel ?? modelsData?.defaultModel ?? ''}
        hasToken={getStoredToken().length > 0}
        theme={theme}
        onThemeChange={setTheme}
        onTogglePause={() => void handleTogglePause()}
        onTriggerCycle={() => void handleTriggerCycle()}
        onOpenTokenModal={() => setTokenModalOpen(true)}
      />

      <nav className="workspace-nav" aria-label="Workspace">
        <div
          role="tablist"
          aria-label="Workspace views"
          className="tablist"
          onKeyDown={handleTabKeyDown}
        >
          {TABS.map((tab, idx) => {
            const selected = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
              >
                {tabIcon(tab.id)}
                {tab.label}
              </button>
            );
          })}
        </div>
      </nav>

      <main className="app-main">
        <h1 id="main-content" tabIndex={-1} className="page-heading">
          {currentTabMeta.heading}
        </h1>

        {errorBanner && (
          <div className="banner error" style={{ marginBlockEnd: '1rem' }}>
            {errorBanner}
          </div>
        )}

        <div role="tabpanel" aria-labelledby="tab-desk" hidden={activeTab !== 'desk'}>
          <CommandDesk
            live={live}
            providers={providersData}
            architecture={archData}
            onJumpToTab={(tab) => setActiveTab(tab)}
          />
        </div>

        <div role="tabpanel" aria-labelledby="tab-providers" hidden={activeTab !== 'providers'}>
          <ProviderHub
            providersData={providersData}
            availableModels={modelsData?.available ?? []}
            onRefresh={loadAll}
            onTest={handleTestProvider}
            onSetDefault={handleSetDefaultProvider}
            onConfigure={handleConfigureProvider}
            onAnnounce={announce}
          />
        </div>

        <div role="tabpanel" aria-labelledby="tab-agents" hidden={activeTab !== 'agents'}>
          <AgentMatrix
            modelsData={modelsData}
            providersData={providersData}
            live={live}
            onAssign={handleAssignAgent}
            onReset={handleResetAgent}
            onAnnounce={announce}
          />
        </div>

        <div role="tabpanel" aria-labelledby="tab-safety" hidden={activeTab !== 'safety'}>
          <SafetyGatesPanel architecture={archData} />
        </div>

        <div role="tabpanel" aria-labelledby="tab-evolution" hidden={activeTab !== 'evolution'}>
          <EvolutionPanel
            live={live}
            architecture={archData}
            evolutionState={evolutionState}
            onRollback={handleRollback}
          />
        </div>
      </main>

      <footer className="app-footer">
        <span>MATS v2 · Isolated Margin &amp; Deterministic Safety Rails Active</span>
        <span>All CLI auth uses official shell-free subcommands · API keys stay in .env (0600)</span>
      </footer>

      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <ModalDialog
        open={tokenModalOpen}
        title="API Bearer Token"
        onClose={() => setTokenModalOpen(false)}
      >
        <form onSubmit={handleSaveToken}>
          <div className="field">
            <label htmlFor={tokenInputId}>MATS_API_TOKEN</label>
            <span id={tokenHintId} className="field-hint">
              Stored only in sessionStorage for this browser tab. Leave blank to clear.
            </span>
            <input
              id={tokenInputId}
              name="token"
              type="password"
              className="input mono"
              aria-describedby={tokenHintId}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              autoFocus
            />
          </div>
          <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setTokenModalOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save Token
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
