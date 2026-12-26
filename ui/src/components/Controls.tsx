import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api } from '../api';
import { pct, roundUsd } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import { Term } from './ui';

/** Hyperliquid takes no order below this. */
const MIN_ORDER = 10;

interface ControlProps {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step: number;
  show: (value: number) => string;
  help: (value: number) => string;
  save: (value: number) => Promise<unknown>;
}

/** A slider that answers at once and saves when the hand rests. */
function Control({ label, value, min, max, step, show, help, save }: ControlProps) {
  const { t, why } = useI18n();
  const { notify } = useApp();
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef(0);
  const shown = draft ?? value;

  // The server has the new value: the slider follows the server again.
  useEffect(() => setDraft(null), [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const change = (next: number) => {
    setDraft(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      save(next).catch((err: unknown) => {
        setDraft(null);
        notify(t('notSaved', { why: why(err) }), true);
      });
    }, 350);
  };

  return (
    <label className="control">
      <span className="control-head">
        <span>{label}</span>
        <output className="figure">{show(shown)}</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        aria-valuetext={show(shown)}
        style={{ '--filled': `${((shown - min) / (max - min)) * 100}%` } as CSSProperties}
        onChange={(e) => change(Number(e.target.value))}
      />
      <span className="muted">{help(shown)}</span>
    </label>
  );
}

/** The four amounts by hand, for whoever wants more than three levels. */
export function Controls({ equity }: { equity: number }) {
  const { t } = useI18n();
  const { live } = useApp();
  if (!live) return null;
  const config = live.settings;
  const sizePct = Math.round(config.positionSizePct * 100);
  const limitPct = Math.round(config.maxPortionPct * 100);
  const sizeOf = (percent: number) => Math.max(MIN_ORDER, (equity * percent) / 100);
  return (
    <div className="controls">
      <Control
        label={t('controlPeriod')}
        value={config.cyclePeriodMinutes}
        min={1}
        max={60}
        step={1}
        show={(n) => t('controlPeriodValue', { n })}
        help={() => t('controlPeriodHelp')}
        save={(cyclePeriodMinutes) => api.set({ cyclePeriodMinutes })}
      />
      <Control
        label={t('controlSize')}
        value={sizePct}
        min={1}
        max={50}
        step={1}
        show={(n) => roundUsd(sizeOf(n))}
        help={(n) => t((equity * n) / 100 < MIN_ORDER ? 'controlSizeMin' : 'controlSizeHelp', { pct: `${n}%` })}
        save={(n) => api.set({ positionSizePct: n / 100 })}
      />
      <Control
        label={<Term word="controlLeverage" />}
        value={config.leverage}
        min={1}
        max={10}
        step={1}
        show={(n) => `${n}×`}
        help={(n) => t('controlLeverageHelp', { money: roundUsd(sizeOf(sizePct) / n) })}
        save={(leverage) => api.set({ leverage })}
      />
      <Control
        label={t('controlLimit')}
        value={limitPct}
        min={10}
        max={50}
        step={5}
        show={(n) => roundUsd((equity * n) / 100)}
        help={(n) => t('controlLimitHelp', { pct: pct(n / 100) })}
        save={(n) => api.set({ maxPortionPct: n / 100 })}
      />
    </div>
  );
}
