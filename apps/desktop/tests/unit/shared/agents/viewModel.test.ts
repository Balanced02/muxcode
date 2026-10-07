// The Agents views' shared pure view model (the desktop's Graph and Office, the phone's wall) (DESIGN §6.1 "Agents view styles"; ARCHITECTURE §5.8 background work, §5.8e live
// activity): scopes, the task × activity state combination, slot keys and colours, columns, connectors, timeline, lines and screens,
// announcements and the effective-view rules. Placeholder data only (Harbor paths).
import { describe, expect, it } from 'vitest';
import type { AgentActivity, AgentCurrentTool, ReadContent } from '@shared/transcript/agentActivity';
import type { BackgroundTask, WorkflowAgentView } from '@shared/transcript/background';
import { AGENT_COLORS, agentColor, glowColor, standaloneColorIndexes } from '@shared/agents/identity';
import {
  announce, buildAgentsView, countStates, formatAgentTokens, lineText, NOTHING_TO_DRAW, resolveAgentsView, stateCountItems, stateLabel, toolKindOf,
  type AgentsScope, type NodeState,
} from '@shared/agents/viewModel';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const task = (p: Partial<BackgroundTask> & Pick<BackgroundTask, 'id'>): BackgroundTask => ({
  kind: 'agent', status: 'running', background: true, title: p.id, source: 'live', ...p,
});
const slot = (index: number, p: Partial<WorkflowAgentView> = {}): WorkflowAgentView => ({
  index, label: `Agent ${index}`, state: 'queued', agentId: `a-${index}`, ...p,
});
const workflow = (id: string, agents: WorkflowAgentView[], p: Partial<BackgroundTask> = {}): BackgroundTask =>
  task({
    id, kind: 'workflow', title: id, name: id, startedAt: NOW - 6 * MIN,
    workflow: {
      runId: `run-${id}`,
      phases: [{ index: 0, title: 'Implement' }, { index: 1, title: 'Review' }, { index: 2, title: 'Verify' }],
      agents,
    },
    ...p,
  });
const act = (agentId: string, p: Partial<AgentActivity> = {}): AgentActivity => ({ agentId, state: 'thinking', recent: [], updatedAt: NOW - 1_000, ...p });
const call = (p: Partial<AgentCurrentTool> & Pick<AgentCurrentTool, 'tool'>): AgentCurrentTool => ({
  toolUseId: 'toolu_1', target: '', status: 'running', at: NOW - 3_000, text: `${p.tool.toLowerCase()} something`, ...p,
});

const scopeOf = (tasks: BackgroundTask[], activity?: AgentActivity[], scopeKey?: string): AgentsScope => {
  const v = buildAgentsView({ tasks, activity, now: NOW, scopeKey });
  if (!v.scope) throw new Error('no scope');
  return v.scope;
};
const stateOfSlot = (t: BackgroundTask, index: number, activity?: AgentActivity[]): NodeState =>
  scopeOf([t], activity).byKey[`${t.id}#${index}`]!.state;

describe('scopes and the default scope', () => {
  const liveA = workflow('wf-a', [slot(0, { state: 'running', phaseIndex: 0 })], { startedAt: NOW - 9 * MIN });
  const liveB = workflow('wf-b', [slot(0, { state: 'running', phaseIndex: 0 }), slot(1, { state: 'running', phaseIndex: 0 })], { startedAt: NOW - 5 * MIN });
  const doneOld = workflow('wf-old', [slot(0, { state: 'done', phaseIndex: 0 })], { status: 'completed', startedAt: NOW - 40 * MIN, endedAt: NOW - 30 * MIN });
  const doneNew = workflow('wf-new', [slot(0, { state: 'done', phaseIndex: 0 })], { status: 'completed', startedAt: NOW - 20 * MIN, endedAt: NOW - 10 * MIN });
  const standaloneLive = task({ id: 'ag-live', startedAt: NOW - MIN });
  const standaloneDone = task({ id: 'ag-done', status: 'completed', startedAt: NOW - 2 * MIN, endedAt: NOW - MIN });

  it('a picked scope sticks while it exists', () => {
    expect(buildAgentsView({ tasks: [liveA, liveB], now: NOW, scopeKey: 'wf:wf-a' }).scope?.key).toBe('wf:wf-a');
    // A picked scope that is gone falls back to the rules.
    expect(buildAgentsView({ tasks: [liveA, liveB], now: NOW, scopeKey: 'wf:gone' }).scope?.key).toBe('wf:wf-b');
  });

  it('keeps the scope on screen while it exists, even once its workflow has finished (D1)', () => {
    const finishedA = { ...liveA, status: 'completed' as const, endedAt: NOW - MIN };
    // Without a scope on screen the default follows the live work...
    expect(buildAgentsView({ tasks: [finishedA, liveB], now: NOW }).scope?.key).toBe('wf:wf-b');
    // ...but the workflow on screen stays there when it ends, though another one is live.
    expect(buildAgentsView({ tasks: [finishedA, liveB], now: NOW, shownKey: 'wf:wf-a' }).scope?.key).toBe('wf:wf-a');
    expect(buildAgentsView({ tasks: [liveA, standaloneLive], now: NOW, shownKey: 'agents' }).scope?.key).toBe('agents');
    // A scope picked in the header always wins over the one on screen.
    expect(buildAgentsView({ tasks: [finishedA, liveB], now: NOW, shownKey: 'wf:wf-a', scopeKey: 'wf:wf-b' }).scope?.key).toBe('wf:wf-b');
    // The shown scope is gone from the session's data: back to the default rules.
    expect(buildAgentsView({ tasks: [liveB, doneNew], now: NOW, shownKey: 'wf:wf-a' }).scope?.key).toBe('wf:wf-b');
    expect(buildAgentsView({ tasks: [doneNew], now: NOW, shownKey: 'agents' }).scope?.key).toBe('wf:wf-new');
  });

  it('follows the live workflow with the most live nodes (ties: the newest)', () => {
    expect(buildAgentsView({ tasks: [liveA, liveB, standaloneLive], now: NOW }).scope?.key).toBe('wf:wf-b');
    const tieA = workflow('wf-tie-a', [slot(0, { state: 'running', phaseIndex: 0 })], { startedAt: NOW - 9 * MIN });
    const tieB = workflow('wf-tie-b', [slot(0, { state: 'running', phaseIndex: 0 })], { startedAt: NOW - 2 * MIN });
    expect(buildAgentsView({ tasks: [tieA, tieB], now: NOW }).scope?.key).toBe('wf:wf-tie-b');
  });

  it('then the standalone agents while one is live, then the newest workflow, then any agents, then nothing', () => {
    expect(buildAgentsView({ tasks: [doneOld, standaloneLive], now: NOW }).scope?.key).toBe('agents');
    expect(buildAgentsView({ tasks: [doneOld, doneNew, standaloneDone], now: NOW }).scope?.key).toBe('wf:wf-new');
    expect(buildAgentsView({ tasks: [standaloneDone], now: NOW }).scope?.key).toBe('agents');
    const shell = task({ id: 'sh', kind: 'shell', title: 'npm run dev' });
    const v = buildAgentsView({ tasks: [shell], now: NOW });
    expect(v.scope).toBeNull();
    expect(v.empty).toBe(false);
  });

  it('ignores ambient tasks and counts shells, monitors and remote tasks as "other"', () => {
    const v = buildAgentsView({
      tasks: [
        task({ id: 'amb', ambient: true }),
        task({ id: 'sh', kind: 'shell' }),
        task({ id: 'mon', kind: 'monitor', status: 'completed' }),
        task({ id: 'rem', kind: 'remote' }),
        standaloneLive,
      ],
      now: NOW,
    });
    expect(v.other).toEqual({ total: 3, running: 2 });
    expect(v.scope?.nodes.map((n) => n.key)).toEqual(['ag-live']);
    expect(buildAgentsView({ tasks: [task({ id: 'amb', ambient: true })], now: NOW }).empty).toBe(true);
    expect(buildAgentsView({ tasks: [], now: NOW })).toMatchObject({ empty: true, scope: null, scopes: [] });
  });

  it('lists one option per workflow and one for all standalone agents (nested and foreground ones included)', () => {
    const nested = task({ id: 'ag-nested', spawnDepth: 2, background: false });
    const v = buildAgentsView({ tasks: [liveA, doneNew, standaloneLive, nested], now: NOW });
    expect(v.scopes.map((s) => [s.key, s.kind, s.live])).toEqual([
      ['wf:wf-a', 'workflow', true], ['wf:wf-new', 'workflow', false], ['agents', 'agents', true],
    ]);
    expect(buildAgentsView({ tasks: [standaloneLive, nested], now: NOW }).scope?.nodes.map((n) => n.key)).toEqual(['ag-live', 'ag-nested']);
  });

  it('one Stop per workflow for a live chat run; a disk run gets the /tasks hint instead', () => {
    const s = scopeOf([liveA]);
    expect(s.stopTaskId).toBe('wf-a');
    expect(s.readOnlyHint).toBeUndefined();
    expect(Object.values(s.byKey).every((n) => !n.stoppable)).toBe(true);
    const disk = scopeOf([{ ...liveA, source: 'disk' }]);
    expect(disk.stopTaskId).toBeUndefined();
    expect(disk.readOnlyHint).toBe('/tasks');
    expect(scopeOf([doneNew]).stopTaskId).toBeUndefined();
  });
});

describe('state: a standalone agent', () => {
  const cases: [BackgroundTask['status'], NodeState][] = [
    ['queued', 'queued'], ['paused', 'paused'], ['completed', 'done'], ['failed', 'failed'], ['stopped', 'stopped'], ['ended', 'ended'],
  ];
  for (const [status, expected] of cases) {
    it(`${status} → ${expected}, whatever the activity says`, () => {
      const t = task({ id: 'ag', status });
      expect(scopeOf([t], [act('ag', { state: 'tool', current: call({ tool: 'Bash' }) })]).byKey.ag!.state).toBe(expected);
    });
  }

  it('running: tool → working, thinking, idle → quiet, done → wrapping; prose → working; nothing → starting', () => {
    const t = task({ id: 'ag' });
    const s = (a?: AgentActivity) => scopeOf([t], a ? [a] : undefined).byKey.ag!;
    expect(s(act('ag', { state: 'tool', current: call({ tool: 'Edit' }) }))).toMatchObject({ state: 'working', toolKind: 'edit', stateLabel: 'Writing', tone: 'active' });
    expect(s(act('ag', { state: 'thinking' }))).toMatchObject({ state: 'thinking', stateLabel: 'Thinking', tone: 'active' });
    expect(s(act('ag', { state: 'idle' }))).toMatchObject({ state: 'quiet', stateLabel: 'No activity', tone: 'warning' });
    expect(s(act('ag', { state: 'done' }))).toMatchObject({ state: 'wrapping', stateLabel: 'Wrapping up' });
    expect(scopeOf([{ ...t, lastActivity: 'Reading src/a.ts' }]).byKey.ag).toMatchObject({ state: 'working', stateLabel: 'Working' });
    expect(s()).toMatchObject({ state: 'starting', stateLabel: 'Starting', tone: 'active' });
  });
});

describe('state: a workflow agent', () => {
  const wf = (a: WorkflowAgentView, status: BackgroundTask['status'] = 'running') => workflow('wf', [{ ...a, phaseIndex: 0 }], { status });

  it('done → done, or cached', () => {
    expect(stateOfSlot(wf(slot(0, { state: 'done' })), 0)).toBe('done');
    expect(stateOfSlot(wf(slot(0, { state: 'done', cached: true })), 0)).toBe('cached');
  });

  it('error → stopped / ended by the run, failed with an error text, "didn\'t finish" for a settled leftover', () => {
    expect(stateOfSlot(wf(slot(0, { state: 'error', error: 'Stopped before completion' }), 'stopped'), 0)).toBe('stopped');
    expect(stateOfSlot(wf(slot(0, { state: 'error' }), 'ended'), 0)).toBe('ended');
    expect(stateOfSlot(wf(slot(0, { state: 'error', error: 'Typecheck failed' }), 'completed'), 0)).toBe('failed');
    expect(stateOfSlot(wf(slot(0, { state: 'error' }), 'completed'), 0)).toBe('unfinished');
    expect(stateOfSlot(wf(slot(0, { state: 'error' }), 'failed'), 0)).toBe('unfinished');
    expect(stateOfSlot(wf(slot(0, { state: 'error' }), 'running'), 0)).toBe('failed');
    expect(stateLabel('unfinished')).toBe("Didn't finish");
    expect(stateLabel('ended')).toBe('Ended (process exited)');
  });

  it('a paused run pauses its queued and running agents', () => {
    expect(stateOfSlot(wf(slot(0, { state: 'running' }), 'paused'), 0)).toBe('paused');
    expect(stateOfSlot(wf(slot(0, { state: 'queued' }), 'paused'), 0)).toBe('paused');
  });

  it('a finished run never shows a live agent (defensive: a list that was not settled)', () => {
    expect(stateOfSlot(wf(slot(0, { state: 'running' }), 'completed'), 0)).toBe('unfinished');
    expect(stateOfSlot(wf(slot(0, { state: 'queued' }), 'stopped'), 0)).toBe('stopped');
    expect(stateOfSlot(wf(slot(0, { state: 'running' }), 'ended'), 0)).toBe('ended');
  });

  it('queued with a transcript has started; queued without is queued; running follows the fold, else the prose, else starting', () => {
    expect(stateOfSlot(wf(slot(0, { state: 'queued' })), 0, [act('a-0', { state: 'tool', current: call({ tool: 'Read' }) })])).toBe('working');
    expect(stateOfSlot(wf(slot(0, { state: 'queued' })), 0)).toBe('queued');
    expect(stateOfSlot(wf(slot(0, { state: 'running' })), 0, [act('a-0', { state: 'idle' })])).toBe('quiet');
    const prose = scopeOf([wf(slot(0, { state: 'running', lastToolName: 'Grep', lastToolSummary: 'Searching for syncCalendar', lastProgressAt: NOW - 8_000 }))]);
    expect(prose.byKey['wf#0']).toMatchObject({ state: 'working', toolKind: 'search', stateLabel: 'Searching' });
    expect(prose.byKey['wf#0']!.screen).toEqual({ kind: 'prose', text: 'Searching for syncCalendar', tool: 'Grep', updatedAt: NOW - 8_000 });
    expect(lineText(prose.byKey['wf#0']!.line)).toBe('Searching for syncCalendar 8s ago');
    expect(stateOfSlot(wf(slot(0, { state: 'running' })), 0)).toBe('starting');
  });

  it('maps tool names to kinds', () => {
    const kinds = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash', 'BashOutput', 'KillShell', 'Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'Agent', 'Task', 'Workflow', 'mcp__linear__get_issue', 'TodoWrite']
      .map(toolKindOf);
    expect(kinds).toEqual(['edit', 'edit', 'edit', 'edit', 'bash', 'bash', 'bash', 'read', 'search', 'search', 'web', 'web', 'agent', 'agent', 'agent', 'other', 'other']);
    expect(['edit', 'bash', 'read', 'search', 'web', 'agent', 'other'].map((k) => stateLabel('working', k as never)))
      .toEqual(['Writing', 'Running', 'Reading', 'Searching', 'Browsing', 'Delegating', 'Working']);
  });
});

describe('slots and colours', () => {
  it('a retry keeps its key and colour; activity matches only the new attempt, and never another run', () => {
    const first = workflow('wf', [slot(3, { state: 'running', agentId: 'attempt-1', phaseIndex: 0 })]);
    const retry = workflow('wf', [slot(3, { state: 'running', agentId: 'attempt-2', attempt: 2, phaseIndex: 0 })]);
    const acts = [act('attempt-1', { state: 'done' }), act('attempt-2', { state: 'tool', current: call({ tool: 'Bash' }), runId: 'run-wf' })];
    const a = scopeOf([first], acts).byKey['wf#3']!;
    const b = scopeOf([retry], acts).byKey['wf#3']!;
    expect(a.key).toBe(b.key);
    expect(a.color).toBe(b.color);
    expect(a.state).toBe('wrapping');
    expect(b).toMatchObject({ state: 'working', agentId: 'attempt-2', attempt: 2 });
    // The same agentId under another run's dir is someone else's transcript.
    const other = scopeOf([retry], [act('attempt-2', { state: 'tool', current: call({ tool: 'Bash' }), runId: 'run-other' })]).byKey['wf#3']!;
    expect(other.state).toBe('starting');
    expect(other.activity).toBeUndefined();
  });

  it('colours: a workflow slot mod 6, a standalone agent by start rank; never the primary', () => {
    expect(AGENT_COLORS).toHaveLength(6);
    expect(AGENT_COLORS.map((c) => c.toUpperCase())).not.toContain('#D97757');
    const s = scopeOf([workflow('wf', Array.from({ length: 8 }, (_, i) => slot(i, { phaseIndex: 0 })))]);
    expect(s.nodes.map((n) => n.colorIndex)).toEqual([0, 1, 2, 3, 4, 5, 0, 1]);
    expect(s.nodes[6]!.color).toBe(agentColor(0));
    const ranks = standaloneColorIndexes([{ id: 'c', startedAt: 30 }, { id: 'a', startedAt: 10 }, { id: 'b' }, { id: 'a2', startedAt: 10 }]);
    expect([...ranks.entries()]).toEqual([['a', 0], ['a2', 1], ['c', 2], ['b', 3]]);
    const agents = scopeOf([task({ id: 'late', startedAt: NOW - MIN }), task({ id: 'early', startedAt: NOW - 5 * MIN })]);
    expect(agents.nodes.map((n) => [n.key, n.colorIndex])).toEqual([['early', 0], ['late', 1]]);
    expect(glowColor('#6A9BCC')).toBe('#9ebede');   // 35 % toward white
    expect(glowColor('not-a-colour')).toBe('not-a-colour');
  });

  it('names, monograms and the generic agent type', () => {
    const s = scopeOf([workflow('wf', [slot(0, { label: 'Schedule writer', agentType: 'workflow-subagent', phaseIndex: 0 }), slot(1, { label: '', phaseIndex: 0 })], { title: '' })]);
    expect(s.byKey['wf#0']).toMatchObject({ name: 'Schedule writer', monogram: 'SW', agentType: 'workflow-subagent' });
    expect(s.byKey['wf#1']!.name).toBe('Agent 2');
  });
});

describe('columns, lead and connectors', () => {
  const t = workflow('wf', [
    slot(0, { state: 'done', phaseIndex: 0 }),
    slot(1, { state: 'running', phaseIndex: 0 }),
    slot(2, { state: 'queued', phaseIndex: 1 }),
    slot(3, { state: 'done', phaseIndex: 3, phaseTitle: 'Ship' }),
    slot(4, { state: 'running' }),
  ], { workflow: { runId: 'run-wf', agentCount: 7, phases: [{ index: 1, title: 'Review', detail: 'Two reviewers' }, { index: 0, title: 'Implement' }, { index: 2, title: 'Verify' }], agents: [] } });
  t.workflow!.agents = [
    slot(0, { state: 'done', phaseIndex: 0 }),
    slot(1, { state: 'running', phaseIndex: 0 }),
    slot(2, { state: 'queued', phaseIndex: 1 }),
    slot(3, { state: 'done', phaseIndex: 3, phaseTitle: 'Ship' }),
    slot(4, { state: 'running' }),
  ];

  it('orders phases by index, adds phases only agents mention, and puts phaseless agents in a trailing "Agents" column', () => {
    const s = scopeOf([t]);
    expect(s.columns.map((c) => [c.index, c.number, c.title, c.status])).toEqual([
      [0, '01', 'Implement', 'active'], [1, '02', 'Review', 'waiting'], [2, '03', 'Verify', 'waiting'], [3, '04', 'Ship', 'done'], [-1, undefined, 'Agents', 'active'],
    ]);
    expect(s.columns[1]!.detail).toBe('Two reviewers');
    expect(s.columns.map((c) => c.progressLabel)).toEqual(['1 of 2 done so far', '0 of 1 done so far', 'No agents yet', '1 of 1 done so far', '0 of 1 done so far']);
    const over = scopeOf([{ ...t, status: 'completed' }]);
    expect(over.columns[0]!.progressLabel).toBe('1 of 2 done');
    expect(over.lead).toMatchObject({ scopeLine: 'Ran wf', statusLabel: 'Finished', agentsLabel: '7' });
    expect(s.lead).toMatchObject({ scopeLine: 'Orchestrating wf', statusLabel: 'Orchestrating', agentsKnown: 7, agentsLabel: '7 so far', tokensLabel: "Agents' tokens" });
    expect(s.subtitle).toBe('Workflow · 4 phases · started 6 min ago');
  });

  it('a failed column: something failed and nothing is live or queued', () => {
    const f = scopeOf([workflow('wf', [slot(0, { state: 'done', phaseIndex: 0 }), slot(1, { state: 'error', error: 'boom', phaseIndex: 0 })], { status: 'failed' })]);
    expect(f.columns[0]!.status).toBe('failed');
    const h = scopeOf([workflow('wf', [slot(0, { state: 'done', phaseIndex: 0 }), slot(1, { state: 'error', phaseIndex: 0 })], { status: 'stopped' })]);
    expect(h.columns[0]!.status).toBe('halted');
  });

  it('spawn edges reach only the first phase with agents (and phaseless agents); sequence edges join the phases', () => {
    const s = scopeOf([t]);
    const spawn = s.connectors.filter((c) => c.kind === 'spawn');
    expect(spawn.map((c) => ('node' in c.to ? c.to.node : ''))).toEqual(['wf#0', 'wf#1', 'wf#4']);
    expect(spawn.map((c) => c.state)).toEqual(['done', 'active', 'active']);
    const seq = s.connectors.filter((c) => c.kind === 'sequence').map((c) => [c.from, c.to, c.state]);
    expect(seq).toEqual([
      [{ column: 'wf:wf:0' }, { column: 'wf:wf:1' }, 'waiting'],
      [{ column: 'wf:wf:1' }, { column: 'wf:wf:2' }, 'waiting'],
      [{ column: 'wf:wf:2' }, { column: 'wf:wf:3' }, 'waiting'],
    ]);
    const flowing = scopeOf([workflow('wf', [slot(0, { state: 'done', phaseIndex: 0 }), slot(1, { state: 'running', phaseIndex: 1 })])]);
    expect(flowing.connectors.filter((c) => c.kind === 'sequence').map((c) => c.state)).toEqual(['done', 'waiting']);
    const next = scopeOf([workflow('wf', [slot(0, { state: 'running', phaseIndex: 0 }), slot(1, { state: 'running', phaseIndex: 1 })])]);
    expect(next.connectors.filter((c) => c.kind === 'sequence').map((c) => c.state)).toEqual(['active', 'waiting']);
  });

  it('the agents scope: one numberless column in start order, spawn edges to every agent, tokens summed', () => {
    const s = scopeOf([
      task({ id: 'b', startedAt: NOW - MIN, usage: { tokens: 1_000 } }),
      task({ id: 'a', status: 'completed', startedAt: NOW - 3 * MIN, endedAt: NOW - 2 * MIN, usage: { tokens: 500 } }),
    ]);
    expect(s.columns).toHaveLength(1);
    expect(s.columns[0]).toMatchObject({ index: -1, title: 'Agents', progressLabel: '1 of 2 done so far' });
    expect(s.columns[0]!.number).toBeUndefined();
    expect(s.nodes.map((n) => n.key)).toEqual(['a', 'b']);
    expect(s.connectors.map((c) => c.kind)).toEqual(['spawn', 'spawn']);
    expect(s.lead).toMatchObject({ scopeLine: '2 sub-agents', tokens: 1_500, tokensLabel: "Agents' tokens", elapsedMs: 3 * MIN });
  });
});

describe('timeline', () => {
  it('spans from the first queue or start to now while live, with queued segments, run bars and marks', () => {
    const t = workflow('wf', [
      slot(0, { state: 'done', phaseIndex: 0, queuedAt: NOW - 8 * MIN, startedAt: NOW - 7 * MIN, durationMs: 2 * MIN }),
      slot(1, { state: 'error', error: 'Typecheck failed', phaseIndex: 0, startedAt: NOW - 4 * MIN, durationMs: MIN }),
      slot(2, { state: 'running', phaseIndex: 0, queuedAt: NOW - 5 * MIN, startedAt: NOW - 2 * MIN }),
      slot(3, { state: 'queued', phaseIndex: 0, queuedAt: NOW - 3 * MIN }),
    ], { startedAt: NOW - 6 * MIN });
    const failing = { ...act('a-2', { state: 'tool', current: call({ tool: 'Bash' }) }), testSummary: { framework: 'vitest' as const, passed: 14, failed: 1, at: NOW - 30_000 } };
    const tl = scopeOf([t], [failing]).timeline;
    expect(tl).toMatchObject({ t0: NOW - 8 * MIN, t1: NOW, live: true });
    const [a, b, c, d] = tl.lanes;
    expect(a).toMatchObject({ queued: [NOW - 8 * MIN, NOW - 7 * MIN], run: [NOW - 7 * MIN, NOW - 5 * MIN] });
    expect(a!.marks).toEqual([{ kind: 'spawn', at: NOW - 7 * MIN }, { kind: 'done', at: NOW - 5 * MIN }]);
    expect(b!.marks).toEqual([{ kind: 'spawn', at: NOW - 4 * MIN }, { kind: 'fail', at: NOW - 3 * MIN }]);
    expect(c).toMatchObject({ queued: [NOW - 5 * MIN, NOW - 2 * MIN], run: [NOW - 2 * MIN, NOW] });
    expect(c!.marks).toContainEqual({ kind: 'test-fail', at: NOW - 30_000 });
    expect(d).toMatchObject({ queued: [NOW - 3 * MIN, NOW] });
    expect(d!.run).toBeUndefined();
    expect(JSON.stringify(tl)).not.toMatch(/handoff/i);
  });

  it('a finished scope ends at its latest end', () => {
    const t = workflow('wf', [slot(0, { state: 'done', phaseIndex: 0, startedAt: NOW - 7 * MIN, durationMs: 2 * MIN })], { status: 'completed', startedAt: NOW - 8 * MIN });
    expect(scopeOf([t]).timeline).toMatchObject({ t0: NOW - 8 * MIN, t1: NOW - 5 * MIN, live: false });
  });
});

describe('lines and screens', () => {
  const edit = call({
    tool: 'Edit', target: 'src/berths/schedule.ts', text: 'edit src/berths/schedule.ts',
    preview: { kind: 'edit', path: 'src/berths/schedule.ts', hunks: [{ oldStart: 31, oldLines: 2, newStart: 31, newLines: 3, lines: [' a', '-b', '+c', '+d'] }], additions: 15, deletions: 3 },
  });
  const bashDone = call({
    tool: 'Bash', status: 'ok', endedAt: NOW - 1_000, text: 'bash npm test -- berths',
    preview: { kind: 'bash', command: 'npm test -- berths\n--reporter=dot', output: 'Tests 1 failed | 14 passed (15)', test: { framework: 'vitest', passed: 14, failed: 1 } },
  });
  const node = (a: AgentActivity, t: Partial<BackgroundTask> = {}) => scopeOf([task({ id: 'ag', ...t })], [a]).byKey.ag!;

  it('an edit: the diff counts on the line and the hunks on the screen', () => {
    const n = node(act('ag', { state: 'tool', current: edit }));
    expect(n.line).toEqual({ icon: 'edit', verb: 'Editing', target: 'schedule.ts', meta: { kind: 'diff', add: 15, del: 3 } });
    expect(n.screen).toMatchObject({ kind: 'edit', path: 'src/berths/schedule.ts', additions: 15, deletions: 3, running: true, truncated: false });
  });

  it('test counts come only from testSummary, and only for the call on screen', () => {
    const summary = { framework: 'vitest' as const, passed: 14, failed: 1, at: NOW - 1_000 };
    const onScreen = node(act('ag', { state: 'tool', current: { ...bashDone, status: 'running' }, testSummary: summary }));
    expect(onScreen.line).toEqual({ icon: 'bash', verb: 'Running', target: 'npm test -- berths', meta: { kind: 'test', passed: 14, failed: 1 } });
    expect(onScreen.test).toEqual(summary);
    // An older run's summary is not this command's.
    const stale = node(act('ag', { state: 'tool', current: { ...bashDone, status: 'running', endedAt: NOW - 500 }, testSummary: summary }));
    expect(stale.line.meta).toBeUndefined();
    // No summary: no numbers, even when the command's own preview parsed one (the screen shows that run's own line).
    const none = node(act('ag', { state: 'tool', current: { ...bashDone, status: 'running' } }));
    expect(none.line.meta).toBeUndefined();
    expect(none.test).toBeUndefined();
  });

  it('a finished test run stays on the card while the agent reads its output, and only that run', () => {
    const summary = { framework: 'vitest' as const, passed: 14, failed: 1, at: NOW - 1_000 };
    const reading = node(act('ag', { state: 'thinking', current: bashDone, testSummary: summary }));
    expect(reading.line).toEqual({ icon: 'think', verb: 'Thinking', meta: { kind: 'test', passed: 14, failed: 1 } });
    expect(reading.screen).toMatchObject({ kind: 'thinking', last: 'bash npm test -- berths', test: { passed: 14, failed: 1 } });
    // Another call finished since: the summary belongs to an earlier run, so no numbers.
    const later = node(act('ag', { state: 'thinking', current: { ...bashDone, endedAt: NOW - 200 }, testSummary: summary }));
    expect(later.line).toEqual({ icon: 'think', verb: 'Thinking' });
    expect(later.screen).toEqual({ kind: 'thinking', last: 'bash npm test -- berths' });
    // Gone quiet right after the run: the counts rather than "for 4m"; wrapping up keeps them too.
    expect(node(act('ag', { state: 'idle', current: bashDone, testSummary: summary, updatedAt: NOW - 4 * MIN })).line.meta).toEqual({ kind: 'test', passed: 14, failed: 1 });
    expect(node(act('ag', { state: 'done', current: bashDone, testSummary: summary })).line).toEqual({
      icon: 'done', verb: 'Wrapping up', meta: { kind: 'test', passed: 14, failed: 1 },
    });
    // The preview's own parse is not a testSummary: no summary, no numbers.
    expect(node(act('ag', { state: 'thinking', current: bashDone })).line.meta).toBeUndefined();
  });

  it('a read shows its range, and no content unless main read it from disk', () => {
    const read = call({ tool: 'Read', text: 'read src/a.ts', preview: { kind: 'read', path: 'src/berths/types.ts', startLine: 40, endLine: 70, totalLines: 212 } });
    const n = node(act('ag', { state: 'tool', current: read }));
    expect(n.screen).toEqual({ kind: 'read', path: 'src/berths/types.ts', startLine: 40, endLine: 70, totalLines: 212, running: true });
    expect(n.line).toEqual({ icon: 'read', verb: 'Reading', target: 'types.ts', meta: { kind: 'text', text: 'L40–70' } });
  });

  it('a search, a tool without a preview, thinking, quiet', () => {
    const search = call({ tool: 'Grep', text: 'grep allocateBerth', preview: { kind: 'search', tool: 'Grep', pattern: 'allocateBerth', meta: '3 matches', lines: ['src/a.ts'] } });
    expect(node(act('ag', { state: 'tool', current: search })).line).toEqual({ icon: 'search', verb: 'Searching', target: '"allocateBerth"', meta: { kind: 'text', text: '3 matches' } });
    const web = call({ tool: 'WebFetch', target: 'https://example.com/docs', text: 'fetch https://example.com/docs' });
    expect(node(act('ag', { state: 'tool', current: web })).line).toEqual({ icon: 'web', verb: 'Browsing', target: 'https://example.com/docs' });
    expect(node(act('ag', { state: 'thinking', current: bashDone })).screen).toEqual({ kind: 'thinking', last: 'bash npm test -- berths' });
    expect(node(act('ag', { state: 'idle', updatedAt: NOW - 4 * MIN })).line).toEqual({ icon: 'quiet', verb: 'No activity', meta: { kind: 'text', text: 'for 4m' } });
  });

  describe('monitor enrichments (§5.8f): web, websearch, read lines, search panel, and the linger', () => {
    const SRC = `muxcode-image://snapshot/${'b'.repeat(32)}.jpg`;
    const webCall = (p: Partial<AgentCurrentTool> = {}, preview: Partial<Extract<NonNullable<AgentCurrentTool['preview']>, { kind: 'web' }>> = {}) => call({
      tool: 'WebFetch', toolUseId: 'toolu_web', target: 'https://docs.example.com/berths', text: 'fetch docs.example.com',
      preview: { kind: 'web', url: 'https://docs.example.com/berths', domain: 'docs.example.com', secure: true, prompt: 'Rates?', ...preview },
      ...p,
    });
    const searchCall = call({
      tool: 'WebSearch', toolUseId: 'toolu_ws', status: 'ok', endedAt: NOW - 500, text: 'search harbor berth pricing',
      preview: {
        kind: 'websearch', query: 'harbor berth pricing', allowedDomains: ['example.com'], count: 3,
        results: [{ title: 'Berth pricing guide', url: 'https://docs.example.com/berths', domain: 'docs.example.com' }],
      },
    });
    const readCall = (content?: ReadContent, status: AgentCurrentTool['status'] = 'running') => call({
      tool: 'Read', toolUseId: 'toolu_read', status, ...(status !== 'running' ? { endedAt: NOW - 500 } : {}), text: 'read src/reports/dues.ts',
      preview: { kind: 'read', path: 'src/reports/dues.ts', startLine: 10, endLine: 15, totalLines: 27, ...(content ? { content } : {}) },
    });
    const grepCall = call({
      tool: 'Grep', toolUseId: 'toolu_grep', status: 'ok', endedAt: NOW - 500, text: 'grep duesFor',
      preview: { kind: 'search', tool: 'Grep', pattern: 'duesFor', glob: '*.ts', path: 'src', mode: 'content', meta: '2 matches', lines: ['src/a.ts:1:x', 'src/a.ts:2:y'], truncated: true },
    });
    const lines = (): ReadContent => ({ state: 'lines', firstLine: 7, lines: ['a', 'b'], totalLines: 27 });

    it('maps each preview to its screen, field for field', () => {
      const snapshot = { state: 'ready' as const, id: 'b'.repeat(32), src: SRC, width: 1024, height: 640 };
      const w = node(act('ag', { state: 'tool', current: webCall({}, { snapshot, status: 200, result: 'Found it', redirect: undefined }) }));
      expect(w.screen).toEqual({
        kind: 'web', url: 'https://docs.example.com/berths', domain: 'docs.example.com', secure: true, prompt: 'Rates?', result: 'Found it', status: 200,
        snapshot, callStatus: 'running', at: NOW - 3_000,
      });
      expect(w.line).toEqual({ icon: 'web', verb: 'Browsing', target: 'docs.example.com' });
      expect(w.toolKind).toBe('web');
      expect(node(act('ag', { state: 'tool', current: webCall({}, { status: 404 }) })).line.meta).toEqual({ kind: 'text', text: '404' });
      expect(node(act('ag', { state: 'tool', current: webCall({}, { domain: '', url: 'weird' }) })).line.target).toBe('weird');

      const ws = node(act('ag', { state: 'tool', current: { ...searchCall, status: 'running', endedAt: undefined } }));
      expect(ws.screen).toEqual({
        kind: 'websearch', query: 'harbor berth pricing', allowedDomains: ['example.com'], count: 3, callStatus: 'running', at: NOW - 3_000,
        results: [{ title: 'Berth pricing guide', url: 'https://docs.example.com/berths', domain: 'docs.example.com' }],
      });
      expect(ws.line).toEqual({ icon: 'web', verb: 'Searching the web', target: '"harbor berth pricing"', meta: { kind: 'text', text: '3 results' } });

      expect(node(act('ag', { state: 'tool', current: readCall(lines()) })).screen).toEqual({
        kind: 'read', path: 'src/reports/dues.ts', startLine: 10, endLine: 15, totalLines: 27, content: lines(), running: true,
      });
      expect(node(act('ag', { state: 'tool', current: { ...grepCall, status: 'running' } })).screen).toEqual({
        kind: 'search', tool: 'Grep', pattern: 'duesFor', glob: '*.ts', path: 'src', mode: 'content', meta: '2 matches',
        lines: ['src/a.ts:1:x', 'src/a.ts:2:y'], truncated: true, running: true,
      });
    });

    it('lingers: a thinking agent keeps its last web, websearch, read or search call on screen (ok or failed)', () => {
      const cases: [AgentCurrentTool, string][] = [
        [webCall({ status: 'ok', endedAt: NOW - 500 }, { result: 'A 12 m berth costs 42 per night.' }), 'web'],
        [webCall({ status: 'error', endedAt: NOW - 500 }, { result: 'Could not fetch' }), 'web'],
        [searchCall, 'websearch'],
        [readCall(lines(), 'ok'), 'read'],
        [grepCall, 'search'],
        [{ ...grepCall, status: 'error' }, 'search'],
      ];
      for (const [c, kind] of cases) {
        const n = node(act('ag', { state: 'thinking', current: c }));
        expect(n.screen.kind, c.tool).toBe(kind);
        // The line still says what the agent is doing: thinking.
        expect(n.state).toBe('thinking');
        expect(n.stateLabel).toBe('Thinking');
        expect(n.line).toEqual({ icon: 'think', verb: 'Thinking' });
      }
      const w = node(act('ag', { state: 'thinking', current: cases[0]![0] })).screen;
      expect(w).toMatchObject({ kind: 'web', callStatus: 'ok', result: 'A 12 m berth costs 42 per night.' });
    });

    it('does not linger after a denied call, an edit or a command, nor for a quiet, wrapping or finished agent', () => {
      expect(node(act('ag', { state: 'thinking', current: webCall({ status: 'denied', endedAt: NOW - 500 }) })).screen.kind).toBe('thinking');
      expect(node(act('ag', { state: 'thinking', current: { ...edit, status: 'ok', endedAt: NOW - 500 } })).screen.kind).toBe('thinking');
      expect(node(act('ag', { state: 'thinking', current: bashDone })).screen.kind).toBe('thinking');
      // A running call while thinking cannot happen in the fold; if it did, it would not linger either.
      expect(node(act('ag', { state: 'thinking', current: webCall() })).screen.kind).toBe('thinking');
      expect(node(act('ag', { state: 'idle', current: grepCall, updatedAt: NOW - 4 * MIN })).screen.kind).toBe('quiet');
      expect(node(act('ag', { state: 'done', current: grepCall })).screen.kind).toBe('wrapping');
      const finished = scopeOf([task({ id: 'ag', status: 'completed' })], [act('ag', { state: 'done', current: grepCall })]).byKey.ag!;
      expect(finished.screen.kind).toBe('done');
    });

    it('while lingering, the thinking line is today\'s, test counts included (lastCallTest decides, whatever the screen shows)', () => {
      const summary = { framework: 'vitest' as const, passed: 3, failed: 0, at: NOW - 500 };
      const n = node(act('ag', { state: 'thinking', current: readCall(lines(), 'ok'), testSummary: summary }));
      expect(n.screen.kind).toBe('read');
      expect(n.line).toEqual({ icon: 'think', verb: 'Thinking', meta: { kind: 'test', passed: 3, failed: 0 } });
    });

    it('rev changes when the picture\'s state or src changes and when a read\'s lines arrive, so memoised views repaint', () => {
      const rev = (c: AgentCurrentTool) => node(act('ag', { state: 'tool', current: c })).rev;
      const loading = rev(webCall({}, { snapshot: { state: 'loading', id: 'b'.repeat(32) } }));
      const ready = rev(webCall({}, { snapshot: { state: 'ready', id: 'b'.repeat(32), src: SRC } }));
      const other = rev(webCall({}, { snapshot: { state: 'ready', id: 'c'.repeat(32), src: SRC.replace(/b+/, 'c'.repeat(32)) } }));
      const blocked = rev(webCall({}, { snapshot: { state: 'blocked', reason: 'approval' } }));
      const off = rev(webCall({}, { snapshot: { state: 'blocked', reason: 'off' } }));
      expect(new Set([rev(webCall()), loading, ready, other, blocked, off]).size).toBe(6);
      const noLines = rev(readCall());
      const withLines = rev(readCall(lines()));
      const hidden = rev(readCall({ state: 'hidden', reason: 'secret' }));
      expect(new Set([noLines, withLines, hidden]).size).toBe(3);
      expect(rev(readCall(lines()))).toBe(withLines);
      expect(rev({ ...grepCall, preview: { ...grepCall.preview!, lines: ['a'] } as AgentCurrentTool['preview'] })).not.toBe(rev(grepCall));
    });
  });

  it('done: the summary, else "Finished in"; failed: the error; queued: how long it has waited', () => {
    const done = scopeOf([task({ id: 'ag', status: 'completed', summary: 'Found 3 gaps.', usage: { durationMs: 112_000, toolUses: 7, tokens: 18_400 } })]).byKey.ag!;
    expect(done.line).toEqual({ icon: 'done', verb: 'Found 3 gaps.' });
    expect(done.screen).toMatchObject({ kind: 'done', cached: false, durationMs: 112_000, toolCalls: 7, tokens: 18_400, summary: 'Found 3 gaps.' });
    const plain = scopeOf([task({ id: 'ag', status: 'completed', usage: { durationMs: 112_000 } })]).byKey.ag!;
    expect(plain.line.verb).toBe('Finished in 1m 52s');
    const failed = scopeOf([task({ id: 'ag', status: 'failed', error: 'Lint failed: 3 errors' })]).byKey.ag!;
    expect(failed.line).toEqual({ icon: 'fail', verb: 'Lint failed: 3 errors' });
    expect(failed.screen).toEqual({ kind: 'failed', error: 'Lint failed: 3 errors', last: undefined });
    const queued = scopeOf([workflow('wf', [slot(0, { phaseIndex: 0, queuedAt: NOW - 42_000 })])]).byKey['wf#0']!;
    expect(queued.line).toEqual({ icon: 'queued', verb: 'Queued', meta: { kind: 'text', text: 'for 0:42' } });
    expect(queued.screen).toEqual({ kind: 'queued', queuedAt: NOW - 42_000 });
    expect(formatAgentTokens(18_400)).toBe('18.4k');
    expect(formatAgentTokens(4_100)).toBe('4.1k');
    expect(formatAgentTokens(184_000)).toBe('184k');
    expect(formatAgentTokens(950)).toBe('950');
  });

  it('counters come from the task, never from the capped recent list', () => {
    const recent = Array.from({ length: 12 }, (_, i) => ({ toolUseId: `t${i}`, tool: 'Read', target: 'a', status: 'ok' as const, at: NOW - i }));
    const n = scopeOf([workflow('wf', [slot(0, { state: 'running', phaseIndex: 0, toolCalls: 40, tokens: 9_000, startedAt: NOW - 90_000 })])], [act('a-0', { recent })]).byKey['wf#0']!;
    expect(n.counters).toEqual({ toolCalls: 40, tokens: 9_000, elapsedMs: 90_000 });
  });
});

describe('the model carries only honest fields', () => {
  it('has no steps, slot counts, handoffs, reviewer notes, context use, cursor or per-agent workflow Stop', () => {
    const s = scopeOf([workflow('wf', [slot(0, { state: 'running', phaseIndex: 0 }), slot(1, { phaseIndex: 1 })])], [act('a-0', { state: 'tool', current: call({ tool: 'Edit' }) })]);
    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
        keys.add(k);
        walk(x);
      }
    };
    walk({ ...s, task: undefined });
    for (const k of keys) expect(k).not.toMatch(/step|slots|handoff|handedOff|note|context|cursor/i);
    expect(s.nodes.every((n) => n.stoppable === false)).toBe(true);
  });

  it('30 agents: the counts add up, and two identical builds give identical revs', () => {
    const agents: WorkflowAgentView[] = [];
    for (let i = 0; i < 10; i++) agents.push(slot(i, { state: 'done', cached: i < 2, phaseIndex: 0 }));
    for (let i = 10; i < 20; i++) {
      agents.push(slot(i, { phaseIndex: 1, state: i < 14 ? 'done' : i < 18 ? 'running' : i === 18 ? 'error' : 'queued', ...(i === 18 ? { error: 'Schema mismatch' } : {}) }));
    }
    for (let i = 20; i < 30; i++) agents.push(slot(i, { phaseIndex: 2 }));
    const t = workflow('crowd', agents);
    const a = scopeOf([t]);
    const b = scopeOf([t]);
    expect(a.counts).toEqual({ working: 4, quiet: 0, queued: 11, done: 14, failed: 1, stopped: 0, paused: 0, total: 30 });
    expect(a.columns.map((c) => c.progressLabel)).toEqual(['10 of 10 done so far', '4 of 10 done so far', '0 of 10 done so far']);
    expect(a.nodes.map((n) => n.rev)).toEqual(b.nodes.map((n) => n.rev));
    expect(new Set(a.nodes.map((n) => n.key)).size).toBe(30);
  });

  it('the rev moves when what a card shows arrives late: a label, a type or model from disk meta, a retry', () => {
    const revOf = (tasks: BackgroundTask[], key: string) => scopeOf(tasks).byKey[key]!.rev;
    // A standalone agent's type and model come from its disk meta, which moves none of the activity fields.
    const bare = task({ id: 'agent-tide', startedAt: NOW - MIN });
    expect(revOf([{ ...bare, agentType: 'Explore', model: 'haiku' }], 'agent-tide')).not.toBe(revOf([bare], 'agent-tide'));
    // A workflow slot's label, and a retry (a new attempt in the same slot).
    const wf = (p: Partial<WorkflowAgentView>) => workflow('wf', [slot(0, { state: 'running', phaseIndex: 0, lastProgressAt: NOW - 5_000, ...p })]);
    expect(revOf([wf({ label: 'Schedule writer' })], 'wf#0')).not.toBe(revOf([wf({ label: 'Agent 0' })], 'wf#0'));
    expect(revOf([wf({ attempt: 2 })], 'wf#0')).not.toBe(revOf([wf({})], 'wf#0'));
  });
});

describe('announce', () => {
  it('coalesces the transitions between two builds into one sentence, and says nothing on a scope switch', () => {
    const before = scopeOf([workflow('wf', [slot(0, { state: 'running', label: 'Schedule writer', phaseIndex: 0 }), slot(1, { phaseIndex: 0 }), slot(2, { phaseIndex: 0 }), slot(3, { state: 'running', label: 'Type checker', phaseIndex: 0 })])]);
    const after = scopeOf([workflow('wf', [slot(0, { state: 'done', label: 'Schedule writer', phaseIndex: 0 }), slot(1, { state: 'running', phaseIndex: 0 }), slot(2, { state: 'running', phaseIndex: 0 }), slot(3, { state: 'error', error: 'x', label: 'Type checker', phaseIndex: 0 })])]);
    expect(announce(before, after)).toBe('Schedule writer finished. Type checker failed. 2 agents started.');
    expect(announce(before, before)).toBeUndefined();
    expect(announce(null, after)).toBeUndefined();
    expect(announce(before, scopeOf([task({ id: 'x' })]))).toBeUndefined();
  });
});

describe('resolveAgentsView', () => {
  const ok = { ok: true } as const;
  it('the toggle, else the Settings default, else Graph', () => {
    expect(resolveAgentsView({ drawable: true, office: ok }).effective).toBe('graph');
    expect(resolveAgentsView({ setting: 'list', drawable: true, office: ok }).effective).toBe('list');
    expect(resolveAgentsView({ view: 'office', setting: 'list', drawable: true, office: ok }).effective).toBe('office');
  });

  it('nothing drawable → List, with Graph and Office explaining why', () => {
    const r = resolveAgentsView({ view: 'graph', drawable: false, office: ok });
    expect(r).toMatchObject({ effective: 'list', disabled: { graph: NOTHING_TO_DRAW, office: NOTHING_TO_DRAW } });
    expect(r.banner).toBeUndefined();
  });

  it('Office unsupported → Graph with a banner; Office stopped → Graph with Try again while retryable', () => {
    const no = { ok: false, reason: 'Office needs WebGL 2.' } as const;
    expect(resolveAgentsView({ view: 'office', drawable: true, office: no })).toEqual({
      effective: 'graph', preferred: 'office', disabled: { office: 'Office needs WebGL 2.' }, banner: { text: "Office isn't available: Office needs WebGL 2. Showing Graph.", retry: false },
    });
    expect(resolveAgentsView({ view: 'graph', drawable: true, office: no })).toMatchObject({ effective: 'graph', disabled: { office: 'Office needs WebGL 2.' } });
    const retry = resolveAgentsView({ view: 'office', drawable: true, office: ok, officeIssue: { reason: 'The graphics context was lost.', retryable: true } });
    expect(retry).toMatchObject({ effective: 'graph', banner: { text: 'Office stopped: The graphics context was lost.', retry: true } });
    expect(retry.disabled.office).toBeUndefined();
    const dead = resolveAgentsView({ view: 'office', drawable: true, office: ok, officeIssue: { reason: 'The graphics context was lost.', retryable: false } });
    expect(dead).toMatchObject({ effective: 'graph', disabled: { office: 'The graphics context was lost.' }, banner: { retry: false } });
  });
});

describe('stateCountItems (the header bar and the Office strip)', () => {
  it('lists the non-zero counts in order, working in the primary tone, quiet and paused together', () => {
    const c = { ...countStates([]), working: 2, queued: 1, done: 3, failed: 1, quiet: 1, paused: 1, total: 9 };
    expect(stateCountItems(c).map((i) => [i.key, `${i.glyph}${i.n} ${i.label}`, i.tone])).toEqual([
      ['working', '●2 working', 'active'],
      ['queued', '◌1 queued', 'queued'],
      ['done', '✓3 done', 'success'],
      ['failed', '✗1 failed', 'error'],
      ['idle', '⏸2 no activity', 'warning'],
    ]);
    expect(stateCountItems({ ...countStates([]), paused: 1 }).map((i) => i.label)).toEqual(['paused']);
    expect(stateCountItems(countStates([]))).toEqual([]);
  });
});

describe('2.1.292 facts on standalone agents: effort, the parent, runs, a stop reason (TF 5.8)', () => {
  const parent = task({ id: 'ag-parent', title: 'Survey the berths', startedAt: NOW - 5 * MIN, effort: 'high' });
  const child = task({ id: 'ag-child', title: 'Check the fees', startedAt: NOW - 4 * MIN, parentTaskId: 'ag-parent', spawnDepth: 2 });
  const orphan = task({ id: 'ag-orphan', title: 'Orphan', startedAt: NOW - 3 * MIN, parentTaskId: 'ag-gone' });

  it('carries the asked effort, and none when none was asked', () => {
    const s = scopeOf([parent, child]);
    expect(s.byKey['ag-parent']!.effort).toBe('high');
    expect(s.byKey['ag-child']!.effort).toBeUndefined();
  });

  it('links a parent that is in the view, and treats an id it cannot find as no parent', () => {
    const s = scopeOf([parent, child, orphan]);
    expect(s.byKey['ag-child']).toMatchObject({ parentKey: 'ag-parent', parentName: 'Survey the berths' });
    expect(s.byKey['ag-orphan']!.parentKey).toBeUndefined();
    expect(s.byKey['ag-orphan']!.parentName).toBeUndefined();
    expect(s.byKey['ag-parent']!.parentKey).toBeUndefined();
    // A parent's new name repaints a memoised child card.
    const renamed = scopeOf([{ ...parent, title: 'Survey every berth' }, child]);
    expect(renamed.byKey['ag-child']!.rev).not.toBe(s.byKey['ag-child']!.rev);
  });

  it('a resumed agent keeps its colour and place, and its elapsed is the run\'s', () => {
    const before = scopeOf([parent, child]);
    const resumed = { ...parent, status: 'running' as const, runs: 2, runStartedAt: NOW - 30_000, usage: undefined };
    const after = scopeOf([resumed, child]);
    expect(after.nodes.map((n) => n.key)).toEqual(before.nodes.map((n) => n.key));
    expect(after.byKey['ag-parent']!.color).toBe(before.byKey['ag-parent']!.color);
    expect(after.byKey['ag-parent']!.runs).toBe(2);
    expect(after.byKey['ag-parent']!.counters.elapsedMs).toBe(30_000);
    expect(after.byKey['ag-parent']!.timing.startedAt).toBe(NOW - 5 * MIN);
  });

  it('a stopped agent\'s screen says why when the CLI said, and only a stopped one', () => {
    const stopped = task({ id: 'ag-stop', status: 'stopped', stopReason: 'worker_restart', startedAt: NOW - MIN, endedAt: NOW });
    expect(scopeOf([stopped]).byKey['ag-stop']!.screen).toEqual({ kind: 'halted', state: 'stopped', last: undefined, stopReason: 'worker_restart' });
    const plain = task({ id: 'ag-stop', status: 'stopped', startedAt: NOW - MIN, endedAt: NOW });
    expect(scopeOf([plain]).byKey['ag-stop']!.screen).toEqual({ kind: 'halted', state: 'stopped', last: undefined });
  });
});
