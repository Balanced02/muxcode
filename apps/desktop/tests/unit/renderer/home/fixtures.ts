// Shared setup for renderer-home component tests: seed the stores from the placeholder mock data (mock/data.ts) and stub the
// browser APIs Radix needs under jsdom. The components talk to lib/api's own mock instance; tests spy on its methods.
import { vi } from 'vitest';
import type { AppInfo } from '@shared/models';
import { createMockContext, type MockContext } from '../../../../src/renderer/src/mock/context';
import type { MockScenario } from '../../../../src/renderer/src/mock/data';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';

export function stubDom(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  class FakeResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  if (!window.requestAnimationFrame) vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
}

const initial = {
  app: useAppStore.getState(),
  accounts: useAccountsStore.getState(),
  usage: useUsageStore.getState(),
  projects: useProjectsStore.getState(),
  ui: useUiStore.getState(),
};

/** Fill the foundation stores with a mock scenario. Returns the context the data came from. */
export function seedStores(scenario: MockScenario = 'default'): MockContext {
  const ctx = createMockContext({ scenario });
  const { data } = ctx;
  const appInfo: AppInfo = {
    name: 'MuxCode', version: '0.1.0-test', platform: 'darwin', home: ctx.home, userDataDir: `${ctx.home}/Library/Application Support/MuxCode`,
    binary: data.binary, settings: data.settings, git: data.git, ...(data.grokBinary ? { grokBinary: data.grokBinary } : {}),
  };
  useAppStore.setState({ ...initial.app, status: 'ready', appInfo, settings: data.settings, notices: [] }, true);
  useAccountsStore.setState({ ...initial.accounts, accounts: structuredClone(data.accounts), status: 'ready', refreshing: {}, loginAttempts: {} }, true);
  useUsageStore.setState({ ...initial.usage, states: Object.fromEntries(data.usage.map((u) => [u.accountId, structuredClone(u)])), status: 'ready' }, true);
  useProjectsStore.setState(
    {
      ...initial.projects,
      projects: structuredClone(data.projects),
      summaries: structuredClone(ctx.summaries()),
      recentRepos: structuredClone(data.recentRepos),
      activity: structuredClone(data.activity),
      status: { projects: 'ready', summaries: 'ready', recentRepos: 'ready', activity: 'ready' },
      errors: {},
      selectedProjectId: undefined,
      selectedConversationId: undefined,
    },
    true,
  );
  useUiStore.setState({ ...initial.ui, route: { name: 'home' }, newSession: null, newWorkspaceOpen: false, switcher: null, signIn: null, searchFocusRequest: 0 }, true);
  return ctx;
}

export const tick = () => new Promise<void>((r) => setTimeout(r, 0));
