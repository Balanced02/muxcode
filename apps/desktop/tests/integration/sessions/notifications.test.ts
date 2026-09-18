// Notifications end to end (ARCHITECTURE §5.8b): SessionManager raises the three events against the fake CLI, and the real
// notification service decides what the owner would have seen and heard, plus what the dock badge would say.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_DEFAULTS } from '@shared/notifications';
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

const shown = (kind: 'approval' | 'turn' | 'alert') => H.notifications.filter((n) => n.kind === kind);

describe('a turn finishing', () => {
  it('says which project and session finished, with the "done" sound, once per turn', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    expect(shown('turn')).toEqual([{
      kind: 'turn', conversationId: conv.id, title: 'harbor · Remember the codeword PAPAYA-42', body: 'Claude finished this turn', sound: 'Tink',
    }]);
    await H.sendAndWait(conv.id, 'Second message');
    expect(shown('turn')).toHaveLength(2);
    expect(H.badge.text).toBe('');                  // nothing is waiting for the owner
  });

  it('stays quiet while a MuxCode window is focused', async () => {
    H.focused.value = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect(H.notifications).toEqual([]);
  });

  it('stays quiet when the owner switched turn notifications off', async () => {
    H.settings.notifications = { ...NOTIFICATION_DEFAULTS, turns: false };
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect(shown('turn')).toEqual([]);
  });

  it('does not fire for a turn the owner stopped themselves', async () => {
    setScenario(H.defaultProfile.dir, 'slow');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Take your time');
    await H.waitFor(() => H.state(conv.id)?.phase === 'running', 'the turn to start');
    await H.sm.interrupt(conv.id);
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle', 'the interrupted turn to end');
    expect(shown('turn')).toEqual([]);
  });
});

describe('a session needing the owner', () => {
  it('names the tool, uses the "needs you" sound, badges the dock and bounces once', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Create the output file');
    const waiting = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s?.pendingPermissions.length ? s : undefined;
    }, 'a permission request');
    expect(shown('approval')).toEqual([{
      kind: 'approval', conversationId: conv.id, title: 'harbor · Create the output file', body: 'Needs your approval — Write', sound: 'Glass',
    }]);
    expect(H.badge).toEqual({ text: '1', bounces: 1 });

    await H.sm.respondPermission(conv.id, waiting.pendingPermissions[0]!.requestId, { behavior: 'allow' });
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle', 'the allowed turn');
    expect(H.badge.text).toBe('');                  // answered: the badge clears itself
    expect(shown('turn')).toHaveLength(1);          // and the turn that follows still reports as finished
  });

  it('fires even while a window is focused — a card is easy to miss in a long transcript — but nothing else does', async () => {
    H.focused.value = true;
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Create the output file');
    const waiting = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s?.pendingPermissions.length ? s : undefined;
    }, 'a permission request');
    expect(shown('approval')).toHaveLength(1);
    await H.sm.respondPermission(conv.id, waiting.pendingPermissions[0]!.requestId, { behavior: 'deny', message: 'Not now' });
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle', 'the denied turn');
    expect(shown('turn')).toEqual([]);
  });

  it('says a question is a question rather than naming a tool', async () => {
    setScenario(H.defaultProfile.dir, 'question');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Which berth should I use?');
    await H.waitFor(() => (H.state(conv.id)?.pendingPermissions.length ? true : undefined), 'the question card');
    expect(shown('approval')[0]!.body).toBe('Claude has a question');
  });

  it('stays quiet when the owner switched approvals off, and the badge still counts', async () => {
    H.settings.notifications = { ...NOTIFICATION_DEFAULTS, approvals: false };
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Create the output file');
    await H.waitFor(() => (H.state(conv.id)?.pendingPermissions.length ? true : undefined), 'a permission request');
    expect(shown('approval')).toEqual([]);
    expect(H.badge.text).toBe('1');
  });

  it('keeps the badge off while the owner switched it off', async () => {
    H.settings.notifications = { ...NOTIFICATION_DEFAULTS, badge: false };
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Create the output file');
    await H.waitFor(() => (H.state(conv.id)?.pendingPermissions.length ? true : undefined), 'a permission request');
    expect(H.badge).toEqual({ text: '', bounces: 0 });
    expect(shown('approval')).toHaveLength(1);       // the notification is a separate switch
  });
});

describe('a session that goes away', () => {
  it('stops counting towards the badge when it is removed with a card still waiting', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Create the output file');
    await H.waitFor(() => (H.state(conv.id)?.pendingPermissions.length ? true : undefined), 'a permission request');
    expect(H.badge.text).toBe('1');
    await H.sm.remove(conv.id);
    expect(H.badge.text).toBe('');
  });
});

describe('an account that cannot go on', () => {
  it('reports a sign-in failure as an alert instead of a finished turn', async () => {
    setScenario(H.workProfile.dir, 'auth_failed');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.send(conv.id, 'Hello').catch(() => undefined);
    await H.waitFor(() => (H.state(conv.id)?.phase === 'error' ? true : undefined), 'the auth failure');
    expect(shown('alert')).toEqual([{
      kind: 'alert', conversationId: conv.id, title: 'harbor · Hello', body: 'claude-work needs to sign in again', sound: 'Glass',
    }]);
    expect(shown('turn')).toEqual([]);
  });
});
