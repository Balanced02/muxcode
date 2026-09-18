// The device half of the gate: `expo-local-authentication`, and the one gate the app shares (docs/REMOTE.md §3.4).
//
// Everything worth asserting is in `gate.ts`; this is only the translation into Expo's API, and it is deliberately the one module
// in `src/auth/` that no test loads — the same split `expoVault.ts` has from `vault.ts`.
//
// Two things it does not do. It never *reads* anything: the answer is a yes or a no, and no key, token or biometric template is
// involved. And it never logs — not the prompt, not the error string, not which action asked.

import * as LocalAuthentication from 'expo-local-authentication';
import { AppState } from 'react-native';

import { probeDeviceAuth } from '../remote/expoVault';
import { createBiometricGate, type AuthAttempt, type BiometricGate } from './gate';

/**
 * Shown under the system sheet's own title when the owner falls back to the passcode. "Cancel" rather than a second biometric
 * attempt, because the card behind the sheet is still there and cancelling has to be free.
 */
const FALLBACK_LABEL = 'Use passcode';
const CANCEL_LABEL = 'Cancel';

async function authenticate({ promptMessage }: { promptMessage: string }): Promise<AuthAttempt> {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage,
    cancelLabel: CANCEL_LABEL,
    fallbackLabel: FALLBACK_LABEL,
    // The device passcode is a fallback, never a bypass: `disableDeviceFallback: false` is what lets a phone whose Face ID fails
    // in the dark still be answered by the person holding it (§3.4 — this gate is a speed bump, not the boundary).
    disableDeviceFallback: false,
  });
  return result.success ? { success: true } : { success: false, error: result.error };
}

/**
 * The app's one gate. A module singleton for the same reason the connection is: the five-minute window is a property of the phone
 * in the owner's hand, not of whichever screen happens to be mounted, and a gate rebuilt per navigation would ask again on every
 * back gesture.
 */
export const gate: BiometricGate = createBiometricGate({ probe: probeDeviceAuth, authenticate });

// Leaving the app drops the pass. A phone put down on a desk is a phone that may be picked up by someone else, and `inactive` —
// the app switcher, a notification shade — is deliberately included here even though the connection ignores it: losing a pass
// costs one sheet, and keeping one costs the whole point of the gate.
AppState.addEventListener('change', (next) => {
  if (next !== 'active') gate.forget();
});
