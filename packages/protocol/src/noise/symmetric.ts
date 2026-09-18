// Noise `SymmetricState` (spec rev 34 §5.2) for the SHA256 hash, plus Noise's own HKDF (§4.3).
//
// Noise's HKDF is RFC 5869 with the chaining key as the salt and an empty `info`, but it is written out here from HMAC rather than
// called through @noble/hashes' `hkdf`: the argument order of extract() differs from the spec's, the outputs are consumed as two or
// three 32-byte blocks rather than one buffer, and a crypto core that reads like the spec it claims to implement is worth six lines.
// (HKDF proper *is* used, with an info label, for the SAS in crypto.ts — that is a different job.)

import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { CipherState, KEY_BYTES } from './cipher';
import { EMPTY, concat } from './bytes';

/** SHA256's output, which for this suite is also the key length, so no truncation step is ever needed. */
export const HASH_BYTES = 32;

export function hash(data: Uint8Array): Uint8Array {
  return sha256(data);
}

/** Noise's HKDF with two or three outputs (§4.3). `ikm` may be empty, which is what Split() passes. */
export function noiseHkdf(chainingKey: Uint8Array, ikm: Uint8Array, outputs: 2 | 3): Uint8Array[] {
  const tempKey = hmac(sha256, chainingKey, ikm);
  const o1 = hmac(sha256, tempKey, Uint8Array.of(1));
  const o2 = hmac(sha256, tempKey, concat(o1, Uint8Array.of(2)));
  if (outputs === 2) return [o1, o2];
  return [o1, o2, hmac(sha256, tempKey, concat(o2, Uint8Array.of(3)))];
}

export class SymmetricState {
  private ck: Uint8Array;
  private h: Uint8Array;
  /** Replaced outright by MixKey/MixKeyAndHash, which is what InitializeKey(temp_k) means: a new key and a nonce back at zero. */
  private cipherState: CipherState;

  /** InitializeSymmetric(protocol_name) (§5.2). The name is used verbatim when it fits in HASHLEN, hashed when it does not. */
  constructor(protocolName: Uint8Array) {
    if (protocolName.length <= HASH_BYTES) {
      const h = new Uint8Array(HASH_BYTES);
      h.set(protocolName);
      this.h = h;
    } else {
      this.h = hash(protocolName);
    }
    this.ck = this.h.slice();
    this.cipherState = CipherState.empty();
  }

  get cipher(): CipherState {
    return this.cipherState;
  }

  get handshakeHash(): Uint8Array {
    return this.h.slice();
  }

  get chainingKey(): Uint8Array {
    return this.ck.slice();
  }

  mixKey(ikm: Uint8Array): void {
    const [ck, tempK] = noiseHkdf(this.ck, ikm, 2);
    this.ck = ck;
    this.cipherState = CipherState.withKey(tempK.subarray(0, KEY_BYTES));
  }

  mixHash(data: Uint8Array): void {
    this.h = hash(concat(this.h, data));
  }

  /** MixKeyAndHash(ikm) (§5.2) — the psk token's only job (§9.3). */
  mixKeyAndHash(ikm: Uint8Array): void {
    const [ck, tempH, tempK] = noiseHkdf(this.ck, ikm, 3);
    this.ck = ck;
    this.mixHash(tempH);
    this.cipherState = CipherState.withKey(tempK.subarray(0, KEY_BYTES));
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const ciphertext = this.cipherState.encryptWithAd(this.h, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    // MixHash takes the ciphertext, and only after a successful decrypt — a failure ends the connection, so the order is not
    // observable, but keeping it faithful means this class can be lifted out and reused without a second look.
    const plaintext = this.cipherState.decryptWithAd(this.h, ciphertext);
    this.mixHash(ciphertext);
    return plaintext;
  }

  /** Split() (§5.2): the two transport CipherStates, in pattern order — c1 is the initiator's sending key. */
  split(): [CipherState, CipherState] {
    const [k1, k2] = noiseHkdf(this.ck, EMPTY, 2);
    return [CipherState.withKey(k1.subarray(0, KEY_BYTES)), CipherState.withKey(k2.subarray(0, KEY_BYTES))];
  }
}
