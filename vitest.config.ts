import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// The tests must neither read the owner's keys nor change the owner's choices.
const sandbox = mkdtempSync(join(tmpdir(), 'mats-tests-'));

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    env: { MATS_ENV_FILE: join(sandbox, '.env'), MATS_DATA_DIR: join(sandbox, 'data') },
    // One at a time: a small computer has other work to do.
    pool: 'threads',
    maxWorkers: 1,
    minWorkers: 1,
    // MATS runs them itself before it takes over a change, on slow computers too and while the team is at work.
    testTimeout: 60_000,
    // Without this vitest looks for a PostCSS setup in every folder above this one.
    css: false,
  },
});
