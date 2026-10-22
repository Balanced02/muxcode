// What lets a paired phone find the Mac again after the address, the port or the Mac itself has moved (docs/REMOTE.md §2.2, §4.4, §5.1):
// the DNS-SD announcement that follows the listener up and down, the listener's hold on its configured port across a quick restart,
// and the rule that a Mac never loses its identity silently.
//
// The announcement is a recording double: the real one runs `/usr/bin/dns-sd`, which no test starts (advertise.test.ts has its own
// fake child for the argv and the respawn rules). What is pinned here is when `RemoteService` calls it, and with what. That the app's
// own graph builds the real one, and that `MUXCODE_MDNS=off` really silences it, is advertiserWiring.test.ts's.
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parsePairingInvite } from '@protocol/crypto';
import { macDiscoveryId, mdnsInstanceName } from '@protocol/discovery';
import { ADVERTISE_PID_FILE, MdnsAdvertiser, type Advertiser } from '../../../src/main/remote/advertise';
import { localAddresses } from '../../../src/main/remote/addresses';
import { lockableSecretCrypto } from '../../setup/fakeSecrets';
import { fakeDnsSd } from './fakeDnsSd';
import { startHarness, waitFor, type RemoteHarness } from './harness';

type Call = { op: 'advertise'; port: number; id: string } | { op: 'withdraw' } | { op: 'dispose' };

/** `sweeps` is counted apart from `calls`, so the sequences below read as the announcement's own up and down. */
function recordingAdvertiser(): Advertiser & { calls: Call[]; sweeps: number } {
  const calls: Call[] = [];
  const recorder = {
    calls,
    sweeps: 0,
    advertise: (target: { port: number; id: string }) => void calls.push({ op: 'advertise', port: target.port, id: target.id }),
    withdraw: () => void calls.push({ op: 'withdraw' }),
    dispose: () => void calls.push({ op: 'dispose' }),
    sweep: () => {
      recorder.sweeps += 1;
    },
  };
  return recorder;
}

let h: RemoteHarness;

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h?.cleanup();
});

/** The id the Mac's phones compute from the key they pinned: read off the invite, exactly as a phone would. */
function pinnedId(): string {
  const parsed = parsePairingInvite(h.remote.beginPairing().url);
  if (!parsed.ok) throw new Error(`the Mac produced an invite this build cannot parse: ${parsed.problem}`);
  return macDiscoveryId(parsed.invite.staticKey);
}

const remoteDir = () => path.join(h.userData, 'remote');

/** The remote directory as a write in flight would change it: names and modification times. */
function signature(): string {
  return fs.readdirSync(remoteDir()).sort().map((f) => {
    try {
      return `${f}:${fs.statSync(path.join(remoteDir(), f)).mtimeMs}`;
    } catch {
      return `${f}:gone`;
    }
  }).join('|');
}

/**
 * Waits for the writes a quit leaves in flight — the `touch` of the pairing's own connection is queued behind the pairing — to land,
 * so that what a test reads next is what a relaunch finds, with no temp file half way to its name.
 */
async function quiet(): Promise<void> {
  let last = signature();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 60));
    const now = signature();
    if (now === last && !now.includes('.tmp')) return;
    last = now;
  }
}

/** A first run that pairs one device, and then the quit: the state a relaunch finds. */
async function previousRun() {
  await h.startRemote({ clock: 'fake' });
  const id = pinnedId();
  const paired = await h.pair();
  await h.remote.dispose();
  await quiet();
  return { id, paired };
}
const warnings = () => h.notices.filter((n) => n.level === 'warn').map((n) => n.message);
const NEW_IDENTITY = 'This Mac has a new remote identity, so every paired device has to be paired again.';
const NEW_REGISTRY = 'The list of paired devices on this Mac could not be read, so every paired device has to be paired again.';

describe('the announcement', () => {
  it('names the port that is bound and the id of the Mac\'s public key, once the listener is up', async () => {
    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser });

    // Not the configured port: the harness holds that one, so the listener took an ephemeral port and the announcement says that one.
    expect(h.port).not.toBe(h.blocker.port);
    expect(advertiser.calls).toEqual([{ op: 'advertise', port: h.port, id: expect.stringMatching(/^[0-9a-f]{12}$/) }]);
    // And the id is the one a phone derives from the key it pinned at pairing, so a phone paired before discovery existed finds it.
    expect(advertiser.calls[0]).toMatchObject({ id: pinnedId() });
  });

  it('sweeps up the last run\'s orphan at launch even with remote access off, and announces nothing', async () => {
    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser, enabled: false });

    // Without the sweep at start, a crash's orphaned dns-sd went on announcing a dead port until the owner switched remote control
    // on or quit; nothing else in a launch with the switch off reaches the advertiser.
    expect(h.remote.state().phase).toBe('off');
    expect(advertiser.sweeps).toBe(1);
    expect(advertiser.calls).toEqual([]);
  });

  it('is withdrawn when remote access is switched off, and made again, with the same id, when it is switched on', async () => {
    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser });
    const first = advertiser.calls[0]!;

    await h.remote.setEnabled(false);
    expect(advertiser.calls.map((c) => c.op)).toEqual(['advertise', 'withdraw']);

    await h.remote.setEnabled(true);
    expect(advertiser.calls.map((c) => c.op)).toEqual(['advertise', 'withdraw', 'advertise']);
    const second = advertiser.calls[2]!;
    expect(second).toMatchObject({ op: 'advertise', port: h.remote.state().port });
    expect((second as { id: string }).id).toBe((first as { id: string }).id);
  });

  it('is withdrawn when the Mac goes to sleep and made again when it wakes', async () => {
    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser });

    await h.remote.suspend();
    expect(advertiser.calls.map((c) => c.op)).toEqual(['advertise', 'withdraw']);
    expect(h.remote.state().phase).toBe('off');

    await h.remote.resume();
    expect(advertiser.calls.map((c) => c.op)).toEqual(['advertise', 'withdraw', 'advertise']);
    expect(h.remote.state().phase).toBe('listening');
  });

  it('does not wake up announcing for a Mac whose remote access is off', async () => {
    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser });
    await h.remote.setEnabled(false);
    await h.remote.suspend();
    await h.remote.resume();
    expect(advertiser.calls.map((c) => c.op)).toEqual(['advertise', 'withdraw']);
  });

  it('is withdrawn and the advertiser let go when the app quits', async () => {
    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser });
    await h.remote.dispose();
    expect(advertiser.calls.map((c) => c.op)).toEqual(['advertise', 'withdraw', 'dispose']);
  });

  it('never puts the id, the instance name or an address in the log, the announcement\'s own lines included', async () => {
    // The real advertiser on a `dns-sd` that is never started, logging where the service logs: its lines are the ones that could leak.
    const dnsSd = fakeDnsSd();
    const advertiser = new MdnsAdvertiser({
      pidFile: path.join(remoteDir(), ADVERTISE_PID_FILE), log: (line) => h.log.push(line), spawn: dnsSd.spawn,
    });
    await h.startRemote({ clock: 'fake', advertiser });
    const id = pinnedId();
    await h.remote.dispose();

    // It did announce and withdraw, and say so — a log with nothing of the announcement in it would pass the checks below for nothing.
    expect(dnsSd.spawned).toHaveLength(1);
    expect(h.log.filter((l) => l.event.startsWith('advertise')).map((l) => [l.event, l.port])).toEqual([['advertise', h.port], ['advertise-stopped', h.port]]);
    const text = JSON.stringify(h.log);
    expect(text).not.toContain(id);
    expect(text).not.toContain(mdnsInstanceName(id));
    for (const { address } of localAddresses()) expect(text).not.toContain(address);
    expect(text).not.toContain('127.0.0.1');
  });
});

describe('the configured port', () => {
  it('is taken after all when the instance that held it lets go inside the retry window', async () => {
    // The harness holds the configured port; a quit and a relaunch would find the old instance still letting go of it.
    setTimeout(() => void h.blocker.close(), 150);
    await h.startRemote({ clock: 'fake', portReclaim: { retries: 40, delayMs: 25 } });

    expect(h.port).toBe(h.blocker.port);
    expect(h.notices.filter((n) => /was taken/.test(n.message))).toEqual([]);
    expect(h.log.filter((l) => l.event === 'listen').map((l) => l.port)).toEqual([h.blocker.port]);
  });

  it('falls back to an ephemeral port, and says so, when it is never released', async () => {
    const started = Date.now();
    await h.startRemote({ clock: 'fake', portReclaim: { retries: 3, delayMs: 20 } });

    expect(h.port).not.toBe(h.blocker.port);
    expect(h.port).toBeGreaterThan(0);
    expect(h.notices.some((n) => n.level === 'info' && n.message.includes(`was taken, so remote control is on port ${h.port}`))).toBe(true);
    // It did wait: three pauses of 20 ms before giving up.
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
  });

  it('does not bind a port the owner closed remote access for while the listener was still waiting for it', async () => {
    const advertiser = recordingAdvertiser();
    const started = h.startRemote({ clock: 'fake', advertiser, portReclaim: { retries: 40, delayMs: 25 } }).catch((e: unknown) => e);
    // `startRemote` enables remote access, which begins the wait; switch it off again before the port is released.
    await waitFor(() => h.remote.state().phase === 'starting', 'the listener to be waiting for its port');
    await h.remote.setEnabled(false);
    await h.blocker.close();
    await started;

    // It finished binding the port it was waiting for, noticed that the owner had closed it meanwhile, and let it go again.
    await waitFor(() => h.remote.state().phase === 'off', 'the listener to be off');
    expect(advertiser.calls.filter((c) => c.op === 'advertise')).toEqual([]);
    expect(h.remote.state().addresses).toEqual([]);
    // The port really is free again: nothing is left listening on it.
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen({ port: h.blocker.port, host: '::' }, () => resolve());
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  });
});

describe('an identity or a registry that cannot be read', () => {
  const unreadable = (name: string) => fs.readdirSync(remoteDir()).filter((f) => f.startsWith(`${name}.unreadable-`));

  it('sets the identity aside, makes a new one, and says so', async () => {
    const { id: before } = await previousRun();
    expect(warnings()).toEqual([]);
    const original = 'this blob came from another Mac';
    fs.writeFileSync(path.join(remoteDir(), 'identity.enc'), original);

    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser });

    // Remote control works, under a new key and so a new announcement…
    expect(h.remote.state().phase).toBe('listening');
    const announced = advertiser.calls[0] as { id: string };
    expect(announced.id).not.toBe(before);
    expect(announced.id).toBe(pinnedId());
    // …the blob it could not read is still on disk, untouched, under a name that says what it is…
    const [aside] = unreadable('identity.enc');
    expect(aside).toMatch(/^identity\.enc\.unreadable-\d+$/);
    expect(unreadable('identity.enc')).toHaveLength(1);
    expect(fs.readFileSync(path.join(remoteDir(), aside!), 'utf8')).toBe(original);
    // …and the owner is told that every paired device now has to be paired again, once.
    expect(warnings()).toEqual([NEW_IDENTITY]);
  });

  it('says it once, not at every wake', async () => {
    await previousRun();
    fs.writeFileSync(path.join(remoteDir(), 'identity.enc'), 'this blob came from another Mac');
    await h.startRemote({ clock: 'fake' });
    expect(warnings()).toEqual([NEW_IDENTITY]);

    await h.remote.suspend();
    await h.remote.resume();
    await h.remote.setEnabled(false);
    await h.remote.setEnabled(true);
    expect(warnings()).toEqual([NEW_IDENTITY]);
  });

  it('says so even when the registry is empty because it was unreadable too', async () => {
    await previousRun();
    fs.writeFileSync(path.join(remoteDir(), 'identity.enc'), 'this blob came from another Mac');
    fs.writeFileSync(path.join(remoteDir(), 'devices.enc'), 'this blob came from another Mac');

    await h.startRemote({ clock: 'fake' });
    expect(h.remote.state().devices).toEqual([]);
    expect(unreadable('identity.enc')).toHaveLength(1);
    expect(unreadable('devices.enc')).toHaveLength(1);
    // One notice for what the owner has to do, not one for each file.
    expect(warnings()).toEqual([NEW_IDENTITY]);
  });

  it('sets an unreadable registry aside on its own and says so in its own words, keeping the identity', async () => {
    const { id: before } = await previousRun();
    fs.writeFileSync(path.join(remoteDir(), 'devices.enc'), 'this blob came from another Mac');

    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser });

    expect(h.remote.state().devices).toEqual([]);
    expect(unreadable('devices.enc')).toHaveLength(1);
    expect((advertiser.calls[0] as { id: string }).id).toBe(before);
    expect(warnings()).toEqual([NEW_REGISTRY]);
  });

  it('says nothing, and sets nothing aside, when everything reads', async () => {
    const { id } = await previousRun();
    const advertiser = recordingAdvertiser();
    await h.startRemote({ clock: 'fake', advertiser });

    expect(h.remote.state().devices).toHaveLength(1);
    expect((advertiser.calls[0] as { id: string }).id).toBe(id);
    expect(warnings()).toEqual([]);
    expect(fs.readdirSync(remoteDir()).sort()).toEqual(['devices.enc', 'identity.enc']);
  });
});

describe('a Mac whose keychain is locked on this launch', () => {
  /** What is on disk under the two secret names, byte for byte. */
  const stored = () => ({
    identity: fs.readFileSync(path.join(remoteDir(), 'identity.enc'), 'utf8'),
    devices: fs.readFileSync(path.join(remoteDir(), 'devices.enc'), 'utf8'),
  });
  const LOCKED = 'Remote control could not unlock its key on this Mac. Paired phones keep their pairing; try again once the Mac is unlocked.';

  it('leaves both files alone, lands in the error phase and says what happened, and takes the keys up again once it is unlocked', async () => {
    const { id, paired } = await previousRun();
    const before = stored();

    // Decrypting fails and so does encrypting a replacement: nothing may be moved, and nothing may be written in its place.
    const mac = lockableSecretCrypto();
    const announced = recordingAdvertiser();
    await expect(h.startRemote({ clock: 'fake', crypto: mac, advertiser: announced })).rejects.toThrow(/did not bind: error/);

    const state = h.remote.state();
    expect(state.phase).toBe('error');
    expect(state.lastError).toBe(LOCKED);
    expect(state.addresses).toEqual([]);
    expect(announced.calls).toEqual([]);
    expect(fs.readdirSync(remoteDir()).sort()).toEqual(['devices.enc', 'identity.enc']);
    expect(stored()).toEqual(before);
    // The owner is not told that anybody has to pair again, because nobody does.
    expect(warnings()).toEqual([]);
    // Once at launch (remote access was left on) and once at the switch-on `startRemote` does; both for the same, named, reason.
    expect([...new Set(h.log.filter((l) => l.event === 'listen-failed').map((l) => l.error))]).toEqual(['SecretsUnavailable']);

    // The next switch-on, with the Mac unlocked: the same key, the same registry, no notice, and the phone that was paired reconnects.
    mac.unlock();
    await h.remote.setEnabled(true);
    expect(h.remote.state().phase).toBe('listening');
    expect(h.remote.state().lastError).toBeUndefined();
    expect(h.remote.state().devices.map((d) => d.id)).toEqual([paired.deviceId]);
    expect(announced.calls.map((c) => (c as { id?: string }).id)).toEqual([id]);
    expect(pinnedId()).toBe(id);
    expect(warnings()).toEqual([]);
    expect(fs.readdirSync(remoteDir()).sort()).toEqual(['devices.enc', 'identity.enc']);

    h.port = h.remote.state().port;
    expect((await h.reconnect(paired)).welcome).toBeTruthy();
  });

  it('keeps the identity where it is on a Mac that has not paired anything yet, and has the same key once it is unlocked', async () => {
    // No registry on disk to hold the listener down: the identity alone must not be moved aside, nor a new key written over it.
    await h.startRemote({ clock: 'fake' });
    const id = pinnedId();
    await h.remote.dispose();
    await quiet();
    const file = path.join(remoteDir(), 'identity.enc');
    const before = fs.readFileSync(file, 'utf8');
    expect(fs.readdirSync(remoteDir())).toEqual(['identity.enc']);

    const mac = lockableSecretCrypto();
    await expect(h.startRemote({ clock: 'fake', crypto: mac })).rejects.toThrow(/did not bind: error/);
    expect(h.remote.state().phase).toBe('error');
    expect(h.remote.state().lastError).toBe(LOCKED);
    expect(fs.readdirSync(remoteDir())).toEqual(['identity.enc']);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(warnings()).toEqual([]);

    mac.unlock();
    await h.remote.setEnabled(true);
    expect(h.remote.state().phase).toBe('listening');
    expect(pinnedId()).toBe(id);
    expect(warnings()).toEqual([]);
    expect(fs.readdirSync(remoteDir())).toEqual(['identity.enc']);
  });

  it('does not come up on a registry it could not read, either, though the identity reads', async () => {
    // A keychain that refuses the registry's blob and what would replace it, and nothing else. Binding on an empty list would turn
    // every phone away and could not save the first pairing, so the listener stays down until the registry can be read.
    const { id, paired } = await previousRun();
    const before = stored();
    const mac = lockableSecretCrypto({ locked: false });
    let refuseRegistry = true;
    const registryBlob = (plain: string) => plain.includes('"devices"');
    const crypto = {
      encryptSecret: (plain: string) => {
        if (refuseRegistry && registryBlob(plain)) throw new Error('refused');
        return mac.encryptSecret(plain);
      },
      decryptSecret: (cipher: string) => {
        const plain = mac.decryptSecret(cipher);
        if (refuseRegistry && registryBlob(plain)) throw new Error('refused');
        return plain;
      },
    };

    await expect(h.startRemote({ clock: 'fake', crypto })).rejects.toThrow(/did not bind: error/);
    expect(h.remote.state().phase).toBe('error');
    expect(h.remote.state().lastError).toBe(LOCKED);
    expect(fs.readdirSync(remoteDir()).sort()).toEqual(['devices.enc', 'identity.enc']);
    expect(stored()).toEqual(before);
    expect(warnings()).toEqual([]);

    refuseRegistry = false;
    await h.remote.setEnabled(true);
    expect(h.remote.state().phase).toBe('listening');
    expect(h.remote.state().devices.map((d) => d.id)).toEqual([paired.deviceId]);
    expect(pinnedId()).toBe(id);
    expect(warnings()).toEqual([]);
  });
});
