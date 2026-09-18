// The mapping Metro uses to resolve `@shared/*` and `@protocol/*`.
//
// Metro's config is only loadable inside a Metro run, so the mapping lives in metro.aliases.cjs and is asserted here. This is
// the half of "the phone resolves the workspace packages" that the vitest run cannot otherwise prove: vitest has its own
// aliases, and two configs that agree by coincidence stop agreeing eventually.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const aliases = require('../metro.aliases.cjs') as typeof import('../metro.aliases.cjs');

const { WORKSPACE_ALIASES, WORKSPACE_ROOT, isSingleton, packageOf, resolveWorkspaceAlias } = aliases;

describe('workspace aliases', () => {
  it('points at the package sources that actually exist', () => {
    expect(WORKSPACE_ALIASES['@shared']).toBe(path.join(WORKSPACE_ROOT, 'packages', 'shared', 'src'));
    expect(WORKSPACE_ALIASES['@protocol']).toBe(path.join(WORKSPACE_ROOT, 'packages', 'protocol', 'src'));
    expect(existsSync(path.join(WORKSPACE_ALIASES['@shared']!, 'chat.ts'))).toBe(true);
    expect(existsSync(path.join(WORKSPACE_ALIASES['@protocol']!, 'frames.ts'))).toBe(true);
  });

  it('maps a subpath to a file under the package source', () => {
    expect(resolveWorkspaceAlias('@shared/transcript/items')).toBe(
      path.join(WORKSPACE_ROOT, 'packages', 'shared', 'src', 'transcript', 'items'),
    );
    expect(resolveWorkspaceAlias('@protocol/crypto')).toBe(
      path.join(WORKSPACE_ROOT, 'packages', 'protocol', 'src', 'crypto'),
    );
  });

  it('matches whole segments only, so a real scoped package is left alone', () => {
    expect(resolveWorkspaceAlias('@sharedthing/x')).toBeUndefined();
    expect(resolveWorkspaceAlias('@protocolbuffers/y')).toBeUndefined();
    expect(resolveWorkspaceAlias('./relative')).toBeUndefined();
    expect(resolveWorkspaceAlias('react-native')).toBeUndefined();
  });

  it('splits a specifier into its package', () => {
    expect(packageOf('react-native/Libraries/Text/Text')).toBe('react-native');
    expect(packageOf('@shopify/flash-list/dist/x')).toBe('@shopify/flash-list');
    expect(packageOf('./local')).toBeUndefined();
    expect(packageOf('')).toBeUndefined();
  });

  it('knows which packages must not be duplicated', () => {
    // npm nests Expo's React under apps/mobile because apps/desktop holds the root copy; without this, react-native would
    // resolve the desktop's React next to itself and the bundle would carry two.
    expect(isSingleton('react')).toBe(true);
    expect(isSingleton('react/jsx-runtime')).toBe(true);
    expect(isSingleton('react-native')).toBe(true);
    expect(isSingleton('react-native-screens')).toBe(false);
    expect(isSingleton('zustand')).toBe(false);
  });
});
