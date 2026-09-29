// Which window hosts which session (docs/ARCHITECTURE.md §5.10 session windows). Pure: index.ts owns the BrowserWindows and tells the
// registry about them; everything that asks "where is this session shown" asks here.
//
// Windows are named by their owner key, `String(webContents.id)`, the key HandlerScope uses too. There are two kinds: the main window
// (at most one) and session windows (at most one per session). A session with no window of its own is hosted by the main window, so
// `hostOwner` is the one answer to "which window may take this session's terminals and carry": its own window, else main, else nobody
// (null: main is closed and the session is not out).

export type WindowRole = { kind: 'main' } | { kind: 'session'; conversationId: string };

export interface WindowRegistry {
  /** The main window is `owner` from now on (a re-created or reloaded main keeps or replaces it). Throws for a session window's owner. */
  setMain(owner: string): void;
  /** `owner` is the window of this session. Throws when the session is out already or the owner has a role. */
  addSession(owner: string, conversationId: string): void;
  roleOf(owner: string): WindowRole | undefined;
  /** The owner of the session's own window; undefined when it is not out (the main window hosts it). */
  hostOf(conversationId: string): string | undefined;
  /** The window that hosts the session: its own, else the main window; null when it is not out and there is no main window. */
  hostOwner(conversationId: string): string | null;
  mainOwner(): string | null;
  /** The sessions in windows of their own, in the order they went out. */
  popped(): string[];
  /** A window went away. Returns the role it had (undefined for an unknown owner). */
  remove(owner: string): WindowRole | undefined;
  /** A window of the app took the focus. */
  noteFocus(owner: string): void;
  /** The last focused window that is still open (a second launch raises it); null when none is. */
  lastFocused(): string | null;
  /** Called once per change of the windows or their sessions (not for focus). Returns an unsubscribe function. */
  onChange(cb: () => void): () => void;
}

export function createWindowRegistry(): WindowRegistry {
  let main: string | null = null;
  const sessionByOwner = new Map<string, string>();
  const ownerBySession = new Map<string, string>();
  /** Focus order, the most recent last; only open windows. */
  const focus: string[] = [];
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const cb of [...listeners]) cb();
  };
  const dropFocus = (owner: string) => {
    const i = focus.indexOf(owner);
    if (i >= 0) focus.splice(i, 1);
  };

  return {
    setMain(owner) {
      if (sessionByOwner.has(owner)) throw new Error(`Window ${owner} already shows a session`);
      if (main === owner) return;
      if (main !== null) dropFocus(main);
      main = owner;
      changed();
    },
    addSession(owner, conversationId) {
      if (ownerBySession.has(conversationId)) throw new Error(`Session ${conversationId} is already in a window of its own`);
      if (owner === main || sessionByOwner.has(owner)) throw new Error(`Window ${owner} already has a role`);
      sessionByOwner.set(owner, conversationId);
      ownerBySession.set(conversationId, owner);
      changed();
    },
    roleOf(owner) {
      if (owner === main) return { kind: 'main' };
      const conversationId = sessionByOwner.get(owner);
      return conversationId === undefined ? undefined : { kind: 'session', conversationId };
    },
    hostOf: (conversationId) => ownerBySession.get(conversationId),
    hostOwner: (conversationId) => ownerBySession.get(conversationId) ?? main,
    mainOwner: () => main,
    popped: () => [...ownerBySession.keys()],
    remove(owner) {
      dropFocus(owner);
      if (owner === main) {
        main = null;
        changed();
        return { kind: 'main' };
      }
      const conversationId = sessionByOwner.get(owner);
      if (conversationId === undefined) return undefined;
      sessionByOwner.delete(owner);
      ownerBySession.delete(conversationId);
      changed();
      return { kind: 'session', conversationId };
    },
    noteFocus(owner) {
      if (owner !== main && !sessionByOwner.has(owner)) return;
      dropFocus(owner);
      focus.push(owner);
    },
    lastFocused: () => focus.at(-1) ?? null,
    onChange(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}
