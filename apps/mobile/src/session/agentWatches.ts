// A session's agents, followed live while the Agents screen is open (docs/REMOTE.md §2.4, §7; ARCHITECTURE §5.8e).
//
// Two sources, as on the desktop. The session's BackgroundTask list — its workflows, their phases and slots, its standalone
// sub-agents — comes from `conversations.backgroundTasks` and then `session.background`, which the Mac streams for the focused
// conversation (the Agents screen focuses the session it shows). What each agent is doing *now* — the diff, the command's output, the
// read range — comes from `conversations.watchAgents`, whose answer is the seed, and then `session.agentActivity`. That second stream
// is the expensive one, up to four events a second of previews, so the Mac sends it to a device only when the device both called
// `watchAgents` **and** names the conversation in its subscription's `agents` list — never merely for being focused, and never in
// low-data mode (coalesce.ts). This module is the phone's half of that pairing:
//
//   - the first screen to follow a session adds it to `sub.agents` **before** calling `watchAgents`, so the first events are not
//     filtered out; the last one to leave takes it out and calls `unwatchAgents`;
//   - calls for one session are serialised, so a screen that comes and goes faster than a round trip cannot leave a ref behind on
//     the Mac (the Mac counts refs per device, ARCHITECTURE §5.8e, and releases them only with the device's owner scope);
//   - a new connection re-watches: `unwatchAgents` first, which is a no-op when the 90-second owner grace has already dropped the
//     old ref and releases it when it has not, then `watchAgents` for a fresh seed. Resumption is resync-always here as everywhere;
//   - a seed never overwrites an event that arrived while it was in flight (the desktop's lib/agentActivity.ts rule).
//
// A lighter follow sits beside the watch: **the task list alone** (`follow`), for the session screen's time-limit notice (DESIGN
// §6.17, @shared/agents/backgroundLimit), which needs each background command's start, status and stop reason but no activity. It
// seeds once with `conversations.backgroundTasks` and then keeps the `session.background` events the Mac already streams to the
// focused conversation (§2.4 step 1) — no `watchAgents`, no `sub.agents`, no previews. Reference-counted like the watch; a new
// connection re-seeds it; and once neither a follower nor a watcher is left the list is let go.
//
// Pure TypeScript over an injected API: no React, no React Native.

import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask } from '@shared/transcript/background';

import { asActivity, asTasks } from '../agents/decode';

/** What a screen reads for one session. The same object until something in it changes. */
export interface AgentsView {
  tasks?: readonly BackgroundTask[];
  activity?: readonly AgentActivity[];
  /** The first `backgroundTasks` / `watchAgents` pair is in flight. */
  loading: boolean;
  /** The Mac is sending this session's live activity to this phone. */
  live: boolean;
  /** Why the watch failed, in the Mac's own words. */
  error?: string;
}

/** The slice of the remote `MuxApi` this needs. */
export interface AgentsApi {
  conversations: {
    backgroundTasks(id: string): Promise<unknown>;
    watchAgents(id: string): Promise<unknown>;
    unwatchAgents(id: string): Promise<unknown>;
  };
}

export interface AgentWatchDeps {
  api(): AgentsApi | null;
  /** Names the sessions whose `session.agentActivity` this device wants (`sub.agents`). */
  subscribe(conversationIds: string[]): void;
  /** Something a screen reads changed. */
  changed(): void;
}

export interface AgentWatches {
  view(conversationId: string): AgentsView;
  /** Follow a session's agents. Returns a release; safe to call more than once for one session (reference-counted). */
  watch(conversationId: string): () => void;
  /**
   * Follow only a session's task list: one `backgroundTasks` seed, then `session.background`. Returns a release; reference-counted.
   * A session also watched needs no seed of its own (the watch brings the list).
   */
  follow(conversationId: string): () => void;
  /** A `session.background` or `session.agentActivity` event. Returns whether a view changed. */
  event(e: { type: string; conversationId?: unknown; tasks?: unknown; agents?: unknown }): boolean;
  /** A new connection: re-seed everything being watched. */
  welcome(): void;
  /** The link went: nothing is live until the next welcome. */
  closed(): void;
}

const EMPTY: AgentsView = Object.freeze({ loading: false, live: false });

interface Entry {
  watchers: number;
  /** Screens following the task list alone (`follow`). */
  followers: number;
  /** A `session.background` arrived since the follow's seed was asked for: the seed must not overwrite it. */
  tasksFresh: boolean;
  tasks?: readonly BackgroundTask[];
  activity?: readonly AgentActivity[];
  loading: boolean;
  /** This phone holds a `watchAgents` ref on the Mac, on this connection. */
  holding: boolean;
  /** It may still hold one from a connection that dropped: the Mac keeps an owner's refs through its 90-second grace. */
  stale: boolean;
  /** An activity event arrived since the current seed was asked for: the seed must not overwrite it. */
  fresh: boolean;
  error?: string;
  /** Every call for this session runs after the one before it. */
  chain: Promise<void>;
  view: AgentsView;
}

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Your Mac did not answer.';
}

export function createAgentWatches(deps: AgentWatchDeps): AgentWatches {
  const entries = new Map<string, Entry>();

  const entryFor = (id: string): Entry => {
    let e = entries.get(id);
    if (!e) {
      e = { watchers: 0, followers: 0, tasksFresh: false, loading: false, holding: false, stale: false, fresh: false, chain: Promise.resolve(), view: EMPTY };
      entries.set(id, e);
    }
    return e;
  };

  /** Rebuilds the view; true when it changed. */
  const refresh = (e: Entry): boolean => {
    const live = e.holding && e.watchers > 0;
    const v = e.view;
    if (v.tasks === e.tasks && v.activity === e.activity && v.loading === e.loading && v.live === live && v.error === e.error) return false;
    e.view = {
      loading: e.loading, live,
      ...(e.tasks ? { tasks: e.tasks } : {}), ...(e.activity ? { activity: e.activity } : {}), ...(e.error !== undefined ? { error: e.error } : {}),
    };
    return true;
  };

  const publish = () => deps.subscribe([...entries].filter(([, e]) => e.watchers > 0).map(([id]) => id));

  const queue = (e: Entry, run: () => Promise<void>) => {
    e.chain = e.chain.then(run, run);
  };

  /** Take a ref and seed, giving back first any ref this phone may still hold from an earlier connection. */
  const start = (id: string, e: Entry) => queue(e, async () => {
    const api = deps.api();
    if (!api || e.watchers === 0) {
      // Everyone left before the call's turn came (or the link went): nothing is on its way, so nothing is loading.
      e.loading = false;
      if (refresh(e)) deps.changed();
      return;
    }
    e.loading = true;
    delete e.error;
    e.fresh = false;
    if (refresh(e)) deps.changed();
    if (e.holding || e.stale) {
      await api.conversations.unwatchAgents(id).catch(() => undefined);
      e.holding = false;
      e.stale = false;
    }
    const [tasks, seed] = await Promise.allSettled([api.conversations.backgroundTasks(id), api.conversations.watchAgents(id)]);
    e.loading = false;
    if (tasks.status === 'fulfilled') e.tasks = asTasks(tasks.value);
    if (seed.status === 'fulfilled') {
      e.holding = true;
      if (!e.fresh) e.activity = asActivity(seed.value);
    } else {
      e.error = messageOf(seed.reason);
    }
    if (refresh(e)) deps.changed();
    // Everyone left while the seed was in flight: give the ref straight back.
    if (e.watchers === 0 && e.holding) await stopNow(id, e);
  });

  /** The follow's seed: the task list alone, unless a watch is bringing it or an event already did. */
  const seedTasks = (id: string, e: Entry) => queue(e, async () => {
    const api = deps.api();
    if (!api || e.followers === 0 || e.watchers > 0) return;
    e.tasksFresh = false;
    try {
      const tasks = await api.conversations.backgroundTasks(id);
      if (e.followers === 0 || e.tasksFresh) return;
      e.tasks = asTasks(tasks);
      if (refresh(e)) deps.changed();
    } catch {
      // Nothing to show is what the notice shows: the next `session.background` brings the list anyway.
    }
  });

  /** Give the ref back. Without a connection it cannot be, and it stays owed until the next one (`welcome`). */
  const stopNow = async (id: string, e: Entry) => {
    const api = deps.api();
    const held = e.holding || e.stale;
    e.holding = false;
    e.activity = undefined;
    e.fresh = false;
    if (refresh(e)) deps.changed();
    if (!held) return;
    if (!api) {
      e.stale = true;
      return;
    }
    e.stale = false;
    await api.conversations.unwatchAgents(id).catch(() => undefined);
  };

  return {
    view: (id) => entries.get(id)?.view ?? EMPTY,
    watch(id) {
      const e = entryFor(id);
      e.watchers += 1;
      if (e.watchers === 1) {
        publish();
        // Loading from this moment, not from the queued call's first microtask: a screen that mounts reads the view at once, and
        // "nothing to draw" for a frame before the list arrives is a flash of a claim that is not true.
        if (deps.api() && !e.loading) {
          e.loading = true;
          if (refresh(e)) deps.changed();
        }
        start(id, e);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        e.watchers -= 1;
        if (e.watchers > 0) return;
        publish();
        queue(e, () => (e.watchers === 0 ? stopNow(id, e) : Promise.resolve()));
      };
    },
    follow(id) {
      const e = entryFor(id);
      e.followers += 1;
      if (e.followers === 1) seedTasks(id, e);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        e.followers -= 1;
        if (e.followers > 0 || e.watchers > 0 || e.tasks === undefined) return;
        // The screen went and nothing else reads the list: let it go, rather than keep a stale one for the next screen to flash.
        e.tasks = undefined;
        if (refresh(e)) deps.changed();
      };
    },
    event(ev) {
      const id = typeof ev.conversationId === 'string' ? ev.conversationId : undefined;
      const e = id ? entries.get(id) : undefined;
      if (!e || (e.watchers === 0 && e.followers === 0)) return false;
      if (ev.type === 'session.background') {
        e.tasks = asTasks(ev.tasks);
        e.tasksFresh = true;
      } else if (ev.type === 'session.agentActivity' && e.watchers > 0) {
        e.activity = asActivity(ev.agents);
        e.fresh = true;
      } else return false;
      return refresh(e);
    },
    welcome() {
      for (const [id, e] of entries) {
        if (e.watchers > 0) start(id, e);
        else {
          if (e.stale) queue(e, () => (e.watchers === 0 ? stopNow(id, e) : Promise.resolve()));
          if (e.followers > 0) seedTasks(id, e);
        }
      }
    },
    closed() {
      let changed = false;
      for (const e of entries.values()) {
        // The Mac keeps the ref through its 90-second grace, or drops it with the owner scope after; which one is unknowable from
        // here, so it is owed back either way and `welcome` settles it. What the phone last saw stays on screen, no longer live.
        if (e.holding) e.stale = true;
        e.holding = false;
        e.loading = false;
        if (refresh(e)) changed = true;
      }
      if (changed) deps.changed();
    },
  };
}
