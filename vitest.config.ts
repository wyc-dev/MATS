import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// The tests must neither read the owner's keys nor change the owner's choices.
const sandbox = mkdtempSync(join(tmpdir(), 'mats-tests-'));

export default defineConfig({
  test: {
    // v2.0.845: Force a SINGLE worker to stop the background node process storm.
    // vitest 2.1 defaults to `pool: 'forks'` with maxWorkers = CPU core count,
    // which spawns 8+ node processes on modern machines. Locking maxWorkers and
    // minWorkers to 1 keeps a single vitest node process.
    env: { MATS_ENV_FILE: join(sandbox, '.env'), MATS_DATA_DIR: join(sandbox, 'data') },
    pool: 'threads',
    maxWorkers: 1,
    minWorkers: 1,
    // This is a pure TypeScript backend — no CSS. Disabling CSS processing
    // stops vitest from resolving a PostCSS config, which would walk UP the
    // directory tree and try to read a parent package.json outside the sandbox
    // (EPERM: operation not permitted, open '<home>/package.json').
    css: false,
    // Keep tests within the backend workspace.
    root: '.',
    exclude: [
      // vitest 默認 exclude patterns 必須保留（exclude 係 override 唔係 merge——
      // 冇咗 `**/node_modules/**` 會將 zod 自己嘅 tests 掃入 → file-level fail）
      '**/node_modules/**',
      '**/dist/**',
      '**/cypress/**',
      '**/.{idea,git,cache,output,temp}/**',
      '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
      // Legacy node:test file with drifted fixture window assumptions (kept excluded until rewritten)
      'tests/close-decision-calibrator.test.ts',
    ],
  },
});
