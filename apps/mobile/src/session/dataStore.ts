// The phone's view of the Mac's sessions: the cold sync, the event fold, and one transcript per conversation.
//
// The connection — the socket, the handshake, the key, the reconnect — is `src/remote` and `src/state`. This is the half above
// it: it takes the `MuxApi` that connection exposes plus its stream of signals, and turns them into what the two screens read.
// It holds no socket and no key, takes its clock and its feed as parameters, and imports nothing from React Native, so the fold
// is unit-testable without a device.
//
// Three rules out of docs/REMOTE.md, and each is load-bearing:
//
//   - **`conversations.open` is authoritative** (§2.5). A `resync`, a reconnect and a dropped append all end in the same place:
//     re-open, do not patch.
//   - **The load buffer.** `items` frames start arriving the moment `sub` is sent, which can be before the `open` that asked for
//     the snapshot resolves. They are buffered and replayed onto the snapshot, exactly as the renderer's session store does —
//     the response-versus-event race is solved by replay, not by a sequence number (§2.3).
//   - **Resumption is resync-always.** Nothing here replays across connections: a `welcome` re-runs the cold sync and re-opens
//     whatever is focused.

import type { MuxHandlers } from '@protocol/channels';
import type { ChatItem } from '@shared/chat';
import type { EarlierHistory, MuxEvent, OpenConversationResult } from '@shared/ipc';
import type { Account, AccountUsageState, AppInfo, Conversation, LiveSessionState, Project, SessionSummary } from '@shared/models';
import { applyItemsEvent, type ItemsEntry, type ItemsUpdate } from '@shared/transcript/items';

import { createAgentWatches, type AgentsApi } from './agentWatches';
import type { LoadedBlob } from './blobs';
import type { ConversationView, RemoteAccess, RemoteCatalogue, RemoteStatus, RemoteStore } from './remote';

/** One thing the connection has to tell this store. A shape, not an import: `src/state` owns the union it actually emits. */
export type SessionSignal =
  | { type: 'welcome' }
  | { type: 'event'; event: MuxEvent }
  | { type: 'items'; conversationId: string; update: ItemsUpdate }
  | { type: 'resync'; conversationId: string }
  | { type: 'closed' };

export interface SessionFeed {
  /** Every signal from the live connection. */
  onSignal(listener: (signal: SessionSignal) => void): () => void;
  /** The connection's own state, and a way to hear about it. */
  status(): RemoteStatus;
  onStatusChange(listener: () => void): () => void;
  /** The live `MuxApi`, or null while nothing is connected. */
  api(): MuxHandlers | null;
  /** This device's capabilities and the Mac's policy table, from `welcome`. Same object until the Mac changes one. */
  access(): RemoteAccess;
  /** What the Mac should stream: the focused conversation, or nothing (`sub` frame, §2.4). */
  focus(conversationId: string | null): void;
  /**
   * The sessions whose live agent activity this device wants (`sub.agents`, §2.4). Optional: a feed without it never receives
   * `session.agentActivity`, and the Agents screen says the monitors are not live.
   */
  agents?(conversationIds: string[]): void;
  /** Drop per-connection delta state for a conversation about to be re-opened. Optional: not every feed keeps any. */
  forget?(conversationId: string): void;
  /**
   * Ask for the bytes behind a `muxblob://` ref. Optional, and absent today: the connection drops `blob` frames until the
   * `blobreq` half lands, which is why `RemoteStore.requestBlob` answers whether anything was actually asked — an image row
   * that says "this stays on your Mac" is honest, and one that spins for ever is not (docs/REMOTE.md §2.4 step 5, §9).
   */
  requestBlob?(ref: string): void;
  blob?(ref: string): LoadedBlob | undefined;
  now?(): number;
}

/** How many items a session opens with. The contract's own number for the focused conversation (§2.5). */
export const OPEN_LIMIT = 60;

const NONE = Object.freeze([]) as readonly never[];
const EMPTY_VIEW: ConversationView = Object.freeze({ items: NONE, loading: false });

interface Entry extends ItemsEntry {
  conversation?: Conversation;
  live?: LiveSessionState;
  loading: boolean;
  error?: string;
  /** Updates that arrived before `open` resolved, replayed onto its snapshot (§2.3). */
  buffer: ItemsUpdate[];
  /** Screens currently showing this conversation. */
  watchers: number;
  /** The view handed to React. Rebuilt only when something in it changed, so `useSyncExternalStore` settles. */
  view: ConversationView;
}

export function createSessionStore(feed: SessionFeed): RemoteStore {
  const now = feed.now ?? (() => Date.now());
  const listeners = new Set<() => void>();
  const entries = new Map<string, Entry>();
  let catalogue: RemoteCatalogue = { summaries: NONE, projects: NONE, accounts: NONE, usage: NONE };
  let syncing = false;

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  // A session's agents: its task list (followed alone by the session screen, for the time-limit notice), and while the Agents screen is
  // open what each agent is doing (agentWatches.ts).
  const agentWatches = createAgentWatches({
    api: () => feed.api() as AgentsApi | null,
    subscribe: (ids) => feed.agents?.(ids),
    changed: emit,
  });

  const entryFor = (id: string): Entry => {
    let entry = entries.get(id);
    if (!entry) {
      entry = { items: [], index: {}, loading: false, buffer: [], watchers: 0, view: EMPTY_VIEW };
      entries.set(id, entry);
    }
    return entry;
  };

  /** Rebuilds the view object for an entry. Returns whether anything changed, so callers can batch one emit. */
  const refresh = (entry: Entry): boolean => {
    const view: ConversationView = {
      items: entry.items,
      loading: entry.loading,
      ...(entry.conversation ? { conversation: entry.conversation } : {}),
      ...(entry.live ? { live: entry.live } : {}),
      ...(entry.earlier ? { earlier: entry.earlier } : {}),
      ...(entry.error !== undefined ? { error: entry.error } : {}),
    };
    const before = entry.view;
    if (
      before.items === view.items &&
      before.loading === view.loading &&
      before.conversation === view.conversation &&
      before.live === view.live &&
      before.earlier === view.earlier &&
      before.error === view.error
    ) {
      return false;
    }
    entry.view = view;
    return true;
  };

  const applyItems = (conversationId: string, update: ItemsUpdate): void => {
    const entry = entries.get(conversationId);
    if (!entry) return;                                    // nobody is watching it; the next open is authoritative anyway
    if (entry.loading) {
      entry.buffer.push(update);
      return;
    }
    const next = applyItemsEvent(entry, update);
    if (next.items === entry.items) return;
    entry.items = next.items;
    entry.index = next.index;
    if (refresh(entry)) emit();
  };

  const applyEvent = (event: MuxEvent): void => {
    switch (event.type) {
      case 'session.items':
        applyItems(event.conversationId, {
          items: event.items,
          ...(event.reset !== undefined ? { reset: event.reset } : {}),
          ...(event.removedIds !== undefined ? { removedIds: event.removedIds } : {}),
        });
        return;
      case 'session.state': {
        const entry = entries.get(event.state.conversationId);
        if (!entry) return;
        entry.live = event.state;
        if (refresh(entry)) emit();
        return;
      }
      case 'conversation.updated': {
        const entry = entries.get(event.conversation.id);
        if (!entry) return;
        entry.conversation = event.conversation;
        if (refresh(entry)) emit();
        return;
      }
      case 'summaries.changed':
        catalogue = { ...catalogue, summaries: event.summaries };
        emit();
        return;
      case 'projects.changed':
        catalogue = { ...catalogue, projects: event.projects };
        emit();
        return;
      case 'accounts.changed':
        catalogue = { ...catalogue, accounts: event.accounts };
        emit();
        return;
      case 'usage.changed':
        catalogue = { ...catalogue, usage: event.states };
        emit();
        return;
      case 'session.background':
      case 'session.agentActivity':
        if (agentWatches.event(event)) emit();
        return;
      default:
        // Every other event belongs to a screen this phase does not have. Ignored, never fatal (CLAUDE.md: decode leniently).
        return;
    }
  };

  /**
   * The cold sync (§2.5). Four calls, pipelined: they are independent, the Mac allows eight in flight, and running them in
   * series would cost four round trips on a screen the owner is watching.
   */
  const sync = async (): Promise<void> => {
    const api = feed.api();
    if (!api || syncing) return;
    syncing = true;
    try {
      const [accounts, usage, projects, summaries, info] = await Promise.all([
        settle<Account[]>(api.accounts.list()),
        settle<AccountUsageState[]>(api.usage.getAll()),
        settle<Project[]>(api.projects.list()),
        settle<SessionSummary[]>(api.projects.summaries()),
        // Two of its fields gate a control rather than decorate one (RemoteCatalogue.settings), so the phone would otherwise
        // have to guess at bypass's second gate — and guessing wrong means a button that fails instead of one that explains.
        // There is no `settings.changed` event in the IPC contract, so this is also the *only* way the phone learns that the
        // owner has just turned bypass on at the Mac: the greyed control offers "Check again", which re-runs this sync.
        settle<AppInfo>(api.app.getInfo()),
      ]);
      catalogue = {
        summaries: summaries ?? catalogue.summaries,
        projects: projects ?? catalogue.projects,
        accounts: accounts ?? catalogue.accounts,
        usage: usage ?? catalogue.usage,
        ...(info?.settings ? { settings: info.settings } : catalogue.settings ? { settings: catalogue.settings } : {}),
        ...(info ? { grokSessions: info.grokBinary !== undefined } : catalogue.grokSessions !== undefined ? { grokSessions: catalogue.grokSessions } : {}),
        ...(info ? { copilotSessions: info.copilotBinary !== undefined } : catalogue.copilotSessions !== undefined ? { copilotSessions: catalogue.copilotSessions } : {}),
        ...(info ? { codexSessions: info.codexBinary !== undefined } : catalogue.codexSessions !== undefined ? { codexSessions: catalogue.codexSessions } : {}),
        // Only a sync that actually brought something back counts as a sync; otherwise "last synced" would advance while the
        // screen showed nothing, which is the one lie this line exists to prevent.
        ...(summaries ? { syncedAt: now() } : catalogue.syncedAt !== undefined ? { syncedAt: catalogue.syncedAt } : {}),
      };
      emit();
      // Whatever is on screen is re-opened after a cold sync: a reconnect brings no per-connection state with it.
      await Promise.all([...entries].filter(([, e]) => e.watchers > 0).map(([id]) => open(id)));
    } finally {
      syncing = false;
    }
  };

  const open = async (conversationId: string): Promise<void> => {
    const api = feed.api();
    const entry = entryFor(conversationId);
    if (!api) {
      entry.loading = false;
      if (refresh(entry)) emit();
      return;
    }
    entry.loading = true;
    entry.buffer = [];
    delete entry.error;
    feed.forget?.(conversationId);
    if (refresh(entry)) emit();
    try {
      const opened = (await api.conversations.open(conversationId, { limit: OPEN_LIMIT })) as OpenConversationResult;
      seed(entry, opened);
    } catch (e) {
      entry.loading = false;
      entry.error = messageOf(e);
    }
    if (refresh(entry)) emit();
  };

  /** The snapshot, then the buffer replayed onto it. */
  const seed = (entry: Entry, opened: OpenConversationResult): void => {
    const index: Record<string, number> = {};
    opened.items.forEach((item, i) => {
      index[item.id] ??= i;
    });
    entry.items = opened.items;
    entry.index = index;
    entry.conversation = opened.conversation;
    entry.live = opened.live;
    setEarlier(entry, opened.earlier);
    entry.loading = false;
    const buffered = entry.buffer;
    entry.buffer = [];
    for (const update of buffered) {
      const next = applyItemsEvent(entry, update);
      entry.items = next.items;
      entry.index = next.index;
    }
  };

  const setEarlier = (entry: Entry, earlier: EarlierHistory | undefined): void => {
    if (earlier) entry.earlier = earlier;
    else delete entry.earlier;
  };

  // Subscribed for the life of the store, never for the life of its last React listener: navigating away from both screens
  // would otherwise unsubscribe the feed, and nothing would ever re-attach it.
  feed.onSignal((signal) => {
    switch (signal.type) {
      case 'welcome':
        void sync();
        agentWatches.welcome();
        return;
      case 'event':
        applyEvent(signal.event);
        return;
      case 'items':
        applyItems(signal.conversationId, signal.update);
        return;
      case 'resync':
        void open(signal.conversationId);
        return;
      case 'closed':
        // The catalogue stays: an offline screen shows what the phone had, under "Last synced …" (§2.5). Only the in-flight
        // loading flags are cleared, so nothing shows a spinner that will never end.
        for (const entry of entries.values()) {
          if (!entry.loading) continue;
          entry.loading = false;
          entry.buffer = [];
          refresh(entry);
        }
        agentWatches.closed();
        emit();
        return;
    }
  });

  feed.onStatusChange(emit);

  const store: RemoteStore = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    status: () => feed.status(),
    catalogue: () => catalogue,
    conversation: (conversationId) => entries.get(conversationId)?.view ?? EMPTY_VIEW,
    api: () => feed.api(),
    access: () => feed.access(),
    refresh: sync,
    watch(conversationId) {
      const entry = entryFor(conversationId);
      entry.watchers += 1;
      if (entry.watchers === 1) {
        feed.focus(conversationId);
        if (entry.items.length === 0 && !entry.loading) void open(conversationId);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        entry.watchers -= 1;
        // The subscription is dropped only when nothing is watching anything: the Mac keeps streaming the previous focus for
        // one conversation anyway (§2.4), and re-sending `sub` on every back gesture would be chatter for nothing.
        if ([...entries.values()].every((e) => e.watchers === 0)) feed.focus(null);
      };
    },
    async loadEarlier(conversationId) {
      const api = feed.api();
      const entry = entries.get(conversationId);
      if (!api || !entry || !entry.earlier || entry.loading) return;
      const first = entry.items[0];
      if (!first) return;
      entry.loading = true;
      if (refresh(entry)) emit();
      try {
        const page = (await api.conversations.loadEarlier(conversationId, first.id)) as { items: ChatItem[]; earlier?: EarlierHistory };
        const index: Record<string, number> = {};
        const items = [...page.items, ...entry.items];
        items.forEach((item, i) => {
          index[item.id] ??= i;
        });
        entry.items = items;
        entry.index = index;
        setEarlier(entry, page.earlier);
      } catch (e) {
        entry.error = messageOf(e);
      }
      entry.loading = false;
      if (refresh(entry)) emit();
    },
    agents: (conversationId) => agentWatches.view(conversationId),
    watchAgents: (conversationId) => agentWatches.watch(conversationId),
    followBackground: (conversationId) => agentWatches.follow(conversationId),
    blob: (ref) => feed.blob?.(ref),
    requestBlob: (ref) => {
      if (!feed.requestBlob) return false;
      feed.requestBlob(ref);
      return true;
    },
  };

  return store;
}

/** A cold-sync call that failed is one missing section, not a failed sync: the rest of the screen still fills. */
async function settle<T>(promise: Promise<unknown>): Promise<T | undefined> {
  try {
    return (await promise) as T;
  } catch {
    return undefined;
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Your Mac did not answer.';
}
