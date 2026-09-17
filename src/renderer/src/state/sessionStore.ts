// Live session state for the session view (ARCHITECTURE §3 ChatItem, §4 conversations.*): the transcript items of every opened
// conversation, its LiveSessionState and Conversation, composer drafts, and the session actions (send, interrupt, permissions,
// rename, model). Patched by `session.items` (upsert by id; `reset` replaces all; `removedIds` drop retracted output first),
// `session.state` and `conversation.updated`. A `reset` (main re-read the history, e.g. after turns in a Claude terminal) carries the
// newest page and its own `earlier`. Long conversations load newest page first (`earlier`, loadEarlier).

import { useMemo } from 'react';
import { create } from 'zustand';
import type { ChatItem } from '@shared/chat';
import type { EarlierHistory, MuxApi, MuxEvent, SendOptions } from '@shared/ipc';
import type { Conversation, EffortLevel, LiveSessionState, PermissionMode, TaskItem } from '@shared/models';
import { tasksFromItems } from '@shared/transcript/tasks';
import { HISTORY_PAGE_ITEMS, countMessages as countItemsMessages } from '@shared/transcript/window';
import { api, errorMessage } from '../lib/api';
import { onMuxEvent } from '../lib/events';
import { useAppStore, type LoadStatus } from './appStore';
import { useProjectsStore } from './projectsStore';

export type PermissionDecision = Parameters<MuxApi['conversations']['respondPermission']>[2];

export interface SessionEntry {
  status: LoadStatus;
  error?: string;
  conversation?: Conversation;
  /** Transcript items in order; ids are unique. */
  items: ChatItem[];
  /** Item id -> position in `items`. */
  index: Record<string, number>;
  live?: LiveSessionState;
  /** Older history not loaded yet (conversations.open `limit`); undefined once everything is loaded. */
  earlier?: EarlierHistory;
  /** loadEarlier is in flight. */
  loadingEarlier?: boolean;
  /**
   * Permission requests this window answered or is answering. A second answer for one request is never sent (double click,
   * ↵ auto-repeat), and a `session.state` main emitted before it processed the answer cannot bring the prompt back.
   */
  answeredPermissions?: string[];
}

export interface SessionStoreState {
  sessions: Record<string, SessionEntry>;
  /** Unsent composer text per conversation (kept across tab switches). */
  drafts: Record<string, string>;
  /** A send is in flight. */
  sending: Record<string, boolean>;

  /** conversations.open. Keeps the loaded items while refreshing (`force` refetches a loaded session). */
  open(conversationId: string, o?: { force?: boolean }): Promise<void>;
  /** Loads the page before the first loaded item (conversations.loadEarlier). Resolves true when items were added. */
  loadEarlier(conversationId: string): Promise<boolean>;
  /** `earlier` (with `reset`): the history before `items` main did not send. */
  applyItems(conversationId: string, items: ChatItem[], reset?: boolean, removedIds?: string[], earlier?: EarlierHistory): void;
  applyState(state: LiveSessionState): void;
  applyConversation(conversation: Conversation): void;

  setDraft(conversationId: string, text: string): void;
  /**
   * Resolves true when main took the message: sent to the CLI, or queued while a turn runs (LiveSessionState.queuedMessages; `interrupt`
   * stops that turn and sends it first). The user item arrives through `session.items` once it is sent, never optimistically.
   */
  send(conversationId: string, text: string, opts?: SendOptions): Promise<boolean>;
  /** conversations.dequeue: takes one queued message (all when omitted) back out; resolves the texts, oldest first ([] on failure). */
  dequeue(conversationId: string, messageId?: string): Promise<string[]>;
  /** Interrupts the running turn. Messages queued behind it come back into the draft first, so a stop never starts them (§5.8). */
  interrupt(conversationId: string): Promise<void>;
  stop(conversationId: string): Promise<void>;
  /** Removes the request optimistically (the next queued one shows at once); restored when the call fails. */
  respondPermission(conversationId: string, requestId: string, decision: PermissionDecision): Promise<boolean>;
  rename(conversationId: string, title: string): Promise<boolean>;
  setModel(conversationId: string, model: string): Promise<void>;
  /** conversations.setEffort; Conversation.effort updates optimistically (null = the model's default) and is restored when the call fails. */
  setEffort(conversationId: string, effort: EffortLevel | null): Promise<void>;
  /** conversations.setUltracode; Conversation.ultracode updates optimistically (mirrors setEffort) and is restored when the call fails. */
  setUltracode(conversationId: string, on: boolean): Promise<void>;
  setPermissionMode(conversationId: string, mode: PermissionMode): Promise<void>;
}

const emptyEntry = (): SessionEntry => ({ status: 'idle', items: [], index: {} });

/**
 * Upsert `updates` into `items` by id (pure). An existing id is replaced in place (same position, e.g. a streaming block that
 * is committed); a new id is appended. Duplicate ids inside `updates` collapse to the last one. `reset` replaces everything.
 * Returns the same arrays when nothing changed.
 */
export function upsertItems(
  items: ChatItem[], index: Record<string, number>, updates: ChatItem[], reset = false,
): { items: ChatItem[]; index: Record<string, number> } {
  if (reset) {
    const next: ChatItem[] = [];
    const nextIndex: Record<string, number> = {};
    for (const item of updates) {
      const at = nextIndex[item.id];
      if (at !== undefined) next[at] = item;
      else {
        nextIndex[item.id] = next.length;
        next.push(item);
      }
    }
    return { items: next, index: nextIndex };
  }
  if (updates.length === 0) return { items, index };
  let next: ChatItem[] | null = null;
  let nextIndex: Record<string, number> | null = null;
  for (const item of updates) {
    const list = next ?? items;
    let at: number | undefined = (nextIndex ?? index)[item.id];
    // An index entry that no longer points at its item (stale) is resolved by a scan, so ids stay unique.
    if (at !== undefined && list[at]?.id !== item.id) {
      const found = list.findIndex((x) => x.id === item.id);
      at = found >= 0 ? found : undefined;
      nextIndex ??= { ...index };
      if (at === undefined) delete nextIndex[item.id];
      else nextIndex[item.id] = at;
    }
    if (at !== undefined) {
      if (list[at] === item) continue;
      next ??= [...items];
      next[at] = item;
    } else {
      next ??= [...items];
      nextIndex ??= { ...index };
      nextIndex[item.id] = next.length;
      next.push(item);
    }
  }
  return next || nextIndex ? { items: next ?? items, index: nextIndex ?? index } : { items, index };
}

/** Drops `ids` from `items` (pure). Returns the same arrays when none of them is present. */
export function removeItems(items: ChatItem[], index: Record<string, number>, ids: readonly string[] | undefined): { items: ChatItem[]; index: Record<string, number> } {
  if (!ids?.length) return { items, index };
  const gone = new Set(ids);
  if (!items.some((i) => gone.has(i.id))) return { items, index };
  const next = items.filter((i) => !gone.has(i.id));
  const nextIndex: Record<string, number> = {};
  next.forEach((item, i) => {
    nextIndex[item.id] ??= i;
  });
  return { items: next, index: nextIndex };
}

/**
 * One `session.items` event on top of an entry: removals, then the upsert. While older history is not loaded (`earlier`), an update for
 * an id the entry does not hold that is older than its first item belongs to that unloaded part (main has it; loadEarlier returns it)
 * and is not appended at the end.
 */
function applyItemsEvent(
  entry: { items: ChatItem[]; index: Record<string, number>; earlier?: EarlierHistory },
  u: { items: ChatItem[]; reset?: boolean; removedIds?: string[] },
): { items: ChatItem[]; index: Record<string, number> } {
  if (u.reset) return upsertItems([], {}, u.items, true);
  const removed = removeItems(entry.items, entry.index, u.removedIds);
  let updates = u.items;
  const firstTs = removed.items[0]?.ts;
  if (entry.earlier && firstTs !== undefined) {
    updates = updates.filter((it) => removed.index[it.id] !== undefined || it.ts >= firstTs);
  }
  return upsertItems(removed.items, removed.index, updates);
}

/** Updates that arrive while `open` is in flight; replayed on top of the snapshot it returns. */
const loadBuffers = new Map<string, { items: { items: ChatItem[]; reset?: boolean; removedIds?: string[]; earlier?: EarlierHistory }[]; live?: LiveSessionState; conversation?: Conversation }>();
const openSeq = new Map<string, number>();

/** Answered request ids kept per session (request ids are unique per CLI process). */
const ANSWERED_CAP = 50;

/** `state` without the requests this window already answered (or is answering). */
function withoutAnswered(state: LiveSessionState, answered: string[] | undefined): LiveSessionState {
  if (!answered?.length || !state.pendingPermissions.some((p) => answered.includes(p.requestId))) return state;
  return { ...state, pendingPermissions: state.pendingPermissions.filter((p) => !answered.includes(p.requestId)) };
}

export const useSessionStore = create<SessionStoreState>()((set, get) => {
  const patch = (id: string, fn: (e: SessionEntry) => Partial<SessionEntry>) => {
    const prev = get().sessions[id] ?? emptyEntry();
    set({ sessions: { ...get().sessions, [id]: { ...prev, ...fn(prev) } } });
  };
  const notifyError = (message: string, err: unknown) => useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });

  return {
    sessions: {},
    drafts: {},
    sending: {},

    async open(conversationId, o = {}) {
      ensureSessionEvents();
      const current = get().sessions[conversationId];
      if (current && !o.force && (current.status === 'ready' || current.status === 'loading')) return;
      const seq = (openSeq.get(conversationId) ?? 0) + 1;
      openSeq.set(conversationId, seq);
      loadBuffers.set(conversationId, { items: [] });
      patch(conversationId, (e) => ({ status: e.status === 'ready' ? 'ready' : 'loading', error: undefined }));
      try {
        const result = await api.conversations.open(conversationId, { limit: HISTORY_PAGE_ITEMS });
        if (openSeq.get(conversationId) !== seq) return;
        const buffer = loadBuffers.get(conversationId);
        loadBuffers.delete(conversationId);
        let state = upsertItems([], {}, result.items, true);
        let earlier = result.earlier;
        for (const u of buffer?.items ?? []) {
          state = applyItemsEvent({ ...state, earlier }, u);
          if (u.reset) earlier = u.earlier;
        }
        const live = buffer?.live ?? result.live;
        patch(conversationId, (e) => ({
          status: 'ready', error: undefined, items: state.items, index: state.index, earlier, loadingEarlier: false,
          live: live && withoutAnswered(live, e.answeredPermissions), conversation: buffer?.conversation ?? result.conversation,
        }));
      } catch (err) {
        if (openSeq.get(conversationId) !== seq) return;
        loadBuffers.delete(conversationId);
        patch(conversationId, (e) => (e.status === 'ready' && e.conversation ? { error: errorMessage(err) } : { status: 'error', error: errorMessage(err) }));
      }
    },

    async loadEarlier(conversationId) {
      const e = get().sessions[conversationId];
      const first = e?.items[0];
      if (!e?.earlier || e.loadingEarlier || !first) return false;
      patch(conversationId, () => ({ loadingEarlier: true }));
      try {
        const page = await api.conversations.loadEarlier(conversationId, first.id, HISTORY_PAGE_ITEMS);
        const cur = get().sessions[conversationId];
        if (!cur || cur.items[0]?.id !== first.id) {
          if (cur) patch(conversationId, () => ({ loadingEarlier: false }));
          return false;   // reopened or reset meanwhile: that snapshot is the truth
        }
        const older = page.items.filter((it) => cur.index[it.id] === undefined);
        const next = upsertItems([], {}, [...older, ...cur.items], true);
        patch(conversationId, () => ({ items: next.items, index: next.index, earlier: page.earlier, loadingEarlier: false }));
        return older.length > 0;
      } catch (err) {
        if (get().sessions[conversationId]) patch(conversationId, () => ({ loadingEarlier: false }));
        notifyError("Couldn't load earlier messages", err);
        // The item it was loading before is gone from main's history (e.g. retracted): start over from the newest page.
        void get().open(conversationId, { force: true });
        return false;
      }
    },

    applyItems(conversationId, items, reset, removedIds, earlier) {
      const buffer = loadBuffers.get(conversationId);
      if (buffer) buffer.items.push({ items, reset, removedIds, earlier: reset ? earlier : undefined });
      const e = get().sessions[conversationId];
      if (!e && !buffer) return;   // not opened: nothing renders it
      const prev = e ?? emptyEntry();
      const next = applyItemsEvent(prev, { items, reset, removedIds });
      if (next.items === prev.items && !(reset && (prev.earlier || earlier))) return;
      patch(conversationId, () => (reset ? { ...next, earlier } : next));
    },

    applyState(state) {
      const buffer = loadBuffers.get(state.conversationId);
      if (buffer) buffer.live = state;
      if (!get().sessions[state.conversationId]) return;
      patch(state.conversationId, (e) => ({ live: withoutAnswered(state, e.answeredPermissions) }));
    },

    applyConversation(conversation) {
      const buffer = loadBuffers.get(conversation.id);
      if (buffer) buffer.conversation = conversation;
      if (!get().sessions[conversation.id]) return;
      patch(conversation.id, () => ({ conversation }));
    },

    setDraft(conversationId, text) {
      if ((get().drafts[conversationId] ?? '') === text) return;
      set({ drafts: { ...get().drafts, [conversationId]: text } });
    },

    async send(conversationId, text, opts) {
      const body = text.trim();
      if (!body || get().sending[conversationId]) return false;
      set({ sending: { ...get().sending, [conversationId]: true } });
      try {
        await (opts ? api.conversations.send(conversationId, body, opts) : api.conversations.send(conversationId, body));
        return true;
      } catch (err) {
        notifyError("Couldn't send the message", err);
        return false;
      } finally {
        set({ sending: { ...get().sending, [conversationId]: false } });
      }
    },

    async dequeue(conversationId, messageId) {
      try {
        return await api.conversations.dequeue(conversationId, messageId);
      } catch (err) {
        notifyError("Couldn't change the queued messages", err);
        return [];
      }
    },

    async interrupt(conversationId) {
      try {
        if (get().sessions[conversationId]?.live?.queuedMessages?.length) {
          const texts = await api.conversations.dequeue(conversationId);
          const draft = get().drafts[conversationId] ?? '';
          if (texts.length) get().setDraft(conversationId, [...texts, draft].filter((t) => t.trim()).join('\n\n'));
        }
        await api.conversations.interrupt(conversationId);
      } catch (err) {
        notifyError("Couldn't interrupt the session", err);
      }
    },

    async stop(conversationId) {
      try {
        await api.conversations.stop(conversationId);
      } catch (err) {
        notifyError("Couldn't stop the session", err);
      }
    },

    async respondPermission(conversationId, requestId, decision) {
      if (get().sessions[conversationId]?.answeredPermissions?.includes(requestId)) return false;   // never answer twice
      const live = get().sessions[conversationId]?.live;
      const request = live?.pendingPermissions.find((p) => p.requestId === requestId);
      if (get().sessions[conversationId]) {
        patch(conversationId, (e) => ({
          answeredPermissions: [...(e.answeredPermissions ?? []), requestId].slice(-ANSWERED_CAP),
          live: e.live && { ...e.live, pendingPermissions: e.live.pendingPermissions.filter((p) => p.requestId !== requestId) },
        }));
      }
      try {
        await api.conversations.respondPermission(conversationId, requestId, decision);
        return true;
      } catch (err) {
        if (get().sessions[conversationId]) {
          // Not answered after all: it may be answered again, and the request comes back unless the CLI withdrew it meanwhile.
          patch(conversationId, (e) => ({
            answeredPermissions: e.answeredPermissions?.filter((x) => x !== requestId),
            ...(request && e.live && !e.live.pendingPermissions.some((p) => p.requestId === requestId)
              ? { live: { ...e.live, pendingPermissions: [request, ...e.live.pendingPermissions] } }
              : {}),
          }));
        }
        notifyError("Couldn't answer the permission request", err);
        return false;
      }
    },

    async rename(conversationId, title) {
      const next = title.replace(/\s+/g, ' ').trim();
      const prev = get().sessions[conversationId]?.conversation;
      if (!next || next === prev?.title) return false;
      if (prev) patch(conversationId, () => ({ conversation: { ...prev, title: next } }));
      try {
        const conversation = await api.conversations.rename(conversationId, next);
        get().applyConversation(conversation);
        useProjectsStore.getState().applyConversation(conversation);
        return true;
      } catch (err) {
        if (prev) patch(conversationId, (e) => (e.conversation?.title === next ? { conversation: prev } : {}));
        notifyError("Couldn't rename the session", err);
        return false;
      }
    },

    async setModel(conversationId, model) {
      const e = get().sessions[conversationId];
      const prev = { conversation: e?.conversation, live: e?.live };
      if (e) patch(conversationId, (x) => ({ conversation: x.conversation && { ...x.conversation, model }, live: x.live && { ...x.live, model } }));
      try {
        await api.conversations.setModel(conversationId, model);
      } catch (err) {
        if (e) patch(conversationId, () => prev);
        notifyError("Couldn't change the model", err);
      }
    },

    async setEffort(conversationId, effort) {
      const e = get().sessions[conversationId];
      const prev = e?.conversation;
      const withEffort = (c: Conversation): Conversation => {
        const { effort: _drop, ...rest } = c;
        void _drop;
        return effort ? { ...rest, effort } : rest;
      };
      if (prev) patch(conversationId, (x) => ({ conversation: x.conversation && withEffort(x.conversation) }));
      try {
        await api.conversations.setEffort(conversationId, effort);
      } catch (err) {
        if (prev) patch(conversationId, () => ({ conversation: prev }));
        notifyError("Couldn't change the effort", err);
      }
    },

    async setUltracode(conversationId, on) {
      const e = get().sessions[conversationId];
      const prev = e?.conversation;
      const withUltracode = (c: Conversation): Conversation => {
        const { ultracode: _drop, ...rest } = c;
        void _drop;
        return on ? { ...rest, ultracode: true } : rest;
      };
      if (prev) patch(conversationId, (x) => ({ conversation: x.conversation && withUltracode(x.conversation) }));
      try {
        await api.conversations.setUltracode(conversationId, on);
      } catch (err) {
        if (prev) patch(conversationId, () => ({ conversation: prev }));
        notifyError("Couldn't change ultracode", err);
      }
    },

    async setPermissionMode(conversationId, mode) {
      try {
        await api.conversations.setPermissionMode(conversationId, mode);
      } catch (err) {
        notifyError("Couldn't change the permission mode", err);
      }
    },
  };
});

/** Route one MuxEvent into the session store. */
export function applySessionEvent(e: MuxEvent): void {
  const s = useSessionStore.getState();
  switch (e.type) {
    case 'session.items':
      return s.applyItems(e.conversationId, e.items, e.reset, e.removedIds, e.earlier);
    case 'session.state':
      return s.applyState(e.state);
    case 'conversation.updated':
      return s.applyConversation(e.conversation);
    default:
      return;
  }
}

let detachEvents: (() => void) | null = null;

/** Subscribe the session store to MuxEvents once (the first `open` does it). Returns the unsubscribe function. */
export function ensureSessionEvents(subscribe: (cb: (e: MuxEvent) => void) => () => void = onMuxEvent): () => void {
  if (!detachEvents) {
    const off = subscribe(applySessionEvent);
    detachEvents = () => {
      off();
      detachEvents = null;
    };
  }
  return detachEvents;
}

const EMPTY_ITEMS: ChatItem[] = [];

export function useSessionEntry(conversationId: string): SessionEntry | undefined {
  return useSessionStore((s) => s.sessions[conversationId]);
}

export function useSessionItems(conversationId: string): ChatItem[] {
  return useSessionStore((s) => s.sessions[conversationId]?.items ?? EMPTY_ITEMS);
}

/** Task state of the whole conversation: the loaded items plus the task calls of the part not loaded yet (EarlierHistory). */
export function sessionTasks(items: ChatItem[], earlier: EarlierHistory | undefined): TaskItem[] {
  return tasksFromItems(earlier?.taskItems.length ? [...earlier.taskItems, ...items] : items);
}

/** Latest task state (sessionTasks), recomputed only when the items change. */
export function useSessionTasks(conversationId: string): TaskItem[] {
  const items = useSessionItems(conversationId);
  const earlier = useSessionStore((s) => s.sessions[conversationId]?.earlier);
  return useMemo(() => sessionTasks(items, earlier), [items, earlier]);
}

/** "14 messages": human prompts plus top-level assistant text blocks (plus `earlier.messages` not loaded yet). */
export function countMessages(items: ChatItem[], earlier?: EarlierHistory): number {
  return countItemsMessages(items) + (earlier?.messages ?? 0);
}
