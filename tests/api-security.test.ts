import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import path from 'node:path';
import {
  APIServer,
  isLoopbackHost,
  isOwnPage,
  verifyBearerToken,
  resolveStaticFile,
} from '../src/api-server.ts';
import { resolveCommandValues } from '../src/config/index.ts';

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to get ephemeral port')));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForListening(api: APIServer): Promise<void> {
  const server = (api as unknown as { server: net.Server | null }).server;
  if (!server) throw new Error('APIServer failed to initialize underlying http.Server');
  if (server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
}

describe('API security hardening', () => {
  const originalToken = process.env['MATS_API_TOKEN'];
  let activeServer: APIServer | null = null;

  afterEach(async () => {
    if (activeServer) {
      await activeServer.stop();
      activeServer = null;
    }
    if (originalToken === undefined) delete process.env['MATS_API_TOKEN'];
    else process.env['MATS_API_TOKEN'] = originalToken;
  });

  it('classifies loopback vs non-loopback hosts', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('192.168.1.5')).toBe(false);
  });

  it('verifies Bearer tokens with exact timing-safe matching', () => {
    expect(verifyBearerToken('Bearer secret-123', 'secret-123')).toBe(true);
    expect(verifyBearerToken('bearer secret-123', 'secret-123')).toBe(true);
    expect(verifyBearerToken('Bearer secret-124', 'secret-123')).toBe(false);
    expect(verifyBearerToken('Bearer short', 'secret-123')).toBe(false);
    expect(verifyBearerToken('Basic secret-123', 'secret-123')).toBe(false);
    expect(verifyBearerToken(undefined, 'secret-123')).toBe(false);
    expect(verifyBearerToken('Bearer secret-123', '')).toBe(false);
  });

  it('takes orders from the page it handed out itself, also when that was opened from another computer', () => {
    expect(isOwnPage('http://192.168.1.5:3456', '192.168.1.5:3456')).toBe(true);
    expect(isOwnPage('https://mats.example', 'mats.example')).toBe(true);
    for (const origin of ['http://192.168.1.5:5173', 'http://evil.example', 'http://192.168.1.5:3456.evil.example', 'null', '']) {
      expect(isOwnPage(origin, '192.168.1.5:3456')).toBe(false);
    }
    expect(isOwnPage('http://192.168.1.5:3456', undefined)).toBe(false);
  });

  it('blocks path traversal in resolveStaticFile', () => {
    const root = path.resolve('/tmp/mats-static-test-root');
    const indexRes = resolveStaticFile(root, '/');
    expect(indexRes.status).toBe(200);
    if (indexRes.status === 200) {
      expect(indexRes.filePath).toBe(path.join(root, 'index.html'));
    }
    expect(resolveStaticFile(root, '/../../etc/passwd')).toEqual({ status: 403 });
    expect(resolveStaticFile(root, '/%2e%2e/%2e%2e/etc/passwd')).toEqual({ status: 403 });
  });

  it('rejects unsafe !command values in resolveCommandValues', () => {
    const env: Record<string, string | undefined> = {
      BAD_ARBITRARY: '!rm -rf /',
      BAD_META: '!security find-generic-password -s foo; id',
      SAFE_PLAIN: 'normal-value',
    };
    resolveCommandValues(env);
    expect(env['BAD_ARBITRARY']).toBe('');
    expect(env['BAD_META']).toBe('');
    expect(env['SAFE_PLAIN']).toBe('normal-value');
  });

  it('enforces auth, CSRF origin, content-type, payload cap, and no wildcard CORS on live APIServer', async () => {
    process.env['MATS_API_TOKEN'] = 'unit-test-token';
    const port = await findFreePort();
    activeServer = new APIServer(port, '127.0.0.1');
    activeServer.start();
    await waitForListening(activeServer);

    const base = `http://127.0.0.1:${port}`;

    // Sensitive GET without token -> 401, no wildcard CORS
    const unauthGet = await fetch(`${base}/api/trades`);
    expect(unauthGet.status).toBe(401);
    expect(unauthGet.headers.get('access-control-allow-origin')).toBeNull();

    // Sensitive GET with valid token -> 200
    const authGet = await fetch(`${base}/api/trades`, {
      headers: { Authorization: 'Bearer unit-test-token' },
    });
    expect(authGet.status).toBe(200);
    expect(authGet.headers.get('access-control-allow-origin')).toBeNull();

    // No other page can show this one inside itself
    expect(authGet.headers.get('x-frame-options')).toBe('DENY');
    expect(authGet.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");

    // Mutating POST without token -> 401
    const unauthPost = await fetch(`${base}/api/pause`, { method: 'POST' });
    expect(unauthPost.status).toBe(401);

    // Cross-origin POST -> 403
    const evilOrigin = await fetch(`${base}/api/pause`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer unit-test-token',
        Origin: 'https://evil.example',
      },
    });
    expect(evilOrigin.status).toBe(403);

    // Non-JSON Content-Type with body -> 415
    const wrongType = await fetch(`${base}/api/market-agent/leverage`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer unit-test-token',
        'Content-Type': 'text/plain',
      },
      body: 'leverage=5',
    });
    expect(wrongType.status).toBe(415);

    // Oversized >64KB JSON body -> 413
    const hugeBody = JSON.stringify({ data: 'x'.repeat(70_000) });
    const tooLarge = await fetch(`${base}/api/market-agent/leverage`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer unit-test-token',
        'Content-Type': 'application/json',
      },
      body: hugeBody,
    });
    expect(tooLarge.status).toBe(413);
  });
});
