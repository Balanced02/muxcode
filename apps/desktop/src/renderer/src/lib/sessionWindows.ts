// The owner's session-window acts (DESIGN §6.20, ARCHITECTURE §6 session windows): show a session's window, move a session back to the
// main window. Each is an explicit act of the owner — a button, a menu item, a key — so each may bring a window forward, and with it
// switch to the desktop that window is on. Nothing that merely navigates (a click on a row, a key that changes tabs, a promise that
// settles) calls these: the main window shows a popped session's card instead (PoppedPlaceholder), and only the card's buttons raise it.

import type { MenuAction } from '@shared/ipc';
import { useAppStore } from '../state/appStore';
import { useProjectsStore } from '../state/projectsStore';
import { useWindowsStore } from '../state/windowsStore';
import { api, errorMessage } from './api';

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
 * Move back here, from the main window's card for a session that is out (or its row's Move Back to Main Window): its window closes
 * (asking first about unsaved edits, in that window), and the session is back in the main window, which is already where the owner is.
 * When that window keeps itself open to ask, the question is on its desktop, maybe not this one: this window says so, with Show window
 * (DESIGN §6.20), rather than seeming to do nothing.
 */
export async function moveBackHere(conversationId: string): Promise<void> {
  try {
    const answer = await api.windows.dock(conversationId);
    if (answer?.refused) {
      const title = useProjectsStore.getState().summaries.find((s) => s.conversation.id === conversationId)?.conversation.title.trim();
      const id = useAppStore.getState().pushNotice({
        level: 'info',
        message: `${title ? `“${title}”` : 'That session'} has unsaved edits in its window`,
        detail: 'Save or discard them there, and it comes back here.',
        action: { label: 'Show window', run: () => void showSessionWindow(conversationId) },
        timeoutMs: MOVE_BACK_ASKS_NOTICE_MS,
      });
      // It goes early once the session is back (answered there, or its window closed another way).
      const off = useWindowsStore.subscribe((s) => {
        if (s.popped.includes(conversationId)) return;
        off();
        useAppStore.getState().dismissNotice(id);
      });
    }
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
