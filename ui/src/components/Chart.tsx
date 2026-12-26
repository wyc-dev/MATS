// The price chart. Rising bars are hollow and falling bars are filled, so the colour is never the only sign.
// Two drawings lie on each other: what has a colour of its own keeps it under the lens (styles/sky.css).

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { LANGUAGES } from '../../../src/shared/languages.ts';
import { api } from '../api';
import { price } from '../format';
import { useI18n, type TextKey } from '../i18n';
import type { Candle, Position } from '../types';
import { Button, Segmented } from './ui';

const INTERVALS = ['5m', '1h', '4h', '1d'] as const;
type Interval = (typeof INTERVALS)[number];

const HEIGHT = 300;
const TIME_AXIS = 26;
const PAD_TOP = 14;
const BAR = 8;

/** Two to five round numbers between low and high. */
function ticks(low: number, high: number): number[] {
  const rough = (high - low) / 4;
  if (!(rough > 0)) return [low];
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? rough;
  const out: number[] = [];
  for (let n = Math.ceil(low / step) * step; n <= high; n += step) out.push(Number(n.toPrecision(12)));
  return out;
}

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const watch = new ResizeObserver(([entry]) => setWidth(Math.floor(entry?.contentRect.width ?? 0)));
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, []);
  return [ref, width];
}

function useCandles(symbol: string, interval: Interval) {
  const [state, setState] = useState<{ key: string; candles: Candle[] | null; failed: boolean }>({ key: '', candles: null, failed: false });
  const [attempt, setAttempt] = useState(0);
  const key = `${symbol}|${interval}`;
  useEffect(() => {
    let gone = false;
    const load = () =>
      api.candles(symbol, interval).then(
        (candles) => !gone && setState({ key, candles, failed: false }),
        () => !gone && setState((old) => (old.key === key && old.candles ? old : { key, candles: null, failed: true })),
      );
    void load();
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void load(), 20_000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [symbol, interval, key, attempt]);
  const current = state.key === key ? state : { candles: null, failed: false };
  return { ...current, retry: () => setAttempt((n) => n + 1) };
}

interface ChartProps {
  symbol: string;
  name: string;
  /** The newest price, so the last bar moves between two loads. */
  last: number | undefined;
  position: Position | undefined;
}

export function Chart({ symbol, name, last, position }: ChartProps) {
  const { t, lang } = useI18n();
  const [interval, setInterval] = useState<Interval>('1h');
  const { candles, failed, retry } = useCandles(symbol, interval);
  const [box, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);

  const bars = useMemo(() => {
    if (!candles?.length) return [];
    const end = candles.at(-1)!;
    const live = last ? { ...end, close: last, high: Math.max(end.high, last), low: Math.min(end.low, last) } : end;
    return [...candles.slice(0, -1), live];
  }, [candles, last]);

  const priceLabels = useMemo(() => Math.max(52, ...bars.slice(-1).map((b) => price(b.close).length * 7.4 + 14)), [bars]);
  const plotWidth = Math.max(0, width - priceLabels);
  const shown = bars.slice(-Math.max(10, Math.floor(plotWidth / BAR)));
  useEffect(() => setAt(null), [symbol, interval]);

  const lines = position
    ? ([
        ['opened', position.averageEntryPrice],
        ['stop', position.stopLossPrice],
        ['target', position.takeProfitPrice],
      ] as const).flatMap(([key, value]) => (value ? [{ key, value }] : []))
    : [];

  const low = Math.min(...shown.map((b) => b.low));
  const high = Math.max(...shown.map((b) => b.high));
  const room = (high - low) * 0.06 || high * 0.001 || 1;
  // A line far away would press the bars flat, so only near ones stretch the scale.
  const near = lines.map((l) => l.value).filter((v) => v > low - (high - low) * 0.6 && v < high + (high - low) * 0.6);
  const bottom = Math.min(low, ...near) - room;
  const top = Math.max(high, ...near) + room;
  const plotHeight = HEIGHT - TIME_AXIS - PAD_TOP;
  const y = (value: number) => PAD_TOP + ((top - value) / (top - bottom)) * plotHeight;
  const slot = shown.length ? plotWidth / shown.length : BAR;
  const x = (i: number) => (i + 0.5) * slot;

  const locale = LANGUAGES[lang].dates;
  const [axisTime, fullTime] = useMemo(() => {
    const day: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric' };
    const clock: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false };
    const long = interval === '1d';
    return [
      new Intl.DateTimeFormat(locale, long ? { year: '2-digit', month: 'numeric', day: 'numeric' } : interval === '5m' ? clock : { ...day, ...clock }),
      new Intl.DateTimeFormat(locale, long ? { year: 'numeric', month: 'short', day: 'numeric' } : { ...day, ...clock }),
    ];
  }, [interval, locale]);

  const point = (e: PointerEvent<SVGSVGElement>) => {
    const left = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(left > plotWidth ? null : Math.min(shown.length - 1, Math.max(0, Math.floor(left / slot))));
  };
  const step = (e: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[e.key];
    if (move === undefined) return;
    e.preventDefault();
    setAt((i) => Math.min(shown.length - 1, Math.max(0, (i ?? shown.length - 1) + move)));
  };

  const bar = at === null ? undefined : shown[at];
  const end = shown.at(-1);
  // As many times as fit, each in the middle of its part, so none is cut at an edge.
  const labels = Math.max(1, Math.floor(plotWidth / 105));
  const labelled = new Set(Array.from({ length: labels }, (_, k) => Math.floor(((k + 0.5) * shown.length) / labels)));

  return (
    <div className="chart">
      <div className="chart-head">
        <Segmented
          label={t('chartEach')}
          value={interval}
          options={INTERVALS.map((value) => ({ value, label: t(`bar_${value}` as TextKey) }))}
          onChange={setInterval}
        />
        <p className="chart-read figure" aria-live="polite">
          {bar && (
            <>
              <span>{fullTime.format(bar.time * 1000)}</span>
              {(['open', 'high', 'low', 'close'] as const).map((part) => (
                <span key={part}>
                  <span className="muted">{t(part === 'close' ? 'closePrice' : part)}</span> {price(bar[part])}
                </span>
              ))}
            </>
          )}
        </p>
      </div>
      <div ref={box} className="chart-box" style={{ height: HEIGHT }}>
        {!end && (
          <div className="chart-empty">
            <p className="muted">{t(failed ? 'chartFailed' : 'chartLoading')}</p>
            {failed && (
              <Button small onClick={retry}>
                {t('retry')}
              </Button>
            )}
          </div>
        )}
        {end && plotWidth > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            tabIndex={0}
            aria-label={t('chartLabel', { name, price: price(end.close) })}
            onPointerMove={point}
            onPointerDown={point}
            onPointerLeave={() => setAt(null)}
            onBlur={() => setAt(null)}
            onKeyDown={step}
          >
            {ticks(bottom, top).map((value) => (
              <g key={value}>
                <line className="grid" x1={0} x2={plotWidth} y1={y(value)} y2={y(value)} />
                {Math.abs(y(value) - y(end.close)) > 18 && (
                  <text className="axis" x={plotWidth + 8} y={y(value)} dy="0.35em">
                    {price(value)}
                  </text>
                )}
              </g>
            ))}
            {shown.map((b, i) => {
              if (!labelled.has(i)) return null;
              return (
                <text key={b.time} className="axis" x={x(i)} y={HEIGHT - 6} textAnchor="middle">
                  {axisTime.format(b.time * 1000)}
                </text>
              );
            })}
            <g className="last-price">
              <line x1={0} x2={plotWidth} y1={y(end.close)} y2={y(end.close)} />
              <rect x={plotWidth + 2} y={y(end.close) - 11} width={priceLabels - 2} height={22} rx={5} />
              <text x={plotWidth + 8} y={y(end.close)} dy="0.35em">
                {price(end.close)}
              </text>
            </g>
            {at !== null && bar && (
              <g className="cross">
                <line x1={x(at)} x2={x(at)} y1={PAD_TOP} y2={HEIGHT - TIME_AXIS} />
              </g>
            )}
          </svg>
        )}
        {end && plotWidth > 0 && (
          <svg className="chart-marks" width={width} height={HEIGHT} aria-hidden>
            {shown.map((b, i) => {
              const up = b.close >= b.open;
              const body = Math.max(1, Math.abs(y(b.open) - y(b.close)));
              const thick = Math.max(3, Math.min(9, slot * 0.62));
              const bodyTop = y(Math.max(b.open, b.close));
              return (
                <g key={b.time} className={up ? 'bar-up' : 'bar-down'}>
                  <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={bodyTop} />
                  <line x1={x(i)} x2={x(i)} y1={bodyTop + body} y2={y(b.low)} />
                  <rect x={x(i) - thick / 2} y={bodyTop} width={thick} height={body} rx={1} />
                </g>
              );
            })}
            {lines
              .filter((l) => l.value > bottom && l.value < top)
              .map((l) => (
                <g key={l.key} className={`level level-${l.key}`}>
                  <line x1={0} x2={plotWidth} y1={y(l.value)} y2={y(l.value)} />
                  <text x={6} y={y(l.value) - 6}>
                    {t(l.key)} {price(l.value)}
                  </text>
                </g>
              ))}
          </svg>
        )}
      </div>
    </div>
  );
}
