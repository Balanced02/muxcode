// The startup backfill (services.ts backfillRoutineRuns, ARCHITECTURE §5.17): sessions routine runs started before Conversation.routineId
// existed are tagged with their routine, from the run records (a failed run included), the 'routine_ran' activity entries (a deleted or
// renamed routine's get `removed:<name>`) and, for a routine that still exists, the title its run gave the session. The first source
// to name a session wins; idempotent, and never fatal.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoutineRun } from '@shared/routines';
import { backfillRoutineRuns, type BackfillActivityEntry, type BackfillRoutine } from '../../../../src/main/services';
import { ConversationStore } from '../../../../src/main/sessions/ConversationStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

let root: string;
let store: ConversationStore;
let seq: number;
let clock: number;
let harbor: string;   // project ids
let tempo: string;

const run = (o: Partial<RoutineRun>): RoutineRun => ({ id: `run-${++seq}`, at: 1_000, trigger: 'schedule', status: 'started', ...o });
const routine = (o: Partial<BackfillRoutine> & Pick<BackfillRoutine, 'id'>): BackfillRoutine =>
  ({ name: 'Morning PR summary', projectId: harbor, createdAt: 1_000, runs: [], ...o });
const ran = (conversationId: string, name: string, o: Partial<BackfillActivityEntry> = {}): BackfillActivityEntry =>
  ({ kind: 'routine_ran', ts: clock, text: `Ran routine “${name}” in harbor`, projectId: harbor, conversationId, ...o });

/** A session as a routine run made it (SessionManager.create with `title`: a user title), or — `auto` — one the user started. */
function session(title: string, o: { projectId?: string; at?: number; auto?: boolean; origin?: 'app' | 'imported' } = {}): string {
  if (o.at !== undefined) clock = o.at;
  const c = store.createConversation({ projectId: o.projectId ?? harbor, permissionMode: 'default', origin: o.origin ?? 'app', title });
  if (!o.auto) store.renameConversation(c.id, title);
  return c.id;
}

const routineOf = (id: string) => store.getConversation(id)?.routineId;

beforeEach(async () => {
  root = makeTempDir('muxcode-routine-backfill-');
  seq = 0;
  clock = 1_000;
  for (const name of ['harbor', 'tempo']) fs.mkdirSync(path.join(root, 'Projects', name), { recursive: true });
  store = new ConversationStore({ dir: path.join(root, 'userData'), debounceMs: 5, now: () => clock, newId: () => `id-${++seq}` });
  await store.load();
  harbor = (await store.addProject(path.join(root, 'Projects', 'harbor'))).id;
  tempo = (await store.addProject(path.join(root, 'Projects', 'tempo'))).id;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.flush().catch(() => undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

describe('backfillRoutineRuns', () => {
  it("tags every run's session with its routine (failed runs included), skips runs without one, and is idempotent", () => {
    const make = () => store.createConversation({ projectId: harbor, permissionMode: 'default', origin: 'app' }).id;
    const [started, failed, triage, ordinary] = [make(), make(), make(), make()];
    const routines = [
      routine({ id: 'routine-pr-summary', runs: [
        run({ conversationId: started }),
        run({ status: 'failed', reason: "claude-work isn't available for new requests", conversationId: failed }),
        run({ status: 'skipped', reason: 'The previous run is still in progress' }),
        run({ conversationId: 'conv-removed' }),                            // its session was removed since: skipped
      ] }),
      routine({ id: 'routine-triage', name: 'Issue triage', runs: [run({ trigger: 'manual', conversationId: triage })] }),
      routine({ id: 'routine-never-ran', name: 'Weekly release notes' }),
    ];
    const tag = vi.spyOn(store, 'tagRoutineRuns');

    expect(backfillRoutineRuns(store, () => routines)).toBe(3);
    expect(tag).toHaveBeenCalledWith([
      { conversationId: started, routineId: 'routine-pr-summary' },
      { conversationId: failed, routineId: 'routine-pr-summary' },
      { conversationId: 'conv-removed', routineId: 'routine-pr-summary' },
      { conversationId: triage, routineId: 'routine-triage' },
    ]);
    expect(routineOf(started)).toBe('routine-pr-summary');
    expect(routineOf(failed)).toBe('routine-pr-summary');
    expect(routineOf(triage)).toBe('routine-triage');
    expect(store.getConversation(ordinary)).not.toHaveProperty('routineId');

    expect(backfillRoutineRuns(store, () => routines)).toBe(0);          // the next start changes nothing
    tag.mockClear();
    expect(backfillRoutineRuns(store, () => [routine({ id: 'routine-never-ran', name: 'Weekly release notes', runs: [run({ status: 'skipped' })] })])).toBe(0);
    expect(tag).not.toHaveBeenCalled();                                  // nothing to tag: the store is not asked
  });

  it('tags every session of a routine that ran more often than its 20 kept run records, from the activity log and the titles', () => {
    const sessions = Array.from({ length: 25 }, (_, i) => session(`Morning PR summary · Sep ${i + 1}`, { at: 2_000 + i * 1_000 }));
    // Newest first, at most 20 (ROUTINE_RUNS_KEPT): the five oldest sessions have no record any more.
    const records = sessions.slice(5).reverse().map((conversationId, i) => run({ at: 26_000 - i * 1_000, conversationId }));
    const pr = routine({ id: 'routine-pr-summary', runs: records });
    // The activity log was trimmed too: it still names two of the five.
    const entries = [ran(sessions[3]!, 'Morning PR summary', { ts: 5_000 }), ran(sessions[4]!, 'Morning PR summary', { ts: 6_000 })];
    const mine = session('Berth planner', { at: 27_000 });              // the user's own session in the same project

    expect(backfillRoutineRuns(store, () => [pr], () => entries)).toBe(25);
    for (const id of sessions) expect(routineOf(id)).toBe('routine-pr-summary');
    expect(routineOf(mine)).toBeUndefined();
    expect(backfillRoutineRuns(store, () => [pr], () => entries)).toBe(0);
  });

  it('matches titles only for sessions created before `titlesBefore`: a later one titled like a run is the user\'s own', () => {
    const before = session('Morning PR summary · Sep 1', { at: 3_000 });
    const mine = session('Morning PR summary · Sep 22', { at: 9_000 });   // named that by hand after runs were tagged at creation
    const pr = routine({ id: 'routine-pr-summary' });

    expect(backfillRoutineRuns(store, () => [pr], undefined, 9_000)).toBe(1);
    expect(routineOf(before)).toBe('routine-pr-summary');
    expect(routineOf(mine)).toBeUndefined();
    expect(backfillRoutineRuns(store, () => [pr], () => [ran(mine, 'Morning PR summary', { ts: 9_000 })], 9_000)).toBe(1);   // a logged run still counts
    expect(routineOf(mine)).toBe('routine-pr-summary');
  });

  it("tags a deleted routine's sessions from its activity entries with a `removed:` id no routine can have", () => {
    const nightly = session('Nightly deps check · Aug 30', { at: 3_000 });
    const bare = session('Nightly deps check · Aug 31', { at: 4_000 });
    const pr = session('Morning PR summary · Sep 1', { at: 5_000 });
    const entries = [
      ran(nightly, 'Nightly deps check', { ts: 3_000 }),
      ran(bare, 'Nightly deps check', { ts: 4_000, text: 'Ran routine “Nightly deps check”' }),   // its project was gone at the time
      ran(pr, 'Morning PR summary', { ts: 5_000 }),
      { kind: 'session_created', ts: 5_000, text: 'Started Morning PR summary · Sep 1 in harbor', projectId: harbor, conversationId: pr },
    ] satisfies BackfillActivityEntry[];

    expect(backfillRoutineRuns(store, () => [routine({ id: 'routine-pr-summary' })], () => entries)).toBe(3);
    expect(routineOf(nightly)).toBe('removed:Nightly deps check');
    expect(routineOf(bare)).toBe('removed:Nightly deps check');     // one deleted routine, one id
    expect(routineOf(pr)).toBe('routine-pr-summary');
  });

  it("gives a renamed routine's earlier runs a `removed:` id, and its kept run records its own", () => {
    const recorded = session('Morning PR summary · Sep 10', { at: 3_000 });
    const older = session('Morning PR summary · Sep 2', { at: 2_000 });
    const unlogged = session('Morning PR summary · Sep 1', { at: 1_500 });   // no record, no entry: its title names the old name
    const digest = routine({ id: 'routine-pr-summary', name: 'Morning PR digest', runs: [run({ conversationId: recorded })] });

    expect(backfillRoutineRuns(store, () => [digest], () => [ran(older, 'Morning PR summary', { ts: 2_000 })])).toBe(2);
    expect(routineOf(recorded)).toBe('routine-pr-summary');
    expect(routineOf(older)).toBe('removed:Morning PR summary');
    expect(routineOf(unlogged)).toBeUndefined();
  });

  it('maps an activity entry to a routine of that name only in the same project and only once the routine existed', () => {
    const before = session('Morning PR summary · Aug 2', { at: 2_000 });
    const elsewhere = session('Morning PR summary · Aug 3', { at: 6_000 });
    const now = session('Morning PR summary · Aug 4', { at: 6_000 });
    // Deleted, then made again under the same name at 5_000; a routine of that name in Tempo at 1_000.
    const again = routine({ id: 'routine-pr-summary-2', createdAt: 5_000 });
    const tempoPr = routine({ id: 'routine-tempo-pr', projectId: tempo });
    const entries = [
      ran(before, 'Morning PR summary', { ts: 2_000 }),
      ran(elsewhere, 'Morning PR summary', { ts: 6_000, projectId: 'proj-removed', text: 'Ran routine “Morning PR summary” in Acme' }),
      ran(now, 'Morning PR summary', { ts: 6_000 }),
    ];

    expect(backfillRoutineRuns(store, () => [again, tempoPr], () => entries)).toBe(3);
    expect(routineOf(before)).toBe('removed:Morning PR summary');
    expect(routineOf(elsewhere)).toBe('removed:Morning PR summary');
    expect(routineOf(now)).toBe('routine-pr-summary-2');
  });

  it("tags by title only a run's own title, in the routine's project, since the routine exists, on a session MuxCode made and named", () => {
    const pr = routine({ id: 'routine-pr-summary', name: 'Morning  PR summary (daily)', createdAt: 5_000 });   // a title collapses whitespace
    const run1 = session('Morning PR summary (daily) · Sep 16', { at: 6_000 });
    const mine = session('Berth planner', { at: 6_000 });
    const suffixed = session('Morning PR summary (daily) · Sep 16 follow-up', { at: 6_000 });
    const otherDate = session('Morning PR summary (daily) · 16 September', { at: 6_000 });
    const tempoTitled = session('Morning PR summary (daily) · Sep 16', { at: 6_000, projectId: tempo });
    const earlier = session('Morning PR summary (daily) · Sep 1', { at: 4_000 });
    const autoTitled = session('Morning PR summary (daily) · Sep 16', { at: 6_000, auto: true });
    const imported = session('Morning PR summary (daily) · Sep 16', { at: 6_000, origin: 'imported' });

    expect(backfillRoutineRuns(store, () => [pr], () => [])).toBe(1);
    expect(routineOf(run1)).toBe('routine-pr-summary');
    for (const id of [mine, suffixed, otherDate, tempoTitled, earlier, autoTitled, imported]) expect(routineOf(id)).toBeUndefined();
    // A title never names a deleted routine: with no routine left there is nothing to match.
    expect(backfillRoutineRuns(store, () => [], () => [])).toBe(0);
    expect(routineOf(earlier)).toBeUndefined();
  });

  it('the first source to name a session wins, and a tagged session is never re-tagged', () => {
    const a = session('Morning PR summary · Sep 1', { at: 2_000 });
    const b = session('Morning PR summary · Sep 2', { at: 3_000 });
    const tagged = session('Morning PR summary · Sep 3', { at: 4_000 });
    store.tagRoutineRuns([{ conversationId: tagged, routineId: 'routine-triage' }]);
    const pr = routine({ id: 'routine-pr-summary', runs: [run({ conversationId: a })] });
    const entries = [ran(a, 'Nightly deps check', { ts: 2_000 }), ran(b, 'Nightly deps check', { ts: 3_000 }), ran(tagged, 'Morning PR summary')];

    expect(backfillRoutineRuns(store, () => [pr], () => entries)).toBe(2);
    expect(routineOf(a)).toBe('routine-pr-summary');                // the run record, not the (odd) activity entry
    expect(routineOf(b)).toBe('removed:Nightly deps check');        // the activity entry, not the title
    expect(routineOf(tagged)).toBe('routine-triage');
    expect(store.getConversation(a)?.updatedAt).toBe(2_000);        // tagging is not activity
  });

  it('never fails startup: a throw from the store or the routines is logged and counts as nothing tagged', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { tagRoutineRuns: () => { throw new Error('conversations.json is read-only'); }, everyConversation: () => [] };
    expect(backfillRoutineRuns(broken, () => [routine({ id: 'routine-pr-summary', runs: [run({ conversationId: 'conv-1' })] })])).toBe(0);
    const entry = ran(session('Nightly deps check · Aug 30'), 'Nightly deps check');
    expect(backfillRoutineRuns(store, () => { throw new Error('routines.json went away'); }, () => [entry])).toBe(0);
    expect(routineOf(entry.conversationId!)).toBeUndefined();         // without the routines, no session is called a deleted routine's
    expect(logged).toHaveBeenCalledTimes(2);
    expect(String(logged.mock.calls[0]![0])).toMatch(/^\[muxcode\] /);
  });

  it('a throwing activity source (or conversation list) only loses its own share', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const recorded = session('Morning PR summary · Sep 2', { at: 3_000 });
    const titled = session('Morning PR summary · Sep 1', { at: 2_000 });
    const pr = routine({ id: 'routine-pr-summary', runs: [run({ conversationId: recorded })] });

    expect(backfillRoutineRuns(store, () => [pr], () => { throw new Error('activity.json is corrupt'); })).toBe(2);
    expect([routineOf(recorded), routineOf(titled)]).toEqual(['routine-pr-summary', 'routine-pr-summary']);

    const other = session('Nightly deps check · Aug 30', { at: 4_000 });
    const noList = { tagRoutineRuns: store.tagRoutineRuns.bind(store), everyConversation: (): never => { throw new Error('boom'); } };
    expect(backfillRoutineRuns(noList, () => [pr], () => [ran(other, 'Nightly deps check')])).toBe(1);
    expect(routineOf(other)).toBe('removed:Nightly deps check');
    expect(logged).toHaveBeenCalledTimes(2);
    expect(logged.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/^\[muxcode\] .*activity/), expect.stringMatching(/^\[muxcode\] .*titles/)]);
  });
});
