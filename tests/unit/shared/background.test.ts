import { describe, expect, it } from 'vitest';
import type { BackgroundState, BackgroundTask, BgStatus } from '@shared/transcript/background';
import {
  applyBackgroundFrame,
  applyBackgroundRecord,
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

describe('parent liveness and epochs', () => {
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

  it('a new init bumps the epoch so a prior running task materialises as ended', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000e0002', task_type: 'local_agent', description: 'A' }), 1);
    expect(taskById(state, 'a-00000000000e0002').status).toBe('running');
    expect(applyBackgroundFrame(state, init(), 2)).toBe(true);
    expect(taskById(state, 'a-00000000000e0002').status).toBe('ended');
    // A task started in the new epoch is still running.
    applyBackgroundFrame(state, started({ task_id: 'a-00000000000e0003', task_type: 'local_agent', description: 'B' }), 3);
    expect(taskById(state, 'a-00000000000e0003').status).toBe('running');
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
