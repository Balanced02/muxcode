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
