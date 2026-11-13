// What the screens need from the connection, stated as a contract rather than imported from one.
//
// The socket, the handshake, the cold sync and the secure store are a sibling's work (apps/mobile/src/remote, src/state). This
// module is the seam between that and the screens: a plain external store — `subscribe` plus getters — that the connection
// mounts through `RemoteProvider`, and four hooks the screens read. Nothing here opens a socket or holds a key.
//
// Assumptions, stated because they are the contract (and because a screen that assumes wrongly is better found here than on a
// device):
//
//   1. `api` is the `MuxHandlers` proxy from `@protocol/client` — the desktop's own methods, argument for argument — or null
//      while there is no connection. Screens call it directly; there is no per-method wrapper.
//   2. Status is `MachineState.phase` plus `describeConnection(state)` from src/remote/machine.ts, which is structurally what
//      `RemoteStatus` is. It is restated rather than imported so this half compiles on its own and the two can be finished in
//      either order.
//   3. `catalogue` is the cold sync's result, kept current by `summaries.changed`, `projects.changed`, `accounts.changed` and
//      `usage.changed` (docs/REMOTE.md §2.5). `syncedAt` is when it last completed — which is what an offline screen shows
//      instead of a spinner.
//   4. `conversation(id)` is the `conversations.open` result folded with `@shared/transcript/items` as `items` frames arrive,
//      and it returns **the same object** until something in it changes. A getter that allocates would spin
//      `useSyncExternalStore`.
//   5. `watch(id)` sends the `sub` frame for that conversation, opens it if it is not loaded, and returns a release. Calling it
//      twice for the same id is safe; the store reference-counts.
//   6. Blobs are requested with `requestBlob(ref)` and appear later in `blob(ref)`; the store caches by digest for ever,
//      because a ref is a content hash (docs/REMOTE.md §2.4 step 5).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { MuxHandlers } from '@protocol/channels';
import { noCaps, type PolicyView, type RemoteCaps } from '@protocol/policy';
import type { ChatItem } from '@shared/chat';
import type { EarlierHistory } from '@shared/ipc';
import type { Account, AccountUsageState, AppSettings, Conversation, LiveSessionState, Project, SessionSummary } from '@shared/models';

import type { AgentsView } from './agentWatches';
import type { LoadedBlob } from './blobs';

/** The eight states src/remote/machine.ts distinguishes. */
export type RemotePhase = 'starting' | 'unpaired' | 'locked' | 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'revoked';
export type RemoteTone = 'neutral' | 'live' | 'working' | 'warning' | 'error';

export interface RemoteStatus {
  phase: RemotePhase;
  title: string;
  detail?: string;
  tone: RemoteTone;
  /** True while the phone will try again by itself, so a "Try again" button is offered only when it would mean something. */
  retrying: boolean;
}

export interface RemoteCatalogue {
  summaries: readonly SessionSummary[];
  projects: readonly Project[];
  accounts: readonly Account[];
  usage: readonly AccountUsageState[];
  /**
   * The Mac's own settings (`app.getInfo().settings`). Two fields decide what a control may do rather than how it looks —
   * `allowBypassPermissions` is the second of bypass's two gates, and `confirmCrossOrgSwitch` says whether an organisation
   * crossing still needs acknowledging — so they are part of the cold sync rather than fetched per sheet.
   */
  settings?: AppSettings;
  /**
   * The Mac runs Grok sessions (`app.getInfo().grokBinary` is there: a Mac that resolved a grok, found or not, ARCHITECTURE §2e, §5.3b):
   * the new-session sheet offers a Grok account then. Read with the settings, for the same reason: it gates a control.
   */
  grokSessions?: boolean;
  /**
   * The Mac runs Copilot sessions (`app.getInfo().copilotBinary` is there, including an empty path). Same gate as grokSessions.
   * Kept when getInfo fails. Absent before that call has said: a sheet treats Copilot as off.
   */
  copilotSessions?: boolean;
  /**
   * The Mac runs Codex sessions (`app.getInfo().codexBinary` is there, including an empty path). Same gate as grokSessions.
   * Kept when getInfo fails. Absent before that call has said: a sheet treats Codex as off.
   */
  codexSessions?: boolean;
  /** When the cold sync last completed. Undefined before the first one: the phone has never seen this Mac's sessions. */
  syncedAt?: number;
}

/**
 * What this device is allowed to do, as the Mac stated it in `welcome` (docs/REMOTE.md §3). Read-only: capabilities are armed
 * at the Mac, behind physical access, and nothing on the phone may change them. Screens pass this to `session/controls.ts`
 * rather than reading `caps.write` themselves, so one place decides what a control says when it is off.
 */
export interface RemoteAccess {
  caps: RemoteCaps;
  capsUntil?: number;
  policy?: PolicyView;
}

export interface ConversationView {
  conversation?: Conversation;
  live?: LiveSessionState;
  items: readonly ChatItem[];
  earlier?: EarlierHistory;
  /** A `conversations.open` (or `loadEarlier`) is in flight. */
  loading: boolean;
  /** Why the open failed, in the Mac's own words. */
  error?: string;
}

export interface RemoteStore {
  subscribe(listener: () => void): () => void;
  status(): RemoteStatus;
  catalogue(): RemoteCatalogue;
  conversation(conversationId: string): ConversationView;
  /** Null until connected. */
  api(): MuxHandlers | null;
  /** The capabilities and policy of this device. Same-object-until-changed, like the other getters. */
  access(): RemoteAccess;
  /** Re-run the cold sync. Pull to refresh, and the "Try again" of an offline screen. */
  refresh(): Promise<void>;
  /** Follow a conversation's `items` frames. Returns a release; safe to call more than once for the same id. */
  watch(conversationId: string): () => void;
  /** Fetch the page before the window. No-op when there is nothing earlier. */
  loadEarlier(conversationId: string): Promise<void>;
  /** A session's agents: its background tasks and, while followed, what each agent is doing now. Same object until it changes. */
  agents(conversationId: string): AgentsView;
  /**
   * Follow a session's agents live (`conversations.watchAgents` plus `sub.agents`, §2.4). Returns a release; reference-counted.
   * Only a screen that draws the monitors calls it: the stream is up to four events a second.
   */
  watchAgents(conversationId: string): () => void;
  /**
   * Follow a session's task list alone (one `conversations.backgroundTasks`, then `session.background`; never `watchAgents`). The
   * session screen calls it for its time-limit notice; `agents(id).tasks` is where the list lands. Returns a release; reference-counted.
   */
  followBackground(conversationId: string): () => void;
  blob(ref: string): LoadedBlob | undefined;
  /** Asks for a blob's bytes. False when this build cannot fetch one, so a row can say so instead of spinning. */
  requestBlob(ref: string): boolean;
}

const NOTHING = Object.freeze([]) as readonly never[];

const UNPAIRED: RemoteStatus = Object.freeze({
  phase: 'unpaired',
  title: 'No Mac paired',
  detail: 'On your Mac, open Settings › Remote control, turn it on and press Pair a device.',
  tone: 'neutral',
  retrying: false,
});

const EMPTY_CATALOGUE: RemoteCatalogue = Object.freeze({ summaries: NOTHING, projects: NOTHING, accounts: NOTHING, usage: NOTHING });
const EMPTY_CONVERSATION: ConversationView = Object.freeze({ items: NOTHING, loading: false });
const NO_AGENTS: AgentsView = Object.freeze({ loading: false, live: false });
/** Paired into read-and-prompt and nothing more: what a device has before any capability is armed (REMOTE.md §3.2). */
const NO_ACCESS: RemoteAccess = Object.freeze({ caps: noCaps() });

/**
 * The store a phone with no connection behaves like. It is the default of the context rather than an error, so every screen
 * renders — and says what it is missing — before the connection exists, which is also how they are read during development.
 */
export const disconnectedStore: RemoteStore = Object.freeze({
  subscribe: () => () => {},
  status: () => UNPAIRED,
  catalogue: () => EMPTY_CATALOGUE,
  conversation: () => EMPTY_CONVERSATION,
  api: () => null,
  access: () => NO_ACCESS,
  refresh: async () => {},
  watch: () => () => {},
  loadEarlier: async () => {},
  agents: () => NO_AGENTS,
  watchAgents: () => () => {},
  followBackground: () => () => {},
  blob: () => undefined,
  requestBlob: () => false,
});

const RemoteContext = createContext<RemoteStore>(disconnectedStore);

export function RemoteProvider({ store, children }: { store: RemoteStore; children: ReactNode }) {
  return <RemoteContext.Provider value={store}>{children}</RemoteContext.Provider>;
}

export function useRemoteStore(): RemoteStore {
  return useContext(RemoteContext);
}

/**
 * One value out of the store, re-rendering only when it actually changes.
 *
 * `useSyncExternalStore` compares snapshots with `Object.is`, so the cache below is what lets a getter that returns a fresh
 * object for an unchanged value (a `catalogue()` rebuilt on a `usage.changed` that touched nothing this screen shows) stop at
 * one render instead of looping.
 */
function useStoreValue<T>(select: (store: RemoteStore) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const store = useRemoteStore();
  const cache = useRef<{ value: T } | null>(null);
  const getSnapshot = useCallback(() => {
    const next = select(store);
    if (cache.current !== null && isEqual(cache.current.value, next)) return cache.current.value;
    cache.current = { value: next };
    return next;
  }, [store, select, isEqual]);
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

const selectStatus = (store: RemoteStore) => store.status();
const selectCatalogue = (store: RemoteStore) => store.catalogue();
const selectAccess = (store: RemoteStore) => store.access();

function sameStatus(a: RemoteStatus, b: RemoteStatus): boolean {
  return a.phase === b.phase && a.title === b.title && a.detail === b.detail && a.tone === b.tone && a.retrying === b.retrying;
}

function sameCatalogue(a: RemoteCatalogue, b: RemoteCatalogue): boolean {
  return a.summaries === b.summaries && a.projects === b.projects && a.accounts === b.accounts && a.usage === b.usage
    && a.settings === b.settings && a.syncedAt === b.syncedAt;
}

function sameAccess(a: RemoteAccess, b: RemoteAccess): boolean {
  return a.capsUntil === b.capsUntil && a.policy === b.policy
    && a.caps.write === b.caps.write && a.caps.shell === b.caps.shell && a.caps.bypass === b.caps.bypass && a.caps.rules === b.caps.rules;
}

export function useRemoteStatus(): RemoteStatus {
  return useStoreValue(selectStatus, sameStatus);
}

export function useCatalogue(): RemoteCatalogue {
  return useStoreValue(selectCatalogue, sameCatalogue);
}

/** This device's capabilities and the Mac's policy. Feed it to `sessionControls()` rather than reading `caps` in a component. */
export function useAccess(): RemoteAccess {
  return useStoreValue(selectAccess, sameAccess);
}

/**
 * A conversation's transcript, following it for as long as the screen is mounted (and `live` is true). A tablet's split keeps its
 * session pane mounted under the other tabs, so it passes whether its tab is in front: let go while the Inbox moves the Mac's focus
 * on, and taken up again on the way back — the same watch a phone makes by pushing the session again (DESIGN §6.17 "On a tablet").
 */
export function useConversation(conversationId: string, live = true): ConversationView {
  const store = useRemoteStore();
  useEffect(() => (live ? store.watch(conversationId) : undefined), [store, conversationId, live]);
  const select = useCallback((s: RemoteStore) => s.conversation(conversationId), [conversationId]);
  return useStoreValue(select);
}

/** One summary out of the catalogue, for a screen that shows a single session. */
export function useSummary(conversationId: string): SessionSummary | undefined {
  const { summaries } = useCatalogue();
  return useMemo(() => summaries.find((s) => s.conversation.id === conversationId), [summaries, conversationId]);
}

/**
 * A session's background task list, followed for as long as the screen is mounted, without the agents' live activity: the session
 * screen's time-limit notice reads it. undefined until the list arrives.
 */
export function useBackgroundTasks(conversationId: string): AgentsView['tasks'] {
  const store = useRemoteStore();
  useEffect(() => store.followBackground(conversationId), [store, conversationId]);
  const select = useCallback((s: RemoteStore) => s.agents(conversationId).tasks, [conversationId]);
  return useStoreValue(select);
}

/**
 * A session's agents, followed live for as long as the screen is mounted (and `live` is true). The Agents wall and the full-screen
 * monitor call it; nothing else should, because following them is the heaviest stream the phone can ask for (§2.4).
 */
export function useAgents(conversationId: string, live = true): AgentsView {
  const store = useRemoteStore();
  useEffect(() => (live ? store.watchAgents(conversationId) : undefined), [store, conversationId, live]);
  const select = useCallback((s: RemoteStore) => s.agents(conversationId), [conversationId]);
  return useStoreValue(select);
}
