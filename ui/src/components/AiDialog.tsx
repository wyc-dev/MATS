import { ExternalLink } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { useI18n } from '../i18n';
import { isLost } from '../plain';
import { useApp } from '../state';
import type { ProviderId, ProviderStatus, TestReply } from '../types';
import { Account, accountOf, LoginTrouble, ModelChoice, SIGN_IN, SigningIn, useLogin, WITH_KEY } from './ConnectAi';
import { Badge, Button, Dialog, Elapsed, Fold, OutLink, useBusy, type Tone } from './ui';

const toneOf = (p: ProviderStatus): Tone =>
  p.state === 'ready' ? 'good' : p.state === 'key_rejected' || p.state === 'no_model' ? 'bad' : p.state === 'unknown' ? 'warn' : 'neutral';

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
  const account = accountOf(provider);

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
      {ready && account && (
        <p className="muted provider-account">
          <Account address={account} />
        </p>
      )}
      {provider.state === 'not_installed' && !signIn.active && <p>{t(provider.canInstall ? 'installText' : 'installFirst')}</p>}
      {provider.state === 'offline' && id === 'ollama' && <p>{t('offlineOllama')}</p>}
      {provider.state === 'unknown' && provider.detail && <p className="muted mono">{provider.detail}</p>}

      {signIn.login && signIn.active && <SigningIn id={id} login={signIn.login} onCancel={signIn.cancel} />}
      {!ready && <LoginTrouble provider={provider} signIn={signIn} />}
      {!ready && signIn.cancelled && <p className="muted" role="status">{t('loginCancelled')}</p>}

      {used && (ready || provider.state === 'no_model') && <ModelChoice id={id} note={t('modelNote')} />}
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

