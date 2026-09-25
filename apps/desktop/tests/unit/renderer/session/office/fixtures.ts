// Scopes for the Office tests, built through the real view model (agentsViewModel.buildAgentsView) from BackgroundTask and
// AgentActivity data, so the tests see exactly the nodes the Office would. Placeholder data only (Harbor).
import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask, WorkflowAgentView } from '@shared/transcript/background';
import { buildAgentsView, type AgentsScope } from '../../../../../src/renderer/src/components/session/agents/agentsViewModel';

export const NOW = 1_800_000_000_000;
export const RUN = 'run-berth';

export function workflowTask(agents: WorkflowAgentView[], p: Partial<BackgroundTask> = {}): BackgroundTask {
  return {
    id: 'wf-berth', kind: 'workflow', status: 'running', background: true, source: 'live',
    title: 'Berth allocator overhaul', name: 'Berth allocator overhaul', startedAt: NOW - 360_000,
    workflow: {
      runId: RUN,
      phases: [{ index: 0, title: 'Implement' }, { index: 1, title: 'Review' }, { index: 2, title: 'Verify' }],
      agents,
    },
    ...p,
  };
}

/** Six agents over three phases: two done, three working (one with a failing test run), one queued. */
export const SIX: WorkflowAgentView[] = [
  { index: 0, label: 'Berth types', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'agent-bt', state: 'done', startedAt: NOW - 350_000, durationMs: 112_000, toolCalls: 7, tokens: 9_100 },
  { index: 1, label: 'Schedule writer', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'agent-sw', state: 'running', startedAt: NOW - 134_000, toolCalls: 12, tokens: 18_400 },
  { index: 2, label: 'Harbour dues', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'agent-hd', state: 'done', startedAt: NOW - 340_000, durationMs: 60_000, toolCalls: 4 },
  { index: 3, label: 'Code reviewer', phaseIndex: 1, phaseTitle: 'Review', agentId: 'agent-cr', state: 'running', startedAt: NOW - 90_000, toolCalls: 3 },
  { index: 4, label: 'Test runner', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'agent-tr', state: 'running', startedAt: NOW - 150_000, toolCalls: 15 },
  { index: 5, label: 'Type checker', phaseIndex: 2, phaseTitle: 'Verify', state: 'queued', queuedAt: NOW - 42_000 },
];

export const ACTIVITY: AgentActivity[] = [
  {
    agentId: 'agent-sw', runId: RUN, state: 'tool', updatedAt: NOW - 1_000, recent: [],
    current: {
      toolUseId: 'toolu_sw_edit', tool: 'Edit', target: 'src/berths/schedule.ts', status: 'running', at: NOW - 1_000, text: 'edit src/berths/schedule.ts',
      preview: { kind: 'edit', path: 'src/berths/schedule.ts', additions: 1, deletions: 1, hunks: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-a', '+b'] }] },
    },
  },
  {
    agentId: 'agent-cr', runId: RUN, state: 'tool', updatedAt: NOW - 2_000, recent: [],
    current: { toolUseId: 'toolu_cr_read', tool: 'Read', target: 'src/berths/dues.ts', status: 'running', at: NOW - 2_000, text: 'read src/berths/dues.ts' },
  },
  {
    agentId: 'agent-tr', runId: RUN, state: 'thinking', updatedAt: NOW - 3_000,
    recent: [{ toolUseId: 'toolu_tr_test', tool: 'Bash', target: 'npm test -- berths', status: 'ok', at: NOW - 20_000, endedAt: NOW - 3_000 }],
    current: {
      toolUseId: 'toolu_tr_test', tool: 'Bash', target: 'npm test -- berths', status: 'ok', at: NOW - 20_000, endedAt: NOW - 3_000, text: 'bash npm test -- berths',
      preview: { kind: 'bash', command: 'npm test -- berths', output: 'Tests  1 failed | 8 passed (9)', outputLines: 1, test: { framework: 'vitest', passed: 8, failed: 1 } },
    },
    testSummary: { framework: 'vitest', passed: 8, failed: 1, at: NOW - 3_000 },
  },
];

/** The scope for a workflow of `agents` (default: SIX) with the given activity. */
export function scopeOf(agents: WorkflowAgentView[] = SIX, activity: AgentActivity[] = ACTIVITY, p: Partial<BackgroundTask> = {}): AgentsScope {
  const scope = buildAgentsView({ tasks: [workflowTask(agents, p)], activity, now: NOW }).scope;
  if (!scope) throw new Error('no scope');
  return scope;
}

/** `n` workflow agents in one phase, all running, for crowd cases. */
export function manyAgents(n: number, state: WorkflowAgentView['state'] = 'running'): WorkflowAgentView[] {
  return Array.from({ length: n }, (_, i) => ({
    index: i, label: `Sweep set ${i + 1}`, phaseIndex: 0, phaseTitle: 'Sweep', agentId: `agent-s${i}`, state, startedAt: NOW - 60_000 + i * 1_000,
    ...(state === 'done' ? { durationMs: 30_000 } : {}),
  }));
}
