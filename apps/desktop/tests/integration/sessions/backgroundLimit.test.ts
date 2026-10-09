// The background time limit end to end against the fake CLI (DESIGN §6.1, @shared/agents/backgroundLimit; TF 5.8): the `shells`
// scenario's dev server, its own Bash `timeout` (FAKE_CLAUDE_SHELL_TIMEOUT_MS) putting it near its estimated stop, the CLI stopping it
// there (FAKE_CLAUDE_BG_LIMIT_MS), the notice's states read from what SessionManager publishes (session.background + the items), the
// restart message sent with the composer's ↵ path clearing the stop with a new command, and a command moved to the background by a
// person's send now (`bash` scenario) whose clock starts at the move.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LIMIT_SOON_MS, bashCallOf, indexBashCalls, limitEstimate, limitName, limitStatus, pickLimitNotice, restartMessage,
} from '@shared/agents/backgroundLimit';
import type { ChatItem } from '@shared/chat';
import { buildInbox } from '@shared/inbox/model';
import type { MuxEvent } from '@shared/ipc';
import type { SessionBackgroundLimit, SessionSummary } from '@shared/models';
import { bashOutput } from '@shared/transcript/tools';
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

const MIN = 60_000;
type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;

/** The scenario's first turn: a researcher, its nested agent and build shell, and the main thread's dev server. */
async function launchShells(env: Record<string, string>) {
  Object.assign(H.extraEnv, { FAKE_CLAUDE_SHELL_STEP_MS: '60000', ...env });
  setScenario(H.defaultProfile.dir, 'shells');
  const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
  await H.sendAndWait(conv.id, 'start the dev server');
  const dev = await H.waitFor(async () => (await H.sm.backgroundTasks(conv.id)).find((t) => t.title === 'Start the dev server'), 'the dev server');
  return { conv, dev };
}

describe('the background time limit (shells scenario, CLI 2.1.292)', () => {
  it("near its estimate, the notice says so from the call's own timeout; the CLI stops it; the restart message starts it again", async () => {
    // A 4-minute timeout of its own: within 5 minutes of its estimated stop from the start. The CLI stops it 1.5 s in.
    const { conv, dev } = await launchShells({ FAKE_CLAUDE_SHELL_TIMEOUT_MS: '240000', FAKE_CLAUDE_BG_LIMIT_MS: '1500' });
    const calls = () => indexBashCalls(H.items(conv.id));
    const devCall = bashCallOf(dev, calls())!;
    expect(devCall).toMatchObject({ command: 'npm run dev', description: 'Start the dev server', timeoutMs: 240_000, taskId: dev.id, moved: false });
    // Its Bash card shows the CLI's launch line (the "In background ›" link sits on it).
    const item = H.items(conv.id).find((i): i is ToolItem => i.kind === 'tool_use' && i.toolUseId === devCall.toolUseId)!;
    expect(bashOutput(item).text).toMatch(new RegExp(`^Command running in background with ID: ${dev.id}\\. Output is being written to: `));

    const now = Date.now();
    expect(limitEstimate(dev, devCall)).toMatchObject({ startAt: dev.startedAt, timeoutMs: 240_000, fromCall: true, moved: false });
    expect(limitStatus(dev, devCall, now)?.phase).toBe('soon');
    const soon = pickLimitNotice({ tasks: await H.sm.backgroundTasks(conv.id), calls: calls(), now });
    expect(soon).toMatchObject({ state: 'soon', task: { id: dev.id }, name: { title: 'The dev server' } });
    // The researcher's build shell is a background command too, but far from its 30-minute default: it adds nothing.
    const build = (await H.sm.backgroundTasks(conv.id)).find((t) => t.title === 'Watch the build')!;
    expect(limitStatus(build, bashCallOf(build, calls()), now)?.phase).toBe('counting');

    // The CLI stops it at its limit, then answers the notification in a turn of its own.
    const stopped = await H.waitFor(async () => {
      const t = (await H.sm.backgroundTasks(conv.id)).find((x) => x.id === dev.id);
      return t?.status === 'stopped' ? t : undefined;
    }, 'the dev server stopped at its time limit');
    expect(stopped.stopReason).toBe('time_limit');
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && H.items(conv.id).some((i) => i.kind === 'assistant_text' && i.text.startsWith('The dev server was stopped')), 'the woken turn done');
    const notice = pickLimitNotice({ tasks: await H.sm.backgroundTasks(conv.id), calls: calls(), now: Date.now() });
    expect(notice).toMatchObject({ state: 'stopped', task: { id: dev.id }, call: { command: 'npm run dev' } });
    expect(limitStatus(stopped, devCall, Date.now())).toEqual({ phase: 'stopped', leftMs: 0, fraction: 1 });

    // "Ask Claude to start it again": one ordinary message (↵: no send-now priority).
    const sent = vi.spyOn(ClaudeProcess.prototype, 'trySend');
    const message = restartMessage(limitName(stopped, devCall), devCall.command);
    expect(message).toBe('Start the dev server again: run `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.');
    await H.sendAndWait(conv.id, message);
    const frame = sent.mock.calls.map((c) => c[0] as Record<string, unknown>).find((f) => f?.type === 'user')!;
    expect(frame).toMatchObject({ message: { content: message } });
    expect(frame.priority).not.toBe('now');
    const again = await H.waitFor(async () => (await H.sm.backgroundTasks(conv.id)).find((t) => t.title === 'Start the dev server' && t.id !== dev.id), 'the new dev server');
    const againCall = bashCallOf(again, calls())!;
    expect(againCall).toMatchObject({ command: 'npm run dev', timeoutMs: 7_200_000 });
    // The stop is cleared by the new command, whose own estimate is two hours away: no notice.
    expect(pickLimitNotice({ tasks: await H.sm.backgroundTasks(conv.id), calls: calls(), now: Date.now() })).toBeUndefined();
    expect(limitStatus(again, againCall, Date.now())).toMatchObject({ phase: 'counting', estimate: { timeoutMs: 7_200_000, fromCall: true } });
    await H.sm.stopBackgroundTask(conv.id, again.id);
  });

  it("MuxCode's own Stop is not the time limit: no stopped notice", async () => {
    const { conv, dev } = await launchShells({});
    await H.sm.stopBackgroundTask(conv.id, dev.id);
    await H.waitFor(async () => (await H.sm.backgroundTasks(conv.id)).find((t) => t.id === dev.id)?.status === 'stopped', 'stopped from MuxCode');
    const tasks = await H.sm.backgroundTasks(conv.id);
    expect(pickLimitNotice({ tasks, calls: indexBashCalls(H.items(conv.id)), now: Date.now() + 40 * MIN })).toBeUndefined();
  });
});

describe('a command moved to the background (bash scenario, send now)', () => {
  it("starts its clock at the move, with Claude Code's default", async () => {
    H.extraEnv.FAKE_CLAUDE_BASH_MS = '20000';
    setScenario(H.defaultProfile.dir, 'bash');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Import the berths');
    const fg = await H.waitFor(async () => (await H.sm.backgroundTasks(conv.id)).find((t) => t.wireType === 'local_bash'), 'the foreground command');
    expect(fg.background).toBe(false);
    expect(limitEstimate(fg)).toBeUndefined();   // the turn's own command: not a background one yet
    await new Promise((r) => setTimeout(r, 30));
    setScenario(H.defaultProfile.dir, null);
    await H.sm.send(conv.id, 'Check the fees meanwhile', { interrupt: true });   // ⌘↵: it moves to the background
    const moved = await H.waitFor(async () => {
      const t = (await H.sm.backgroundTasks(conv.id)).find((x) => x.id === fg.id);
      return t?.background && t.backgroundedAt !== undefined ? t : undefined;
    }, 'the command moved to the background');
    expect(moved.backgroundedAt!).toBeGreaterThan(moved.startedAt!);
    // The "moved to the background" result follows the task_updated that moved it.
    const call = await H.waitFor(() => {
      const c = bashCallOf(moved, indexBashCalls(H.items(conv.id)));
      return c?.moved ? c : undefined;
    }, 'the call read as moved');
    expect(limitEstimate(moved, call)).toMatchObject({ startAt: moved.backgroundedAt, timeoutMs: 30 * MIN, moved: true, fromCall: false });
    await H.sm.stopBackgroundTask(conv.id, moved.id);
  });
});

describe("the summary's time limit (SessionSummary.backgroundLimit, for the phone's Inbox)", () => {
  const limitIn = (e: MuxEvent, id: string): SessionBackgroundLimit | undefined =>
    e.type === 'summaries.changed' ? e.summaries.find((x) => x.conversation.id === id)?.backgroundLimit : undefined;

  it('main re-summarises at the soon edge, with nothing else happening; the stop follows; Claude starting it again clears it', async () => {
    // Its own timeout puts the dev server 2.5 s from its soon edge; the CLI stops it 5 s after the launch turn.
    const { conv, dev } = await launchShells({ FAKE_CLAUDE_SHELL_TIMEOUT_MS: String(5 * MIN + 2_500), FAKE_CLAUDE_BG_LIMIT_MS: '5000' });
    const seen: { at: number; limit?: SessionBackgroundLimit }[] = [];
    H.sm.on('event', (e: MuxEvent) => {
      if (e.type === 'summaries.changed') seen.push({ at: Date.now(), ...(limitIn(e, conv.id) ? { limit: limitIn(e, conv.id)! } : {}) });
    });
    const stopAt = dev.startedAt! + 5 * MIN + 2_500;
    // Counting, 5 min and 2.5 s from its estimate: no field yet.
    expect((await H.sm.summaries()).find((x) => x.conversation.id === conv.id)?.backgroundLimit).toBeUndefined();

    const soonAt = await H.waitFor(() => seen.find((x) => x.limit?.state === 'soon'), 'the heads-up in a summary', 10_000);
    expect(soonAt.limit).toEqual({
      state: 'soon', taskId: dev.id, name: { title: 'The dev server', phrase: 'the dev server', mono: false }, command: 'npm run dev',
      stopAt, startAt: dev.startedAt, timeoutMs: 5 * MIN + 2_500, fromCall: true, moved: false, at: stopAt - LIMIT_SOON_MS,
    });
    // It came at the edge — not before it, and not long after: the timer, since nothing else in the session moved.
    expect(soonAt.at).toBeGreaterThanOrEqual(stopAt - LIMIT_SOON_MS);
    expect(soonAt.at - (stopAt - LIMIT_SOON_MS)).toBeLessThan(1_500);
    expect(seen.filter((x) => x.at < stopAt - LIMIT_SOON_MS).every((x) => x.limit === undefined)).toBe(true);

    const stopped = await H.waitFor(() => seen.find((x) => x.limit?.state === 'stopped'), 'the stop in a summary', 15_000);
    const stoppedTask = (await H.sm.backgroundTasks(conv.id)).find((t) => t.id === dev.id)!;
    expect(stopped.limit).toEqual({ state: 'stopped', taskId: dev.id, name: { title: 'The dev server', phrase: 'the dev server', mono: false }, command: 'npm run dev', at: stoppedTask.endedAt });

    // Mission Control on the Mac shows no time-limit card (the owner's B + C: its input's timeLimitCards is off, inboxLayout's
    // MISSION_TIME_LIMIT_CARDS; journey 29 checks the window); the phone's deck does, from the same summaries.
    const summaries: SessionSummary[] = await H.sm.summaries();
    const base = { summaries, liveOverrides: {}, usage: {}, accounts: H.accounts, dismissedErrors: new Set<string>(), now: Date.now() };
    const mac = buildInbox({ ...base, timeLimitCards: false });
    expect(mac.flat.some((i) => i.kind === 'timeLimit')).toBe(false);
    expect(mac.byId.get(conv.id)?.kind).not.toBe('timeLimit');
    expect(buildInbox({ ...base, timeLimitCards: true }).byId.get(conv.id)).toMatchObject({ section: 'needs', kind: 'timeLimit', timeLimit: { state: 'stopped', taskId: dev.id } });

    // Claude starts the same command again (the restart message): the stop clears from the summary, and the new command's own edge is
    // ahead of it (2 h), so the next summary carries nothing.
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle', 'the woken turn done');
    await H.sendAndWait(conv.id, restartMessage(stopped.limit!.name, stopped.limit!.command));
    const again = await H.waitFor(async () => (await H.sm.backgroundTasks(conv.id)).find((t) => t.title === 'Start the dev server' && t.id !== dev.id), 'the new dev server');
    await H.waitFor(async () => (await H.sm.summaries()).find((x) => x.conversation.id === conv.id)?.backgroundLimit === undefined, 'the stop cleared');
    await H.sm.stopBackgroundTask(conv.id, again.id);
    // Disposing the manager takes the time-limit timer with it.
    await H.sm.dispose();
    expect(H.sm.activeTimerCount()).toBe(0);
  });

  it('a stopped command handed to a terminal on the Mac leaves the summary while that terminal lives, so a phone does not offer to start it again', async () => {
    const { conv, dev } = await launchShells({ FAKE_CLAUDE_BG_LIMIT_MS: '1500' });
    const limitOf = async () => (await H.sm.summaries()).find((x) => x.conversation.id === conv.id)?.backgroundLimit;
    await H.waitFor(async () => (await limitOf())?.state === 'stopped', 'the stop in a summary');
    const seen: MuxEvent[] = [];
    H.sm.on('event', (e: MuxEvent) => {
      if (e.type === 'summaries.changed') seen.push(e);
    });
    // Not a background command of this session: nothing changes.
    H.sm.noteLimitHandoff(conv.id, 'b-not-a-task', 'pty-1');
    H.sm.noteLimitHandoff('conv-unknown', dev.id, 'pty-1');
    expect(await limitOf()).toMatchObject({ state: 'stopped', taskId: dev.id });
    // "Run it in a terminal" typed it into a new shell (terminal.open limitTaskId): the next summary goes out without it.
    H.sm.noteLimitHandoff(conv.id, dev.id, 'pty-1');
    await H.waitFor(() => seen.some((e) => limitIn(e, conv.id) === undefined), 'a summary without the stop');
    expect(await limitOf()).toBeUndefined();
    // Another terminal going changes nothing; that one closing — before its ↵, or after, which took the command down with it — brings
    // the stop back, as the Mac's notice does.
    H.sm.endLimitHandoffs('pty-2');
    expect(await limitOf()).toBeUndefined();
    seen.length = 0;
    H.sm.endLimitHandoffs('pty-1');
    await H.waitFor(() => seen.some((e) => limitIn(e, conv.id)?.state === 'stopped'), 'the stop back in a summary');
  });

  it('a session with no background command carries no field, and arms no timer', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'hello');
    const summary = (await H.sm.summaries()).find((x) => x.conversation.id === conv.id)!;
    expect('backgroundLimit' in summary).toBe(false);
    expect(H.sm.activeTimerCount()).toBeLessThanOrEqual(1);   // at most the debounced summaries
  });
});
