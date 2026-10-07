// Computer control's Stop never starts what the owner queued (ARCHITECTURE §5.8 message queue, §5.21 Stop), through the real service
// graph (services.ts wires ComputerService's interrupt to SessionManager) with the fake CLI and the fake helper. A session that has used
// the computer is stopped mid-turn with a message queued: the interrupted turn ends and no new turn starts — in bypass mode or with a
// standing rule, that turn would ask for the Mac again and be granted with no card, the agent back on the Mac a second after the
// emergency stop. The queue stays until the owner sends again. The Mac's Stop and a phone's are the same Stop. Placeholder data only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { computerPolicyDocument } from '@shared/computer';
import { setScenario } from '../../fixtures/home.mjs';
import { seedProject, startHarness, waitFor, type RemoteHarness } from '../remote/harness';
import { ComputerHarness, FAST } from './harness';

let h: RemoteHarness;
let ch: ComputerHarness;

beforeEach(async () => {
  ch = new ComputerHarness({ tcc: { screenRecording: 'granted', accessibility: 'denied' }, policy: computerPolicyDocument() });
  h = await startHarness({ computer: { selection: () => ch.target, timing: FAST }, claudeEnv: { FAKE_CLAUDE_SLOW_MS: '20000' } });
});
afterEach(async () => {
  await h?.cleanup();
  await ch.cleanup();
});

const lastState = (id: string) => {
  const e = [...h.events].reverse().find((x) => x.type === 'session.state' && x.state.conversationId === id);
  return e?.type === 'session.state' ? e.state : undefined;
};

async function userTexts(id: string): Promise<string[]> {
  const opened = await h.api.conversations.open(id);
  return opened.items.filter((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user').map((i) => i.text);
}

async function turnResults(id: string): Promise<number> {
  return (await h.api.conversations.open(id)).items.filter((i) => i.kind === 'turn_result').length;
}

describe("computer control's Stop and the message queue", () => {
  it('a Stop (the Mac\'s, then a phone\'s) ends the turn without sending what was queued; the next send takes it along', async () => {
    await h.startRemote({ clock: 'real' });
    await h.services.updateSettings({ computerControl: true, computerSetupDone: true });
    const { conversationId } = await seedProject(h);
    await h.api.conversations.setComputer(conversationId, true);
    const profile = `${h.home.home}/.claude`;

    // The session has used the computer (it asked to see an app; the owner said no): computer control knows it, so a Stop reaches it.
    setScenario(profile, 'computer');
    await h.api.conversations.send(conversationId, 'Look at the report');
    const card = await waitFor(() => lastState(conversationId)?.pendingPermissions.find((p) => p.computer), 'the card');
    await h.api.conversations.respondPermission(conversationId, card.requestId, { behavior: 'deny', message: 'Not now' });
    await waitFor(() => lastState(conversationId)?.phase === 'idle', 'the first turn to end');

    // A long turn, and a message queued behind it.
    setScenario(profile, 'slow');
    await h.api.conversations.send(conversationId, 'Tidy the berth list');
    await waitFor(() => lastState(conversationId)?.phase === 'running', 'the slow turn');
    setScenario(profile, null);   // what the queue sends later runs as a normal turn
    await h.api.conversations.send(conversationId, 'Then tidy the Desktop too');
    expect(lastState(conversationId)?.queuedMessages?.map((m) => m.text)).toEqual(['Then tidy the Desktop too']);

    // The owner's Stop (Esc twice, the pill, the menu-bar item: all ComputerService.stop).
    await h.api.computer.stop(conversationId);
    await waitFor(() => lastState(conversationId)?.phase === 'idle', 'the interrupted turn to end');
    await new Promise((r) => setTimeout(r, 400));
    expect(lastState(conversationId)?.phase).toBe('idle');
    expect(await userTexts(conversationId)).toEqual(['Look at the report', 'Tidy the berth list']);   // no new turn
    expect(lastState(conversationId)?.queuedMessages?.map((m) => m.text)).toEqual(['Then tidy the Desktop too']);

    // The owner's next send takes what was held along, in order.
    await h.api.conversations.send(conversationId, 'Now carry on');
    await expect.poll(() => userTexts(conversationId), { timeout: 15_000 })
      .toEqual(['Look at the report', 'Tidy the berth list', 'Then tidy the Desktop too', 'Now carry on']);
    await waitFor(() => lastState(conversationId)?.phase === 'idle' && !lastState(conversationId)?.queuedMessages, 'the sent turn');

    // A phone's computer Stop is the same Stop.
    const { probe } = await h.pair();   // a phone's Stop needs no capability (REMOTE.md §3)
    setScenario(profile, 'slow');
    const before = await turnResults(conversationId);
    await h.api.conversations.send(conversationId, 'Walk the quay again');
    await waitFor(() => lastState(conversationId)?.phase === 'running', 'the second slow turn');
    setScenario(profile, null);
    await h.api.conversations.send(conversationId, 'And the crane schedule');
    await probe.api.computer.stop(conversationId);
    await expect.poll(() => turnResults(conversationId), { timeout: 15_000 }).toBe(before + 1);
    await new Promise((r) => setTimeout(r, 400));
    expect((await userTexts(conversationId)).at(-1)).toBe('Walk the quay again');
    expect(lastState(conversationId)?.queuedMessages?.map((m) => m.text)).toEqual(['And the crane schedule']);
  });

  it("a Stop also stops the session's background agents and workflows, and interrupts only a turn that runs (TF 5.8)", async () => {
    await h.services.updateSettings({ computerControl: true, computerSetupDone: true });
    const { conversationId } = await seedProject(h);
    await h.api.conversations.setComputer(conversationId, true);
    const profile = `${h.home.home}/.claude`;
    setScenario(profile, 'computer');
    await h.api.conversations.send(conversationId, 'Look at the report');
    const card = await waitFor(() => lastState(conversationId)?.pendingPermissions.find((p) => p.computer), 'the card');
    await h.api.conversations.respondPermission(conversationId, card.requestId, { behavior: 'deny', message: 'Not now' });
    await waitFor(() => lastState(conversationId)?.phase === 'idle', 'the first turn to end');

    // The session launches a background agent and a workflow; its turn ends, they run on. An interrupt would no longer end them
    // (perTaskStopAffordance), and either could ask for the Mac again.
    setScenario(profile, 'agents');
    await h.api.conversations.send(conversationId, 'Run the checks');
    const count = async (status: string) => (await h.api.conversations.backgroundTasks(conversationId)).filter((t) => t.status === status).length;
    await expect.poll(() => turnResults(conversationId), { timeout: 15_000 }).toBe(2);
    await expect.poll(() => count('running'), { timeout: 15_000 }).toBe(2);
    await waitFor(() => lastState(conversationId)?.phase === 'idle', 'the turn over');

    await h.api.computer.stop(conversationId);
    await expect.poll(() => count('stopped'), { timeout: 15_000 }).toBe(2);
    expect(await turnResults(conversationId)).toBe(2);   // no turn ran, so none was interrupted
    expect(lastState(conversationId)?.phase).toBe('idle');
  });
});
