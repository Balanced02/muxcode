// The Mac's long-term static key pair (docs/REMOTE.md §4.1, §4.4).
//
// One X25519 key pair, created the first time remote control is switched on and kept in `<userData>/remote/identity.enc`. Its
// **public** half is what the pairing QR carries and what every phone pins forever; the private half never leaves this process and
// is never logged. That pin is the whole reason an address need not be trusted: ARP spoofing, a poisoned `.local` answer or an evil
// twin can all *be* `192.168.1.24:7845`, and none of it helps, because `Noise_IK` cannot complete without this key (§1.1).
//
// There is deliberately no rotation and no expiry. Rotating would invalidate every pin at once, which is the same work as re-pairing
// every device, and the recovery for a compromised Mac is not a new key anyway (§1.3).

import path from 'node:path';
import { generateKeyPair, type NoiseKeyPair, type RandomBytes } from '@protocol/noise/handshake';
import { DH_BYTES } from '@protocol/noise/handshake';
import { fromBase64Url, toBase64Url } from '@protocol/noise/bytes';
import { readSecretFile, writeSecretFile, type SecretCrypto } from './secretFile';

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
}

/**
 * The Mac's identity. `load` returns the stored key pair, or creates and stores one; a stored blob that will not decrypt (a keychain
 * that moved machines) is treated as absent, which mints a new identity and — correctly — invalidates every pin. The caller says so
 * in the UI rather than showing an authentication failure (§9).
 */
export class RemoteIdentity {
  private constructor(
    readonly keyPair: NoiseKeyPair,
    /** True when this run created the key, i.e. every paired device has just been orphaned. */
    readonly created: boolean,
  ) {}

  /** The public half, as the QR carries it. */
  get publicKey(): Uint8Array {
    return this.keyPair.publicKey;
  }

  static async load(o: RemoteIdentityOptions): Promise<RemoteIdentity> {
    const file = path.join(o.dir, IDENTITY_FILE);
    const stored = await readSecretFile(file, o.crypto);
    const existing = stored === undefined ? undefined : parse(stored);
    if (existing) return new RemoteIdentity(existing, false);

    const keyPair = generateKeyPair(o.randomBytes);
    const body: IdentityFile = { version: 1, sk: toBase64Url(keyPair.secretKey) };
    await writeSecretFile(file, JSON.stringify(body), o.crypto);
    return new RemoteIdentity(keyPair, true);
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
