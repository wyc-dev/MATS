// The starry sky behind the page. The stars lie at different depths: the near ones drift a little faster. Each twinkles
// at its own pace.

interface Star {
  x: number;
  y: number;
  size: number;
  /** How far it drifts, as a share of the sky's own movement. */
  pace: number;
  beat: number;
  phase: number;
}

const ROOM = 2600; // square pixels for each star

/** The same sky at every visit: chance, but always from the same start. */
function chance(): () => number {
  let state = 20261226;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return ((state ^ (state >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function newStars(width: number, height: number): Star[] {
  const any = chance();
  return Array.from({ length: Math.round((width * height) / ROOM) }, () => {
    const depth = any();
    const rare = any();
    return {
      x: any() * width,
      y: any() * height,
      size: rare > 0.985 ? 1.6 : rare > 0.9 ? 1.1 : 0.55 + depth * 0.4,
      pace: 0.3 + depth * 0.9,
      beat: 0.6 + any() * 1.6,
      phase: any() * Math.PI * 2,
    };
  });
}

const wrap = (value: number, length: number) => ((value % length) + length) % length;

export function drawStars(ctx: CanvasRenderingContext2D, stars: readonly Star[], width: number, height: number, time: number, ink: string, strength: number): void {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = ink;
  for (const { x, y, size, pace, beat, phase } of stars) {
    const sx = wrap(x - 3 * time * pace, width);
    const sy = wrap(y - 1.4 * time * pace, height);
    ctx.globalAlpha = strength * (0.675 + 0.325 * Math.sin(time * beat + phase));
    if (size > 1) {
      ctx.beginPath();
      ctx.arc(sx, sy, size, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(sx - size, sy - size, size * 2, size * 2);
    }
  }
  ctx.globalAlpha = 1;
}
