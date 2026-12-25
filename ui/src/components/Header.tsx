import { Bot, Languages, Moon, Pause, Play, Power, Settings, Sun } from 'lucide-react';
import { useI18n, type TextKey } from '../i18n';
import { isLost } from '../plain';
import { useApp } from '../state';
import { useTheme } from '../theme';
import { Badge, Button, IconButton } from './ui';

/** Start or Pause. One button, always in the same place. */
export function MainButton() {
  const { t } = useI18n();
  const { live, stage, way, starting, start, pause, provider, open } = useApp();
  if (!live?.everStarted || stage === 'offline' || stage === 'loading') return null;
  if (!live.systemPaused) {
    return (
      <Button icon={Pause} busy={starting} onClick={pause}>
        {t('pause')}
      </Button>
    );
  }
  return (
    <Button kind="primary" icon={Play} busy={starting} onClick={way === 'ai' && isLost(provider) ? () => open('ai') : start}>
      {t('start')}
    </Button>
  );
}

function AiChip() {
  const { t } = useI18n();
  const { ai, provider, way, live, open } = useApp();
  // Before the first question is answered nobody has asked for an AI yet.
  const undecided = !live?.marketAgent?.config?.way && !live?.everStarted;
  if (way !== 'ai' || undecided || !ai || !provider) return null;
  const ready = provider.state === 'ready';
  // Without a choice there is no "your AI" whose state could be told.
  const nobody = !ai.chosenByUser && isLost(provider);
  const name = nobody ? t('noAi') : t(`ai_${provider.id}` as TextKey);
  const state = t(ready ? 'state_ready' : nobody ? 'stepAi' : `state_${provider.state}`);
  const tone = ready ? 'good' : isLost(provider) ? 'bad' : 'warn';
  return (
    <button type="button" className={`ai-chip ai-chip-${tone}`} onClick={() => open('ai')} aria-label={`${name}: ${state}`}>
      <Bot size={16} aria-hidden />
      <span className="ai-chip-name">{name}</span>
      {!ready && !nobody && <span className="ai-chip-state wide-only">{state}</span>}
      <span className="dot" aria-hidden />
    </button>
  );
}

export function Header() {
  const { t, lang, setLang } = useI18n();
  const { mode, open, stage } = useApp();
  const [theme, setTheme] = useTheme();
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <span className="lockup" role="img" aria-label="MATS, Multi Agent Trading System" />
        {mode === 'real' && (
          <span className="wide-only">
            <Badge tone="warn">{t('realBadge')}</Badge>
          </span>
        )}
        <div className="topbar-tools">
          <AiChip />
          <button type="button" className="icon-button with-word wide-only" onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
            <Languages size={16} aria-hidden />
            {lang === 'zh' ? 'English' : '繁中'}
          </button>
          <IconButton
            className="wide-only"
            icon={theme === 'dark' ? Sun : Moon}
            label={`${t('theme')}: ${t(theme === 'dark' ? 'light' : 'dark')}`}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          />
          <IconButton icon={Settings} label={t('settings')} onClick={() => open('settings')} />
          <IconButton className="wide-only" icon={Power} label={t('turnOff')} disabled={stage === 'offline'} onClick={() => open('off')} />
          <MainButton />
        </div>
      </div>
    </header>
  );
}
