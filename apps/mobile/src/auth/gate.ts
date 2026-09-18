// The phone's own gate: a face, a fingerprint or the device passcode before an answer that matters (docs/REMOTE.md §3.4, gate 2).
//
// **What this protects.** An unlocked phone in someone else's hand — left on a desk, taken at a bar, handed to a child. It is a
// speed bump in front of the three answers that outlive the card they are on: one that writes a lasting permission rule, one that
// enters bypass mode, and one that runs, writes or deletes something.
//
// **What it does not protect.** Anything at all against a phone whose owner is compelled, against malware on the phone, or
// against a thief who knows the passcode — and it is *not* the boundary on what this device may do. That is gate 1: the
// capability armed at the Mac, behind physical access, with an eight-hour expiry (policy.ts `capActive`). A phone with nothing
// enrolled therefore still answers; it is told plainly that it cannot ask first, rather than being locked out of a control the
// Mac has already allowed it. Do not let this file, or anything built on it, imply otherwise.
//
// **The window.** Prompting per tap would make an owner clearing five cards authenticate five times, and the fifth prompt is the
// one that gets approved without reading. So a pass is good for five minutes — the same five minutes after which the key itself
// goes back behind the device lock (`RELOCK_AFTER_MS`), and for the same reason: a phone that has been put down is a phone that
// may have changed hands.
//
// Pure TypeScript over injected dependencies: no React, no React Native, no expo. `localAuth.ts` is the half that knows Expo.

import type { AuthProbe } from '../remote/vault';
import { RELOCK_AFTER_MS } from '../remote/machine';

/** How long a pass lasts. Deliberately the connection's own relock window, so the phone has one idea of "recently in your hand". */
export const REAUTH_WINDOW_MS = RELOCK_AFTER_MS;

/** What `expo-local-authentication`'s `authenticateAsync` reports, narrowed to what a decision needs. */
export type AuthAttempt = { success: true } | { success: false; error?: string };

export type GateVerdict =
  | {
      ok: true;
      /** `checked`: the owner just passed. `window`: they passed recently. `unavailable`: this phone cannot ask. */
      how: 'checked' | 'window' | 'unavailable';
      /** Said on the card when the gate could not run. Absent otherwise. */
      note?: string;
    }
  | { ok: false; how: 'cancelled' | 'failed' | 'locked-out' };

export interface BiometricGate {
  /**
   * Passes, or says why not. `promptMessage` is what the system sheet shows — it names the action, because a sheet that only says
   * "Authenticate" teaches the owner to approve sheets.
   */
  require(promptMessage: string): Promise<GateVerdict>;
  /** When the current pass runs out, or undefined when there is none. For a card that wants to say so. */
  freshUntil(): number | undefined;
  /** Drop the pass: the app went to the background, or the owner asked for it. The next sensitive answer asks again. */
  forget(): void;
}

export interface GateDeps {
  /** What this device has enrolled. Called at most once per window, not once per tap. */
  probe(): Promise<AuthProbe>;
  authenticate(o: { promptMessage: string }): Promise<AuthAttempt>;
  now?: () => number;
  windowMs?: number;
}

/** A phone with nothing enrolled says so, once, on the card the owner is looking at. */
export const NO_AUTH_NOTE =
  'This phone has no Face ID, Touch ID or passcode set, so it could not check it was you. What this phone may do is decided at your Mac.';

// The `authenticateAsync` error strings that are the owner changing their mind rather than failing. `user_fallback` is "Enter
// passcode" on a device with no passcode set, which ends the sheet with nothing more to try.
const CANCELLED = new Set(['user_cancel', 'system_cancel', 'app_cancel', 'user_fallback']);
const LOCKED_OUT = new Set(['lockout', 'lockout_permanent']);
// Nothing is enrolled after all — the probe was right about the hardware and wrong about the enrolment, or it changed since. The
// action still goes ahead: the Mac's capability is the boundary, and a phone with no passcode must not become a phone that cannot answer.
const UNAVAILABLE = new Set(['not_enrolled', 'not_available', 'passcode_not_set', 'no_space', 'not_interactive']);

export function createBiometricGate(deps: GateDeps): BiometricGate {
  const now = deps.now ?? Date.now;
  const windowMs = deps.windowMs ?? REAUTH_WINDOW_MS;
  let passedAt: number | undefined;
  /** The probe's answer, remembered for the life of the app: enrolment does not change while a sheet is open. */
  let enrolled: boolean | undefined;

  const pass = (how: 'checked' | 'window'): GateVerdict => {
    if (how === 'checked') passedAt = now();
    return { ok: true, how };
  };

  return {
    async require(promptMessage) {
      if (passedAt !== undefined && now() - passedAt < windowMs) return pass('window');
      if (enrolled === undefined) {
        const probe = await deps.probe().catch(() => ({ hasHardware: false, isEnrolled: false }));
        enrolled = probe.isEnrolled;
      }
      // Nothing to ask with. The answer still goes through, and the card says the check did not happen.
      if (!enrolled) return { ok: true, how: 'unavailable', note: NO_AUTH_NOTE };

      const attempt = await deps.authenticate({ promptMessage }).catch(() => ({ success: false as const, error: 'unknown' }));
      if (attempt.success) return pass('checked');
      const error = attempt.error ?? '';
      if (LOCKED_OUT.has(error)) return { ok: false, how: 'locked-out' };
      if (CANCELLED.has(error)) return { ok: false, how: 'cancelled' };
      if (UNAVAILABLE.has(error)) {
        enrolled = false;
        return { ok: true, how: 'unavailable', note: NO_AUTH_NOTE };
      }
      return { ok: false, how: 'failed' };
    },

    freshUntil() {
      if (passedAt === undefined) return undefined;
      const until = passedAt + windowMs;
      return until > now() ? until : undefined;
    },

    forget() {
      passedAt = undefined;
    },
  };
}
