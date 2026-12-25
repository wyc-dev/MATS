// ─── Only one MATS at a time ───
// A second copy would trade beside the first one and overwrite its saved trades,
// so the port is checked before anything is loaded.

import { createServer } from 'node:net';

function isFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', (err: NodeJS.ErrnoException) => resolve(err.code !== 'EADDRINUSE'));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

/** Waits a little, because a restarted MATS follows close behind the one before it. */
export async function portIsFree(port: number, host: string, tries = 10, waitMs = 1_000): Promise<boolean> {
  for (let left = tries; left > 0; left--) {
    if (await isFree(port, host)) return true;
    if (left > 1) await new Promise((done) => setTimeout(done, waitMs));
  }
  return false;
}
