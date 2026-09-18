import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// fileURLToPath, not new URL(...).pathname: the pathname is percent-encoded, so a checkout under a path with a space would
// resolve to a directory that does not exist (scripts/check-privacy.mjs makes the same point).
const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('../shared/src', import.meta.url)),
      '@protocol': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    root: here,
    include: ['tests/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
  },
});
