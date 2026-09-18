import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import { rendererAlias, rendererPlugins, rendererRoot } from './vite.renderer.config';

// @shared and @protocol are the two pure-TS workspaces (packages/shared, packages/protocol). Main, preload and the renderer
// all resolve them from source, so there is no build step between a workspace edit and the app.
const sharedAlias = {
  '@shared': resolve(__dirname, '../../packages/shared/src'),
  '@protocol': resolve(__dirname, '../../packages/protocol/src'),
};

export default defineConfig({
  main: {
    resolve: { alias: sharedAlias },
    build: {
      // package.json "dependencies" (node-pty, the agent SDK) are externalized by default in electron-vite 5.
      // node-pty is native and must never be bundled; listed explicitly so moving it to devDependencies can't
      // silently break the build.
      externalizeDeps: { include: ['node-pty'] },
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    resolve: { alias: sharedAlias },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
  },
  renderer: {
    root: rendererRoot,
    resolve: { alias: rendererAlias },
    plugins: rendererPlugins(),
    build: {
      rollupOptions: {
        input: { index: resolve(rendererRoot, 'index.html') },
      },
    },
  },
});
