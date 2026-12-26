// The small parts every panel is built from.

import { ChevronDown, LoaderCircle, MessageCircleQuestion, X, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { pctChange, readable, usdChange } from '../format';
import { useI18n, type TextKey } from '../i18n';
import { Lens } from '../sky/Sky';
import { liftSight } from '../sky/lens';
import { useApp, useNow } from '../state';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: 'primary' | 'secondary' | 'quiet' | 'danger';
  small?: boolean;
  icon?: LucideIcon;
  busy?: boolean;
};

export function Button({ kind = 'secondary', small, icon: Icon, busy, children, className = '', disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`button button-${kind} ${small ? 'button-small' : ''} ${className}`}
    >
      {busy ? <LoaderCircle className="spin" size={16} aria-hidden /> : Icon ? <Icon size={16} aria-hidden /> : null}
      {children}
    </button>
  );
}

export function IconButton({ icon: Icon, label, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className={`icon-button ${rest.className ?? ''}`}>
      <Icon size={18} aria-hidden />
    </button>
  );
}

export function OutLink({ href, children, button }: { href: string; children: ReactNode; button?: boolean }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={button ? 'button button-secondary button-small' : 'link'}>
      {children}
    </a>
  );
}

export function Panel({ title, text, aside, children }: { title: string; text?: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="panel" aria-labelledby={id}>
      <span className="panel-ground" aria-hidden />
      <header className="panel-head">
        <div>
          <h2 id={id}>{title}</h2>
          {text && <p className="muted">{text}</p>}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}

type HardWord = { [K in TextKey]: K extends `help_${infer Word extends TextKey}` ? Word : never }[TextKey];

/** A hard word with its meaning one tap away. */
export function Term({ word }: { word: HardWord }) {
  const { t } = useI18n();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const place = (box: HTMLElement) => {
    const at = button.current?.getBoundingClientRect();
    if (!at) return;
    const below = at.bottom + 8 + box.offsetHeight < window.innerHeight;
    box.style.left = `${Math.max(12, Math.min(at.left, document.documentElement.clientWidth - box.offsetWidth - 12)) + window.scrollX}px`;
    box.style.top = `${(below ? at.bottom + 8 : at.top - 8 - box.offsetHeight) + window.scrollY}px`;
  };
  return (
    <>
      <button ref={button} type="button" className="term" popoverTarget={id} aria-label={t('whatIs', { word: t(word) })}>
        {t(word)}
      </button>
      <span
        id={id}
        popover="auto"
        className="term-help"
        onToggle={(e) => {
          if (e.newState !== 'open') return;
          place(e.currentTarget);
          liftSight();
        }}
      >
        {t(`help_${word}`)}
      </span>
    </>
  );
}

/** Green: all is well. Yellow: needs a look, or waits for you. Red: does not work. Off: nothing to say yet. */
export type Signal = 'good' | 'warn' | 'bad' | 'off';

/** A signal light. It only repeats what the words beside it say. */
export function Light({ signal, busy, className = '' }: { signal: Signal; busy?: boolean; className?: string }) {
  return <span className={`light light-${signal} ${busy ? 'light-busy' : ''} ${className}`} aria-hidden />;
}

export interface BadgeProps {
  signal?: Signal;
  busy?: boolean;
  /** Black on white, or white on black: the one that counts among several. */
  strong?: boolean;
}

export function Badge({ signal, busy, strong, children }: BadgeProps & { children: ReactNode }) {
  return (
    <span className={strong ? 'badge badge-strong' : 'badge'}>
      {signal && <Light signal={signal} busy={busy} />}
      {children}
    </span>
  );
}

export function Stat({ label, children, note }: { label: ReactNode; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>{children}</dd>
      {note && <dd className="stat-note">{note}</dd>}
    </div>
  );
}

/** Won or lost. The sign carries the meaning; the colour only repeats it. */
export function Change({ value, unit = 'usd' }: { value: number; unit?: 'usd' | 'pct' }) {
  const text = unit === 'usd' ? usdChange(value) : pctChange(value);
  const tone = text.startsWith('+') ? 'up' : text.startsWith('−') ? 'down' : '';
  return <span className={`figure ${tone}`}>{text}</span>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p>{title}</p>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}

interface SegmentedProps<T extends string> {
  label: string;
  value: T | undefined;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
}

export function Segmented<T extends string>({ label, value, options, onChange, disabled }: SegmentedProps<T>) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => option.value !== value && onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** `bare`: its words stand beside it already. */
export function Switch({ label, checked, onChange, disabled, bare }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean; bare?: boolean }) {
  return (
    <label className="switch">
      {!bare && <span>{label}</span>}
      <input type="checkbox" role="switch" aria-label={bare ? label : undefined} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch-track" aria-hidden />
    </label>
  );
}

/** A part that stays closed until someone wants to know more. */
export function Fold({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details className="fold">
      <summary>
        <span>{title}</span>
        <ChevronDown size={16} aria-hidden />
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

export function Elapsed({ since, children }: { since: number; children: (time: string) => ReactNode }) {
  const { span } = useI18n();
  const now = useNow();
  return <>{children(span(now - since))}</>;
}

/** Runs one slow thing at a time and remembers since when. */
export function useBusy(): [since: number | null, run: (work: () => Promise<void>) => Promise<void>] {
  const [since, setSince] = useState<number | null>(null);
  const running = useRef(false);
  const run = useCallback(async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setSince(Date.now());
    try {
      await work();
    } finally {
      running.current = false;
      setSince(null);
    }
  }, []);
  return [since, run];
}

export function Dialog({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    liftSight();
    dialog.querySelector<HTMLElement>('[data-focus]')?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className="dialog"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog-inner">
        <header className="dialog-head">
          <h2 id={id}>{title}</h2>
          <IconButton icon={X} label={t('close')} onClick={onClose} />
        </header>
        <div className="dialog-body">{children}</div>
      </div>
      {footer && <footer className="dialog-foot">{footer}</footer>}
      <Lens />
    </dialog>
  );
}

/** What the AI wrote: in everyday words when it has been explained, with its own words one tap away. */
export function AiWords({ words }: { words: string }) {
  const { t } = useI18n();
  const simple = useApp().plain(words);
  if (!simple) return <p className="said">{readable(words)}</p>;
  return (
    <>
      <p className="said">{simple}</p>
      <Fold title={t('aiOriginal')}>
        <p className="said muted">{readable(words)}</p>
      </Fold>
    </>
  );
}

/** Explains these words on demand. Gone once they are explained. */
export function ExplainButton({ words }: { words: string[] }) {
  const { t, why } = useI18n();
  const { plain, explain, provider, notify } = useApp();
  const [since, run] = useBusy();
  const open = words.filter((w) => w.trim() && !plain(w));
  if (open.length === 0 || provider?.state !== 'ready') return null;
  const go = () => run(() => explain(open).catch((err: unknown) => notify(why(err), true)));
  return (
    <Button small kind="quiet" icon={MessageCircleQuestion} busy={since !== null} onClick={go}>
      {since === null ? t('explain') : <Elapsed since={since}>{(time) => t('explaining', { time })}</Elapsed>}
    </Button>
  );
}

interface ConfirmProps {
  title: string;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Closes by itself when it is done; an error stays on screen. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
  children?: ReactNode;
}

export function Confirm({ title, confirm, cancel, danger, disabled, onConfirm, onClose, children }: ConfirmProps) {
  const { t, why } = useI18n();
  const [busy, run] = useBusy();
  const [error, setError] = useState<string | null>(null);
  const go = () =>
    run(async () => {
      setError(null);
      try {
        await onConfirm();
        onClose();
      } catch (err) {
        setError(why(err));
      }
    });
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{cancel ?? t('cancel')}</Button>
          <Button kind={danger ? 'danger' : 'primary'} busy={busy !== null} disabled={disabled} onClick={go}>
            {confirm}
          </Button>
        </>
      }
    >
      {children}
      {error && (
        <p className="note note-bad" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
