// Session and project windows as this page sees them (ARCHITECTURE §6 session windows, §4 `windows`): which sessions are out in windows of
// their own (`popped`), which projects are out in windows of their own (`projects`), and which sessions have something waiting for a window
// to take it over (`handover`: parked terminals, exited tabs, a carry). Fed by windows.list() at boot and windows.changed after; main is
// the only source of truth, so an action never writes these lists itself.
//
// Who holds a session: a session window holds its own session and nothing else; a project window holds every session of its project that
// is not out in a window of its own; the main window holds every other session. `hostsHere` / `liveConversationId` are the one place that
// rule is written, so the palette, the menu, the account switcher's default and Back never act on a session another window holds.

import { create } from 'zustand';
import type { WindowsList } from '@shared/sessionWindows';
import { api, errorMessage } from '../lib/api';
import { routeConversationId, type Route } from '../lib/router';
import { projectWindowId, sessionWindowId } from '../lib/windowMode';
import type { LoadStatus } from './appStore';
import { useProjectsStore } from './projectsStore';

export interface WindowsState {
  /** Sessions in windows of their own. */
  popped: string[];
  /** Projects in windows of their own (DESIGN §6.21). */
  projects: string[];
  /** Sessions whose terminals or carry wait for the window that holds them to take them over. */
  handover: string[];
  status: LoadStatus;
  /**
   * A session or project window has taken over what waits for it at boot (its carries and its terminals, lib/sessionHandover): until then
   * it shows its loading skeleton, so its handoff draft and composer are in place before their views mount. Always true in the main window.
   */
  tookOver: boolean;
  load(): Promise<void>;
  /** windows.changed (and the answer of windows.list). */
  apply(list: Partial<WindowsList>): void;
}

/** The lists `hostsHere` reads. */
export type WindowLists = Pick<WindowsState, 'popped' | 'projects'>;

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const clean = (ids: unknown): string[] => (Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === 'string' && x !== ''))] : []);

export const useWindowsStore = create<WindowsState>()((set, get) => ({
  popped: [],
  projects: [],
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
    const projects = clean(list?.projects);
    const handover = clean(list?.handover);
    const s = get();
    if (s.status === 'ready' && sameList(s.popped, popped) && sameList(s.projects, projects) && sameList(s.handover, handover)) return;
    set({ popped, projects, handover, status: 'ready' });
  },
}));

/** The project a session belongs to, as the session list knows it; undefined for one it does not list (yet, or any more). */
export function projectOfConversation(conversationId: string): string | undefined {
  return useProjectsStore.getState().summaries.find((s) => s.conversation.id === conversationId)?.conversation.projectId;
}

/** Whether the project is out in a window of its own (the main window's view of it; in its own window, true). */
export function isProjectOut(projectId: string | undefined, lists: Pick<WindowsState, 'projects'> = useWindowsStore.getState()): boolean {
  return projectId !== undefined && lists.projects.includes(projectId);
}

/**
 * Whether this window holds the session: its own in a session window; in a project window every session of its project that is not out
 * on its own; in the main window every session that is not out and whose project is not out. A session this window does not list yet
 * (its project unknown) counts as the main window's in the main window, and as the project window's own there: the only route to one
 * that a project window lets through is a session just created in it (uiStore projectWindowAllows). The main window shows no session's
 * view while that is undecided (App's RouteView waits for the session list while a project is out).
 */
export function hostsHere(conversationId: string, lists: WindowLists = useWindowsStore.getState()): boolean {
  const own = sessionWindowId();
  if (own !== undefined) return conversationId === own;
  if (lists.popped.includes(conversationId)) return false;
  const project = projectWindowId();
  const of = projectOfConversation(conversationId);
  if (project !== undefined) return of === undefined || of === project;
  return !isProjectOut(of, lists);
}

/** Whether this window shows the project's page (its own window, or the main window while the project is not out). */
export function projectHostsHere(projectId: string, lists: Pick<WindowsState, 'projects'> = useWindowsStore.getState()): boolean {
  if (sessionWindowId() !== undefined) return false;
  const own = projectWindowId();
  if (own !== undefined) return projectId === own;
  return !lists.projects.includes(projectId);
}

/** 'here' when this window holds the session, 'elsewhere' when another window does (its own window, its project's, or the main window). */
export function useSessionHost(conversationId: string | undefined): 'here' | 'elsewhere' {
  // Read for its re-render: a session's project is the session list's.
  useProjectsStore((s) => (conversationId ? s.summaries.find((x) => x.conversation.id === conversationId)?.conversation.projectId : undefined));
  return useWindowsStore((s) => (!conversationId || hostsHere(conversationId, s) ? 'here' : 'elsewhere'));
}

/** The session is out in a window of its own (the main window's view of it). */
export function useIsPopped(conversationId: string | undefined): boolean {
  return useWindowsStore((s) => !!conversationId && s.popped.includes(conversationId));
}

/** The project is out in a window of its own. */
export function useIsProjectOut(projectId: string | undefined): boolean {
  return useWindowsStore((s) => isProjectOut(projectId, s));
}

/**
 * The session a route shows, only when this window holds it: what the palette, the menu's Interrupt / Rename / Close Tab and the account
 * switcher's default act on. The main window showing a popped session's placeholder acts on none.
 */
export function liveConversationId(route: Route, lists: WindowLists = useWindowsStore.getState()): string | undefined {
  const id = routeConversationId(route);
  return id !== undefined && hostsHere(id, lists) ? id : undefined;
}

/** Tests: back to an empty, unloaded store. */
export function resetWindowsStoreForTests(): void {
  useWindowsStore.setState({ popped: [], projects: [], handover: [], status: 'idle', tookOver: false });
}
