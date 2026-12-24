// ─── Monotonic Hyperliquid Nonce Store ───
// Ensures every signed POST /exchange request gets a strictly increasing nonce
// even across same-millisecond bursts, NTP clock jumps backward, or restarts.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const DEFAULT_NONCE_PATH = join(process.cwd(), 'data', 'evolution', 'hl-nonce.json');

export class MonotonicNonceStore {
  private readonly filePath: string;
  private lastNonce: number;
  private loaded = false;

  constructor(filePath: string = DEFAULT_NONCE_PATH) {
    this.filePath = filePath;
    this.lastNonce = 0;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!existsSync(this.filePath)) return;
      const raw = JSON.parse(readFileSync(this.filePath, 'utf-8')) as { lastNonce?: unknown };
      if (typeof raw?.lastNonce === 'number' && Number.isSafeInteger(raw.lastNonce) && raw.lastNonce > 0) {
        this.lastNonce = raw.lastNonce;
      }
    } catch {
      // Corrupt or unreadable state file falls back to Date.now() on next()
    }
  }

  private persist(nonce: number): void {
    try {
      const dir = dirname(this.filePath);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ lastNonce: nonce }), 'utf-8');
      renameSync(tmp, this.filePath);
    } catch {
      // Non-fatal in read-only test contexts; in-memory monotonicity still holds.
    }
  }

  /** Return a strictly increasing integer nonce >= Date.now() and persist atomically. */
  next(nowMs: number = Date.now()): number {
    this.ensureLoaded();
    const safeNow = Number.isSafeInteger(nowMs) && nowMs > 0 ? nowMs : Date.now();
    const nonce = Math.max(this.lastNonce + 1, safeNow);
    this.lastNonce = nonce;
    this.persist(nonce);
    return nonce;
  }

  current(): number {
    this.ensureLoaded();
    return this.lastNonce;
  }
}

export const hlNonceStore = new MonotonicNonceStore();
