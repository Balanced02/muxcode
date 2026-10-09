// What the Inbox remembers on this phone, and only on this phone (docs/REMOTE.md §7, §9).
//
// Main keeps no decision log and no "seen" flag, so three things are the client's own, exactly as they are the desktop window's:
//
//   - **answered**: requests this phone answered that the Mac's summaries may still list for half a second (they are debounced). A
//     card that lingers is a card that gets answered twice, so it goes at once; the entry is pruned once the Mac stops listing it.
//   - **dismissed errors**: "Dismiss" on an error card is local, keyed by that exact failure (`InboxItem.errorKey`), so a new failure
//     in the same session comes back.
//   - **dismissed time limits**: a background command put away on this phone (`limitKey`, per session and task) — "Let it stop" and
//     "Leave it stopped" on the deck's card, "Let it stop" and ✕ on the session's notice, and asking Claude to start it again from
//     either. One set for both, so a command put away in one place is put away in the other; the Mac's own notice is the Mac's.
//   - **settling**: a card acted on here whose change the Mac has not sent yet — a limit continued, a review committed. It is held
//     out of the deck for SETTLE_MS, so it does not flash back before the summary that retires it; if that summary never comes, the
//     card returns, which is the truth.
//   - **cleared today**: what this phone cleared, for the strip and the queue sheet. It lists only this phone's decisions — one made
//     at the Mac simply leaves the deck — and it lives in memory for as long as the app runs: the phone keeps no store beyond its
//     secure key storage (the sealed offline cache of §4.4 is not built), so a relaunch starts the day's count again.
//
// Plus the card on screen, so the deck and the tab bar's badge read one deck. A module singleton, like the connection and the session
// store: a tab switch must not lose it. Pure TypeScript: no React, no React Native.

import { appendCleared, todayEntries, type ClearedEntry } from '@shared/inbox/cleared';
import { limitKey } from '@shared/inbox/model';
import type { SessionSummary } from '@shared/models';

import type { ClearedRecord } from './deck';

export interface DeckMemoryState {
  answered: Readonly<Record<string, readonly string[]>>;
  dismissedErrors: ReadonlySet<string>;
  /** `limitKey(conversationId, taskId)` of every time limit put away on this phone. */
  dismissedLimits: ReadonlySet<string>;
  /** Today's, newest first. */
  cleared: readonly ClearedEntry[];
  /** `cardIdentity` → when it was acted on. */
  settling: ReadonlyMap<string, number>;
  currentId?: string;
}

export interface DeckMemory {
  get(): DeckMemoryState;
  subscribe(listener: () => void): () => void;
  answered(conversationId: string, requestId: string): void;
  dismiss(errorKey: string): void;
  /** Put a session's time limit away on this phone, for these tasks (`limitKey`). */
  dismissLimits(conversationId: string, taskIds: readonly string[]): void;
  /** Hold a card out of the deck for SETTLE_MS: it was acted on, and the Mac's word on it is still on its way. */
  settle(identity: string): void;
  /** The identities still settling at `now`. */
  settling(now: number): ReadonlySet<string>;
  record(record: ClearedRecord): ClearedEntry;
  show(conversationId: string | undefined): void;
  /** Forget answered requests the Mac no longer lists, so the set stays the size of what is still in flight. */
  prune(summaries: readonly SessionSummary[]): void;
  /** Today's entries at `now` (the log is filtered again on read, so midnight empties it without a write). */
  today(now: number): readonly ClearedEntry[];
}

/** Answered ids kept per session at most: a session's queue is a handful, and this bounds a pathological one. */
const ANSWERED_PER_SESSION = 32;
/**
 * How long an acted-on card stays out of the deck. The Mac debounces summaries by about half a second and a continue spawns a
 * process first, so a few seconds covers the real case; longer would hide a card whose action did not take.
 */
export const SETTLE_MS = 8_000;
const NOTHING_SETTLING: ReadonlySet<string> = new Set();

export function createDeckMemory(o: { now?: () => number } = {}): DeckMemory {
  const now = o.now ?? (() => Date.now());
  const listeners = new Set<() => void>();
  let state: DeckMemoryState = { answered: {}, dismissedErrors: new Set(), dismissedLimits: new Set(), cleared: [], settling: new Map() };
  let seq = 0;

  const set = (next: DeckMemoryState) => {
    state = next;
    for (const l of [...listeners]) l();
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    answered(conversationId, requestId) {
      const have = state.answered[conversationId] ?? [];
      if (have.includes(requestId)) return;
      set({ ...state, answered: { ...state.answered, [conversationId]: [...have, requestId].slice(-ANSWERED_PER_SESSION) } });
    },
    dismiss(errorKey) {
      if (state.dismissedErrors.has(errorKey)) return;
      set({ ...state, dismissedErrors: new Set(state.dismissedErrors).add(errorKey) });
    },
    dismissLimits(conversationId, taskIds) {
      const keys = taskIds.map((t) => limitKey(conversationId, t)).filter((k) => !state.dismissedLimits.has(k));
      if (keys.length === 0) return;
      const dismissedLimits = new Set(state.dismissedLimits);
      for (const k of keys) dismissedLimits.add(k);
      set({ ...state, dismissedLimits });
    },
    settle(identity) {
      const at = now();
      const settling = new Map([...state.settling].filter(([, t]) => at - t < SETTLE_MS));
      settling.set(identity, at);
      set({ ...state, settling });
    },
    settling(at) {
      if (state.settling.size === 0) return NOTHING_SETTLING;
      const live = [...state.settling].filter(([, t]) => at - t < SETTLE_MS).map(([id]) => id);
      return live.length === 0 ? NOTHING_SETTLING : new Set(live);
    },
    record(record) {
      const at = now();
      seq += 1;
      const entry: ClearedEntry = {
        id: `${at}-${seq}`, at, conversationId: record.conversationId, title: record.title, verb: record.verb,
        ...(record.tool ? { tool: record.tool } : {}), ...(record.target ? { target: record.target } : {}),
      };
      set({ ...state, cleared: appendCleared(state.cleared, entry, at) });
      return entry;
    },
    show(conversationId) {
      if (state.currentId === conversationId) return;
      const { currentId: _previous, ...rest } = state;
      set(conversationId === undefined ? rest : { ...rest, currentId: conversationId });
    },
    prune(summaries) {
      const pending = new Map<string, Set<string>>();
      for (const s of summaries) pending.set(s.conversation.id, new Set((s.live?.pendingPermissions ?? []).map((p) => p.requestId)));
      let changed = false;
      const answered: Record<string, readonly string[]> = {};
      for (const [id, ids] of Object.entries(state.answered)) {
        const still = ids.filter((r) => pending.get(id)?.has(r));
        if (still.length !== ids.length) changed = true;
        if (still.length > 0) answered[id] = still;
      }
      if (changed) set({ ...state, answered });
    },
    today: (at) => todayEntries(state.cleared, at),
  };
}

/** The task ids of one session's time limits put away on this phone: what its notice's `pickLimitNotice` leaves out. */
export function dismissedTaskIds(keys: ReadonlySet<string>, conversationId: string): ReadonlySet<string> {
  const prefix = `${conversationId}:`;
  const out = new Set<string>();
  for (const k of keys) if (k.startsWith(prefix)) out.add(k.slice(prefix.length));
  return out;
}

/** The phone's one deck memory, shared by the Inbox screen, the tab bar's badge and the session screen's time-limit notice. */
export const deckMemory: DeckMemory = createDeckMemory();
