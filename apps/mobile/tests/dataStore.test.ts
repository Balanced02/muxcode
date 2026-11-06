// The fold between the connection and the screens: the cold sync, the load buffer, a resync, and what survives going offline.
//
// The feed is a fake — no socket, no keys, no React Native — because everything worth asserting here is ordering.

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MuxHandlers } from '@protocol/channels';
import { noCaps } from '@protocol/policy';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';

import { createSessionStore, OPEN_LIMIT, type SessionFeed, type SessionSignal } from '@mobile/session/dataStore';
import type { RemoteStatus } from '@mobile/session/remote';

import { CLAUDE_WORK, HARBOR, assistant, conversation, live, resetIds, summary, user } from './fixtures';

beforeEach(resetIds);

const CONNECTED: RemoteStatus = { phase: 'connected', title: 'Connected', tone: 'live', retrying: false };

function harness(o: { open?: (id: string) => Promise<unknown> } = {}) {
  const signals: ((signal: SessionSignal) => void)[] = [];
  const conv = conversation('c1', 'Carer home layout pass', HARBOR.id);
  const opened = {
    conversation: conv,
    live: live('c1'),
    items: [user('Fix the sync')] as ChatItem[],
    earlier: { count: 312, messages: 40, taskItems: [] },
  };
  const calls: string[] = [];
  const api = {
    accounts: { list: vi.fn(async () => [CLAUDE_WORK]) },
    usage: { getAll: vi.fn(async () => []) },
    projects: { list: vi.fn(async () => [HARBOR]), summaries: vi.fn(async () => [summary({ conversation: conv })]) },
    // Part of the cold sync since phase 5: `settings.allowBypassPermissions` is the second of bypass's two gates, so the
    // phone has to read it to grey that control with the right sentence (src/session/controls.ts).
    app: { getInfo: vi.fn(async () => ({ settings: { allowBypassPermissions: false } })) },
    conversations: {
      open: vi.fn(async (id: string, opts?: { limit?: number }) => {
        calls.push(`open:${id}:${opts?.limit}`);
        return o.open ? await o.open(id) : opened;
      }),
      loadEarlier: vi.fn(async () => ({ items: [assistant('older')] as ChatItem[] })),
    },
  } as unknown as MuxHandlers;

  let status = CONNECTED;
  const focus: (string | null)[] = [];
  const feed: SessionFeed = {
    onSignal(listener) {
      signals.push(listener);
      return () => {
        const at = signals.indexOf(listener);
        if (at >= 0) signals.splice(at, 1);
      };
    },
    status: () => status,
    onStatusChange: () => () => {},
    api: () => api,
    access: () => ({ caps: noCaps() }),
    focus: (id) => focus.push(id),
    now: () => 5_000,
  };

  const store = createSessionStore(feed);
  const unsubscribe = store.subscribe(() => {});
  const send = (signal: SessionSignal) => {
    for (const listener of [...signals]) listener(signal);
  };
  return { store, send, api, focus, calls, opened, conv, unsubscribe, setStatus: (s: RemoteStatus) => (status = s) };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('the cold sync', () => {
  it('pipelines the four calls a read-only phone needs and stamps when it finished', async () => {
    const h = harness();
    h.send({ type: 'welcome' });
    await flush();
    const catalogue = h.store.catalogue();
    expect(catalogue.projects).toEqual([HARBOR]);
    expect(catalogue.accounts).toEqual([CLAUDE_WORK]);
    expect(catalogue.summaries).toHaveLength(1);
    expect(catalogue.syncedAt).toBe(5_000);
    expect(catalogue.grokSessions).toBe(false);   // app.getInfo carries no grokBinary: the Mac runs no Grok sessions
    expect(catalogue.copilotSessions).toBe(false);
    expect(catalogue.codexSessions).toBe(false);
  });

  it('reads whether the Mac runs Grok and Copilot sessions from app.getInfo, and keeps each when that call fails', async () => {
    const h = harness();
    (h.api.app.getInfo as unknown as { mockResolvedValue(v: unknown): void })
      .mockResolvedValue({ settings: {}, grokBinary: { path: '/opt/grok-native', version: '1.0.77', source: 'system' } });
    h.send({ type: 'welcome' });
    await flush();
    expect(h.store.catalogue().grokSessions).toBe(true);
    expect(h.store.catalogue().copilotSessions).toBe(false);   // a grok binary does not invent a copilot one
    (h.api.app.getInfo as unknown as { mockResolvedValue(v: unknown): void })
      .mockResolvedValue({ settings: {}, copilotBinary: { path: '', source: 'missing' } });
    await h.store.refresh();
    expect(h.store.catalogue().grokSessions).toBe(false);
    expect(h.store.catalogue().copilotSessions).toBe(true);   // path: '' was resolved and not found; sessions stay on
    (h.api.app.getInfo as unknown as { mockRejectedValue(e: unknown): void }).mockRejectedValue(new Error('nope'));
    await h.store.refresh();
    expect(h.store.catalogue().grokSessions).toBe(false);
    expect(h.store.catalogue().copilotSessions).toBe(true);
  });

  it('reads whether the Mac runs Codex sessions from app.getInfo, and keeps it when that call fails', async () => {
    const h = harness();
    (h.api.app.getInfo as unknown as { mockResolvedValue(v: unknown): void })
      .mockResolvedValue({ settings: {}, codexBinary: { path: '', source: 'missing' } });
    h.send({ type: 'welcome' });
    await flush();
    expect(h.store.catalogue().codexSessions).toBe(true);   // path: '' was resolved and not found; sessions stay on
    expect(h.store.catalogue().copilotSessions).toBe(false);
    (h.api.app.getInfo as unknown as { mockRejectedValue(e: unknown): void }).mockRejectedValue(new Error('nope'));
    await h.store.refresh();
    expect(h.store.catalogue().codexSessions).toBe(true);
  });

  it('keeps what it already had when one call fails, and does not claim a sync that did not happen', async () => {
    const h = harness();
    (h.api.projects.summaries as unknown as { mockRejectedValue(e: unknown): void }).mockRejectedValue(new Error('nope'));
    h.send({ type: 'welcome' });
    await flush();
    expect(h.store.catalogue().accounts).toEqual([CLAUDE_WORK]);
    expect(h.store.catalogue().syncedAt).toBeUndefined();
  });
});

describe('watching a conversation', () => {
  it('focuses it, opens it at the contract’s page size, and releases the focus on the way out', async () => {
    const h = harness();
    const release = h.store.watch('c1');
    await flush();
    expect(h.focus).toEqual(['c1']);
    expect(h.calls).toEqual([`open:c1:${OPEN_LIMIT}`]);
    const view = h.store.conversation('c1');
    expect(view.items).toHaveLength(1);
    expect(view.conversation).toBe(h.conv);
    expect(view.earlier?.count).toBe(312);
    release();
    expect(h.focus).toEqual(['c1', null]);
  });

  it('returns the same view object until something in it changes, so a subscriber settles', async () => {
    const h = harness();
    h.store.watch('c1');
    await flush();
    const first = h.store.conversation('c1');
    expect(h.store.conversation('c1')).toBe(first);
    h.send({ type: 'items', conversationId: 'c1', update: { items: [assistant('Working…')] } });
    expect(h.store.conversation('c1')).not.toBe(first);
  });

  it('buffers items that arrive before the snapshot, then replays them onto it', async () => {
    let resolveOpen: (v: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (resolveOpen = resolve));
    const conv = conversation('c1', 'x');
    const snapshot = { conversation: conv, live: live('c1'), items: [user('Fix the sync')] as ChatItem[] };
    const h = harness({ open: () => pending as Promise<unknown> });

    h.store.watch('c1');
    await flush();
    // The `sub` frame is already out, so the Mac streams before `open` resolves (docs/REMOTE.md §2.3).
    const streamed = assistant('Working on it');
    h.send({ type: 'items', conversationId: 'c1', update: { items: [streamed] } });
    expect(h.store.conversation('c1').items).toHaveLength(0);

    resolveOpen(snapshot);
    await flush();
    expect(h.store.conversation('c1').items.map((i) => i.id)).toEqual([snapshot.items[0]!.id, streamed.id]);
  });

  it('re-opens on a resync rather than patching what it holds', async () => {
    const h = harness();
    h.store.watch('c1');
    await flush();
    h.send({ type: 'resync', conversationId: 'c1' });
    await flush();
    expect(h.calls).toEqual([`open:c1:${OPEN_LIMIT}`, `open:c1:${OPEN_LIMIT}`]);
  });

  it('tracks live state and the conversation record from events', async () => {
    const h = harness();
    h.store.watch('c1');
    await flush();
    const state = live('c1', { phase: 'running' });
    h.send({ type: 'event', event: { type: 'session.state', state } as MuxEvent });
    expect(h.store.conversation('c1').live).toBe(state);
  });

  it('ignores an event for a conversation nobody is watching', async () => {
    const h = harness();
    h.send({ type: 'items', conversationId: 'c-other', update: { items: [assistant('x')] } });
    expect(h.store.conversation('c-other').items).toHaveLength(0);
  });

  it('loads the page before the window and puts it in front', async () => {
    const h = harness();
    h.store.watch('c1');
    await flush();
    const before = h.store.conversation('c1').items[0]!.id;
    await h.store.loadEarlier('c1');
    const items = h.store.conversation('c1').items;
    expect(items).toHaveLength(2);
    expect(items[1]!.id).toBe(before);
    expect(h.store.conversation('c1').earlier).toBeUndefined();
  });
});

describe('going offline', () => {
  it('keeps the catalogue, so the screen can say what it had and when', async () => {
    const h = harness();
    h.send({ type: 'welcome' });
    await flush();
    h.send({ type: 'closed' });
    expect(h.store.catalogue().summaries).toHaveLength(1);
    expect(h.store.catalogue().syncedAt).toBe(5_000);
  });

  it('clears a load that will never finish, so nothing spins for ever', async () => {
    const h = harness({ open: () => new Promise(() => {}) });
    h.store.watch('c1');
    await flush();
    expect(h.store.conversation('c1').loading).toBe(true);
    h.send({ type: 'closed' });
    expect(h.store.conversation('c1').loading).toBe(false);
  });
});

describe('events that change the catalogue', () => {
  it('follows summaries, projects, accounts and usage', async () => {
    const h = harness();
    const next = [summary({ conversation: conversation('c9', 'New') })];
    h.send({ type: 'event', event: { type: 'summaries.changed', summaries: next } as MuxEvent });
    expect(h.store.catalogue().summaries).toBe(next);
    h.send({ type: 'event', event: { type: 'projects.changed', projects: [HARBOR] } as MuxEvent });
    expect(h.store.catalogue().projects).toEqual([HARBOR]);
  });

  it('ignores an event this phase has no screen for', () => {
    const h = harness();
    expect(() => h.send({ type: 'event', event: { type: 'terminal.data', terminalId: 't', data: 'x' } as MuxEvent })).not.toThrow();
  });
});

describe('blobs', () => {
  it('says plainly when this build cannot fetch one, so an image row does not spin for ever', () => {
    const h = harness();
    expect(h.store.requestBlob('muxblob://' + 'a'.repeat(64))).toBe(false);
    expect(h.store.blob('muxblob://' + 'a'.repeat(64))).toBeUndefined();
  });
});

describe('the feed subscription', () => {
  it('outlives the last React listener, so navigating away twice does not deafen the store', async () => {
    const h = harness();
    h.unsubscribe();
    h.send({ type: 'event', event: { type: 'projects.changed', projects: [HARBOR] } as MuxEvent });
    expect(h.store.catalogue().projects).toEqual([HARBOR]);
  });
});

describe('a session\'s agents', () => {
  it('follows them through the store: sub.agents, the seed, the live events, and a dropped link', async () => {
    const signals: ((signal: SessionSignal) => void)[] = [];
    const agentsSubs: string[][] = [];
    const activity = [{ agentId: 'wfa-1', state: 'tool', recent: [], updatedAt: 4_000 }];
    const api = {
      // The welcome below runs the cold sync as ever; it finds nothing, which is not what this test is about.
      accounts: { list: vi.fn(async () => []) },
      usage: { getAll: vi.fn(async () => []) },
      projects: { list: vi.fn(async () => []), summaries: vi.fn(async () => []) },
      app: { getInfo: vi.fn(async () => ({ settings: {} })) },
      conversations: {
        backgroundTasks: vi.fn(async () => [{ id: 'wf', kind: 'workflow', status: 'running', background: true, source: 'live', title: 'Verify the release' }]),
        watchAgents: vi.fn(async () => activity),
        unwatchAgents: vi.fn(async () => {}),
      },
    } as unknown as MuxHandlers;
    const store = createSessionStore({
      onSignal(listener) {
        signals.push(listener);
        return () => {};
      },
      status: () => CONNECTED,
      onStatusChange: () => () => {},
      api: () => api,
      access: () => ({ caps: noCaps() }),
      focus: () => {},
      agents: (ids) => agentsSubs.push(ids),
    });
    const send = (signal: SessionSignal) => signals.forEach((l) => l(signal));

    const release = store.watchAgents('c1');
    await flush();
    expect(agentsSubs).toEqual([['c1']]);
    expect(store.agents('c1')).toMatchObject({ live: true, activity });
    expect(store.agents('c1').tasks).toHaveLength(1);

    const next = [{ ...activity[0], updatedAt: 5_000 }];
    send({ type: 'event', event: { type: 'session.agentActivity', conversationId: 'c1', agents: next } as unknown as MuxEvent });
    expect(store.agents('c1').activity).toEqual(next);

    send({ type: 'closed' });
    expect(store.agents('c1').live).toBe(false);
    send({ type: 'welcome' });
    await flush();
    expect(store.agents('c1').live).toBe(true);

    release();
    await flush();
    expect(agentsSubs.at(-1)).toEqual([]);
    expect(api.conversations.unwatchAgents).toHaveBeenCalled();
  });

  it('follows the task list alone for the session screen: one backgroundTasks, the session.background events, no watch', async () => {
    const signals: ((signal: SessionSignal) => void)[] = [];
    const agentsSubs: string[][] = [];
    const shell = { id: 'bdevsrv01', kind: 'shell', wireType: 'local_bash', status: 'running', background: true, source: 'live', title: 'Start the dev server' };
    const api = {
      accounts: { list: vi.fn(async () => []) },
      usage: { getAll: vi.fn(async () => []) },
      projects: { list: vi.fn(async () => []), summaries: vi.fn(async () => []) },
      app: { getInfo: vi.fn(async () => ({ settings: {} })) },
      conversations: { backgroundTasks: vi.fn(async () => [shell]), watchAgents: vi.fn(async () => []), unwatchAgents: vi.fn(async () => {}) },
    } as unknown as MuxHandlers;
    const store = createSessionStore({
      onSignal(listener) {
        signals.push(listener);
        return () => {};
      },
      status: () => CONNECTED,
      onStatusChange: () => () => {},
      api: () => api,
      access: () => ({ caps: noCaps() }),
      focus: () => {},
      agents: (ids) => agentsSubs.push(ids),
    });
    const send = (signal: SessionSignal) => signals.forEach((l) => l(signal));
    const release = store.followBackground('c1');
    await flush();
    expect(store.agents('c1').tasks).toEqual([shell]);
    send({ type: 'event', event: { type: 'session.background', conversationId: 'c1', tasks: [{ ...shell, status: 'stopped', stopReason: 'time_limit' }] } as unknown as MuxEvent });
    expect(store.agents('c1').tasks?.[0]).toMatchObject({ status: 'stopped', stopReason: 'time_limit' });
    expect(api.conversations.watchAgents).not.toHaveBeenCalled();
    expect(agentsSubs).toEqual([]);
    release();
    expect(store.agents('c1').tasks).toBeUndefined();
  });
});
