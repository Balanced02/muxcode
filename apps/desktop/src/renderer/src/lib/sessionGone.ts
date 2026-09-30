// Whether the session a session window holds is still there (DESIGN §6.20 "Gone", ARCHITECTURE §6 session windows): archived or deleted
// while it was out. One reading for the window's gone state (SessionWindowShell useSessionGone), for its carry, which a gone window
// never stashes (lib/sessionCarry startCarryStash): nothing of a session that is gone comes back to the main window; and for what may act
// on it there (ownSessionGone: nothing, lib/menuActions and lib/shortcuts).

import { useProjectsStore } from '../state/projectsStore';
import { useSessionStore } from '../state/sessionStore';
import { sessionWindowId } from './windowMode';

export type SessionGone = 'archived' | 'deleted' | null;

/** Archived (its conversation, as this window loaded it, says so), deleted (the loaded session list no longer has it), else null. */
export function goneReason(o: { archived: boolean; listed: boolean; listReady: boolean }): SessionGone {
  if (o.archived) return 'archived';
  if (o.listReady && !o.listed) return 'deleted';
  return null;
}

/** The session's gone state now, read from the stores (the hook's reading, for code outside React). */
export function sessionGone(conversationId: string): SessionGone {
  const projects = useProjectsStore.getState();
  return goneReason({
    archived: useSessionStore.getState().sessions[conversationId]?.conversation?.archived === true,
    listed: projects.summaries.some((x) => x.conversation.id === conversationId),
    listReady: projects.status.summaries === 'ready',
  });
}

/**
 * This page is a session window whose session is gone: nothing of that session may be acted on here — Move back, Switch account,
 * Interrupt, Rename, Close Tab's open file (lib/menuActions, lib/shortcuts) — and Close window is the way out.
 */
export function ownSessionGone(): boolean {
  const own = sessionWindowId();
  return own !== undefined && sessionGone(own) !== null;
}
