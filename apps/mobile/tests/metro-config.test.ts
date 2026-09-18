// metro.config.js itself, not just the mapping it uses.
//
// Loading the real config is the only way to check the two assumptions it is built on: that Expo's default config still leaves
// `resolver.resolveRequest` free (an SDK bump could take it, and the config throws rather than silently dropping Expo's own
// resolver), and that the hook rewrites both an alias and a singleton's origin. A bundle proves this too, but a bundle takes a
// minute and this takes a millisecond.

import { createRequire } from 'node:module';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(import.meta.dirname, '..');
const workspaceRoot = path.resolve(projectRoot, '..', '..');

interface FakeContext {
  originModulePath: string;
  resolveRequest: (context: FakeContext, moduleName: string, platform: string | null) => unknown;
}

/** Stands in for Metro's own resolver, recording what the hook decided to ask it for. */
function record() {
  const calls: { origin: string; moduleName: string }[] = [];
  const context: FakeContext = {
    originModulePath: path.join(workspaceRoot, 'node_modules', 'react-native', 'index.js'),
    resolveRequest: (ctx, moduleName) => {
      calls.push({ origin: ctx.originModulePath, moduleName });
      return { type: 'sourceFile', filePath: moduleName };
    },
  };
  return { calls, context };
}

/** Only the parts this test reads. Metro's own config type is not exported in a shape that survives `require`. */
interface MetroConfigShape {
  watchFolders: string[];
  resolver: {
    nodeModulesPaths: string[];
    disableHierarchicalLookup: boolean;
    resolveRequest: (context: FakeContext, moduleName: string, platform: string | null) => unknown;
  };
}

describe('metro.config.js', () => {
  const config = require('../metro.config.js') as MetroConfigShape;

  it('watches the workspace packages the phone shares, and not the desktop app', () => {
    expect(config.watchFolders).toEqual([
      path.join(workspaceRoot, 'node_modules'),
      path.join(workspaceRoot, 'packages', 'shared'),
      path.join(workspaceRoot, 'packages', 'protocol'),
    ]);
    expect(config.watchFolders).not.toContain(path.join(workspaceRoot, 'apps', 'desktop'));
  });

  it('looks in the app’s own node_modules before the hoisted root', () => {
    expect(config.resolver.nodeModulesPaths).toEqual([
      path.join(projectRoot, 'node_modules'),
      path.join(workspaceRoot, 'node_modules'),
    ]);
    // npm nests a dependency's own dependencies whenever versions conflict; turning hierarchical lookup off would hide them.
    expect(config.resolver.disableHierarchicalLookup).toBe(false);
  });

  it('rewrites a workspace alias to the package source', () => {
    const { calls, context } = record();
    config.resolver.resolveRequest(context, '@shared/transcript/items', 'ios');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.moduleName).toBe(path.join(workspaceRoot, 'packages', 'shared', 'src', 'transcript', 'items'));
  });

  it('resolves React from the app, whoever asked for it', () => {
    const { calls, context } = record();
    // react-native, hoisted to the workspace root, importing React: without the hook this finds the root copy — which is the
    // desktop's React, a different version, and a second copy in the bundle.
    config.resolver.resolveRequest(context, 'react', 'ios');
    expect(calls[0]!.origin.startsWith(projectRoot)).toBe(true);
  });

  it('leaves everything else to Metro, with the original origin', () => {
    const { calls, context } = record();
    config.resolver.resolveRequest(context, 'zustand', 'ios');
    expect(calls[0]).toEqual({ origin: context.originModulePath, moduleName: 'zustand' });
  });
});
