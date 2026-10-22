// The device registry (docs/REMOTE.md §3.4, §4.3, §4.4): the pin, the capability expiry, revocation, and the promise that none of it
// is ever written in plaintext. No sockets and no crypto — the handshake that uses the pin is the next stage's to test.
//
// Placeholder data only (Alex, Harbor/Tempo, /Users/alex).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CAP_TTL_MS, capActive } from '@protocol/policy';
import { DEVICE_IDLE_REVOKE_MS, DeviceRegistry, MAX_PAIRED_DEVICES } from '../../../../src/main/remote/devices';
import { SecretsUnavailableError, writeSecretFile } from '../../../../src/main/remote/secretFile';
import { fakeSecretCrypto, lockableSecretCrypto } from '../../../setup/fakeSecrets';

const crypto = fakeSecretCrypto();

let dir: string;
let now = 1_700_000_000_000;

function key(seed: number): Uint8Array {
  return new Uint8Array(32).fill(seed);
}

function registry(): DeviceRegistry {
  return new DeviceRegistry({ dir, crypto, now: () => now });
}

async function withOneDevice(): Promise<DeviceRegistry> {
  const r = registry();
  await r.load();
  await r.add({ id: 'dev-1', staticKey: key(1), name: 'Alex iPhone', platform: 'ios', app: '1.0.0 (1)' });
  return r;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-remote-devices-'));
  now = 1_700_000_000_000;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('pairing a device into the registry', () => {
  it('grants read and prompt and nothing else, and survives a reload', async () => {
    const r = await withOneDevice();
    const [view] = r.views();
    expect(view?.caps).toEqual({ write: false, shell: false, bypass: false, rules: false });
    expect(view?.capsUntil).toBeUndefined();
    expect(view?.connected).toBe(false);

    const again = registry();
    await again.load();
    expect(again.views().map((d) => d.name)).toEqual(['Alex iPhone']);
    expect(again.findByStaticKey(key(1))?.id).toBe('dev-1');
  });

  it('never writes the registry in plaintext', async () => {
    await withOneDevice();
    const raw = fs.readFileSync(path.join(dir, 'devices.enc'), 'utf8');
    expect(raw).not.toContain('Alex iPhone');
    expect(raw).not.toContain('dev-1');
    expect(raw).not.toContain('staticKey');
  });

  it('writes 0600 inside a 0700 directory', async () => {
    await withOneDevice();
    expect(fs.statSync(path.join(dir, 'devices.enc')).mode & 0o777).toBe(0o600);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('re-pairing the same key replaces the record rather than adding a second one', async () => {
    const r = await withOneDevice();
    await r.setCapabilities('dev-1', { write: true });
    await r.add({ id: 'dev-2', staticKey: key(1), name: 'Alex iPhone', platform: 'ios' });
    expect(r.views()).toHaveLength(1);
    // Re-pairing drops every capability: pairing grants read and prompt, whatever the previous record said.
    expect(r.views()[0]?.caps.write).toBe(false);
  });

  it(`refuses a ninth device`, async () => {
    const r = registry();
    await r.load();
    for (let i = 1; i <= MAX_PAIRED_DEVICES; i++) {
      await r.add({ id: `dev-${i}`, staticKey: key(i), name: `Device ${i}`, platform: 'ios' });
    }
    await expect(r.add({ id: 'dev-9', staticKey: key(99), name: 'One too many', platform: 'android' })).rejects.toThrow(/Revoke one/);
  });
});

describe('capabilities', () => {
  it('arms with an expiry and lapses on its own after eight hours', async () => {
    const r = await withOneDevice();
    const armed = await r.setCapabilities('dev-1', { shell: true });
    expect(armed.capsUntil).toBe(now + CAP_TTL_MS);
    expect(capActive(armed, 'shell', now)).toBe(true);

    // The policy stops honouring it the moment it expires, before anything on disk has changed.
    expect(capActive(armed, 'shell', now + CAP_TTL_MS + 1)).toBe(false);

    now += CAP_TTL_MS + 1;
    const expired = await r.expireCapabilities(now);
    expect(expired.map((d) => d.id)).toEqual(['dev-1']);
    expect(r.get('dev-1')?.caps.shell).toBe(false);
    expect(r.get('dev-1')?.capsUntil).toBeUndefined();
  });

  it('restarts the countdown when another bit is armed, and clears it when the last goes off', async () => {
    const r = await withOneDevice();
    await r.setCapabilities('dev-1', { shell: true });
    now += 60_000;
    const more = await r.setCapabilities('dev-1', { write: true });
    expect(more.capsUntil).toBe(now + CAP_TTL_MS);

    const off = await r.setCapabilities('dev-1', { shell: false, write: false });
    expect(off.capsUntil).toBeUndefined();
    expect(capActive(off, 'write', now)).toBe(false);
  });

  it('fails closed on a stored record with a capability on and no expiry', async () => {
    const r = await withOneDevice();
    // A record nobody armed through the UI: hand-built, or a blob someone edited.
    const file = path.join(dir, 'devices.enc');
    const stored = JSON.parse(crypto.decryptSecret(fs.readFileSync(file, 'utf8'))) as { devices: Record<string, unknown>[] };
    stored.devices[0]!.caps = { write: true, shell: true, bypass: true, rules: true };
    delete stored.devices[0]!.capsUntil;
    fs.writeFileSync(file, crypto.encryptSecret(JSON.stringify(stored)));

    const reloaded = registry();
    await reloaded.load();
    expect(reloaded.get('dev-1')?.caps).toEqual({ write: false, shell: false, bypass: false, rules: false });
  });
});

describe('revocation', () => {
  it('makes an unknown key and a revoked key indistinguishable', async () => {
    const r = await withOneDevice();
    expect(r.findByStaticKey(key(1))?.id).toBe('dev-1');
    await r.revoke('dev-1');
    // Both are simply "no device": the handshake fails at the same byte and closes 4403 either way (§1.1).
    expect(r.findByStaticKey(key(1))).toBeUndefined();
    expect(r.findByStaticKey(key(2))).toBeUndefined();
    expect(r.views()).toHaveLength(0);
  });

  it('cannot be waited out: the tombstone survives a reload', async () => {
    const r = await withOneDevice();
    await r.revoke('dev-1');
    const again = registry();
    await again.load();
    expect(again.findByStaticKey(key(1))).toBeUndefined();
    expect(again.get('dev-1')?.revokedAt).toBe(now);
  });

  it('revokes a device that has not connected for thirty days', async () => {
    const r = await withOneDevice();
    await r.add({ id: 'dev-2', staticKey: key(2), name: 'Alex iPad', platform: 'ios' });
    now += DEVICE_IDLE_REVOKE_MS + 1;
    await r.touch('dev-2');                       // dev-2 just handshook; dev-1 has not been seen since it paired
    const stale = await r.pruneStale(now);
    expect(stale.map((d) => d.id)).toEqual(['dev-1']);
    expect(r.views().map((d) => d.id)).toEqual(['dev-2']);
  });
});

describe('a registry that cannot be read', () => {
  it('is set aside, not overwritten, and reads as no devices so remote access keeps working', async () => {
    await withOneDevice();
    const file = path.join(dir, 'devices.enc');
    fs.writeFileSync(file, 'this blob came from another Mac');

    const r = registry();
    await r.load();
    expect(r.list()).toEqual([]);
    expect(r.replacedUnreadable).toBe(true);
    // Renamed, byte for byte, with the time it happened in the name: the next save has nothing of the old blob to replace.
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readFileSync(`${file}.unreadable-${now}`, 'utf8')).toBe('this blob came from another Mac');

    // The registry works after it, and what it writes is a new file beside the old one.
    await r.add({ id: 'dev-2', staticKey: key(2), name: 'Alex iPad', platform: 'ios' });
    expect(fs.readdirSync(dir).sort()).toEqual(['devices.enc', `devices.enc.unreadable-${now}`]);
    const again = registry();
    await again.load();
    expect(again.views().map((d) => d.id)).toEqual(['dev-2']);
    expect(again.replacedUnreadable).toBe(false);
  });

  it('sets aside a blob that decrypts to something that is not a registry too', async () => {
    const r0 = registry();
    await writeSecretFile(path.join(dir, 'devices.enc'), 'this is not JSON', crypto);
    await r0.load();
    expect(r0.replacedUnreadable).toBe(true);
    expect(fs.existsSync(path.join(dir, `devices.enc.unreadable-${now}`))).toBe(true);

    await writeSecretFile(path.join(dir, 'devices.enc'), '{"version":1}', crypto);
    const r1 = registry();
    now += 1;
    await r1.load();
    expect(r1.replacedUnreadable).toBe(true);
    expect(fs.existsSync(path.join(dir, `devices.enc.unreadable-${now}`))).toBe(true);
  });

  it('does not call an absent registry unreadable, or an empty one', async () => {
    const r = registry();
    await r.load();
    expect(r.replacedUnreadable).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);

    await writeSecretFile(path.join(dir, 'devices.enc'), '{"version":1,"devices":[]}', crypto);
    const again = registry();
    await again.load();
    expect(again.replacedUnreadable).toBe(false);
    expect(fs.readdirSync(dir)).toEqual(['devices.enc']);
  });
});

describe('a registry that cannot be unlocked right now', () => {
  const listing = () => fs.readdirSync(dir).sort();

  it('is left where it is, loads nothing and refuses every write while the Mac is locked', async () => {
    await withOneDevice();
    const file = path.join(dir, 'devices.enc');
    const stored = fs.readFileSync(file, 'utf8');

    // Decrypting fails, and so does encrypting the empty registry that would take its place: the blob is not touched.
    const mac = lockableSecretCrypto();
    const r = new DeviceRegistry({ dir, crypto: mac, now: () => now });
    await r.load();
    expect(r.held).toBe(true);
    expect(r.replacedUnreadable).toBe(false);
    expect(r.list()).toEqual([]);
    expect(listing()).toEqual(['devices.enc']);
    expect(fs.readFileSync(file, 'utf8')).toBe(stored);

    // Nothing may write the empty list over it, whichever mutator asks — including the ones that run at every launch.
    await expect(r.add({ id: 'dev-2', staticKey: key(2), name: 'Alex iPad', platform: 'ios' })).rejects.toBeInstanceOf(SecretsUnavailableError);
    expect(fs.readFileSync(file, 'utf8')).toBe(stored);
    // …and the refusal came before the memory changed, so a refused pairing is not half in the list.
    expect(r.list()).toEqual([]);
    expect(await r.pruneStale(now + DEVICE_IDLE_REVOKE_MS * 2)).toEqual([]);
    expect(listing()).toEqual(['devices.enc']);
  });

  it('is read again, devices and all, by the next load once the Mac is unlocked, and says nothing was replaced', async () => {
    await withOneDevice();
    const stored = fs.readFileSync(path.join(dir, 'devices.enc'), 'utf8');

    const mac = lockableSecretCrypto();
    const r = new DeviceRegistry({ dir, crypto: mac, now: () => now });
    await r.load();
    expect(r.held).toBe(true);

    mac.unlock();
    await r.load();
    expect(r.held).toBe(false);
    expect(r.replacedUnreadable).toBe(false);
    expect(r.views().map((d) => d.name)).toEqual(['Alex iPhone']);
    expect(r.findByStaticKey(key(1))?.id).toBe('dev-1');
    // And it writes again.
    await r.add({ id: 'dev-2', staticKey: key(2), name: 'Alex iPad', platform: 'ios' });
    expect(listing()).toEqual(['devices.enc']);
    expect(fs.readFileSync(path.join(dir, 'devices.enc'), 'utf8')).not.toBe(stored);
  });

  it('sets a blob it cannot read aside as soon as the Mac can encrypt its replacement', async () => {
    const file = path.join(dir, 'devices.enc');
    fs.writeFileSync(file, 'this blob came from another Mac');

    const mac = lockableSecretCrypto();
    const r = new DeviceRegistry({ dir, crypto: mac, now: () => now });
    await r.load();
    expect(r.held).toBe(true);
    expect(listing()).toEqual(['devices.enc']);

    // Unlocked now, and the blob really is garbage: the retry replaces it, once, and says so.
    mac.unlock();
    await r.load();
    expect(r.held).toBe(false);
    expect(r.replacedUnreadable).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readFileSync(`${file}.unreadable-${now}`, 'utf8')).toBe('this blob came from another Mac');
  });

  it('does not hold an absent registry, which a locked Mac has nothing to lose from', async () => {
    const r = new DeviceRegistry({ dir, crypto: lockableSecretCrypto(), now: () => now });
    await r.load();
    expect(r.held).toBe(false);
    expect(r.replacedUnreadable).toBe(false);
    expect(listing()).toEqual([]);
  });

  it('still sets a blob that decrypts to something else aside when the Mac can encrypt', async () => {
    // The existing behaviour, from the other side: the replacement can be encrypted, so the blob moves and nothing is held.
    await writeSecretFile(path.join(dir, 'devices.enc'), 'this is not JSON', crypto);
    const r = registry();
    await r.load();
    expect(r.held).toBe(false);
    expect(r.replacedUnreadable).toBe(true);
    expect(listing()).toEqual([`devices.enc.unreadable-${now}`]);
  });
});
