import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const live = process.env.MUXCODE_LIVE === '1';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, '../../packages/shared/src'),
      '@protocol': resolve(__dirname, '../../packages/protocol/src'),
      '@renderer': resolve(__dirname, 'src/renderer/src'),
    },
  },
  esbuild: { jsx: 'automatic' },
  test: {
    // Default environment is node. Renderer component tests opt in per file with
    // `// @vitest-environment jsdom` at the top.
    environment: 'node',
    include: live
      ? ['tests/live/**/*.test.ts']
      : [
          'tests/unit/**/*.test.ts',
          'tests/unit/**/*.test.tsx',
          'tests/integration/**/*.test.ts',
        ],
    exclude: ['**/node_modules/**', 'out/**', 'dist/**', 'tests/e2e/**', 'tests/fixtures/**'],
    // Live tests are opt-in and may not exist yet.
    passWithNoTests: live,
    testTimeout: live ? 180_000 : 20_000,
    hookTimeout: live ? 180_000 : 20_000,
    // Tests must never inherit a real profile selection (CLAUDE_CONFIG_DIR, CLAUDECODE, ANTHROPIC_*…)
    // from the developer's shell. See docs/ARCHITECTURE.md §0 rule 8.
    setupFiles: ['tests/setup/scrubEnv.ts'],
    // V8 sizes a worker's heap from the machine's memory (about a quarter of it, up to 4 GB). rendererChunks.test.ts builds the whole
    // renderer in its worker and ran out at the ~1.75 GB a 7 GB CI runner gets (SIGABRT); 4 GB is what a larger Mac gets anyway.
    execArgv: ['--max-old-space-size=4096'],
  },
});
