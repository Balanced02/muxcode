// Which window hosts which session (docs/ARCHITECTURE.md §5.10 session and project windows). Pure: index.ts owns the BrowserWindows and
// tells the registry about them; everything that asks "where is this session shown" asks here.
//
// Windows are named by their owner key, `String(webContents.id)`, the key HandlerScope uses too. There are three kinds: the main window
// (at most one), session windows (at most one per session) and project windows (at most one per project). A session's host is, in this
// order: its own window; else its project's window, while that project is out; else the main window. So `hostOwner` is the one answer to
// "which window may take this session's terminals and carry" (null: main is closed and neither the session nor its project is out).

export type WindowRole = { kind: 'main' } | { kind: 'session'; conversationId: string } | { kind: 'project'; projectId: string };

export interface WindowRegistryOptions {
  /** The project a session belongs to (undefined for an unknown id): a session of a project that is out is that window's. */
  projectOf?(conversationId: string): string | undefined;
}

export interface WindowRegistry {
  /** The main window is `owner` from now on (a re-created or reloaded main keeps or replaces it). Throws for a session or project window's owner. */
  setMain(owner: string): void;
  /** `owner` is the window of this session. Throws when the session is out already or the owner has a role. */
  addSession(owner: string, conversationId: string): void;
  /** `owner` is the window of this project. Throws when the project is out already or the owner has a role. */
  addProject(owner: string, projectId: string): void;
  roleOf(owner: string): WindowRole | undefined;
  /** The owner of the session's own window; undefined when it is not out (its project's window, or the main window, hosts it). */
  hostOf(conversationId: string): string | undefined;
  /** The owner of the project's window; undefined when it is not out. */
  projectHostOf(projectId: string): string | undefined;
  /** The owner of the window of the session's project, while that project is out (whether or not the session is out itself). */
  projectWindowOf(conversationId: string): string | undefined;
  /** The window that hosts the session: its own, else its project's, else the main window; null when none of them exists. */
  hostOwner(conversationId: string): string | null;
  mainOwner(): string | null;
  /** The sessions in windows of their own, in the order they went out. */
  popped(): string[];
  /** The projects in windows of their own, in the order they went out. */
  projects(): string[];
  /** A window went away. Returns the role it had (undefined for an unknown owner). */
  remove(owner: string): WindowRole | undefined;
  /** A window of the app took the focus. */
  noteFocus(owner: string): void;
  /** The last focused window that is still open (a second launch raises it); null when none is. */
  lastFocused(): string | null;
  /** Called once per change of the windows or their sessions (not for focus). Returns an unsubscribe function. */
  onChange(cb: () => void): () => void;
}

export function createWindowRegistry(o: WindowRegistryOptions = {}): WindowRegistry {
  let main: string | null = null;
  const sessionByOwner = new Map<string, string>();
  const ownerBySession = new Map<string, string>();
  const projectByOwner = new Map<string, string>();
  const ownerByProject = new Map<string, string>();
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
  const hasRole = (owner: string) => owner === main || sessionByOwner.has(owner) || projectByOwner.has(owner);
  const projectWindowOf = (conversationId: string): string | undefined => {
    if (ownerByProject.size === 0) return undefined;
    const projectId = o.projectOf?.(conversationId);
    return projectId === undefined ? undefined : ownerByProject.get(projectId);
  };

  return {
    setMain(owner) {
      if (sessionByOwner.has(owner) || projectByOwner.has(owner)) throw new Error(`Window ${owner} already shows a session or a project`);
      if (main === owner) return;
      if (main !== null) dropFocus(main);
      main = owner;
      changed();
    },
    addSession(owner, conversationId) {
      if (ownerBySession.has(conversationId)) throw new Error(`Session ${conversationId} is already in a window of its own`);
      if (hasRole(owner)) throw new Error(`Window ${owner} already has a role`);
      sessionByOwner.set(owner, conversationId);
      ownerBySession.set(conversationId, owner);
      changed();
    },
    addProject(owner, projectId) {
      if (ownerByProject.has(projectId)) throw new Error(`Project ${projectId} is already in a window of its own`);
      if (hasRole(owner)) throw new Error(`Window ${owner} already has a role`);
      projectByOwner.set(owner, projectId);
      ownerByProject.set(projectId, owner);
      changed();
    },
    roleOf(owner) {
      if (owner === main) return { kind: 'main' };
      const conversationId = sessionByOwner.get(owner);
      if (conversationId !== undefined) return { kind: 'session', conversationId };
      const projectId = projectByOwner.get(owner);
      return projectId === undefined ? undefined : { kind: 'project', projectId };
    },
    hostOf: (conversationId) => ownerBySession.get(conversationId),
    projectHostOf: (projectId) => ownerByProject.get(projectId),
    projectWindowOf,
    hostOwner: (conversationId) => ownerBySession.get(conversationId) ?? projectWindowOf(conversationId) ?? main,
    mainOwner: () => main,
    popped: () => [...ownerBySession.keys()],
    projects: () => [...ownerByProject.keys()],
    remove(owner) {
      dropFocus(owner);
      if (owner === main) {
        main = null;
        changed();
        return { kind: 'main' };
      }
      const conversationId = sessionByOwner.get(owner);
      if (conversationId !== undefined) {
        sessionByOwner.delete(owner);
        ownerBySession.delete(conversationId);
        changed();
        return { kind: 'session', conversationId };
      }
      const projectId = projectByOwner.get(owner);
      if (projectId === undefined) return undefined;
      projectByOwner.delete(owner);
      ownerByProject.delete(projectId);
      changed();
      return { kind: 'project', projectId };
    },
    noteFocus(owner) {
      if (!hasRole(owner)) return;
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
