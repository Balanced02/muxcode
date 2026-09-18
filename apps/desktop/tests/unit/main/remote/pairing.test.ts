// The pairing window (docs/REMOTE.md §4.1, §4.2). The state machine only — the XXpsk0 handshake that produces a claim is the next
// stage's to test over a socket.
//
// What is pinned here is §4.2's ending: the attacker who photographed the QR and won the race stalls at the six digits, and a wrong
// answer burns the attempt rather than offering another go.
import { describe, expect, it } from 'vitest';
import { PAIRING_WINDOW_MS, PairingManager, type PairingClaim } from '../../../../src/main/remote/pairing';

const START = 1_700_000_000_000;

function manager(): { m: PairingManager; advance(ms: number): void; at(): number } {
  let now = START;
  let seed = 0;
  const m = new PairingManager({
    randomBytes: (n) => new Uint8Array(n).fill(++seed),
    now: () => now,
    newId: () => `pair-${seed}`,
  });
  return { m, advance: (ms) => void (now += ms), at: () => now };
}

function claim(sas = '123456'): PairingClaim {
  return {
    device: { id: '', name: 'Alex iPhone', platform: 'ios', app: '1.0.0 (1)' },
    from: '192.168.1.31',
    staticKey: new Uint8Array(32).fill(7),
    sas,
  };
}

describe('when no window is open', () => {
  it('has no psk, so a pairing socket is closed 4401 before anything is parsed', () => {
    const { m } = manager();
    expect(m.pskFor()).toBeUndefined();
    expect(m.current()).toBeUndefined();
    expect(m.take(claim())).toEqual({ ok: false, reason: 'no-window' });
    expect(m.confirm('pair-1', '123456')).toEqual({ ok: false, reason: 'no-window' });
  });
});

describe('the ninety seconds', () => {
  it('opens with a fresh 32-byte psk and expires on its own', () => {
    const { m, advance } = manager();
    const attempt = m.begin();
    expect(attempt.expiresAt).toBe(START + PAIRING_WINDOW_MS);
    expect(m.pskFor()).toHaveLength(32);

    advance(PAIRING_WINDOW_MS);
    expect(m.current()).toBeUndefined();
    expect(m.pskFor()).toBeUndefined();
    expect(m.confirm(attempt.attemptId, '123456')).toEqual({ ok: false, reason: 'no-window' });
  });

  it('wipes the psk when the attempt ends, so it is never reused', () => {
    const { m } = manager();
    const attempt = m.begin();
    const psk = m.pskFor()!;
    expect([...psk].some((b) => b !== 0)).toBe(true);
    m.cancel();
    // The same buffer, zeroed: nothing that saw it earlier is holding live key material.
    expect([...psk].every((b) => b === 0)).toBe(true);
    expect(attempt.pskFor(START)).toBeUndefined();
  });

  it('replaces an attempt already in flight, because there is one dialog', () => {
    const { m } = manager();
    const first = m.begin();
    const second = m.begin();
    expect(second.attemptId).not.toBe(first.attemptId);
    expect(first.state).toBe('spent');
    expect(m.confirm(first.attemptId, '123456')).toEqual({ ok: false, reason: 'wrong-attempt' });
  });
});

describe('one attempt at a time', () => {
  it('refuses a second device while the first is waiting on the owner', () => {
    const { m } = manager();
    m.begin();
    expect(m.take(claim())).toEqual({ ok: true });
    expect(m.take(claim('999999'))).toEqual({ ok: false, reason: 'busy' });
  });

  it('shows the owner the device and the address it connected from, and never the six digits', () => {
    const { m } = manager();
    const attempt = m.begin();
    m.take(claim('424242'));
    expect(attempt.claim).toEqual({ device: { id: '', name: 'Alex iPhone', platform: 'ios', app: '1.0.0 (1)' }, from: '192.168.1.31' });
    expect(JSON.stringify(attempt.claim)).not.toContain('424242');
  });
});

describe('the owner typing six digits', () => {
  it('enrols the device on a match, and only then', () => {
    const { m } = manager();
    const attempt = m.begin();
    m.take(claim('424242'));
    const result = m.confirm(attempt.attemptId, '424242');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.claim.staticKey).toHaveLength(32);
  });

  it('tolerates the spaces a keypad puts in', () => {
    const { m } = manager();
    const attempt = m.begin();
    m.take(claim('424242'));
    expect(m.confirm(attempt.attemptId, ' 424 242 ').ok).toBe(true);
  });

  it('burns the attempt on a mismatch rather than offering another go', () => {
    const { m } = manager();
    const attempt = m.begin();
    m.take(claim('424242'));
    expect(m.confirm(attempt.attemptId, '111111')).toEqual({ ok: false, reason: 'mismatch' });
    // Single use: the attacker who won the race does not get to try the next six digits either.
    expect(m.current()).toBeUndefined();
    expect(m.confirm(attempt.attemptId, '424242')).toEqual({ ok: false, reason: 'no-window' });
  });

  it('refuses before a device has scanned, and after the window has passed', () => {
    const { m, advance } = manager();
    const attempt = m.begin();
    expect(m.confirm(attempt.attemptId, '424242')).toEqual({ ok: false, reason: 'no-claim' });

    const second = m.begin();
    m.take(claim('424242'));
    advance(PAIRING_WINDOW_MS + 1);
    expect(m.confirm(second.attemptId, '424242')).toEqual({ ok: false, reason: 'no-window' });
  });

  it('is single use even when the digits are right', () => {
    const { m } = manager();
    const attempt = m.begin();
    m.take(claim('424242'));
    expect(m.confirm(attempt.attemptId, '424242').ok).toBe(true);
    expect(m.confirm(attempt.attemptId, '424242')).toEqual({ ok: false, reason: 'no-window' });
    expect(m.pskFor()).toBeUndefined();
  });
});
