// Every pending request on the Mac, in one list (docs/REMOTE.md §6: "the Approvals inbox and its badge are the mechanism").
//
// The list is built **only** from `LiveSessionState.pendingPermissions`, which the Mac re-sends with every `summaries.changed`.
// Nothing here remembers a request, and nothing here is driven by a notification payload: a card the owner answered at the
// keyboard disappears from this list by construction rather than by being cleaned up, which is the property that makes a stale
// approval impossible instead of unlikely.
//
// Pure TypeScript: no React, no React Native. The strings are what the tests assert.

import { plural, timeAgo } from '@shared/format';
import type { AccountId, PermissionRequest, Project, SessionSummary } from '@shared/models';

import { permissionLine, sessionAccountId } from '../session/status';
import { approvalKind, type ApprovalKind } from './decisions';

export interface ApprovalEntry {
  /** Stable across re-sends: the same request keeps its row, and so its open card, as summaries arrive. */
  key: string;
  conversationId: string;
  request: PermissionRequest;
  kind: ApprovalKind;
  sessionTitle: string;
  /** The project the session belongs to, when this phone has been told about it. */
  projectName?: string;
  /** The session's working directory, so a path in the card reads relative as it does in the transcript. */
  cwd: string;
  /** The account the session is running on, so the card can wear its monogram as the canvas draws it. Absent until synced. */
  accountId?: AccountId;
  /** "Bash · npm test -- CarerHome" — the transcript's own words for what is being asked. */
  line: string;
  /**
   * When it started waiting. The Mac's own activity timestamp — the `tool_use` item's ts (`missionActivity`) — and only for the
   * request at the head of a session's queue, which is the only one it describes. Undefined otherwise: a made-up "waiting 0m"
   * on a phone that has just connected would be a lie about the one number the owner is judging urgency by.
   */
  askedAt?: number;
  /** 1-based place in its session's queue. */
  position: number;
  /** How many requests that session has waiting. */
  waiting: number;
}

interface Pending {
  summary: SessionSummary;
  requests: readonly PermissionRequest[];
  /** What the session is ordered by: when its head request started waiting, else when the conversation last moved. */
  at: number;
  askedAt?: number;
}

/**
 * The inbox, newest first.
 *
 * Sessions are ordered by when their head request started waiting; a session's own queue keeps the Mac's order, because that is
 * the order Claude asked in and a queue re-sorted under the owner's thumb is a queue that mis-taps.
 */
export function approvalInbox(summaries: readonly SessionSummary[], projects: readonly Project[]): ApprovalEntry[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const pending: Pending[] = [];

  for (const summary of summaries) {
    const requests = summary.live?.pendingPermissions ?? [];
    if (requests.length === 0) continue;
    const activity = summary.activity;
    const askedAt = activity?.kind === 'question' && activity.at > 0 ? activity.at : undefined;
    pending.push({ summary, requests, at: askedAt ?? summary.conversation.updatedAt, ...(askedAt !== undefined ? { askedAt } : {}) });
  }

  pending.sort((a, b) => b.at - a.at || b.summary.conversation.updatedAt - a.summary.conversation.updatedAt);

  const out: ApprovalEntry[] = [];
  for (const { summary, requests, askedAt } of pending) {
    const project = byId.get(summary.conversation.projectId);
    const accountId = sessionAccountId(summary);
    requests.forEach((request, i) => {
      out.push({
        key: `${summary.conversation.id}:${request.requestId}`,
        conversationId: summary.conversation.id,
        request,
        kind: approvalKind(request),
        sessionTitle: summary.conversation.title,
        ...(project ? { projectName: project.name } : {}),
        cwd: summary.conversation.cwd,
        ...(accountId !== undefined ? { accountId } : {}),
        line: permissionLine(request),
        ...(i === 0 && askedAt !== undefined ? { askedAt } : {}),
        position: i + 1,
        waiting: requests.length,
      });
    });
  }
  return out;
}

/**
 * How long it has waited, as the row says it: "Waiting 18m", "Waiting" when the Mac did not say, and "Queued behind 1" for a
 * request that is not the one Claude asked first.
 */
export function waitedLabel(entry: ApprovalEntry, now: number = Date.now()): string {
  if (entry.position > 1) return `Queued behind ${entry.position - 1}`;
  return entry.askedAt === undefined ? 'Waiting' : `Waiting ${timeAgo(entry.askedAt, now, 'short')}`;
}

/** "3 requests in 2 sessions" — the line under the screen's title. Empty when nothing waits. */
export function inboxLine(entries: readonly ApprovalEntry[]): string {
  if (entries.length === 0) return '';
  const sessions = new Set(entries.map((e) => e.conversationId)).size;
  return sessions === 1 ? plural(entries.length, 'request') : `${plural(entries.length, 'request')} in ${plural(sessions, 'session')}`;
}
