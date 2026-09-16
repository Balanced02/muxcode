// Shared setup for the onboarding tests: jsdom gaps Radix touches, store resets and placeholder builders (placeholder data only).

import { vi } from 'vitest';
import type { Account, ScanCandidate, ScanResult } from '@shared/models';
import type { LoginAttemptInfo } from '@shared/ipc';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { resetNamingPrompts, useSetupStore, useSignInStore } from '../../../../src/renderer/src/state/setupStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';

export function installDomPolyfills(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof window === 'undefined') return;
  if (!('ResizeObserver' in globalThis)) {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function scrollIntoView() {};
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};
  }
}

const initial = {
  accounts: useAccountsStore.getState(),
  app: useAppStore.getState(),
  ui: useUiStore.getState(),
  usage: useUsageStore.getState(),
};

export function resetStores(o: { accounts?: Account[] } = {}): void {
  useSetupStore.getState().reset();
  useSignInStore.getState().reset();
  resetNamingPrompts();
  try {
    window.sessionStorage.clear();
  } catch {
    /* node environment */
  }
  useAccountsStore.setState({ ...initial.accounts, accounts: o.accounts ?? [], status: 'ready', loginAttempts: {}, refreshing: {} }, true);
  useUsageStore.setState({ ...initial.usage, states: {} }, true);
  useUiStore.setState({ ...initial.ui, route: { name: 'onboarding' }, signIn: null, paletteOpen: false }, true);
  useAppStore.setState({ ...initial.app, status: 'ready', notices: [] }, true);
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

export const flags = (o: Partial<Account['flags']> = {}): Account['flags'] => ({
  plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true, ...o,
});

export function candidate(key: string, alias: string, o: Partial<ScanCandidate> = {}): ScanCandidate {
  const configDir = key === '<default>' ? null : key;
  return {
    key, configDir, origins: configDir === null ? [{ kind: 'default' }] : [{ kind: 'discoveredDir' }], exists: true,
    keychainService: 'Claude Code-credentials', identity: { email: `${alias}@example.com` }, proposedAlias: alias, kind: 'personal',
    status: 'ready', flags: flags(), sessionCount: 0, warnings: [], ...o,
  };
}

export function scanResult(candidates: ScanCandidate[], o: Partial<ScanResult> = {}): ScanResult {
  return {
    candidates, orphanKeychainServices: [], scannedAt: 0,
    binary: { path: '/Applications/MuxCode.app/Contents/Resources/claude', version: '2.1.273', source: 'bundled' },
    git: { installed: true, version: '2.50.1', userName: 'Alex Example', userEmail: 'alex@example.com' },
    recentRepos: [{ path: '/Users/alex/Projects/harbor', name: 'harbor' }], reposRoot: '/Users/alex/Projects', ...o,
  };
}

export function account(id: string, alias: string, o: Partial<Account> = {}): Account {
  return {
    id, alias, monogram: alias.slice(0, 2).toUpperCase(), color: '#8C7AE6', configDir: `/Users/alex/.${alias}`, origins: [], appOwned: false,
    identity: { email: `${alias}@example.com` }, kind: 'personal', status: 'ready', flags: flags(), tierWeight: 1, addedAt: 0, ...o,
  };
}

/** Deliver a login.changed as if main had sent it. */
export function loginEvent(attempt: Partial<LoginAttemptInfo> & Pick<LoginAttemptInfo, 'attemptId' | 'state'>): void {
  emitLocalMuxEvent({ type: 'login.changed', attempt: { configDir: '/Users/alex/.claude-3', ...attempt } });
}
