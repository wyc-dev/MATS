// The net inside the lens: equal triangles that slide up to the right without end, with a dot where their lines meet. It
// swells round the mouse, and a slow wave of light crosses it. Nothing runs along the lines.

/** How strongly something shows: at rest, and what the wave and the mouse each add. */
type Strength = readonly [rest: number, wave: number, near: number];

export interface NetLook {
  ink: string;
  line: Strength;
  dot: Strength;
}

const ROW = Math.sqrt(3) / 2;
const SLIDE = 9; // px a second, at 30° upwards
const WAVE = 16; // seconds
const WAVE_LENGTH = 760;
const SWELL = 150;
const GLOW = 210;
const LEVELS = 12;

/** What is to be drawn, sorted by strength: one stroke for each level is much cheaper than one for each line. */
const lines: number[][] = Array.from({ length: LEVELS + 1 }, () => []);
const dots: number[][] = Array.from({ length: LEVELS + 1 }, () => []);

const odd = (row: number) => Math.abs(row % 2);

/** On a small screen the triangles are a little larger, so that fewer lines cross the words. */
const spacing = (width: number) => (width >= 1024 ? 46 : 54);

/**
 * Draws what lies inside the circle, whose square is the canvas. `soft` is the mouse as the net feels it: it comes
 * after the real one, so the swelling trails behind.
 */
export function drawNet(ctx: CanvasRenderingContext2D, { x, y, r }: { x: number; y: number; r: number }, soft: { x: number; y: number }, time: number, look: NetLook): void {
  const size = spacing(window.innerWidth);
  const height = size * ROW;
  const right = time * SLIDE * Math.cos(Math.PI / 6);
  const down = -time * SLIDE * 0.5;

  const top = Math.floor((y - r - down) / height) - 1;
  const bottom = Math.ceil((y + r - down) / height) + 1;
  const first = Math.floor((x - r - right) / size) - 1;
  const last = Math.ceil((x + r - right) / size) + 1;
  const across = last - first + 1;

  // Each corner once: where it is, and how bright the wave and the mouse make it.
  const corners: { x: number; y: number; wave: number; near: number }[] = [];
  for (let row = top; row <= bottom; row += 1) {
    for (let col = first; col <= last; col += 1) {
      const px = (col + odd(row) / 2) * size + right;
      const py = row * height + down;
      const [dx, dy] = [px - soft.x, py - soft.y];
      const far = dx * dx + dy * dy;
      const push = 0.2 * Math.exp(-far / (SWELL * SWELL));
      const crest = Math.max(0, Math.sin(((px * 0.62 + py) / WAVE_LENGTH - time / WAVE) * Math.PI * 2 + 0.6 * Math.sin(px / 310)));
      corners.push({ x: px + dx * push - (x - r), y: py + dy * push - (y - r), wave: crest ** 3, near: Math.exp(-far / (GLOW * GLOW)) });
    }
  }
  const corner = (col: number, row: number) => (col < first || col > last || row > bottom ? undefined : corners[(row - top) * across + col - first]);

  for (const list of [...lines, ...dots]) list.length = 0;
  const strongest = look.line[0] + look.line[1] + look.line[2];
  const strongestDot = look.dot[0] + look.dot[1] + look.dot[2];
  for (let row = top; row <= bottom; row += 1) {
    for (let col = first; col <= last; col += 1) {
      const a = corner(col, row)!;
      const shows = look.dot[0] + look.dot[1] * a.wave + look.dot[2] * a.near;
      dots[Math.round((shows / strongestDot) * LEVELS)]?.push(a.x, a.y, 0.8 + 0.6 * a.wave + 0.8 * a.near);
      // To the right, down to the right and down to the left; the other three come from the neighbours.
      for (const b of [corner(col + 1, row), corner(col + odd(row), row + 1), corner(col + odd(row) - 1, row + 1)]) {
        if (!b) continue;
        const strength = look.line[0] + (look.line[1] * (a.wave + b.wave) + look.line[2] * (a.near + b.near)) / 2;
        lines[Math.round((strength / strongest) * LEVELS)]?.push(a.x, a.y, b.x, b.y);
      }
    }
  }

  ctx.lineWidth = 0.75;
  ctx.strokeStyle = look.ink;
  ctx.fillStyle = look.ink;
  lines.forEach((list, level) => {
    if (list.length === 0) return;
    ctx.globalAlpha = (level / LEVELS) * strongest;
    ctx.beginPath();
    for (let i = 0; i < list.length; i += 4) {
      ctx.moveTo(list[i]!, list[i + 1]!);
      ctx.lineTo(list[i + 2]!, list[i + 3]!);
    }
    ctx.stroke();
  });
  dots.forEach((list, level) => {
    if (list.length === 0) return;
    ctx.globalAlpha = (level / LEVELS) * strongestDot;
    ctx.beginPath();
    for (let i = 0; i < list.length; i += 3) {
      ctx.moveTo(list[i]! + list[i + 2]!, list[i + 1]!);
      ctx.arc(list[i]!, list[i + 1]!, list[i + 2]!, 0, Math.PI * 2);
    }
    ctx.fill();
  });
  ctx.globalAlpha = 1;
}
