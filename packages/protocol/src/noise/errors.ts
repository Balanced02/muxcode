// One error type for the whole crypto layer, with a deliberately uninformative message.
//
// docs/REMOTE.md §2.2 and §4.1: an unknown static key and a revoked one must fail identically, and any AEAD failure, counter gap or
// reorder is "an immediate teardown with no detail on the wire". So `message` is a constant and the machine-readable `reason` is for
// the Mac's own log only — never put it in a `bye` frame, a close reason or an HTTP body.

export type NoiseFailure =
  /** The AEAD tag did not verify: a tampered byte, a wrong key, a wrong psk or a spliced prologue all land here. */
  | 'auth'
  /** A DH produced an all-zero shared secret (a low-order public key). */
  | 'dh'
  /** The peer's static key is not in the registry, or is revoked. */
  | 'static-rejected'
  /** The message is shorter than the tokens it must contain, or a payload is missing its tag. */
  | 'malformed'
  /** A handshake message was written or read out of turn, or after the pattern finished. */
  | 'sequence'
  /** A key, psk or public key of the wrong length was supplied locally. */
  | 'bad-argument'
  /** The record header's counter is not the one expected next: a gap, a repeat or a replay. */
  | 'counter'
  /** The record header's version is not one this build speaks. */
  | 'version'
  /** The frame budget for one connection is spent; the fix is a fresh handshake, not a rekey. */
  | 'limit'
  /** The compressed body did not inflate, or inflated beyond the frame cap. */
  | 'inflate';

/** The only message any of these ever carries. Callers may log `reason`; they must not transmit it. */
export const NOISE_ERROR_MESSAGE = 'secure channel failed';

export class NoiseError extends Error {
  readonly reason: NoiseFailure;

  constructor(reason: NoiseFailure) {
    super(NOISE_ERROR_MESSAGE);
    this.name = 'NoiseError';
    this.reason = reason;
  }
}

export function isNoiseError(e: unknown): e is NoiseError {
  return e instanceof NoiseError;
}
