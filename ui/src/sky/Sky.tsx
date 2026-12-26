import { useEffect, useLayoutEffect, useRef } from 'react';
import { enter, setSight } from './lens';

interface LensProps {
  /** The page itself. Every other place says where its own lens ends. */
  page?: boolean;
  stars?: boolean;
}

/** The lens as one place shows it: the net below the words, the colour and the ring above them. */
export function Lens({ page = false, stars }: LensProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (ref.current ? enter(ref.current, page) : undefined), [page]);
  return (
    <div ref={ref} className={page ? 'lens lens-page' : 'lens'} aria-hidden>
      {stars && <canvas className="lens-stars" />}
      <canvas className="lens-net" />
      <div className="lens-lift" />
      <div className="lens-ink">
        <div className="lens-glint" />
      </div>
      <div className="lens-ring">
        <div className="lens-hair" />
        <div className="lens-marks" />
      </div>
    </div>
  );
}

/** A soft shadow under the letters, in the shape of the letters: day and night each their own. */
function Lift() {
  return (
    <svg className="lens-filters" aria-hidden>
      <filter id="lift-light" x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
        <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -.5 -.5 -.5 0 1.25" />
        <feGaussianBlur stdDeviation="1.5" />
        <feOffset dy="1.5" result="letters" />
        <feFlood floodColor="#7be6c6" floodOpacity="0.62" />
        <feComposite in2="letters" operator="in" />
        <feBlend in2="SourceGraphic" mode="multiply" />
      </filter>
      <filter id="lift-dark" x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
        <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  .5 .5 .5 0 -.3" />
        <feGaussianBlur stdDeviation="1.6" />
        <feComponentTransfer result="letters">
          <feFuncA type="table" tableValues="0 .07 .12 .15 .15 .12 .08 .03 0 0 0" />
        </feComponentTransfer>
        <feFlood floodColor="#8ff0d3" />
        <feComposite in2="letters" operator="in" />
        <feBlend in2="SourceGraphic" mode="screen" />
      </filter>
    </svg>
  );
}

/** The starry sky, the lens round the mouse and the sight in its middle, as on mats.trading. */
export function Sky() {
  const sight = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setSight(sight.current);
    return () => setSight(null);
  }, []);
  return (
    <>
      <Lift />
      <Lens page stars />
      <div ref={sight} className="sight" popover="manual" aria-hidden>
        <svg viewBox="-16 -16 32 32" width="32" height="32">
          <circle r="6.5" strokeWidth="1.3" />
          <path d="M0-9v-5M0 9v5M-9 0h-5M9 0h5" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </div>
    </>
  );
}
