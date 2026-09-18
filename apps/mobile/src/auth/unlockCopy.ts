// What the unlock screen says, and whether it shows at all (docs/REMOTE.md §3.4, gate 2).
//
// **Which lock this is.** Two different things in this app ask for a face, and only one of them is a screen:
//
//   - `gate.ts` is the *re-auth* gate — the five-minute window in front of an answer that writes a rule, enters bypass or runs
//     something. It happens over a card the owner is already reading, the system sheet names the action, and a refusal has
//     somewhere to land: the card is still there, with `gateProblem()`'s sentence on it. It needs no screen and does not get one.
//   - This is the *vault* gate: the keychain's own sheet in front of the key that identifies this phone to its Mac
//     (`expoVault.ts`, `requireAuthentication: true`). It happens at launch, and again when the phone has been off screen for
//     five minutes (`machine.ts` `relock`), and until it passes the app has nothing at all — no key, no socket, no sessions.
//     That is the moment the canvas draws, and the moment that had no screen: cancel the sheet today and the phone sits on an
//     empty tab list with the reason buried in Settings.
//
// **This adds no lock.** The screen is drawn from state the store already reaches — `phase === 'locked'`, which only happens on a
// phone whose record was written with `protection: 'biometric'` — so it appears exactly when the system prompt appears today, and
// never on a phone that has nothing enrolled. It ends when the key opens, because that is when `phase` leaves `locked`.
//
// Pure TypeScript over two values the connection store already holds, so "is it locked, and what does it say" is testable without
// a device. `UnlockScreen.tsx` draws this and decides nothing.

import type { ConnectionPhase } from '../remote/machine';
import type { VaultFailure } from '../remote/vault';

/** The screen's own name, in every state: the owner is looking at one thing, not three. */
export const UNLOCK_TITLE = 'Unlock MuxCode';

/**
 * The line along the bottom, always. It is the sentence that keeps this gate honest about its own size: losing the phone is what
 * it defends against, and the boundary on what the phone may *do* is the capability armed at the Mac (§3.4, gate 1).
 */
export const UNLOCK_FOOTNOTE = 'Face ID protects a phone you lost. What this phone is allowed to do is set on your Mac.';

/**
 * The one button. It re-opens the keychain's prompt, which on iOS is `deviceOwnerAuthentication` — a face first, then the device
 * passcode — because `expo-secure-store` takes `requireAuthentication` and an `authenticationPrompt` and nothing else: there is
 * no option anywhere in the API that opens straight at the keypad, and inventing one in the label would be a lie about a control.
 * So it is the canvas's word for the way back in, and the passcode is one tap inside the sheet it re-opens.
 */
export const USE_PASSCODE = 'Use passcode';

/** The way out of a key that is gone for good. Same words, and the same consequence, as Settings' own vault card. */
export const PAIR_AGAIN = 'Pair again';

/** What the button does. `unlock` re-runs the read; `pair-again` forgets this Mac and goes to pairing — it destroys the record. */
export type UnlockAction = 'unlock' | 'pair-again';

export interface UnlockCopy {
  title: string;
  /**
   * The system's own sheet is up over this screen. The canvas draws this state — a tile, a name, a face and one button — and no
   * paragraph, because the sheet is carrying the words.
   */
  asking: boolean;
  /** Why the owner is still looking at this screen. Absent while `asking`. */
  detail?: string;
  /** The quieter second line: the case where retrying cannot work, said before the owner has tried five times. */
  hint?: string;
  action: { label: string; does: UnlockAction };
}

/**
 * The screen, or nothing. Undefined for every phase but `locked`, which is the phase a phone is in between "this record is
 * protected" and "the key is in memory" — at launch and after a relock.
 */
export function describeUnlock(o: { phase: ConnectionPhase; problem?: VaultFailure | undefined }): UnlockCopy | undefined {
  if (o.phase !== 'locked') return undefined;

  // The key cannot be read at all: enrolled biometrics changed, or the phone came back from a backup. Retrying is not a way out
  // of this one and must not be offered as though it were (vault.ts `classifyVaultFailure`).
  if (o.problem === 'unreadable') {
    return {
      title: UNLOCK_TITLE,
      asking: false,
      detail:
        'iOS locks a stored key to the face or fingerprints enrolled at the time. Changing them makes it unreadable for good — and so does restoring this phone from a backup.',
      hint: 'Nothing is wrong at your Mac, and nothing was sent. This phone has to pair again.',
      action: { label: PAIR_AGAIN, does: 'pair-again' },
    };
  }

  // The owner cancelled, or the prompt could not run. Retryable, and it destroyed nothing. The second line is the honest edge of
  // it: a phone that no longer has any of the three set up will keep landing here, and it should learn that from the screen
  // rather than from the fifth attempt.
  if (o.problem === 'locked') {
    return {
      title: UNLOCK_TITLE,
      asking: false,
      detail:
        'MuxCode needs Face ID, Touch ID or your passcode before it can use the key that identifies this phone to your Mac. Nothing was sent, and nothing is wrong at your Mac.',
      hint: 'If this phone no longer has any of the three set up, that key cannot be opened at all and it will have to pair again.',
      action: { label: USE_PASSCODE, does: 'unlock' },
    };
  }

  return { title: UNLOCK_TITLE, asking: true, action: { label: USE_PASSCODE, does: 'unlock' } };
}
