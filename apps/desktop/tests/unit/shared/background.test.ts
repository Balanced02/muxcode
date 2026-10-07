import { describe, expect, it } from 'vitest';
import type { BackgroundState, BackgroundTask, BgStatus } from '@shared/transcript/background';
import {
  applyBackgroundFrame,
  applyBackgroundRecord,
  applyDiskAgentMeta,
  backgroundCounts,
  backgroundTasks,
  createBackgroundState,
} from '@shared/transcript/background';

// All data below is synthetic placeholder data (public repo: never real transcript/journal content, labels, prompts, UUIDs or paths).

// ---- frame factories --------------------------------------------------------------------------------------------

const started = (o: Record<string, unknown>) => ({ type: 'system', subtype: 'task_started', ...o });
const updated = (task_id: string, patch: Record<string, unknown>) => ({ type: 'system', subtype: 'task_updated', task_id, patch });
const progress = (o: Record<string, unknown>) => ({ type: 'system', subtype: 'task_progress', ...o });
const notification = (o: Record<string, unknown>) => ({ type: 'system', subtype: 'task_notification', ...o });
const changed = (ids: string[]) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: ids.map((id) => ({ task_id: id })) });
const init = () => ({ type: 'system', subtype: 'init' });

/** Materialise and return the one task with `id` (fails the test if absent). */
function taskById(state: BackgroundState, id: string, parentAlive = true): BackgroundTask {
  const t = backgroundTasks(state, { parentAlive }).find((x) => x.id === id);
  if (!t) throw new Error(`no task ${id}`);
  return t;
}

const bg = (o: Partial<BackgroundTask> & { status: BgStatus }): BackgroundTask => ({
  id: o.id ?? 't', kind: o.kind ?? 'agent', background: o.background ?? true, title: o.title ?? 'x', source: o.source ?? 'live', ...o,
});

// ---- tests ------------------------------------------------------------------------------------------------------

describe('createBackgroundState', () => {
  it('starts empty', () => {
    const state = createBackgroundState();
    expect(backgroundTasks(state, { parentAlive: true })).toEqual([]);
    expect(backgroundCounts(backgroundTasks(state, { parentAlive: true }))).toEqual({ running: 0, total: 0 });
  });

  it('ignores unrelated / unknown frames and non-system frames', () => {
    const state = createBackgroundState();
    expect(applyBackgroundFrame(state, { type: 'assistant' }, 1)).toBe(false);
    expect(applyBackgroundFrame(state, { type: 'system', subtype: 'mystery' }, 1)).toBe(false);
    expect(applyBackgroundFrame(state, 'not-an-object', 1)).toBe(false);
    expect(applyBackgroundFrame(state, null, 1)).toBe(false);
    expect(backgroundTasks(state, { parentAlive: true })).toEqual([]);
  });
});

describe('task_started', () => {
  it('creates a running agent keyed by task_id, with title/kind/background/ambient', () => {
    const state = createBackgroundState();
    const changedNow = applyBackgroundFrame(
      state,
      started({ task_id: 'a-0000000000000001', task_type: 'local_agent', description: 'Investigate the flaky test', subagent_type: 'debugger', tool_use_id: 'toolu_1', spawn_depth: 1, prompt: 'SECRET PROMPT should never be stored' }),
      1000,
    );
    expect(changedNow).toBe(true);
    const t = taskById(state, 'a-0000000000000001');
    expect(t.kind).toBe('agent');
    expect(t.status).toBe('running');
    expect(t.background).toBe(true);
    expect(t.ambient).toBe(false);
    expect(t.title).toBe('Investigate the flaky test');
    expect(t.wireType).toBe('local_agent');
    expect(t.agentType).toBe('debugger');
    expect(t.toolUseId).toBe('toolu_1');
    expect(t.spawnDepth).toBe(1);
    expect(t.startedAt).toBe(1000);
    expect(t.source).toBe('live');
    // The raw prompt must never surface anywhere on the task.
    expect(JSON.stringify(t)).not.toContain('SECRET PROMPT');
  });

  it('returns false when there is no task_id', () => {
    const state = createBackgroundState();
    expect(applyBackgroundFrame(state, started({ task_type: 'local_agent', description: 'x' }), 1)).toBe(false);
    expect(backgroundTasks(state, { parentAlive: true })).toEqual([]);
  });

  it('falls back to a kind label when there is no description, and marks ambient tasks', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'b-00000001', task_type: 'local_bash', ambient: true }), 1);
    const t = taskById(state, 'b-00000001');
    expect(t.title).toBe('Shell');
    expect(t.ambient).toBe(true);
  });

  it('treats a local_bash monitor as kind monitor', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'b-00000002', task_type: 'local_bash', kind: 'monitor', description: 'watch build' }), 1);
    expect(taskById(state, 'b-00000002').kind).toBe('monitor');
  });
});

describe('task_progress', () => {
  it('sets lastActivity and usage', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-0000000000000002', task_type: 'local_agent', description: 'Refactor module' }), 1);
    const ok = applyBackgroundFrame(
      state,
      progress({ task_id: 'a-0000000000000002', description: 'Editing files', usage: { total_tokens: 1200, tool_uses: 5, duration_ms: 8000 } }),
      2,
    );
    expect(ok).toBe(true);
    const t = taskById(state, 'a-0000000000000002');
    expect(t.lastActivity).toBe('Editing files');
    expect(t.usage).toEqual({ tokens: 1200, toolUses: 5, durationMs: 8000 });
  });

  it('uses last_tool_name for lastActivity only when there is no description', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, progress({ task_id: 'a-0000000000000003', last_tool_name: 'Grep' }), 1);
    expect(taskById(state, 'a-0000000000000003').lastActivity).toBe('Grep');
  });
});

describe('workflow progress', () => {
  it('builds phases and agents, upserts by index/agentId, and keeps arrays when workflow_progress is absent', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'w-00000001', task_type: 'local_workflow', workflow_name: 'Verify', description: 'Verify the diff' }), 1);
    applyBackgroundFrame(
      state,
      progress({
        task_id: 'w-00000001',
        description: 'Phase 1: reviewing',
        workflow_progress: [
          { type: 'workflow_phase', index: 0, title: 'Review' },
          { type: 'workflow_phase', index: 1, title: 'Test' },
          { type: 'workflow_agent', index: 0, label: 'reviewer', state: 'start', queuedAt: 10, agentId: 'wf-a1', phaseIndex: 0, phaseTitle: 'Review' },
          { type: 'workflow_agent', index: 1, label: 'tester', state: 'progress', startedAt: 20, agentId: 'wf-a2', model: 'haiku' },
          { type: 'workflow_log', message: 'should be ignored' },
        ],
      }),
      2,
    );
    let t = taskById(state, 'w-00000001');
    expect(t.kind).toBe('workflow');
    expect(t.name).toBe('Verify');
    expect(t.workflow?.phases).toEqual([
      { index: 0, title: 'Review' },
      { index: 1, title: 'Test' },
    ]);
    expect(t.workflow?.agentCount).toBe(2);
    const agents = t.workflow?.agents ?? [];
    expect(agents[0]).toMatchObject({ index: 0, label: 'reviewer', state: 'queued', agentId: 'wf-a1', phaseIndex: 0, phaseTitle: 'Review' });
    expect(agents[1]).toMatchObject({ index: 1, label: 'tester', state: 'running', agentId: 'wf-a2', model: 'haiku' });

    // Upsert by agentId: a1 advances to done; a new agent appears.
    applyBackgroundFrame(
      state,
      progress({
        task_id: 'w-00000001',
        workflow_progress: [
          { type: 'workflow_agent', index: 0, label: 'reviewer', state: 'done', agentId: 'wf-a1', tokens: 300 },
          { type: 'workflow_agent', index: 2, label: 'builder', state: 'start', startedAt: 30, agentId: 'wf-a3' },
        ],
      }),
      3,
    );
    t = taskById(state, 'w-00000001');
    expect(t.workflow?.agentCount).toBe(3);
    const byId = Object.fromEntries((t.workflow?.agents ?? []).map((a) => [a.agentId, a]));
    expect(byId['wf-a1']).toMatchObject({ state: 'done', tokens: 300, phaseTitle: 'Review' }); // merged: kept phaseTitle from before
    expect(byId['wf-a3']).toMatchObject({ state: 'running', index: 2 });

    // A later progress with NO workflow_progress field keeps the arrays intact and still updates lastActivity.
    applyBackgroundFrame(state, progress({ task_id: 'w-00000001', description: 'still going' }), 4);
    t = taskById(state, 'w-00000001');
    expect(t.workflow?.phases).toHaveLength(2);
    expect(t.workflow?.agents).toHaveLength(3);
    expect(t.lastActivity).toBe('still going');
  });

  it('keys a workflow agent by its slot index, as the CLI does: a queued slot that later gets an agentId is one agent, not two', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'w-00000002', task_type: 'local_workflow', workflow_name: 'Verify' }), 1);
    // Queued: no agent spawned yet, so no agentId (TF 5.8: `start` with queuedAt and no startedAt).
    applyBackgroundFrame(state, progress({ task_id: 'w-00000002', workflow_progress: [
      { type: 'workflow_agent', index: 0, label: 'tester', state: 'start', queuedAt: 10 },
    ] }), 2);
    // Spawned: the same slot now carries its agentId and is running.
    applyBackgroundFrame(state, progress({ task_id: 'w-00000002', workflow_progress: [
      { type: 'workflow_agent', index: 0, label: 'tester', state: 'progress', queuedAt: 10, startedAt: 20, agentId: 'wf-b1' },
    ] }), 3);
    const t = taskById(state, 'w-00000002');
    expect(t.workflow?.agents).toHaveLength(1); // not a frozen `queued` ghost next to the running agent
    expect(t.workflow?.agentCount).toBe(1);
    expect(t.workflow?.agents[0]).toMatchObject({ index: 0, agentId: 'wf-b1', state: 'running', queuedAt: 10, startedAt: 20 });
  });

  it('a retry that respawns a slot under a new agentId replaces it, dropping the failed attempt’s per-run facts', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'w-00000003', task_type: 'local_workflow', workflow_name: 'Verify' }), 1);
    applyBackgroundFrame(state, progress({ task_id: 'w-00000003', workflow_progress: [
      { type: 'workflow_agent', index: 1, label: 'builder', state: 'error', phaseIndex: 0, phaseTitle: 'Build', agentId: 'wf-c1', error: 'stalled',
        lastToolName: 'Bash', lastToolSummary: 'Ran npm test', durationMs: 180_000, tokens: 900, toolCalls: 4, attempt: 1 },
    ] }), 2);
    applyBackgroundFrame(state, progress({ task_id: 'w-00000003', workflow_progress: [
      { type: 'workflow_agent', index: 1, label: 'builder', state: 'progress', agentId: 'wf-c2', startedAt: 30, attempt: 2 },
    ] }), 3);
    const agents = taskById(state, 'w-00000003').workflow?.agents ?? [];
    expect(agents).toHaveLength(1);
    const a = agents[0]!;
    expect(a).toMatchObject({ index: 1, label: 'builder', agentId: 'wf-c2', state: 'running', attempt: 2, startedAt: 30, phaseIndex: 0, phaseTitle: 'Build' });
    // Nothing of attempt 1 leaks onto attempt 2: no stale error, tool line, duration or counters.
    for (const k of ['error', 'lastToolName', 'lastToolSummary', 'durationMs', 'tokens', 'toolCalls'] as const) expect(a[k]).toBeUndefined();
  });

  it('captures agentType and the CLI-written progress fields on a workflow agent', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'w-00000004', task_type: 'local_workflow', workflow_name: 'Verify' }), 1);
    applyBackgroundFrame(state, progress({ task_id: 'w-00000004', workflow_progress: [
      { type: 'workflow_agent', index: 0, label: 'reviewer', state: 'progress', agentId: 'wf-d1', agentType: 'workflow-subagent',
        lastProgressAt: 40, lastToolName: 'Edit', lastToolSummary: 'Edited src/app.ts', durationMs: 5_000, attempt: 1 },
    ] }), 2);
    expect(taskById(state, 'w-00000004').workflow?.agents[0]).toMatchObject({
      agentType: 'workflow-subagent', lastProgressAt: 40, lastToolName: 'Edit', lastToolSummary: 'Edited src/app.ts', durationMs: 5_000, attempt: 1,
    });
  });
});

describe('a finished live workflow settles its leftover agents', () => {
  const leftover = [
    { type: 'workflow_agent', index: 0, label: 'done one', state: 'done', agentId: 'wf-e0' },
    { type: 'workflow_agent', index: 1, label: 'left running', state: 'progress', agentId: 'wf-e1', startedAt: 20 },
    { type: 'workflow_agent', index: 2, label: 'never started', state: 'start', queuedAt: 10 },
  ];
  const launch = (state: BackgroundState, id: string) => {
    applyBackgroundFrame(state, started({ task_id: id, task_type: 'local_workflow', workflow_name: 'Verify' }), 1);
    applyBackgroundFrame(state, progress({ task_id: id, workflow_progress: leftover }), 2);
  };
  const states = (t: BackgroundTask) => t.workflow?.agents.map((a) => a.state);

  it('marks running/queued agents as error once a task_notification ends the run (as the disk reader does)', () => {
    const state = createBackgroundState();
    launch(state, 'w-000f0001');
    expect(states(taskById(state, 'w-000f0001'))).toEqual(['done', 'running', 'queued']);
    applyBackgroundFrame(state, notification({ task_id: 'w-000f0001', status: 'stopped' }), 3);
    expect(states(taskById(state, 'w-000f0001'))).toEqual(['done', 'error', 'error']);
  });

  it('settles them for a terminal task_updated status and for a run that ended with its process — but not while paused', () => {
    const state = createBackgroundState();
    launch(state, 'w-000f0002');
    applyBackgroundFrame(state, updated('w-000f0002', { status: 'paused' }), 3);
    expect(states(taskById(state, 'w-000f0002'))).toEqual(['done', 'running', 'queued']); // paused is live: its agents resume
    applyBackgroundFrame(state, updated('w-000f0002', { status: 'failed' }), 4);
    expect(states(taskById(state, 'w-000f0002'))).toEqual(['done', 'error', 'error']);

    launch(state, 'w-000f0003');
    expect(states(taskById(state, 'w-000f0003', false))).toEqual(['done', 'error', 'error']); // parent gone: materialises as `ended`
    expect(states(taskById(state, 'w-000f0003', true))).toEqual(['done', 'running', 'queued']); // the reducer's own state is untouched
  });

  it('still shows the final states a late workflow_progress reports after the notification', () => {
    const state = createBackgroundState();
    launch(state, 'w-000f0004');
    applyBackgroundFrame(state, notification({ task_id: 'w-000f0004', status: 'completed' }), 3);
    applyBackgroundFrame(state, progress({ task_id: 'w-000f0004', workflow_progress: [
      { type: 'workflow_agent', index: 1, label: 'left running', state: 'done', agentId: 'wf-e1' },
    ] }), 4);
    expect(states(taskById(state, 'w-000f0004'))).toEqual(['done', 'done', 'error']);
  });

  it('keeps a paused workflow paused, agents and all, when it leaves the level signal (which lists only running/pending, TF 5.8)', () => {
    const state = createBackgroundState();
    launch(state, 'w-000f0005');
    applyBackgroundFrame(state, changed(['w-000f0005']), 3);
    applyBackgroundFrame(state, updated('w-000f0005', { status: 'paused' }), 4);
    applyBackgroundFrame(state, changed([]), 5); // the CLI's membership drops a paused task by design
    const paused = taskById(state, 'w-000f0005');
    expect(paused.status).toBe('paused'); // not `ended`: the run waits to resume
    expect(states(paused)).toEqual(['done', 'running', 'queued']);
    expect(backgroundCounts([paused]).running).toBe(1);
    // Resumed: back in the level signal and running. A paused run whose process is gone still ends.
    applyBackgroundFrame(state, updated('w-000f0005', { status: 'running' }), 6);
    applyBackgroundFrame(state, changed(['w-000f0005']), 7);
    expect(taskById(state, 'w-000f0005').status).toBe('running');
    applyBackgroundFrame(state, updated('w-000f0005', { status: 'paused' }), 8);
    expect(taskById(state, 'w-000f0005', false).status).toBe('ended');
  });
});

describe('launch tool results (live user frames)', () => {
  const toolResult = (result: Record<string, unknown>) => ({
    type: 'user', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'launched' }] },
    tool_use_result: result,
  });
  const workflowLaunch = {
    status: 'async_launched', taskId: 'w-0000aa01', taskType: 'local_workflow', workflowName: 'Verify', runId: 'wf_00000000-001',
    transcriptDir: '/Users/alex/.claude/projects/-Users-alex-harbor/sid-1/subagents/workflows/wf_00000000-001',
    scriptPath: '/Users/alex/.claude/projects/-Users-alex-harbor/sid-1/workflows/scripts/verify-wf_00000000-001.js',
  };

  it('gives a live workflow its runId, transcriptDir and scriptPath from the Workflow tool result (TF 5.8)', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'w-0000aa01', task_type: 'local_workflow', workflow_name: 'Verify' }), 1);
    expect(applyBackgroundFrame(state, toolResult(workflowLaunch), 2)).toBe(true);
    const t = taskById(state, 'w-0000aa01');
    expect(t.workflow).toMatchObject({ runId: workflowLaunch.runId, transcriptDir: workflowLaunch.transcriptDir, scriptPath: workflowLaunch.scriptPath });
    expect(t.source).toBe('live'); // still the live task: Stop stays available
    expect(t.status).toBe('running');
  });

  it('holds the facts when the tool result arrives before task_started, without inventing a task', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, toolResult(workflowLaunch), 1);
    expect(backgroundTasks(state, { parentAlive: true })).toEqual([]); // no phantom task from a result alone
    applyBackgroundFrame(state, started({ task_id: 'w-0000aa01', task_type: 'local_workflow', workflow_name: 'Verify' }), 2);
    expect(taskById(state, 'w-0000aa01').workflow?.runId).toBe(workflowLaunch.runId);
  });

  it('gives a live agent its resolved model from the Agent launch result', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000aa002', task_type: 'local_agent', description: 'Review' }), 1);
    applyBackgroundFrame(state, toolResult({ status: 'async_launched', agentId: 'a-00000000000aa002', description: 'Review', prompt: 'SECRET PROMPT', resolvedModel: 'claude-sonnet-4-6' }), 2);
    const t = taskById(state, 'a-00000000000aa002');
    expect(t.model).toBe('claude-sonnet-4-6');
    expect(JSON.stringify(t)).not.toContain('SECRET PROMPT');
  });

  it('ignores other user frames and launch results that carry nothing to attach', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'w-0000aa03', task_type: 'local_workflow' }), 1);
    expect(applyBackgroundFrame(state, { type: 'user', message: { role: 'user', content: 'hello' } }, 2)).toBe(false);
    expect(applyBackgroundFrame(state, toolResult({ stdout: 'ok', stderr: '' }), 2)).toBe(false);
    expect(applyBackgroundFrame(state, toolResult({ status: 'async_launched', taskId: 'w-0000aa03', error: 'script failed to parse' }), 2)).toBe(false);
    expect(taskById(state, 'w-0000aa03').workflow?.runId).toBeUndefined();
    // Another task type's launch, and an Agent launch with no resolved model, have nothing to attach either.
    expect(applyBackgroundFrame(state, toolResult({ status: 'async_launched', taskId: 'w-0000aa03', taskType: 'local_bash', runId: 'wf_x' }), 3)).toBe(false);
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000aa004', task_type: 'local_agent' }), 3);
    expect(applyBackgroundFrame(state, toolResult({ status: 'async_launched', agentId: 'a-00000000000aa004', description: 'x' }), 4)).toBe(false);
    expect(taskById(state, 'a-00000000000aa004').model).toBeUndefined();
  });

  it('holds at most 32 early results (oldest dropped), across a per-turn init, and a fresh state (a new process) holds none', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, init(), 0); // the process's first turn
    const id = (i: number) => `w-held${String(i).padStart(4, '0')}`;
    for (let i = 0; i <= 32; i++) applyBackgroundFrame(state, toolResult({ ...workflowLaunch, taskId: id(i), runId: `wf_run-${i}` }), i);
    applyBackgroundFrame(state, started({ task_id: id(0), task_type: 'local_workflow' }), 40);
    applyBackgroundFrame(state, started({ task_id: id(32), task_type: 'local_workflow' }), 40);
    expect(taskById(state, id(0)).workflow?.runId).toBeUndefined(); // the 33rd result pushed the oldest out
    expect(taskById(state, id(32)).workflow?.runId).toBe('wf_run-32');

    applyBackgroundFrame(state, toolResult({ ...workflowLaunch, taskId: 'w-0000aa05' }), 41);
    expect(applyBackgroundFrame(state, init(), 42)).toBe(false); // the next turn of the same process (TF 5.8): nothing is forgotten
    applyBackgroundFrame(state, started({ task_id: 'w-0000aa05', task_type: 'local_workflow' }), 43);
    expect(taskById(state, 'w-0000aa05').workflow?.runId).toBe('wf_00000000-001');

    // The caller's reset for a new process is a fresh state: a result held by the old one never reaches it.
    const fresh = createBackgroundState();
    applyBackgroundFrame(fresh, started({ task_id: 'w-0000aa05', task_type: 'local_workflow' }), 44);
    expect(taskById(fresh, 'w-0000aa05').workflow?.runId).toBeUndefined();
  });
});

describe('applyDiskAgentMeta (a live agent keeps its on-disk meta facts)', () => {
  const diskAgent = (o: Partial<BackgroundTask> & { id: string }): BackgroundTask => ({
    kind: 'agent', status: 'running', background: true, title: 'Stale disk title', source: 'disk', startedAt: 5, ...o,
  });
  const worktree = { path: '/Users/alex/harbor/.claude/worktrees/agent-a5', branch: 'worktree-agent-a5' };

  it('fills model, worktree and the other static facts, and keeps them once the disk row is gone', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000bb001', task_type: 'local_agent', description: 'Review the diff' }), 1);
    const disk = [diskAgent({ id: 'a-00000000000bb001', model: 'claude-sonnet-4-6', worktree, agentType: 'reviewer', toolUseId: 'toolu_5', spawnDepth: 1 })];
    expect(applyDiskAgentMeta(state, disk)).toBe(true);
    expect(applyDiskAgentMeta(state, disk)).toBe(false); // nothing new the second time
    applyBackgroundFrame(state, notification({ task_id: 'a-00000000000bb001', status: 'completed', summary: 'All good' }), 9);
    // The disk reader no longer lists a finished agent, so nothing is applied now; the facts stay on the task.
    applyDiskAgentMeta(state, []);
    const t = taskById(state, 'a-00000000000bb001', false);
    expect(t).toMatchObject({ model: 'claude-sonnet-4-6', worktree, agentType: 'reviewer', toolUseId: 'toolu_5', spawnDepth: 1 });
    // Nothing the frames own came from disk: status, title, times, summary and source stay live.
    expect(t).toMatchObject({ status: 'completed', title: 'Review the diff', startedAt: 1, endedAt: 9, summary: 'All good', source: 'live' });
    // The worktree is a copy: the disk list is not aliased into the reducer.
    expect(t.worktree).not.toBe(disk[0]!.worktree);
  });

  it('never overrides what the live frames already said, and leaves non-agents and unknown ids alone', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000bb002', task_type: 'local_agent', subagent_type: 'debugger' }), 1);
    applyBackgroundFrame(state, {
      type: 'user', tool_use_result: { status: 'async_launched', agentId: 'a-00000000000bb002', resolvedModel: 'claude-opus-4-1' },
    }, 2);
    applyBackgroundFrame(state, started({ task_id: 'b-0000bb03', task_type: 'local_bash', description: 'npm test' }), 1);
    applyDiskAgentMeta(state, [
      diskAgent({ id: 'a-00000000000bb002', model: 'sonnet', agentType: 'reviewer' }),
      diskAgent({ id: 'b-0000bb03', model: 'sonnet', worktree }),
      diskAgent({ id: 'a-00000000000bb0ff', model: 'sonnet' }),
    ]);
    expect(taskById(state, 'a-00000000000bb002')).toMatchObject({ model: 'claude-opus-4-1', agentType: 'debugger' });
    const shell = taskById(state, 'b-0000bb03');
    expect(shell.model).toBeUndefined();
    expect(shell.worktree).toBeUndefined();
    expect(backgroundTasks(state, { parentAlive: true }).map((t) => t.id).sort()).toEqual(['a-00000000000bb002', 'b-0000bb03']); // no task invented
  });
});

describe('task_updated', () => {
  it('merges status, description and end_time (-> endedAt) and error', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-0000000000000004', task_type: 'local_agent', description: 'Original' }), 1);
    const ok = applyBackgroundFrame(state, updated('a-0000000000000004', { status: 'completed', description: 'Renamed', end_time: 9999, error: 'nope' }), 5)!;
    expect(ok).toBe(true);
    const t = taskById(state, 'a-0000000000000004');
    expect(t.status).toBe('completed');
    expect(t.title).toBe('Renamed');
    expect(t.endedAt).toBe(9999);
    expect(t.error).toBe('nope');
  });

  it('maps pending->queued, killed->stopped and returns false for an unknown task', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'w-00000009', task_type: 'local_workflow' }), 1);
    applyBackgroundFrame(state, updated('w-00000009', { status: 'pending' }), 2);
    expect(taskById(state, 'w-00000009').status).toBe('queued');
    applyBackgroundFrame(state, updated('w-00000009', { status: 'killed' }), 3);
    expect(taskById(state, 'w-00000009').status).toBe('stopped');
    expect(applyBackgroundFrame(state, updated('missing', { status: 'running' }), 4)).toBe(false);
  });
});

describe('task_notification', () => {
  it('settles to completed / failed / stopped (killed -> stopped) with endedAt and summary', () => {
    const state = createBackgroundState();
    for (const [id, wire, expected] of [
      ['a-000000000000000a', 'completed', 'completed'],
      ['a-000000000000000b', 'failed', 'failed'],
      ['a-000000000000000c', 'stopped', 'stopped'],
      ['a-000000000000000d', 'killed', 'stopped'],
    ] as const) {
      applyBackgroundFrame(state, started({ task_id: id, task_type: 'local_agent' }), 1);
      const ok = applyBackgroundFrame(state, notification({ task_id: id, status: wire, summary: 'done here', usage: { total_tokens: 10 } }), 50);
      expect(ok).toBe(true);
      const t = taskById(state, id);
      expect(t.status).toBe(expected);
      expect(t.endedAt).toBe(50);
      expect(t.summary).toBe('done here');
      expect(t.usage).toMatchObject({ tokens: 10 });
    }
  });

  it('ignores a Monitor event notification that carries no status', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'b-0000000a', task_type: 'local_bash', kind: 'monitor' }), 1);
    const ok = applyBackgroundFrame(state, notification({ task_id: 'b-0000000a', summary: 'file changed', event: 'change' }), 2);
    expect(ok).toBe(false);
    expect(taskById(state, 'b-0000000a').status).toBe('running'); // still live, not settled
  });
});

describe('background_tasks_changed (level signal)', () => {
  it('marks wasPresent and demotes an absent, previously-present live background task to ended at materialise', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-000000000000ff01', task_type: 'local_agent', description: 'Long agent' }), 1);
    applyBackgroundFrame(state, started({ task_id: 'a-000000000000ff02', task_type: 'local_agent', description: 'Other agent' }), 1);
    // Both present in the level signal.
    applyBackgroundFrame(state, changed(['a-000000000000ff01', 'a-000000000000ff02']), 2);
    expect(taskById(state, 'a-000000000000ff01').status).toBe('running');
    // Now ff01 drops out of the level signal while ff02 stays.
    applyBackgroundFrame(state, changed(['a-000000000000ff02']), 3);
    expect(taskById(state, 'a-000000000000ff01').status).toBe('ended');
    expect(taskById(state, 'a-000000000000ff02').status).toBe('running');
  });

  it('does not demote an ambient task that drops out of the level signal', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'b-0000ab01', task_type: 'local_bash', ambient: true, description: 'monitor' }), 1);
    applyBackgroundFrame(state, changed(['b-0000ab01']), 2);
    applyBackgroundFrame(state, changed([]), 3);
    expect(taskById(state, 'b-0000ab01').status).toBe('running');
  });
});

describe('parent liveness and per-turn init', () => {
  it('turns live tasks to ended when parentAlive is false', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000e0001', task_type: 'local_agent', description: 'A' }), 1);
    applyBackgroundFrame(state, started({ task_id: 'w-000e0001', task_type: 'local_workflow', workflow_name: 'W' }), 1);
    // Settle the workflow so it is genuinely finished; the agent stays live.
    applyBackgroundFrame(state, notification({ task_id: 'w-000e0001', status: 'completed' }), 2);
    const list = backgroundTasks(state, { parentAlive: false });
    expect(list.find((t) => t.id === 'a-00000000000e0001')?.status).toBe('ended');
    expect(list.find((t) => t.id === 'w-000e0001')?.status).toBe('completed'); // a real terminal status still wins
  });

  it('a per-turn init keeps running tasks running (the CLI sends system/init at the start of every turn, TF 5.8)', () => {
    const state = createBackgroundState();
    // A fresh state's first init (a new process's first turn) reports a change once, so the caller replaces the list it last published.
    expect(applyBackgroundFrame(state, init(), 0)).toBe(true);
    expect(backgroundTasks(state, { parentAlive: true })).toEqual([]);
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000e0002', task_type: 'local_agent', description: 'A' }), 1);
    applyBackgroundFrame(state, started({ task_id: 'b0000e002', task_type: 'local_bash', description: 'ticker', is_backgrounded: true }), 1);
    applyBackgroundFrame(state, changed(['a-00000000000e0002', 'b0000e002']), 1);
    expect(applyBackgroundFrame(state, init(), 2)).toBe(false); // the next turn, the same process
    expect(taskById(state, 'a-00000000000e0002').status).toBe('running');
    expect(taskById(state, 'b0000e002').status).toBe('running');
    // The level signal stays known across it: a task that leaves it after the init still reads ended.
    applyBackgroundFrame(state, changed(['b0000e002']), 3);
    expect(taskById(state, 'a-00000000000e0002').status).toBe('ended');
    expect(taskById(state, 'b0000e002').status).toBe('running');
  });
});

describe('applyBackgroundRecord (transcript replay)', () => {
  it('creates an agent from an async_launched tool result', () => {
    const state = createBackgroundState();
    const ok = applyBackgroundRecord(state, {
      toolUseResult: { status: 'async_launched', agentId: 'a-000000000000abcd', description: 'Audit deps', prompt: 'SECRET' },
    });
    expect(ok).toBe(true);
    const t = taskById(state, 'a-000000000000abcd', true);
    expect(t.kind).toBe('agent');
    expect(t.status).toBe('running');
    expect(t.title).toBe('Audit deps');
    expect(t.source).toBe('transcript');
    expect(JSON.stringify(t)).not.toContain('SECRET');
  });

  it('creates a workflow from an async_launched local_workflow result', () => {
    const state = createBackgroundState();
    const ok = applyBackgroundRecord(state, {
      toolUseResult: { status: 'async_launched', taskType: 'local_workflow', taskId: 'w-000abc01', workflowName: 'Deploy', runId: 'wf_00000000-000' },
    });
    expect(ok).toBe(true);
    const t = taskById(state, 'w-000abc01');
    expect(t.kind).toBe('workflow');
    expect(t.name).toBe('Deploy');
    expect(t.workflow?.runId).toBe('wf_00000000-000');
    expect(t.status).toBe('running');
  });

  it('settles a task from a <task-notification> user record (object content and plain-string content)', () => {
    const state = createBackgroundState();
    applyBackgroundRecord(state, { toolUseResult: { status: 'async_launched', agentId: 'a-000000000000abcd', description: 'Audit deps' } });
    const settled = applyBackgroundRecord(state, {
      type: 'user',
      origin: { kind: 'task-notification' },
      timestamp: 4242,
      message: { content: [{ type: 'text', text: '<task-notification>\n<task-id>a-000000000000abcd</task-id>\n<status>completed</status>\n</task-notification>' }] },
    });
    expect(settled).toBe(true);
    const t = taskById(state, 'a-000000000000abcd');
    expect(t.status).toBe('completed');
    expect(t.endedAt).toBe(4242);

    // Plain string content, no origin -> recognised by the embedded tag.
    const ok = applyBackgroundRecord(state, {
      type: 'user',
      content: '<task-notification><task-id>b-0000ffff</task-id><status>failed</status></task-notification>',
    });
    expect(ok).toBe(true);
    expect(taskById(state, 'b-0000ffff').status).toBe('failed');
  });

  it('returns false for records that are not launches or notifications', () => {
    const state = createBackgroundState();
    expect(applyBackgroundRecord(state, { type: 'assistant' })).toBe(false);
    expect(applyBackgroundRecord(state, { toolUseResult: { status: 'completed', agentId: 'x' } })).toBe(false);
    expect(applyBackgroundRecord(state, 'nope')).toBe(false);
  });
});

describe('backgroundCounts', () => {
  it('counts queued/running/paused as running and excludes ambient and foreground tasks', () => {
    const tasks: BackgroundTask[] = [
      bg({ id: '1', status: 'running' }),
      bg({ id: '2', status: 'queued' }),
      bg({ id: '3', status: 'paused' }),
      bg({ id: '4', status: 'completed' }), // finished: not running, counts to total
      bg({ id: '5', status: 'running', background: false }), // foreground: excluded from running, counts to total
      bg({ id: '6', status: 'running', ambient: true }), // ambient: excluded from both
    ];
    expect(backgroundCounts(tasks)).toEqual({ running: 3, total: 5 });
  });

  it('a foreground task started with is_backgrounded:false is not counted as running', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000f0001', task_type: 'local_agent', description: 'Foreground', is_backgrounded: false }), 1);
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000f0002', task_type: 'local_agent', description: 'Background', is_backgrounded: true }), 1);
    const tasks = backgroundTasks(state, { parentAlive: true });
    expect(tasks.find((t) => t.id === 'a-00000000000f0001')?.background).toBe(false);
    expect(backgroundCounts(tasks)).toEqual({ running: 1, total: 2 });
  });
});

describe('backgroundTasks ordering', () => {
  it('lists live tasks first (newest start) then finished (newest end)', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-1', task_type: 'local_agent', description: 'first' }), 100);
    applyBackgroundFrame(state, started({ task_id: 'a-2', task_type: 'local_agent', description: 'second' }), 200);
    applyBackgroundFrame(state, started({ task_id: 'a-3', task_type: 'local_agent', description: 'done-early' }), 50);
    applyBackgroundFrame(state, notification({ task_id: 'a-3', status: 'completed' }), 300);
    const ids = backgroundTasks(state, { parentAlive: true }).map((t) => t.id);
    expect(ids).toEqual(['a-2', 'a-1', 'a-3']); // live by startedAt desc, then the finished one
  });
});

// ---- CLI 2.1.292: runs, parents, efforts, the completion order and stop reasons (TF 5.8) -------------------------------------------

describe('runs: a resumed task is live again (TF 5.8)', () => {
  const A = 'a00000000000000a1';

  it('a later run_id starts a new run: running, the run\'s own facts cleared, startedAt and the first tool_use_id kept', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: A, run_id: '0run00001-aaaaaaaa', task_type: 'local_agent', description: 'Agent A', tool_use_id: 'toolu_agent_a' }), 100);
    applyBackgroundFrame(state, progress({ task_id: A, run_id: '0run00001-aaaaaaaa', description: 'Reading', usage: { total_tokens: 10, tool_uses: 1, duration_ms: 5 } }), 110);
    applyBackgroundFrame(state, updated(A, { status: 'completed', end_time: 150 }), 150);
    applyBackgroundFrame(state, notification({ task_id: A, run_id: '0run00001-aaaaaaaa', status: 'completed', summary: 'A done', usage: { total_tokens: 28, tool_uses: 2, duration_ms: 75 } }), 150);
    expect(taskById(state, A).status).toBe('completed');

    // A SendMessage resumes it: the same task id, a new run, the resuming call's tool_use_id.
    applyBackgroundFrame(state, started({ task_id: A, run_id: '0run00002-bbbbbbbb', task_type: 'local_agent', description: 'Agent A', tool_use_id: 'toolu_send' }), 2_000);
    const t = taskById(state, A);
    expect(t.status).toBe('running');
    expect(t.runs).toBe(2);
    expect(t.taskRunId).toBe('0run00002-bbbbbbbb');
    expect(t.runStartedAt).toBe(2_000);
    expect(t.startedAt).toBe(100); // the first start: colour and order stay put
    expect(t.toolUseId).toBe('toolu_agent_a'); // the launching Agent call, which the agent's frames and meta name
    expect(t.endedAt).toBeUndefined();
    expect(t.summary).toBeUndefined();
    expect(t.usage).toBeUndefined();

    applyBackgroundFrame(state, updated(A, { status: 'completed', end_time: 2_500 }), 2_500);
    applyBackgroundFrame(state, notification({ task_id: A, run_id: '0run00002-bbbbbbbb', status: 'completed', summary: 'A resumed and done', usage: { total_tokens: 26, tool_uses: 3, duration_ms: 2_400 } }), 2_500);
    const done = taskById(state, A);
    expect(done.status).toBe('completed');
    expect(done.summary).toBe('A resumed and done');
    expect(done.runs).toBe(2);
  });

  it('without run ids (2.1.284) a task_started for an ended task is a new run; for a live one it is not', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: A, task_type: 'local_agent', description: 'Agent A', tool_use_id: 'toolu_agent_a' }), 100);
    applyBackgroundFrame(state, started({ task_id: A, task_type: 'local_agent', description: 'Agent A' }), 120); // a repeat while live
    expect(taskById(state, A).runs).toBeUndefined();
    applyBackgroundFrame(state, notification({ task_id: A, status: 'completed', summary: 'A done' }), 150);
    applyBackgroundFrame(state, started({ task_id: A, task_type: 'local_agent', description: 'Agent A', tool_use_id: 'toolu_send' }), 300);
    const t = taskById(state, A);
    expect(t.status).toBe('running');
    expect(t.runs).toBe(2);
    expect(t.runStartedAt).toBe(300);
    expect(t.toolUseId).toBe('toolu_agent_a');
  });

  it('drops frames of an older run (the stale-run guard), a late task_started included', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: A, run_id: '0run00001-aaaaaaaa', task_type: 'local_agent', description: 'Agent A' }), 100);
    applyBackgroundFrame(state, notification({ task_id: A, run_id: '0run00001-aaaaaaaa', status: 'completed', summary: 'A done' }), 150);
    applyBackgroundFrame(state, started({ task_id: A, run_id: '0run00002-bbbbbbbb', task_type: 'local_agent', description: 'Agent A' }), 200);

    expect(applyBackgroundFrame(state, updated(A, { status: 'failed' }), 210)).toBe(true); // no run_id: applies (it is the current run's)
    applyBackgroundFrame(state, started({ task_id: A, run_id: '0run00002-bbbbbbbb', task_type: 'local_agent', description: 'Agent A' }), 215);
    expect(taskById(state, A).status).toBe('failed'); // the same run again is no new run

    const fresh = createBackgroundState();
    applyBackgroundFrame(fresh, started({ task_id: A, run_id: '0run00002-bbbbbbbb', task_type: 'local_agent', description: 'Agent A' }), 200);
    const late = (o: Record<string, unknown>) => ({ task_id: A, run_id: '0run00001-aaaaaaaa', ...o });
    expect(applyBackgroundFrame(fresh, { type: 'system', subtype: 'task_updated', ...late({ patch: { status: 'completed', end_time: 220 } }) }, 220)).toBe(false);
    expect(applyBackgroundFrame(fresh, progress(late({ description: 'old activity' })), 221)).toBe(false);
    expect(applyBackgroundFrame(fresh, notification(late({ status: 'completed', summary: 'old run done' })), 222)).toBe(false);
    expect(applyBackgroundFrame(fresh, started(late({ task_type: 'local_agent', description: 'Agent A' })), 223)).toBe(false);
    const t = taskById(fresh, A);
    expect(t.status).toBe('running');
    expect(t.lastActivity).toBeUndefined();
    expect(t.summary).toBeUndefined();
    expect(t.taskRunId).toBe('0run00002-bbbbbbbb');
  });
});

describe('parent tasks and efforts (TF 5.8)', () => {
  it('takes parent_task_id from task_started, else from a level-signal entry, and never changes it', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a00000000000000p1', task_type: 'local_agent', description: 'Agent A' }), 1);
    applyBackgroundFrame(state, started({ task_id: 'a00000000000000c1', task_type: 'local_agent', description: 'Nested', spawn_depth: 2, parent_task_id: 'a00000000000000p1' }), 2);
    applyBackgroundFrame(state, started({ task_id: 'bshell001', task_type: 'local_bash', description: 'A shell', owned_by_subagent: true }), 3);
    expect(taskById(state, 'a00000000000000c1').parentTaskId).toBe('a00000000000000p1');
    expect(taskById(state, 'bshell001').parentTaskId).toBeUndefined();
    applyBackgroundFrame(state, { type: 'system', subtype: 'background_tasks_changed', tasks: [
      { task_id: 'a00000000000000p1', task_type: 'local_agent' },
      { task_id: 'a00000000000000c1', task_type: 'local_agent', parent_task_id: 'a00000000000000zz' },
      { task_id: 'bshell001', task_type: 'local_bash', parent_task_id: 'a00000000000000p1' },
    ] }, 4);
    expect(taskById(state, 'bshell001').parentTaskId).toBe('a00000000000000p1');
    expect(taskById(state, 'a00000000000000c1').parentTaskId).toBe('a00000000000000p1');
    expect(taskById(state, 'a00000000000000p1').parentTaskId).toBeUndefined(); // the main thread's own task has none
  });

  it("gives a sub-agent the effort its Agent call asked for, held until its task_started; never one nobody asked for", () => {
    const state = createBackgroundState();
    const agentCall = (id: string, input: Record<string, unknown>) => ({
      type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input }] },
    });
    // The call arrives before its task_started (2.1.292): nothing to show yet, so nothing changed.
    expect(applyBackgroundFrame(state, agentCall('toolu_hi', { description: 'Agent A', prompt: 'x', run_in_background: true, effort: 'high' }), 1)).toBe(false);
    applyBackgroundFrame(state, agentCall('toolu_none', { description: 'Agent B', prompt: 'x' }), 1);
    applyBackgroundFrame(state, agentCall('toolu_bad', { description: 'Agent C', prompt: 'x', effort: 'turbo' }), 1);
    applyBackgroundFrame(state, started({ task_id: 'a0000000000000e01', task_type: 'local_agent', description: 'Agent A', tool_use_id: 'toolu_hi' }), 2);
    applyBackgroundFrame(state, started({ task_id: 'a0000000000000e02', task_type: 'local_agent', description: 'Agent B', tool_use_id: 'toolu_none' }), 2);
    applyBackgroundFrame(state, started({ task_id: 'a0000000000000e03', task_type: 'local_agent', description: 'Agent C', tool_use_id: 'toolu_bad' }), 2);
    expect(taskById(state, 'a0000000000000e01').effort).toBe('high');
    expect(taskById(state, 'a0000000000000e02').effort).toBeUndefined();
    expect(taskById(state, 'a0000000000000e03').effort).toBeUndefined();
    // A call that lands after its task (a forwarded frame) attaches at once.
    applyBackgroundFrame(state, started({ task_id: 'a0000000000000e04', task_type: 'local_agent', description: 'Agent D', tool_use_id: 'toolu_late' }), 3);
    expect(applyBackgroundFrame(state, agentCall('toolu_late', { description: 'Agent D', prompt: 'x', effort: 'max' }), 4)).toBe(true);
    expect(taskById(state, 'a0000000000000e04').effort).toBe('max');
  });

  it('fills effort and the parent agent from the disk meta (applyDiskAgentMeta), keeping what the frames gave', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a0000000000000m01', task_type: 'local_agent', description: 'Nested' }), 1);
    const disk: BackgroundTask = {
      id: 'a0000000000000m01', kind: 'agent', status: 'running', background: true, title: 'Nested', source: 'disk',
      effort: 'xhigh', parentTaskId: 'a0000000000000p01',
    };
    expect(applyDiskAgentMeta(state, [disk])).toBe(true);
    const t = taskById(state, 'a0000000000000m01');
    expect(t.effort).toBe('xhigh');
    expect(t.parentTaskId).toBe('a0000000000000p01');
    expect(applyDiskAgentMeta(state, [{ ...disk, effort: 'low' }])).toBe(false); // filled once, never overwritten
  });
});

describe('the completion order (TF 5.8)', () => {
  const S = 'bseq00001';
  const run = '0run0000a-cccccccc';
  const seen = (state: BackgroundState) => taskById(state, S).status;
  const begin = () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: S, run_id: run, task_type: 'local_bash' }] }, 1);
    applyBackgroundFrame(state, started({ task_id: S, run_id: run, task_type: 'local_bash', description: 'ticker', is_backgrounded: true }), 1);
    applyBackgroundFrame(state, changed([S]), 1);
    return state;
  };

  it('2.1.292 (task_updated → task_notification → background_tasks_changed) never shows the task ended', () => {
    const state = begin();
    applyBackgroundFrame(state, { type: 'system', subtype: 'task_updated', task_id: S, run_id: run, patch: { status: 'completed', end_time: 50 } }, 50);
    expect(seen(state)).toBe('completed');
    applyBackgroundFrame(state, notification({ task_id: S, run_id: run, status: 'completed', summary: 'Background command "ticker" completed (exit code 0)' }), 50);
    expect(seen(state)).toBe('completed');
    applyBackgroundFrame(state, changed([]), 50);
    expect(seen(state)).toBe('completed');
    expect(taskById(state, S).endedAt).toBe(50);
  });

  it('2.1.284 (background_tasks_changed first) settles the same way once its notification lands', () => {
    const state = begin();
    applyBackgroundFrame(state, changed([]), 50);
    expect(seen(state)).toBe('ended'); // the same-millisecond blip the 2.1.292 order removed
    applyBackgroundFrame(state, updated(S, { status: 'completed', end_time: 50 }), 50);
    applyBackgroundFrame(state, notification({ task_id: S, status: 'completed' }), 50);
    expect(seen(state)).toBe('completed');
  });
});

describe('why a task stopped (TF 5.8)', () => {
  const S = 'bdev00001';
  const timeLimit = 'Background command "Start the dev server" was stopped after reaching its background time limit';
  const stop = (o: Record<string, unknown>) => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: S, task_type: 'local_bash', description: 'Start the dev server', is_backgrounded: true }), 1);
    applyBackgroundFrame(state, updated(S, { status: 'killed', end_time: 1_800_001 }), 1_800_001);
    applyBackgroundFrame(state, notification({ task_id: S, status: 'stopped', output_file: '/private/tmp/claude-501/x/tasks/bdev00001.output', ...o }), 1_800_001);
    return state;
  };

  it('the CLI\'s time-limit summary gives time_limit; a worker restart gives worker_restart', () => {
    expect(taskById(stop({ summary: timeLimit }), S)).toMatchObject({ status: 'stopped', stopReason: 'time_limit', summary: timeLimit });
    expect(taskById(stop({ summary: 'Agent "x" was stopped', reason: 'worker_restart' }), S).stopReason).toBe('worker_restart');
  });

  it('MuxCode\'s own stop_task and the SIGTERM teardown give no reason', () => {
    expect(taskById(stop({ summary: 'Background command "Start the dev server" was stopped' }), S).stopReason).toBeUndefined();
    expect(taskById(stop({ summary: 'Start the dev server', output_file: '' }), S).stopReason).toBeUndefined(); // SIGTERM: the bare description
  });

  it('only a stop has a reason: a completion with that text has none, a resumed run or a dead parent shows none', () => {
    const done = createBackgroundState();
    applyBackgroundFrame(done, started({ task_id: S, task_type: 'local_bash', description: 'x' }), 1);
    applyBackgroundFrame(done, notification({ task_id: S, status: 'completed', summary: timeLimit }), 2);
    expect(taskById(done, S).stopReason).toBeUndefined();

    const state = stop({ summary: timeLimit });
    applyBackgroundFrame(state, started({ task_id: S, task_type: 'local_bash', description: 'Start the dev server' }), 2_000_000);
    expect(taskById(state, S).stopReason).toBeUndefined();
    expect(taskById(state, S, false).status).toBe('ended');
    expect(taskById(state, S, false).stopReason).toBeUndefined();
  });

  it('a transcript reload reads <status>killed</status>, the <summary> and the ISO timestamp the same way', () => {
    const state = createBackgroundState();
    const content = [
      '<task-notification>', `<task-id>${S}</task-id>`, '<tool-use-id>toolu_dev</tool-use-id>',
      `<output-file>/private/tmp/claude-501/x/tasks/${S}.output</output-file>`, '<status>killed</status>', `<summary>${timeLimit}</summary>`,
      '<note>If the work in progress still needs it, start it again with `run_in_background` and a longer `timeout`.</note>',
      '</task-notification>',
    ].join('\n');
    const ok = applyBackgroundRecord(state, {
      type: 'user', timestamp: '2026-10-07T09:07:19.152Z', origin: { kind: 'task-notification', producer: 'session-task', runId: '0run0000z-dddddddd' },
      message: { role: 'user', content },
    });
    expect(ok).toBe(true);
    const t = taskById(state, S);
    expect(t.status).toBe('stopped');
    expect(t.stopReason).toBe('time_limit');
    expect(t.summary).toBe(timeLimit);
    expect(t.endedAt).toBe(Date.parse('2026-10-07T09:07:19.152Z'));
  });
});

describe('a 2.1.292 recording, replayed (synthetic ids; TF 5.8)', () => {
  // Trimmed from a probe of CLI 2.1.292 against a local mock API: Agent A starts a nested agent and a shell, the main thread a ticker;
  // A finishes, is resumed by a SendMessage (run 2), finishes, and is woken again when its shell finishes (run 3). system/init starts
  // every turn. `t` is the frame's time.
  const A = 'a5a00000000000001';
  const B = 'ab800000000000002';
  const SH = 'b0shell01';
  const TK = 'btick0001';
  const sys = (subtype: string, o: Record<string, unknown>) => ({ type: 'system', subtype, ...o });
  const level = (...entries: [string, string, string?][]) =>
    sys('background_tasks_changed', { tasks: entries.map(([task_id, run_id, parent_task_id]) => ({ task_id, run_id, task_type: task_id.startsWith('b') ? 'local_bash' : 'local_agent', ...(parent_task_id ? { parent_task_id } : {}) })) });
  const frames: [number, unknown][] = [
    [343, sys('init', {})],
    [362, { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { description: 'Agent A', prompt: 'p', run_in_background: true, effort: 'high' } }] } }],
    [366, level([A, '0r1a-01'])],
    [366, sys('task_started', { task_id: A, run_id: '0r1a-01', tool_use_id: 'toolu_a', task_type: 'local_agent', description: 'Agent A', is_backgrounded: true, spawn_depth: 1, subagent_type: 'general-purpose' })],
    [384, level([A, '0r1a-01'], [B, '0r1b-01', A])],
    [385, sys('task_started', { task_id: B, run_id: '0r1b-01', parent_task_id: A, tool_use_id: 'toolu_b', task_type: 'local_agent', description: 'Agent B nested', is_backgrounded: true, spawn_depth: 2 })],
    [416, level([A, '0r1a-01'], [B, '0r1b-01', A], [SH, '0r1s-01', A])],
    [416, sys('task_started', { task_id: SH, run_id: '0r1s-01', owned_by_subagent: true, parent_task_id: A, tool_use_id: 'toolu_sh', task_type: 'local_bash', description: 'A shell', is_backgrounded: true })],
    [421, level([A, '0r1a-01'], [B, '0r1b-01', A], [SH, '0r1s-01', A], [TK, '0r1t-01'])],
    [421, sys('task_started', { task_id: TK, run_id: '0r1t-01', tool_use_id: 'toolu_tk', task_type: 'local_bash', description: 'ticker', is_backgrounded: true })],
    [439, sys('task_updated', { task_id: A, run_id: '0r1a-01', patch: { status: 'completed', end_time: 439 } })],
    [439, sys('task_notification', { task_id: A, run_id: '0r1a-01', tool_use_id: 'toolu_a', status: 'completed', summary: 'A done', usage: { total_tokens: 28, tool_uses: 2, duration_ms: 75 } })],
    [439, level([B, '0r1b-01', A], [SH, '0r1s-01', A], [TK, '0r1t-01'])],
    [449, sys('task_updated', { task_id: B, run_id: '0r1b-01', patch: { status: 'completed', end_time: 449 } })],
    [449, sys('task_notification', { task_id: B, run_id: '0r1b-01', tool_use_id: 'toolu_b', status: 'completed', summary: 'B done' })],
    [449, level([SH, '0r1s-01', A], [TK, '0r1t-01'])],
    [460, sys('init', {})],
    [2509, sys('init', {})],
    [2518, level([A, '0r1a-02'], [SH, '0r1s-01', A], [TK, '0r1t-01'])],
    [2518, sys('task_started', { task_id: A, run_id: '0r1a-02', tool_use_id: 'toolu_send', task_type: 'local_agent', description: 'Agent A', is_backgrounded: true, spawn_depth: 1 })],
    [2541, sys('task_updated', { task_id: A, run_id: '0r1a-02', patch: { status: 'completed', end_time: 2541 } })],
    [2541, sys('task_notification', { task_id: A, run_id: '0r1a-02', tool_use_id: 'toolu_send', status: 'completed', summary: 'A resumed and done', usage: { total_tokens: 26, tool_uses: 3, duration_ms: 2176 } })],
    [2542, level([SH, '0r1s-01', A], [TK, '0r1t-01'])],
    [2638, sys('init', {})],
    [3428, sys('task_updated', { task_id: SH, run_id: '0r1s-01', patch: { status: 'completed', end_time: 3428 } })],
    [3428, sys('task_notification', { task_id: SH, run_id: '0r1s-01', tool_use_id: 'toolu_sh', status: 'completed', summary: 'Background command "A shell" completed (exit code 0)' })],
    [3428, level([TK, '0r1t-01'])],
    [3430, level([A, '0r1a-03'], [TK, '0r1t-01'])],
    [3430, sys('task_started', { task_id: A, run_id: '0r1a-03', tool_use_id: 'toolu_send', task_type: 'local_agent', description: 'Agent A', is_backgrounded: true, spawn_depth: 1 })],
    [3436, sys('task_updated', { task_id: A, run_id: '0r1a-03', patch: { status: 'completed', end_time: 3436 } })],
    [3437, sys('task_notification', { task_id: A, run_id: '0r1a-03', tool_use_id: 'toolu_send', status: 'completed', summary: 'A: ok', usage: { total_tokens: 18, tool_uses: 3, duration_ms: 3071 } })],
    [3437, level([TK, '0r1t-01'])],
    [3454, sys('init', {})],
    [8478, sys('task_updated', { task_id: TK, run_id: '0r1t-01', patch: { status: 'completed', end_time: 8478 } })],
    [8478, sys('task_notification', { task_id: TK, run_id: '0r1t-01', tool_use_id: 'toolu_tk', status: 'completed', summary: 'Background command "ticker" completed (exit code 0)' })],
    [8478, level()],
  ];

  it('keeps the shells running across every turn, shows each run of A, links the parent, and never reads ended', () => {
    const state = createBackgroundState();
    const statusAt = new Map<number, Record<string, BgStatus>>();
    for (const [t, frame] of frames) {
      applyBackgroundFrame(state, frame, t);
      statusAt.set(t, Object.fromEntries(backgroundTasks(state, { parentAlive: true }).map((x) => [x.id, x.status])));
    }
    for (const statuses of statusAt.values()) expect(Object.values(statuses)).not.toContain('ended');
    expect(statusAt.get(460)).toMatchObject({ [SH]: 'running', [TK]: 'running', [A]: 'completed' }); // the next turn's init
    expect(statusAt.get(2518)).toMatchObject({ [A]: 'running', [SH]: 'running' }); // run 2 (SendMessage)
    expect(statusAt.get(3430)).toMatchObject({ [A]: 'running', [SH]: 'completed' }); // run 3 (its shell woke it)
    const list = backgroundTasks(state, { parentAlive: true });
    const a = list.find((x) => x.id === A)!;
    expect(a).toMatchObject({ status: 'completed', runs: 3, runStartedAt: 3430, startedAt: 366, toolUseId: 'toolu_a', effort: 'high', summary: 'A: ok' });
    expect(list.find((x) => x.id === B)).toMatchObject({ parentTaskId: A, spawnDepth: 2 });
    expect(list.find((x) => x.id === SH)).toMatchObject({ parentTaskId: A, kind: 'shell', status: 'completed' });
    expect(list.find((x) => x.id === TK)?.parentTaskId).toBeUndefined();
    expect(list.every((x) => x.status === 'completed')).toBe(true);
  });
});
