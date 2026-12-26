import { Send, ShieldCheck, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { readable } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import { Button, Elapsed, IconButton, Panel, useBusy } from './ui';

export function TellAI() {
  const { t, why } = useI18n();
  const { live, provider, notify, open } = useApp();
  const [text, setText] = useState('');
  const [busy, run] = useBusy();
  const ready = provider?.state === 'ready';
  const rules = live?.rules ?? [];

  const send = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words) return;
    if (!ready) return open('ai');
    void run(async () => {
      try {
        await api.tellAi(words);
        setText('');
      } catch (err) {
        notify(t('tellFailed', { why: why(err) }), true);
      }
    });
  };
  const remove = (rule: string) => api.removeRule(rule).catch((err: unknown) => notify(why(err), true));

  return (
    <Panel title={t('tellTitle')} text={t('tellText')}>
      <form onSubmit={send} className="stack">
        <textarea
          rows={2}
          maxLength={2_000}
          value={text}
          placeholder={t('tellPlaceholder')}
          aria-label={t('tellTitle')}
          disabled={busy !== null}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="chips">
          {(['tellEx1', 'tellEx2', 'tellEx3'] as const).map((key) => (
            <button key={key} type="button" className="chip" disabled={busy !== null} onClick={() => setText(t(key))}>
              {t(key)}
            </button>
          ))}
        </div>
        <div className="row">
          <span className="muted" aria-live="polite">
            {busy !== null ? <Elapsed since={busy}>{(time) => t('tellBusy', { time })}</Elapsed> : !ready && provider ? t('needsAi') : ''}
          </span>
          <Button type="submit" kind="primary" icon={Send} busy={busy !== null} disabled={!text.trim()}>
            {t('tellSend')}
          </Button>
        </div>
      </form>
      {live?.reply && (
        <div className="note note-good">
          <h4>{t('tellReply')}</h4>
          <p className="said">{readable(live.reply)}</p>
        </div>
      )}
      <div className="told">
        <h3>{t('tellNow')}</h3>
        {rules.length === 0 ? (
          <p className="muted">{t('tellNone')}</p>
        ) : (
          <ul className="told-rules">
            {rules.map(({ text: rule, enforced }) => (
              <li key={rule}>
                <div>
                  <p>{rule}</p>
                  <p className="muted">
                    {enforced && <ShieldCheck size={14} aria-hidden />} {t(enforced ? 'ruleEnforced' : 'ruleWeighed')}
                  </p>
                </div>
                <IconButton className="icon-button-quiet" icon={X} label={t('ruleRemove', { rule })} onClick={() => void remove(rule)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
