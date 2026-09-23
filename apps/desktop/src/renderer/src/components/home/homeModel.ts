// Pure helpers for Home and the project overview (DESIGN §6.4): greeting, subline, per-project activity, the default accounts that
// can't take new requests, and account → projects counts.

import type { Account, AccountAvailabilityInfo, AccountUsageState, AppSettings, Project, SessionSummary } from '@shared/models';
import { accountAvailability } from '@shared/accounts';
import { isRoutineSession } from '../sidebar/sidebarModel';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** "Good morning, Alex" (first word of git user.name), "Welcome back" without a name. */
export function greetingFor(userName: string | undefined, now: number = Date.now()): string {
  const first = userName?.trim().split(/\s+/)[0];
  if (!first) return 'Welcome back';
  const h = new Date(now).getHours();
  const part = h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 18 ? 'afternoon' : 'evening';
  return `Good ${part}, ${first}`;
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];

/** "Three projects" / "One project" / "14 projects". */
export function countPhrase(n: number, one: string, many = `${one}s`): string {
  return `${WORDS[n] ?? String(n)} ${n === 1 ? one : many}`;
}

/** "just now", "1 minute ago", "18 minutes ago", "2 hours ago", "yesterday", "3 days ago". */
export function relativeLong(ts: number, now: number = Date.now()): string {
  const d = Math.max(0, now - ts);
  if (d < MIN) return 'just now';
  if (d < HOUR) {
    const m = Math.floor(d / MIN);
    return `${m} ${m === 1 ? 'minute' : 'minutes'} ago`;
  }
  if (d < DAY) {
    const h = Math.floor(d / HOUR);
    return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
  }
  const days = Math.floor(d / DAY);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** The session Home's subline names: the newest one the owner works in — not archived, and not a routine's run (§5.17). */
export function latestOwnSession(summaries: SessionSummary[]): SessionSummary | undefined {
  let latest: SessionSummary | undefined;
  for (const s of summaries) {
    if (s.conversation.archived || isRoutineSession(s)) continue;
    if (!latest || s.conversation.updatedAt > latest.conversation.updatedAt) latest = s;
  }
  return latest;
}

/** "Four projects open. Last session 2 minutes ago as claude-work." */
export function homeSubline(projectCount: number, latest: SessionSummary | undefined, alias: string | undefined, now: number = Date.now()): string {
  if (projectCount === 0) return 'No projects yet.';   // the empty card below says what to do
  const open = `${countPhrase(projectCount, 'project')} open.`;
  if (!latest) return `${open} No sessions yet.`;
  return `${open} Last session ${relativeLong(latest.conversation.updatedAt, now)}${alias ? ` as ${alias}` : ''}.`;
}

export interface ProjectActivity {
  project: Project;
  sessions: SessionSummary[];
  /** Distinct accounts of its sessions, most recent session first. */
  accountIds: string[];
  running: number;
  awaiting: number;
  lastActivity: number;
}

/**
 * Projects with their sessions, most recently active first. A routine's run sessions (§5.17) are left out: they are listed on the
 * Routines page's Runs tab, and a routine that runs every hour must not keep its project at the top.
 */
export function projectActivities(projects: Project[], summaries: SessionSummary[]): ProjectActivity[] {
  return projects
    .map((project) => {
      const sessions = summaries.filter((s) => s.conversation.projectId === project.id && !s.conversation.archived && !isRoutineSession(s))
        .sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt);
      const accountIds = [...new Set(sessions.map((s) => s.accountId).filter((x): x is string => !!x))];
      return {
        project,
        sessions,
        accountIds,
        running: sessions.filter((s) => s.status === 'running').length,
        awaiting: sessions.filter((s) => s.status === 'awaiting').length,
        lastActivity: Math.max(project.lastOpenedAt ?? project.addedAt, ...sessions.map((s) => s.conversation.updatedAt)),
      };
    })
    .sort((a, b) => b.lastActivity - a.lastActivity);
}

export interface DefaultAccountIssues {
  limited: { account: Account; info: AccountAvailabilityInfo }[];
  disconnected: Account[];
}

/** Default accounts (app default first, then project defaults) that are limited or disconnected (home banner, DESIGN §6.4). */
export function defaultAccountIssues(
  accounts: Account[], usage: Record<string, AccountUsageState>, projects: Project[], settings: Pick<AppSettings, 'defaultAccountId'> | undefined,
  now: number = Date.now(),
): DefaultAccountIssues {
  const ids = [...new Set([settings?.defaultAccountId, ...projects.map((p) => p.defaultAccountId)].filter((x): x is string => !!x))];
  const out: DefaultAccountIssues = { limited: [], disconnected: [] };
  for (const id of ids) {
    const account = accounts.find((a) => a.id === id);
    if (!account) continue;
    const info = accountAvailability(account, usage[id], undefined, now);
    if (info.kind === 'limited') out.limited.push({ account, info });
    else if (info.kind === 'disconnected') out.disconnected.push(account);
  }
  return out;
}

/** Projects an account works in: the project default, or the project of any of its sessions. */
export function accountProjectIds(accountId: string, projects: Project[], summaries: SessionSummary[]): string[] {
  const ids = new Set<string>();
  for (const p of projects) if (p.defaultAccountId === accountId) ids.add(p.id);
  for (const s of summaries) if (s.accountId === accountId && projects.some((p) => p.id === s.conversation.projectId)) ids.add(s.conversation.projectId);
  return [...ids];
}

export function accountSessionCount(accountId: string, summaries: SessionSummary[]): number {
  return summaries.filter((s) => s.accountId === accountId).length;
}
