// Per-session background work (sub-agents, workflows, background tasks) for the Agents tab, header pill and chat tool cards.
// Fed by the `session.background` MuxEvent (replace semantics; src/shared/transcript/background.ts) and seeded once per session
// via conversations.backgroundTasks(). Counts use the shared backgroundCounts() so the tab badge, pill and mission/sidebar agree.

import { useMemo } from 'react';
import { create } from 'zustand';
import type { MuxEvent } from '@shared/ipc';
import { backgroundCounts, type BackgroundTask } from '@shared/transcript/background';
import { api, errorMessage } from '../lib/api';
import { onMuxEvent } from '../lib/events';
import { useAppStore } from './appStore';

export interface BackgroundStoreState {
  /** Latest tasks per conversationId (replace semantics on every session.background). */
  byConv: Record<string, BackgroundTask[]>;
  /** Conversations already fetched once (so `ensure` is a no-op afterwards). */
  requested: Record<string, boolean>;

  /** Replace a conversation's task list (session.background). */
  apply(conversationId: string, tasks: BackgroundTask[]): void;
  /** Subscribe to events (once) and fetch the initial task list for a conversation (once). */
  ensure(conversationId: string): Promise<void>;
  /** Re-fetch a conversation's task list (e.g. reopening the tab). */
  refresh(conversationId: string): Promise<void>;
  /** conversations.stopBackgroundTask (chat/live only). Rejects on failure (the row shows it). */
  stop(conversationId: string, taskId: string): Promise<void>;
}

const EMPTY: BackgroundTask[] = [];

export const useBackgroundStore = create<BackgroundStoreState>()((set, get) => ({
  byConv: {},
  requested: {},

  apply(conversationId, tasks) {
    set({ byConv: { ...get().byConv, [conversationId]: tasks } });
  },

  async ensure(conversationId) {
    ensureBackgroundEvents();
    if (get().requested[conversationId]) return;
    set({ requested: { ...get().requested, [conversationId]: true } });
    await get().refresh(conversationId);
  },

  async refresh(conversationId) {
    try {
      const tasks = await api.conversations.backgroundTasks(conversationId);
      get().apply(conversationId, tasks);
    } catch (err) {
      // Best-effort seed: the live event stream is the primary source, so a failure here is non-fatal.
      console.error('[backgroundStore] backgroundTasks failed', errorMessage(err));
    }
  },

  async stop(conversationId, taskId) {
    try {
      await api.conversations.stopBackgroundTask(conversationId, taskId);
    } catch (err) {
      void useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't stop the task", detail: errorMessage(err) });
      throw err;
    }
  },
}));

/** Route one MuxEvent into the background store (exported for tests). */
export function applyBackgroundEvent(e: MuxEvent): void {
  if (e.type === 'session.background') useBackgroundStore.getState().apply(e.conversationId, e.tasks);
}

let detachEvents: (() => void) | null = null;

/** Subscribe the background store to MuxEvents once. Returns the unsubscribe function. */
export function ensureBackgroundEvents(subscribe: (cb: (e: MuxEvent) => void) => () => void = onMuxEvent): () => void {
  if (!detachEvents) {
    const off = subscribe(applyBackgroundEvent);
    detachEvents = () => {
      off();
      detachEvents = null;
    };
  }
  return detachEvents;
}

// ---- selectors ----------------------------------------------------------------------------------------------------

export function useBackgroundTasks(conversationId: string | undefined): BackgroundTask[] {
  return useBackgroundStore((s) => (conversationId ? s.byConv[conversationId] ?? EMPTY : EMPTY));
}

/** { running, total } for the tab badge / header pill (backgroundCounts: running is live & backgrounded, total is non-ambient). */
export function useBackgroundCounts(conversationId: string | undefined): { running: number; total: number } {
  const tasks = useBackgroundTasks(conversationId);
  return useMemo(() => backgroundCounts(tasks), [tasks]);
}

export function useBackgroundRunningCount(conversationId: string | undefined): number {
  return useBackgroundCounts(conversationId).running;
}
