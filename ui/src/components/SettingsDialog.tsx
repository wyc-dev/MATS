import { Power } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, readToken, saveToken } from '../api';
import { useI18n } from '../i18n';
import { howToStart, isLost } from '../plain';
import { useApp } from '../state';
import { useTheme } from '../theme';
import type { TelegramSettings } from '../types';
import { Button, Confirm, Dialog, Fold, Segmented, Switch, useBusy } from './ui';

function Row({ title, text, children }: { title: string; text?: ReactNode; children: ReactNode }) {
  return (
    <div className="setting">
      <div>
        <h3>{title}</h3>
        {text && <p className="muted">{text}</p>}
      </div>
      {children}
    </div>
  );
}

/** One secret or address. What is saved shows masked and is never sent back to the page. */
function Saved({ label, note, name, settings, onSaved }: { label: string; note?: string; name: string; settings: Record<string, string>; onSaved: () => void }) {
  const { t, why } = useI18n();
  const { notify } = useApp();
  const [value, setValue] = useState('');
  const [busy, run] = useBusy();
  const save = (next: string) =>
    run(async () => {
      try {
        await api.saveSettings({ [name]: next });
        setValue('');
        notify(t('saved'));
        onSaved();
      } catch (err) {
        notify(t('notSaved', { why: why(err) }), true);
      }
    });
  return (
    <form
      className="field-row"
      onSubmit={(e) => {
        e.preventDefault();
        void save(value.trim());
      }}
    >
      <label className="field">
        <span>{label}</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={settings[name] || t('optional')}
          onChange={(e) => setValue(e.target.value)}
        />
        {note && <span className="muted">{note}</span>}
      </label>
      {settings[name] && !value.trim() ? (
        <Button kind="quiet" busy={busy !== null} onClick={() => void save('')}>
          {t('remove')}
        </Button>
      ) : (
        <Button type="submit" busy={busy !== null} disabled={!value.trim()}>
          {t('save')}
        </Button>
      )}
    </form>
  );
}

function Telegram({ settings, onSaved }: { settings: Record<string, string>; onSaved: () => void }) {
  const { t, why } = useI18n();
  const { notify } = useApp();
  const [telegram, setTelegram] = useState<TelegramSettings | null>(null);
  const [busy, run] = useBusy();
  const hasToken = Boolean(settings['TELEGRAM_BOT_API']);
  useEffect(() => {
    void api.telegram().then(setTelegram, () => undefined);
  }, []);

  const change = (next: Partial<TelegramSettings>) => {
    if (!telegram) return;
    setTelegram({ ...telegram, ...next });
    api.saveTelegram(next).catch((err: unknown) => {
      setTelegram(telegram);
      notify(t('notSaved', { why: why(err) }), true);
    });
  };
  const find = () =>
    run(async () => {
      try {
        await api.findTelegramChat();
        setTelegram(await api.telegram());
        notify(t('tgFound'));
      } catch {
        notify(t('tgNotFound'), true);
      }
    });

  return (
    <div className="stack">
      <p className="muted">{t('setTelegramText')}</p>
      <Saved label={t('tgToken')} name="TELEGRAM_BOT_API" settings={settings} onSaved={onSaved} />
      {hasToken && telegram && (
        <>
          <div className="row">
            <span className="muted">{telegram.chatId ? t('tgFound') : t('tgFindText')}</span>
            <Button small busy={busy !== null} onClick={find}>
              {t('tgFind')}
            </Button>
          </div>
          {telegram.chatId && (
            <>
              <Switch label={t('tgOpen')} checked={telegram.openEnabled} onChange={(openEnabled) => change({ openEnabled })} />
              <Switch label={t('tgClose')} checked={telegram.closeEnabled} onChange={(closeEnabled) => change({ closeEnabled })} />
              {telegram.closeEnabled && (
                <Switch label={t('tgProfit')} checked={telegram.profitOnlyClose} onChange={(profitOnlyClose) => change({ profitOnlyClose })} />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function StartOver() {
  const { t } = useI18n();
  const { notify } = useApp();
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  return (
    <Row title={t('setForget')} text={t('setForgetText')}>
      <Button small kind="danger" onClick={() => setAsking(true)}>
        {t('setForgetButton')}
      </Button>
      {asking && (
        <Confirm
          danger
          title={t('setForget')}
          confirm={t('setForgetButton')}
          disabled={typed !== 'RESET'}
          onConfirm={async () => {
            await api.forgetEverything();
            notify(t('forgetDone'));
          }}
          onClose={() => {
            setAsking(false);
            setTyped('');
          }}
        >
          <p>{t('setForgetText')}</p>
          <label className="field">
            <span>{t('setForgetType')}</span>
            <input data-focus value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
          </label>
        </Confirm>
      )}
    </Row>
  );
}

const ACCOUNT_TEXT = {
  none: 'setAccountNone',
  checking: 'state_checking',
  unreachable: 'setAccountSilent',
  refused: 'setAccountRefused',
} as const;

export function SettingsDialog() {
  const { t, lang, setLang } = useI18n();
  const { ai, provider, account, open, stage } = useApp();
  const accountState = account?.state ?? 'checking';
  const [theme, setTheme] = useTheme();
  const [settings, setSettings] = useState<Record<string, string> | null>(null);
  const [token, setToken] = useState(readToken);

  const load = () => void api.settings().then(setSettings, () => undefined);
  useEffect(load, []);

  return (
    <Dialog title={t('settings')} onClose={() => open(null)}>
      <div className="settings">
        <Row title={t('language')}>
          <Segmented
            label={t('language')}
            value={lang}
            options={[
              { value: 'en', label: 'English' },
              { value: 'zh', label: '繁體中文' },
            ]}
            onChange={setLang}
          />
        </Row>
        <Row title={t('theme')}>
          <Segmented
            label={t('theme')}
            value={theme}
            options={[
              { value: 'dark', label: t('dark') },
              { value: 'light', label: t('light') },
            ]}
            onChange={setTheme}
          />
        </Row>
        <Row
          title={t('setAi')}
          text={!ai?.chosenByUser && isLost(provider) ? t('noAi') : provider && `${t(`ai_${provider.id}`)} · ${t(`state_${provider.state}`)}`}
        >
          <Button small onClick={() => open('ai')}>
            {t('manage')}
          </Button>
        </Row>
        <Row
          title={t('setAccount')}
          text={accountState === 'ready' ? account?.address?.replace(/^(.{6}).*(.{4})$/, '$1…$2') : t(ACCOUNT_TEXT[accountState])}
        >
          <Button small onClick={() => open('account')}>
            {t(account?.address ? 'manage' : 'setConnect')}
          </Button>
        </Row>
        {settings && (
          <>
            <Fold title={t('setTelegram')}>
              <Telegram settings={settings} onSaved={load} />
            </Fold>
            <Fold title={t('setMore')}>
              <div className="stack">
                <Saved label={t('setMassive')} note={t('setMassiveNote')} name="MASSIVE_API_KEY" settings={settings} onSaved={load} />
                <Saved label={t('setSupabaseUrl')} name="SUPABASE_URL" settings={settings} onSaved={load} />
                <Saved label={t('setSupabaseKey')} name="SUPABASE_SERVICE_ROLE_KEY" settings={settings} onSaved={load} />
                <form
                  className="field-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveToken(token);
                    location.reload();
                  }}
                >
                  <label className="field">
                    <span>{t('setToken')}</span>
                    <input type="password" autoComplete="off" value={token} placeholder={t('optional')} onChange={(e) => setToken(e.target.value)} />
                    <span className="muted">{t('setTokenText')}</span>
                  </label>
                  <Button type="submit">{t('save')}</Button>
                </form>
              </div>
            </Fold>
          </>
        )}
        <StartOver />
        <Row title={t('turnOff')} text={t('offText', { how: howToStart(t) })}>
          <Button small icon={Power} disabled={stage === 'offline'} onClick={() => open('off')}>
            {t('offDo')}
          </Button>
        </Row>
      </div>
    </Dialog>
  );
}

export function OffDialog() {
  const { t } = useI18n();
  const { open, positions, mode, notify } = useApp();
  return (
    <Confirm
      title={t('offTitle')}
      confirm={t('offDo')}
      cancel={t('offKeep')}
      onConfirm={async () => {
        await api.turnOff();
        notify(t('offDone'));
      }}
      onClose={() => open(null)}
    >
      <p>{t('offText', { how: howToStart(t) })}</p>
      {positions.length > 0 && (
        <p className="note note-warn">{t(mode === 'real' ? 'offReal' : 'offPractice', { n: positions.length })}</p>
      )}
    </Confirm>
  );
}

export function TokenDialog() {
  const { t } = useI18n();
  const { open } = useApp();
  const [token, setToken] = useState('');
  return (
    <Confirm
      title={t('tokenTitle')}
      confirm={t('save')}
      disabled={!token.trim()}
      onConfirm={async () => {
        saveToken(token);
        location.reload();
      }}
      onClose={() => open(null)}
    >
      <p className="muted">{t('tokenText')}</p>
      <label className="field">
        <span>{t('setToken')}</span>
        <input data-focus type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
      </label>
    </Confirm>
  );
}

