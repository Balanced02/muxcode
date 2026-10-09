// Following a session's agents live (src/session/agentWatches.ts; docs/REMOTE.md §2.4, ARCHITECTURE §5.8e). The Mac sends
// `session.agentActivity` to a device only when it both called `conversations.watchAgents` and names the session in `sub.agents`, and
// it counts refs per device. So what matters here is ordering: subscribe before the watch, give every ref back, never leave one
// behind across a reconnect, and never let a late seed overwrite a newer event.

import { describe, expect, it } from 'vitest';

import { createAgentWatches, type AgentsApi } from '@mobile/session/agentWatches';

import { ACTIVITY, TASKS } from './story';

interface Deferred<T> { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function harness(o: { manualSeed?: boolean; failWatch?: string } = {}) {
  const calls: string[] = [];
  const subscriptions: string[][] = [];
  let changes = 0;
  const seeds: Deferred<unknown>[] = [];
  let connected = true;
  const api: AgentsApi = {
    conversations: {
      backgroundTasks: async (id) => {
        calls.push(`tasks:${id}`);
        return TASKS;
      },
      watchAgents: (id) => {
        calls.push(`watch:${id}`);
        if (o.failWatch) return Promise.reject(new Error(o.failWatch));
        if (!o.manualSeed) return Promise.resolve(ACTIVITY);
        const d = deferred<unknown>();
        seeds.push(d);
        return d.promise;
      },
      unwatchAgents: async (id) => {
        calls.push(`unwatch:${id}`);
      },
    },
  };
  const watches = createAgentWatches({
    api: () => (connected ? api : null),
    subscribe: (ids) => {
      calls.push(`sub:[${ids.join(',')}]`);
      subscriptions.push(ids);
    },
    changed: () => {
      changes += 1;
    },
  });
  return { watches, calls, subscriptions, seeds, changes: () => changes, disconnect: () => (connected = false), reconnect: () => (connected = true) };
}

describe('following a session\'s agents', () => {
  it('names the session in sub.agents before it asks for the watch, and seeds the tasks and the activity', async () => {
    const h = harness();
    expect(h.watches.view('conv-carer')).toEqual({ loading: false, live: false });
    h.watches.watch('conv-carer');
    expect(h.calls[0]).toBe('sub:[conv-carer]');
    expect(h.watches.view('conv-carer').loading).toBe(true);
    await flush();
    expect(h.calls).toEqual(['sub:[conv-carer]', 'tasks:conv-carer', 'watch:conv-carer']);
    const view = h.watches.view('conv-carer');
    expect(view).toMatchObject({ loading: false, live: true });
    expect(view.tasks).toHaveLength(1);
    expect(view.activity).toHaveLength(ACTIVITY.length);
    // The same object until something changes, so a screen reading it does not re-render for nothing.
    expect(h.watches.view('conv-carer')).toBe(view);
  });

  it('is reference-counted: a second screen adds nothing, and only the last to leave gives the ref back', async () => {
    const h = harness();
    const first = h.watches.watch('conv-carer');
    const second = h.watches.watch('conv-carer');
    await flush();
    expect(h.calls.filter((c) => c.startsWith('watch:'))).toHaveLength(1);
    first();
    first();                                               // releasing twice is one release
    await flush();
    expect(h.calls).not.toContain('unwatch:conv-carer');
    expect(h.watches.view('conv-carer').live).toBe(true);
    second();
    await flush();
    expect(h.calls.slice(-2)).toEqual(['sub:[]', 'unwatch:conv-carer']);
    expect(h.watches.view('conv-carer')).toMatchObject({ live: false });
    expect(h.watches.view('conv-carer').activity).toBeUndefined();
  });

  it('applies events only for a session it follows, and says when a view changed', async () => {
    const h = harness();
    h.watches.watch('conv-carer');
    await flush();
    const next = [{ ...ACTIVITY[1]!, updatedAt: ACTIVITY[1]!.updatedAt + 1 }];
    expect(h.watches.event({ type: 'session.agentActivity', conversationId: 'conv-carer', agents: next })).toBe(true);
    expect(h.watches.view('conv-carer').activity).toEqual(next);
    expect(h.watches.event({ type: 'session.background', conversationId: 'conv-carer', tasks: [] })).toBe(true);
    expect(h.watches.view('conv-carer').tasks).toEqual([]);
    expect(h.watches.event({ type: 'session.agentActivity', conversationId: 'conv-other', agents: next })).toBe(false);
    expect(h.watches.event({ type: 'session.somethingNew', conversationId: 'conv-carer' })).toBe(false);
    expect(h.watches.event({ type: 'session.agentActivity', conversationId: 42 })).toBe(false);
  });

  it('never lets a seed that was in flight overwrite an event that arrived meanwhile', async () => {
    const h = harness({ manualSeed: true });
    h.watches.watch('conv-carer');
    await flush();
    const fresh = [ACTIVITY[0]!];
    h.watches.event({ type: 'session.agentActivity', conversationId: 'conv-carer', agents: fresh });
    h.seeds[0]!.resolve(ACTIVITY);
    await flush();
    expect(h.watches.view('conv-carer').activity).toEqual(fresh);
    expect(h.watches.view('conv-carer').live).toBe(true);
  });

  it('gives the ref straight back when every screen left while the seed was in flight', async () => {
    const h = harness({ manualSeed: true });
    const release = h.watches.watch('conv-carer');
    await flush();
    release();
    h.seeds[0]!.resolve(ACTIVITY);
    await flush();
    expect(h.calls).toContain('unwatch:conv-carer');
    expect(h.watches.view('conv-carer').live).toBe(false);
  });

  it('a screen that leaves before its call\'s turn came leaves nothing loading and asks for nothing', async () => {
    const h = harness();
    h.watches.watch('conv-carer')();
    await flush();
    expect(h.calls.filter((c) => c.startsWith('watch:'))).toEqual([]);
    expect(h.watches.view('conv-carer')).toMatchObject({ loading: false, live: false });
  });

  it('serialises one session\'s calls, so a screen that comes and goes faster than a round trip leaves no ref behind', async () => {
    const h = harness();
    const a = h.watches.watch('conv-carer');
    a();
    const b = h.watches.watch('conv-carer');
    await flush();
    const order = h.calls.filter((c) => c.startsWith('watch:') || c.startsWith('unwatch:'));
    expect(order).toEqual(['watch:conv-carer', 'unwatch:conv-carer', 'watch:conv-carer']);
    expect(h.watches.view('conv-carer').live).toBe(true);
    b();
  });

  it('a dropped link keeps what it saw but stops being live; the next welcome gives the old ref back and watches afresh', async () => {
    const h = harness();
    h.watches.watch('conv-carer');
    await flush();
    h.watches.closed();
    expect(h.watches.view('conv-carer')).toMatchObject({ live: false, loading: false });
    expect(h.watches.view('conv-carer').activity).toHaveLength(ACTIVITY.length);
    h.calls.length = 0;
    h.watches.welcome();
    await flush();
    expect(h.calls).toEqual(['unwatch:conv-carer', 'tasks:conv-carer', 'watch:conv-carer']);
    expect(h.watches.view('conv-carer').live).toBe(true);
  });

  it('a ref owed while offline is paid on the next welcome, even with no screen left', async () => {
    const h = harness();
    const release = h.watches.watch('conv-carer');
    await flush();
    h.disconnect();
    release();
    await flush();
    expect(h.calls).not.toContain('unwatch:conv-carer');
    h.reconnect();
    h.watches.welcome();
    await flush();
    expect(h.calls.filter((c) => c === 'unwatch:conv-carer')).toHaveLength(1);
    expect(h.calls.filter((c) => c === 'watch:conv-carer')).toHaveLength(1);
  });

  it('a refused watch says why, in the Mac\'s words, and is not live', async () => {
    const h = harness({ failWatch: 'Remote control is off on your Mac.' });
    h.watches.watch('conv-carer');
    await flush();
    expect(h.watches.view('conv-carer')).toMatchObject({ live: false, loading: false, error: 'Remote control is off on your Mac.' });
    expect(h.watches.view('conv-carer').tasks).toHaveLength(1);
  });
});

describe("following a session's task list alone (the session screen's time-limit notice)", () => {
  it('seeds once with backgroundTasks — no sub.agents, no watchAgents — and keeps session.background, never activity', async () => {
    const h = harness();
    const release = h.watches.follow('conv-berth');
    await flush();
    expect(h.calls).toEqual(['tasks:conv-berth']);
    expect(h.watches.view('conv-berth')).toMatchObject({ loading: false, live: false });
    expect(h.watches.view('conv-berth').tasks).toHaveLength(1);
    expect(h.watches.event({ type: 'session.background', conversationId: 'conv-berth', tasks: [] })).toBe(true);
    expect(h.watches.view('conv-berth').tasks).toEqual([]);
    // Activity is the Agents screen's: a follow neither asks for it nor keeps it.
    expect(h.watches.event({ type: 'session.agentActivity', conversationId: 'conv-berth', agents: ACTIVITY })).toBe(false);
    expect(h.watches.view('conv-berth').activity).toBeUndefined();
    release();
    release();
    // Nothing reads the list once the screen went: it is let go, and later events for it are not kept.
    expect(h.watches.view('conv-berth').tasks).toBeUndefined();
    expect(h.watches.event({ type: 'session.background', conversationId: 'conv-berth', tasks: TASKS })).toBe(false);
    expect(h.calls.some((c) => c.startsWith('sub:') || c.startsWith('watch:') || c.startsWith('unwatch:'))).toBe(false);
  });

  it('is reference-counted and re-seeded on a new connection', async () => {
    const h = harness();
    const a = h.watches.follow('conv-berth');
    const b = h.watches.follow('conv-berth');
    await flush();
    expect(h.calls.filter((c) => c === 'tasks:conv-berth')).toHaveLength(1);
    a();
    expect(h.watches.view('conv-berth').tasks).toHaveLength(1);
    h.calls.length = 0;
    h.watches.closed();
    h.watches.welcome();
    await flush();
    expect(h.calls).toEqual(['tasks:conv-berth']);
    b();
  });

  it('never lets a seed that was in flight overwrite a session.background that arrived meanwhile', async () => {
    const seed = deferred<unknown>();
    const watches = createAgentWatches({
      api: () => ({ conversations: { backgroundTasks: () => seed.promise, watchAgents: async () => [], unwatchAgents: async () => undefined } }),
      subscribe: () => {},
      changed: () => {},
    });
    watches.follow('conv-berth');
    await flush();
    watches.event({ type: 'session.background', conversationId: 'conv-berth', tasks: [] });
    seed.resolve(TASKS);
    await flush();
    expect(watches.view('conv-berth').tasks).toEqual([]);
  });

  it('beside an Agents watch it adds nothing, and the list outlives the watch while the session screen still follows it', async () => {
    const h = harness();
    const release = h.watches.follow('conv-berth');
    await flush();
    const watch = h.watches.watch('conv-berth');
    await flush();
    h.calls.length = 0;
    watch();
    await flush();
    expect(h.calls).toEqual(['sub:[]', 'unwatch:conv-berth']);
    expect(h.watches.view('conv-berth').tasks).toHaveLength(1);
    expect(h.watches.event({ type: 'session.background', conversationId: 'conv-berth', tasks: [] })).toBe(true);
    release();
  });
});
