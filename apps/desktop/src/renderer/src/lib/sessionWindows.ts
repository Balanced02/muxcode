// The owner's session-window acts (DESIGN §6.20, ARCHITECTURE §6 session windows): show a session's window, move a session back to the
// main window. Each is an explicit act of the owner — a button, a menu item, a key — so each may bring a window forward, and with it
// switch to the desktop that window is on. Nothing that merely navigates (a click on a row, a key that changes tabs, a promise that
// settles) calls these: the main window shows a popped session's card instead (PoppedPlaceholder), and only the card's buttons raise it.

import type { MenuAction } from '@shared/ipc';
import { useAppStore } from '../state/appStore';
import { useProjectsStore } from '../state/projectsStore';
import { useSessionStore } from '../state/sessionStore';
import { useWindowsStore } from '../state/windowsStore';
import { api, errorMessage } from './api';
import { sessionGone } from './sessionGone';

function failed(message: string, err: unknown): void {
  useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });
}

/** Raises the window that holds the session (its own, else the main window) at `hash`, a route of that session. */
export async function showSessionWindow(conversationId: string, hash?: string): Promise<boolean> {
  try {
    return await api.windows.focus(conversationId, hash === undefined ? undefined : { hash });
  } catch (err) {
    failed("Couldn't show that window", err);
    return false;
  }
}

/**
 * Move back to main window, from the session's own window: the window closes the same guarded way as its red button (unsaved edits ask
 * first, and Cancel keeps it), then the main window comes forward at the session.
 */
export async function moveBackToMain(conversationId: string): Promise<void> {
  try {
    await api.windows.dock(conversationId, { show: true });
  } catch (err) {
    failed("Couldn't move the session back", err);
  }
}

/** How long the main window says a Move back here waits on the session window's unsaved-edits question (unless it is back first). */
export const MOVE_BACK_ASKS_NOTICE_MS = 15_000;

/**
 * The "has unsaved edits in its window" notice of each session, while it shows: at most one per session, whatever the number of clicks
 * (or quits) that asked again, with what watches it (`stop`: the watch ends, and the notice goes too when `dismiss`).
 */
const windowsAsking = new Map<string, { noticeId: string; stop(o?: { dismiss?: boolean }): void }>();

/** What the owner does next, by what the session's window keeps from happening while it asks. */
const ASKS_DETAIL = {
  moveBack: 'Save or discard them there, and it comes back here.',
  quit: 'Save or discard them there, then quit again.',
} as const;

/**
 * The main window says a session's window is asking about its unsaved edits (DESIGN §6.20): the question is in that window, maybe on
 * another desktop or minimised, so this window says so rather than seeming to have done nothing, with Show window (an act of the owner).
 * `moveBack`: a [Move back here] it kept waiting; `quit`: a quit it called off (window.quitRefused, sent only when that window is not
 * the one the owner is in). One notice per session: a newer one replaces it. It goes once the session is back here; what watches for
 * that ends with the notice, however it goes (back, timed out, closed, pushed out by newer notices).
 */
export function sayWindowAsks(conversationId: string, about: keyof typeof ASKS_DETAIL): void {
  windowsAsking.get(conversationId)?.stop({ dismiss: true });
  // Back already (answered there at once): nothing to say.
  if (!useWindowsStore.getState().popped.includes(conversationId)) return;
  const title = (useProjectsStore.getState().summaries.find((s) => s.conversation.id === conversationId)?.conversation
    ?? useSessionStore.getState().sessions[conversationId]?.conversation)?.title.trim();
  const noticeId = useAppStore.getState().pushNotice({
    level: 'info',
    message: `${title ? `“${title}”` : 'That session'} has unsaved edits in its window`,
    detail: ASKS_DETAIL[about],
    action: { label: 'Show window', run: () => void showSessionWindow(conversationId) },
    timeoutMs: MOVE_BACK_ASKS_NOTICE_MS,
  });
  const offs: (() => void)[] = [];
  const entry = {
    noticeId,
    stop(o: { dismiss?: boolean } = {}) {
      for (const off of offs.splice(0)) off();
      if (windowsAsking.get(conversationId) === entry) windowsAsking.delete(conversationId);
      if (o.dismiss) useAppStore.getState().dismissNotice(noticeId);
    },
  };
  windowsAsking.set(conversationId, entry);
  offs.push(
    useWindowsStore.subscribe((s) => {
      if (!s.popped.includes(conversationId)) entry.stop({ dismiss: true });   // back (answered there, or closed another way)
    }),
    useAppStore.subscribe((s) => {
      if (!s.notices.some((n) => n.id === noticeId)) entry.stop();   // timed out, closed, or pushed out by newer notices
    }),
  );
}

/**
 * Move back here, from the main window's card for a session that is out (or its row's Move Back to Main Window): its window closes
 * (asking first about unsaved edits, in that window), and the session is back in the main window, which is already where the owner is.
 * When that window keeps itself open to ask, the question is on its desktop, maybe not this one: this window says so, with Show window
 * (DESIGN §6.20), rather than seeming to do nothing. One notice per session: a click while it shows (each asks again there) replaces it
 * with a fresh one, never a second. It goes once the session is back; what watches for that ends with the notice, however it goes (back,
 * timed out, closed, pushed out by newer notices), so a Cancel there leaves nothing behind here. A session archived or deleted while
 * out says nothing: nothing of it comes back here (main answers its dock without closing anything, and its card offers no Move back).
 */
export async function moveBackHere(conversationId: string): Promise<void> {
  try {
    const answer = await api.windows.dock(conversationId);
    if (!answer?.refused || sessionGone(conversationId)) return;
    sayWindowAsks(conversationId, 'moveBack');
  } catch (err) {
    failed("Couldn't move the session back", err);
  }
}

/**
 * A new session started in a session window (⌘⇧N, its palette, File › New Session) opens in a window of its own beside this one, on this
 * desktop (DESIGN §6.20, owner question 6): working on one piece of work in a window never pulls the owner back to the main window's
 * desktop. It has nothing to carry yet. If it cannot open (MuxCode is quitting, say), the main window shows it instead, brought forward,
 * as any other session this window cannot show.
 */
export async function openNewSessionBeside(conversationId: string): Promise<void> {
  try {
    const result = await api.windows.popOut(conversationId, { near: 'self' });
    if (result.opened || result.focused) return;
  } catch (err) {
    console.warn('[windows] new session beside failed', errorMessage(err));
  }
  await showMainWindow({ hash: `#/s/${encodeURIComponent(conversationId)}` });
}

/**
 * A session window hands the main window an app page (`hash`) or an app-level action (New project): the main window comes forward — an
 * act of the owner — and does it there (DESIGN §6.20).
 */
export async function showMainWindow(o: { hash?: string; action?: MenuAction }): Promise<void> {
  try {
    await api.windows.showMain(o);
  } catch (err) {
    console.warn('[windows] showMain failed', errorMessage(err));
  }
}
