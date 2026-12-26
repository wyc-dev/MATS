import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AsyncKeyedLock,
  AsyncMutex,
  AsyncSemaphore,
  SingleFlight,
  atomicWriteFileSafe,
} from '../src/utils/concurrency.ts';
import { AntigravityCliProvider, type CliExecRunner } from '../src/llm/cli-providers.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('concurrency primitives and race-condition fixes', () => {
  it('AsyncMutex enforces FIFO mutual exclusion, tryRunExclusive, and exception release', async () => {
    const mutex = new AsyncMutex();
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];

    const tasks = Array.from({ length: 12 }, (_, idx) =>
      mutex.runExclusive(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(idx);
        await sleep(idx % 3 === 0 ? 8 : 2);
        active -= 1;
        if (idx === 4) throw new Error('simulated failure');
        return idx;
      }).catch(() => -1),
    );

    const results = await Promise.all(tasks);
    expect(maxActive).toBe(1);
    expect(order).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(results[4]).toBe(-1);
    expect(results[11]).toBe(11);
    expect(mutex.isLocked()).toBe(false);

    // tryRunExclusive rejects overlapping call immediately
    const hold = mutex.runExclusive(async () => {
      await sleep(30);
      return 'first';
    });
    const skipped = await mutex.tryRunExclusive(async () => 'second');
    expect(skipped).toEqual({ acquired: false });
    expect(await hold).toBe('first');

    const acquiredAfter = await mutex.tryRunExclusive(async () => 'third');
    expect(acquiredAfter).toEqual({ acquired: true, value: 'third' });
  });

  it('AsyncKeyedLock serializes same key FIFO, runs distinct keys in parallel, and drains map', async () => {
    const lock = new AsyncKeyedLock();
    const btcOrder: string[] = [];
    let distinctPeak = 0;
    let distinctActive = 0;

    const p1 = lock.run('BTC', async () => {
      btcOrder.push('start-1');
      await sleep(20);
      btcOrder.push('end-1');
      throw new Error('poison check');
    }).catch(() => undefined);

    const p2 = lock.run('BTC', async () => {
      btcOrder.push('start-2');
      await sleep(5);
      btcOrder.push('end-2');
    });

    const d1 = lock.run('ETH', async () => {
      distinctActive += 1;
      distinctPeak = Math.max(distinctPeak, distinctActive);
      await sleep(25);
      distinctActive -= 1;
    });
    const d2 = lock.run('SOL', async () => {
      distinctActive += 1;
      distinctPeak = Math.max(distinctPeak, distinctActive);
      await sleep(25);
      distinctActive -= 1;
    });

    await Promise.all([p1, p2, d1, d2]);
    expect(btcOrder).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
    expect(distinctPeak).toBeGreaterThanOrEqual(2);
    expect(lock.activeKeys()).toBe(0);
  });

  it('AsyncSemaphore enforces max concurrency cap and cleans up aborted waiters', async () => {
    const sem = new AsyncSemaphore(3);
    let active = 0;
    let peak = 0;

    const workers = Array.from({ length: 12 }, () =>
      sem.run(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await sleep(12);
        active -= 1;
      }),
    );

    // Queue an aborted waiter while permits are saturated
    const ac = new AbortController();
    const abortedWait = sem.run(async () => 'never', ac.signal);
    setTimeout(() => ac.abort(new Error('cancelled')), 2);

    await expect(abortedWait).rejects.toThrow(/cancelled/);
    await Promise.all(workers);

    expect(peak).toBe(3);
    expect(sem.stats()).toEqual({ maxConcurrency: 3, active: 0, queued: 0 });
  });

  it('SingleFlight deduplicates concurrent calls and clears on failure for retry', async () => {
    const sf = new SingleFlight<string>();
    let calls = 0;

    const batch = await Promise.all(
      Array.from({ length: 10 }, () =>
        sf.do('hl-meta', async () => {
          calls += 1;
          await sleep(15);
          return 'meta-ok';
        }),
      ),
    );

    expect(calls).toBe(1);
    expect(batch.every((v) => v === 'meta-ok')).toBe(true);
    expect(sf.inFlightCount()).toBe(0);

    await expect(
      sf.do('flaky', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(sf.inFlightCount()).toBe(0);

    const recovered = await sf.do('flaky', async () => 'recovered');
    expect(recovered).toBe('recovered');
  });

  it('atomicWriteFileSafe handles rapid writes with zero leftover temp files and honors mode 0o600', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mats-atomic-'));
    try {
      const target = path.join(dir, 'state.json');
      for (let i = 0; i < 30; i += 1) {
        atomicWriteFileSafe(target, JSON.stringify({ seq: i }), { mode: 0o600 });
      }
      const parsed = JSON.parse(fs.readFileSync(target, 'utf-8')) as { seq: number };
      expect(parsed.seq).toBe(29);
      const files = fs.readdirSync(dir);
      expect(files).toEqual(['state.json']);
      const mode = fs.statSync(target).mode & 0o777;
      expect(mode).toBe(0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI provider semaphore bounds concurrent subprocess spawning on host Mac', async () => {
    let active = 0;
    let peak = 0;
    const sem = new AsyncSemaphore(2);
    const fakeRunner: CliExecRunner = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(20);
      active -= 1;
      return { stdout: JSON.stringify({ result: '{"ok":true}' }), stderr: '' };
    };
    const provider = new AntigravityCliProvider(fakeRunner, sem);

    await Promise.all(
      Array.from({ length: 6 }, () =>
        provider.chat({
          model: 'gemini-helium-medium',
          temperature: 0,
          responseFormat: 'json',
          messages: [{ role: 'user', content: 'ping' }],
        }),
      ),
    );

    expect(peak).toBe(2);
    expect(sem.stats().active).toBe(0);
    expect(sem.stats().queued).toBe(0);
  });
});
