// What a session is doing, in one word and one line (DESIGN §0 R1 status marks, §6.8 Mission Control, docs/REMOTE.md §9).
//
// The desktop says this in three places — the sidebar's leading mark, the Mission Control column, the notification — and the
// phone is a glance surface, so it says it once, in a row. The vocabulary is the desktop's, with one deliberate change:
// "Awaiting you" becomes **Needs you**. The phone is read-only in phase 4 and cannot answer, so the word has to carry "go to
// your Mac", and "Needs you" is the wording MuxCode's own notification settings already use ("When a session needs you").
//
// `SessionSummary.status` is main's own missionStatus() (@shared/transcript/mission), so the phone never recomputes it — it
// only splits `awaiting` into the two cases the owner answers differently: a permission waiting at the Mac, and an account
// that has run out until its window resets.
//
// Pure TypeScript: no React, no React Native. The strings are what the tests assert.

import { accountAvailability } from '@shared/accounts';
import { timeAgo } from '@shared/format';
import type { Account, AccountUsageState, LiveSessionState, PermissionRequest, SessionSummary } from '@shared/models';
import { formatResetTime } from '@shared/usage/format';
import { latestSegmentOf, PROVIDER_CAPS, sessionProvider } from '@shared/providers';

/**
 * The five tones of DESIGN §5, plus `review` — which the Mac computes and would be a lie to drop, because a session with
 * changes waiting is not idle.
 */
export type SessionTone = 'running' | 'needs-you' | 'limited' | 'error' | 'review' | 'idle';

export interface SessionStatus {
  tone: SessionTone;
  /** The word on the row. */
  label: string;
  /** What it is doing, or what it wants. One line, already clipped by the Mac (`SessionActivity.text`). */
  detail?: string;
}

/** Everything the wording needs that a summary does not carry. */
export interface StatusContext {
  accounts?: readonly Account[];
  usage?: readonly AccountUsageState[];
  now?: number;
}

/** The account a session is on: the live process's, else the summary's (latest segment ?? initial ?? project default). */
export function sessionAccountId(s: SessionSummary): string | undefined {
  return s.live?.accountId ?? s.accountId;
}

export function accountOf(s: SessionSummary, accounts: readonly Account[] | undefined): Account | undefined {
  const id = sessionAccountId(s);
  return id === undefined ? undefined : accounts?.find((a) => a.id === id);
}

/** "Bash · npm test -- CarerHome": what one permission request is asking for, in the order the card shows it. */
export function permissionLine(request: PermissionRequest): string {
  const name = request.displayName || request.toolName;
  const title = request.title?.replace(/\s+/g, ' ').trim();
  return title && title !== name ? `${name} · ${title}` : name;
}

/** "claude-work · resets 3:45 PM", or "claude-work" when the Mac does not know when the window resets. */
export function limitLine(s: SessionSummary, o: StatusContext = {}): string {
  const now = o.now ?? Date.now();
  const account = accountOf(s, o.accounts);
  const alias = account?.alias;
  const resetsAt = s.live?.limit?.resetsAt ?? null;
  const reset = resetsAt !== null && Number.isFinite(resetsAt) ? formatResetTime(resetsAt, now) : '';
  if (alias && reset) return `${alias} · resets ${reset}`;
  if (alias) return alias;
  return reset ? `Resets ${reset}` : 'Waiting for the limit to reset';
}

/** "3 agents running", "a workflow and 2 agents running" — the count the Mac already computed (DESIGN §6.1). */
function backgroundLine(s: SessionSummary): string | undefined {
  const running = s.backgroundTasks?.running ?? 0;
  return running > 0 ? `${running} ${running === 1 ? 'agent' : 'agents'} running` : undefined;
}

function firstLine(text: string | undefined): string | undefined {
  const line = text?.replace(/\s+/g, ' ').trim();
  return line ? line : undefined;
}

/** A pending permission, or a phase that means the CLI is waiting on a human. */
function waitsForAHuman(live: LiveSessionState | undefined): boolean {
  return !!live && (live.pendingPermissions.length > 0 || live.phase === 'requires_action');
}

/**
 * First match wins, and the order is what the owner can act on soonest:
 * needs you → limited → error → running → ready to review → idle.
 */
export function sessionStatus(s: SessionSummary, o: StatusContext = {}): SessionStatus {
  const live = s.live;
  const pending = live?.pendingPermissions[0];
  if (pending) return { tone: 'needs-you', label: 'Needs you', detail: permissionLine(pending) };
  if (waitsForAHuman(live)) {
    // The agent the session runs on (DESIGN §6.22): a Grok session's wait is Grok's.
    const agent = PROVIDER_CAPS[sessionProvider(live, latestSegmentOf(s.conversation.segments), accountOf(s, o.accounts))].name;
    return { tone: 'needs-you', label: 'Needs you', detail: `${agent} is waiting for an answer` };
  }
  if (live?.limit || live?.phase === 'limited') return { tone: 'limited', label: 'Limited', detail: limitLine(s, o) };
  if (live?.phase === 'error') return { tone: 'error', label: 'Stopped', detail: firstLine(live.lastError) ?? 'The session stopped with an error' };
  if (s.activity?.kind === 'error' && s.status !== 'running') return { tone: 'error', label: 'Stopped', detail: firstLine(s.activity.text) };
  if (s.status === 'running') return { tone: 'running', label: 'Running', detail: backgroundLine(s) ?? firstLine(s.activity?.text) };
  if (s.status === 'awaiting') return { tone: 'limited', label: 'Limited', detail: limitLine(s, o) };
  if (s.status === 'review') return { tone: 'review', label: 'Ready to review', detail: changesLine(s) };
  return { tone: 'idle', label: 'Idle', detail: firstLine(s.activity?.text) };
}

/** "9 files · +126 −14" (DESIGN §6.8 card footer). Undefined when the Mac reported no changes. */
export function changesLine(s: SessionSummary): string | undefined {
  const c = s.changes;
  if (!c || c.files === 0) return undefined;
  const files = `${c.files} ${c.files === 1 ? 'file' : 'files'}`;
  const stats = [c.additions > 0 ? `+${c.additions}` : '', c.deletions > 0 ? `−${c.deletions}` : ''].filter(Boolean).join(' ');
  return stats ? `${files} · ${stats}` : files;
}

/**
 * When the session last moved. A running session is measured from its current step, because "2h" beside a spinner reads as
 * stuck; everything else from `updatedAt` (DESIGN §6.8 card time, in @shared/format's short vocabulary).
 */
export function movedAt(s: SessionSummary): number {
  return s.status === 'running' ? (s.activity?.at || s.conversation.updatedAt) : s.conversation.updatedAt;
}

export function movedAgo(s: SessionSummary, now: number = Date.now()): string {
  return timeAgo(movedAt(s), now, 'short');
}

/**
 * The account's own state, for the row's badge tooltip and the session header: "Limited · resets 3:45 PM", "Disconnected".
 * Undefined when the account is simply connected and has nothing to say.
 */
export function accountNote(s: SessionSummary, o: StatusContext = {}): string | undefined {
  const account = accountOf(s, o.accounts);
  if (!account) return undefined;
  const usage = o.usage?.find((u) => u.accountId === account.id);
  const availability = accountAvailability(account, usage, undefined, o.now ?? Date.now());
  return availability.kind === 'available' || availability.kind === 'current' ? undefined : availability.label;
}
