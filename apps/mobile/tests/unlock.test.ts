// The unlock screen's two decisions: when it is on screen at all, and what it offers once it is (docs/REMOTE.md §3.4, gate 2).
//
// Both matter more than the drawing. A gate that showed in a phase the store never leaves would be a phone the owner cannot
// use, and a gate that offered "try again" over a key iOS has invalidated would be a loop with no exit — which is the one thing
// `classifyVaultFailure`'s two answers exist to tell apart.

import { describe, expect, it } from 'vitest';

import { PAIR_AGAIN, USE_PASSCODE, describeUnlock } from '@mobile/auth/unlockCopy';
import type { ConnectionPhase } from '@mobile/remote/machine';

const EVERY_PHASE: ConnectionPhase[] = [
  'starting',
  'unpaired',
  'locked',
  'connecting',
  'connected',
  'reconnecting',
  'offline',
  'revoked',
];

describe('when the gate shows', () => {
  it('is drawn only while the key is locked', () => {
    const drawn = EVERY_PHASE.filter((phase) => describeUnlock({ phase }) !== undefined);
    expect(drawn).toEqual(['locked']);
  });

  // The phase is only reached by a record written with `protection: 'biometric'` (connectionStore `start`), so a phone with
  // nothing enrolled never lands here — and a vault problem left over from an earlier launch cannot conjure the screen back.
  it('is not drawn by a vault problem on its own', () => {
    expect(describeUnlock({ phase: 'connected', problem: 'locked' })).toBeUndefined();
    expect(describeUnlock({ phase: 'unpaired', problem: 'unreadable' })).toBeUndefined();
  });
});

describe('what it offers', () => {
  it('says nothing while the system sheet is carrying the words', () => {
    const copy = describeUnlock({ phase: 'locked' });
    expect(copy?.asking).toBe(true);
    expect(copy?.detail).toBeUndefined();
    expect(copy?.action).toEqual({ label: USE_PASSCODE, does: 'unlock' });
  });

  it('offers the prompt again after a cancelled or unrunnable one, and says nothing was sent', () => {
    const copy = describeUnlock({ phase: 'locked', problem: 'locked' });
    expect(copy?.asking).toBe(false);
    expect(copy?.action).toEqual({ label: USE_PASSCODE, does: 'unlock' });
    expect(copy?.detail).toMatch(/nothing is wrong at your Mac/i);
  });

  it('never offers a retry for a key that can no longer be read', () => {
    const copy = describeUnlock({ phase: 'locked', problem: 'unreadable' });
    expect(copy?.action).toEqual({ label: PAIR_AGAIN, does: 'pair-again' });
    expect(copy?.asking).toBe(false);
    expect(copy?.hint).toMatch(/pair again/i);
  });
});
