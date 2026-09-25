// What the inbox can do to a session (DESIGN §6.8 Inbox). Only actions the app really has: conversations.respondPermission (through
// sessionStore, which removes the request optimistically and never answers one twice), scheduleResumeAtReset / cancelScheduledResume,
// archive (the sidebar's archiveSession, with its notice), and the local "dismiss" of an error. Each records what it did in the
// "Cleared today" log and resolves whether it happened; failures surface as the stores' own error notices.

import type { Conversation } from '@shared/models';
import { api, errorMessage } from '../../../lib/api';
import { useAppStore } from '../../../state/appStore';
import { useMissionStore } from '../../../state/missionStore';
import { useProjectsStore } from '../../../state/projectsStore';
import { useSessionStore, type PermissionDecision } from '../../../state/sessionStore';
import { archiveSession } from '../../sidebar/Sidebar';
import { requestTarget, requestVerb } from '@shared/permissionRequest';
import type { ClearedEntry, ClearedVerb } from '@shared/inbox/cleared';
import type { InboxItem } from '@shared/inbox/model';

/** Actions in flight, keyed `${action}:${conversationId}`: a second press while one runs does nothing. */
const inFlight = new Set<string>();

async function once(key: string, run: () => Promise<boolean>): Promise<boolean> {
  if (inFlight.has(key)) return false;
  inFlight.add(key);
  try {
    return await run();
  } finally {
    inFlight.delete(key);
  }
}

/** "Allowed Bash npm run migrate:berths" — the words a cleared row and the live region use. */
export function clearedText(e: Pick<ClearedEntry, 'verb' | 'tool' | 'target'>): string {
  return [e.verb, e.tool, e.target].filter(Boolean).join(' ');
}

/** What a request decision records: the tool and its target for a permission, the question for a question, nothing for a plan. */
export function requestRecord(item: InboxItem, verb: ClearedVerb): Omit<ClearedEntry, 'id' | 'at'> {
  const r = item.request;
  const base = { conversationId: item.conversationId, title: item.summary.conversation.title, verb };
  if (!r || item.kind === 'plan') return base;
  if (item.kind === 'question') return base;
  return { ...base, tool: requestVerb(r), target: requestTarget(r, item.summary.conversation.cwd) };
}

/**
 * Answer the item's head request. On failure (the request is gone: answered on the phone, withdrawn by the CLI) the session is
 * re-read from main, so the optimistic re-add in sessionStore can't leave a ghost card; nothing is recorded.
 */
export async function respondToItem(item: InboxItem, decision: PermissionDecision, record: Omit<ClearedEntry, 'id' | 'at'>): Promise<boolean> {
  const r = item.request;
  if (!r) return false;
  return once(`respond:${item.conversationId}:${r.requestId}`, async () => {
    const ok = await useSessionStore.getState().respondPermission(item.conversationId, r.requestId, decision);
    if (!ok) {
      void useSessionStore.getState().open(item.conversationId, { force: true });
      return false;
    }
    useMissionStore.getState().recordCleared(record);
    return true;
  });
}

function notifyError(message: string, err: unknown): void {
  useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });
}

/** Resume at the limit's reset (conversations.scheduleResumeAtReset). */
export function scheduleResume(item: InboxItem): Promise<boolean> {
  return once(`schedule:${item.conversationId}`, async () => {
    try {
      await api.conversations.scheduleResumeAtReset(item.conversationId);
    } catch (err) {
      notifyError("Couldn't schedule the resume", err);
      return false;
    }
    useMissionStore.getState().recordCleared({ conversationId: item.conversationId, title: item.summary.conversation.title, verb: 'Resume scheduled' });
    return true;
  });
}

/** Take back a scheduled resume (conversations.cancelScheduledResume). */
export function cancelResume(item: InboxItem): Promise<boolean> {
  return once(`cancel:${item.conversationId}`, async () => {
    try {
      await api.conversations.cancelScheduledResume(item.conversationId);
      return true;
    } catch (err) {
      notifyError("Couldn't cancel the scheduled resume", err);
      return false;
    }
  });
}

/**
 * "Dismiss" an error: local only (main keeps no "seen" flag). Without it an old failure would hold the inbox from zero; the key names
 * that exact failure, so a new error in the same session comes back.
 */
export function dismissErrorItem(item: InboxItem): boolean {
  if (!item.errorKey) return false;
  useMissionStore.getState().dismissError(item.errorKey);
  useMissionStore.getState().recordCleared({
    conversationId: item.conversationId, title: item.summary.conversation.title, verb: 'Dismissed', target: item.errorText,
  });
  return true;
}

/** Archive (the sidebar's archiveSession: its notice says where the session waits). True once it left the list. */
export function archiveItem(conversation: Conversation): Promise<boolean> {
  return once(`archive:${conversation.id}`, async () => {
    await archiveSession(conversation);
    const gone = !useProjectsStore.getState().summaries.some((s) => s.conversation.id === conversation.id);
    if (gone) useMissionStore.getState().recordCleared({ conversationId: conversation.id, title: conversation.title, verb: 'Archived' });
    return gone;
  });
}

/** A commit made from the review card (CommitBox already committed and said so). */
export function recordCommit(item: InboxItem, count: number): void {
  useMissionStore.getState().recordCleared({
    conversationId: item.conversationId, title: item.summary.conversation.title, verb: 'Committed', target: `${count} ${count === 1 ? 'file' : 'files'}`,
  });
}

/** Copy the resume command (conversations.terminalCommand → app.copyText). */
export async function copyResumeCommand(conversationId: string): Promise<void> {
  try {
    const command = await api.conversations.terminalCommand(conversationId);
    await api.app.copyText(command);
    useAppStore.getState().pushNotice({ level: 'success', message: 'Copied the resume command' });
  } catch (err) {
    notifyError("Couldn't copy the resume command", err);
  }
}
