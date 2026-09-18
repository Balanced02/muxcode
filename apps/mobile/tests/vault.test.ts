// What this phone keeps, and how (docs/REMOTE.md §4.4, §4.3).
//
// The three rules worth holding onto: the key and the address are **one** record, a wipe leaves nothing behind, and a phone with
// no passcode still works and says so.

import { describe, expect, it } from 'vitest';

import {
  MARKER_KEY,
  VAULT_KEY,
  addressesToTry,
  chooseProtection,
  classifyVaultFailure,
  createVault,
  decodeMarker,
  decodeVault,
  encodeVault,
  rememberAddress,
  type Protection,
  type VaultBackend,
  type VaultRecord,
} from '@mobile/remote/vault';

const record: VaultRecord = {
  version: 1,
  sk: 'c2stYmFzZTY0dXJs',
  macStatic: 'bWFjLXN0YXRpYy1rZXk',
  host: '192.168.1.24',
  port: 7845,
  deviceId: 'phone-abcd1234',
  pairedAt: 1_700_000_000_000,
};

interface FakeStore {
  backend: VaultBackend;
  items: Map<string, { value: string; protection: Protection }>;
  /** Set to make the protected read throw, the way a cancelled prompt or an invalidated key does. */
  failRead?: unknown;
}

function fakeBackend(): FakeStore {
  const items = new Map<string, { value: string; protection: Protection }>();
  const fake: FakeStore = {
    items,
    backend: {
      async read(key, protection) {
        if (fake.failRead !== undefined && key === VAULT_KEY) throw fake.failRead;
        const found = items.get(key);
        if (!found) return null;
        // A protected entry is only readable when it is asked for the same way it was written: the fake enforces it because the
        // keychain does.
        if (found.protection !== protection) throw new Error('invalid access control');
        return found.value;
      },
      async write(key, value, protection) {
        items.set(key, { value, protection });
      },
      async remove(key) {
        items.delete(key);
      },
    },
  };
  return fake;
}

describe('choosing how the key is held', () => {
  it('asks for the device lock when there is one', () => {
    const chosen = chooseProtection({ hasHardware: true, isEnrolled: true });
    expect(chosen.protection).toBe('biometric');
    expect(chosen.note).toMatch(/Face ID/i);
  });

  it('still works on a phone with no passcode, and says what that means', () => {
    const noLock = chooseProtection({ hasHardware: true, isEnrolled: false });
    expect(noLock.protection).toBe('unprotected');
    // The owner has to be able to find out: an absent prompt they never see is not an explanation.
    expect(noLock.note).toMatch(/passcode/i);
    expect(noLock.note).toMatch(/never in a backup/i);

    const noSensor = chooseProtection({ hasHardware: false, isEnrolled: false });
    expect(noSensor.protection).toBe('unprotected');
    expect(noSensor.note).toMatch(/never in a backup/i);
  });
});

describe('the record', () => {
  it('round-trips', () => {
    expect(decodeVault(encodeVault(record))).toEqual(record);
  });

  it('refuses half a pairing rather than accepting it', () => {
    expect(decodeVault(undefined)).toBeUndefined();
    expect(decodeVault('not json')).toBeUndefined();
    expect(decodeVault(JSON.stringify({ ...record, sk: '' }))).toBeUndefined();
    expect(decodeVault(JSON.stringify({ ...record, macStatic: undefined }))).toBeUndefined();
    expect(decodeVault(JSON.stringify({ ...record, port: 0 }))).toBeUndefined();
    expect(decodeVault(JSON.stringify({ ...record, version: 2 }))).toBeUndefined();
  });

  it('ignores a field a newer build added', () => {
    expect(decodeVault(JSON.stringify({ ...record, somethingNew: true }))).toEqual(record);
  });

  it('remembers where the Mac has answered, newest first, and tries them in that order', () => {
    const moved = rememberAddress(record, { host: '10.0.0.8', port: 7845 });
    expect(moved.host).toBe('10.0.0.8');
    expect(moved.addresses?.[0]).toBe('10.0.0.8:7845');
    const again = rememberAddress(moved, { host: '192.168.1.24', port: 7845 });
    expect(again.addresses).toEqual(['192.168.1.24:7845', '10.0.0.8:7845']);
    // The last-known address is first and is never repeated further down the list.
    expect(addressesToTry(again)).toEqual([
      { host: '192.168.1.24', port: 7845 },
      { host: '10.0.0.8', port: 7845 },
    ]);
  });

  it('caps how many addresses it will keep', () => {
    let moved = record;
    for (let i = 0; i < 8; i += 1) moved = rememberAddress(moved, { host: `192.168.1.${i}`, port: 7845 });
    expect(moved.addresses?.length).toBeLessThanOrEqual(4);
  });
});

describe('the vault', () => {
  it('writes the key and the marker, and reads them back with the protection it chose', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.save(record, 'biometric');

    expect(fake.items.get(VAULT_KEY)?.protection).toBe('biometric');
    // The marker is unprotected on purpose: "is a Mac paired?" must be answerable without a Face ID prompt.
    expect(fake.items.get(MARKER_KEY)?.protection).toBe('unprotected');
    expect(decodeMarker(fake.items.get(MARKER_KEY)?.value)).toEqual({ paired: true, protection: 'biometric' });

    const opened = await vault.open();
    expect(opened).toEqual({ ok: true, record });
  });

  it('reads the protection off the marker, so a fresh process asks the keychain the right way', async () => {
    const fake = fakeBackend();
    await createVault(fake.backend).save(record, 'unprotected');

    const reopened = createVault(fake.backend);
    // Without the marker first, the default would be `biometric` and the fake — like the keychain — would refuse the read.
    expect(await reopened.marker()).toMatchObject({ protection: 'unprotected' });
    expect(await reopened.open()).toEqual({ ok: true, record });
  });

  it('stamps the cold sync without touching the key', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.save(record, 'biometric');
    const before = fake.items.get(VAULT_KEY)?.value;
    await vault.markSynced(1_700_000_123_000);
    expect(fake.items.get(VAULT_KEY)?.value).toBe(before);
    expect(await vault.marker()).toMatchObject({ lastSyncedAt: 1_700_000_123_000 });
  });

  it('leaves nothing behind on a wipe', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.save(record, 'biometric');
    await vault.wipe();
    expect(fake.items.size).toBe(0);
    expect(await vault.marker()).toBeUndefined();
    expect(await vault.open()).toEqual({ ok: false, reason: 'empty' });
  });

  it('tells a cancelled prompt from a key that can never be read again', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.save(record, 'biometric');

    fake.failRead = new Error('User canceled the authentication');
    expect(await vault.open()).toEqual({ ok: false, reason: 'locked' });

    fake.failRead = new Error('Key permanently invalidated');
    expect(await vault.open()).toEqual({ ok: false, reason: 'unreadable' });

    // A value that is there and will not decode is past retrying too.
    fake.failRead = undefined;
    fake.items.set(VAULT_KEY, { value: '{', protection: 'biometric' });
    expect(await vault.open()).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('resolves an ambiguous failure towards the cheap mistake', () => {
    // `locked` costs a second tap; `unreadable` offers to throw the pairing away. Guessing must land on the first.
    expect(classifyVaultFailure(new Error('something went wrong'))).toBe('locked');
    expect(classifyVaultFailure(undefined)).toBe('locked');
    expect(classifyVaultFailure({ code: 'ERR_KEYPERMANENTLYINVALIDATED' })).toBe('unreadable');
  });
});
