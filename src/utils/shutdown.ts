// ─── Graceful Shutdown Manager ───
// Orchestrates orderly shutdown of all system components

import { rootLogger } from '../observability/logger.ts';

type ShutdownHandler = {
  name: string;
  priority: number; // lower = shutdown first
  handler: () => Promise<void>;
};

const handlers: ShutdownHandler[] = [];
let shuttingDown = false;

/** Long enough for an order on its way to be answered and to get its stop. */
const HANDLER_LIMIT_MS = 40_000;

export function isShuttingDown(): boolean {
  return shuttingDown;
}

export function registerShutdownHandler(
  name: string,
  handler: () => Promise<void>,
  priority = 100
): void {
  handlers.push({ name, handler, priority });
  handlers.sort((a, b) => a.priority - b.priority);
}

/** For `npm start` (scripts/start.mjs): stay off, or start again at once. */
export const EXIT_OFF = 0;
export const EXIT_AGAIN = 42;

/** Saves everything, then ends the program. */
export async function gracefulShutdown(signal: string, exitCode = EXIT_OFF): Promise<void> {
  if (shuttingDown) {
    rootLogger.warn(`Shutdown already in progress, ignoring signal: ${signal}`);
    return;
  }

  shuttingDown = true;
  rootLogger.info(`🛑 Received ${signal}. Initiating graceful shutdown...`);

  const startTime = Date.now();

  for (const { name, handler, priority } of handlers) {
    try {
      rootLogger.info(`  Shutting down [${name}] (priority: ${priority})...`);
      await Promise.race([
        handler(),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error('Shutdown timeout')), HANDLER_LIMIT_MS)
        ),
      ]);
      rootLogger.info(`  ✓ [${name}] shutdown complete.`);
    } catch (err) {
      rootLogger.error(`  ✗ [${name}] shutdown failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const elapsed = Date.now() - startTime;
  rootLogger.info(`✅ Graceful shutdown complete (${elapsed}ms). Goodbye.`);
  process.exit(exitCode);
}

export function setupShutdownHandlers(): void {
  // Ctrl+C, a normal kill, and closing the window MATS runs in.
  // (Unexpected errors are written down by the logger; they do not end the program.)
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      void gracefulShutdown(signal);
    });
  }
}
