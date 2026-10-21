// A whole project in a macOS window of its own (DESIGN §6.21, ARCHITECTURE §6.2 project windows): its sessions — their chats, files,
// terminals and browsers — go with it, and it looks like MuxCode itself, scoped to that project. This is the owner's side of it: open a
// project in its own window, move it back, show its window, and, in the project's window, keep what each of its sessions carries stashed
// in main so a native close (the red button, ⌘W, a crash) gives it all back to the main window.
//
//   - Opening (popOutProject, from the main window): the same checks as a session's move (popOutBlocker for each of its sessions, Save
//     first for every folder its sessions use), then each session it holds with something to carry goes with windows.popOutProject. Once
//     the window is open, what went is cleared here, as for a session (lib/sessionCarry leaveWindow). A session out in a window of its own
//     stays in it.
//   - Moving back: from its window (moveProjectBackToMain: the window closes the guarded way and main comes forward at what it showed),
//     or from the main window (moveProjectBackHere: the window closes, asking first about unsaved edits there — this window says so).
//   - Every act that raises another window is an explicit act of the owner; nothing that merely navigates calls these.

import { PROJECT_CARRIES_MAX, SESSION_CARRY_MAX_CHARS, type SessionCarry } from '@shared/sessionWindows';
import { askSaveFirst } from '../components/windows/SaveFirstDialog';
import { useAppStore } from '../state/appStore';
import { useEditorStore } from '../state/editorStore';
import { useGitStore } from '../state/gitStore';
import { useHandoffStore } from '../state/handoffStore';
import { useProjectsStore } from '../state/projectsStore';
import { useSessionStore } from '../state/sessionStore';
import { useTerminalStore } from '../state/terminalStore';
import { useUiStore } from '../state/uiStore';
import { hostsHere, useWindowsStore } from '../state/windowsStore';
import { api, errorMessage } from './api';
import { formatRoute, routeConversationId, type Route } from './router';
import {
  buildCarry, carryHasFolderState, carryHasOwnState, fitCarry, IN_PREVIEW_MOCK, leaveWindow, popOutBlocker, sessionCwd, STASH_THROTTLE_MS,
  withoutFolderState,
} from './sessionCarry';

/** All of a project's carries, as JSON text, at most this long (main's guard allows four whole carries' worth). */
const PROJECT_CARRIES_MAX_CHARS = SESSION_CARRY_MAX_CHARS * 4;

function projectName(projectId: string): string {
  return useProjectsStore.getState().projects.find((p) => p.id === projectId)?.name.trim() || 'this project';
}

/** The project's sessions this window holds now (its own window: all of them but any out on its own). */
export function heldSessionsOf(projectId: string): string[] {
  return useProjectsStore.getState().summaries.filter((s) => s.conversation.projectId === projectId && hostsHere(s.conversation.id))
    .map((s) => s.conversation.id);
}

/** The route `route` is, when it is the project's own: its page, or a session of it this window holds. */
export function projectRouteOf(projectId: string, route: Route): string | undefined {
  if (route.name === 'workspace') return route.projectId === projectId ? formatRoute(route) : undefined;
  const id = routeConversationId(route);
  if (id === undefined) return undefined;
  const summary = useProjectsStore.getState().summaries.find((s) => s.conversation.id === id);
  return summary?.conversation.projectId === projectId && hostsHere(id) ? formatRoute(route) : undefined;
}

/** Why the project cannot move to a window of its own right now, or undefined (the same reasons as a session's, for any of its sessions). */
export function projectPopOutBlocker(projectId: string, preview = IN_PREVIEW_MOCK): string | undefined {
  if (preview) return 'Not available in the preview';
  for (const id of heldSessionsOf(projectId)) {
    const blocked = popOutBlocker(id, false);
    if (blocked) return blocked;
  }
  return undefined;
}

/**
 * Which session carries each folder's state (its commit message and open files, shared by every session in it): the session on screen when
 * it works in that folder, else the first of `ids` that does. Every other session's carry leaves the folder's state out, so it goes once.
 */
export function folderCarriers(ids: readonly string[], shown: string | undefined): Map<string, string> {
  const carriers = new Map<string, string>();
  const shownCwd = shown !== undefined && ids.includes(shown) ? sessionCwd(shown) : undefined;
  if (shown !== undefined && shownCwd) carriers.set(shownCwd, shown);
  for (const id of ids) {
    const cwd = sessionCwd(id);
    if (cwd && !carriers.has(cwd)) carriers.set(cwd, id);
  }
  return carriers;
}

/** A held session's carry as a project carries it: fitted, with its folder's state only when it is that folder's carrier. */
function projectCarry(id: string, carriers: ReadonlyMap<string, string>): SessionCarry {
  const carry = fitCarry(buildCarry(id));
  const cwd = sessionCwd(id);
  return cwd && carriers.get(cwd) === id ? carry : withoutFolderState(carry);
}

/** Whether a session goes with a project's carries: the one on screen, one with state of its own, or its folder's carrier with folder state. */
function carriesSomething(id: string, carry: SessionCarry, shown: string | undefined): boolean {
  return id === shown || carryHasOwnState(carry) || carryHasFolderState(carry);
}

/**
 * The order a project's carries are kept in when they do not all fit: the session on screen, then the sessions with state of their own,
 * then the folders' carriers with nothing but the folder's state.
 */
const carryRank = (id: string, carry: SessionCarry, shown: string | undefined): number =>
  (id === shown ? 0 : carryHasOwnState(carry) ? 1 : 2);

/** The project's carries within main's bounds, in carryRank's order (the list order within a rank), while they fit. */
function fitProjectCarries(entries: [string, SessionCarry][]): Record<string, SessionCarry> {
  const out: Record<string, SessionCarry> = {};
  let size = 2;
  for (const [id, carry] of entries) {
    if (Object.keys(out).length >= PROJECT_CARRIES_MAX) break;
    const next = JSON.stringify(carry).length + JSON.stringify(id).length + 2;
    if (size + next > PROJECT_CARRIES_MAX_CHARS) continue;   // left here: it stays with this window's stores
    out[id] = carry;
    size += next;
  }
  return out;
}

/** Where the project window opens, and for a drag let go where nothing took it, whether its point was outside this page (as a session's). */
export interface ProjectPopOutRequest {
  at?: 'cursor';
  outside?: true;
  pointerLeft?: boolean;
}

/**
 * The owner moves a project out of this (the main) window into a window of its own: unsaved edits in its sessions' folders are saved
 * first (the owner is asked), each session's carry goes with it, and once the window is open what went is cleared here. Resolves main's
 * answer, or undefined when it did not open (refused, cancelled at the Save-first question, or failed: the owner is told why).
 */
export async function popOutProject(projectId: string, o: ProjectPopOutRequest = {}): Promise<{ opened: boolean; focused?: boolean } | undefined> {
  const blocked = projectPopOutBlocker(projectId);
  if (blocked) {
    useAppStore.getState().pushNotice({ level: 'info', message: blocked });
    return undefined;
  }
  let place: { at?: 'cursor'; outside?: true } = { ...(o.at ? { at: o.at } : {}), ...(o.outside ? { outside: o.outside } : {}) };
  const sessions = heldSessionsOf(projectId);
  const project = useProjectsStore.getState().projects.find((p) => p.id === projectId);
  // Save first (DESIGN §6.20): unsaved edits in any of its folders live in this window's editor and cannot go with it.
  const cwds = [...new Set([...(project ? [project.path] : []), ...sessions.map((id) => sessionCwd(id)).filter((c): c is string => !!c)])];
  if (useEditorStore.getState().dirtyTabs().some((t) => cwds.includes(t.cwd))) {
    if (o.outside && !o.pointerLeft) return undefined;   // let go over this window, or Esc: nothing opens, so nothing to ask
    const name = projectName(projectId);
    const saved = await askSaveFirst({ cwds, projectName: name, title: name, moving: 'project' });
    if (!saved) return undefined;
    place = {};   // the pointer is on the question by now: beside the main window, not under it
  }
  const route = projectRouteOf(projectId, useUiStore.getState().route);
  const shown = route !== undefined ? routeConversationId(useUiStore.getState().route) : undefined;
  const carriers = folderCarriers(sessions, shown);
  const built = sessions.map((id) => [id, projectCarry(id, carriers)] as [string, SessionCarry])
    .filter(([id, carry]) => carriesSomething(id, carry, shown))
    .map((entry, i) => ({ entry, i, rank: carryRank(entry[0], entry[1], shown) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.entry);
  const carries = fitProjectCarries(built);
  const left = built.length - Object.keys(carries).length;
  if (left > 0) console.warn(`[windows] ${left} of ${built.length} carries did not fit the project's move; they stay in this window`);
  try {
    const result = await api.windows.popOutProject(projectId, { ...place, ...(route ? { hash: route } : {}), carries });
    if (result.opened) {
      const leaving = new Set(sessions);
      for (const [id, carry] of Object.entries(carries)) leaveWindow(id, carry, leaving);
      // Every session that went, carried or not: its terminals are its window's now (main parked them).
      for (const id of sessions) useTerminalStore.getState().forget(id);
    }
    return result;
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: `Couldn’t open “${projectName(projectId)}” in its own window.`, detail: errorMessage(err) });
    return undefined;
  }
}

function failed(message: string, err: unknown): void {
  useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });
}

/** Raises the project's window at `hash` (a route of the project); a project that is not out, the main window at its page. */
export async function showProjectWindow(projectId: string, hash?: string): Promise<boolean> {
  try {
    return await api.windows.focusProject(projectId, hash === undefined ? undefined : { hash });
  } catch (err) {
    failed("Couldn't show that window", err);
    return false;
  }
}

/**
 * Move back to main window, from the project's own window: it closes the same guarded way as its red button (unsaved edits ask first,
 * and Cancel keeps it), then the main window comes forward at what this window shows.
 */
export async function moveProjectBackToMain(projectId: string): Promise<void> {
  const route = projectRouteOf(projectId, useUiStore.getState().route);
  try {
    await api.windows.dockProject(projectId, { show: true, ...(route ? { hash: route } : {}) });
  } catch (err) {
    failed("Couldn't move the project back", err);
  }
}

/** How long the main window says a Move back here waits on the project window's unsaved-edits question (unless it is back first). */
export const PROJECT_ASKS_NOTICE_MS = 15_000;
const projectsAsking = new Map<string, { stop(o?: { dismiss?: boolean }): void }>();
const ASKS_DETAIL = {
  moveBack: 'Save or discard them there, and it comes back here.',
  quit: 'Save or discard them there, then quit again.',
} as const;

/**
 * The main window says a project's window is asking about its unsaved edits (as sayWindowAsks does for a session's): the question is in
 * that window, maybe on another desktop, so this window says so, with Show window. One notice per project; it goes once the project is
 * back here.
 */
export function sayProjectWindowAsks(projectId: string, about: keyof typeof ASKS_DETAIL): void {
  projectsAsking.get(projectId)?.stop({ dismiss: true });
  if (!useWindowsStore.getState().projects.includes(projectId)) return;
  const noticeId = useAppStore.getState().pushNotice({
    level: 'info',
    message: `“${projectName(projectId)}” has unsaved edits in its window`,
    detail: ASKS_DETAIL[about],
    action: { label: 'Show window', run: () => void showProjectWindow(projectId) },
    timeoutMs: PROJECT_ASKS_NOTICE_MS,
  });
  const offs: (() => void)[] = [];
  const entry = {
    stop(o: { dismiss?: boolean } = {}) {
      for (const off of offs.splice(0)) off();
      if (projectsAsking.get(projectId) === entry) projectsAsking.delete(projectId);
      if (o.dismiss) useAppStore.getState().dismissNotice(noticeId);
    },
  };
  projectsAsking.set(projectId, entry);
  offs.push(
    useWindowsStore.subscribe((s) => {
      if (!s.projects.includes(projectId)) entry.stop({ dismiss: true });
    }),
    useAppStore.subscribe((s) => {
      if (!s.notices.some((n) => n.id === noticeId)) entry.stop();
    }),
  );
}

/**
 * Move back here, from the main window (the project's card, its group's menu): its window closes, asking first about unsaved edits there,
 * and its sessions are back here, where the owner already is. When that window keeps itself open to ask, this window says so.
 */
export async function moveProjectBackHere(projectId: string): Promise<void> {
  try {
    const answer = await api.windows.dockProject(projectId);
    if (answer?.refused) sayProjectWindowAsks(projectId, 'moveBack');
  } catch (err) {
    failed("Couldn't move the project back", err);
  }
}

/**
 * A project window keeps the carries of the sessions it holds in main as they change: at once after a quiet spell, then at most every
 * STASH_THROTTLE_MS, each session's only when it changed, and once more on beforeunload and pagehide. A session is stashed while it has
 * something to carry: state of its own (a draft, chips, a handoff, terminal tabs), its folder's commit message or open files (one session
 * per folder carries them, folderCarriers; the carriers go first), or — the one on screen — its route (so a Move back from the menu lands
 * main on it). One that had a stash and no longer has anything to carry is taken back (windows.takeCarry, which only the session's host
 * may call, removes it): nothing of it is left to come back, and main's store — 64 carries for every window together — holds about as
 * many carries as this window has sessions with something in them, never one per session it ever showed. A stash main refuses (no room:
 * every carry waiting holds something) is tried again with the next change and at the unload flush. The held sessions are read again when
 * the session list changes (a carrier archived elsewhere hands its folder to the next). Started once the window took its sessions over.
 * Returns a stop function.
 */
export function startProjectCarryStash(projectId: string, now: () => number = () => Date.now()): () => void {
  const last = new Map<string, string>();
  let lastSent = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    lastSent = now();
    const held = new Set(heldSessionsOf(projectId));
    for (const id of [...last.keys()]) if (!held.has(id)) last.delete(id);   // left (out on its own, or gone): not this window's to stash
    const shown = routeConversationId(useUiStore.getState().route);
    const carriers = folderCarriers([...held], shown);
    const carrying = new Set(carriers.values());
    // The folders' carriers first: a new carrier's stash lands before the old one's stash without the folder's state.
    const order = [...held].sort((a, b) => Number(carrying.has(b)) - Number(carrying.has(a)));
    for (const id of order) {
      const carry = projectCarry(id, carriers);
      if (!carriesSomething(id, carry, shown)) {
        // Nothing left to carry: a stash it had is taken back, so it neither comes back stale nor holds a place in main's store.
        if (last.has(id)) {
          last.delete(id);
          api.windows.takeCarry(id).catch((err: unknown) => console.warn('[windows] taking back a stash failed', errorMessage(err)));
        }
        continue;
      }
      const json = JSON.stringify(carry);
      if (last.get(id) === json) continue;
      last.set(id, json);
      api.windows.stash(id, carry).catch((err: unknown) => {
        last.delete(id);   // try again with the next change
        console.warn('[windows] stash failed', errorMessage(err));
      });
    }
  };
  const schedule = () => {
    if (timer !== undefined) return;
    timer = setTimeout(send, Math.max(0, lastSent + STASH_THROTTLE_MS - now()));
  };
  const offs = [
    useSessionStore.subscribe((s, p) => {
      if (s.drafts !== p.drafts || s.attachments !== p.attachments) schedule();
    }),
    useGitStore.subscribe((s, p) => {
      if (s.commitMessages !== p.commitMessages) schedule();
    }),
    useHandoffStore.subscribe((s, p) => {
      if (s.draft !== p.draft) schedule();
    }),
    useTerminalStore.subscribe((s, p) => {
      if (s.groups !== p.groups || s.sessions !== p.sessions) schedule();
    }),
    useUiStore.subscribe((s, p) => {
      if (s.route !== p.route || s.terminalOpen !== p.terminalOpen || s.browserDockOpen !== p.browserDockOpen) schedule();
    }),
    useEditorStore.subscribe((s, p) => {
      if (s.byCwd !== p.byCwd) schedule();
    }),
    useWindowsStore.subscribe((s, p) => {
      if (s.popped !== p.popped) schedule();
    }),
    useProjectsStore.subscribe((s, p) => {
      if (s.summaries !== p.summaries) schedule();
    }),
  ];
  const flush = () => send();
  window.addEventListener('beforeunload', flush);
  window.addEventListener('pagehide', flush);
  send();
  return () => {
    for (const off of offs) off();
    window.removeEventListener('beforeunload', flush);
    window.removeEventListener('pagehide', flush);
    if (timer !== undefined) clearTimeout(timer);
  };
}

/** Tests: forget the notices that watch a project's window. */
export function resetProjectWindowsForTests(): void {
  for (const entry of [...projectsAsking.values()]) entry.stop();
}
