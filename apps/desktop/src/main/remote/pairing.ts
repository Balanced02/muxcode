// The pairing window (docs/REMOTE.md §4.1, §4.2).
//
// Pairing is **one attempt at a time, 90 seconds, single use**, and it exists only while the owner is standing at the Mac with the
// dialog open. A socket that asks to pair at any other moment is closed 4401, so for a stranger on the network the pairing path is
// not merely refused — it is not there.
//
// The psk is fresh per attempt, lives in memory only, and is wiped the moment the attempt completes or expires. It is never
// persisted and never reused: reconnect authentication comes from the pinned static keys, not from a long-lived shared secret.
//
// The SAS is the control, and it is worth restating exactly what it buys (§4.2): it converts "whoever reached the listener first with
// the psk" into "the device the owner is holding". So it is **typed** at the Mac and never rendered there — a Mac that could show the
// six digits would turn this into compare-and-tap, which is the thing people confirm without looking. The digits live in this module
// and go nowhere: not into `RemotePairingState`, not into a log, not into an IPC reply.

import type { RemoteDeviceInfo } from '@shared/models';
import type { RandomBytes } from '@protocol/noise/handshake';
import { PSK_BYTES } from '@protocol/noise/handshake';
import { SAS_DIGITS } from '@protocol/crypto';
import { PAIRING_WINDOW_MS } from '@protocol/session';
import { wipe } from '@protocol/noise/bytes';

// The 90 seconds are `@protocol/session`'s: the phone counts them down on its own screen too.
export { PAIRING_WINDOW_MS };

/** What a device that drove the pairing handshake to completion is offering. */
export interface PairingClaim {
  device: RemoteDeviceInfo;
  /** The address it connected from — what a LAN gives us in place of the relay design's observed region (§4.1). */
  from: string;
  /** The device's static public key, to be pinned if the owner confirms. */
  staticKey: Uint8Array;
  /** The six digits derived from the handshake hash. Never leaves this process. */
  sas: string;
}

export type PairingPhase = 'open' | 'claimed' | 'spent';

export type ClaimRefusal = 'no-window' | 'expired' | 'busy';
export type ConfirmRefusal = 'no-window' | 'expired' | 'no-claim' | 'mismatch' | 'wrong-attempt';

export type ClaimResult = { ok: true } | { ok: false; reason: ClaimRefusal };
export type ConfirmResult = { ok: true; claim: PairingClaim } | { ok: false; reason: ConfirmRefusal };

/**
 * One attempt. Created when the owner opens the Pair-a-device dialog, and dead after the first confirm — right or wrong. A wrong SAS
 * burning the attempt is deliberate: §4.2's attacker stalls at exactly this point, and the owner who sees a mismatch has learned
 * something worth knowing about their network.
 */
export class PairingAttempt {
  private phase: PairingPhase = 'open';
  private claimed: PairingClaim | undefined;
  private psk: Uint8Array | undefined;

  constructor(
    readonly attemptId: string,
    psk: Uint8Array,
    readonly startedAt: number,
    readonly expiresAt: number,
  ) {
    this.psk = psk;
  }

  get state(): PairingPhase {
    return this.phase;
  }

  /** The claiming device as the dialog shows it — never the SAS. */
  get claim(): Omit<PairingClaim, 'sas' | 'staticKey'> | undefined {
    return this.claimed ? { device: this.claimed.device, from: this.claimed.from } : undefined;
  }

  /** The psk for the handshake, or undefined once the attempt is over. Callers must not keep a reference. */
  pskFor(now: number): Uint8Array | undefined {
    if (this.phase === 'spent' || now >= this.expiresAt) return undefined;
    return this.psk;
  }

  /** True while another socket may still start the pairing handshake. */
  isOpen(now: number): boolean {
    return this.phase === 'open' && now < this.expiresAt;
  }

  /** A device completed the handshake. One at a time: a second socket is refused rather than allowed to race the first. */
  take(claim: PairingClaim, now: number): ClaimResult {
    if (this.phase === 'spent') return { ok: false, reason: 'no-window' };
    if (now >= this.expiresAt) {
      this.spend();
      return { ok: false, reason: 'expired' };
    }
    if (this.phase === 'claimed') return { ok: false, reason: 'busy' };
    this.claimed = claim;
    this.phase = 'claimed';
    return { ok: true };
  }

  /** The owner typed six digits. Right or wrong, the attempt is spent afterwards. */
  confirm(typed: string, now: number): ConfirmResult {
    if (this.phase === 'spent') return { ok: false, reason: 'no-window' };
    if (now >= this.expiresAt) {
      this.spend();
      return { ok: false, reason: 'expired' };
    }
    const claim = this.claimed;
    if (!claim) return { ok: false, reason: 'no-claim' };
    const digits = typed.replace(/\s+/g, '');
    this.spend();
    if (digits.length !== SAS_DIGITS || !constantTimeEqual(digits, claim.sas)) return { ok: false, reason: 'mismatch' };
    return { ok: true, claim };
  }

  /** Ends the attempt and wipes the psk. Idempotent. */
  spend(): void {
    this.phase = 'spent';
    this.claimed = undefined;
    if (this.psk) {
      wipe(this.psk);
      this.psk = undefined;
    }
  }
}

export interface PairingManagerOptions {
  randomBytes: RandomBytes;
  now?: () => number;
  newId?: () => string;
  windowMs?: number;
}

/**
 * Holds the single attempt in flight. `RemoteService` owns one of these; the listener asks it for a psk and nothing else, so the
 * pairing path is a two-line question at the socket rather than a state machine spread across the transport.
 */
export class PairingManager {
  private attempt: PairingAttempt | undefined;
  private readonly randomBytes: RandomBytes;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly windowMs: number;

  constructor(o: PairingManagerOptions) {
    this.randomBytes = o.randomBytes;
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? (() => `pair-${Math.random().toString(36).slice(2, 10)}`);
    this.windowMs = o.windowMs ?? PAIRING_WINDOW_MS;
  }

  /** The attempt in flight, or undefined. Expiry is applied lazily, so nothing depends on a timer having fired. */
  current(): PairingAttempt | undefined {
    const a = this.attempt;
    if (!a) return undefined;
    if (a.state === 'spent' || this.now() >= a.expiresAt) {
      a.spend();
      this.attempt = undefined;
      return undefined;
    }
    return a;
  }

  /** Opens a window, replacing (and spending) any attempt already in flight: the dialog is the only way here, and there is one dialog. */
  begin(): PairingAttempt {
    this.attempt?.spend();
    const at = this.now();
    const psk = this.randomBytes(PSK_BYTES);
    if (psk.length !== PSK_BYTES) throw new Error('The pairing key could not be generated.');
    this.attempt = new PairingAttempt(this.newId(), psk, at, at + this.windowMs);
    return this.attempt;
  }

  /** The psk a pairing socket should run XXpsk0 with, or undefined when no window is open (the socket then closes 4401). */
  pskFor(): Uint8Array | undefined {
    const a = this.current();
    return a && a.isOpen(this.now()) ? a.pskFor(this.now()) : undefined;
  }

  take(claim: PairingClaim): ClaimResult {
    const a = this.current();
    if (!a) return { ok: false, reason: 'no-window' };
    return a.take(claim, this.now());
  }

  confirm(attemptId: string, typed: string): ConfirmResult {
    const a = this.current();
    if (!a) return { ok: false, reason: 'no-window' };
    if (a.attemptId !== attemptId) return { ok: false, reason: 'wrong-attempt' };
    const r = a.confirm(typed, this.now());
    this.attempt = undefined;
    return r;
  }

  cancel(): void {
    this.attempt?.spend();
    this.attempt = undefined;
  }
}

/**
 * Compares two six-digit strings without an early exit. The SAS is not a long-lived secret and the attempt is single-use, so this is
 * belt and braces rather than a defence — but a timing side channel on the one value that stands between a photographed QR and a
 * paired device is not the place to save four lines.
 */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
