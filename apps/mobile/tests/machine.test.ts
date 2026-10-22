// The connection state machine and the backoff: the rules about *when* the phone talks to the Mac.
//
// These are the assertions the whole design hangs on, and they are cheap only because `machine.ts` holds no socket, no timer and
// no clock. Two of them are worth naming: **every `ByeReason` maps to a cause**, so a newer Mac cannot produce a silent state, and
// **4403 wipes**, which is the only close in the protocol that destroys anything.

import { describe, expect, it } from 'vitest';

import { BYE_REASONS, REMOTE_CLOSE } from '@protocol/frames';

import { RECONNECT_BACKOFF, RETRY_PATIENCE, backoffDelay } from '@mobile/remote/backoff';
import {
  causeFromClose,
  causeFromConnectFailure,
  describeCause,
  describeConnection,
  initialMachineState,
  REFUSED_WITHIN_MS,
  step,
  type LostCause,
  type MachineEffect,
  type MachineEvent,
  type MachineState,
} from '@mobile/remote/machine';

const NO_JITTER = { random: () => 0 };

/** Drives a sequence of events and returns the state plus the effects of the last one. */
function run(events: MachineEvent[], from: MachineState = initialMachineState): { state: MachineState; effects: MachineEffect[] } {
  let state = from;
  let effects: MachineEffect[] = [];
  for (const event of events) {
    const result = step(state, event, NO_JITTER);
    state = result.state;
    effects = result.effects;
  }
  return { state, effects };
}

const kinds = (effects: MachineEffect[]): string[] => effects.map((e) => e.type);

describe('reading a close', () => {
  it('has a cause for every ByeReason the protocol defines', () => {
    for (const reason of BYE_REASONS) {
      const cause = causeFromClose(REMOTE_CLOSE.GOING_AWAY, reason);
      expect(cause, reason).toBeTruthy();
      // Every cause the machine can produce has to have copy: a state with no sentence is the spinner §9 forbids.
      expect(describeCause(cause).title.length, reason).toBeGreaterThan(0);
    }
    expect(causeFromClose(REMOTE_CLOSE.GOING_AWAY, 'sleep')).toBe('asleep');
    expect(causeFromClose(REMOTE_CLOSE.GOING_AWAY, 'quit')).toBe('quit');
    // A reason a newer Mac invented is an ordinary dropped connection, never a guess at `revoked`.
    expect(causeFromClose(REMOTE_CLOSE.GOING_AWAY, 'other')).toBe('dropped');
  });

  it('maps every close code the Mac chooses', () => {
    expect(causeFromClose(REMOTE_CLOSE.HANDSHAKE)).toBe('handshake');
    expect(causeFromClose(REMOTE_CLOSE.UNAUTHORISED)).toBe('revoked');
    expect(causeFromClose(REMOTE_CLOSE.IDLE)).toBe('idle');
    expect(causeFromClose(REMOTE_CLOSE.TOO_LARGE)).toBe('too-large');
    expect(causeFromClose(REMOTE_CLOSE.RATE_LIMITED)).toBe('rate-limited');
    expect(causeFromClose(REMOTE_CLOSE.GOING_AWAY)).toBe('quit');
    expect(causeFromClose(1006)).toBe('dropped');
  });

  it('reads a bare 4403 as revoked only until the session is up; after that only a sealed bye says so', () => {
    // Before the Noise session exists the close code is all there is, and the store decides whether to believe it by where it came from.
    expect(causeFromClose(REMOTE_CLOSE.UNAUTHORISED, undefined, { sealed: false })).toBe('revoked');
    // After it, the real Mac only ever closes 4403 behind a sealed `bye{revoked}`; a code on its own is whoever sits on the path.
    expect(causeFromClose(REMOTE_CLOSE.UNAUTHORISED, undefined, { sealed: true })).toBe('dropped');
    expect(causeFromClose(REMOTE_CLOSE.UNAUTHORISED, 'revoked', { sealed: true })).toBe('revoked');
    // ...and the other codes mean what they always meant.
    expect(causeFromClose(REMOTE_CLOSE.IDLE, undefined, { sealed: true })).toBe('idle');
    expect(causeFromClose(REMOTE_CLOSE.HANDSHAKE, undefined, { sealed: true })).toBe('handshake');
  });

  it('lets the bye win over the close code, because 4400 means two different sentences', () => {
    expect(causeFromClose(REMOTE_CLOSE.GOING_AWAY, 'sleep')).not.toBe(causeFromClose(REMOTE_CLOSE.GOING_AWAY));
  });

  it('splits a failed connect by the clock, since React Native gives no errno', () => {
    expect(causeFromConnectFailure({ elapsedMs: 3 })).toBe('refused');
    expect(causeFromConnectFailure({ elapsedMs: REFUSED_WITHIN_MS + 1 })).toBe('unreachable');
    expect(causeFromConnectFailure({ elapsedMs: 1, timedOut: true })).toBe('unreachable');
  });

  it('keeps the split near the fast end, where the two groups actually are', () => {
    // A reset or a platform-level rejection is over in a millisecond or two; silence ends in seconds. The threshold this used to
    // carry (1500 ms) sat in the empty middle and called a slow failure "nothing is listening", which is the bug this is from.
    expect(REFUSED_WITHIN_MS).toBeLessThanOrEqual(300);
    expect(REFUSED_WITHIN_MS).toBeGreaterThan(50);
    expect(causeFromConnectFailure({ elapsedMs: 1_200 })).toBe('unreachable');
  });

  it('names the possibilities for an instant failure instead of asserting one', () => {
    // The phone is handed one opaque error, so it cannot know which of these it was — including the platform refusing to open a
    // local connection at all, which is what a release APK without the Android cleartext declaration did (docs/REMOTE.md §5.3).
    const copy = describeConnection({ ...initialMachineState, phase: 'offline', cause: 'refused' });
    expect(copy.detail).toMatch(/listening/i);        // nothing at that address
    expect(copy.detail).toMatch(/network/i);          // no working network on the phone
    expect(copy.detail).toMatch(/local network/i);    // the phone refusing to open the socket
    expect(copy.title).not.toMatch(/not listening/i);
    // And it must not open by ruling out the round trip a TCP reset actually is: a Mac that is there and not listening answers
    // in a millisecond or two, so "it never reached your Mac" would disqualify the very possibility listed first.
    expect(copy.detail).not.toMatch(/never reached|too quickly to have reached|reached your Mac at all/i);
  });
});

describe('starting', () => {
  it('goes straight to connecting when there is nothing to unlock', () => {
    const { state, effects } = run([{ type: 'restored', paired: true, needsUnlock: false }]);
    expect(state.phase).toBe('connecting');
    expect(kinds(effects)).toEqual(['open']);
  });

  it('asks for the device lock first when the key is behind one', () => {
    const { state, effects } = run([{ type: 'restored', paired: true, needsUnlock: true }]);
    expect(state.phase).toBe('locked');
    expect(kinds(effects)).toEqual(['unlock']);
    const unlocked = run([{ type: 'unlocked' }], state);
    expect(unlocked.state.phase).toBe('connecting');
    expect(kinds(unlocked.effects)).toEqual(['open']);
  });

  it('is unpaired, not offline, when no Mac has ever been paired', () => {
    const { state } = run([{ type: 'restored', paired: false, needsUnlock: false }]);
    expect(state.phase).toBe('unpaired');
    expect(describeConnection(state).retrying).toBe(false);
  });
});

describe('losing the connection', () => {
  const connected = run([{ type: 'restored', paired: true, needsUnlock: false }, { type: 'welcome' }]).state;

  it('retries with a growing delay, and names the state once patience runs out', () => {
    let state = connected;
    const delays: number[] = [];
    for (let i = 0; i < RETRY_PATIENCE + 1; i += 1) {
      const lost = step(state, { type: 'lost', cause: 'dropped' }, NO_JITTER);
      state = lost.state;
      const wait = lost.effects.find((e) => e.type === 'retry-in');
      if (wait?.type === 'retry-in') delays.push(wait.delayMs);
      const next = step(state, { type: 'connect' }, NO_JITTER);
      state = next.state;
    }
    expect(delays[0]).toBeLessThan(delays[1]!);
    expect(delays[delays.length - 1]).toBeLessThanOrEqual(RECONNECT_BACKOFF.maxDelayMs);
    // The wording changes from "Reconnecting…" to the named state; the retrying itself does not stop.
    const past = run([{ type: 'lost', cause: 'unreachable' }], { ...connected, attempt: RETRY_PATIENCE });
    expect(past.state.phase).toBe('offline');
    expect(describeConnection(past.state).title).toMatch(/could not be reached|not on this network/i);
    expect(describeConnection(past.state).retrying).toBe(true);
  });

  it('does not retry a version mismatch, because a retry cannot fix one', () => {
    const { state, effects } = run([{ type: 'lost', cause: 'version' }], connected);
    expect(state.phase).toBe('offline');
    expect(kinds(effects)).not.toContain('retry-in');
    expect(describeConnection(state).retrying).toBe(false);
  });

  it('wipes on a revoke, from any phase, and only on a revoke', () => {
    const revoked = run([{ type: 'lost', cause: 'revoked' }], connected);
    expect(revoked.state.phase).toBe('revoked');
    expect(kinds(revoked.effects)).toContain('wipe');

    for (const cause of ['dropped', 'asleep', 'quit', 'idle', 'handshake', 'too-large', 'rate-limited', 'policy'] as const) {
      const other = run([{ type: 'lost', cause }], connected);
      expect(kinds(other.effects), cause).not.toContain('wipe');
    }

    // Even a phone that never got as far as connecting honours it: the Mac deleted the key, so there is nothing left to hold.
    const early = run([{ type: 'lost', cause: 'revoked' }], { ...initialMachineState, phase: 'locked' });
    expect(early.state.phase).toBe('revoked');
    expect(kinds(early.effects)).toContain('wipe');
  });

  it('gives every cause a sentence, and never a bare spinner', () => {
    const causes: LostCause[] = [
      'unreachable', 'refused', 'asleep', 'quit', 'policy', 'version', 'revoked', 'idle', 'rate-limited', 'too-large',
      'handshake', 'dropped', 'backgrounded',
    ];
    for (const cause of causes) {
      const copy = describeConnection({ ...connected, phase: 'offline', cause });
      expect(copy.title, cause).not.toBe('');
      expect(copy.detail, cause).toBeTruthy();
    }
  });
});

describe('the app leaving the screen', () => {
  const connected = run([{ type: 'restored', paired: true, needsUnlock: false }, { type: 'welcome' }]).state;

  it('closes the socket itself rather than letting iOS do it', () => {
    const { state, effects } = run([{ type: 'active', active: false }], connected);
    expect(state.phase).toBe('offline');
    expect(state.cause).toBe('backgrounded');
    expect(kinds(effects)).toEqual(['cancel-retry', 'close']);
    // Nothing reaches a closed app, and the copy has to say so rather than implying a notification will arrive (§6).
    expect(describeConnection(state).detail).toMatch(/no push notification/i);
    expect(describeConnection(state).retrying).toBe(false);
  });

  it('comes back as a fresh chance rather than the next rung of the backoff', () => {
    const away = run([{ type: 'active', active: false }], { ...connected, attempt: 3 }).state;
    const { state, effects } = run([{ type: 'active', active: true }], away);
    expect(state.phase).toBe('connecting');
    expect(state.attempt).toBe(0);
    expect(kinds(effects)).toContain('open');
  });

  it('will not open a socket while the app is off screen', () => {
    const away = run([{ type: 'active', active: false }], connected).state;
    const { state, effects } = run([{ type: 'connect' }], away);
    expect(state.phase).toBe('offline');
    expect(kinds(effects)).toEqual([]);
  });
});

describe('the phone changing network', () => {
  const connected = run([{ type: 'restored', paired: true, needsUnlock: false }, { type: 'welcome' }]).state;
  const waiting = run([{ type: 'lost', cause: 'unreachable' }], { ...connected, attempt: 2 }).state;

  it('is a fresh chance for a phone waiting on a retry: try now, and start the backoff over', () => {
    expect(waiting.phase).toBe('reconnecting');
    expect(waiting.attempt).toBe(3);
    const { state, effects } = run([{ type: 'network' }], waiting);
    expect(state.phase).toBe('connecting');
    expect(state.attempt).toBe(0);
    // The timer the old network earned is cancelled, not left to fire a second attempt on top of this one.
    expect(kinds(effects)).toEqual(['cancel-retry', 'open']);
  });

  it('is one for a phone that has run out of patience too, because it is still retrying', () => {
    const offline = run([{ type: 'lost', cause: 'unreachable' }], { ...connected, attempt: RETRY_PATIENCE }).state;
    expect(offline.phase).toBe('offline');
    const { state, effects } = run([{ type: 'network' }], offline);
    expect(state.phase).toBe('connecting');
    expect(state.attempt).toBe(0);
    expect(kinds(effects)).toEqual(['cancel-retry', 'open']);
  });

  it('changes nothing where there is nothing to retry', () => {
    const idle: [string, MachineState][] = [
      ['connected', connected],
      ['connecting', run([{ type: 'connect' }], waiting).state],
      ['locked', { ...initialMachineState, phase: 'locked' }],
      ['unpaired', { ...initialMachineState, phase: 'unpaired' }],
      ['revoked', run([{ type: 'lost', cause: 'revoked' }], connected).state],
      // A mismatch is not something a different network fixes, and off screen there is no socket worth opening (§9).
      ['version', run([{ type: 'lost', cause: 'version' }], connected).state],
      ['backgrounded', run([{ type: 'active', active: false }], connected).state],
    ];
    for (const [name, state] of idle) {
      const result = step(state, { type: 'network' }, NO_JITTER);
      expect(result.state, name).toBe(state);
      expect(result.effects, name).toEqual([]);
    }
  });
});

describe('a key that is not there when a connect needs it', () => {
  it('can leave `connecting` through `relock`, which is the way out the unlock screen draws', () => {
    const connecting = run([{ type: 'restored', paired: true, needsUnlock: false }]).state;
    expect(connecting.phase).toBe('connecting');
    // `connect` is ignored here - that is what made a silent return from the store a permanent wedge...
    expect(run([{ type: 'connect' }], connecting).state).toBe(connecting);
    // ...and `relock` is what gets out of it, and `unlocked` is what comes back.
    const locked = run([{ type: 'relock' }], connecting);
    expect(locked.state.phase).toBe('locked');
    expect(kinds(locked.effects)).toEqual(['cancel-retry', 'close']);
    expect(run([{ type: 'unlocked' }], locked.state).state.phase).toBe('connecting');
  });

  it('leaves an unpaired phone alone', () => {
    const unpaired = run([{ type: 'restored', paired: false, needsUnlock: false }]).state;
    expect(run([{ type: 'relock' }], unpaired).state).toBe(unpaired);
  });
});

describe('forgetting and pairing', () => {
  it('forget closes, wipes and lands on unpaired', () => {
    const connected = run([{ type: 'restored', paired: true, needsUnlock: false }, { type: 'welcome' }]).state;
    const { state, effects } = run([{ type: 'forget' }], connected);
    expect(state.phase).toBe('unpaired');
    expect(kinds(effects)).toEqual(['cancel-retry', 'close', 'wipe']);
  });

  it('pairing lands on connected without opening a second socket', () => {
    const { state, effects } = run([{ type: 'paired' }], { ...initialMachineState, phase: 'unpaired' });
    expect(state.phase).toBe('connected');
    expect(kinds(effects)).toEqual(['cancel-retry']);
  });

  it('acknowledging a revoke goes back to pairing', () => {
    const revoked = run([{ type: 'lost', cause: 'revoked' }], { ...initialMachineState, phase: 'connected' }).state;
    expect(run([{ type: 'acknowledge' }], revoked).state.phase).toBe('unpaired');
  });
});

describe('the backoff', () => {
  it('is immediate for a deliberate retry and grows from there', () => {
    expect(backoffDelay(0, () => 0)).toBe(0);
    expect(backoffDelay(1, () => 0)).toBe(RECONNECT_BACKOFF.firstDelayMs / 2);
    expect(backoffDelay(1, () => 1)).toBe(RECONNECT_BACKOFF.firstDelayMs);
  });

  it('keeps a floor, so a phone and a tablet cannot both retry three times a second', () => {
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      const low = backoffDelay(attempt, () => 0);
      const high = backoffDelay(attempt, () => 1);
      expect(low).toBeGreaterThan(0);
      expect(low).toBeCloseTo(high / 2, 0);
      expect(high).toBeLessThanOrEqual(RECONNECT_BACKOFF.maxDelayMs);
    }
  });

  it('caps, and survives a random() that misbehaves', () => {
    expect(backoffDelay(100, () => 1)).toBe(RECONNECT_BACKOFF.maxDelayMs);
    expect(backoffDelay(3, () => Number.NaN)).toBeGreaterThan(0);
    expect(backoffDelay(Number.NaN, () => 0.5)).toBe(0);
  });
});
