'use strict';

// The two workspace aliases, and the packages that must not be duplicated, kept apart from metro.config.js so they can be
// unit-tested (tests/metro-aliases.test.ts). Metro's config is only loadable inside a Metro run; this file is plain CommonJS,
// so the mapping the bundler uses is the mapping the test asserts rather than a second copy of it.
//
// CommonJS on purpose: Metro loads metro.config.js with `require`, and neither the repo root nor this package sets
// `"type": "module"`.

const path = require('node:path');

/** The monorepo root: apps/mobile -> apps -> <root>. */
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

/**
 * `@shared/*` and `@protocol/*`, resolving to the packages' TypeScript sources exactly as they do for the desktop
 * (apps/desktop/tsconfig.web.json, apps/desktop/vitest.config.ts, apps/desktop/tools/ts-aliases.mjs). Metro transpiles the .ts it
 * finds there with babel-preset-expo, so the phone runs the same files the Electron renderer bundles — which is the point of
 * docs/REMOTE.md §7: no second implementation of the transcript, the frames or the policy.
 *
 * Deliberately *not* the packages' own `exports` maps (`@muxcode/shared/chat`): the repo writes `@shared/chat` everywhere, and a
 * file that compiles under one spelling and not the other is exactly the divergence the aliases exist to prevent.
 */
const WORKSPACE_ALIASES = Object.freeze({
  '@shared': path.join(WORKSPACE_ROOT, 'packages', 'shared', 'src'),
  '@protocol': path.join(WORKSPACE_ROOT, 'packages', 'protocol', 'src'),
});

/**
 * Packages that must appear exactly once in the bundle.
 *
 * npm hoists one version of a package to the root of a workspace tree and nests the others. The desktop app pins React 19.3 and
 * Expo SDK 57 pins 19.2.3, so React 19.3 wins the root and 19.2.3 lands in apps/mobile/node_modules. Metro's ordinary
 * hierarchical lookup then resolves React differently depending on who imported it — `app/` finds the nested 19.2.3, while
 * react-native (hoisted to the root) finds 19.3 next to itself — and two copies of React in one bundle is the "invalid hook call"
 * crash, at runtime, on a device. Resolving these from the app's own directory whoever asked keeps it to one copy.
 */
const SINGLETON_PACKAGES = Object.freeze(['react', 'react-native']);

/** Neither a relative nor an absolute specifier is ever a package or an alias. */
function isBare(moduleName) {
  return typeof moduleName === 'string' && moduleName !== '' && !moduleName.startsWith('.') && !path.isAbsolute(moduleName);
}

/**
 * The package part of an import specifier: `react-native/Libraries/x` -> `react-native`, `@scope/pkg/sub` -> `@scope/pkg`.
 * Returns undefined for a relative or absolute path, which is never a package.
 */
function packageOf(moduleName) {
  if (!isBare(moduleName)) return undefined;
  const parts = moduleName.split('/');
  return moduleName.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * `@shared/chat` -> `<root>/packages/shared/src/chat`, and undefined for anything that is not one of the aliases.
 *
 * Matched on the **first path segment**, not on `packageOf`: `@shared` looks like an npm scope, so `packageOf` would read
 * `@shared/transcript/items` as the package `@shared/transcript` and never match. Whole segments still, so a real scoped
 * package called `@sharedthing/x` is left alone.
 */
function resolveWorkspaceAlias(moduleName, aliases = WORKSPACE_ALIASES) {
  if (!isBare(moduleName)) return undefined;
  const head = moduleName.split('/')[0];
  const base = aliases[head];
  if (base === undefined) return undefined;
  const rest = moduleName.slice(head.length).replace(/^\//, '');
  return rest === '' ? base : path.join(base, rest);
}

/** Whether this import has to come from the app's own node_modules rather than the importer's. */
function isSingleton(moduleName, singletons = SINGLETON_PACKAGES) {
  const pkg = packageOf(moduleName);
  return pkg !== undefined && singletons.includes(pkg);
}

module.exports = {
  WORKSPACE_ROOT,
  WORKSPACE_ALIASES,
  SINGLETON_PACKAGES,
  packageOf,
  resolveWorkspaceAlias,
  isSingleton,
};
