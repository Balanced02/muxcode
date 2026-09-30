// Which kind of window this page is (ARCHITECTURE §6 session windows, DESIGN §6.20): the main window, or the window of one session taken
// out of it. Main loads a session window with `?popout=<conversationId>` in location.search (plus the sticky `mock` and `theme` keys),
// and its route in the hash. The search part never changes while the page lives — hash navigation leaves it alone — so this is read
// once, the first time anything asks, and holds for the page's whole life.

export type WindowMode = { kind: 'main' } | { kind: 'session'; conversationId: string };

const MAIN: WindowMode = { kind: 'main' };

/** The mode a location's search part names: `popout=<id>` (a non-empty id) is a session window, anything else the main window. */
export function readWindowMode(search: string): WindowMode {
  const id = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('popout')?.trim();
  return id ? { kind: 'session', conversationId: id } : MAIN;
}

let mode: WindowMode | undefined;

/** This page's mode (read from location.search once). */
export function windowMode(): WindowMode {
  if (!mode) mode = typeof window === 'undefined' ? MAIN : readWindowMode(window.location.search);
  return mode;
}

/** The session this page is the window of; undefined in the main window. */
export function sessionWindowId(): string | undefined {
  const m = windowMode();
  return m.kind === 'session' ? m.conversationId : undefined;
}

export function isSessionWindow(): boolean {
  return windowMode().kind === 'session';
}

/** Tests: pretend this page is `next` (undefined: read location.search again on the next call). */
export function setWindowModeForTests(next: WindowMode | undefined): void {
  mode = next;
}
