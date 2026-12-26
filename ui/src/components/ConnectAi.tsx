// Signing in to an AI and choosing its model: on the first screen and in the window behind the AI's name.

import { ExternalLink } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import type { LoginState, ModelInfo, ProviderId, ProviderStatus } from '../types';
import { Button, Elapsed, OutLink } from './ui';

export const SIGN_IN: readonly ProviderId[] = ['antigravity', 'codex', 'claude-code', 'ollama'];
export const WITH_KEY: readonly ProviderId[] = ['openai', 'anthropic', 'gemini'];

/** The programs answer in English sentences; whose account it is says enough. */
export const accountOf = (provider: ProviderStatus): string | undefined => provider.accountLabel?.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/)?.[0];

/** An address breaks after its @ when the card is narrow, and anywhere if it has to. */
export function Account({ address }: { address: string }) {
  const at = address.indexOf('@') + 1;
  return (
    <span className="address">
      {address.slice(0, at)}
      <wbr />
      {address.slice(at)}
    </span>
  );
}

const isActive = (login: LoginState | null) => login?.phase === 'installing' || login?.phase === 'starting' || login?.phase === 'waiting';

/** Starts the AI's own sign-in on the computer that runs MATS (and its installer before, if need be) and follows it to the end. */
export function useLogin(id: ProviderId, onDone: () => void) {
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

export function SigningIn({ id, login, onCancel }: { id: ProviderId; login: LoginState; onCancel: () => void }) {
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

interface TroubleProps {
  provider: ProviderStatus;
  signIn: ReturnType<typeof useLogin>;
  /** Where several AIs stand side by side. */
  name?: string;
}

/** Why the last sign-in did not work. */
export function LoginTrouble({ provider, signIn: { login, error }, name }: TroubleProps) {
  const { t } = useI18n();
  if (!error && login?.phase !== 'failed' && login?.phase !== 'timed_out') return null;
  const words = error ?? login?.message;
  return (
    <p className="note note-bad" role="alert">
      {name && <strong>{name} · </strong>}
      {login?.step === 'install' ? (
        <>
          {t('installFailed')} {provider.helpUrl && <OutLink href={provider.helpUrl}>{t('install')}</OutLink>}
        </>
      ) : (
        t(login?.phase === 'timed_out' ? 'loginTimeout' : 'loginFailed')
      )}
      {words && <span className="mono">{words}</span>}
    </p>
  );
}

export function ModelChoice({ id, note }: { id: ProviderId; note?: string }) {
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
  // Only a help to choose: behind the chosen one it would be cut on a phone.
  const speed = (m: ModelInfo) => (m.id === now ? '' : m.category === 'fast' ? ` · ${t('modelFast')}` : m.category === 'strong' ? ` · ${t('modelStrong')}` : '');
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
      {note && <span className="muted">{note}</span>}
    </label>
  );
}
