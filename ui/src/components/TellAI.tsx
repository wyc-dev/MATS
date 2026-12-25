import { Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { readable } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import { Button, Elapsed, Panel, useBusy } from './ui';

export function TellAI() {
  const { t, why } = useI18n();
  const { live, provider, notify, open } = useApp();
  const [text, setText] = useState('');
  const [busy, run] = useBusy();
  const now = live?.rootCommandPrompt?.trim() ?? '';
  const guide = live?.terminalSideGuide?.trim() ?? '';
  const ready = provider?.state === 'ready';

  const send = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words) return;
    if (!ready) return open('ai');
    void run(async () => {
      try {
        const { prompt } = await api.tellAi(words, now);
        setText('');
        // Sometimes the AI asks back or sends the user to a slider: then its reply below says so.
        if ((prompt.split(/^---$/m)[0] ?? '').trim() !== now) notify(t('tellDone'));
      } catch (err) {
        notify(t('tellFailed', { why: why(err) }), true);
      }
    });
  };

  const clear = () => api.clearInstructions().catch((err: unknown) => notify(why(err), true));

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
            {busy !== null ? <Elapsed since={busy}>{(time) => t('tellBusy', { time })}</Elapsed> : !ready && provider ? t('tellNeedsAi') : ''}
          </span>
          <Button type="submit" kind="primary" icon={Send} busy={busy !== null} disabled={!text.trim()}>
            {t('tellSend')}
          </Button>
        </div>
      </form>
      {guide && (
        <div className="note note-good">
          <h4>{t('tellReply')}</h4>
          <p className="said">{readable(guide)}</p>
        </div>
      )}
      <div className="told">
        <div className="row">
          <h3>{t('tellNow')}</h3>
          {now && (
            <Button small kind="quiet" onClick={clear}>
              {t('tellClear')}
            </Button>
          )}
        </div>
        {now ? <p className="said">{readable(now)}</p> : <p className="muted">{t('tellNone')}</p>}
      </div>
    </Panel>
  );
}
