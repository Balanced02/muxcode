// The two handshakes MuxCode Remote performs, and the pieces they are built from.
//
// Pairing (`Noise_XXpsk0_25519_ChaChaPoly_SHA256`): the phone scans the QR, so it has the Mac's static public key and a psk that
// lives only for this attempt. It initiates. The psk is mixed at message 0, so neither side will talk to anyone who did not see the
// QR, and XX means each side ends up holding the other's static key to pin for later.
//
// Reconnect (`Noise_IK_25519_ChaChaPoly_SHA256`): one round trip, mutually authenticated, forward secret. The phone initiates with
// the Mac's pinned static key; its own static travels encrypted inside message 1, so the Mac needs no lookup before authentication.
// There is no stored per-device handshake counter: freshness comes from the ephemerals and from the prologue's connection id.

export { EMPTY, concat, equalBytes, fromBase64Url, toBase64Url, utf8Decode, utf8Encode, wipe } from './bytes';
export { CipherState, KEY_BYTES, TAG_BYTES } from './cipher';
export { NOISE_ERROR_MESSAGE, NoiseError, isNoiseError, type NoiseFailure } from './errors';
export {
  DH_BYTES,
  HandshakeState,
  PSK_BYTES,
  generateKeyPair,
  type HandshakeOptions,
  type HandshakeTransport,
  type NoiseKeyPair,
  type NoiseRole,
  type RandomBytes,
} from './handshake';
export {
  NOISE_PAIRING_PATTERN,
  NOISE_RECONNECT_PATTERN,
  NOISE_SUITE,
  PAIRING_PROTOCOL_NAME,
  RECONNECT_PROTOCOL_NAME,
  noisePattern,
  noiseProtocolName,
  type NoisePattern,
  type NoisePatternName,
  type NoiseToken,
} from './patterns';
export { CONNECTION_ID_BYTES, PROLOGUE_PREFIX, buildPrologue, isConnectionId, newConnectionId } from './prologue';
export { HASH_BYTES, SymmetricState, hash, noiseHkdf } from './symmetric';

import { equalBytes } from './bytes';
import { NoiseError } from './errors';
import { HandshakeState, type NoiseKeyPair, type NoiseRole, type RandomBytes } from './handshake';
import { NOISE_PAIRING_PATTERN, NOISE_RECONNECT_PATTERN } from './patterns';

interface CommonOptions {
  role: NoiseRole;
  randomBytes: RandomBytes;
  /** From `buildPrologue(connectionId)`. Both sides must pass the same bytes or the handshake fails at the first AEAD tag. */
  prologue: Uint8Array;
  staticKeyPair: NoiseKeyPair;
  /** Test-only, and only the vector tests set it. */
  ephemeralKeyPairs?: readonly NoiseKeyPair[];
}

export interface PairingHandshakeOptions extends CommonOptions {
  /** Fresh for this attempt, 32 bytes, from the QR. Never persisted, never reused (docs/REMOTE.md §4.1). */
  psk: Uint8Array;
  /**
   * The phone passes the static key it scanned. The handshake then aborts the moment the Mac's key turns out to be a different one,
   * which is the check that makes a machine-in-the-middle on the same Wi-Fi pointless even though the psk is in a photographed QR.
   */
  expectRemoteStatic?: Uint8Array;
  /** The Mac uses this to record the phone's static key as it arrives. Returning false aborts. */
  onRemoteStatic?: (remoteStatic: Uint8Array) => boolean;
}

export function createPairingHandshake(opts: PairingHandshakeOptions): HandshakeState {
  const expected = opts.expectRemoteStatic;
  const check = opts.onRemoteStatic;
  return new HandshakeState({
    pattern: NOISE_PAIRING_PATTERN,
    role: opts.role,
    randomBytes: opts.randomBytes,
    prologue: opts.prologue,
    staticKeyPair: opts.staticKeyPair,
    psk: opts.psk,
    ephemeralKeyPairs: opts.ephemeralKeyPairs,
    onRemoteStatic: (rs) => {
      if (expected && !equalBytes(rs, expected)) return false;
      return check ? check(rs) : true;
    },
  });
}

export interface ReconnectHandshakeOptions extends CommonOptions {
  /** The initiator's pinned copy of the Mac's static public key. Required: IK has no way to learn it. */
  remoteStatic?: Uint8Array;
  /** The Mac's registry check. An unknown key and a revoked key must both return false, so the failure is indistinguishable. */
  onRemoteStatic?: (remoteStatic: Uint8Array) => boolean;
}

export function createReconnectHandshake(opts: ReconnectHandshakeOptions): HandshakeState {
  if (opts.role === 'initiator' && !opts.remoteStatic) throw new NoiseError('bad-argument');
  return new HandshakeState({
    pattern: NOISE_RECONNECT_PATTERN,
    role: opts.role,
    randomBytes: opts.randomBytes,
    prologue: opts.prologue,
    staticKeyPair: opts.staticKeyPair,
    remoteStatic: opts.remoteStatic,
    ephemeralKeyPairs: opts.ephemeralKeyPairs,
    onRemoteStatic: opts.onRemoteStatic,
  });
}
