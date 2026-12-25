import { ExternalLink } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { useI18n } from '../i18n';
import { isLost } from '../plain';
import { useApp } from '../state';
import type { LoginState, ModelInfo, ProviderId, ProviderStatus, TestReply } from '../types';
import { Badge, Button, Dialog, Elapsed, Fold, OutLink, useBusy, type Tone } from './ui';

const SIGN_IN: readonly ProviderId[] = ['antigravity', 'codex', 'claude-code', 'ollama'];
const WITH_KEY: readonly ProviderId[] = ['openai', 'anthropic', 'gemini'];

const toneOf = (p: ProviderStatus): Tone =>
  p.state === 'ready' ? 'good' : p.state === 'key_rejected' || p.state === 'no_model' ? 'bad' : p.state === 'unknown' ? 'warn' : 'neutral';

const isActive = (login: LoginState | null) => login?.phase === 'installing' || login?.phase === 'starting' || login?.phase === 'waiting';

/** Starts the AI's own sign-in on the computer that runs MATS (and its installer before, if need be) and follows it to the end. */
function useLogin(id: ProviderId, onDone: () => void) {
  const { why } = useI18n();
  const [login, setLogin] = useState<LoginState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  const active = isActive(login);

  // A sign-in that was started before this window opened goes on here.
  useEffect(() => {
    void api.login(id).then((l) => isActive(l) && setLogin(l), () => undefined);
  }, [id]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      void api.login(id).then((next) => {
        setLogin(next);
        if (next?.phase === 'done') done.current();
      }, () => undefined);
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [id, active]);

  const start = useCallback(() => {
    setError(null);
    setCancelled(false);
    api.startLogin(id).then(setLogin, (err: unknown) => setError(why(err)));
  }, [id, why]);
  const cancel = useCallback(() => {
    setLogin(null);
    setCancelled(true);
    api.cancelLogin(id).catch(() => undefined);
  }, [id]);
  return { login, active, error, cancelled, start, cancel };
}

function SigningIn({ id, login, onCancel }: { id: ProviderId; login: LoginState; onCancel: () => void }) {
  const { t, why } = useI18n();
  const { notify } = useApp();
  const [code, setCode] = useState('');
  const send = (e: FormEvent) => {
    e.preventDefault();
    api.sendLoginCode(id, code.trim()).then(
      () => setCode(''),
      (err: unknown) => notify(why(err), true),
    );
  };
  const installing = login.phase === 'installing';
  return (
    <div className="signing">
      <p>{t(installing ? 'installingText' : 'loginOpened')}</p>
      {login.url && (
        <p>
          <OutLink href={login.url}>
            {t('loginLink')} <ExternalLink size={14} aria-hidden />
          </OutLink>
        </p>
      )}
      {login.acceptsCode && !installing && (
        <form className="field-row" onSubmit={send}>
          <label className="field">
            <span>{t('loginCode')}</span>
            <input value={code} autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value)} />
          </label>
          <Button type="submit" disabled={!code.trim()}>
            {t('tellSend')}
          </Button>
        </form>
      )}
      <div className="row">
        <span className="muted">
          <Elapsed since={login.startedAt}>{(time) => t(installing ? 'installing' : 'loginWaiting', { time })}</Elapsed>
        </span>
        <Button small kind="quiet" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </div>
  );
}

function KeyForm({ provider, onSaved }: { provider: ProviderStatus; onSaved: (now: ProviderStatus, removed: boolean) => void }) {
  const { t, why } = useI18n();
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useBusy();
  const save = (apiKey: string) =>
    run(async () => {
      setError(null);
      try {
        const now = await api.configureProvider(provider.id, { apiKey });
        setKey('');
        onSaved(now, apiKey === '');
      } catch (err) {
        setError(err instanceof ApiError && err.code === 'key_rejected' ? t('keyRejected') : why(err));
      }
    });
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void save(key.trim());
      }}
    >
      <label className="field">
        <span>{t('keyLabel')}</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          placeholder={provider.maskedHint ?? ''}
          aria-invalid={error !== null}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      {error && (
        <p className="note note-bad" role="alert">
          {error}
        </p>
      )}
      <p className="muted">
        {busy !== null ? t('keyChecking') : t('keyPrivate')}{' '}
        {provider.helpUrl && <OutLink href={provider.helpUrl}>{t('keyGet')}</OutLink>}
      </p>
      <div className="row row-end">
        {provider.maskedHint && (
          <Button small kind="quiet" disabled={busy !== null} onClick={() => void save('')}>
            {t('keyRemove')}
          </Button>
        )}
        <Button small type="submit" kind="primary" busy={busy !== null} disabled={!key.trim()}>
          {t('keyCheck')}
        </Button>
      </div>
    </form>
  );
}

function ModelChoice({ id }: { id: ProviderId }) {
  const { t, why } = useI18n();
  const { ai, provider, refreshAi, notify } = useApp();
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  useEffect(() => {
    void api.models(id).then(setModels, () => setModels([]));
  }, [id]);
  const now = ai?.defaultProvider === id ? ai.defaultModel : (provider?.defaultModel ?? '');
  const choose = (model: string) =>
    api.chooseProvider(id, model).then(
      () => void refreshAi().then(() => notify(t('saved'))),
      (err: unknown) => notify(why(err), true),
    );
  const speed = (m: ModelInfo) => (m.category === 'fast' ? ` · ${t('modelFast')}` : m.category === 'strong' ? ` · ${t('modelStrong')}` : '');
  return (
    <label className="field">
      <span>{t('model')}</span>
      <select value={now} disabled={!models} onChange={(e) => void choose(e.target.value)}>
        {!models?.some((m) => m.id === now) && <option value={now}>{now}</option>}
        {models?.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
            {speed(m)}
          </option>
        ))}
      </select>
      <span className="muted">{t('modelNote')}</span>
    </label>
  );
}

function Provider({ provider }: { provider: ProviderStatus }) {
  const { t, span, why } = useI18n();
  const { ai, provider: inUse, refreshAi, notify } = useApp();
  const [testing, test] = useBusy();
  const [checking, check] = useBusy();
  const [result, setResult] = useState<TestReply | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const id = provider.id;
  const name = t(`ai_${id}`);
  const ready = provider.state === 'ready';
  const used = Boolean(ai?.chosenByUser) && ai?.defaultProvider === id;
  // The programs answer in English sentences; whose account it is says enough.
  const account = provider.accountLabel?.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/)?.[0];

  const use = async () => {
    try {
      await api.chooseProvider(id);
      await refreshAi();
    } catch (err) {
      notify(why(err), true);
    }
  };

  /** Freshly connected: it is used at once, unless another AI that works was chosen before. */
  const connected = async () => {
    await refreshAi();
    notify(t('loginDone', { name }));
    setKeyOpen(false);
    if (!ai?.chosenByUser || !inUse || isLost(inUse)) await use();
  };
  const signIn = useLogin(id, () => void connected());
  const keySaved = async (now: ProviderStatus, removed: boolean) => {
    if (now.state === 'ready') return connected();
    await refreshAi();
    setKeyOpen(false);
    notify(t(removed ? 'keyRemoved' : 'keyUnchecked', { name }), !removed);
  };

  // What an earlier test said does not hold for a new model or a new state.
  useEffect(() => setResult(null), [provider.state, ai?.defaultModel]);

  const runTest = () =>
    test(async () => {
      setResult(null);
      try {
        setResult(await api.testProvider(id));
      } catch (err) {
        notify(why(err), true);
      }
      await refreshAi();
    });
  const checkAgain = () =>
    check(async () => {
      try {
        await api.checkProvider(id);
      } catch (err) {
        notify(why(err), true);
      }
      await refreshAi();
    });

  const again = (
    <Button small busy={checking !== null} onClick={checkAgain}>
      {t('checkAgain')}
    </Button>
  );
  const actions: ReactNode = ready ? (
    <>
      <Button small kind="quiet" busy={testing !== null} onClick={runTest}>
        {t('test')}
      </Button>
      {!used && (
        <Button small onClick={() => void use()}>
          {t('useThis')}
        </Button>
      )}
    </>
  ) : provider.state === 'checking' || signIn.active ? null : provider.authKind === 'api_key' ? (
    provider.state === 'unknown' ? (
      again
    ) : (
      !keyOpen && (
        <Button small onClick={() => setKeyOpen(true)}>
          {t('enterKey')}
        </Button>
      )
    )
  ) : provider.state === 'not_installed' && provider.canInstall ? (
    <>
      <Button small kind="quiet" busy={checking !== null} onClick={checkAgain}>
        {t('checkAgain')}
      </Button>
      <Button small kind="primary" onClick={signIn.start}>
        {t('installDo')}
      </Button>
    </>
  ) : provider.state === 'not_installed' ? (
    <>
      {provider.helpUrl && (
        <OutLink button href={provider.helpUrl}>
          {t('install')} <ExternalLink size={14} aria-hidden />
        </OutLink>
      )}
      {again}
    </>
  ) : provider.state === 'signed_out' ? (
    <Button small kind="primary" onClick={signIn.start}>
      {t('signIn')}
    </Button>
  ) : (
    again
  );

  return (
    <li className={used ? 'provider provider-used' : 'provider'}>
      <div className="provider-head">
        <div>
          <h3>{name}</h3>
          <p className="muted">{t(`aiSub_${id}`)}</p>
        </div>
        <div className="provider-state">
          <Badge tone={toneOf(provider)} dot>
            {t(`state_${provider.state}`)}
          </Badge>
          {used && ready && <Badge tone="accent">{t('inUse')}</Badge>}
        </div>
      </div>
      {ready && account && <p className="muted provider-account">{account}</p>}
      {provider.state === 'not_installed' && !signIn.active && <p>{t(provider.canInstall ? 'installText' : 'installFirst')}</p>}
      {provider.state === 'offline' && id === 'ollama' && <p>{t('offlineOllama')}</p>}
      {provider.state === 'unknown' && provider.detail && <p className="muted mono">{provider.detail}</p>}

      {signIn.login && signIn.active && <SigningIn id={id} login={signIn.login} onCancel={signIn.cancel} />}
      {!ready && (signIn.error || signIn.login?.phase === 'failed' || signIn.login?.phase === 'timed_out') && (
        <p className="note note-bad" role="alert">
          {signIn.login?.step === 'install' ? (
            <>
              {t('installFailed')} {provider.helpUrl && <OutLink href={provider.helpUrl}>{t('install')}</OutLink>}
            </>
          ) : (
            t(signIn.login?.phase === 'timed_out' ? 'loginTimeout' : 'loginFailed')
          )}
          {(signIn.error ?? signIn.login?.message) && <span className="mono">{signIn.error ?? signIn.login?.message}</span>}
        </p>
      )}

      {!ready && signIn.cancelled && <p className="muted" role="status">{t('loginCancelled')}</p>}

      {used && (ready || provider.state === 'no_model') && <ModelChoice id={id} />}
      {provider.authKind === 'api_key' && (keyOpen || provider.maskedHint) && <KeyForm provider={provider} onSaved={(now, removed) => void keySaved(now, removed)} />}

      {testing !== null && (
        <p className="muted" aria-live="polite">
          <Elapsed since={testing}>{(time) => t('testing', { time })}</Elapsed>
        </p>
      )}
      {result && testing === null && (
        <p className={result.ok ? 'note note-good' : 'note note-bad'} role="status">
          {result.ok ? t('testOk', { time: span(result.latencyMs) }) : t('testBad', { why: result.detail })}
        </p>
      )}
      {actions && <div className="row row-end">{actions}</div>}
    </li>
  );
}

export function AiDialog() {
  const { t } = useI18n();
  const { ai, open, refreshAi } = useApp();
  // Someone may have signed in or out in a terminal meanwhile.
  useEffect(() => void refreshAi(), [refreshAi]);
  const list = (ids: readonly ProviderId[]) =>
    ids.flatMap((id) => {
      const provider = ai?.providers.find((p) => p.id === id);
      return provider ? [<Provider key={id} provider={provider} />] : [];
    });
  const keyInUse = ai && WITH_KEY.includes(ai.defaultProvider);
  return (
    <Dialog title={t('aiTitle')} onClose={() => open(null)}>
      <p className="muted">{t('aiText')}</p>
      {!ai && <p className="muted">{t('stepAiChecking')}</p>}
      <ul className="providers">
        {keyInUse && list([ai.defaultProvider])}
        {list(SIGN_IN)}
      </ul>
      <Fold title={t('aiKeys')}>
        <p className="muted">{t('aiKeysText')}</p>
        <ul className="providers">{list(WITH_KEY.filter((id) => id !== ai?.defaultProvider))}</ul>
      </Fold>
    </Dialog>
  );
}

