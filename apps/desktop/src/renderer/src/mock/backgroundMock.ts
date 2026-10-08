// Mock: background work (sub-agents, workflows, background tasks) for the Agents tab / header pill / mission indicators.
// Placeholder data only (no real labels/paths/UUIDs). One target session (the main conversation) carries running sub-agents (one in
// a worktree, one from the terminal that has gone quiet, a researcher on the web, one asked to run at high effort), finished, stopped,
// ended and failed ones (the failed one started by another agent), a dev server about 4 minutes from its estimated background time limit,
// a monitor and a preview server stopped at that limit (List only; the shells are `local_bash` with `b…` ids, so their rows open an Output
// block, and their Bash calls are in the main transcript, mockChat.ts: the time bar, Restart and the notice above the composer), a running
// workflow with three phases and eleven slots (a retry, a failure, one known only from the CLI's prose), and a finished terminal
// workflow for the scope picker; a timer advances progress and emits `session.background`, `stopBackgroundTask` settles a task, and
// `taskOutput` reads a growing placeholder tail. `watchAgents` plays live per-agent activity for those same agents (agentActivityMock.ts).
// `?agents=crowd` adds a 30-agent workflow (3 phases × 10), a static snapshot for the Agents views' stress case.
// Browser-only: no node/electron imports.

import type { ChatItem } from '@shared/chat';
import type { MuxApi } from '@shared/ipc';
import { backgroundCounts, type BackgroundTask, type WorkflowAgentView } from '@shared/transcript/background';
import { createAgentActivityMock, type MockActivityAgent } from './agentActivityMock';
import type { MockContext } from './context';
import { MIN, MOCK_MAIN_CONVERSATION_ID } from './data';

type BgMethods = Pick<MuxApi['conversations'], 'backgroundTasks' | 'stopBackgroundTask' | 'taskOutput' | 'agentTranscript' | 'watchAgents' | 'unwatchAgents'>;

export interface BackgroundMock {
  conversations: BgMethods;
  dispose(): void;
}

/** How often the mock advances progress. */
const TICK_MS = 2_500;
/** The dev server whose output tail grows (taskOutput). */
const DEV_SERVER_ID = 'bdevsrv01';
/** Placeholder output the mock's shells print, a line per read; the dev server's keeps growing, ANSI colours and all. */
const DEV_SERVER_LINES = [
  '> harbor@0.0.0 dev', '> vite', '', '  \x1b[32m\x1b[1mVITE\x1b[22m v5.4.2\x1b[39m  ready in \x1b[1m312\x1b[22m ms', '',
  '  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:5173/\x1b[39m',
];
const DEPLOY_LINES = ['Waiting for the build…', 'Build 1182 queued', 'Build 1182 running'];
const PREVIEW_LINES = ['Serving dist/ on http://localhost:4173', '', '[killed]'];
const TOKEN_STEP = 1_200;
/** The verify workflow runs at most this many agents at once; each finishes after RUN_TICKS ticks and the next queued one starts. */
const MAX_RUNNING = 3;
const RUN_TICKS = 3;
/** Real main seeds only transcripts touched in the last 15 min (ARCHITECTURE §5.8e); the finished terminal workflow is older. */
const SEED_WINDOW_MS = 15 * MIN;

export function createBackgroundMock(ctx: MockContext): BackgroundMock {
  const { data } = ctx;
  const targetId = MOCK_MAIN_CONVERSATION_ID;
  const present = data.conversations.some((c) => c.id === targetId);
  const now0 = ctx.now();

  // ---- synthetic tasks ---------------------------------------------------------------------------------------------
  const sub = 'workflow-subagent';
  const wfAgents: WorkflowAgentView[] = [
    { index: 0, label: 'Draft the verification plan', phaseIndex: 0, phaseTitle: 'Plan', agentId: 'wfa-0', agentType: 'Explore', state: 'done', model: 'sonnet', tokens: 4_100, toolCalls: 6, durationMs: 42_000, cached: true, queuedAt: now0 - 70_000, startedAt: now0 - 69_000 },
    { index: 1, label: 'Update RoutineEditor', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-1', agentType: sub, state: 'done', model: 'opus', tokens: 9_800, toolCalls: 14, durationMs: 88_000, queuedAt: now0 - 68_000, startedAt: now0 - 66_000 },
    { index: 2, label: 'Add the repeat helper', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-2', agentType: sub, state: 'running', model: 'opus', isolation: 'worktree', tokens: 5_200, toolCalls: 7, lastToolName: 'Edit', lastToolSummary: 'Editing repeat.ts', queuedAt: now0 - 60_000, startedAt: now0 - 40_000, lastProgressAt: now0 - 6_000 },
    { index: 3, label: 'Wire the day picker', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-3', agentType: sub, state: 'queued', model: 'opus', queuedAt: now0 - 58_000 },
    { index: 4, label: 'Run the routine tests', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-4', agentType: sub, state: 'queued', model: 'sonnet', queuedAt: now0 - 50_000 },
    { index: 5, label: 'Typecheck the package', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-5', agentType: sub, state: 'queued', model: 'sonnet', queuedAt: now0 - 50_000 },
    { index: 6, label: 'Update the booking copy', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-6', agentType: sub, state: 'running', model: 'sonnet', tokens: 3_300, toolCalls: 4, lastToolName: 'Read', lastToolSummary: 'Reading BookingCopy.tsx', queuedAt: now0 - 56_000, startedAt: now0 - 30_000, lastProgressAt: now0 - 4_000 },
    // Running, but no transcript has been seen for it yet: the CLI's own progress prose is all there is (the prose screen).
    { index: 7, label: 'Check the calendar sync', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-7', agentType: sub, state: 'running', model: 'sonnet', tokens: 1_900, toolCalls: 2, lastToolName: 'Grep', lastToolSummary: 'Searching for syncCalendar in src/', queuedAt: now0 - 54_000, startedAt: now0 - 20_000, lastProgressAt: now0 - 8_000 },
    { index: 8, label: 'Review the release notes', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-8', agentType: sub, state: 'queued', model: 'sonnet', queuedAt: now0 - 42_000 },
    // A retry: the slot keeps its index (and so its card, colour and desk); the attempt counter says so.
    { index: 9, label: 'Re-run the sync tests', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-9', agentType: sub, state: 'running', model: 'sonnet', attempt: 2, tokens: 2_600, toolCalls: 3, lastToolName: 'Bash', lastToolSummary: 'Running npm test -- sync', queuedAt: now0 - 48_000, startedAt: now0 - 15_000, lastProgressAt: now0 - 3_000 },
    { index: 10, label: 'Typecheck the app', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-10', agentType: sub, state: 'error', model: 'sonnet', error: 'Typecheck failed', tokens: 2_100, toolCalls: 3, durationMs: 21_000, queuedAt: now0 - 46_000, startedAt: now0 - 44_000, lastProgressAt: now0 - 23_000 },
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
      title: 'Write migration tests', agentType: 'general-purpose', model: 'opus', effort: 'high', toolUseId: 'toolu_agent_2',
      spawnDepth: 1, startedAt: now0 - 30_000, lastActivity: 'Running npm test -- sync',
      usage: { tokens: 12_600, toolUses: 18 },
    },
    // A researcher on the web and in the code: its monitor shows every enrichment of §5.8f (a page picture, search results, a read's
    // lines, a search panel, a local address not loaded, a secrets file hidden).
    {
      id: 'agent-research-berths', kind: 'agent', status: 'running', background: true, source: 'live',
      title: 'Research berth pricing', agentType: 'researcher', model: 'sonnet', toolUseId: 'toolu_agent_6',
      spawnDepth: 1, startedAt: now0 - 20_000, lastActivity: 'Fetching docs.example.com/berths',
      usage: { tokens: 4_300, toolUses: 5 },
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
    {
      id: 'agent-berth-types', kind: 'agent', status: 'stopped', background: true, source: 'live',
      title: 'Tighten the berth types', agentType: 'general-purpose', model: 'sonnet', toolUseId: 'toolu_agent_4',
      spawnDepth: 1, startedAt: now0 - 9 * MIN, endedAt: now0 - 7 * MIN, usage: { tokens: 3_800, toolUses: 5 },
    },
    {
      id: 'agent-tide-sweep', kind: 'agent', status: 'ended', background: true, source: 'disk',
      title: 'Sweep the tide table importer', agentType: 'Explore', model: 'haiku',
      spawnDepth: 1, startedAt: now0 - 12 * MIN, endedAt: now0 - 10 * MIN, usage: { tokens: 2_400, toolUses: 6 },
    },
    // A terminal session's agent (read from disk, no Stop here: /tasks) that has written nothing for four minutes.
    {
      id: 'agent-dues-check', kind: 'agent', status: 'running', background: true, source: 'disk',
      title: 'Check the harbour dues report', agentType: 'Explore', model: 'haiku',
      spawnDepth: 1, startedAt: now0 - 6 * MIN, lastActivity: 'Reading src/reports/dues.ts', usage: { tokens: 1_700, toolUses: 2 },
    },
    {
      id: 'agent-failed-lint', kind: 'agent', status: 'failed', background: true, source: 'live',
      title: 'Lint the pontoon form', agentType: 'general-purpose', model: 'haiku', toolUseId: 'toolu_agent_5',
      spawnDepth: 2, parentTaskId: 'agent-migration-tests', startedAt: now0 - 5 * MIN, endedAt: now0 - 4 * MIN, error: 'Lint failed: 3 errors', usage: { tokens: 1_100, toolUses: 3 },
    },
    // Background tasks the Graph and Office do not draw (the List does). Background Bash: `local_bash`, `b` + 8 base36 (TF 5.8).
    // Started 26 minutes ago with no timeout of its own: Claude Code's 30-minute default leaves about 4 (the bar in `warning`, the notice).
    {
      id: DEV_SERVER_ID, kind: 'shell', wireType: 'local_bash', status: 'running', background: true, source: 'live',
      title: 'Start the dev server', toolUseId: 'toolu_shell_1', startedAt: now0 - 26 * MIN,
      lastActivity: 'Local: http://localhost:5173',
    },
    {
      id: 'bdeploy01', kind: 'monitor', wireType: 'local_bash', status: 'running', background: true, source: 'live',
      title: 'Watch the staging deploy', toolUseId: 'toolu_monitor_1', startedAt: now0 - 3 * MIN, lastActivity: 'Waiting for the build',
    },
    // Stopped by the CLI at its background time limit (2.1.292's 30-minute default): its row carries the reason line.
    {
      id: 'bpreview1', kind: 'shell', wireType: 'local_bash', status: 'stopped', background: true, source: 'live',
      title: 'Serve the preview build', toolUseId: 'toolu_shell_2', startedAt: now0 - 52 * MIN, endedAt: now0 - 22 * MIN,
      summary: 'Background command "Serve the preview build" was stopped after reaching its background time limit', stopReason: 'time_limit',
    },
    // A finished workflow from the terminal, older than the activity seed window: it feeds the scope picker.
    {
      id: 'wf-audit-fixtures', kind: 'workflow', status: 'completed', background: true, source: 'disk',
      title: 'Audit the fixtures', name: 'Audit the fixtures', model: 'sonnet',
      startedAt: now0 - 55 * MIN, endedAt: now0 - 41 * MIN, summary: 'Checked the booking fixtures against the schema.',
      usage: { tokens: 22_000 },
      workflow: {
        runId: 'wf_00000000-001', agentCount: 5,
        phases: [
          { index: 0, title: 'Collect' },
          { index: 1, title: 'Check', detail: 'One agent per fixture set' },
        ],
        agents: [
          { index: 0, label: 'List the fixture sets', phaseIndex: 0, phaseTitle: 'Collect', agentId: 'wfb-0', agentType: sub, state: 'done', model: 'haiku', tokens: 2_000, toolCalls: 4, durationMs: 31_000, startedAt: now0 - 54 * MIN },
          { index: 1, label: 'Check the berth fixtures', phaseIndex: 1, phaseTitle: 'Check', agentId: 'wfb-1', agentType: sub, state: 'done', model: 'sonnet', tokens: 5_200, toolCalls: 9, durationMs: 140_000, startedAt: now0 - 52 * MIN },
          { index: 2, label: 'Check the tide fixtures', phaseIndex: 1, phaseTitle: 'Check', agentId: 'wfb-2', agentType: sub, state: 'done', model: 'sonnet', tokens: 4_900, toolCalls: 8, durationMs: 132_000, startedAt: now0 - 52 * MIN },
          { index: 3, label: 'Check the dues fixtures', phaseIndex: 1, phaseTitle: 'Check', agentId: 'wfb-3', agentType: sub, state: 'done', model: 'sonnet', tokens: 4_400, toolCalls: 7, durationMs: 118_000, startedAt: now0 - 51 * MIN },
          // Settled by settleWorkflowAgents when the run finished: an error with no text reads "Didn't finish".
          { index: 4, label: 'Check the carer fixtures', phaseIndex: 1, phaseTitle: 'Check', agentId: 'wfb-4', agentType: sub, state: 'error', model: 'sonnet', tokens: 1_300, toolCalls: 2, startedAt: now0 - 51 * MIN, lastProgressAt: now0 - 49 * MIN },
        ],
      },
    },
  ];
  if (ctx.options.agents === 'crowd') tasks.push(crowdWorkflow(now0));

  const transcriptById = new Map<string, ChatItem[]>();
  const seedTranscript = (id: string, title: string, detail: string) => transcriptById.set(id, syntheticTranscript(now0, title, detail));
  seedTranscript('agent-explore-auth', 'Explore the availability sync module', 'availability sync');
  seedTranscript('agent-migration-tests', 'Write migration tests', 'the migration');
  seedTranscript('agent-spacing-audit', 'Audit the spacing tokens', 'spacing tokens');
  for (const t of tasks) if (t.kind === 'agent' && !transcriptById.has(t.id)) seedTranscript(t.id, t.title, 'the task');
  for (const t of tasks) for (const a of t.workflow?.agents ?? []) if (a.agentId && !transcriptById.has(a.agentId)) seedTranscript(a.agentId, a.label, 'the workflow step');

  const listFor = (id: string): BackgroundTask[] => (id === targetId && present ? tasks : []);
  /** taskOutput reads per shell, so the dev server's tail grows a line a read. */
  const outputReads = new Map<string, number>();

  const recount = () => {
    if (present) data.backgroundCounts.set(targetId, backgroundCounts(tasks));
  };
  recount(); // seed counts so the first summaries() call (mission / sidebar) already shows the indicator

  const emit = () => {
    recount();
    ctx.emit({ type: 'session.background', conversationId: targetId, tasks });
    ctx.emitSummaries();
  };

  // ---- live activity (watchAgents): the agents above, playing scripted transcripts through the shared reducer while watched --------
  const activityAgents = (): MockActivityAgent[] => {
    const out: MockActivityAgent[] = [];
    const recent = (t: BackgroundTask) => (t.endedAt ?? ctx.now()) >= ctx.now() - SEED_WINDOW_MS;
    for (const t of tasks) {
      if (!recent(t)) continue;
      if (t.kind === 'agent') {
        const script = t.id === 'agent-dues-check' ? 'stalled' : t.agentType === 'researcher' ? 'research' : t.agentType === 'Explore' ? 'explore' : 'tests';
        out.push({ agentId: t.id, running: t.status === 'running', script });
      }
      for (const a of t.workflow?.agents ?? []) {
        // Queued agents have no transcript yet, and wfa-7 is running on the CLI's prose alone (no transcript seen).
        if (!a.agentId || a.state === 'queued' || a.agentId === 'wfa-7') continue;
        out.push({
          agentId: a.agentId, running: a.state === 'running' && t.status === 'running', script: a.phaseIndex === 2 ? 'verify' : 'implement',
          ...(t.workflow?.runId ? { runId: t.workflow.runId } : {}),
        });
      }
    }
    return out;
  };
  const activity = createAgentActivityMock(ctx, { conversationId: targetId, present, agents: activityAgents });

  // ---- progress timer ----------------------------------------------------------------------------------------------
  let timer: ReturnType<typeof setInterval> | null = null;
  const isLive = (t: BackgroundTask) => t.status === 'running' || t.status === 'queued' || t.status === 'paused';
  let ticks = 0;
  /** Ticks each verify-workflow slot has been running. */
  const runTicks = new Map<number, number>();

  const tick = () => {
    ticks++;
    const now = ctx.now();
    // Grow the running sub-agents so they read as alive.
    for (const t of tasks) {
      if (t.kind === 'agent' && t.status === 'running' && t.source === 'live' && t.usage) {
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
    // Advance the workflow: each running agent finishes after RUN_TICKS ticks, queued ones start while fewer than MAX_RUNNING run,
    // and the run completes when nothing is running or queued.
    const wf = tasks.find((t) => t.id === 'wf-verify-release');
    if (wf?.workflow && wf.status === 'running') {
      const agents = wf.workflow.agents;
      for (const a of agents) {
        if (a.state !== 'running') continue;
        const n = (runTicks.get(a.index) ?? 0) + 1;
        runTicks.set(a.index, n);
        a.tokens = (a.tokens ?? 0) + TOKEN_STEP;
        a.toolCalls = (a.toolCalls ?? 0) + 1;
        a.lastProgressAt = now;
        if (n < RUN_TICKS) continue;
        a.state = 'done';
        a.durationMs = Math.max(30_000, now - (a.startedAt ?? now - 40_000));
        a.lastToolSummary = undefined;
      }
      let running = agents.filter((a) => a.state === 'running').length;
      for (const queued of agents) {
        if (running >= MAX_RUNNING) break;
        if (queued.state !== 'queued') continue;
        queued.state = 'running';
        queued.startedAt = now;
        queued.lastProgressAt = now;
        queued.lastToolName = 'Read';
        queued.lastToolSummary = `Reading ${queued.label.toLowerCase()}`;
        wf.lastActivity = `${queued.phaseTitle}: ${queued.label}`;
        running++;
      }
      if (!agents.some((a) => a.state === 'running' || a.state === 'queued')) {
        wf.status = 'completed';
        wf.endedAt = now;
        wf.summary = 'Verified: 7 tests pass; the app typecheck failed.';
        wf.lastActivity = undefined;
      }
    }
    emit();
    // Stop ticking once the scripted progression has settled (the workflow finished and the migration agent completed). One
    // sub-agent stays "running" so the pill / tab badge / mission indicator remain populated, but no interval keeps running.
    const wfRunning = tasks.some((t) => t.id === 'wf-verify-release' && isLive(t));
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
    taskOutput: (id, taskId) => {
      ctx.findConversation(id);
      // Only the main conversation "runs" a chat process here; a shell id is `b` + 8 base36, and only local_bash output is readable.
      if (id !== targetId || !present) return ctx.reply({ ok: false as const, reason: 'not-live' as const });
      const t = listFor(id).find((x) => x.id === taskId);
      if (!t || t.wireType !== 'local_bash') return ctx.reply({ ok: false as const, reason: 'unknown-task' as const });
      // A placeholder tail: the dev server prints one more request line per read, the others what they printed.
      const reads = (outputReads.get(taskId) ?? 0) + 1;
      outputReads.set(taskId, reads);
      const lines =
        taskId === DEV_SERVER_ID
          ? [...DEV_SERVER_LINES, ...Array.from({ length: reads }, (_, i) => `\x1b[36m[vite]\x1b[39m hmr update /src/App.tsx (x${i + 1})`)]
          : taskId === 'bdeploy01'
            ? DEPLOY_LINES.slice(0, Math.min(DEPLOY_LINES.length, reads))
            : PREVIEW_LINES;
      const output = `${lines.join('\n')}\n`;
      return ctx.reply({ ok: true as const, output, totalBytes: new TextEncoder().encode(output).length, truncated: false, at: ctx.now() });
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
    watchAgents: (id) => activity.watch(id),
    unwatchAgents: (id) => activity.unwatch(id),
  };

  return {
    conversations,
    dispose() {
      if (timer) clearInterval(timer);
      timer = null;
      activity.dispose();
    },
  };
}

/**
 * `?agents=crowd`: "Sweep the berth fixtures", 3 phases × 10 agents — the Agents views' stress case (DESIGN §6.1 "Agents view styles":
 * done stacks fold, "+N queued", compact cards, 30 timeline lanes). A static snapshot: it does not advance, so screenshots are stable.
 * Phase 1: 10 done (2 cached). Phase 2: 4 done, 4 running, 1 failed, 1 queued. Phase 3: 10 queued.
 */
function crowdWorkflow(now0: number): BackgroundTask {
  const sets = ['berth', 'tide', 'dues', 'pontoon', 'carer', 'booking', 'harbour', 'slip', 'mooring', 'crane'];
  const phases = [
    { index: 0, title: 'Collect', detail: 'One agent per fixture set' },
    { index: 1, title: 'Sweep' },
    { index: 2, title: 'Verify', detail: 'Tests per fixture set' },
  ];
  const agents: WorkflowAgentView[] = [];
  const add = (phase: number, i: number, a: Partial<WorkflowAgentView> & Pick<WorkflowAgentView, 'state'>) => {
    const index = phase * 10 + i;
    agents.push({
      index, label: `${['Collect', 'Sweep', 'Verify'][phase]} the ${sets[i]} fixtures`, phaseIndex: phase, phaseTitle: phases[phase]!.title,
      agentType: 'workflow-subagent', model: phase === 1 ? 'sonnet' : 'haiku', queuedAt: now0 - (9 - phase) * MIN, ...a,
    });
  };
  for (let i = 0; i < 10; i++) {
    add(0, i, {
      state: 'done', agentId: `crowd-0-${i}`, cached: i < 2, startedAt: now0 - 8 * MIN + i * 4_000, durationMs: 40_000 + i * 3_000,
      tokens: 1_500 + i * 200, toolCalls: 3 + (i % 4),
    });
  }
  for (let i = 0; i < 10; i++) {
    const startedAt = now0 - 5 * MIN + i * 12_000;
    if (i < 4) add(1, i, { state: 'done', agentId: `crowd-1-${i}`, startedAt, durationMs: 90_000 + i * 7_000, tokens: 6_000 + i * 900, toolCalls: 9 + i });
    else if (i < 8) add(1, i, { state: 'running', agentId: `crowd-1-${i}`, startedAt, lastProgressAt: now0 - 5_000, tokens: 3_000 + i * 400, toolCalls: 4 + i, lastToolName: 'Edit', lastToolSummary: `Editing ${sets[i]}.fixture.ts` });
    else if (i === 8) add(1, i, { state: 'error', agentId: `crowd-1-${i}`, startedAt, error: 'Schema mismatch in mooring.fixture.ts', durationMs: 50_000, tokens: 2_200, toolCalls: 5 });
    else add(1, i, { state: 'queued' });
  }
  for (let i = 0; i < 10; i++) add(2, i, { state: 'queued' });
  return {
    id: 'wf-crowd', kind: 'workflow', status: 'running', background: true, source: 'live',
    title: 'Sweep the berth fixtures', name: 'Sweep the berth fixtures', model: 'sonnet', toolUseId: 'toolu_workflow_crowd',
    startedAt: now0 - 9 * MIN, lastActivity: 'Sweep: Edit the fixtures', summary: 'Sweep every fixture set against the new berth schema.',
    workflow: { runId: 'wf_00000000-0cc', agentCount: agents.length, phases, agents },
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
