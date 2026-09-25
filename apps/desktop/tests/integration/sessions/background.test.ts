// SessionManager background work (sub-agents + dynamic workflows) against the fake CLI's `agents` scenario (AGENTS_SPEC §B/§D;
// research-agents §1–2). The scenario launches one background sub-agent and one workflow (real task_* / background_tasks_changed
// frames + synthetic on-disk journal/meta/snapshot), keeps them running after the main turn idles, and settles them on stop_task.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import { backgroundCounts, type BackgroundTask } from '@shared/transcript/background';
import { setScenario } from '../../fixtures/home.mjs';
import { makeHarness, type Harness } from './harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});

afterEach(async () => {
  await H.cleanup();
});

const running = (tasks: readonly BackgroundTask[]) => backgroundCounts(tasks).running;
const bgEvents = (id: string) =>
  H.events.filter((e): e is Extract<MuxEvent, { type: 'session.background' }> => e.type === 'session.background' && e.conversationId === id);
const statusOf = async (id: string) => (await H.sm.summaries()).find((s) => s.conversation.id === id)?.status;

/** Launch the `agents` scenario and wait until both background tasks (a workflow + a sub-agent) are running and counted on the state. */
async function launch(prompt = 'run the checks') {
  setScenario(H.defaultProfile.dir, 'agents');
  const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
  const state = await H.sendAndWait(conv.id, prompt);
  const tasks = await H.waitFor(async () => {
    const t = await H.sm.backgroundTasks(conv.id);
    // Wait for the live counts to reach the session state too (summaries()/mission status read live.state.backgroundTasks,
    // maintained by the throttled session.background emit).
    return running(t) === 2 && H.sm.liveState(conv.id)?.backgroundTasks?.running === 2 ? t : undefined;
  }, 'two running background tasks counted on the session state');
  return { conv, state, tasks };
}

describe('background work (agents scenario)', () => {
  it('surfaces the live workflow + sub-agent, emits session.background, and drops no prompt/script text', async () => {
    const { conv, state, tasks } = await launch();
    expect(state.phase).toBe('idle'); // the MAIN turn finished, yet two tasks keep running in the background

    const workflow = tasks.find((t) => t.kind === 'workflow');
    const agent = tasks.find((t) => t.kind === 'agent');
    expect(workflow).toBeTruthy();
    expect(agent).toBeTruthy();
    expect(workflow!.name).toBe('Verify');
    expect(workflow!.status).toBe('running');
    expect(workflow!.source).toBe('live');
    expect(workflow!.workflow?.phases.map((p) => p.title)).toEqual(['Plan', 'Implement', 'Verify']);
    expect(workflow!.workflow?.agents.map((a) => a.state)).toEqual(['done', 'running', 'queued']);
    expect(agent!.agentType).toBe('reviewer');
    expect(agent!.model).toBe('claude-sonnet-4-6'); // no task_* frame carries it; the agent's disk meta does (applyDiskAgentMeta)
    expect(agent!.status).toBe('running');
    expect(agent!.background).toBe(true);

    // The raw prompt (agent) and script source (workflow) must never be stored anywhere on a task.
    expect(JSON.stringify(tasks)).not.toContain('MUST NOT BE STORED');

    // Live counts land on the session state, and a session.background event carried them.
    await H.waitFor(() => {
      const c = H.sm.liveState(conv.id)?.backgroundTasks;
      return c && c.running === 2 && c.total === 2 ? c : undefined;
    }, 'live background counts on the session state');
    const evt = await H.waitFor(() => bgEvents(conv.id).find((e) => running(e.tasks) === 2), 'a session.background event with 2 running');
    expect(evt.tasks.some((t) => t.kind === 'workflow')).toBe(true);
    expect(evt.tasks.some((t) => t.kind === 'agent')).toBe(true);
  });

  it('keeps the session `running` while a background task runs even though the main turn is idle', async () => {
    const { conv } = await launch();
    expect(H.sm.liveState(conv.id)?.phase).toBe('idle');
    // MISSION-STATUS rule (§B): any running background task ⇒ running, never review/idle.
    expect(await statusOf(conv.id)).toBe('running');
  });

  it('stops a background task on request, then flips back to idle once none run', async () => {
    const { conv, tasks } = await launch();
    const agent = tasks.find((t) => t.kind === 'agent')!;
    const workflow = tasks.find((t) => t.kind === 'workflow')!;

    await H.sm.stopBackgroundTask(conv.id, agent.id);
    await H.waitFor(async () => {
      const t = await H.sm.backgroundTasks(conv.id);
      const a = t.find((x) => x.id === agent.id);
      return a?.status === 'stopped' && running(t) === 1 ? true : undefined;
    }, 'the agent stopped and one task still running');
    expect(await statusOf(conv.id)).toBe('running'); // the workflow still runs

    await H.sm.stopBackgroundTask(conv.id, workflow.id);
    await H.waitFor(async () => (running(await H.sm.backgroundTasks(conv.id)) === 0 ? true : undefined), 'no task running');
    // Nothing running and no uncommitted edits ⇒ the session is idle again (§B: review only once all background work has finished).
    await H.waitFor(async () => ((await statusOf(conv.id)) === 'idle' ? true : undefined), 'the session back to idle');
    expect(H.sm.liveState(conv.id)?.backgroundTasks?.running).toBe(0);
  });

  it('rejects stopBackgroundTask for a session with no live process', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await expect(H.sm.stopBackgroundTask(conv.id, 'a0000000000000000')).rejects.toThrow(/running chat session/i);
  });

  it('a pending permission still outranks running background tasks (awaiting wins)', async () => {
    setScenario(H.defaultProfile.dir, 'agents');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'permission needed to run the checks');
    const st = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s && s.pendingPermissions.length > 0 ? s : undefined;
    }, 'a pending permission');
    // The background tasks are running…
    expect(running(await H.sm.backgroundTasks(conv.id))).toBe(2);
    // …but `awaiting` wins over the running-background rule.
    expect(await statusOf(conv.id)).toBe('awaiting');
    await H.sm.respondPermission(conv.id, st.pendingPermissions[0]!.requestId, { behavior: 'deny' });
  });

  it('agentTranscript returns a sub-agent transcript read-only, capped to the limit', async () => {
    const { conv, tasks } = await launch();
    const agent = tasks.find((t) => t.kind === 'agent')!;

    const items = await H.sm.agentTranscript(conv.id, { agentId: agent.id });
    expect(items.length).toBeGreaterThan(0);
    expect(items.some((i) => i.kind === 'user')).toBe(true);
    expect(items.some((i) => i.kind === 'assistant_text')).toBe(true);

    // `limit` caps how many records come back; an unknown agent yields [].
    expect(await H.sm.agentTranscript(conv.id, { agentId: agent.id, limit: 1 })).toHaveLength(1);
    expect(await H.sm.agentTranscript(conv.id, { agentId: 'a0000000000000000' })).toEqual([]);

    // Path traversal is rejected: a crafted agentId/runId must not escape the session dir to read another profile's transcript.
    for (const bad of ['../../../../etc/passwd', '..%2f..', 'a/../../secret', '..']) {
      expect(await H.sm.agentTranscript(conv.id, { agentId: bad })).toEqual([]);
      expect(await H.sm.agentTranscript(conv.id, { agentId: agent.id, runId: bad })).toEqual([]);
    }
  });

  it('reads background work from disk only when MuxCode holds no live process (terminal/external view)', async () => {
    const { conv, tasks } = await launch();
    // Stop both tasks: the workflow writes its run snapshot (killed), the sub-agent gets a stoppedByUser marker in its meta.
    await H.sm.stopBackgroundTask(conv.id, tasks.find((t) => t.kind === 'agent')!.id);
    await H.sm.stopBackgroundTask(conv.id, tasks.find((t) => t.kind === 'workflow')!.id);
    await H.waitFor(async () => (running(await H.sm.backgroundTasks(conv.id)) === 0 ? true : undefined), 'no task running');

    await H.sm.stop(conv.id); // the CLI process exits
    await H.restart(); // a fresh manager with no live sessions: backgroundTasks now reads from disk with parent liveness from findLiveHolders

    const disk = await H.sm.backgroundTasks(conv.id);
    expect(disk.every((t) => t.source === 'disk')).toBe(true);
    const wf = disk.find((t) => t.kind === 'workflow');
    expect(wf).toBeTruthy();
    expect(wf!.status).toBe('stopped'); // from the run snapshot (killed ⇒ stopped)
    const agent = disk.find((t) => t.kind === 'agent');
    expect(agent?.status).toBe('stopped'); // from the stoppedByUser meta marker
    expect(running(disk)).toBe(0); // the parent process is gone: nothing runs
  });
});
