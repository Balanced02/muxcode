// Shared setup for the switching tests (account switcher, handoff, palette, mission control): jsdom gaps that Radix and the views
// touch, and loading the placeholder mock backend (lib/api.ts falls back to it without window.mux) into the stores.

import { vi } from 'vitest';
import type { Account, AccountUsageState, Conversation, LiveSessionState, MissionStatus, Project, SessionSummary } from '@shared/models';
import { connectStoreEvents, loadInitialData } from '../../../../src/renderer/src/lib/bootstrap';

export function installDomPolyfills(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (!('ResizeObserver' in globalThis)) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function scrollIntoView() {};
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};
  }
}

/** Load every store from the mock backend and keep them patched by its events. Returns the unsubscribe. */
export async function loadMockStores(): Promise<() => void> {
  const disconnect = connectStoreEvents();
  await loadInitialData();
  return disconnect;
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

export async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) await tick();
}

// ---- small builders (placeholder data only) ------------------------------------------------------------------------

export function account(id: string, alias: string, o: Partial<Account> = {}): Account {
  return {
    id, alias, monogram: alias.slice(0, 2).toUpperCase(), color: '#8C7AE6', configDir: `/Users/alex/.${alias}`, origins: [], appOwned: false,
    identity: { email: `${alias}@example.com` }, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 0, ...o,
  };
}

export function limitedUsage(accountId: string, now: number): AccountUsageState {
  return {
    accountId, probing: false,
    block: { accountId, kind: 'five_hour', scope: 'account', resetsAt: now + 3_600_000, observedAt: now },
  };
}

export function project(id: string, name: string, o: Partial<Project> = {}): Project {
  return { id, name, path: `/Users/alex/Projects/${name.toLowerCase().replace(/\s+/g, '-')}`, addedAt: 0, ...o };
}

export function summary(
  id: string, projectId: string, status: MissionStatus,
  o: { accountId?: string; updatedAt?: number; title?: string; live?: Partial<LiveSessionState>; changes?: SessionSummary['changes']; activity?: SessionSummary['activity']; cwd?: string } = {},
): SessionSummary {
  const conversation: Conversation = {
    id, projectId, title: o.title ?? id, cwd: o.cwd ?? `/Users/alex/Projects/${projectId}`, createdAt: 0, updatedAt: o.updatedAt ?? 0,
    permissionMode: 'default', segments: [], origin: 'app',
  };
  return {
    conversation, status, accountId: o.accountId, changes: o.changes, activity: o.activity,
    live: o.live ? { conversationId: id, phase: 'idle', mode: 'chat', accountId: o.accountId ?? '', permissionMode: 'default', pendingPermissions: [], ...o.live } : undefined,
  };
}
