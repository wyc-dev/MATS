// ─── Reusable Concurrency & Atomic File IO Primitives ───
// Pure, zero-dependency helpers for eliminating race conditions across
// execution, caching, CLI subprocess spawning, and disk persistence.

import fs from 'node:fs';
import path from 'node:path';

// ─── AsyncMutex ───
// FIFO fair mutual exclusion lock. Release functions are idempotent.

export class AsyncMutex {
  private locked = false;
  private readonly waiters: Array<() => void> = [];

  isLocked(): boolean {
    return this.locked;
  }

  acquire(): Promise<() => void> {
    if (!this.locked) {
      this.locked = true;
      return Promise.resolve(this.createRelease());
    }
    return new Promise<() => void>((resolve) => {
      this.waiters.push(() => {
        resolve(this.createRelease());
      });
    });
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next();
      } else {
        this.locked = false;
      }
    };
  }

  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async tryRunExclusive<T>(
    fn: () => Promise<T> | T,
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    if (this.locked) {
      return { acquired: false };
    }
    this.locked = true;
    const release = this.createRelease();
    try {
      const value = await fn();
      return { acquired: true, value };
    } finally {
      release();
    }
  }
}

// ─── AsyncKeyedLock ───
// Per-key FIFO serialization. Distinct keys execute concurrently while
// operations sharing a key run strictly sequentially. Errors never poison
// queued tasks, and idle keys are evicted immediately to prevent leaks.

interface KeyedQueueState {
  tail: Promise<void>;
  count: number;
}

export class AsyncKeyedLock {
  private readonly queues = new Map<string, KeyedQueueState>();

  activeKeys(): number {
    return this.queues.size;
  }

  async run<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    let state = this.queues.get(key);
    if (!state) {
      state = { tail: Promise.resolve(), count: 0 };
      this.queues.set(key, state);
    }
    state.count += 1;

    const prev = state.tail;
    let releaseTail!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    state.tail = prev.then(() => gate);

    await prev;
    try {
      return await fn();
    } finally {
      releaseTail();
      state.count -= 1;
      if (state.count === 0 && this.queues.get(key) === state) {
        this.queues.delete(key);
      }
    }
  }
}

// ─── AsyncSemaphore ───
// Bounded concurrency limiter with AbortSignal cancellation support.

interface SemaphoreWaiter {
  grant: () => void;
  cleanup: () => void;
}

export class AsyncSemaphore {
  private readonly maxConcurrency: number;
  private active = 0;
  private readonly waiters: SemaphoreWaiter[] = [];

  constructor(maxConcurrency: number) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new RangeError(`AsyncSemaphore maxConcurrency must be an integer >= 1, got ${maxConcurrency}`);
    }
    this.maxConcurrency = maxConcurrency;
  }

  stats(): { maxConcurrency: number; active: number; queued: number } {
    return {
      maxConcurrency: this.maxConcurrency,
      active: this.active,
      queued: this.waiters.length,
    };
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException('Semaphore acquire aborted', 'AbortError'),
      );
    }
    if (this.active < this.maxConcurrency && this.waiters.length === 0) {
      this.active += 1;
      return Promise.resolve(this.createRelease());
    }

    return new Promise<() => void>((resolve, reject) => {
      const waiter: SemaphoreWaiter = {
        grant: () => {
          waiter.cleanup();
          resolve(this.createRelease());
        },
        cleanup: () => {
          if (signal) {
            signal.removeEventListener('abort', onAbort);
          }
        },
      };

      const onAbort = () => {
        const idx = this.waiters.indexOf(waiter);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
        waiter.cleanup();
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new DOMException('Semaphore acquire aborted', 'AbortError'),
        );
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.waiters.push(waiter);
    });
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        // Transfer this permit directly to the next waiter (active stays unchanged).
        next.grant();
      } else {
        this.active = Math.max(0, this.active - 1);
      }
    };
  }

  async run<T>(fn: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

// ─── SingleFlight ───
// Deduplicates concurrent in-flight async calls sharing the same key.

export class SingleFlight<V> {
  private readonly inflight = new Map<string, Promise<V>>();

  inFlightCount(): number {
    return this.inflight.size;
  }

  do(key: string, fn: () => Promise<V>): Promise<V> {
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const promise = Promise.resolve()
      .then(fn)
      .finally(() => {
        if (this.inflight.get(key) === promise) {
          this.inflight.delete(key);
        }
      });
    this.inflight.set(key, promise);
    return promise;
  }
}

// ─── atomicWriteFileSafe ───
// Writes via a strictly unique same-directory temp file (pid + timestamp +
// monotonic sequence counter) followed by atomic renameSync. Eliminates
// same-PID `.tmp` collisions across concurrent async writes.

let atomicWriteSeq = 0;

export function atomicWriteFileSafe(
  filePath: string,
  data: string | Uint8Array,
  options?: { mode?: number },
): void {
  const dir = path.dirname(filePath);
  if (dir && dir !== '.') {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++atomicWriteSeq}.tmp`;
  try {
    if (options?.mode !== undefined) {
      fs.writeFileSync(tmpPath, data, { encoding: 'utf-8', mode: options.mode });
    } else {
      fs.writeFileSync(tmpPath, data, 'utf-8');
    }
    fs.renameSync(tmpPath, filePath);
  } finally {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      /* best-effort cleanup */
    }
  }
}
