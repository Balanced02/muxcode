import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Vitest is the repo's runner, and on the phone it runs the *pure* half only: the theme, the alias mapping, the protocol and the
// shared reducer. React Native is deliberately out of these tests — its source is Flow-typed and its modules expect a native
// bridge, so pulling it in would mean a transform pipeline and a mock surface that proves nothing about the device.
//
// If component tests are ever wanted, the runner for them is **jest-expo + @testing-library/react-native** (which expo-router
// already names as an optional peer), added as a second, separate script — not by teaching vitest to render React Native.
//
// fileURLToPath rather than new URL(...).pathname, like packages/protocol: a pathname is percent-encoded and a checkout under a
// path with a space would resolve to a directory that does not exist.
const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('../../packages/shared/src', import.meta.url)),
      '@protocol': fileURLToPath(new URL('../../packages/protocol/src', import.meta.url)),
      '@mobile': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    root: here,
    include: ['tests/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'ios/**', 'android/**', '.expo/**'],
  },
});
