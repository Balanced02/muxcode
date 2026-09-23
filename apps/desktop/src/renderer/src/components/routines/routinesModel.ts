// Pure model of the Routines page's Runs tab (DESIGN §6.11 · ARCHITECTURE §6, §5.17): every run of every routine in one list, not
// scoped to a project. A row is a session a routine's run created (`Conversation.routineId`) joined with its run record, or a run
// record with no session to open (skipped, didn't start, or a started run whose session was archived or removed). Kept free of React
// so the rules are unit-tested directly (tests/unit/renderer/home/routinesModel.test.ts).

import type { SessionSummary } from '@shared/models';
import type { Routine, RoutineRun } from '@shared/routines';
import { sessionMark } from '../sidebar/sidebarModel';

export type RunRowState = 'running' | 'awaiting' | 'limited' | 'idle' | 'skipped' | 'failed' | 'gone';

export interface RunRow {
  key: string;
  /** The routine the run belongs to; undefined only when the session names none (never for a run record). */
  routineId?: string;
  /** The routine's current name, else "Deleted routine". */
  routineName: string;
  /** The session title, else the routine name. */
  title: string;
  /** When the run started (or was skipped / failed); the session's creation when no run record is kept for it any more. */
  at: number;
  trigger?: RoutineRun['trigger'];
  state: RunRowState;
  /** Why it was skipped or failed. */
  reason?: string;
  /** Only when the session exists (non-archived, in the summaries): the row opens it. */
  conversationId?: string;
  projectId: string;
  accountId?: string;
}

export interface RunRows {
  /** Running, awaiting you or limited: awaiting first, then limited, then running; newest first within each. */
  live: RunRow[];
  /** Everything else, newest first. */
  earlier: RunRow[];
}

export const DELETED_ROUTINE_NAME = 'Deleted routine';

export const TRIGGER_LABEL: Readonly<Record<RoutineRun['trigger'], string>> = { schedule: 'Scheduled', catchup: 'Caught up', manual: 'Run now' };

export const RUN_STATE_LABEL: Readonly<Record<RunRowState, string>> = {
  running: 'Running',
  awaiting: 'Awaiting you',
  limited: 'Limited',
  idle: 'Idle',
  skipped: 'Skipped',
  failed: "Didn't start",
  gone: 'Archived or removed',
};

const LIVE_RANK: Readonly<Partial<Record<RunRowState, number>>> = { awaiting: 0, limited: 1, running: 2 };

export const isLiveRun = (row: Pick<RunRow, 'state'>): boolean => LIVE_RANK[row.state] !== undefined;

type RoutineLike = Pick<Routine, 'id' | 'name' | 'projectId' | 'accountId' | 'runs'>;

export interface BuildRunRowsInput {
  routines: readonly RoutineLike[];
  summaries: readonly SessionSummary[];
  /**
   * Whether `summaries` has loaded (default true). Before it has — or when it failed with nothing loaded — a started run's session can't
   * be told apart from one that was archived or removed, so that run is left out rather than called "gone".
   */
  summariesReady?: boolean;
  /** Only this routine's rows (the Runs tab's filter). */
  routineId?: string;
}

/** A session's row state: its sidebar mark, with an idle worktree session plain idle. */
function sessionState(s: SessionSummary): RunRowState {
  const mark = sessionMark(s);
  return mark === 'worktree' ? 'idle' : mark;
}

/**
 * The union of (1) every non-archived session a routine's run created, joined with the run record that names it (trigger, time), and
 * (2) every run record with no session in the summaries. A run whose session is listed but untagged (created before sessions were
 * tagged and not yet backfilled) still gets its session row, so no run is lost. Until the summaries are ready, (2) holds only the
 * skipped and failed runs.
 */
export function buildRunRows({ routines, summaries, summariesReady = true, routineId }: BuildRunRowsInput): RunRows {
  const byConversation = new Map<string, { routine: RoutineLike; run: RoutineRun }>();
  for (const routine of routines) {
    for (const run of routine.runs) {
      if (!run.conversationId) continue;
      const prev = byConversation.get(run.conversationId);
      // Two records naming one session can't come from RoutineService; keep the newest.
      if (!prev || run.at > prev.run.at) byConversation.set(run.conversationId, { routine, run });
    }
  }
  const listed = new Map<string, SessionSummary>();
  for (const s of summaries) if (!s.conversation.archived) listed.set(s.conversation.id, s);

  const rows: RunRow[] = [];
  const seen = new Set<string>();
  const sessionRow = (s: SessionSummary, ownerId: string | undefined, run: RoutineRun | undefined): RunRow => {
    const routine = routines.find((r) => r.id === ownerId);
    const name = routine?.name ?? DELETED_ROUTINE_NAME;
    const c = s.conversation;
    return {
      key: `session:${c.id}`,
      ...(ownerId ? { routineId: ownerId } : {}),
      routineName: name,
      title: c.title.trim() || name,
      at: run?.at ?? c.createdAt,
      ...(run ? { trigger: run.trigger } : {}),
      state: sessionState(s),
      ...(run?.reason ? { reason: run.reason } : {}),
      conversationId: c.id,
      projectId: c.projectId,
      ...(s.accountId ? { accountId: s.accountId } : {}),
    };
  };

  for (const s of listed.values()) {
    const ownerId = s.conversation.routineId;
    if (!ownerId) continue;
    const joined = byConversation.get(s.conversation.id);
    rows.push(sessionRow(s, ownerId, joined?.run));
    seen.add(s.conversation.id);
  }

  for (const routine of routines) {
    for (const run of routine.runs) {
      if (run.conversationId && seen.has(run.conversationId)) continue;
      const untagged = run.conversationId ? listed.get(run.conversationId) : undefined;
      if (untagged) {
        rows.push(sessionRow(untagged, routine.id, run));
        seen.add(untagged.conversation.id);
        continue;
      }
      if (run.status === 'started' && !summariesReady) continue;
      rows.push({
        key: `run:${routine.id}:${run.id}`,
        routineId: routine.id,
        routineName: routine.name,
        title: routine.name,
        at: run.at,
        trigger: run.trigger,
        state: run.status === 'skipped' ? 'skipped' : run.status === 'failed' ? 'failed' : 'gone',
        ...(run.reason ? { reason: run.reason } : {}),
        projectId: routine.projectId,
        accountId: routine.accountId,
      });
    }
  }

  const mine = routineId === undefined ? rows : rows.filter((r) => r.routineId === routineId);
  const newest = (a: RunRow, b: RunRow) => b.at - a.at;
  return {
    live: mine.filter(isLiveRun).sort((a, b) => LIVE_RANK[a.state]! - LIVE_RANK[b.state]! || newest(a, b)),
    earlier: mine.filter((r) => !isLiveRun(r)).sort(newest),
  };
}

export interface RoutineRunsActivity {
  /** Routine sessions waiting on the owner (a permission prompt or question): the amber mark. */
  awaiting: number;
  /** Routine sessions working right now: the green mark. */
  running: number;
}

/** How many of the listed routine sessions await you / are running (the sidebar's Routines row and the Runs tab). */
export function routineRunsActivity(summaries: readonly SessionSummary[]): RoutineRunsActivity {
  const out: RoutineRunsActivity = { awaiting: 0, running: 0 };
  for (const s of summaries) {
    if (s.conversation.archived || !s.conversation.routineId) continue;
    const mark = sessionMark(s);
    if (mark === 'awaiting') out.awaiting += 1;
    else if (mark === 'running') out.running += 1;
  }
  return out;
}

/** The count per routine of its rows (the card's "All runs (N)"). */
export function runCountsByRoutine(rows: RunRows): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of [...rows.live, ...rows.earlier]) if (r.routineId) counts.set(r.routineId, (counts.get(r.routineId) ?? 0) + 1);
  return counts;
}
