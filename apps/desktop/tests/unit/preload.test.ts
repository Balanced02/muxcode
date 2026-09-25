// src/preload/index.ts (ARCHITECTURE §4): window.mux is built generically from IPC_CHANNELS, plus the preload-local members.
// Electron is mocked, so this runs in plain node and proves every channel (including the v2 ones) reaches ipcRenderer.invoke.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EVENT_CHANNEL, IPC_CHANNELS, splitChannel } from '@shared/ipc';
import type { MuxApi, MuxEvent } from '@shared/ipc';

const electron = vi.hoisted(() => {
  const exposed: Record<string, unknown> = {};
  const listeners = new Map<string, Set<(...a: unknown[]) => void>>();
  return {
    exposed,
    listeners,
    invoke: vi.fn(async (channel: string, ...args: unknown[]) => ({ channel, args })),
    getPathForFile: vi.fn((file: { name?: string }) => {
      if (file.name === 'throws') throw new Error('not a real File');
      return `/Users/alex/Projects/${file.name}`;
    }),
  };
});

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, value: unknown) => { electron.exposed[key] = value; } },
  ipcRenderer: {
    invoke: electron.invoke,
    on: (channel: string, fn: (...a: unknown[]) => void) => {
      const set = electron.listeners.get(channel) ?? new Set();
      set.add(fn);
      electron.listeners.set(channel, set);
    },
    removeListener: (channel: string, fn: (...a: unknown[]) => void) => { electron.listeners.get(channel)?.delete(fn); },
  },
  webUtils: { getPathForFile: electron.getPathForFile },
}));

let mux: MuxApi;

beforeAll(async () => {
  await import('../../src/preload/index');
  mux = electron.exposed.mux as MuxApi;
});

describe('preload window.mux', () => {
  it('exposes exactly the IPC_CHANNELS groups/methods plus onEvent and pathForFile', () => {
    expect(Object.keys(electron.exposed)).toEqual(['mux']);
    const expected: Record<string, string[]> = {};
    for (const c of IPC_CHANNELS) {
      const { group, method } = splitChannel(c);
      (expected[group] ??= []).push(method);
    }
    const actual = mux as unknown as Record<string, unknown>;
    expect(Object.keys(actual).sort()).toEqual([...Object.keys(expected), 'onEvent', 'pathForFile'].sort());
    for (const [group, methods] of Object.entries(expected)) {
      expect(Object.keys(actual[group] as object).sort()).toEqual([...methods].sort());
    }
    // v2 channels are present (spot check of every new group/method)
    for (const c of ['accounts:setDefault', 'accounts:previewShellAlias', 'accounts:installShellAlias', 'accounts:mcpServers', 'projects:recentRepos',
      'projects:clone', 'projects:summaries', 'conversations:handoffPreview', 'conversations:regenerateHandoffSummary', 'conversations:tasks',
      'git:status', 'git:diff', 'git:commit', 'git:branches', 'git:removeWorktree', 'git:watch', 'git:unwatch', 'files:list', 'files:read',
      'files:search', 'activity:list', 'conversations:setBrowserProfile', 'browser:chrome', 'browser:profiles', 'browser:statuses',
      'browser:createProfile', 'browser:updateProfile', 'browser:removeProfile', 'browser:openProfile', 'browser:stopProfile',
      'conversations:watchAgents', 'conversations:unwatchAgents'] as const) {
      expect(IPC_CHANNELS).toContain(c);
    }
  });

  it('forwards every method to ipcRenderer.invoke with its channel and all arguments', async () => {
    for (const channel of IPC_CHANNELS) {
      const { group, method } = splitChannel(channel);
      const fn = (mux as unknown as Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>>)[group]![method]!;
      const args = [`${channel}-arg`, { nested: [1, 2] }, undefined];
      await expect(fn(...args)).resolves.toEqual({ channel, args });
    }
    expect(electron.invoke).toHaveBeenCalledTimes(IPC_CHANNELS.length);
    await mux.conversations.continueOn('conv-1', 'acc-claude', { mode: 'summary', acknowledgeCrossOrg: true });
    expect(electron.invoke).toHaveBeenLastCalledWith('conversations:continueOn', 'conv-1', 'acc-claude', { mode: 'summary', acknowledgeCrossOrg: true });
    // the agent browser group (§5.19) is a group like the others
    expect(Object.keys(mux.browser).sort()).toEqual([
      'activities', 'answer', 'chrome', 'clipboard', 'closeTab', 'createProfile', 'input', 'navigate', 'openProfile', 'openTab', 'profiles',
      'removeProfile', 'selectTab', 'setFollow', 'setViewport', 'setWindowVisible', 'statuses', 'stopProfile', 'unwatch', 'updateProfile', 'watch',
    ]);
    // §5.19a the in-app browser: the owner's input goes through like any other call, arguments untouched
    const down = { kind: 'mouse', type: 'down', x: 12.5, y: 40, button: 'left', buttons: 1, clickCount: 2, modifiers: 4 } as const;
    await mux.browser.input('conv-1', 'target-1', down);
    expect(electron.invoke).toHaveBeenLastCalledWith('browser:input', 'conv-1', 'target-1', down);
    await mux.browser.setViewport('conv-1', 'surface-1', null);
    expect(electron.invoke).toHaveBeenLastCalledWith('browser:setViewport', 'conv-1', 'surface-1', null);
    await mux.browser.createProfile({ name: 'Harbor tools', showWindow: false });
    expect(electron.invoke).toHaveBeenLastCalledWith('browser:createProfile', { name: 'Harbor tools', showWindow: false });
    await mux.browser.setWindowVisible('profile-1', false);
    expect(electron.invoke).toHaveBeenLastCalledWith('browser:setWindowVisible', 'profile-1', false);
    await mux.conversations.setBrowserProfile('conv-1', null);
    expect(electron.invoke).toHaveBeenLastCalledWith('conversations:setBrowserProfile', 'conv-1', null);
  });

  it('subscribes to EVENT_CHANNEL and unsubscribes exactly its own listener', () => {
    const got: MuxEvent[] = [];
    const other: MuxEvent[] = [];
    const off = mux.onEvent((e) => got.push(e));
    const offOther = mux.onEvent((e) => other.push(e));
    const fire = (e: MuxEvent) => { for (const l of [...(electron.listeners.get(EVENT_CHANNEL) ?? [])]) l({ sender: null }, e); };
    const e1: MuxEvent = { type: 'git.changed', cwd: '/Users/alex/Projects/harbor' };
    fire(e1);
    off();
    off();                                                   // idempotent
    const e2: MuxEvent = { type: 'summaries.changed', summaries: [] };
    fire(e2);
    expect(got).toEqual([e1]);
    expect(other).toEqual([e1, e2]);
    offOther();
    expect(electron.listeners.get(EVENT_CHANNEL)?.size).toBe(0);
  });

  it('pathForFile returns webUtils.getPathForFile, or "" when it throws', () => {
    expect(mux.pathForFile({ name: 'harbor' } as unknown as File)).toBe('/Users/alex/Projects/harbor');
    expect(mux.pathForFile({ name: 'throws' } as unknown as File)).toBe('');
  });
});
