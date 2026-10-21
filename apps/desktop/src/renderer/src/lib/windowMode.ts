// Which kind of window this page is (ARCHITECTURE §6 session and project windows, DESIGN §6.20, §6.21): the main window, the window of one
// session taken out of it, or the window of one project taken out of it with its sessions. Main loads a session window with
// `?popout=<conversationId>` and a project window with `?project=<projectId>` in location.search (plus the sticky `mock` and `theme`
// keys), and its route in the hash. The search part never changes while the page lives — hash navigation leaves it alone — so this is
// read once, the first time anything asks, and holds for the page's whole life.

export type WindowMode = { kind: 'main' } | { kind: 'session'; conversationId: string } | { kind: 'project'; projectId: string };

const MAIN: WindowMode = { kind: 'main' };

/**
 * The mode a location's search part names: `popout=<id>` (a non-empty id) is a session window, `project=<id>` a project window, anything
 * else the main window.
 */
export function readWindowMode(search: string): WindowMode {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const id = params.get('popout')?.trim();
  if (id) return { kind: 'session', conversationId: id };
  const projectId = params.get('project')?.trim();
  return projectId ? { kind: 'project', projectId } : MAIN;
}

let mode: WindowMode | undefined;

/** This page's mode (read from location.search once). */
export function windowMode(): WindowMode {
  if (!mode) mode = typeof window === 'undefined' ? MAIN : readWindowMode(window.location.search);
  return mode;
}

/** The session this page is the window of; undefined in the main window and in a project window. */
export function sessionWindowId(): string | undefined {
  const m = windowMode();
  return m.kind === 'session' ? m.conversationId : undefined;
}

export function isSessionWindow(): boolean {
  return windowMode().kind === 'session';
}

/** The project this page is the window of; undefined in the main window and in a session window. */
export function projectWindowId(): string | undefined {
  const m = windowMode();
  return m.kind === 'project' ? m.projectId : undefined;
}

export function isProjectWindow(): boolean {
  return windowMode().kind === 'project';
}

/** Tests: pretend this page is `next` (undefined: read location.search again on the next call). */
export function setWindowModeForTests(next: WindowMode | undefined): void {
  mode = next;
}
