// Noise `HandshakeState` (spec rev 34 §5.3, §9.3 for the psk rules), over @noble/curves' X25519.
//
// Entropy is an injected seam rather than a module-level import: `node:crypto` on the Mac, `expo-crypto` on the phone, and a counter
// in the vector tests. That seam is the whole reason this package can stay free of node imports (docs/REMOTE.md §4.1), and it is why
// `ephemeralKeyPairs` exists at all — the published vectors fix both sides' ephemerals, and a crypto core that cannot be run against
// them is a crypto core nobody can check.

import { x25519 } from '@noble/curves/ed25519.js';
import { EMPTY, utf8Encode } from './bytes';
import { CipherState, TAG_BYTES } from './cipher';
import { NoiseError } from './errors';
import { type NoisePatternName, type NoiseToken, noisePattern, noiseProtocolName } from './patterns';
import { SymmetricState } from './symmetric';

/** X25519 public and private key length. */
export const DH_BYTES = 32;
/** A psk must be exactly 32 bytes (§9.3). */
export const PSK_BYTES = 32;

export type NoiseRole = 'initiator' | 'responder';

/** The injected entropy seam. Must return exactly `n` cryptographically random bytes. */
export type RandomBytes = (n: number) => Uint8Array;

export interface NoiseKeyPair {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

export interface HandshakeTransport {
  /** Seals frames this side sends. */
  send: CipherState;
  /** Opens frames this side receives. */
  recv: CipherState;
  /** The final `h`. The SAS and any channel binding come from this (crypto.ts). */
  handshakeHash: Uint8Array;
  /** The peer's static public key, for the pattern that learns one. */
  remoteStatic: Uint8Array | null;
}

export interface HandshakeOptions {
  pattern: NoisePatternName;
  role: NoiseRole;
  randomBytes: RandomBytes;
  /** `"muxcode/remote/v1" ‖ version ‖ connId` in this app (see prologue.ts); bound into `h` before anything else. */
  prologue?: Uint8Array;
  /** This side's long-term static key pair. Required by every pattern MuxCode uses. */
  staticKeyPair?: NoiseKeyPair;
  /** The peer's static public key, when the pattern pre-shares it (the IK initiator pins the Mac's key here). */
  remoteStatic?: Uint8Array;
  psk?: Uint8Array;
  /**
   * Called the moment the peer's static key is decrypted, before the message's payload is even opened. Return false to abort: this
   * is where the Mac checks its device registry, so an unknown key and a revoked key fail identically and the payload of a device
   * that is not enrolled is never parsed (docs/REMOTE.md §4.1).
   */
  onRemoteStatic?: (remoteStatic: Uint8Array) => boolean;
  /** Test-only: fixes the ephemerals, in the order the pattern consumes them. Never set in the app. */
  ephemeralKeyPairs?: readonly NoiseKeyPair[];
}

export function generateKeyPair(randomBytes: RandomBytes): NoiseKeyPair {
  const secretKey = randomBytes(DH_BYTES);
  if (secretKey.length !== DH_BYTES) throw new NoiseError('bad-argument');
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

function dh(secretKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  try {
    return x25519.getSharedSecret(secretKey, publicKey);
  } catch {
    // @noble rejects an all-zero output, i.e. a low-order public key. The spec permits either behaviour; refusing is the safer half.
    throw new NoiseError('dh');
  }
}

export class HandshakeState {
  private readonly symmetric: SymmetricState;
  private readonly role: NoiseRole;
  private readonly tokens: readonly (readonly NoiseToken[])[];
  private readonly usesPsk: boolean;
  private readonly randomBytes: RandomBytes;
  private readonly onRemoteStatic: ((rs: Uint8Array) => boolean) | undefined;
  private readonly fixedEphemerals: readonly NoiseKeyPair[];
  private fixedEphemeralsUsed = 0;

  private s: NoiseKeyPair | null;
  private e: NoiseKeyPair | null = null;
  private rs: Uint8Array | null;
  private re: Uint8Array | null = null;
  private psk: Uint8Array | null;
  private messageIndex = 0;
  private transport: HandshakeTransport | null = null;

  constructor(opts: HandshakeOptions) {
    const pattern = noisePattern(opts.pattern);
    if (!pattern) throw new NoiseError('bad-argument');
    this.role = opts.role;
    this.tokens = pattern.messages;
    this.usesPsk = pattern.psk;
    this.randomBytes = opts.randomBytes;
    this.onRemoteStatic = opts.onRemoteStatic;
    this.fixedEphemerals = opts.ephemeralKeyPairs ?? [];
    this.s = opts.staticKeyPair ?? null;
    this.rs = opts.remoteStatic ? opts.remoteStatic.slice() : null;
    this.psk = opts.psk ? opts.psk.slice() : null;

    if (this.usesPsk && (this.psk === null || this.psk.length !== PSK_BYTES)) throw new NoiseError('bad-argument');
    if (this.s && (this.s.secretKey.length !== DH_BYTES || this.s.publicKey.length !== DH_BYTES)) {
      throw new NoiseError('bad-argument');
    }
    if (this.rs && this.rs.length !== DH_BYTES) throw new NoiseError('bad-argument');

    this.symmetric = new SymmetricState(utf8Encode(noiseProtocolName(opts.pattern)));
    this.symmetric.mixHash(opts.prologue ?? EMPTY);

    // §7.1: every pre-message public key is mixed in, the initiator's first. A pattern that names a key this side has not got is a
    // programming error, not a wire error, and it must fail here rather than produce a handshake that cannot be completed.
    const initiatorKeys = pattern.preMessages.initiator;
    const responderKeys = pattern.preMessages.responder;
    for (const token of initiatorKeys) this.symmetric.mixHash(this.preMessageKey(token, 'initiator'));
    for (const token of responderKeys) this.symmetric.mixHash(this.preMessageKey(token, 'responder'));
  }

  /** True once the last message of the pattern has been written or read; `split()` is only valid then. */
  get isComplete(): boolean {
    return this.transport !== null;
  }

  /** The peer's static public key, once the pattern has carried it. */
  get remoteStatic(): Uint8Array | null {
    return this.rs ? this.rs.slice() : null;
  }

  /** The current `h`. After completion this is the handshake hash both sides derive the SAS from. */
  get handshakeHash(): Uint8Array {
    return this.symmetric.handshakeHash;
  }

  /** The two transport CipherStates plus the handshake hash. Throws unless the pattern has finished. */
  split(): HandshakeTransport {
    if (!this.transport) throw new NoiseError('sequence');
    return this.transport;
  }

  writeMessage(payload: Uint8Array = EMPTY): Uint8Array {
    if (!this.isMyTurn()) throw new NoiseError('sequence');
    const parts: Uint8Array[] = [];
    for (const token of this.tokens[this.messageIndex]) {
      switch (token) {
        case 'e': {
          const e = this.nextEphemeral();
          this.e = e;
          parts.push(e.publicKey);
          this.mixEphemeral(e.publicKey);
          break;
        }
        case 's': {
          if (!this.s) throw new NoiseError('bad-argument');
          parts.push(this.symmetric.encryptAndHash(this.s.publicKey));
          break;
        }
        default:
          this.mixDh(token);
      }
    }
    parts.push(this.symmetric.encryptAndHash(payload));
    this.advance();
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  readMessage(message: Uint8Array): Uint8Array {
    if (this.isMyTurn()) throw new NoiseError('sequence');
    let rest = message;
    const take = (n: number): Uint8Array => {
      if (rest.length < n) throw new NoiseError('malformed');
      const head = rest.subarray(0, n);
      rest = rest.subarray(n);
      return head;
    };
    for (const token of this.tokens[this.messageIndex]) {
      switch (token) {
        case 'e': {
          const re = take(DH_BYTES).slice();
          this.re = re;
          this.mixEphemeral(re);
          break;
        }
        case 's': {
          const sealed = take(this.symmetric.cipher.hasKey ? DH_BYTES + TAG_BYTES : DH_BYTES);
          const rs = this.symmetric.decryptAndHash(sealed).slice();
          if (rs.length !== DH_BYTES) throw new NoiseError('malformed');
          this.rs = rs;
          // Before the remaining tokens and before the payload: an unenrolled device gets no further than this.
          if (this.onRemoteStatic && !this.onRemoteStatic(rs)) throw new NoiseError('static-rejected');
          break;
        }
        default:
          this.mixDh(token);
      }
    }
    const payload = this.symmetric.decryptAndHash(rest);
    this.advance();
    return payload;
  }

  // -------------------------------------------------------------------------------------------------------------------------------

  private isMyTurn(): boolean {
    if (this.transport) return false;
    const initiatorWrites = this.messageIndex % 2 === 0;
    return initiatorWrites === (this.role === 'initiator');
  }

  private advance(): void {
    this.messageIndex++;
    if (this.messageIndex < this.tokens.length) return;
    const [c1, c2] = this.symmetric.split();
    this.transport = {
      send: this.role === 'initiator' ? c1 : c2,
      recv: this.role === 'initiator' ? c2 : c1,
      handshakeHash: this.symmetric.handshakeHash,
      remoteStatic: this.rs ? this.rs.slice() : null,
    };
    // The psk has done its work. It is never persisted (docs/REMOTE.md §4.1), so drop the copy this object holds.
    if (this.psk) {
      this.psk.fill(0);
      this.psk = null;
    }
  }

  /**
   * §9.3: in a PSK handshake the `e` token calls MixKey on the ephemeral public key as well as MixHash. Without it, two pairings
   * that reused a psk with the same statics would derive the same key for message 0's payload; with it, every session's chaining key
   * is unique from the first token. Pinned by the official `Noise_NNpsk0_25519_ChaChaPoly_SHA256` vector, which has an `e` on each
   * side — get this wrong in either direction and the handshake hash diverges immediately.
   */
  private mixEphemeral(publicKey: Uint8Array): void {
    this.symmetric.mixHash(publicKey);
    if (this.usesPsk) this.symmetric.mixKey(publicKey);
  }

  private mixDh(token: NoiseToken): void {
    const initiator = this.role === 'initiator';
    switch (token) {
      case 'ee':
        if (!this.e || !this.re) throw new NoiseError('sequence');
        this.symmetric.mixKey(dh(this.e.secretKey, this.re));
        break;
      case 'es':
        // The pairing is by role, not by who is sending: for the initiator "es" is its ephemeral against the responder's static.
        if (initiator) {
          if (!this.e || !this.rs) throw new NoiseError('sequence');
          this.symmetric.mixKey(dh(this.e.secretKey, this.rs));
        } else {
          if (!this.s || !this.re) throw new NoiseError('sequence');
          this.symmetric.mixKey(dh(this.s.secretKey, this.re));
        }
        break;
      case 'se':
        if (initiator) {
          if (!this.s || !this.re) throw new NoiseError('sequence');
          this.symmetric.mixKey(dh(this.s.secretKey, this.re));
        } else {
          if (!this.e || !this.rs) throw new NoiseError('sequence');
          this.symmetric.mixKey(dh(this.e.secretKey, this.rs));
        }
        break;
      case 'ss':
        if (!this.s || !this.rs) throw new NoiseError('sequence');
        this.symmetric.mixKey(dh(this.s.secretKey, this.rs));
        break;
      case 'psk':
        if (!this.psk) throw new NoiseError('bad-argument');
        this.symmetric.mixKeyAndHash(this.psk);
        break;
      default:
        throw new NoiseError('bad-argument');
    }
  }

  private nextEphemeral(): NoiseKeyPair {
    if (this.fixedEphemeralsUsed < this.fixedEphemerals.length) {
      return this.fixedEphemerals[this.fixedEphemeralsUsed++];
    }
    return generateKeyPair(this.randomBytes);
  }

  private preMessageKey(token: 'e' | 's', side: NoiseRole): Uint8Array {
    const mine = side === this.role;
    if (token === 's') {
      const key = mine ? this.s?.publicKey : this.rs;
      if (!key) throw new NoiseError('bad-argument');
      return key;
    }
    const key = mine ? this.e?.publicKey : this.re;
    if (!key) throw new NoiseError('bad-argument');
    return key;
  }
}
