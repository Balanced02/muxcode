// The Routines page's Runs tab model (DESIGN §6.11 · ARCHITECTURE §6, §5.17): the union of routine sessions and run records, the join
// between them, deleted routines, runs whose session is gone (only once the summaries are ready), archived sessions, the live ordering
// and the per-routine filter.
import { describe, expect, it } from 'vitest';
import type { Conversation, LiveSessionState, SessionSummary } from '@shared/models';
import type { RoutineRun, RoutineView } from '@shared/routines';
import {
  buildRunRows, routineRunsActivity, runCountsByRoutine, DELETED_ROUTINE_NAME,
} from '../../../../src/renderer/src/components/routines/routinesModel';
import { createMockContext } from '../../../../src/renderer/src/mock/context';

const HOUR = 3_600_000;
const T = 1_800_000_000_000;

function summary(id: string, o: { routineId?: string; title?: string; at?: number; projectId?: string; accountId?: string; archived?: boolean; worktree?: boolean;
  status?: SessionSummary['status']; live?: Partial<LiveSessionState> } = {}): SessionSummary {
  const conversation: Conversation = {
    id, projectId: o.projectId ?? 'proj-harbor', title: o.title ?? `Session ${id}`, cwd: '/Users/alex/Projects/harbor', createdAt: o.at ?? T, updatedAt: o.at ?? T,
    permissionMode: 'default', segments: [], origin: 'app',
    ...(o.routineId ? { routineId: o.routineId } : {}),
    ...(o.archived ? { archived: true } : {}),
    ...(o.worktree ? { worktree: { path: `/Users/alex/.muxcode/worktrees/${id}`, branch: `session/${id}`, baseBranch: 'main', createdByApp: true } } : {}),
  };
  const live: LiveSessionState | undefined = o.live
    ? { conversationId: id, phase: 'idle', mode: 'chat', accountId: o.accountId ?? 'acc-work', permissionMode: 'default', pendingPermissions: [], ...o.live }
    : undefined;
  return { conversation, status: o.status ?? 'idle', accountId: o.accountId ?? 'acc-work', ...(live ? { live } : {}) };
}

const run = (id: string, at: number, o: Partial<RoutineRun> = {}): RoutineRun => ({ id, at, trigger: 'schedule', status: 'started', ...o });

function routine(id: string, name: string, runs: RoutineRun[], o: Partial<RoutineView> = {}): RoutineView {
  return {
    id, name, prompt: 'Do the thing.', projectId: 'proj-harbor', accountId: 'acc-work', permissionMode: 'default', schedule: { kind: 'manual' }, enabled: true,
    createdAt: T - 100 * HOUR, updatedAt: T - 100 * HOUR, runs, ...o,
  };
}

const permission = { requestId: 'r', toolName: 'Bash', input: {}, toolUseId: 't' };

describe('buildRunRows', () => {
  it('joins each routine session with the run that started it; records without a session get their own rows', () => {
    const routines = [
      routine('r-pr', 'Morning PR summary', [
        run('run-3', T - 1 * HOUR, { conversationId: 'c-new', trigger: 'manual' }),
        run('run-2', T - 3 * HOUR, { trigger: 'catchup', status: 'skipped', reason: 'claude-work is limited · resets 2:00 PM' }),
        run('run-1', T - 5 * HOUR, { status: 'failed', reason: 'claude-work needs to be connected again' }),
      ]),
    ];
    const summaries = [
      summary('c-new', { routineId: 'r-pr', title: 'Morning PR summary · Sep 21', at: T - 1 * HOUR + 500 }),
      summary('c-plain', { title: 'Not a routine session' }),
    ];
    const { live, earlier } = buildRunRows({ routines, summaries });
    expect(live).toEqual([]);
    expect(earlier.map((r) => [r.key, r.state, r.title, r.trigger])).toEqual([
      ['session:c-new', 'idle', 'Morning PR summary · Sep 21', 'manual'],
      ['run:r-pr:run-2', 'skipped', 'Morning PR summary', 'catchup'],
      ['run:r-pr:run-1', 'failed', 'Morning PR summary', 'schedule'],
    ]);
    // The run's time, not the session's; the account of the session; the project of the session.
    expect(earlier[0]).toMatchObject({ at: T - 1 * HOUR, conversationId: 'c-new', routineId: 'r-pr', routineName: 'Morning PR summary', accountId: 'acc-work', projectId: 'proj-harbor' });
    expect(earlier[1]).toMatchObject({ reason: 'claude-work is limited · resets 2:00 PM', accountId: 'acc-work', projectId: 'proj-harbor' });
    expect(earlier[1]!.conversationId).toBeUndefined();
    expect(earlier[2]!.reason).toBe('claude-work needs to be connected again');
  });

  it("a session whose routine was deleted stays, named \"Deleted routine\", at the session's creation time", () => {
    const { earlier } = buildRunRows({ routines: [], summaries: [summary('c-old', { routineId: 'r-gone', title: '', at: T - 30 * HOUR })] });
    expect(earlier).toHaveLength(1);
    expect(earlier[0]).toMatchObject({ routineId: 'r-gone', routineName: DELETED_ROUTINE_NAME, title: DELETED_ROUTINE_NAME, at: T - 30 * HOUR, conversationId: 'c-old' });
    expect(earlier[0]!.trigger).toBeUndefined();
  });

  it('a started run whose session was archived or removed is "gone" and opens nothing; archived sessions are never rows', () => {
    const routines = [routine('r-pr', 'Morning PR summary', [
      run('run-2', T - 1 * HOUR, { conversationId: 'c-archived' }),
      run('run-1', T - 2 * HOUR, { conversationId: 'c-removed' }),
    ])];
    const summaries = [summary('c-archived', { routineId: 'r-pr', archived: true })];
    const { live, earlier } = buildRunRows({ routines, summaries });
    expect(live).toEqual([]);
    expect(earlier.map((r) => [r.key, r.state, r.conversationId])).toEqual([
      ['run:r-pr:run-2', 'gone', undefined],
      ['run:r-pr:run-1', 'gone', undefined],
    ]);
  });

  it('before the summaries are ready, a started run whose session is not listed is left out, never called "gone"', () => {
    const routines = [routine('r-pr', 'Morning PR summary', [
      run('run-3', T - 1 * HOUR, { conversationId: 'c-listed' }),
      run('run-2', T - 2 * HOUR, { conversationId: 'c-not-loaded' }),
      run('run-1', T - 3 * HOUR, { status: 'skipped', reason: 'Paused' }),
    ])];
    const summaries = [summary('c-listed', { routineId: 'r-pr' })];
    const waiting = buildRunRows({ routines, summaries, summariesReady: false });
    expect([...waiting.live, ...waiting.earlier].map((r) => `${r.key}:${r.state}`)).toEqual(['session:c-listed:idle', 'run:r-pr:run-1:skipped']);
    // Once they are, the same run is judged: its session is in no list, so it was archived or removed.
    const ready = buildRunRows({ routines, summaries, summariesReady: true });
    expect(ready.earlier.map((r) => `${r.key}:${r.state}`)).toEqual(['session:c-listed:idle', 'run:r-pr:run-2:gone', 'run:r-pr:run-1:skipped']);
    expect(buildRunRows({ routines, summaries })).toEqual(ready);   // ready is the default
  });

  it("a run's session that is listed but not tagged yet (before the backfill) still gets its session row", () => {
    const routines = [routine('r-pr', 'Morning PR summary', [run('run-1', T - HOUR, { conversationId: 'c-untagged' })])];
    const { earlier } = buildRunRows({ routines, summaries: [summary('c-untagged', { title: 'Morning PR summary · Sep 20' })] });
    expect(earlier).toHaveLength(1);
    expect(earlier[0]).toMatchObject({ key: 'session:c-untagged', routineId: 'r-pr', conversationId: 'c-untagged', state: 'idle' });
  });

  it('live rows: awaiting first, then limited, then running, newest first within each; an idle worktree session is plain idle', () => {
    const summaries = [
      summary('run-old', { routineId: 'r', at: T - 5 * HOUR, status: 'running', live: { phase: 'running' } }),
      summary('run-new', { routineId: 'r', at: T - 1 * HOUR, status: 'running', live: { phase: 'running' } }),
      summary('limited', { routineId: 'r', at: T, status: 'awaiting', live: { phase: 'limited' } }),
      summary('ask-old', { routineId: 'r', at: T - 4 * HOUR, status: 'awaiting', live: { phase: 'requires_action', pendingPermissions: [permission] } }),
      summary('ask-new', { routineId: 'r', at: T - 2 * HOUR, status: 'awaiting', live: { phase: 'requires_action', pendingPermissions: [permission] } }),
      summary('tree', { routineId: 'r', at: T - 3 * HOUR, worktree: true }),
    ];
    const { live, earlier } = buildRunRows({ routines: [routine('r', 'Nightly', [])], summaries });
    expect(live.map((r) => `${r.conversationId}:${r.state}`)).toEqual(['ask-new:awaiting', 'ask-old:awaiting', 'limited:limited', 'run-new:running', 'run-old:running']);
    expect(earlier.map((r) => `${r.conversationId}:${r.state}`)).toEqual(['tree:idle']);
  });

  it("routineId narrows to that routine's rows; counts per routine for the cards", () => {
    const routines = [
      routine('r-a', 'A', [run('a-2', T - HOUR, { conversationId: 'ca' }), run('a-1', T - 2 * HOUR, { status: 'skipped', reason: 'Paused' })]),
      routine('r-b', 'B', [run('b-1', T - 3 * HOUR, { conversationId: 'cb' })]),
    ];
    const summaries = [summary('ca', { routineId: 'r-a' }), summary('cb', { routineId: 'r-b', status: 'running', live: { phase: 'running' } }), summary('cx', { routineId: 'r-x' })];
    const all = buildRunRows({ routines, summaries });
    expect([...all.live, ...all.earlier]).toHaveLength(4);
    const onlyA = buildRunRows({ routines, summaries, routineId: 'r-a' });
    expect(onlyA.live).toEqual([]);
    expect(onlyA.earlier.map((r) => r.key)).toEqual(['session:ca', 'run:r-a:a-1']);
    expect(Object.fromEntries(runCountsByRoutine(all))).toEqual({ 'r-a': 2, 'r-b': 1, 'r-x': 1 });
  });

  it('matches the mock: the sample routine has one idle session row and one skipped run', () => {
    const ctx = createMockContext();
    const now = Date.now();
    const routines = [routine('routine-pr-summary', 'Morning PR summary', [
      run('run-2', now - 3 * HOUR, { conversationId: 'conv-routine-pr-summary' }),
      run('run-1', now - 27 * HOUR, { trigger: 'catchup', status: 'skipped', reason: 'claude-work is limited · resets 2:00 PM' }),
    ])];
    const { live, earlier } = buildRunRows({ routines, summaries: ctx.summaries() });
    expect(live).toEqual([]);
    expect(earlier.map((r) => r.state)).toEqual(['idle', 'skipped']);
    expect(earlier[0]!.title).toMatch(/^Morning PR summary · /);
  });
});

describe('routineRunsActivity', () => {
  it('counts the routine sessions awaiting you and running (not other sessions, not archived ones)', () => {
    const summaries = [
      summary('a', { routineId: 'r', status: 'awaiting', live: { phase: 'requires_action', pendingPermissions: [permission] } }),
      summary('b', { routineId: 'r', status: 'running', live: { phase: 'running' } }),
      summary('c', { routineId: 'r', status: 'running', live: { phase: 'running' } }),
      summary('d', { routineId: 'r', status: 'awaiting', live: { phase: 'limited' } }),
      summary('e', { routineId: 'r', archived: true, status: 'running', live: { phase: 'running' } }),
      summary('f', { status: 'running', live: { phase: 'running' } }),
    ];
    expect(routineRunsActivity(summaries)).toEqual({ awaiting: 1, running: 2 });
    expect(routineRunsActivity([])).toEqual({ awaiting: 0, running: 0 });
  });
});
