// ─── The local server ───
// Hands out the page and takes its wishes. What may be asked stands in
// runtime/routes.ts. Who may ask is decided here:
//   - only this computer, unless the owner opens MATS to others (API_HOST, or a proxy), and then only with the token;
//   - no other web page: neither by its own address, nor by a name it points at this computer, nor inside a frame,
//     nor by asking for a picture.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from './observability/logger.ts';

const log = createLogger({ phase: 'server' });

const MOST_BYTES = 65_536;
/** Prices move all the time; the page follows them this often. */
const PUSH_EVERY_MS = 3_000;
/** Several changes at once are one message. */
const GATHER_MS = 100;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const KINDS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
};

type Fields = Record<string, unknown>;

interface Asked {
  query: URLSearchParams;
  body: Fields;
}

/** The answer with its status, for handlers that decide it themselves. */
interface Reply {
  status: number;
  body: Fields;
}

/** Something else than JSON, for example a report. */
export class Document {
  constructor(
    readonly type: string,
    readonly content: string | Buffer,
    /** With a name it is saved instead of shown. */
    readonly name?: string,
  ) {}
}

/** What was asked for is not done. `code` is a short word the page puts into the reader's language. */
export class Refusal extends Error {
  constructor(
    readonly code: string,
    message = '',
    readonly status = 400,
  ) {
    super(message);
  }
}

type Handler = (asked: Asked) => unknown;
/** 'GET /api/account': what comes back is sent as JSON. */
export type Routes = Record<string, Handler>;

export interface ServerParts {
  routes: Routes;
  /** For a family of addresses; null when the address is not one of them. */
  others?: (method: string, pathname: string, asked: Asked) => Promise<Reply | null>;
  /** Everything the page shows. */
  view: () => unknown;
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host.trim().toLowerCase().replace(/^\[|\]$/g, ''));
}

/** `Host: localhost:3456` and the like; a request without the header is not from a browser. */
export function isLocalHostHeader(header: string | undefined): boolean {
  return !header || isLoopbackHost(header.replace(/:\d+$/, ''));
}

/** Where a browser on this computer finds it. scripts/common.mjs has to come to the same answer. */
export function addressOf(host: string, port: number): string {
  const here = isLoopbackHost(host) || host === '0.0.0.0' || host === '::';
  return `http://${here ? 'localhost' : host.includes(':') ? `[${host}]` : host}:${port}`;
}

/** The page that this server itself hands out, whatever address it was opened with. */
export function isOwnPage(origin: string, hostHeader: string | undefined): boolean {
  return hostHeader !== undefined && origin.replace(/^https?:\/\//, '') === hostHeader;
}

export function verifyBearerToken(header: string | undefined, token: string): boolean {
  const given = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? '')?.[1];
  if (!token || !given) return false;
  const [a, b] = [Buffer.from(given), Buffer.from(token)];
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** A file of the page; an unknown address shows the page itself; null when it points out of the folder. */
export function resolveStaticFile(folder: string, pathname: string): string | null {
  const base = path.resolve(folder);
  let wanted: string;
  try {
    wanted = path.resolve(base, decodeURIComponent(pathname).replace(/^\/+/, ''));
  } catch {
    return null;
  }
  if (wanted !== base && !wanted.startsWith(base + path.sep)) return null;
  return fs.statSync(wanted, { throwIfNoEntry: false })?.isFile() ? wanted : path.join(base, 'index.html');
}

function send(res: http.ServerResponse, status: number, body: Fields): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<Fields> {
  const tooLarge = new Refusal('too_large', 'Payload too large', 413);
  if (Number(req.headers['content-length']) > MOST_BYTES) throw tooLarge;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > MOST_BYTES) throw tooLarge;
    parts.push(part as Buffer);
  }
  const text = Buffer.concat(parts).toString('utf8');
  if (!text.trim()) return {};
  // A form of another page can send text, but not this type without asking first.
  const type = req.headers['content-type']?.toLowerCase();
  if (type && !type.includes('application/json')) throw new Refusal('bad_value', 'Content-Type must be application/json', 415);
  try {
    const body: unknown = JSON.parse(text);
    if (body !== null && typeof body === 'object' && !Array.isArray(body)) return body as Fields;
  } catch {
    // Answered below.
  }
  throw new Refusal('bad_value', 'Invalid JSON');
}

export class Server {
  private readonly parts: ServerParts;
  private readonly port: number;
  private readonly host: string;
  private readonly token = (process.env['MATS_API_TOKEN'] ?? '').trim();
  private readonly friends: ReadonlySet<string>;
  private readonly folder: string | undefined;
  private readonly server: http.Server;
  private readonly watching = new Set<http.ServerResponse>();
  private timer: NodeJS.Timeout | null = null;
  private soon: NodeJS.Timeout | null = null;
  /** The page is served as soon as possible; everything behind it runs a moment later. */
  ready = false;

  constructor(parts: ServerParts, port: number, host = process.env['API_HOST']?.trim() || '127.0.0.1') {
    this.parts = parts;
    this.port = port;
    this.host = host;
    const named = (process.env['CORS_ALLOWED_ORIGINS'] ?? '').split(',').map((s) => s.trim());
    // 5173 is the page while it is being worked on (npm run dev).
    this.friends = new Set([5173, port].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]).concat(named.filter(Boolean)));
    const own = process.env['MATS_UI_DIR']?.trim();
    this.folder = [...(own ? [path.resolve(own)] : []), path.resolve('ui/dist'), path.resolve(import.meta.dirname, '../ui/dist')].find((p) => fs.existsSync(p));
    this.server = http.createServer((req, res) => {
      this.answer(req, res).catch((err: unknown) => {
        if (!(err instanceof Refusal)) log.error(`${req.method} ${req.url}: ${err instanceof Error ? err.message : String(err)}`);
        if (res.headersSent) return res.end();
        const [status, code] = err instanceof Refusal ? [err.status, err.code] : [500, 'failed'];
        send(res, status, { success: false, code, error: err instanceof Error ? err.message : String(err) });
      });
    });
  }

  /** Resolves with the port as soon as the page can be opened. */
  start(): Promise<number> {
    if (!isLoopbackHost(this.host) && !this.token) log.warn(`MATS can be reached from other computers (${this.host}) without MATS_API_TOKEN: nothing is answered until it is set.`);
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', reject);
        this.server.on('error', (err) => log.error(`The server: ${err.message}`));
        this.timer = setInterval(() => this.push(), PUSH_EVERY_MS);
        resolve((this.server.address() as AddressInfo).port);
      });
    });
  }

  stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.soon) clearTimeout(this.soon);
    for (const page of this.watching) page.end();
    this.watching.clear();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      // An open page keeps its connections; nobody has to wait for them.
      setTimeout(() => this.server.closeAllConnections(), 300).unref();
    });
  }

  /** Sends everything the page shows to every page that is open. */
  push(): void {
    if (this.watching.size === 0) return;
    this.soon ??= setTimeout(() => {
      this.soon = null;
      const message = this.message();
      for (const page of this.watching) page.write(message);
    }, GATHER_MS);
  }

  private message(): string {
    return `data: ${JSON.stringify(this.parts.view())}\n\n`;
  }

  /** A reverse proxy the owner named in CORS_ALLOWED_ORIGINS. */
  private isFriendlyHost(header: string | undefined): boolean {
    return [...this.friends].some((origin) => URL.canParse(origin) && new URL(origin).host === header?.toLowerCase());
  }

  /** Who may ask? Throws when this one may not. */
  private check(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    const { origin, host, 'sec-fetch-site': from } = req.headers;
    // A web page can point its own name at 127.0.0.1 and then read this server as if it were its own.
    if (isLoopbackHost(this.host) && !isLocalHostHeader(host) && !this.isFriendlyHost(host)) throw new Refusal('forbidden', 'Forbidden host', 403);
    // No other page may show this one inside itself and lay something over its buttons, nor show what it hands out.
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Who asks for a picture sends no origin, but the browser says where it comes from.
    const welcome = origin ? this.friends.has(origin) || isOwnPage(origin, host) : from !== 'cross-site';
    if (origin && welcome) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (!pathname.startsWith('/api/') || pathname === '/api/health') return;
    // Not only the buttons: a report that is only looked at starts a browser on this computer.
    if (!welcome) throw new Refusal('forbidden', 'Forbidden origin', 403);
    // The live data holds balances and trades: with a token set, or when others can reach it, everything asks for it.
    const others = !isLoopbackHost(this.host) || !isLocalHostHeader(host);
    if (req.method !== 'OPTIONS' && (this.token || others) && !verifyBearerToken(req.headers.authorization, this.token)) {
      throw new Refusal('token', this.token ? 'Invalid or missing token' : 'MATS_API_TOKEN has to be set before MATS answers other computers', 401);
    }
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { pathname, searchParams: query } = new URL(req.url ?? '/', 'http://localhost');
    const method = req.method ?? 'GET';
    this.check(req, res, pathname);
    if (method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    // Is MATS up? Answers everybody, and tells nothing else.
    if (pathname === '/api/health') return send(res, 200, { app: 'mats', ready: this.ready });
    if (pathname === '/api/events') return this.follow(req, res);
    if (!pathname.startsWith('/api/')) return this.page(res, pathname);

    const handler = this.parts.routes[`${method} ${pathname}`];
    const asked: Asked = { query, body: CHANGING.has(method) ? await readBody(req) : {} };
    if (!handler) {
      const reply = await this.parts.others?.(method, pathname, asked);
      if (!reply) throw new Refusal('not_found', `There is no ${method} ${pathname}`, 404);
      return send(res, reply.status, reply.body);
    }
    const said = await handler(asked);
    if (said instanceof Document) {
      // A document shows itself and nothing else: no program runs in it, nothing is loaded.
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; frame-ancestors 'none'");
      res.writeHead(200, { 'Content-Type': said.type, ...(said.name && { 'Content-Disposition': `attachment; filename="${said.name}"` }) }).end(said.content);
      return;
    }
    send(res, 200, { success: true, ...(said as Fields | undefined) });
  }

  /** One line that stays open: every message holds everything, so the page only needs the newest. */
  private follow(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(this.message());
    this.watching.add(res);
    req.on('close', () => this.watching.delete(res));
  }

  private page(res: http.ServerResponse, pathname: string): void {
    if (!this.folder) throw new Refusal('not_built', 'The page has not been built: npm run build:ui', 404);
    const file = resolveStaticFile(this.folder, pathname);
    if (!file) throw new Refusal('forbidden', 'Forbidden path', 403);
    res.writeHead(200, { 'Content-Type': KINDS[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
  }
}
