import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APIServer } from '../src/api-server.ts';
import { portIsFree } from '../src/utils/port.ts';

const listening = async (server: ReturnType<typeof createServer>) => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
};

describe('only one MATS at a time', () => {
  it('sees a taken port, and waits for the MATS before it to end', async () => {
    const other = createServer();
    const port = await listening(other);
    expect(await portIsFree(port, '127.0.0.1', 2, 10)).toBe(false);
    setTimeout(() => other.close(), 30);
    expect(await portIsFree(port, '127.0.0.1', 50, 10)).toBe(true);
  });
});

describe('the access token', () => {
  afterEach(() => {
    delete process.env['MATS_API_TOKEN'];
  });

  const start = async () => {
    const api = new APIServer(0, '127.0.0.1');
    api.start();
    const server = (api as unknown as { server: ReturnType<typeof createServer> }).server;
    if (!server.listening) await new Promise<void>((done) => server.once('listening', () => done()));
    return { api, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const read = async (address: string, token?: string) => {
    const over = new AbortController();
    const res = await fetch(address, { signal: over.signal, headers: token ? { Authorization: `Bearer ${token}` } : {} });
    over.abort();
    return res.status;
  };

  it('covers the live data too: it holds balances and trades', async () => {
    process.env['MATS_API_TOKEN'] = 'long-random-text';
    const { api, base } = await start();
    for (const route of ['/api/events', '/api/status', '/api/agents', '/api/market', '/api/cycle', '/api/anything-new']) {
      expect(await read(base + route), route).toBe(401);
    }
    expect(await read(`${base}/api/events`, 'long-random-text')).toBe(200);
    expect(await (await fetch(`${base}/api/health`)).json()).toEqual({ app: 'mats' });
    await api.stop();
  });

  it('is not asked for on this computer when none is set', async () => {
    const { api, base } = await start();
    expect(await read(`${base}/api/events`)).toBe(200);
    expect(await read(`${base}/api/status`)).toBe(200);
    await api.stop();
  });
});

describe('settings', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ['false', false],
    ['0', false],
    ['no', false],
    ['off', false],
    ['true', true],
    ['1', true],
    ['', true], // nothing written: the usual value
  ])('"%s" means %s', async (text, wanted) => {
    vi.stubEnv('RIL_ENABLED', text);
    vi.resetModules();
    const { config } = await import('../src/config/index.ts');
    expect(config.ril.enabled).toBe(wanted);
  });
});
