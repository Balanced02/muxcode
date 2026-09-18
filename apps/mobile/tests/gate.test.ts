// The biometric gate's window (docs/REMOTE.md §3.4, gate 2).
//
// Two properties are worth pinning, and they pull against each other: the owner clearing five cards must not be asked five
// times, and a phone that has been put down must ask again. Everything else here is about the third property — that a phone
// which cannot ask still answers, because the boundary is the capability at the Mac and not this sheet.

import { describe, expect, it } from 'vitest';

import { BYPASS_HOLD_LABEL, BYPASS_NOTE, confirmBypass } from '@mobile/approvals/bypass';
import { DANGER_NOTE, gatePrompt } from '@mobile/approvals/danger';
import { REAUTH_WINDOW_MS, createBiometricGate, NO_AUTH_NOTE, type AuthAttempt } from '@mobile/auth/gate';

const ENROLLED = { hasHardware: true, isEnrolled: true };
const BARE = { hasHardware: false, isEnrolled: false };

function harness(o: { probe?: typeof ENROLLED; attempts?: AuthAttempt[]; start?: number } = {}) {
  const prompts: string[] = [];
  const attempts = o.attempts ?? [];
  let clock = o.start ?? 1_000;
  const gate = createBiometricGate({
    probe: async () => o.probe ?? ENROLLED,
    authenticate: async ({ promptMessage }) => {
      prompts.push(promptMessage);
      return attempts.shift() ?? { success: true };
    },
    now: () => clock,
  });
  return { gate, prompts, tick: (ms: number) => (clock += ms) };
}

describe('the re-auth window', () => {
  it('asks the first time', async () => {
    const { gate, prompts } = harness();
    await expect(gate.require('Confirm it is you.')).resolves.toEqual({ ok: true, how: 'checked' });
    expect(prompts).toEqual(['Confirm it is you.']);
  });

  it('does not ask again inside the window', async () => {
    const { gate, prompts, tick } = harness();
    await gate.require('first');
    tick(REAUTH_WINDOW_MS - 1);
    await expect(gate.require('second')).resolves.toEqual({ ok: true, how: 'window' });
    expect(prompts).toEqual(['first']);
  });

  it('asks again once the window has passed', async () => {
    const { gate, prompts, tick } = harness();
    await gate.require('first');
    tick(REAUTH_WINDOW_MS);
    await expect(gate.require('second')).resolves.toEqual({ ok: true, how: 'checked' });
    expect(prompts).toEqual(['first', 'second']);
  });

  it('is five minutes: the same span after which the key itself relocks', () => {
    expect(REAUTH_WINDOW_MS).toBe(5 * 60_000);
  });

  it('reports when the pass runs out, and stops reporting once it has', async () => {
    const { gate, tick } = harness({ start: 10_000 });
    expect(gate.freshUntil()).toBeUndefined();
    await gate.require('first');
    expect(gate.freshUntil()).toBe(10_000 + REAUTH_WINDOW_MS);
    tick(REAUTH_WINDOW_MS);
    expect(gate.freshUntil()).toBeUndefined();
  });

  it('forgets the pass on demand — the app going to the background', async () => {
    const { gate, prompts } = harness();
    await gate.require('first');
    gate.forget();
    await gate.require('second');
    expect(prompts).toEqual(['first', 'second']);
  });

  it('does not open a window on a refusal: a cancelled prompt asks again next time', async () => {
    const { gate, prompts } = harness({ attempts: [{ success: false, error: 'user_cancel' }] });
    await expect(gate.require('first')).resolves.toEqual({ ok: false, how: 'cancelled' });
    await expect(gate.require('second')).resolves.toEqual({ ok: true, how: 'checked' });
    expect(prompts).toEqual(['first', 'second']);
  });
});

describe('what the phone can actually ask', () => {
  it('lets the answer through, and says so, when nothing is enrolled', async () => {
    const { gate, prompts } = harness({ probe: BARE });
    await expect(gate.require('first')).resolves.toEqual({ ok: true, how: 'unavailable', note: NO_AUTH_NOTE });
    expect(prompts).toEqual([]);
  });

  it('probes once, not once per tap', async () => {
    let probes = 0;
    const gate = createBiometricGate({
      probe: async () => {
        probes += 1;
        return BARE;
      },
      authenticate: async () => ({ success: true }),
      now: () => 1,
    });
    await gate.require('a');
    await gate.require('b');
    expect(probes).toBe(1);
  });

  it('treats a sheet that reports nothing enrolled the same way, and stops asking afterwards', async () => {
    const { gate, prompts } = harness({ attempts: [{ success: false, error: 'passcode_not_set' }] });
    await expect(gate.require('first')).resolves.toEqual({ ok: true, how: 'unavailable', note: NO_AUTH_NOTE });
    await expect(gate.require('second')).resolves.toEqual({ ok: true, how: 'unavailable', note: NO_AUTH_NOTE });
    expect(prompts).toEqual(['first']);
  });

  it('tells a lockout apart from a failed match, because they have different answers', async () => {
    const { gate } = harness({ attempts: [{ success: false, error: 'lockout' }] });
    await expect(gate.require('first')).resolves.toEqual({ ok: false, how: 'locked-out' });

    const other = harness({ attempts: [{ success: false, error: 'authentication_failed' }] });
    await expect(other.gate.require('first')).resolves.toEqual({ ok: false, how: 'failed' });
  });

  it('fails closed when the sheet itself throws, rather than letting the answer through unasked', async () => {
    const gate = createBiometricGate({
      probe: async () => ENROLLED,
      authenticate: async () => {
        throw new Error('no biometric service');
      },
      now: () => 1,
    });
    await expect(gate.require('first')).resolves.toEqual({ ok: false, how: 'failed' });
  });

  it('falls back to "nothing enrolled" when even the probe throws', async () => {
    const gate = createBiometricGate({
      probe: async () => {
        throw new Error('no local authentication module');
      },
      authenticate: async () => ({ success: true }),
      now: () => 1,
    });
    await expect(gate.require('first')).resolves.toEqual({ ok: true, how: 'unavailable', note: NO_AUTH_NOTE });
  });
});

describe('entering bypass mode', () => {
  it('asks for a face, naming what bypass actually does', async () => {
    const { gate, prompts } = harness();
    await expect(confirmBypass(gate)).resolves.toEqual({ ok: true });
    expect(prompts).toEqual([gatePrompt('bypass', 'this session')]);
    expect(prompts[0]).toContain(DANGER_NOTE.bypass);
  });

  it('refuses with a sentence when the owner cancels, and sends nothing of its own', async () => {
    const { gate } = harness({ attempts: [{ success: false, error: 'user_cancel' }] });
    const outcome = await confirmBypass(gate);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problem.detail).toContain('Nothing was sent');
  });

  it('goes ahead on a phone that cannot ask, and hands back the note to say so', async () => {
    const { gate } = harness({ probe: BARE });
    await expect(confirmBypass(gate)).resolves.toEqual({ ok: true, note: NO_AUTH_NOTE });
  });

  it('labels the hold as what it turns on', () => {
    expect(BYPASS_HOLD_LABEL).toBe('Hold to turn on bypass mode');
    expect(BYPASS_NOTE).toBe(DANGER_NOTE.bypass);
  });
});
