// The owner's session-window acts (DESIGN §6.20, ARCHITECTURE §6 session windows): show a session's window, move a session back to the
// main window. Each is an explicit act of the owner — a button, a menu item, a key — so each may bring a window forward, and with it
// switch to the desktop that window is on. Nothing that merely navigates (a click on a row, a key that changes tabs, a promise that
// settles) calls these: the main window shows a popped session's card instead (PoppedPlaceholder), and only the card's buttons raise it.

import type { MenuAction } from '@shared/ipc';
import { useAppStore } from '../state/appStore';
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

/**
 * Move back here, from the main window's card for a session that is out: its window closes (asking first about unsaved edits, in that
 * window), and the session is back in the main window, which is already where the owner is.
 */
export async function moveBackHere(conversationId: string): Promise<void> {
  try {
    await api.windows.dock(conversationId);
  } catch (err) {
    failed("Couldn't move the session back", err);
  }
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
