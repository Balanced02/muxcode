// Standalone renderer config: serves/builds the React app in a plain browser against the mock MuxApi
// (docs/ARCHITECTURE.md §6). electron.vite.config.ts reuses the same plugins and aliases.
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import type { PluginOption } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export const rendererRoot = resolve(__dirname, 'src/renderer');

export const rendererAlias: Record<string, string> = {
  '@shared': resolve(__dirname, '../../packages/shared/src'),
  '@protocol': resolve(__dirname, '../../packages/protocol/src'),
  '@renderer': resolve(__dirname, 'src/renderer/src'),
};

/** What `devCsp` changes in the CSP of index.html while serving; exported for the build-output test. */
export function relaxCspForDevServer(html: string): string {
  return html
    .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
    .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* http://localhost:*");
}

/**
 * Dev only: @vitejs/plugin-react injects an inline react-refresh preamble <script>, which the strict CSP in index.html blocks, and the
 * HMR client connects to the dev server over localhost. Relax script-src with 'unsafe-inline' and allow localhost in connect-src while
 * serving; production builds keep the strict policy (connect-src 'self' only: an injected script cannot reach local services such as the
 * CLI's sign-in callback, TF 1.8).
 */
function devCspRelax(): PluginOption {
  return {
    name: 'muxcode:dev-csp-relax',
    apply: 'serve',
    transformIndexHtml: {
      order: 'pre',
      handler: relaxCspForDevServer,
    },
  };
}

export function rendererPlugins(): PluginOption[] {
  return [devCspRelax(), react(), tailwindcss()];
}

/**
 * Vite's dependency cache. Several renderer dev servers can run side by side (one per agent / worktree), so each picks its own
 * dir with VITE_CACHE_DIR (relative to the repo root); default node_modules/.vite-web.
 */
export const rendererCacheDir = resolve(__dirname, process.env.VITE_CACHE_DIR || 'node_modules/.vite-web');

export default defineConfig({
  root: rendererRoot,
  base: './',
  cacheDir: rendererCacheDir,
  resolve: { alias: rendererAlias },
  plugins: rendererPlugins(),
  server: { port: 5174, strictPort: false },
  build: {
    outDir: resolve(__dirname, 'out/renderer-web'),
    emptyOutDir: true,
  },
});
