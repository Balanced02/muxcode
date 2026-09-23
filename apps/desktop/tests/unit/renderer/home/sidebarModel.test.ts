// DESIGN §0 R1 sidebar rules: status marks, search across projects, per-group filter and sort, "Show N more", New session project.
import { describe, expect, it } from 'vitest';
import type { Account, Conversation, LiveSessionState, Project, SessionSummary } from '@shared/models';
import {
  buildGroups, isRoutineSession, mostRecentProjectId, sessionMark, sortSessions, visibleSessions, SESSIONS_PER_GROUP,
} from '../../../../src/renderer/src/components/sidebar/sidebarModel';
import { createMockContext } from '../../../../src/renderer/src/mock/context';

const project = (id: string, name: string, extra: Partial<Project> = {}): Project => ({ id, name, path: `/Users/alex/Projects/${id}`, addedAt: 0, ...extra });

function summary(id: string, projectId: string, title: string, o: Partial<SessionSummary> & { updatedAt?: number; worktree?: boolean } = {}): SessionSummary {
  const { updatedAt = 0, worktree, ...rest } = o;
  const conversation: Conversation = {
    id, projectId, title, cwd: `/Users/alex/Projects/${projectId}`, createdAt: 0, updatedAt, permissionMode: 'default', segments: [], origin: 'app',
    ...(worktree ? { worktree: { path: `/Users/alex/.muxcode/worktrees/${id}`, branch: `session/${id}`, baseBranch: 'main', createdByApp: true } } : {}),
  };
  return { conversation, status: 'idle', ...rest };
}

const live = (phase: LiveSessionState['phase'], extra: Partial<LiveSessionState> = {}): LiveSessionState => ({
  conversationId: 'x', phase, mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: [], ...extra,
});

const accounts = [
  { id: 'acc-claude', alias: 'claude' },
  { id: 'acc-work', alias: 'claude-work' },
] as Account[];

describe('sessionMark', () => {
  it('maps mission status + live phase to the R1 marks', () => {
    expect(sessionMark(summary('a', 'p', 'Idle'))).toBe('idle');
    expect(sessionMark(summary('a', 'p', 'Idle worktree', { worktree: true }))).toBe('worktree');
    expect(sessionMark(summary('a', 'p', 'Running', { status: 'running', live: live('running') }))).toBe('running');
    expect(sessionMark(summary('a', 'p', 'Running worktree', { status: 'running', worktree: true, live: live('running') }))).toBe('running');
    expect(sessionMark(summary('a', 'p', 'Needs you', { status: 'awaiting', live: live('requires_action') }))).toBe('awaiting');
    expect(sessionMark(summary('a', 'p', 'Limited', { status: 'awaiting', live: live('limited') }))).toBe('limited');
  });

  it('a pending permission beats a limit; a review session is idle', () => {
    const permission = { requestId: 'r', toolName: 'Bash', input: {}, toolUseId: 't' };
    expect(sessionMark(summary('a', 'p', 'Both', { status: 'awaiting', live: live('limited', { pendingPermissions: [permission] }) }))).toBe('awaiting');
    expect(sessionMark(summary('a', 'p', 'Review', { status: 'review', live: live('idle') }))).toBe('idle');
  });

  it('matches the mock design state', () => {
    const ctx = createMockContext();
    const marks = Object.fromEntries(ctx.summaries().map((s) => [s.conversation.title, sessionMark(s)]));
    expect(marks['Carer home layout pass']).toBe('limited');
    expect(marks['Availability sync fix']).toBe('awaiting');
    expect(marks['Weekly repeat rules']).toBe('running');
    expect(marks['Routine editor work']).toBe('idle');
  });
});

describe('buildGroups', () => {
  const projects = [project('harbor', 'Harbor'), project('tempo', 'Tempo'), project('empty', 'Lumen Studio')];
  const summaries = [
    summary('carer', 'harbor', 'Carer home layout pass', { updatedAt: 30, accountId: 'acc-work', branch: 'feature/carer-home' }),
    summary('routine', 'harbor', 'Routine editor work', { updatedAt: 10, accountId: 'acc-claude' }),
    summary('repeat', 'tempo', 'Weekly repeat rules', { updatedAt: 20, accountId: 'acc-claude', branch: 'feat/routines' }),
  ];

  it('lists every project in store order, including ones without sessions', () => {
    const groups = buildGroups({ projects, summaries, accounts });
    expect(groups.map((g) => g.project.name)).toEqual(['Harbor', 'Tempo', 'Lumen Studio']);
    expect(groups[0]!.sessions.map((s) => s.conversation.id)).toEqual(['carer', 'routine']);
    expect(groups[2]!.sessions).toEqual([]);
  });

  it('search filters sessions across projects and drops groups without a match', () => {
    const groups = buildGroups({ projects, summaries, accounts, query: 'repeat' });
    expect(groups.map((g) => g.project.name)).toEqual(['Tempo']);
    expect(groups[0]!.sessions.map((s) => s.conversation.title)).toEqual(['Weekly repeat rules']);
  });

  it('search matches branch and account alias; every token must match', () => {
    expect(buildGroups({ projects, summaries, accounts, query: 'carer-home' }).flatMap((g) => g.sessions.map((s) => s.conversation.id))).toEqual(['carer']);
    expect(buildGroups({ projects, summaries, accounts, query: 'claude-work' }).flatMap((g) => g.sessions.map((s) => s.conversation.id))).toEqual(['carer']);
    expect(buildGroups({ projects, summaries, accounts, query: 'CLAUDE editor' }).flatMap((g) => g.sessions.map((s) => s.conversation.id))).toEqual(['routine']);
    expect(buildGroups({ projects, summaries, accounts, query: 'nothing matches this' })).toEqual([]);
  });

  it('a project-name match keeps all of its sessions', () => {
    const groups = buildGroups({ projects, summaries, accounts, query: 'harb' });
    expect(groups).toHaveLength(1);
    expect(groups[0]!.sessions).toHaveLength(2);
  });

  it('applies the group filter and sort', () => {
    const groups = buildGroups({ projects, summaries, accounts, groupQueries: { harbor: 'routine' } });
    expect(groups[0]!.sessions.map((s) => s.conversation.id)).toEqual(['routine']);
    const sorted = buildGroups({ projects, summaries, accounts, sorts: { harbor: 'account' } });
    expect(sorted[0]!.sessions.map((s) => s.conversation.id)).toEqual(['routine', 'carer']);   // claude < claude-work
  });

  it('skips archived sessions', () => {
    const archived = summary('old', 'harbor', 'Old', { updatedAt: 99 });
    archived.conversation.archived = true;
    expect(buildGroups({ projects, summaries: [...summaries, archived], accounts })[0]!.sessions.map((s) => s.conversation.id)).not.toContain('old');
  });

  it("a routine's run sessions are never in a group, so search doesn't find them either (they are on the Routines page's Runs tab)", () => {
    const run = summary('pr-run', 'harbor', 'Morning PR summary · Sep 21', { updatedAt: 99, accountId: 'acc-work' });
    run.conversation.routineId = 'routine-pr-summary';
    expect(isRoutineSession(run)).toBe(true);
    expect(isRoutineSession(summaries[0]!)).toBe(false);
    const all = [...summaries, run];
    expect(buildGroups({ projects, summaries: all, accounts })[0]!.sessions.map((s) => s.conversation.id)).toEqual(['carer', 'routine']);
    expect(buildGroups({ projects, summaries: all, accounts, query: 'morning pr' })).toEqual([]);
    expect(buildGroups({ projects, summaries: all, accounts, query: 'harbor' })[0]!.sessions.map((s) => s.conversation.id)).toEqual(['carer', 'routine']);
    expect(buildGroups({ projects, summaries: all, accounts, groupQueries: { harbor: 'summary' } })[0]!.sessions).toEqual([]);
  });

  it('the mock: the sample routine\'s run is not in Harbor\'s group', () => {
    const ctx = createMockContext();
    const groups = buildGroups({ projects: ctx.data.projects, summaries: ctx.summaries(), accounts: ctx.data.accounts });
    const harbor = groups.find((g) => g.project.id === 'proj-harbor')!;
    expect(harbor.sessions.map((s) => s.conversation.title)).toEqual(['Carer home layout pass', 'Availability sync fix', 'Routine editor work', 'Onboarding copy pass']);
    expect(ctx.summaries().some((s) => s.conversation.routineId && s.conversation.projectId === 'proj-harbor')).toBe(true);
  });
});

describe('sortSessions', () => {
  it('status order: awaiting, limited, running, then idle; newest first within a status', () => {
    const list = [
      summary('idle', 'p', 'Idle', { updatedAt: 50 }),
      summary('run', 'p', 'Run', { status: 'running', live: live('running'), updatedAt: 10 }),
      summary('lim', 'p', 'Lim', { status: 'awaiting', live: live('limited'), updatedAt: 5 }),
      summary('ask', 'p', 'Ask', { status: 'awaiting', live: live('requires_action'), updatedAt: 1 }),
      summary('idle2', 'p', 'Idle 2', { updatedAt: 60 }),
    ];
    expect(sortSessions(list, 'status').map((s) => s.conversation.id)).toEqual(['ask', 'lim', 'run', 'idle2', 'idle']);
    expect(sortSessions(list, 'recent').map((s) => s.conversation.id)).toEqual(['idle2', 'idle', 'run', 'lim', 'ask']);
  });
});

describe('visibleSessions', () => {
  const many = Array.from({ length: 11 }, (_, i) => summary(`s${i}`, 'p', `Session ${i}`, { updatedAt: 100 - i }));

  it(`shows ${SESSIONS_PER_GROUP} and reports the rest`, () => {
    const { shown, hidden } = visibleSessions(many);
    expect(shown).toHaveLength(8);
    expect(hidden).toBe(3);
    expect(visibleSessions(many, { expanded: true })).toEqual({ shown: many, hidden: 0 });
    expect(visibleSessions(many.slice(0, 8))).toEqual({ shown: many.slice(0, 8), hidden: 0 });
  });

  it('keeps a selected session visible even beyond the limit', () => {
    const { shown, hidden } = visibleSessions(many, { selectedId: 's10' });
    expect(shown.map((s) => s.conversation.id)).toContain('s10');
    expect(shown).toHaveLength(9);
    expect(hidden).toBe(2);
  });
});

describe('mostRecentProjectId', () => {
  it('prefers the selected project, else the one with the newest session activity', () => {
    const projects = [project('a', 'A', { lastOpenedAt: 5 }), project('b', 'B', { lastOpenedAt: 1 })];
    const summaries = [summary('x', 'b', 'X', { updatedAt: 50 })];
    expect(mostRecentProjectId(projects, summaries)).toBe('b');
    expect(mostRecentProjectId(projects, summaries, 'a')).toBe('a');
    expect(mostRecentProjectId(projects, summaries, 'gone')).toBe('b');
    expect(mostRecentProjectId([], [])).toBeUndefined();
  });

  it("ignores a routine's runs: a routine running every hour doesn't make its project the default", () => {
    const projects = [project('a', 'A', { lastOpenedAt: 5 }), project('b', 'B', { lastOpenedAt: 1 })];
    const hourly = summary('hourly', 'b', 'Hourly check · Sep 21', { updatedAt: 500 });
    hourly.conversation.routineId = 'routine-hourly';
    expect(mostRecentProjectId(projects, [hourly])).toBe('a');
    expect(mostRecentProjectId(projects, [hourly, summary('x', 'b', 'X', { updatedAt: 50 })])).toBe('b');
  });
});
