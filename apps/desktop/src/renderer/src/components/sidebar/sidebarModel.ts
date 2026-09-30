// Pure sidebar logic (DESIGN §0 R1): session status marks, search across projects, per-group sort and the "Show N more" slice.
// A routine's run sessions (`Conversation.routineId`, §5.17) are listed on the Routines page's Runs tab, never in their project's group.
// Kept free of React so the rules are unit-tested directly (tests/unit/renderer/home/sidebarModel.test.ts).

import type { Account, Project, SessionSummary } from '@shared/models';

/** Sessions shown per project group before "Show N more". */
export const SESSIONS_PER_GROUP = 8;

export type SessionSort = 'recent' | 'status' | 'account';
export const SESSION_SORTS: readonly { value: SessionSort; label: string }[] = [
  { value: 'recent', label: 'Most recent' },
  { value: 'status', label: 'Status' },
  { value: 'account', label: 'Account' },
];

/**
 * R1 leading status mark: grey dot idle, green (pulsing) dot running, amber dot awaiting you, amber hourglass limited, purple branch
 * icon for an idle worktree session. A pending permission beats a limit (it is the thing the user can act on right now).
 */
export type SessionMarkKind = 'running' | 'awaiting' | 'limited' | 'worktree' | 'idle';

export const SESSION_MARK_LABEL: Readonly<Record<SessionMarkKind, string>> = {
  running: 'Running',
  awaiting: 'Awaiting you',
  limited: 'Limited',
  worktree: 'Idle · worktree',
  idle: 'Idle',
};

export function sessionMark(s: SessionSummary): SessionMarkKind {
  const live = s.live;
  if (live && live.pendingPermissions.length > 0) return 'awaiting';
  if (live?.phase === 'limited') return 'limited';
  if (s.status === 'awaiting') return live?.limit ? 'limited' : 'awaiting';
  if (s.status === 'running') return 'running';
  if (s.conversation.worktree) return 'worktree';
  return 'idle';
}

const MARK_RANK: Readonly<Record<SessionMarkKind, number>> = { awaiting: 0, limited: 1, running: 2, worktree: 3, idle: 3 };

/**
 * A session a routine's run created (§5.17). It is listed on the Routines page's Runs tab (routines/routinesModel.ts), not in its
 * project's group, the project overview or Home's project list, and it never makes its project the default for New session.
 */
export const isRoutineSession = (s: SessionSummary): boolean => !!s.conversation.routineId;

/** Lower-cased, whitespace-separated search tokens ('' → none). */
export function queryTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** Every token must appear in the session title, branch, account alias or project name. */
export function sessionMatches(s: SessionSummary, tokens: string[], project?: Pick<Project, 'name'>, account?: Pick<Account, 'alias'>): boolean {
  if (tokens.length === 0) return true;
  const hay = [s.conversation.title, s.branch ?? s.conversation.worktree?.branch ?? '', account?.alias ?? '', project?.name ?? ''].join('\n').toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

export function sortSessions(list: SessionSummary[], sort: SessionSort, accountAlias: (id: string | undefined) => string = () => ''): SessionSummary[] {
  const byRecent = (a: SessionSummary, b: SessionSummary) => b.conversation.updatedAt - a.conversation.updatedAt;
  const out = [...list];
  switch (sort) {
    case 'recent':
      return out.sort(byRecent);
    case 'status':
      return out.sort((a, b) => MARK_RANK[sessionMark(a)] - MARK_RANK[sessionMark(b)] || byRecent(a, b));
    case 'account':
      return out.sort((a, b) => accountAlias(a.accountId).localeCompare(accountAlias(b.accountId)) || byRecent(a, b));
  }
}

export interface SidebarGroup {
  project: Project;
  /** Matching sessions in display order. */
  sessions: SessionSummary[];
}

export interface BuildGroupsInput {
  projects: Project[];
  summaries: SessionSummary[];
  accounts: Account[];
  /** Global search (⌘F). A group whose project name matches keeps all its sessions; other groups keep matching sessions only. */
  query?: string;
  /** Per-project filter from the group header's search action. */
  groupQueries?: Record<string, string>;
  sorts?: Record<string, SessionSort>;
}

/**
 * Project groups in store order (stable: projects are listed in the order they were added). While searching, groups without a match
 * are dropped; otherwise every project is listed, even without sessions. Archived and routine sessions are never in a group.
 */
export function buildGroups({ projects, summaries, accounts, query = '', groupQueries = {}, sorts = {} }: BuildGroupsInput): SidebarGroup[] {
  const tokens = queryTokens(query);
  const alias = (id: string | undefined) => accounts.find((a) => a.id === id)?.alias ?? '';
  const byProject = new Map<string, SessionSummary[]>();
  for (const s of summaries) {
    if (s.conversation.archived || isRoutineSession(s)) continue;
    const list = byProject.get(s.conversation.projectId) ?? [];
    list.push(s);
    byProject.set(s.conversation.projectId, list);
  }
  const groups: SidebarGroup[] = [];
  for (const project of projects) {
    const all = byProject.get(project.id) ?? [];
    const projectHit = tokens.length > 0 && tokens.every((t) => project.name.toLowerCase().includes(t));
    let sessions = projectHit ? all : all.filter((s) => sessionMatches(s, tokens, project, accounts.find((a) => a.id === s.accountId)));
    if (tokens.length > 0 && sessions.length === 0 && !projectHit) continue;
    const local = queryTokens(groupQueries[project.id] ?? '');
    if (local.length) sessions = sessions.filter((s) => sessionMatches(s, local, undefined, accounts.find((a) => a.id === s.accountId)));
    groups.push({ project, sessions: sortSessions(sessions, sorts[project.id] ?? 'recent', alias) });
  }
  return groups;
}

/**
 * The list as it was when a session drag started (DESIGN §6.20 tear-off), with each session's data brought up to date: the same groups,
 * rows and order, so the dragged row stays where it is and mounted (a row that unmounts mid-drag never hears its dragend). A session that
 * went meanwhile keeps its last data until the drag ends.
 */
export function freezeGroups(frozen: readonly SidebarGroup[], summaries: readonly SessionSummary[]): SidebarGroup[] {
  const byId = new Map(summaries.map((s) => [s.conversation.id, s]));
  return frozen.map((g) => ({ project: g.project, sessions: g.sessions.map((s) => byId.get(s.conversation.id) ?? s) }));
}

/** The first `limit` sessions (all when expanded), plus the selected one when it would be hidden, and how many stay hidden. */
export function visibleSessions(sessions: SessionSummary[], o: { expanded?: boolean; selectedId?: string; limit?: number } = {}): { shown: SessionSummary[]; hidden: number } {
  const limit = o.limit ?? SESSIONS_PER_GROUP;
  if (o.expanded || sessions.length <= limit) return { shown: sessions, hidden: 0 };
  const shown = sessions.slice(0, limit);
  const selected = o.selectedId ? sessions.find((s, i) => i >= limit && s.conversation.id === o.selectedId) : undefined;
  if (selected) shown.push(selected);
  return { shown, hidden: sessions.length - shown.length };
}

/**
 * The project a bare "New session" should use: the selected one, else the one with the latest session activity. A routine's run is
 * not the owner's activity: a routine running every hour must not make its project the default.
 */
export function mostRecentProjectId(projects: Project[], summaries: SessionSummary[], selectedProjectId?: string): string | undefined {
  if (selectedProjectId && projects.some((p) => p.id === selectedProjectId)) return selectedProjectId;
  let best: { id: string; at: number } | undefined;
  for (const p of projects) {
    let at = p.lastOpenedAt ?? p.addedAt;
    for (const s of summaries) if (s.conversation.projectId === p.id && !isRoutineSession(s)) at = Math.max(at, s.conversation.updatedAt);
    if (!best || at > best.at) best = { id: p.id, at };
  }
  return best?.id;
}

// ---- per-window preferences (localStorage, try/catch: DESIGN §0 R2 storage rule) ------------------------------------------------

const COLLAPSED_KEY = 'muxcode.sidebar.collapsed';
const SORTS_KEY = 'muxcode.sidebar.sorts';

function readJson<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const v: unknown = JSON.parse(raw);
    return valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable: the preference lasts for this run only */
  }
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isSortRecord = (v: unknown): v is Record<string, SessionSort> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => x === 'recent' || x === 'status' || x === 'account');

export const readCollapsedGroups = (): string[] => readJson(COLLAPSED_KEY, [], isStringArray);
export const writeCollapsedGroups = (ids: string[]): void => writeJson(COLLAPSED_KEY, ids);
export const readGroupSorts = (): Record<string, SessionSort> => readJson(SORTS_KEY, {}, isSortRecord);
export const writeGroupSorts = (sorts: Record<string, SessionSort>): void => writeJson(SORTS_KEY, sorts);
