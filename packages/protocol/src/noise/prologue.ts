// The Noise prologue, and the connection id it binds (docs/REMOTE.md §4.1).
//
// `"muxcode/remote/v1" ‖ version ‖ connId`. Both sides feed it to MixHash before anything else, so a handshake is only valid for the
// exact connection it was performed on: a message 1 captured off the Wi-Fi cannot be replayed into a fresh connection, because that
// connection has a different id and the AEAD tag on message 1's payload will not verify.
//
// LAN-only note: with no relay in the path there is nobody to assign the id, so the **host** (the Mac, which is the WebSocket server)
// generates it and sends it in the clear as the first thing on the socket; the phone echoes it into its prologue. That exchange is
// unauthenticated by construction — a Wi-Fi attacker can substitute an id of its choosing, and all that achieves is a handshake that
// fails. The value of the binding is replay containment, not authentication, which comes from the static keys.

import { type RandomBytes } from './handshake';
import { fromBase64Url, toBase64Url, utf8Encode, concat } from './bytes';
import { NoiseError } from './errors';
import { PROTOCOL_VERSION } from '../version';

/** Bumped only if the prologue's own layout changes; the protocol version travels inside it as its own field. */
export const PROLOGUE_PREFIX = 'muxcode/remote/v1';

/** 16 bytes of entropy, base64url: 22 characters, which is short enough to log without wrapping a terminal. */
export const CONNECTION_ID_BYTES = 16;
const CONNECTION_ID_CHARS = 22;

export function newConnectionId(randomBytes: RandomBytes): string {
  const bytes = randomBytes(CONNECTION_ID_BYTES);
  if (bytes.length !== CONNECTION_ID_BYTES) throw new NoiseError('bad-argument');
  return toBase64Url(bytes);
}

/** True for a string this build would have produced. Checked before use so a peer cannot smuggle bytes in through the prologue. */
export function isConnectionId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== CONNECTION_ID_CHARS) return false;
  const bytes = fromBase64Url(value);
  return bytes !== null && bytes.length === CONNECTION_ID_BYTES;
}

export function buildPrologue(connectionId: string, version: number = PROTOCOL_VERSION): Uint8Array {
  if (!isConnectionId(connectionId)) throw new NoiseError('bad-argument');
  if (!Number.isInteger(version) || version < 1 || version > 0xffff) throw new NoiseError('bad-argument');
  // The version is two bytes big-endian, matching the range version.ts already validates for the wire.
  return concat(utf8Encode(PROLOGUE_PREFIX), Uint8Array.of((version >> 8) & 0xff, version & 0xff), utf8Encode(connectionId));
}
