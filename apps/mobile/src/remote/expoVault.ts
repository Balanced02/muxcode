// The device half of the vault: `expo-secure-store` and `expo-local-authentication` (docs/REMOTE.md §4.4, §3.4).
//
// Everything that can be decided without a device is decided in `vault.ts`; this is only the translation into Expo's API, and it
// is deliberately the one module in `src/remote/` that no test loads. What is worth knowing about it:
//
//  - **`WHEN_UNLOCKED_THIS_DEVICE_ONLY` on both entries.** "This device only" keeps the key out of an iCloud or iTunes backup, so
//    a restored backup is a phone that has to pair again rather than a second phone with the first one's identity. "When unlocked"
//    means a locked phone cannot be read at all.
//  - **`requireAuthentication` only when something is enrolled** (`chooseProtection`). The prompt *is* the read: there is no
//    separate "unlock" step that could be forgotten, and §3.4's second gate is the keychain's own sheet.
//  - **Two keychain services.** expo-secure-store documents that an authenticated entry misbehaves when it shares a
//    `keychainService` with unauthenticated ones, so the protected record and the unprotected marker get their own.
//  - **Nothing here is logged, ever.** Not the key, not the error text, not the address.

import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';

import { UNLOCK_PROMPT, type AuthProbe, type Protection, type VaultBackend } from './vault';

/** The protected record's own service. Kept apart from the marker's for the reason in the header. */
const KEY_SERVICE = 'app.muxcode.remote.key';
const META_SERVICE = 'app.muxcode.remote.meta';

function optionsFor(protection: Protection): SecureStore.SecureStoreOptions {
  if (protection === 'biometric') {
    return {
      keychainService: KEY_SERVICE,
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      requireAuthentication: true,
      authenticationPrompt: UNLOCK_PROMPT,
    };
  }
  return {
    keychainService: protection === 'unprotected' ? META_SERVICE : KEY_SERVICE,
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  };
}

/**
 * The backend `createVault` runs on. A read that fails is allowed to throw — `classifyVaultFailure` is what reads the failure —
 * while a write or a delete that fails is not something the app can do anything about, so it propagates to the caller.
 */
export function createExpoVaultBackend(): VaultBackend {
  return {
    read: (key, protection) => SecureStore.getItemAsync(key, optionsFor(protection)),
    write: (key, value, protection) => SecureStore.setItemAsync(key, value, optionsFor(protection)),
    async remove(key, protection) {
      try {
        await SecureStore.deleteItemAsync(key, optionsFor(protection));
      } catch {
        // A delete of something that is not there, or that the keychain will not open, still leaves the owner unpaired: the app
        // holds nothing in memory afterwards either way, and a wipe that threw would strand them on the revoked screen.
      }
    },
  };
}

/**
 * What this device can be asked for. `isEnrolled` is true for a face, a fingerprint **or** the device passcode, which is exactly
 * the set that `requireAuthentication` can build an access control from.
 */
export async function probeDeviceAuth(): Promise<AuthProbe> {
  const [hasHardware, isEnrolled] = await Promise.all([
    LocalAuthentication.hasHardwareAsync().catch(() => false),
    LocalAuthentication.isEnrolledAsync().catch(() => false),
  ]);
  return { hasHardware, isEnrolled };
}
