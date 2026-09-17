import { defineConfig } from '@playwright/test';

// E2E tests launch the built Electron app (`npm run test:e2e` builds first via `pretest:e2e`).
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: /.*\.spec\.ts$/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  // Keep Playwright's own artifacts in a subdir: it wipes outputDir on every run, and tests
  // write named screenshots (e.g. test-results/smoke.png) next to it.
  outputDir: 'test-results/playwright',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
