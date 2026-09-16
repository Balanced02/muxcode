// Mission Control board model (DESIGN §6.8, C HnVxs): filter counts, grouping of SessionSummary[] into columns (by status, project
// or account), card timing and the footer status line. Pure; MissionControlView renders it.

import type { Account, AccountUsageState, MissionStatus, Project, SessionSummary } from '@shared/models';
import { accountAvailability } from '@shared/accounts';

export type MissionGroupBy = 'status' | 'project' | 'account';
export type MissionFilter = 'all' | MissionStatus;

export const MISSION_STATUSES: readonly MissionStatus[] = ['running', 'awaiting', 'review', 'idle'];
export const MISSION_STATUS_LABELS: Record<MissionStatus, string> = {
  running: 'Running',
  awaiting: 'Awaiting you',
  review: 'Ready to review',
  idle: 'Idle',
};
export const MISSION_FILTERS: readonly MissionFilter[] = ['all', ...MISSION_STATUSES];
export const MISSION_GROUP_LABELS: Record<MissionGroupBy, string> = { status: 'Group by status', project: 'Group by project', account: 'Group by account' };

export interface MissionColumn {
  key: string;
  title: string;
  kind: MissionGroupBy;
  status?: MissionStatus;
  projectId?: string;
  accountId?: string;
  /** Dot colour for project/account columns (account colour); status columns use their status tone. */
  color?: string;
  items: SessionSummary[];
}

export function missionCounts(summaries: readonly SessionSummary[]): Record<MissionFilter, number> {
  const counts: Record<MissionFilter, number> = { all: summaries.length, running: 0, awaiting: 0, review: 0, idle: 0 };
  for (const s of summaries) counts[s.status] += 1;
  return counts;
}

const STATUS_RANK: Record<MissionStatus, number> = { awaiting: 0, running: 1, review: 2, idle: 3 };
const newestFirst = (a: SessionSummary, b: SessionSummary) => b.conversation.updatedAt - a.conversation.updatedAt;
const byStatusThenNewest = (a: SessionSummary, b: SessionSummary) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || newestFirst(a, b);

export function missionAccountId(s: SessionSummary): string | undefined {
  return s.live?.accountId ?? s.accountId;
}

export interface GroupMissionOptions {
  groupBy: MissionGroupBy;
  filter: MissionFilter;
  projects: readonly Project[];
  accounts: readonly Account[];
}

/**
 * Columns for the board.
 * - status: one column per status in board order (all four when unfiltered, only the filtered one otherwise), newest first.
 * - project / account: one column per project / account in store order, sessions ordered awaiting > running > review > idle, then
 *   newest; unfiltered boards keep empty project columns (their `+` starts a session there), filtered boards drop empty columns.
 *   Sessions whose project or account is unknown land in a trailing "Other" / "No account" column.
 */
export function groupMission(summaries: readonly SessionSummary[], o: GroupMissionOptions): MissionColumn[] {
  const visible = o.filter === 'all' ? [...summaries] : summaries.filter((s) => s.status === o.filter);

  if (o.groupBy === 'status') {
    const statuses = o.filter === 'all' ? MISSION_STATUSES : [o.filter];
    return statuses.map((status) => ({
      key: `status:${status}`,
      title: MISSION_STATUS_LABELS[status],
      kind: 'status' as const,
      status,
      items: visible.filter((s) => s.status === status).sort(newestFirst),
    }));
  }

  if (o.groupBy === 'project') {
    const known = new Set(o.projects.map((p) => p.id));
    const columns: MissionColumn[] = o.projects.map((p) => ({
      key: `project:${p.id}`,
      title: p.name,
      kind: 'project' as const,
      projectId: p.id,
      color: accountColorOf(o.accounts, p.defaultAccountId),
      items: visible.filter((s) => s.conversation.projectId === p.id).sort(byStatusThenNewest),
    }));
    const other = visible.filter((s) => !known.has(s.conversation.projectId)).sort(byStatusThenNewest);
    if (other.length) columns.push({ key: 'project:other', title: 'Other', kind: 'project', items: other });
    return o.filter === 'all' ? columns : columns.filter((c) => c.items.length > 0);
  }

  const known = new Set(o.accounts.map((a) => a.id));
  const columns: MissionColumn[] = o.accounts.map((a) => ({
    key: `account:${a.id}`,
    title: a.alias,
    kind: 'account' as const,
    accountId: a.id,
    color: a.color,
    items: visible.filter((s) => missionAccountId(s) === a.id).sort(byStatusThenNewest),
  }));
  const other = visible.filter((s) => { const id = missionAccountId(s); return !id || !known.has(id); }).sort(byStatusThenNewest);
  if (other.length) columns.push({ key: 'account:none', title: 'No account', kind: 'account', items: other });
  return columns.filter((c) => c.items.length > 0 || o.filter === 'all');
}

function accountColorOf(accounts: readonly Account[], id: string | undefined): string | undefined {
  return id ? accounts.find((a) => a.id === id)?.color : undefined;
}

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * Card time (C HnVxs): a running session shows how long its current step has run ("8s", "1m 12s", "1h 5m"); every other card how
 * long ago it was updated ("now", "6m", "2h", "1d", "Fri", "Sep 3").
 */
export function cardTime(s: SessionSummary, now: number): string {
  if (s.status === 'running') {
    const since = Math.max(0, now - (s.activity?.at || s.conversation.updatedAt));
    if (since < MIN) return `${Math.floor(since / SEC)}s`;
    if (since < HOUR) {
      const m = Math.floor(since / MIN);
      const sec = Math.floor((since % MIN) / SEC);
      return sec ? `${m}m ${sec}s` : `${m}m`;
    }
    const h = Math.floor(since / HOUR);
    const m = Math.floor((since % HOUR) / MIN);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const ago = Math.max(0, now - s.conversation.updatedAt);
  if (ago < 5 * SEC) return 'now';
  if (ago < MIN) return `${Math.floor(ago / SEC)}s`;
  if (ago < HOUR) return `${Math.floor(ago / MIN)}m`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)}h`;
  if (ago < 2 * DAY) return '1d';
  const d = new Date(s.conversation.updatedAt);
  if (ago < 7 * DAY) return d.toLocaleDateString('en-US', { weekday: 'short' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export interface AccountAlert {
  accountId: string;
  text: string;
  tone: 'error' | 'warning';
}

/** Footer alerts: disconnected accounts ("claude-ops needs reconnecting"), then limited ones ("claude-work limited · resets 3:45 PM"). */
export function accountAlerts(accounts: readonly Account[], usage: Readonly<Record<string, AccountUsageState | undefined>>, now?: number): AccountAlert[] {
  const out: AccountAlert[] = [];
  for (const a of accounts) {
    const av = accountAvailability(a, usage[a.id], undefined, now);
    if (av.kind === 'disconnected') out.push({ accountId: a.id, text: `${a.alias} needs reconnecting`, tone: 'error' });
  }
  for (const a of accounts) {
    const av = accountAvailability(a, usage[a.id], undefined, now);
    if (av.kind === 'limited') out.push({ accountId: a.id, text: `${a.alias} ${av.label.charAt(0).toLowerCase()}${av.label.slice(1)}`, tone: 'warning' });
  }
  return out;
}

/** "11 sessions across 4 projects" — `projectCount` is the number of projects that exist (not only those with a session, so an
 *  empty project still counts and the line never reads "0 projects" while projects exist). */
export function sessionsLine(summaries: readonly SessionSummary[], projectCount: number): string {
  return `${summaries.length} ${summaries.length === 1 ? 'session' : 'sessions'} across ${projectCount} ${projectCount === 1 ? 'project' : 'projects'}`;
}

/** "all worktrees clean" or "2 worktrees with changes" (distinct session directories with uncommitted changes). */
export function worktreesLine(summaries: readonly SessionSummary[]): string {
  const dirty = new Set(summaries.filter((s) => (s.changes?.files ?? 0) > 0).map((s) => s.conversation.cwd)).size;
  return dirty === 0 ? 'all worktrees clean' : `${dirty} ${dirty === 1 ? 'worktree' : 'worktrees'} with changes`;
}
