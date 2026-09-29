import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// `npm run bench:terminal`: the benchmarks under tests/bench, never part of `npm test` (vitest.config.ts includes tests/unit and
// tests/integration only). One file at a time, in a forked process with the GC exposed, so a memory reading is after a real collection.
export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, '../../packages/shared/src'),
      '@protocol': resolve(__dirname, '../../packages/protocol/src'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/bench/**/*.bench.test.ts'],
    pool: 'forks',
    execArgv: ['--expose-gc'],
    fileParallelism: false,
    testTimeout: 600_000,
    setupFiles: ['tests/setup/scrubEnv.ts'],
  },
});
