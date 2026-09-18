// Noise `CipherState` (spec rev 34 §5.1), over @noble/ciphers' ChaCha20-Poly1305.
//
// The nonce is a JS number, not a BigInt: Noise allows counters to 2^64-2, but this wire stops at 2^48 frames per direction
// (crypto.ts RECORD_FRAME_LIMIT), so a double represents every value that can legitimately occur and Hermes never has to agree with
// V8 about BigInt performance. `rekey()` still needs the reserved 2^64-1 nonce, which is written directly rather than counted to.

import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { EMPTY } from './bytes';
import { NoiseError } from './errors';

/** ChaCha20-Poly1305 key length. */
export const KEY_BYTES = 32;
/** Poly1305 tag length: the AEAD expansion of every sealed message. */
export const TAG_BYTES = 16;
/** Above this the nonce is not exactly representable as a double; the wire's own limit is far below it. */
const MAX_NONCE = 2 ** 53 - 1;

/**
 * Noise's nonce for ChaCha20-Poly1305 (spec §12.3): 32 bits of zeros, then `n` as 64-bit **little**-endian. Note the contrast with
 * the record header's counter, which is big-endian (crypto.ts) — they are the same number in two different encodings, and mixing
 * them up produces a channel that works against itself only, which is exactly what the pinned vectors catch.
 */
function nonceBytes(n: number): Uint8Array {
  const out = new Uint8Array(12);
  const hi = Math.floor(n / 0x1_0000_0000);
  const lo = n - hi * 0x1_0000_0000;
  out[4] = lo & 0xff;
  out[5] = (lo >>> 8) & 0xff;
  out[6] = (lo >>> 16) & 0xff;
  out[7] = (lo >>> 24) & 0xff;
  out[8] = hi & 0xff;
  out[9] = (hi >>> 8) & 0xff;
  out[10] = (hi >>> 16) & 0xff;
  out[11] = (hi >>> 24) & 0xff;
  return out;
}

export class CipherState {
  private k: Uint8Array | null;
  private n = 0;

  private constructor(k: Uint8Array | null) {
    if (k !== null && k.length !== KEY_BYTES) throw new NoiseError('bad-argument');
    this.k = k;
  }

  /** InitializeKey(empty): a CipherState that passes plaintext through, which is what the first handshake tokens need. */
  static empty(): CipherState {
    return new CipherState(null);
  }

  static withKey(k: Uint8Array): CipherState {
    return new CipherState(k);
  }

  get hasKey(): boolean {
    return this.k !== null;
  }

  /** The nonce the next seal will use. The record layer publishes this as the header's counter. */
  get nonce(): number {
    return this.n;
  }

  setNonce(n: number): void {
    if (!Number.isInteger(n) || n < 0 || n > MAX_NONCE) throw new NoiseError('bad-argument');
    this.n = n;
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (this.k === null) return plaintext;
    if (this.n >= MAX_NONCE) throw new NoiseError('limit');
    const out = chacha20poly1305(this.k, nonceBytes(this.n), ad).encrypt(plaintext);
    this.n++;
    return out;
  }

  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (this.k === null) return ciphertext;
    if (this.n >= MAX_NONCE) throw new NoiseError('limit');
    if (ciphertext.length < TAG_BYTES) throw new NoiseError('malformed');
    let out: Uint8Array;
    try {
      out = chacha20poly1305(this.k, nonceBytes(this.n), ad).decrypt(ciphertext);
    } catch {
      // Spec §5.1: the nonce is NOT advanced on failure. In this codebase it hardly matters, because every AEAD failure tears the
      // connection down, but a CipherState that half-advanced would be a trap for whoever reuses this class.
      throw new NoiseError('auth');
    }
    this.n++;
    return out;
  }

  /**
   * Spec §5.1 Rekey(): k = ENCRYPT(k, 2^64-1, empty, zeros(32)). Implemented for completeness and exercised by a unit test, but
   * **not used on this wire**: docs/REMOTE.md §4.1 rekeys by reconnecting, so the session keys always come from fresh ephemerals
   * rather than from a forward-only ratchet of the old ones.
   */
  rekey(): void {
    if (this.k === null) throw new NoiseError('bad-argument');
    const nonce = new Uint8Array(12);
    nonce.fill(0xff, 4);
    const sealed = chacha20poly1305(this.k, nonce, EMPTY).encrypt(new Uint8Array(KEY_BYTES));
    this.k = sealed.subarray(0, KEY_BYTES);
  }
}
