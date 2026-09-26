// Computer control and a paired phone, over the real socket (ARCHITECTURE §5.21, REMOTE.md §2.4, §3): a picture of the Mac never
// reaches the phone — not in a page, not in a live update, not as a blob ref; a phone may stop computer control, take an app back,
// turn it off for a session and deny a card, at no capability; it can neither allow one (Phase B: not even viewing) nor turn computer
// control on, nor reach its setup.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computerPolicyDocument } from '@shared/computer';
import type { ChatItem } from '@shared/chat';
import { isRemoteError, type RemoteError } from '@protocol/frames';
import { COMPUTER_GRANT_AT_MAC_MESSAGE, COMPUTER_ON_AT_MAC_MESSAGE } from '@protocol/guards';
import { ComputerHarness, FAST } from '../computer/harness';
import { seedProject, startHarness, waitFor, type RemoteHarness } from './harness';

let h: RemoteHarness;
let ch: ComputerHarness;

beforeEach(async () => {
  ch = new ComputerHarness({ tcc: { screenRecording: 'granted', accessibility: 'denied' }, policy: computerPolicyDocument() });
  h = await startHarness({ computer: { selection: () => ch.target, timing: FAST } });
});
afterEach(async () => {
  await h?.cleanup();
  await ch.cleanup();
});

async function refused(call: Promise<unknown>): Promise<RemoteError> {
  try {
    await call;
  } catch (e) {
    if (isRemoteError(e)) return e;
    throw e;
  }
  throw new Error('the call resolved instead of being refused');
}

const lastState = (id: string) => [...h.events].reverse().find((e) => e.type === 'session.state' && e.state.conversationId === id);

describe('computer control and a phone', () => {
  it('no picture of the Mac reaches the phone; the phone can deny, stop and switch off, and cannot allow or switch on', async () => {
    await h.startRemote({ clock: 'real' });
    await h.services.updateSettings({ computerControl: true, computerSetupDone: true });
    const { conversationId } = await seedProject(h);
    await h.api.conversations.setComputer(conversationId, true);
    const { probe, deviceId } = await h.pair();
    await h.arm(deviceId, { write: true, shell: true, bypass: true, rules: true });

    // The phone can see the card (no pixels) and deny it, but never allow it.
    const scenarioDir = h.home.home;
    const { setScenario } = await import('../../fixtures/home.mjs');
    setScenario(`${scenarioDir}/.claude`, 'computer');
    await h.api.conversations.send(conversationId, 'Look at the report');
    const card = await waitFor(() => {
      const e = lastState(conversationId);
      return e?.type === 'session.state' ? e.state.pendingPermissions.find((p) => p.computer) : undefined;
    }, 'the card');
    const allowSee = await refused(probe.api.conversations.respondPermission(conversationId, card.requestId,
      { behavior: 'allow', updatedPermissions: [(card.suggestions as unknown[])[0]] }));
    expect([allowSee.code, allowSee.message]).toEqual(['REMOTE_DENIED', COMPUTER_GRANT_AT_MAC_MESSAGE]);
    await probe.api.conversations.respondPermission(conversationId, card.requestId, { behavior: 'deny', message: 'Not from here' });
    await waitFor(() => {
      const e = lastState(conversationId);
      return e?.type === 'session.state' && e.state.phase === 'idle' ? true : undefined;
    }, 'the turn to end');

    // The window allows it the second time: a real screenshot lands in the transcript.
    await h.api.conversations.send(conversationId, 'Look again');
    const second = await waitFor(() => {
      const e = lastState(conversationId);
      return e?.type === 'session.state' ? e.state.pendingPermissions.find((p) => p.computer && p.requestId !== card.requestId) : undefined;
    }, 'the second card');
    await h.api.conversations.respondPermission(conversationId, second.requestId, { behavior: 'allow', updatedPermissions: [(second.suggestions as unknown[])[0]] });
    await waitFor(() => {
      const e = lastState(conversationId);
      return e?.type === 'session.state' && e.state.phase === 'idle' && e.state.pendingPermissions.length === 0 ? true : undefined;
    }, 'the second turn to end');
    const opened = await h.api.conversations.open(conversationId);
    const desktopShot = opened.items.find((i): i is Extract<ChatItem, { kind: 'tool_use' }> => i.kind === 'tool_use' && i.name === 'mcp__muxcode-computer__screenshot' && i.status === 'done');
    expect(desktopShot?.result?.text).toMatch(/^Screenshot 1 of Preview/);

    // The phone's page and its live stream: the item is there, its picture is not, and no blob ref names it.
    const page = await probe.api.conversations.open(conversationId, { limit: 60 });
    // (The first turn's screenshot was refused: the card was denied.)
    const phoneShot = page.items.filter((i) => i.kind === 'tool_use' && i.name === 'mcp__muxcode-computer__screenshot').at(-1);
    expect(phoneShot?.kind === 'tool_use' && phoneShot.result?.text).toMatch(/^Screenshot 1 of Preview/);
    expect(phoneShot?.kind === 'tool_use' && phoneShot.result && 'images' in phoneShot.result).toBe(false);
    expect(JSON.stringify(page)).not.toMatch(/muxblob:\/\/|muxcode-image:\/\//);
    probe.subscribe({ focus: conversationId });
    await new Promise((r) => setTimeout(r, 300));
    expect(JSON.stringify(probe.items(conversationId))).not.toMatch(/muxblob:\/\/|muxcode-image:\/\//);

    // Taking access away is free; the state carries no pixels; setup, pictures and switching on stay at the Mac.
    const state = await probe.api.computer.getState();
    expect(state).toMatchObject({ enabled: true, setupDone: true, helper: { phase: 'ready', fake: true } });
    await probe.api.computer.revokeApp(conversationId, 'com.apple.Preview');
    await probe.api.computer.stop(conversationId);
    expect((await h.api.computer.auditLog(50)).some((e) => e.outcome === 'stopped' && e.detail === `stopped by phone:${deviceId}`)).toBe(true);
    expect((await refused(probe.api.computer.testCapture('com.apple.Preview'))).message).toBe("Pictures of your Mac's screen never go to the phone.");
    expect((await refused(probe.api.computer.setRule({ bundleId: 'com.apple.Preview', teamId: null, name: 'Preview' }, { mode: 'allow', level: 'see' }))).code)
      .toBe('REMOTE_DENIED');
    const on = await refused(probe.api.conversations.setComputer(conversationId, true));
    expect([on.code, on.message]).toEqual(['REMOTE_DENIED', COMPUTER_ON_AT_MAC_MESSAGE]);
    await probe.api.conversations.setComputer(conversationId, false);
    expect((await h.api.projects.summaries()).find((s) => s.conversation.id === conversationId)?.conversation.computer).toBeUndefined();
  });
});
