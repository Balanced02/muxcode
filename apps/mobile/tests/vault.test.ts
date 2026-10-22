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
  encodeMarker,
  encodeVault,
  parseAddress,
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

describe('the marker', () => {
  it('round-trips the last-seen address', () => {
    const marker = { paired: true as const, protection: 'unprotected' as const, lastSyncedAt: 1_700_000_000_000, seen: '192.168.1.60:7845' };
    expect(decodeMarker(encodeMarker(marker))).toEqual(marker);
  });

  it('reads a marker from before the field existed', () => {
    expect(decodeMarker(JSON.stringify({ paired: true, protection: 'biometric', lastSyncedAt: 5 }))).toEqual({
      paired: true,
      protection: 'biometric',
      lastSyncedAt: 5,
    });
  });

  it('drops a `seen` that is not an address rather than failing the marker, and ignores fields it does not know', () => {
    for (const seen of [42, '', 'nowhere', '192.168.1.60:0', '192.168.1.60:99999', '192.168.1.60:x', ':7845', null, ['a:1']]) {
      expect(decodeMarker(JSON.stringify({ paired: true, protection: 'biometric', seen, somethingNew: true })), String(seen)).toEqual({
        paired: true,
        protection: 'biometric',
      });
    }
  });

  it('reads an address back into its parts, and nothing else', () => {
    expect(parseAddress('192.168.1.24:7845')).toEqual({ host: '192.168.1.24', port: 7845 });
    expect(parseAddress('[fe80::1]:7845')).toEqual({ host: '[fe80::1]', port: 7845 });
    expect(parseAddress('192.168.1.24')).toBeUndefined();
    expect(parseAddress('192.168.1.24:0')).toBeUndefined();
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

  it('remembers where the Mac was seen in the marker alone, with no prompt and no write to the key', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.save(record, 'biometric');
    const protectedBefore = fake.items.get(VAULT_KEY);

    await vault.rememberSeen({ host: '192.168.1.60', port: 52_731 });

    // The protected record is byte for byte what it was: writing it is the Face ID or fingerprint prompt, on both platforms.
    expect(fake.items.get(VAULT_KEY)).toEqual(protectedBefore);
    const marker = decodeMarker(fake.items.get(MARKER_KEY)?.value);
    expect(marker).toEqual({ paired: true, protection: 'biometric', seen: '192.168.1.60:52731' });
    expect(fake.items.get(MARKER_KEY)?.protection).toBe('unprotected');
    // ...and a fresh process reads it before anything is unlocked.
    expect(await createVault(fake.backend).marker()).toMatchObject({ seen: '192.168.1.60:52731' });
  });

  it('keeps `seen` when the cold sync is stamped, and `lastSyncedAt` when the sighting is', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.save(record, 'unprotected');
    await vault.rememberSeen({ host: '10.0.0.8', port: 7845 });
    await vault.markSynced(1_700_000_123_000);
    expect(await vault.marker()).toEqual({ paired: true, protection: 'unprotected', seen: '10.0.0.8:7845', lastSyncedAt: 1_700_000_123_000 });

    await vault.rememberSeen({ host: '10.0.0.9', port: 7845 });
    expect(await vault.marker()).toEqual({ paired: true, protection: 'unprotected', seen: '10.0.0.9:7845', lastSyncedAt: 1_700_000_123_000 });
  });

  it('keeps both fields when the two writes land together, as they do on every connect', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.save(record, 'biometric');
    await Promise.all([vault.rememberSeen({ host: '10.0.0.8', port: 7845 }), vault.markSynced(1_700_000_123_000)]);
    expect(await createVault(fake.backend).marker()).toMatchObject({ seen: '10.0.0.8:7845', lastSyncedAt: 1_700_000_123_000 });
  });

  it('carries `seen` across a restart into the next stamp', async () => {
    const fake = fakeBackend();
    await createVault(fake.backend).save(record, 'unprotected');
    await createVault(fake.backend).rememberSeen({ host: '10.0.0.8', port: 7845 });

    // A new process: the vault has not read the marker yet when the first cold sync lands.
    const later = createVault(fake.backend);
    await later.markSynced(1_700_000_999_000);
    expect(decodeMarker(fake.items.get(MARKER_KEY)?.value)).toMatchObject({ seen: '10.0.0.8:7845', lastSyncedAt: 1_700_000_999_000 });
  });

  it('forgets the sighting with the pairing, and a late write cannot bring the pairing back', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.save(record, 'biometric');
    await vault.rememberSeen({ host: '10.0.0.8', port: 7845 });
    await vault.wipe();

    // A cold sync or a sighting that finishes after the wipe would otherwise write a marker saying paired over nothing.
    await vault.rememberSeen({ host: '10.0.0.8', port: 7845 });
    await vault.markSynced(1_700_000_123_000);
    expect(fake.items.size).toBe(0);

    await vault.save(record, 'biometric');
    expect(await vault.marker()).toEqual({ paired: true, protection: 'biometric' });
  });

  it('does not make an unpaired phone look paired', async () => {
    const fake = fakeBackend();
    const vault = createVault(fake.backend);
    await vault.rememberSeen({ host: '10.0.0.8', port: 7845 });
    expect(fake.items.size).toBe(0);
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
