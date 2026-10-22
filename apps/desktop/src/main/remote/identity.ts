// The Mac's long-term static key pair (docs/REMOTE.md §4.1, §4.4).
//
// One X25519 key pair, created the first time remote control is switched on and kept in `<userData>/remote/identity.enc`. Its
// **public** half is what the pairing QR carries and what every phone pins forever; the private half never leaves this process and
// is never logged. That pin is the whole reason an address need not be trusted: ARP spoofing, a poisoned `.local` answer or an evil
// twin can all *be* `192.168.1.24:7845`, and none of it helps, because `Noise_IK` cannot complete without this key (§1.1).
//
// There is deliberately no rotation and no expiry. Rotating would invalidate every pin at once, which is the same work as re-pairing
// every device, and the recovery for a compromised Mac is not a new key anyway (§1.3).
//
// The one way a key is ever lost is the file becoming unreadable: a login keychain that moved machines or was reset. Remote control
// must still work then, so a new key is made — but never over the unreadable blob. That is renamed to
// `identity.enc.unreadable-<epochMs>`, and `replacedUnreadable` tells the caller, which says so on screen: a Mac whose key silently
// changed looks, from every paired phone, like a Mac that has stopped answering.
//
// A LOCKED keychain fails to decrypt too, and that blob is perfectly good. It is told apart by the one thing a lock also prevents:
// encrypting. The new body is encrypted BEFORE the old blob is moved (secretFile.ts), so a Mac that cannot encrypt keeps its file where
// it is, `load` throws `SecretsUnavailableError`, and the next launch, or the next switch-on, with the keychain back reads the same key.

import path from 'node:path';
import { generateKeyPair, type NoiseKeyPair, type RandomBytes } from '@protocol/noise/handshake';
import { DH_BYTES } from '@protocol/noise/handshake';
import { fromBase64Url, toBase64Url } from '@protocol/noise/bytes';
import { readSecret, writeSecretFile, type SecretCrypto } from './secretFile';

export const IDENTITY_FILE = 'identity.enc';

interface IdentityFile {
  version: 1;
  /** base64url of the 32-byte X25519 private key. */
  sk: string;
}

export interface RemoteIdentityOptions {
  /** `<userData>/remote`. */
  dir: string;
  crypto: SecretCrypto;
  randomBytes: RandomBytes;
  /** Names an unreadable file that is set aside (epoch ms). Default `Date.now`. */
  now?: () => number;
}

/**
 * The Mac's identity. `load` returns the stored key pair, or creates and stores one. A stored blob that will not decrypt (a keychain
 * that moved machines) is set aside rather than overwritten, and a new identity is minted — which correctly invalidates every pin.
 * The caller says so in the UI rather than showing an authentication failure (§9).
 */
export class RemoteIdentity {
  private constructor(
    readonly keyPair: NoiseKeyPair,
    /** True when this run created the key, i.e. every paired device has just been orphaned. */
    readonly created: boolean,
    /**
     * True when `created` because a stored identity existed and could not be used, so it was renamed aside. Distinct from a first
     * run: nobody is orphaned by a first run, and somebody almost certainly is by this.
     */
    readonly replacedUnreadable: boolean = false,
  ) {}

  /** The public half, as the QR carries it. */
  get publicKey(): Uint8Array {
    return this.keyPair.publicKey;
  }

  /**
   * Rejects with `SecretsUnavailableError`, with the stored file untouched, when a new key is needed and cannot be encrypted: a Mac
   * whose keychain is locked or whose Safe Storage prompt was denied. The caller lands in its error phase and tries again later.
   */
  static async load(o: RemoteIdentityOptions): Promise<RemoteIdentity> {
    const file = path.join(o.dir, IDENTITY_FILE);
    const read = await readSecret(file, o.crypto);
    const existing = read.state === 'ok' ? parse(read.plain) : undefined;
    if (existing) return new RemoteIdentity(existing, false);

    // Present but unusable: it decrypted to something that is not a key just as much as it failed to decrypt. Either way it is moved
    // out of the way — by the write below, once the new key is encrypted and on disk beside it, and not a moment before.
    const unreadable = read.state !== 'missing';

    const keyPair = generateKeyPair(o.randomBytes);
    const body: IdentityFile = { version: 1, sk: toBase64Url(keyPair.secretKey) };
    await writeSecretFile(file, JSON.stringify(body), o.crypto, unreadable ? (o.now ?? Date.now)() : undefined);
    return new RemoteIdentity(keyPair, true, unreadable);
  }
}

function parse(plain: string): NoiseKeyPair | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(plain);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object') return undefined;
  const sk = (raw as { sk?: unknown }).sk;
  if (typeof sk !== 'string') return undefined;
  const secretKey = fromBase64Url(sk);
  if (!secretKey || secretKey.length !== DH_BYTES) return undefined;
  // The public key is derived rather than stored: one fewer field that could disagree with the other.
  return generateKeyPair(() => secretKey);
}
