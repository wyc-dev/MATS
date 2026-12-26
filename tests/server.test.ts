// Who may ask the local server, and how it answers.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCommandValues } from '../src/config/index.ts';
import { addressOf, Document, isLocalHostHeader, isLoopbackHost, isOwnPage, Refusal, resolveStaticFile, Server, verifyBearerToken, type ServerParts } from '../src/server.ts';
import { portIsFree } from '../src/utils/port.ts';

let open: Server | null = null;
let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'mats-ui-'));
  mkdirSync(join(folder, 'assets'));
  writeFileSync(join(folder, 'index.html'), '<h1>MATS</h1>');
  writeFileSync(join(folder, 'assets', 'app.js'), 'let a;');
  vi.stubEnv('MATS_UI_DIR', folder);
  vi.stubEnv('MATS_API_TOKEN', '');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await open?.stop();
  open = null;
});

const pressed: Array<Record<string, unknown>> = [];
const parts: ServerParts = {
  routes: {
    'GET /api/status': () => ({ paused: true }),
    'POST /api/press': ({ body }) => void pressed.push(body),
    'POST /api/refuse': () => {
      throw new Refusal('busy', 'Not now', 409);
    },
    'POST /api/break': () => {
      throw new Error('a bug');
    },
    'GET /api/paper': () => new Document('text/html; charset=utf-8', '<p>report</p>', 'report.html'),
  },
  others: async (method, pathname) => (pathname.startsWith('/api/family/') ? { status: 418, body: { method } } : null),
  view: () => ({ seen: pressed.length }),
};
async function start(host?: string) {
  open = new Server(parts, 0, host);
  return `http://127.0.0.1:${await open.start()}`;
}
/** With headers only a browser sets. */
const ask = (base: string, path: string, headers: Record<string, string>) =>
  new Promise<http.IncomingMessage>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: new URL(base).port, path, headers }, (res) => resolve(res.resume())).on('error', reject);
  });
const post = (url: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }) });

describe('who is asking', () => {
  it('tells this computer from others', () => {
    for (const own of ['127.0.0.1', 'localhost', '::1', '[::1]', ' LOCALHOST ']) expect(isLoopbackHost(own)).toBe(true);
    for (const other of ['0.0.0.0', '192.168.1.5', '']) expect(isLoopbackHost(other)).toBe(false);
    for (const own of ['localhost:3456', '127.0.0.1:3456', '[::1]:3456', 'localhost', undefined]) expect(isLocalHostHeader(own)).toBe(true);
    for (const other of ['evil.example:3456', '127.0.0.1.evil.example', 'localhost.evil.example:80']) expect(isLocalHostHeader(other)).toBe(false);
  });

  it('compares the token exactly', () => {
    expect(verifyBearerToken('Bearer secret-123', 'secret-123')).toBe(true);
    expect(verifyBearerToken('bearer secret-123', 'secret-123')).toBe(true);
    for (const wrong of ['Bearer secret-124', 'Bearer short', 'Basic secret-123', undefined]) expect(verifyBearerToken(wrong, 'secret-123')).toBe(false);
    expect(verifyBearerToken('Bearer secret-123', '')).toBe(false);
  });

  it('knows the page it handed out itself, also when that was opened from another computer', () => {
    expect(isOwnPage('http://192.168.1.5:3456', '192.168.1.5:3456')).toBe(true);
    expect(isOwnPage('https://mats.example', 'mats.example')).toBe(true);
    for (const origin of ['http://192.168.1.5:5173', 'http://evil.example', 'http://192.168.1.5:3456.evil.example', 'null', '']) expect(isOwnPage(origin, '192.168.1.5:3456')).toBe(false);
    expect(isOwnPage('http://192.168.1.5:3456', undefined)).toBe(false);
  });

  it('refuses a web page that points its own name at this computer, and one that presses its buttons', async () => {
    const base = await start();
    const { port } = new URL(base);
    expect((await ask(base, '/api/status', { Host: `evil.example:${port}` })).statusCode).toBe(403);
    expect((await ask(base, '/api/status', { Host: `localhost:${port}` })).statusCode).toBe(200);
    const evil = await post(`${base}/api/press`, {}, { Origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    expect((await fetch(`${base}/api/press`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    const own = await post(`${base}/api/press`, { mine: 1 }, { Origin: base });
    expect(own.status).toBe(200);
    expect(own.headers.get('access-control-allow-origin')).toBe(base);
    // No other page can show this one inside itself.
    expect(own.headers.get('x-frame-options')).toBe('DENY');
    expect(own.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect(pressed.at(-1)).toEqual({ mine: 1 });
  });

  it('does nothing for a page that only asks for a picture or opens an address', async () => {
    const base = await start();
    const strangers: Array<Record<string, string>> = [{ 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'https://evil.example' }, { Origin: 'null' }];
    for (const strange of strangers) {
      expect((await ask(base, '/api/paper', strange)).statusCode).toBe(403);
      expect((await ask(base, '/api/family/x', strange)).statusCode).toBe(403);
      // Is MATS up? Whoever asks is told, and a link to the page itself works from everywhere.
      expect((await ask(base, '/api/health', strange)).statusCode).toBe(200);
      expect((await ask(base, '/', strange)).statusCode).toBe(200);
    }
    // Its own page, an address typed by hand, and the page while it is being worked on.
    const known: Array<Record<string, string>> = [{ 'Sec-Fetch-Site': 'same-origin' }, { 'Sec-Fetch-Site': 'none' }, { 'Sec-Fetch-Site': 'same-site', Origin: 'http://localhost:5173' }, {}];
    for (const own of known) {
      const answer = await ask(base, '/api/paper', own);
      expect([answer.statusCode, answer.headers['cross-origin-resource-policy']]).toEqual([200, 'same-origin']);
    }
  });
});

describe('the address of the page', () => {
  it('is the same for the program and for the scripts that start and update it', () => {
    const settings = join(folder, 'env');
    const said = (text: string) => {
      writeFileSync(settings, text);
      return spawnSync(process.execPath, ['-e', "import('./scripts/common.mjs').then((m) => console.log(m.addressOfMats()))"], { encoding: 'utf8', env: { PATH: process.env['PATH'], MATS_ENV_FILE: settings } }).stdout.trim();
    };
    expect(said('')).toBe('http://localhost:3456');
    // Written the way people write it: with quotes, blanks, and a word beside it.
    expect(said('API_PORT="4000"\nAPI_HOST = \'0.0.0.0\' # everybody\n')).toBe(addressOf('0.0.0.0', 4000));
    for (const host of ['127.0.0.1', 'localhost', '::1', '::', '192.168.1.5', 'fd00::5', 'mats.home']) expect(said(`API_HOST=${host}\n`), host).toBe(addressOf(host, 3456));
    expect([addressOf('::', 1), addressOf('192.168.1.5', 1), addressOf('fd00::5', 1)]).toEqual(['http://localhost:1', 'http://192.168.1.5:1', 'http://[fd00::5]:1']);
  });
});

describe('the access token', () => {
  it('covers everything but the question whether MATS is up', async () => {
    vi.stubEnv('MATS_API_TOKEN', 'long-random-text');
    const base = await start();
    const own = { Authorization: 'Bearer long-random-text' };
    for (const route of ['/api/events', '/api/status', '/api/paper', '/api/family/x', '/api/anything-new']) {
      const res = await fetch(base + route);
      expect(res.status, route).toBe(401);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect((await post(`${base}/api/press`)).status).toBe(401);
    expect((await fetch(`${base}/api/status`, { headers: own })).status).toBe(200);
    expect(await (await fetch(`${base}/api/health`)).json()).toEqual({ app: 'mats', ready: false });
    // The page itself asks for the token.
    expect((await fetch(base)).status).toBe(200);
  });

  it('is not asked for on this computer when none is set, but always for others', async () => {
    const base = await start();
    expect((await fetch(`${base}/api/status`)).status).toBe(200);
    await open!.stop();
    const wide = await start('0.0.0.0');
    expect((await fetch(`${wide}/api/status`)).status).toBe(401);
  });

  it('is also asked for by a name of its own: whoever comes through a proxy may sit anywhere', async () => {
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://mats.example');
    const headers = { Host: 'mats.example', Origin: 'https://mats.example' };
    expect((await ask(await start(), '/api/status', headers)).statusCode).toBe(401);
    await open!.stop();
    vi.stubEnv('MATS_API_TOKEN', 'long-random-text');
    const base = await start();
    expect((await ask(base, '/api/status', headers)).statusCode).toBe(401);
    expect((await ask(base, '/api/status', { ...headers, Authorization: 'Bearer long-random-text' })).statusCode).toBe(200);
  });
});

describe('answers', () => {
  it('a result, a refusal with its word, a mistake of the program, and an address that does not exist', async () => {
    const base = await start();
    expect(await (await fetch(`${base}/api/status`)).json()).toEqual({ success: true, paused: true });
    const refused = await post(`${base}/api/refuse`);
    expect([refused.status, await refused.json()]).toEqual([409, { success: false, code: 'busy', error: 'Not now' }]);
    const broken = await post(`${base}/api/break`);
    expect([broken.status, await broken.json()]).toEqual([500, { success: false, code: 'failed', error: 'a bug' }]);
    expect((await fetch(`${base}/api/press`)).status).toBe(404);
    expect((await fetch(`${base}/api/nothing`)).status).toBe(404);
    const family = await fetch(`${base}/api/family/x`);
    expect([family.status, await family.json()]).toEqual([418, { method: 'GET' }]);
    const paper = await fetch(`${base}/api/paper`);
    expect([paper.headers.get('content-type'), paper.headers.get('content-disposition'), await paper.text()]).toEqual(['text/html; charset=utf-8', 'attachment; filename="report.html"', '<p>report</p>']);
  });

  it('only JSON, and not too much of it', async () => {
    const base = await start();
    expect((await post(`${base}/api/press`, 'leverage=5', { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await post(`${base}/api/press`, { data: 'x'.repeat(70_000) })).status).toBe(413);
    for (const bad of ['{', '[1]', '"text"', 'null']) expect((await post(`${base}/api/press`, bad)).status, bad).toBe(400);
    expect((await fetch(`${base}/api/press`, { method: 'POST' })).status).toBe(200);
  });

  it('live data: everything at once, and again when something has changed', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/events`);
    const reader = res.body!.getReader();
    const next = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).replace(/^data: /, '')) as { seen: number };
    const { seen } = await next();
    pressed.push({});
    pressed.push({});
    open!.push();
    open!.push();
    expect(await next()).toEqual({ seen: seen + 2 });
    await reader.cancel();
  });
});

describe('the files of the page', () => {
  it('are handed out, and nothing beside them', async () => {
    const base = await start();
    expect((await fetch(`${base}/assets/app.js`)).headers.get('content-type')).toBe('application/javascript');
    expect(await (await fetch(`${base}/some/page`)).text()).toBe('<h1>MATS</h1>');
    expect(resolveStaticFile(folder, '/')).toBe(path.join(folder, 'index.html'));
    for (const out of ['/../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/%zz']) expect(resolveStaticFile(folder, out)).toBeNull();
    expect((await fetch(`${base}/%2e%2e%2f%2e%2e%2fetc/passwd`)).status).toBe(403);
  });
});

describe('only one MATS at a time', () => {
  it('sees a taken port, and waits for the MATS before it to end', async () => {
    const other = http.createServer();
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    const { port } = other.address() as AddressInfo;
    expect(await portIsFree(port, '127.0.0.1', 2, 10)).toBe(false);
    setTimeout(() => other.close(), 30);
    expect(await portIsFree(port, '127.0.0.1', 50, 10)).toBe(true);
  });
});

describe('the settings file', () => {
  it('may ask the Keychain for a value, and nothing else', () => {
    const env: Record<string, string | undefined> = { ANY: '!rm -rf /', MORE: '!security find-generic-password -s foo; id', PLAIN: 'normal-value' };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    resolveCommandValues(env);
    expect(env).toEqual({ ANY: '', MORE: '', PLAIN: 'normal-value' });
  });
});
