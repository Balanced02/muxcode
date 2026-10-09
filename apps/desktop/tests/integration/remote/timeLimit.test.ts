// The background time limit on a phone, over the real socket (docs/REMOTE.md §2.4, §7.1; DESIGN §6.17; TF 5.8): a phone parked on its
// Inbox — nothing focused, so no transcript and no `session.background` streams to it — still hears the heads-up and the stop, because
// they ride the session summary (`SessionSummary.backgroundLimit`) on the live lane, and main re-summarises at the soon edge. Its "Ask
// Claude to start it again" is one ordinary `conversations:send`: it reaches the CLI as the owner's message (origin human), queued while
// the CLI's own wake turn runs and never sent now. The fake CLI's `shells` scenario, its dev server's own timeout putting it 2.5 s from
// its soon edge, and the CLI stopping it at its limit. Placeholder data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { restartMessage } from '@shared/agents/backgroundLimit';
import type { MuxEvent } from '@shared/ipc';
import type { SessionBackgroundLimit } from '@shared/models';
import { ClaudeProcess } from '../../../src/main/claude/ClaudeProcess';
import { setScenario } from '../../fixtures/home.mjs';
import { seedProject, startHarness, waitFor, type RemoteHarness } from './harness';

let h: RemoteHarness;

afterEach(async () => {
  vi.restoreAllMocks();
  await h?.cleanup();
});

const MIN = 60_000;
const limitIn = (events: readonly MuxEvent[], id: string): SessionBackgroundLimit | undefined => {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'summaries.changed') return e.summaries.find((s) => s.conversation.id === id)?.backgroundLimit;
  }
  return undefined;
};

describe('the background time limit and a phone', () => {
  it("reaches a phone on its Inbox through summaries alone, and the phone's ask goes to the CLI as the owner's ordinary, queued message", async () => {
    h = await startHarness({
      // A turn that streams slowly enough for the ask to land inside the CLI's own wake turn.
      claudeEnv: { FAKE_CLAUDE_SHELL_STEP_MS: '60000', FAKE_CLAUDE_SHELL_TIMEOUT_MS: String(5 * MIN + 2_500), FAKE_CLAUDE_BG_LIMIT_MS: '4000', FAKE_CLAUDE_DELAY_MS: '100' },
    });
    await h.startRemote({ clock: 'real' });
    const { conversationId } = await seedProject(h);
    setScenario(`${h.home.home}/.claude`, 'shells');
    const { probe } = await h.pair();
    // The phone is on its Inbox: nothing focused.
    probe.subscribe({ focus: null });
    await h.api.conversations.send(conversationId, 'start the dev server');

    // The heads-up, about 5 min before the estimated stop, though nothing streams to this phone but summaries.
    const soon = await waitFor(() => (limitIn(probe.events, conversationId)?.state === 'soon' ? limitIn(probe.events, conversationId) : undefined), 'the heads-up on the phone', 20_000);
    expect(soon).toMatchObject({ name: { title: 'The dev server' }, command: 'npm run dev', timeoutMs: 5 * MIN + 2_500, fromCall: true });
    expect(probe.events.some((e) => e.type === 'session.background' || e.type === 'session.items')).toBe(false);

    // The CLI stops it at its limit, and wakes Claude in a turn of its own.
    const stopped = await waitFor(() => (limitIn(probe.events, conversationId)?.state === 'stopped' ? limitIn(probe.events, conversationId) : undefined), 'the stop on the phone', 20_000);
    expect(stopped).toMatchObject({ taskId: soon!.taskId, command: 'npm run dev' });

    // "Ask Claude to start it again": the phone sends the Mac's own message, with no options, while that wake turn runs.
    const sent = vi.spyOn(ClaudeProcess.prototype, 'trySend');
    const message = restartMessage(stopped!.name, stopped!.command);
    expect(message).toBe('Start the dev server again: run `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.');
    await probe.api.conversations.send(conversationId, message);

    // Queued at the Mac while the turn ran — an ordinary QueuedMessage, never folded into the running turn.
    await waitFor(() => h.events.some((e) => e.type === 'session.state' && e.state.conversationId === conversationId
      && (e.state.queuedMessages ?? []).some((m) => m.text === message && !m.interrupt)), 'the ask in the queue');
    // Then written when the turn ended: the owner's words (origin human), at the CLI's ordinary priority, never "now".
    const frame = await waitFor(() => sent.mock.calls.map((c) => c[0] as Record<string, unknown>)
      .find((f) => f?.type === 'user' && (f.message as { content?: unknown })?.content === message), 'the ask written to the CLI');
    expect(frame.priority).toBe('later');
    expect(frame.origin).toEqual({ kind: 'human' });

    // Claude starts it again with the 2-hour maximum: the stop leaves the phone's summary.
    await waitFor(() => {
      const last = [...probe.events].reverse().find((e) => e.type === 'summaries.changed');
      return last?.type === 'summaries.changed' && last.summaries.some((s) => s.conversation.id === conversationId && !s.backgroundLimit) ? true : undefined;
    }, 'the stop cleared on the phone', 20_000);
    const tasks = await h.api.conversations.backgroundTasks(conversationId);
    const again = tasks.find((t) => t.title === 'Start the dev server' && t.id !== stopped!.taskId && t.status === 'running');
    expect(again).toBeDefined();
    await h.api.conversations.stopBackgroundTask(conversationId, again!.id);
  });
});
