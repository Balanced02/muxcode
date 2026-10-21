// Which windows hear which event (docs/ARCHITECTURE.md §5.10 session and project windows). Pure: index.ts builds the context from the
// window registry and the services' scopes, and the event sender asks here per event.
//
// Today every window gets every event. With session windows that would clone every session's streaming transcript, every terminal's
// bytes and every 60 fps browser frame into every window, and toast every notice everywhere. So:
//   terminal.*                        the window that holds the terminal; nobody while it is parked; every window for an id nobody knows
//   session.items, session.background the main window, the session's own window and its project's window (never another one)
//   browser.frame, agentActivity      the windows watching that session; every window when none is
//   notice about a session            the window that holds it, else the focused window; any other notice the focused window, else main
//   session.open                      the window that holds the session; routines.open the main window; menu the focused window, else main
// A session's holder is its own window, else its project's window while that project is out, else the main window (hostOwnerIn).
//   window.navigate, quitRefused      nobody: they are only ever sent to one window, by name
//   everything else                   every window (small, and the "2 need you" pill reads session.state and the summaries)

import type { MuxEvent } from '@shared/ipc';

/** Every window, or exactly these owners (possibly none). */
export type Audience = 'all' | ReadonlySet<string>;

export interface AudienceContext {
  /** The main window's owner; null while it is closed. */
  main: string | null;
  /** The app window that has the focus (never an overlay or a page-snapshot window); null when none has. */
  focused: string | null;
  /** The owner of the session's own window; undefined while it is in the main window or its project's window. */
  sessionWindowOf(conversationId: string): string | undefined;
  /** The owner of the window of the session's project, while that project is out; undefined otherwise. */
  projectWindowOf(conversationId: string): string | undefined;
  /** Who holds a terminal: its owner; null when no window does (parked, waiting to be taken over); undefined for an id nobody knows. */
  terminalOwner(terminalId: string): string | null | undefined;
  /** The owners watching the session's in-app browser (browser.watch). */
  browserWatchers(conversationId: string): readonly string[];
  /** The owners watching the session's agents (conversations.watchAgents). */
  agentWatchers(conversationId: string): readonly string[];
}

const NOBODY: ReadonlySet<string> = new Set();
const only = (...owners: (string | null | undefined)[]): ReadonlySet<string> =>
  new Set(owners.filter((o): o is string => typeof o === 'string'));
const watchersOr = (owners: readonly string[]): Audience => (owners.length ? new Set(owners) : 'all');

/** The window that holds a session: its own window, else its project's window, else the main window; null when none exists. */
export function hostOwnerIn(ctx: AudienceContext, conversationId: string): string | null {
  return ctx.sessionWindowOf(conversationId) ?? ctx.projectWindowOf(conversationId) ?? ctx.main;
}

export function eventAudience(e: MuxEvent, ctx: AudienceContext): Audience {
  switch (e.type) {
    case 'terminal.data':
    case 'terminal.exit':
    case 'terminal.limit':
    case 'terminal.typedIn': {
      const owner = ctx.terminalOwner(e.terminalId);
      if (owner === undefined) return 'all';
      return owner === null ? NOBODY : only(owner);
    }
    case 'session.items':
    case 'session.background':
      // Main keeps every session's transcript (Mission Control and the Inbox show many at once); a session window only its own, and a
      // project window its project's.
      return only(ctx.main, ctx.sessionWindowOf(e.conversationId), ctx.projectWindowOf(e.conversationId));
    case 'browser.frame':
      return watchersOr(ctx.browserWatchers(e.frame.conversationId));
    case 'session.agentActivity':
      return watchersOr(ctx.agentWatchers(e.conversationId));
    case 'notice': {
      const to = e.conversationId !== undefined ? hostOwnerIn(ctx, e.conversationId) ?? ctx.focused : ctx.focused ?? ctx.main;
      return to === null ? 'all' : only(to);
    }
    case 'session.open':
      return only(hostOwnerIn(ctx, e.conversationId));
    case 'routines.open':
      return only(ctx.main);
    case 'menu':
      return only(ctx.focused ?? ctx.main);
    case 'window.navigate':
    case 'window.quitRefused':
      return NOBODY;
    case 'session.state':
    case 'conversation.updated':
    case 'usage.changed':
    case 'accounts.changed':
    case 'login.changed':
    case 'activity.added':
    case 'routines.changed':
    case 'browser.profiles':
    case 'browser.status':
    case 'browser.view':
    case 'browser.cursor':
    case 'browser.favicon':
    case 'browser.activity':
    case 'git.changed':
    case 'summaries.changed':
    case 'projects.changed':
    case 'remote.state':
    case 'computer.state':
    case 'windows.changed':
    case 'settings.changed':
      return 'all';
    default: {
      // A new event type fails the typecheck here until someone decides who hears it.
      const never: never = e;
      void never;
      return 'all';
    }
  }
}

/** Where the startup notices go when a page loads (the binary, git): the main window only, never again for each session window. */
export function startupAudience(ctx: Pick<AudienceContext, 'main'>): ReadonlySet<string> {
  return only(ctx.main);
}

/** Whether an owner is in an audience. */
export function hears(audience: Audience, owner: string): boolean {
  return audience === 'all' || audience.has(owner);
}
