// Mock: background work (sub-agents, workflows, background tasks) for the Agents tab / header pill / mission indicators.
// Placeholder data only (no real labels/paths/UUIDs). One target session (the main conversation) carries a couple of running
// sub-agents (one in a worktree), one finished agent, and a running workflow with three phases and ~six agents; a timer advances
// progress and emits `session.background`, and `stopBackgroundTask` settles a task. Browser-only: no node/electron imports.

import type { ChatItem } from '@shared/chat';
import type { MuxApi } from '@shared/ipc';
import { backgroundCounts, type BackgroundTask, type WorkflowAgentView } from '@shared/transcript/background';
import type { MockContext } from './context';
import { MIN, MOCK_MAIN_CONVERSATION_ID } from './data';

type BgMethods = Pick<MuxApi['conversations'], 'backgroundTasks' | 'stopBackgroundTask' | 'agentTranscript'>;

export interface BackgroundMock {
  conversations: BgMethods;
  dispose(): void;
}

/** How often the mock advances progress. */
const TICK_MS = 2_500;
const TOKEN_STEP = 1_200;

export function createBackgroundMock(ctx: MockContext): BackgroundMock {
  const { data } = ctx;
  const targetId = MOCK_MAIN_CONVERSATION_ID;
  const present = data.conversations.some((c) => c.id === targetId);
  const now0 = ctx.now();

  // ---- synthetic tasks ---------------------------------------------------------------------------------------------
  const wfAgents: WorkflowAgentView[] = [
    { index: 0, label: 'Draft the verification plan', phaseIndex: 0, phaseTitle: 'Plan', agentId: 'wfa-0', state: 'done', model: 'sonnet', tokens: 4_100, toolCalls: 6, durationMs: 42_000, cached: true },
    { index: 1, label: 'Update RoutineEditor', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-1', state: 'done', model: 'opus', tokens: 9_800, toolCalls: 14, durationMs: 88_000 },
    { index: 2, label: 'Add the repeat helper', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-2', state: 'running', model: 'opus', isolation: 'worktree', tokens: 5_200, toolCalls: 7, lastToolName: 'Edit', lastToolSummary: 'Editing repeat.ts', startedAt: now0 - 40_000 },
    { index: 3, label: 'Wire the day picker', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-3', state: 'queued', model: 'opus' },
    { index: 4, label: 'Run the routine tests', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-4', state: 'queued', model: 'sonnet' },
    { index: 5, label: 'Typecheck the package', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-5', state: 'queued', model: 'sonnet' },
  ];

  const tasks: BackgroundTask[] = [
    {
      id: 'agent-explore-auth', kind: 'agent', status: 'running', background: true, source: 'live',
      title: 'Explore the availability sync module', agentType: 'Explore', model: 'sonnet', toolUseId: 'toolu_agent_1',
      spawnDepth: 1, startedAt: now0 - 55_000, lastActivity: 'Reading src/sync/availability.ts',
      usage: { tokens: 7_400, toolUses: 9 }, worktree: { path: `${ctx.home}/Projects/harbor/.claude/worktrees/agent-explore-auth`, branch: 'worktree-explore-auth' },
    },
    {
      id: 'agent-migration-tests', kind: 'agent', status: 'running', background: true, source: 'live',
      title: 'Write migration tests', agentType: 'general-purpose', model: 'opus', toolUseId: 'toolu_agent_2',
      spawnDepth: 1, startedAt: now0 - 30_000, lastActivity: 'Running npm test -- sync',
      usage: { tokens: 12_600, toolUses: 18 },
    },
    {
      id: 'agent-spacing-audit', kind: 'agent', status: 'completed', background: true, source: 'live',
      title: 'Audit the spacing tokens', agentType: 'Explore', model: 'sonnet', toolUseId: 'toolu_agent_3',
      spawnDepth: 1, startedAt: now0 - 6 * MIN, endedAt: now0 - 90_000, summary: 'Found 3 hard-coded gaps outside the theme scale.',
      usage: { tokens: 5_900, toolUses: 11, durationMs: 210_000 },
    },
    {
      id: 'wf-verify-release', kind: 'workflow', status: 'running', background: true, source: 'live',
      title: 'Verify the release', name: 'Verify the release', model: 'opus', toolUseId: 'toolu_workflow_1',
      startedAt: now0 - 70_000, lastActivity: 'Implement: Add the repeat helper',
      summary: 'Plan, implement and verify the weekly-repeat change.',
      workflow: {
        runId: 'wf_00000000-000', transcriptDir: `${ctx.home}/Projects/harbor/.claude/subagents/workflows/wf_00000000-000`,
        agentCount: wfAgents.length,
        phases: [
          { index: 0, title: 'Plan', detail: 'Draft the steps' },
          { index: 1, title: 'Implement' },
          { index: 2, title: 'Verify', detail: 'Tests and typecheck' },
        ],
        agents: wfAgents,
      },
    },
  ];

  const transcriptById = new Map<string, ChatItem[]>();
  const seedTranscript = (id: string, title: string, detail: string) => transcriptById.set(id, syntheticTranscript(now0, title, detail));
  seedTranscript('agent-explore-auth', 'Explore the availability sync module', 'availability sync');
  seedTranscript('agent-migration-tests', 'Write migration tests', 'the migration');
  seedTranscript('agent-spacing-audit', 'Audit the spacing tokens', 'spacing tokens');
  for (const a of wfAgents) seedTranscript(a.agentId!, a.label, 'the workflow step');

  const listFor = (id: string): BackgroundTask[] => (id === targetId && present ? tasks : []);

  const recount = () => {
    if (present) data.backgroundCounts.set(targetId, backgroundCounts(tasks));
  };
  recount(); // seed counts so the first summaries() call (mission / sidebar) already shows the indicator

  const emit = () => {
    recount();
    ctx.emit({ type: 'session.background', conversationId: targetId, tasks });
    ctx.emitSummaries();
  };

  // ---- progress timer ----------------------------------------------------------------------------------------------
  let timer: ReturnType<typeof setInterval> | null = null;
  const isLive = (t: BackgroundTask) => t.status === 'running' || t.status === 'queued' || t.status === 'paused';
  let ticks = 0;

  const tick = () => {
    ticks++;
    const now = ctx.now();
    // Grow the running sub-agents so they read as alive.
    for (const t of tasks) {
      if (t.kind === 'agent' && t.status === 'running' && t.usage) {
        t.usage = { ...t.usage, tokens: (t.usage.tokens ?? 0) + TOKEN_STEP, toolUses: (t.usage.toolUses ?? 0) + 1 };
      }
    }
    // One running sub-agent completes after a few ticks (a finished item to show in the Finished group).
    const migration = tasks.find((t) => t.id === 'agent-migration-tests');
    if (migration && migration.status === 'running' && ticks === 4) {
      migration.status = 'completed';
      migration.endedAt = now;
      migration.summary = 'Added 4 migration tests; all pass.';
      migration.lastActivity = undefined;
    }
    // Advance the workflow: finish a running agent, promote a queued one; complete the run when all are done.
    const wf = tasks.find((t) => t.kind === 'workflow');
    if (wf?.workflow && wf.status === 'running') {
      const agents = wf.workflow.agents;
      const running = agents.find((a) => a.state === 'running');
      if (running) {
        running.state = 'done';
        running.durationMs = Math.max(30_000, now - (running.startedAt ?? now - 40_000));
        running.tokens = (running.tokens ?? 0) + TOKEN_STEP;
        running.lastToolSummary = undefined;
      }
      const queued = agents.find((a) => a.state === 'queued');
      if (queued) {
        queued.state = 'running';
        queued.startedAt = now;
        queued.lastToolName = 'Read';
        queued.lastToolSummary = `Reading ${queued.label.toLowerCase()}`;
        wf.lastActivity = `${queued.phaseTitle}: ${queued.label}`;
      } else if (!agents.some((a) => a.state === 'running' || a.state === 'queued')) {
        wf.status = 'completed';
        wf.endedAt = now;
        wf.summary = 'Verified: 7 tests pass, typecheck clean.';
        wf.lastActivity = undefined;
      }
    }
    emit();
    // Stop ticking once the scripted progression has settled (the workflow finished and the migration agent completed). One
    // sub-agent stays "running" so the pill / tab badge / mission indicator remain populated, but no interval keeps running.
    const wfRunning = tasks.some((t) => t.kind === 'workflow' && isLive(t));
    const migrationRunning = tasks.find((t) => t.id === 'agent-migration-tests')?.status === 'running';
    if (!wfRunning && !migrationRunning && timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const start = () => {
    if (timer || !present || typeof setInterval === 'undefined') return;
    timer = setInterval(tick, TICK_MS);
  };

  const conversations: BgMethods = {
    backgroundTasks: (id) => {
      const list = listFor(id);
      if (id === targetId) start(); // begin advancing once the UI asks (the Agents tab / a seed fetch)
      return ctx.reply(list);
    },
    stopBackgroundTask: (id, taskId) => {
      const t = listFor(id).find((x) => x.id === taskId);
      if (!t) return ctx.fail(`No background task ${taskId}`);
      if (t.status === 'running' || t.status === 'queued' || t.status === 'paused') {
        t.status = 'stopped';
        t.endedAt = ctx.now();
        t.lastActivity = undefined;
        // A stopped workflow marks its leftover agents as errored ("Stopped before completion").
        if (t.workflow) {
          for (const a of t.workflow.agents) {
            if (a.state === 'running' || a.state === 'queued') {
              a.state = 'error';
              a.error = 'Stopped before completion';
            }
          }
        }
        emit();
      }
      return ctx.reply(undefined);
    },
    agentTranscript: (id, opts) => {
      ctx.findConversation(id);
      const key = opts.agentId ?? opts.runId ?? opts.taskId;
      const items = (key && transcriptById.get(key)) || [];
      const limit = opts.limit ?? 200;
      return ctx.reply(items.slice(-limit));
    },
  };

  return {
    conversations,
    dispose() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

/** A short synthetic sub-agent transcript rendered by the existing ChatItem renderers. */
function syntheticTranscript(t0: number, title: string, subject: string): ChatItem[] {
  const at = (s: number) => t0 - 60_000 + s * 1000;
  return [
    { kind: 'user', id: `${slug(title)}-u`, text: `${title}: look into ${subject} and report back.`, ts: at(0), segmentIndex: 0 },
    { kind: 'thinking', id: `${slug(title)}-th`, text: `I'll scan the relevant files for ${subject} before summarising.`, ts: at(2), segmentIndex: 0 },
    {
      kind: 'tool_use', id: `${slug(title)}-r`, toolUseId: `toolu_${slug(title)}_r`, name: 'Grep', status: 'done', ts: at(4), segmentIndex: 0,
      input: { pattern: 'repeat', path: 'src' }, result: { text: 'Found 7 matches', isError: false, structured: { mode: 'count', numFiles: 2, numMatches: 7 } },
    },
    {
      kind: 'assistant_text', id: `${slug(title)}-a`, ts: at(6), segmentIndex: 0,
      text: `Looked into ${subject}. It is handled in a single module; a small helper keeps the change contained.`,
    },
  ];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';
