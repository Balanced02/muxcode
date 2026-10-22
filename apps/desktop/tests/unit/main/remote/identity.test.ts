// The Mac's long-term static key pair and the secret file under it (docs/REMOTE.md §4.1, §4.4).
//
// The interesting case is the unhappy one: a blob that will not decrypt — a keychain reset, a new Mac, a Migration Assistant move —
// still mints a new identity so remote control keeps working, which correctly invalidates every pin. But the blob it replaces is set
// aside rather than overwritten, and the identity says so, because a key that changed silently looks, from every paired phone, like
// a Mac that has stopped answering. The UI says so rather than showing an authentication failure the owner cannot interpret (§9).
//
// The other unhappy case is a blob that will not decrypt because the keychain is LOCKED: it is perfectly good, and the same lock stops
// a replacement being encrypted. The old blob moves aside only once its replacement is encrypted, so that Mac keeps its key (§4.4).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RemoteIdentity } from '../../../../src/main/remote/identity';
import { SecretsUnavailableError, readSecret, readSecretFile, sealSecret, setAsideUnreadable, writeSecretFile } from '../../../../src/main/remote/secretFile';
import { fakeSecretCrypto, lockableSecretCrypto } from '../../../setup/fakeSecrets';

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

  it('does not call a first run a replacement, and leaves nothing beside the file', async () => {
    const remote = path.join(dir, 'remote');
    const first = await RemoteIdentity.load({ dir: remote, crypto, randomBytes });
    expect(first.created).toBe(true);
    expect(first.replacedUnreadable).toBe(false);
    await RemoteIdentity.load({ dir: remote, crypto, randomBytes });
    expect(fs.readdirSync(remote)).toEqual(['identity.enc']);
  });

  it('mints a new identity when the stored blob will not decrypt, and sets the old one aside rather than overwriting it', async () => {
    const remote = path.join(dir, 'remote');
    const first = await RemoteIdentity.load({ dir: remote, crypto, randomBytes });
    const foreign = 'this blob came from another Mac';
    fs.writeFileSync(path.join(remote, 'identity.enc'), foreign);

    const second = await RemoteIdentity.load({ dir: remote, crypto, randomBytes: () => new Uint8Array(32).fill(5), now: () => 1_700_000_000_123 });
    expect(second.created).toBe(true);
    expect(second.replacedUnreadable).toBe(true);
    expect([...second.publicKey]).not.toEqual([...first.publicKey]);

    // The blob it could not read is still there, byte for byte, under a name that says what it is and when.
    expect(fs.readdirSync(remote).sort()).toEqual(['identity.enc', 'identity.enc.unreadable-1700000000123']);
    expect(fs.readFileSync(path.join(remote, 'identity.enc.unreadable-1700000000123'), 'utf8')).toBe(foreign);

    // And the new key was stored in its place, so the next run reads it back and sets nothing aside.
    const third = await RemoteIdentity.load({ dir: remote, crypto, randomBytes: () => new Uint8Array(32).fill(8) });
    expect(third.created).toBe(false);
    expect(third.replacedUnreadable).toBe(false);
    expect([...third.publicKey]).toEqual([...second.publicKey]);
    expect(fs.readdirSync(remote)).toHaveLength(2);
  });

  it('treats a blob that decrypts to something that is not a key the same way', async () => {
    const remote = path.join(dir, 'remote');
    await writeSecretFile(path.join(remote, 'identity.enc'), '{"version":1,"sk":"AAAA"}', crypto);

    const identity = await RemoteIdentity.load({ dir: remote, crypto, randomBytes, now: () => 42 });
    expect(identity.created).toBe(true);
    expect(identity.replacedUnreadable).toBe(true);
    expect(fs.existsSync(path.join(remote, 'identity.enc.unreadable-42'))).toBe(true);
  });

  it('treats an empty file as unreadable, not as absent', async () => {
    const remote = path.join(dir, 'remote');
    fs.mkdirSync(remote, { recursive: true });
    fs.writeFileSync(path.join(remote, 'identity.enc'), '');

    const identity = await RemoteIdentity.load({ dir: remote, crypto, randomBytes, now: () => 7 });
    expect(identity.replacedUnreadable).toBe(true);
    expect(fs.existsSync(path.join(remote, 'identity.enc.unreadable-7'))).toBe(true);
  });
});

describe('a key that cannot be unlocked right now', () => {
  it('stays where it is when the new one cannot be encrypted either, and is read again once the Mac is unlocked', async () => {
    const remote = path.join(dir, 'remote');
    const first = await RemoteIdentity.load({ dir: remote, crypto, randomBytes });
    const file = path.join(remote, 'identity.enc');
    const stored = fs.readFileSync(file, 'utf8');

    const mac = lockableSecretCrypto();
    await expect(RemoteIdentity.load({ dir: remote, crypto: mac, randomBytes: () => new Uint8Array(32).fill(5), now: () => 1_700_000_000_123 }))
      .rejects.toBeInstanceOf(SecretsUnavailableError);
    // Not renamed, not rewritten, and nothing left beside it: this is the file the next launch has to be able to read.
    expect(fs.readdirSync(remote)).toEqual(['identity.enc']);
    expect(fs.readFileSync(file, 'utf8')).toBe(stored);

    mac.unlock();
    const again = await RemoteIdentity.load({ dir: remote, crypto: mac, randomBytes: () => new Uint8Array(32).fill(9) });
    expect(again.created).toBe(false);
    expect(again.replacedUnreadable).toBe(false);
    expect([...again.publicKey]).toEqual([...first.publicKey]);
    expect(fs.readdirSync(remote)).toEqual(['identity.enc']);
  });

  it('encrypts the new key before it moves the unreadable blob, not after', async () => {
    const remote = path.join(dir, 'remote');
    fs.mkdirSync(remote, { recursive: true });
    const file = path.join(remote, 'identity.enc');
    fs.writeFileSync(file, 'this blob came from another Mac');

    const seen: { blobStillInPlace: boolean; asideCount: number }[] = [];
    const watching = {
      encryptSecret(plain: string): string {
        seen.push({ blobStillInPlace: fs.readFileSync(file, 'utf8') === 'this blob came from another Mac', asideCount: fs.readdirSync(remote).filter((f) => f.includes('.unreadable-')).length });
        return crypto.encryptSecret(plain);
      },
      decryptSecret: crypto.decryptSecret,
    };
    const identity = await RemoteIdentity.load({ dir: remote, crypto: watching, randomBytes, now: () => 99 });

    expect(identity.replacedUnreadable).toBe(true);
    // Every encryption happened while the old blob was still under its own name and nothing had been set aside yet.
    expect(seen).toEqual([{ blobStillInPlace: true, asideCount: 0 }]);
    expect(fs.readFileSync(path.join(remote, 'identity.enc.unreadable-99'), 'utf8')).toBe('this blob came from another Mac');
  });

  it('keeps a blob that is not a key where it is, too, when the replacement cannot be encrypted', async () => {
    const remote = path.join(dir, 'remote');
    await writeSecretFile(path.join(remote, 'identity.enc'), '{"version":1,"sk":"AAAA"}', crypto);
    const stored = fs.readFileSync(path.join(remote, 'identity.enc'), 'utf8');

    await expect(RemoteIdentity.load({ dir: remote, crypto: lockableSecretCrypto(), randomBytes })).rejects.toBeInstanceOf(SecretsUnavailableError);
    expect(fs.readdirSync(remote)).toEqual(['identity.enc']);
    expect(fs.readFileSync(path.join(remote, 'identity.enc'), 'utf8')).toBe(stored);
  });

  it('writes nothing on a first run that cannot be encrypted, so the next one is still a first run', async () => {
    const remote = path.join(dir, 'remote');
    await expect(RemoteIdentity.load({ dir: remote, crypto: lockableSecretCrypto(), randomBytes })).rejects.toBeInstanceOf(SecretsUnavailableError);
    expect(fs.readdirSync(remote)).toEqual([]);
    const later = await RemoteIdentity.load({ dir: remote, crypto, randomBytes });
    expect(later.created).toBe(true);
    expect(later.replacedUnreadable).toBe(false);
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

  it('tells a missing file from one that is there and unreadable', async () => {
    const file = path.join(dir, 'remote', 'thing.enc');
    expect(await readSecret(file, crypto)).toEqual({ state: 'missing' });

    await writeSecretFile(file, 'Harbor', crypto);
    expect(await readSecret(file, crypto)).toEqual({ state: 'ok', plain: 'Harbor' });

    fs.writeFileSync(file, 'not a blob this Mac wrote');
    expect(await readSecret(file, crypto)).toEqual({ state: 'unreadable' });
    fs.writeFileSync(file, '  \n');
    expect(await readSecret(file, crypto)).toEqual({ state: 'unreadable' });

    // A directory where the file should be cannot be read either, and is not "missing".
    const odd = path.join(dir, 'remote', 'odd.enc');
    fs.mkdirSync(odd);
    expect(await readSecret(odd, crypto)).toEqual({ state: 'unreadable' });
  });

  it('sets an unreadable file aside under a name that carries the time, and never deletes it', async () => {
    const file = path.join(dir, 'remote', 'thing.enc');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not a blob this Mac wrote');

    const aside = await setAsideUnreadable(file, 1_700_000_000_000);
    expect(aside).toBe(`${file}.unreadable-1700000000000`);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readFileSync(aside!, 'utf8')).toBe('not a blob this Mac wrote');

    // Nothing to set aside is not an error: it reports that it did nothing.
    expect(await setAsideUnreadable(file, 1_700_000_000_001)).toBeUndefined();
  });

  it('says a refused encryption is the Mac being locked, with the cause kept and nothing written', async () => {
    const mac = lockableSecretCrypto();
    expect(() => sealSecret('Harbor', mac)).toThrow(SecretsUnavailableError);
    expect(() => sealSecret('Harbor', mac)).toThrow(/could not unlock its key on this Mac/);
    // The class the log names, and the cause underneath it for whoever debugs it.
    let thrown: unknown;
    try {
      sealSecret('Harbor', mac);
    } catch (e) {
      thrown = e;
    }
    expect((thrown as Error).name).toBe('SecretsUnavailable');
    expect(((thrown as Error).cause as Error).message).toMatch(/cannot store remote-control keys/);

    const file = path.join(dir, 'remote', 'thing.enc');
    await expect(writeSecretFile(file, 'Harbor', mac)).rejects.toBeInstanceOf(SecretsUnavailableError);
    expect(fs.readdirSync(path.join(dir, 'remote'))).toEqual([]);
  });

  it('sets the old blob aside in the same write, after the new one is encrypted and not before', async () => {
    const file = path.join(dir, 'remote', 'thing.enc');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not a blob this Mac wrote');

    // Refused: the old blob is where it was.
    await expect(writeSecretFile(file, 'new', lockableSecretCrypto(), 5)).rejects.toThrow();
    expect(fs.readdirSync(path.dirname(file))).toEqual(['thing.enc']);
    expect(fs.readFileSync(file, 'utf8')).toBe('not a blob this Mac wrote');

    // Accepted: the old blob is under its new name and the new one is in place.
    await writeSecretFile(file, 'new', crypto, 5);
    expect(fs.readdirSync(path.dirname(file)).sort()).toEqual(['thing.enc', 'thing.enc.unreadable-5']);
    expect(fs.readFileSync(`${file}.unreadable-5`, 'utf8')).toBe('not a blob this Mac wrote');
    expect(await readSecretFile(file, crypto)).toBe('new');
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
