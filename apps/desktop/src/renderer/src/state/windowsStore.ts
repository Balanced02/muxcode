// Session windows as this page sees them (ARCHITECTURE §6 session windows, §4 `windows`): which sessions are out in windows of their own
// (`popped`) and which have something waiting for a window to take it over (`handover`: parked terminals, exited tabs, a carry). Fed by
// windows.list() at boot and windows.changed after; main is the only source of truth, so an action never writes these lists itself.
//
// Who holds a session: the main window holds every session that is not out; a session window holds its own session and nothing else.
// `hostsHere` / `liveConversationId` are the one place that rule is written, so the palette, the menu, the account switcher's default and
// Back never act on a session another window holds.

import { create } from 'zustand';
import type { WindowsList } from '@shared/sessionWindows';
import { api, errorMessage } from '../lib/api';
import { routeConversationId, type Route } from '../lib/router';
import { sessionWindowId } from '../lib/windowMode';
import type { LoadStatus } from './appStore';

export interface WindowsState {
  /** Sessions in windows of their own. */
  popped: string[];
  /** Sessions whose terminals or carry wait for the window that holds them to take them over. */
  handover: string[];
  status: LoadStatus;
  /**
   * A session window has taken its own session over at boot (its carry and its terminals, lib/sessionHandover): until then it shows
   * its loading skeleton, so its handoff draft and composer are in place before their views mount. Always true in the main window.
   */
  tookOver: boolean;
  load(): Promise<void>;
  /** windows.changed (and the answer of windows.list). */
  apply(list: WindowsList): void;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const clean = (ids: unknown): string[] => (Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === 'string' && x !== ''))] : []);

export const useWindowsStore = create<WindowsState>()((set, get) => ({
  popped: [],
  handover: [],
  status: 'idle',
  tookOver: false,

  async load() {
    set({ status: get().status === 'ready' ? 'ready' : 'loading' });
    try {
      get().apply(await api.windows.list());
    } catch (err) {
      // An older main, or the preview mock: every session is in this window, which is what an empty list says.
      console.warn('[windows] list failed', errorMessage(err));
      set({ status: 'ready' });
    }
  },

  apply(list) {
    const popped = clean(list?.popped);
    const handover = clean(list?.handover);
    const s = get();
    if (s.status === 'ready' && sameList(s.popped, popped) && sameList(s.handover, handover)) return;
    set({ popped, handover, status: 'ready' });
  },
}));

/** Whether this window holds the session: its own in a session window; in the main window every session that is not out. */
export function hostsHere(conversationId: string, popped: readonly string[] = useWindowsStore.getState().popped): boolean {
  const own = sessionWindowId();
  if (own !== undefined) return conversationId === own;
  return !popped.includes(conversationId);
}

/** 'here' when this window holds the session, 'elsewhere' when another window does (its own window, or the main window). */
export function useSessionHost(conversationId: string | undefined): 'here' | 'elsewhere' {
  return useWindowsStore((s) => (!conversationId || hostsHere(conversationId, s.popped) ? 'here' : 'elsewhere'));
}

/** The session is out in a window of its own (the main window's view of it). */
export function useIsPopped(conversationId: string | undefined): boolean {
  return useWindowsStore((s) => !!conversationId && s.popped.includes(conversationId));
}

/**
 * The session a route shows, only when this window holds it: what the palette, the menu's Interrupt / Rename / Close Tab and the account
 * switcher's default act on. The main window showing a popped session's placeholder acts on none.
 */
export function liveConversationId(route: Route, popped: readonly string[] = useWindowsStore.getState().popped): string | undefined {
  const id = routeConversationId(route);
  return id !== undefined && hostsHere(id, popped) ? id : undefined;
}

/** Tests: back to an empty, unloaded store. */
export function resetWindowsStoreForTests(): void {
  useWindowsStore.setState({ popped: [], handover: [], status: 'idle', tookOver: false });
}
