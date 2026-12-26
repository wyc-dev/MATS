// The one clock behind the starry sky, the lens round the mouse and the sight in its middle.
//
// The lens colours what lies under it, so it must lie above the page. The bar at the top and an open window lie above
// the page themselves: each is a room of its own, with its own copy of the lens, and all copies follow the same mouse.
//
// Nothing moves when nobody looks: not in a hidden tab, not two minutes after the page was last used, and not for
// someone whose computer asks for less motion.

import { drawNet, type NetLook } from './net';
import { drawStars, newStars } from './stars';

const BEAT = 33; // ms between two pictures while the mouse rests
const REST = 120_000;

const root = document.documentElement;
const mouse = window.matchMedia('(hover: hover) and (pointer: fine)');
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

interface Room {
  /** Its corner is where the room's lens counts from. */
  box: HTMLElement;
  page: boolean;
  layers: HTMLElement[];
  net: HTMLCanvasElement;
  stars: HTMLCanvasElement | null;
  turning: [glint: HTMLElement, hair: HTMLElement, marks: HTMLElement];
}

const rooms = new Set<Room>();
let sight: HTMLElement | null = null;

const at = { x: window.innerWidth / 2, y: window.innerHeight * 0.42, r: 0 };
const soft = { x: at.x, y: at.y, vx: 0, vy: 0 };
let moved = true;
let overWords = false;

let sky: ReturnType<typeof newStars> = [];
let starInk = '';
let starStrength = 1;
let net: NetLook = { ink: '', line: [0, 0, 0], dot: [0, 0, 0] };

let time = 0;
let last = 0;
let starsAt = -1;
let used = performance.now();
let frame = 0;
let timer = 0;

// What catches the light: its edge brightens where the lens touches it.
const boxes = ['panel', 'tile', 'provider', 'wallet', 'chosen', 'dialog', 'button-primary'].map((name) => document.getElementsByClassName(name));
const lit = new Set<HTMLElement>();

const radius = () => Math.round(Math.min(405, Math.max(255, window.innerWidth * 0.222)));

function readLook(): void {
  const style = getComputedStyle(root);
  const word = (name: string) => style.getPropertyValue(name).trim();
  starInk = word('--star');
  starStrength = Number(word('--star-strength'));
  const three = (name: string) => word(name).split(' ').map(Number) as unknown as NetLook['line'];
  net = { ink: word('--net'), line: three('--net-line'), dot: three('--net-dot') };
}

/** Only Chromium takes an SVG filter for what lies behind an element; elsewhere the letters have no soft shadow. */
function canLift(): boolean {
  const { userAgentData } = navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } };
  return (userAgentData?.brands?.some(({ brand }) => brand === 'Chromium') ?? false) && CSS.supports('backdrop-filter', 'url(#lift)');
}

function setUp(): void {
  root.toggleAttribute('data-lens', mouse.matches);
  root.toggleAttribute('data-lift', mouse.matches && canLift());
  root.toggleAttribute('data-sight', mouse.matches && !calm.matches && 'showPopover' in root);
  at.r = radius();
  root.style.setProperty('--lens-r', `${at.r}px`);
  readLook();
  const width = root.clientWidth;
  const height = window.innerHeight;
  sky = newStars(width, height);
  for (const room of rooms) fit(room);
  starsAt = -1;
  moved = true;
  liftSight();
  wake();
}

/** The canvases take the size and the sharpness of the screen. */
function fit({ net: canvas, stars, box, page }: Room): void {
  const sharp = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = canvas.height = Math.round(at.r * 2 * sharp);
  if (!stars) return;
  const less = Math.min(1.5, sharp);
  stars.width = Math.round(root.clientWidth * less);
  stars.height = Math.round((page ? window.innerHeight : box.offsetHeight) * less);
}

/** A window has opened. The sight must be the last thing brought to the front, or the window would cover it. */
export function liftSight(): void {
  onChange();
  if (!sight || !root.hasAttribute('data-sight')) return;
  if (sight.matches(':popover-open')) sight.hidePopover();
  sight.showPopover();
}

function stars(): void {
  let first: HTMLCanvasElement | null = null;
  for (const { stars: canvas, page } of rooms) {
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) continue;
    if (page) {
      const scale = canvas.width / root.clientWidth;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      drawStars(ctx, sky, root.clientWidth, canvas.height / scale, time, starInk, starStrength);
      first = canvas;
    } else if (first) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(first, 0, 0);
    }
  }
}

function lens(dt: number): void {
  // The net feels the mouse a little late, like a cloth: a spring without a rebound.
  if (dt > 0) {
    const pull = 10;
    soft.vx += (pull * pull * (at.x - soft.x) - 2 * pull * soft.vx) * dt;
    soft.vy += (pull * pull * (at.y - soft.y) - 2 * pull * soft.vy) * dt;
    soft.x += soft.vx * dt;
    soft.y += soft.vy * dt;
  } else {
    Object.assign(soft, { x: at.x, y: at.y, vx: 0, vy: 0 });
  }

  // Everything is measured first and moved afterwards, or the page would be laid out again for each.
  const places = [...rooms].map((room) => ({ room, corner: room.page ? { left: 0, top: 0 } : room.box.getBoundingClientRect() }));
  const lights = moved ? lightAt() : [];

  let drawn: HTMLCanvasElement | null = null;
  for (const { room, corner } of places) {
    const ctx = room.net.getContext('2d');
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, room.net.width, room.net.height);
      if (drawn) ctx.drawImage(drawn, 0, 0);
      else {
        const scale = room.net.width / (at.r * 2);
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        drawNet(ctx, at, soft, time, net);
        drawn = room.net;
      }
    }
    const move = `translate3d(${at.x - at.r - corner.left}px, ${at.y - at.r - corner.top}px, 0)`;
    for (const layer of room.layers) layer.style.transform = move;
    const [glint, hair, marks] = room.turning;
    glint.style.transform = `rotate(${(time * 20) % 360}deg)`;
    hair.style.transform = `rotate(${(-time * 30) % 360}deg)`;
    marks.style.transform = `rotate(${(time * 6) % 360}deg)`;
  }
  for (const { box, left, top } of lights) {
    box.style.backgroundPosition = box.style.maskPosition = `${at.x - at.r - left}px ${at.y - at.r - top}px`;
    if (!lit.has(box)) {
      lit.add(box);
      box.dataset['lit'] = '';
    }
  }
}

/** The boxes the lens touches now. Those it has left go dark. */
function lightAt(): { box: HTMLElement; left: number; top: number }[] {
  const near: { box: HTMLElement; left: number; top: number }[] = [];
  const still = new Set<HTMLElement>();
  for (const list of boxes) {
    for (const box of list as HTMLCollectionOf<HTMLElement>) {
      const b = box.getBoundingClientRect();
      const dx = Math.max(b.left - at.x, 0, at.x - b.right);
      const dy = Math.max(b.top - at.y, 0, at.y - b.bottom);
      if (b.width === 0 || dx * dx + dy * dy >= at.r * at.r) continue;
      still.add(box);
      near.push({ box, left: b.left, top: b.top });
    }
  }
  for (const box of lit) {
    if (still.has(box)) continue;
    lit.delete(box);
    delete box.dataset['lit'];
  }
  return near;
}

function tick(now: number): void {
  frame = 0;
  const moves = !calm.matches;
  const dt = last && moves ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  if (moves) time += dt;
  if (starsAt < 0 || time - starsAt > 0.06) {
    starsAt = time;
    stars();
  }
  if (root.hasAttribute('data-lens')) lens(dt);
  if (sight) {
    sight.style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`;
    sight.style.setProperty('--turn', `${(time * 90) % 360}deg`);
    sight.toggleAttribute('data-away', overWords);
  }
  moved = false;
  if (moves && document.visibilityState === 'visible' && now - used < REST) timer = window.setTimeout(plan, BEAT);
  else last = 0;
}

function plan(): void {
  clearTimeout(timer);
  if (frame === 0) frame = requestAnimationFrame(tick);
}

/** The page is in use: the sky goes on for another two minutes. */
function wake(): void {
  used = performance.now();
  plan();
}

function onMove(event: PointerEvent): void {
  if (event.pointerType === 'touch') return;
  at.x = event.clientX;
  at.y = event.clientY;
  moved = true;
  // Over a field to write in, the usual text cursor says more than the sight.
  overWords = event.target instanceof Element && event.target.closest('textarea, input:not([type="checkbox"], [type="range"])') !== null;
  // A drop-down list of the system keeps the release of the button to itself.
  if (event.buttons === 0) sight?.removeAttribute('data-pressed');
  wake();
}

/** Something has moved under a mouse that rests: one more picture. That alone does not mean that anybody is there. */
function onChange(): void {
  moved = true;
  plan();
}

function onScroll(): void {
  moved = true;
  wake();
}

const onPress = (event: PointerEvent) => sight?.toggleAttribute('data-pressed', event.type === 'pointerdown');

function listen(): () => void {
  const off = new AbortController();
  const { signal } = off;
  const quiet = { passive: true, signal } as const;
  window.addEventListener('pointermove', onMove, quiet);
  window.addEventListener('pointerdown', onPress, quiet);
  window.addEventListener('pointerup', onPress, quiet);
  window.addEventListener('pointercancel', onPress, quiet);
  window.addEventListener('scroll', onScroll, { ...quiet, capture: true });
  window.addEventListener('keydown', wake, quiet);
  // A window that has slid into its place.
  window.addEventListener('animationend', onChange, quiet);
  window.addEventListener('resize', setUp, quiet);
  document.addEventListener('visibilitychange', wake, quiet);
  mouse.addEventListener('change', setUp, { signal });
  calm.addEventListener('change', setUp, { signal });
  const theme = new MutationObserver(setUp);
  theme.observe(root, { attributeFilter: ['data-theme'] });
  // A list that grows or a tab that changes moves the boxes under a mouse that rests.
  const size = new ResizeObserver(onChange);
  size.observe(document.body);
  return () => {
    off.abort();
    theme.disconnect();
    size.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = 0;
    for (const name of ['data-lens', 'data-lift', 'data-sight']) root.removeAttribute(name);
  };
}

/** Brings the lens into a room: the page itself, or a box that lies above it. */
export function enter(parts: HTMLElement, page: boolean): () => void {
  const part = <E extends HTMLElement>(name: string) => parts.querySelector<E>(`.lens-${name}`);
  const canvas = part<HTMLCanvasElement>('net');
  const glint = part('glint');
  const hair = part('hair');
  const marks = part('marks');
  if (!canvas || !glint || !hair || !marks) return () => undefined;
  const layers = ['net', 'lift', 'ink', 'ring'].flatMap((name) => part(name) ?? []);
  const room: Room = { box: parts, page, layers, net: canvas, stars: part<HTMLCanvasElement>('stars'), turning: [glint, hair, marks] };
  rooms.add(room);
  const stop = page ? listen() : undefined;
  if (page) setUp();
  else {
    fit(room);
    starsAt = -1;
    onChange();
  }
  return () => {
    rooms.delete(room);
    stop?.();
  };
}

export function setSight(element: HTMLElement | null): void {
  sight = element;
  liftSight();
}
