// The net inside the lens: equal triangles that slide up to the right without end. It swells round the mouse, a slow
// wave of light crosses it, and a few sparks run along its lines.

export interface NetLook {
  ink: string;
  spark: string;
  /** How strongly a line and a knot show: at rest, and what the wave and the mouse each add. */
  line: readonly [number, number, number];
  knot: readonly [number, number, number];
}

interface Spark {
  col: number;
  row: number;
  /** Which of the six ways it runs, and which it came from. */
  way: number;
  from: number;
  /** How much of the way lies behind it, 0 to 1, and how many more ways it will run. */
  done: number;
  left: number;
}

const ROW = Math.sqrt(3) / 2;
const SLIDE = 9; // px a second, at 30° upwards
const WAVE = 16; // seconds
const WAVE_LENGTH = 760;
const SWELL = 150;
const GLOW = 210;
const LEVELS = 12;
const SPARKS = 4;
const SPARK_SPEED = 1.7; // ways a second

const lines: number[][] = Array.from({ length: LEVELS + 1 }, () => []);
const knots: number[][] = Array.from({ length: LEVELS + 1 }, () => []);
const sparks: Spark[] = [];

const odd = (row: number) => Math.abs(row % 2);

/** The knot next to one of the net, one of six ways: right, down right, down left, left, up left, up right. */
function next(col: number, row: number, way: number): [col: number, row: number] {
  switch (way) {
    case 0:
      return [col + 1, row];
    case 3:
      return [col - 1, row];
    default:
      return [col + (way === 1 || way === 5 ? odd(row) : odd(row) - 1), row + (way < 3 ? 1 : -1)];
  }
}

function newSpark(col: number, row: number, reach: number): Spark {
  const pick = (n: number) => Math.round((Math.random() - 0.5) * 2 * n);
  const way = Math.floor(Math.random() * 6);
  return { col: col + pick(reach), row: row + pick(reach), way, from: way, done: 0, left: 5 + Math.floor(Math.random() * 7) };
}

/** On a small screen the triangles are a little larger, so that fewer lines cross the words. */
const spacing = (width: number) => (width >= 1024 ? 46 : 54);

/**
 * Draws what lies inside the circle, whose square is the canvas. `soft` is the mouse as the net feels it: it comes
 * after the real one, so the swelling trails behind. `dt` 0: a still picture.
 */
export function drawNet(
  ctx: CanvasRenderingContext2D,
  at: { x: number; y: number; r: number },
  soft: { x: number; y: number },
  time: number,
  dt: number,
  look: NetLook,
): void {
  const { x, y, r } = at;
  const size = spacing(window.innerWidth);
  const height = size * ROW;
  const right = time * SLIDE * Math.cos(Math.PI / 6);
  const down = -time * SLIDE * 0.5;

  const swell = (px: number, py: number): [x: number, y: number] => {
    const dx = px - soft.x;
    const dy = py - soft.y;
    const push = 0.2 * Math.exp(-(dx * dx + dy * dy) / (SWELL * SWELL));
    return [px + dx * push - (x - r), py + dy * push - (y - r)];
  };
  const place = (col: number, row: number) => swell((col + odd(row) / 2) * size + right, row * height + down);

  const top = Math.floor((y - r - down) / height) - 1;
  const bottom = Math.ceil((y + r - down) / height) + 1;
  const first = Math.floor((x - r - right) / size) - 1;
  const last = Math.ceil((x + r - right) / size) + 1;
  const across = last - first + 1;

  // Each knot once: where it is, and how bright the wave and the mouse make it.
  const known: { x: number; y: number; wave: number; near: number }[] = [];
  for (let row = top; row <= bottom; row += 1) {
    for (let col = first; col <= last; col += 1) {
      const px = (col + odd(row) / 2) * size + right;
      const py = row * height + down;
      const [kx, ky] = swell(px, py);
      const crest = Math.max(0, Math.sin(((px * 0.62 + py) / WAVE_LENGTH - time / WAVE) * Math.PI * 2 + 0.6 * Math.sin(px / 310)));
      const d = (px - soft.x) ** 2 + (py - soft.y) ** 2;
      known.push({ x: kx, y: ky, wave: crest ** 3, near: Math.exp(-d / (GLOW * GLOW)) });
    }
  }
  const knot = (col: number, row: number) => (col < first || col > last || row > bottom ? undefined : known[(row - top) * across + col - first]);

  for (const list of lines) list.length = 0;
  for (const list of knots) list.length = 0;
  const strongestLine = look.line[0] + look.line[1] + look.line[2];
  const strongestKnot = look.knot[0] + look.knot[1] + look.knot[2];
  for (let row = top; row <= bottom; row += 1) {
    for (let col = first; col <= last; col += 1) {
      const a = knot(col, row);
      if (!a) continue;
      const shows = look.knot[0] + look.knot[1] * a.wave + look.knot[2] * a.near;
      knots[Math.round((shows / strongestKnot) * LEVELS)]?.push(a.x, a.y, 0.8 + 0.6 * a.wave + 0.8 * a.near);
      for (let way = 0; way < 3; way += 1) {
        const b = knot(...next(col, row, way));
        if (!b) continue;
        const strength = look.line[0] + (look.line[1] * (a.wave + b.wave) + look.line[2] * (a.near + b.near)) / 2;
        lines[Math.round((strength / strongestLine) * LEVELS)]?.push(a.x, a.y, b.x, b.y);
      }
    }
  }

  ctx.lineWidth = 0.75;
  ctx.strokeStyle = look.ink;
  ctx.fillStyle = look.ink;
  lines.forEach((list, level) => {
    if (list.length === 0) return;
    ctx.globalAlpha = (level / LEVELS) * strongestLine;
    ctx.beginPath();
    for (let i = 0; i < list.length; i += 4) {
      ctx.moveTo(list[i]!, list[i + 1]!);
      ctx.lineTo(list[i + 2]!, list[i + 3]!);
    }
    ctx.stroke();
  });
  knots.forEach((list, level) => {
    if (list.length === 0) return;
    ctx.globalAlpha = (level / LEVELS) * strongestKnot;
    ctx.beginPath();
    for (let i = 0; i < list.length; i += 3) {
      ctx.moveTo(list[i]! + list[i + 2]!, list[i + 1]!);
      ctx.arc(list[i]!, list[i + 1]!, list[i + 2]!, 0, Math.PI * 2);
    }
    ctx.fill();
  });

  if (dt > 0) runSparks(ctx, dt, look, r, place, () => newSpark(Math.round((x - right) / size), Math.round((y - down) / height), Math.round((r * 0.7) / size)));
  ctx.globalAlpha = 1;
}

function runSparks(
  ctx: CanvasRenderingContext2D,
  dt: number,
  look: NetLook,
  r: number,
  place: (col: number, row: number) => [x: number, y: number],
  fresh: () => Spark,
): void {
  while (sparks.length < SPARKS) sparks.push({ ...fresh(), done: -Math.random() * 3 });
  ctx.strokeStyle = look.spark;
  ctx.fillStyle = look.spark;
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.4;
  sparks.forEach((spark, i) => {
    spark.done += dt * SPARK_SPEED;
    if (spark.done >= 1) {
      [spark.col, spark.row] = next(spark.col, spark.row, spark.way);
      spark.from = spark.way;
      spark.way = (spark.way + [0, 0, 1, 5][Math.floor(Math.random() * 4)]!) % 6;
      spark.done -= 1;
      spark.left -= 1;
    }
    const here = place(spark.col, spark.row);
    if (spark.left < 0 || Math.hypot(here[0] - r, here[1] - r) > r * 1.3) {
      sparks[i] = { ...fresh(), done: -Math.random() * 2 };
      return;
    }
    if (spark.done < 0) return;
    const ahead = place(...next(spark.col, spark.row, spark.way));
    const behind = place(...next(spark.col, spark.row, (spark.from + 3) % 6));
    /** A point of its path: from 0 on ahead of the knot, below 0 behind it. */
    const point = (q: number): [number, number] => {
      const to = q >= 0 ? ahead : behind;
      return [here[0] + (to[0] - here[0]) * Math.abs(q), here[1] + (to[1] - here[1]) * Math.abs(q)];
    };
    const fade = Math.min(1, (spark.left + 1 - spark.done) / 1.5);
    const tail = 6;
    for (let k = 0; k < tail; k += 1) {
      const a = point(Math.max(-1, spark.done - ((k + 1) / tail) * 0.75));
      const b = point(Math.max(-1, spark.done - (k / tail) * 0.75));
      ctx.globalAlpha = fade * 0.75 * (1 - k / tail) ** 2;
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.stroke();
    }
    ctx.globalAlpha = fade;
    ctx.beginPath();
    ctx.arc(...point(spark.done), 1.9, 0, Math.PI * 2);
    ctx.fill();
  });
}
