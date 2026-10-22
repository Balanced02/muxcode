// The test double for `ElectronBindings.encryptSecret` / `decryptSecret` (docs/REMOTE.md §4.4).
//
// The real pair is Electron `safeStorage`, which needs a login keychain and therefore an Electron process. Tests build the whole
// service graph in plain node, so they pass this instead: a reversible transform that is **not** encryption and says so in its own
// output, so a blob written by a test can never be mistaken for one written by the app.
//
// It exists in tests/setup rather than tests/fixtures because it is typechecked with the rest of the suite; it is not a vitest setup
// file and nothing imports it automatically.

const PREFIX = 'muxcode-test-not-encrypted:';

export function fakeSecretCrypto(): { encryptSecret(plain: string): string; decryptSecret(cipher: string): string } {
  return {
    encryptSecret: (plain) => PREFIX + Buffer.from(plain, 'utf8').toString('base64'),
    decryptSecret: (cipher) => {
      if (!cipher.startsWith(PREFIX)) throw new Error('not a test secret blob');
      return Buffer.from(cipher.slice(PREFIX.length), 'base64').toString('utf8');
    },
  };
}

export interface LockableSecretCrypto {
  encryptSecret(plain: string): string;
  decryptSecret(cipher: string): string;
  /** True while the Mac is "locked": both methods throw, as `ElectronBindings` does when `safeStorage.isEncryptionAvailable()` is false. */
  locked: boolean;
  lock(): void;
  unlock(): void;
}

/**
 * `fakeSecretCrypto` for a Mac whose login keychain is locked, or whose Safe Storage prompt was denied: while `locked`, decrypting
 * what it wrote and encrypting anything new both throw, which is exactly what `index.ts` does (REMOTE.md §4.4). Starts locked.
 */
export function lockableSecretCrypto(o: { locked?: boolean } = {}): LockableSecretCrypto {
  const inner = fakeSecretCrypto();
  const crypto: LockableSecretCrypto = {
    locked: o.locked ?? true,
    lock: () => void (crypto.locked = true),
    unlock: () => void (crypto.locked = false),
    encryptSecret(plain) {
      if (crypto.locked) throw new Error('This Mac cannot store remote-control keys securely yet.');
      return inner.encryptSecret(plain);
    },
    decryptSecret(cipher) {
      if (crypto.locked) throw new Error('This Mac cannot read its stored remote-control keys.');
      return inner.decryptSecret(cipher);
    },
  };
  return crypto;
}
