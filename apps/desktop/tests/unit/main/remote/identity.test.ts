// The Mac's long-term static key pair and the secret file under it (docs/REMOTE.md §4.1, §4.4).
//
// The interesting case is the unhappy one: a blob that will not decrypt — a keychain reset, a new Mac, a Migration Assistant move —
// must read as "nothing stored" and mint a new identity, which correctly invalidates every pin. The UI says so rather than showing an
// authentication failure the owner cannot interpret (§9).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RemoteIdentity } from '../../../../src/main/remote/identity';
import { readSecretFile, writeSecretFile } from '../../../../src/main/remote/secretFile';
import { fakeSecretCrypto } from '../../../setup/fakeSecrets';

const crypto = fakeSecretCrypto();
const randomBytes = (n: number) => new Uint8Array(n).fill(3);

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-remote-identity-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the static key pair', () => {
  it('is created once and read back after that', async () => {
    const first = await RemoteIdentity.load({ dir: path.join(dir, 'remote'), crypto, randomBytes });
    expect(first.created).toBe(true);
    expect(first.publicKey).toHaveLength(32);

    const again = await RemoteIdentity.load({ dir: path.join(dir, 'remote'), crypto, randomBytes: () => new Uint8Array(32).fill(9) });
    expect(again.created).toBe(false);
    expect([...again.publicKey]).toEqual([...first.publicKey]);
  });

  it('never writes the private key in plaintext, and keeps the file 0600 in a 0700 directory', async () => {
    const remote = path.join(dir, 'remote');
    const identity = await RemoteIdentity.load({ dir: remote, crypto, randomBytes });
    const file = path.join(remote, 'identity.enc');
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('sk');
    expect(raw).not.toContain(Buffer.from(identity.keyPair.secretKey).toString('base64'));
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(remote).mode & 0o777).toBe(0o700);
  });

  it('mints a new identity when the stored blob will not decrypt, rather than failing to start', async () => {
    const remote = path.join(dir, 'remote');
    const first = await RemoteIdentity.load({ dir: remote, crypto, randomBytes });
    fs.writeFileSync(path.join(remote, 'identity.enc'), 'this blob came from another Mac');

    const second = await RemoteIdentity.load({ dir: remote, crypto, randomBytes: () => new Uint8Array(32).fill(5) });
    expect(second.created).toBe(true);
    expect([...second.publicKey]).not.toEqual([...first.publicKey]);
  });
});

describe('the secret file', () => {
  it('round-trips, and reads an absent or corrupt file as nothing stored', async () => {
    const file = path.join(dir, 'remote', 'thing.enc');
    expect(await readSecretFile(file, crypto)).toBeUndefined();
    await writeSecretFile(file, '{"hello":"Harbor"}', crypto);
    expect(await readSecretFile(file, crypto)).toBe('{"hello":"Harbor"}');

    fs.writeFileSync(file, 'not a blob this Mac wrote');
    expect(await readSecretFile(file, crypto)).toBeUndefined();
  });

  it('leaves the previous blob intact when a write is interrupted', async () => {
    const file = path.join(dir, 'remote', 'thing.enc');
    await writeSecretFile(file, 'first', crypto);
    const failing = { encryptSecret: () => { throw new Error('safeStorage is unavailable'); }, decryptSecret: crypto.decryptSecret };
    await expect(writeSecretFile(file, 'second', failing)).rejects.toThrow();
    expect(await readSecretFile(file, crypto)).toBe('first');
    // And no temp file was left behind.
    expect(fs.readdirSync(path.join(dir, 'remote'))).toEqual(['thing.enc']);
  });
});
