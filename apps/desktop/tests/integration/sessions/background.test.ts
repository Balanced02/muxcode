// SessionManager background work (sub-agents + dynamic workflows) against the fake CLI's `agents` scenario (AGENTS_SPEC §B/§D;
// research-agents §1–2). The scenario launches one background sub-agent and one workflow (real task_* / background_tasks_changed
// frames + synthetic on-disk journal/meta/snapshot), keeps them running after the main turn idles, and settles them on stop_task.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import { backgroundCounts, type BackgroundTask } from '@shared/transcript/background';
import { ClaudeProcess } from '../../../src/main/claude/ClaudeProcess';
import { setScenario } from '../../fixtures/home.mjs';
import { makeHarness, type Harness } from './harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});

afterEach(async () => {
  vi.restoreAllMocks();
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

// CLI 2.1.292 (TF 5.8) through the fake's `shells` scenario: an agent asking for high effort, its nested agent and shell, a main-thread
// dev server; per-turn init, runs, get_task_output and the background time limit.
describe('background work (shells scenario, CLI 2.1.292)', () => {
  /** Start the scenario; `stepMs` paces the fake's clock (a large one keeps every task running). */
  async function launchShells(env: Record<string, string> = {}, stepMs = 60_000) {
    Object.assign(H.extraEnv, { FAKE_CLAUDE_SHELL_STEP_MS: String(stepMs), ...env });
    setScenario(H.defaultProfile.dir, 'shells');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'start the dev server');
    const tasks = await H.waitFor(async () => {
      const t = await H.sm.backgroundTasks(conv.id);
      return t.length >= 4 ? t : undefined;
    }, 'the four background tasks');
    const agent = tasks.find((t) => t.title === 'Survey the berths')!;
    const nested = tasks.find((t) => t.title === 'Check the fees')!;
    const build = tasks.find((t) => t.title === 'Watch the build')!;
    const dev = tasks.find((t) => t.title === 'Start the dev server')!;
    return { conv, agent, nested, build, dev };
  }
  const find = async (convId: string, id: string) => (await H.sm.backgroundTasks(convId)).find((t) => t.id === id);

  it('carries the parent links and the effort the Agent call asked for', async () => {
    const { agent, nested, build, dev } = await launchShells();
    expect(agent).toMatchObject({ kind: 'agent', status: 'running', effort: 'high', agentType: 'researcher' });
    expect(agent.parentTaskId).toBeUndefined();
    expect(agent.toolUseId).toMatch(/^toolu_/);
    expect(nested).toMatchObject({ parentTaskId: agent.id, spawnDepth: 2 });
    expect(nested.effort).toBeUndefined(); // its call asked for none
    expect(build).toMatchObject({ kind: 'shell', wireType: 'local_bash', parentTaskId: agent.id });
    expect(dev).toMatchObject({ kind: 'shell', wireType: 'local_bash', status: 'running' });
    expect(dev.parentTaskId).toBeUndefined();
    expect(dev.taskRunId).toMatch(/^[0-9a-z]{9}-[0-9a-f]{8}$/);
  });

  it('a second turn keeps the background work running: system/init starts every turn, not a process', async () => {
    const { conv } = await launchShells();
    expect(running(await H.sm.backgroundTasks(conv.id))).toBe(4);
    await H.sendAndWait(conv.id, 'anything else?');
    const after = await H.sm.backgroundTasks(conv.id);
    expect(after.map((t) => t.status)).toEqual(['running', 'running', 'running', 'running']);
    await H.waitFor(() => H.sm.liveState(conv.id)?.backgroundTasks?.running === 4, 'four running on the session state');
    expect(bgEvents(conv.id).some((e) => e.tasks.some((t) => t.status === 'ended'))).toBe(false);
  });

  it("a process started again after a crash replaces the old one's list at its first turn: its first system/init reports a change, once", async () => {
    const { conv, dev } = await launchShells();
    process.kill(H.state(conv.id)!.pid!, 'SIGKILL');
    await H.waitFor(() => bgEvents(conv.id).at(-1)?.tasks.find((t) => t.id === dev.id)?.status === 'ended', "the crashed process's shell ended");
    setScenario(H.defaultProfile.dir, 'ok');
    await H.sendAndWait(conv.id, 'Are you back?');
    // The shell lived only in the old process (no disk record): the new process's list no longer has it. A plain turn sends no
    // background frame, so only its system/init can refresh the list.
    await H.waitFor(() => {
      const last = bgEvents(conv.id).at(-1);
      return last !== undefined && !last.tasks.some((t) => t.id === dev.id);
    }, "the old process's shell gone from the list");
  });

  it('a resumed sub-agent reads running again for its new run, then completed, keeping its first start and launching call', async () => {
    const { conv, agent } = await launchShells({}, 300);
    // Run 1 ends, its shell's end wakes it (run 2), run 2 ends.
    const woken = await H.waitFor(async () => {
      const a = await find(conv.id, agent.id);
      return a?.status === 'completed' && a.runs === 2 ? a : undefined;
    }, 'the researcher woken by its shell and done again');
    expect(woken.startedAt).toBe(agent.startedAt);
    expect(woken.toolUseId).toBe(agent.toolUseId);
    await H.sendAndWait(conv.id, 'resume the survey');
    const resumed = await H.waitFor(async () => {
      const a = await find(conv.id, agent.id);
      return a?.status === 'running' && a.runs === 3 ? a : undefined;
    }, 'the researcher running again');
    expect(resumed.runStartedAt).toBeGreaterThan(woken.runStartedAt!);
    expect(resumed.summary).toBeUndefined();
    await H.waitFor(async () => {
      const a = await find(conv.id, agent.id);
      return a?.status === 'completed' && a.summary === 'Checked the weekend rates' ? a : undefined;
    }, 'the resumed run done');
  });

  it('taskOutput reads the growing tail of a live shell, the closing line of an ended one, and a cut 8 KiB tail', async () => {
    const { conv, build, dev } = await launchShells({ FAKE_CLAUDE_SHELL_FLOOD: '20038' }, 150);
    const first = await H.waitFor(async () => {
      const r = await H.sm.taskOutput(conv.id, dev.id);
      return r.ok && r.totalBytes > 0 ? r : undefined;
    }, 'the dev server printing');
    if (!first.ok) throw new Error('unreachable');
    expect(first.truncated).toBe(true);
    expect(Buffer.byteLength(first.output)).toBe(8192);
    expect(first.totalBytes).toBeGreaterThan(20_038);
    const later = await H.waitFor(async () => {
      const r = await H.sm.taskOutput(conv.id, dev.id);
      return r.ok && r.totalBytes > first.totalBytes ? r : undefined;
    }, 'more output');
    expect(later.ok && later.output).toMatch(/\[vite\]/);
    await H.waitFor(async () => (await find(conv.id, build.id))?.status === 'completed', 'the build done');
    expect(await H.sm.taskOutput(conv.id, build.id)).toMatchObject({ ok: true, output: 'build ok\n\n[exited with code 0]\n', truncated: false });
  });

  it('taskOutput refuses what it cannot read: an agent, a non-shell id, an unannounced shell, no live process, a CLI without get_task_output', async () => {
    const { conv, agent, dev } = await launchShells();
    const asked = vi.spyOn(ClaudeProcess.prototype, 'request');
    const reads = () => asked.mock.calls.filter((c) => c[0] === 'get_task_output').length;
    expect(await H.sm.taskOutput(conv.id, agent.id)).toEqual({ ok: false, reason: 'unknown-task' });
    expect(await H.sm.taskOutput(conv.id, '../../etc/passwd')).toEqual({ ok: false, reason: 'unknown-task' });
    // Shell-shaped but never announced by this process (a row left from a previous one): the CLI would answer it with an empty output.
    expect(await H.sm.taskOutput(conv.id, 'bzzzzzzzz')).toEqual({ ok: false, reason: 'unknown-task' });
    expect(reads()).toBe(0); // all three answered without a round trip
    expect(await H.sm.taskOutput(conv.id, dev.id)).toMatchObject({ ok: true });
    expect(reads()).toBe(1);
    const idle = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(await H.sm.taskOutput(idle.id, dev.id)).toEqual({ ok: false, reason: 'not-live' });
    await H.sm.stop(conv.id);
    expect(await H.sm.taskOutput(conv.id, dev.id)).toEqual({ ok: false, reason: 'not-live' });

    // 2.1.284 answers "Unsupported control request subtype": unsupported, and not asked again on that process.
    H.extraEnv.FAKE_CLAUDE_FAIL = 'get_task_output';
    const old = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(old.id, 'start the dev server');
    const oldDev = await H.waitFor(async () => (await H.sm.backgroundTasks(old.id)).find((t) => t.title === 'Start the dev server'), 'the dev server');
    const before = reads();
    expect(await H.sm.taskOutput(old.id, oldDev.id)).toEqual({ ok: false, reason: 'unsupported' });
    expect(await H.sm.taskOutput(old.id, oldDev.id)).toEqual({ ok: false, reason: 'unsupported' });
    expect(reads() - before).toBe(1);
  });

  it('a shell stopped at its background time limit says so; MuxCode\'s own stop does not', async () => {
    const { conv, dev, build } = await launchShells({ FAKE_CLAUDE_BG_LIMIT_MS: '800' });
    const stopped = await H.waitFor(async () => {
      const t = await find(conv.id, dev.id);
      return t?.status === 'stopped' ? t : undefined;
    }, 'the dev server stopped at its time limit');
    expect(stopped.stopReason).toBe('time_limit');
    expect(stopped.summary).toBe('Background command "Start the dev server" was stopped after reaching its background time limit');
    const tail = await H.sm.taskOutput(conv.id, dev.id);
    expect(tail.ok && tail.output.endsWith('\n[killed]\n')).toBe(true);
    // The CLI then answers the notification in a turn of its own.
    await H.waitFor(
      () => H.items(conv.id).some((i) => i.kind === 'assistant_text' && i.text.startsWith('The dev server was stopped at its background time limit')),
      'the turn the CLI started itself',
    );

    await H.sm.stopBackgroundTask(conv.id, build.id);
    const own = await H.waitFor(async () => {
      const t = await find(conv.id, build.id);
      return t?.status === 'stopped' ? t : undefined;
    }, 'the build stopped from MuxCode');
    expect(own.stopReason).toBeUndefined();
    expect(own.summary).toBe('Background command "Watch the build" was stopped');
  });
});
