import { Activity, KeyRound, Pause, Play, RefreshCw, ShieldCheck } from 'lucide-react';
import type { LLMProviderType } from '../types';

export type ThemeMode = 'system' | 'dark' | 'light';

interface HeaderBarProps {
  sseConnected: boolean;
  systemPaused: boolean;
  defaultProvider: LLMProviderType | null;
  defaultModel: string;
  hasToken: boolean;
  theme: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  onTogglePause: () => void;
  onTriggerCycle: () => void;
  onOpenTokenModal: () => void;
}

export function HeaderBar({
  sseConnected,
  systemPaused,
  defaultProvider,
  defaultModel,
  hasToken,
  theme,
  onThemeChange,
  onTogglePause,
  onTriggerCycle,
  onOpenTokenModal,
}: HeaderBarProps) {
  return (
    <header className="app-header">
      <div className="brand-group">
        <div className="brand-mark" aria-hidden="true">
          <ShieldCheck size={20} />
        </div>
        <div>
          <div className="brand-title">MATS</div>
          <div className="brand-subtitle">Agentic Quantitative Trading Desk · Hyperliquid</div>
        </div>
      </div>

      <div className="header-controls">
        <span className="status-pill" aria-label={sseConnected ? 'Live stream connected' : 'Live stream disconnected'}>
          <span className={`status-dot ${sseConnected ? 'online' : 'offline'}`} aria-hidden="true" />
          {sseConnected ? 'Live' : 'Offline'}
        </span>

        {defaultProvider && (
          <span className="status-pill mono" aria-label={`Primary AI provider ${defaultProvider} using ${defaultModel}`}>
            <Activity size={13} aria-hidden="true" />
            {defaultProvider} · {defaultModel}
          </span>
        )}

        <button type="button" className="btn btn-sm" onClick={onTriggerCycle}>
          <RefreshCw size={14} aria-hidden="true" />
          Run Cycle
        </button>

        <button
          type="button"
          className={`btn btn-sm ${systemPaused ? 'btn-primary' : ''}`}
          aria-pressed={systemPaused}
          onClick={onTogglePause}
        >
          {systemPaused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
          {systemPaused ? 'Resume' : 'Pause'}
        </button>

        <label className="visually-hidden" htmlFor="theme-select">Color theme</label>
        <select
          id="theme-select"
          className="select select-sm"
          value={theme}
          onChange={(e) => onThemeChange(e.target.value as ThemeMode)}
        >
          <option value="system">System theme</option>
          <option value="dark">Dark theme</option>
          <option value="light">Light theme</option>
        </select>

        <button type="button" className="btn btn-sm" onClick={onOpenTokenModal}>
          <KeyRound size={14} aria-hidden="true" />
          {hasToken ? 'Token Set' : 'API Token'}
        </button>
      </div>
    </header>
  );
}
