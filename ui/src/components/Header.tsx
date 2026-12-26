import { Bot, Moon, Pause, Play, Power, Settings, Sun } from 'lucide-react';
import { useI18n, type TextKey } from '../i18n';
import { isLost } from '../plain';
import { Lens } from '../sky/Sky';
import { useApp } from '../state';
import { useTheme } from '../theme';
import { LanguageChoice } from './LanguageChoice';
import { Badge, Button, IconButton, Light } from './ui';

/** Start or Pause. One button, always in the same place. */
function MainButton() {
  const { t } = useI18n();
  const { live, stage, starting, start, pause, provider, open } = useApp();
  if (!live?.everStarted || stage === 'offline' || stage === 'loading') return null;
  if (!live.paused) {
    return (
      <Button icon={Pause} busy={starting} onClick={pause}>
        {t('pause')}
      </Button>
    );
  }
  return (
    <Button kind="primary" icon={Play} busy={starting} onClick={isLost(provider) ? () => open('ai') : start}>
      {t('start')}
    </Button>
  );
}

function AiChip() {
  const { t } = useI18n();
  const { ai, provider, stage, open } = useApp();
  // On the first screen the AI is the first step.
  if (stage === 'setup' || !ai || !provider) return null;
  const ready = provider.state === 'ready';
  // Without a choice there is no "your AI" whose state could be told.
  const nobody = !ai.chosenByUser && isLost(provider);
  const name = nobody ? t('noAi') : t(`ai_${provider.id}` as TextKey);
  const state = t(ready ? 'state_ready' : nobody ? 'stepAi' : `state_${provider.state}`);
  return (
    <button type="button" className="ai-chip" onClick={() => open('ai')} aria-label={`${name}: ${state}`}>
      <Bot size={16} aria-hidden />
      <span className="ai-chip-name">{name}</span>
      {!ready && !nobody && <span className="ai-chip-state wide-only">{state}</span>}
      <Light signal={ready ? 'good' : isLost(provider) ? 'bad' : 'warn'} />
    </button>
  );
}

export function Header() {
  const { t } = useI18n();
  const { mode, open, stage } = useApp();
  const [theme, setTheme] = useTheme();
  return (
    <header className="topbar">
      <Lens stars />
      <div className="topbar-inner">
        <span className="lockup" role="img" aria-label="MATS, Multi Agent Trading System" />
        {mode === 'real' && (
          <span className="wide-only">
            <Badge signal="warn">{t('realBadge')}</Badge>
          </span>
        )}
        <div className="topbar-tools">
          <AiChip />
          {/* On the first screen of a phone there is room for it; later it is in the settings. */}
          <LanguageChoice short className={stage === 'setup' ? '' : 'wide-only'} />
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
