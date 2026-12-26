// ─── Running or paused ───
// Start and Pause are remembered, so that a restart never begins to trade by itself.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createLogger } from '../observability/logger.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';

const log = createLogger({ phase: 'run-state' });

export class RunState {
  paused = true;
  /** False until the owner has pressed Start for the first time. */
  everStarted = false;
  private readonly file: string;

  constructor(folder: string, hasMarkets: boolean, startRunning = process.env['MATS_START_RUNNING'] === 'true') {
    this.file = join(folder, 'run-state.json');
    // MATS_START_RUNNING=true is for running without the page.
    if (startRunning) {
      this.paused = false;
      this.everStarted = true;
      return;
    }
    // The weekly rule of v2.1.0 is gone. Whoever used it starts anew: connect an AI, choose the markets, press Start.
    const weeklyRule = join(folder, 'slow-trend.json');
    if (existsSync(weeklyRule)) {
      rmSync(weeklyRule);
      this.save();
      return;
    }
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as { paused?: unknown; everStarted?: unknown };
      this.paused = saved.paused === true;
      this.everStarted = saved.everStarted === true;
    } catch {
      // No file yet. Whoever has already chosen markets keeps what they had: running.
      this.everStarted = hasMarkets;
      this.paused = !hasMarkets;
      // Written down at once: markets chosen now, without Start, must not begin to trade after a restart.
      this.save();
    }
  }

  start(): void {
    this.paused = false;
    this.everStarted = true;
    this.save();
  }

  pause(): void {
    this.paused = true;
    this.save();
  }

  private save(): void {
    try {
      atomicWriteFileSafe(this.file, JSON.stringify({ paused: this.paused, everStarted: this.everStarted }));
    } catch (err) {
      log.warn(`Start or Pause could not be remembered: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
