// The store: the machine's effects actually carried out, against a Mac that speaks the real wire and a secure store that behaves
// like the real one.
//
// This is where the rules stop being assertions about a reducer and become assertions about the app: pairing writes the key,
// a drop reconnects, 4403 wipes, Forget leaves nothing, and a Mac that has moved is found again — by the address the network
// announces for it, which is only ever a place to try (docs/REMOTE.md §2.2, §1.1).
//
// The fake Mac answers only where it is listening (`helpers/fakeMac.ts`), so a test that moves it proves the phone dialled the new
// address rather than that a fake answered everywhere.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { REMOTE_CLOSE } from '@protocol/frames';
import { macDiscoveryId } from '@protocol/discovery';
import { RECONNECT_WELCOME_TIMEOUT_MS, WELCOME_TIMEOUT_MS } from '@mobile/remote/connection';
import { DISCOVERY_TIMEOUT_MS } from '@mobile/remote/discovery';
import { backoffDelay } from '@mobile/remote/backoff';
import { RELOCK_AFTER_MS } from '@mobile/remote/machine';
import { MARKER_KEY, VAULT_KEY, decodeMarker, decodeVault, type Vault } from '@mobile/remote/vault';
import { createConnectionStore, type ConnectionDeps, type PairOutcome, type RemoteStore } from '@mobile/state/connectionStore';

import { FakeDiscovery } from './helpers/fakeDiscovery';
import { FakeMac, fakeNetwork, randomBytes, settle } from './helpers/fakeMac';
import { TestTimers, fakeVault, type FakeVault } from './helpers/fakeVault';

interface Harness {
  store: RemoteStore;
  mac: FakeMac;
  vault: FakeVault;
  timers: TestTimers;
  discovery: FakeDiscovery;
  /** Every address the phone dialled, in order, whichever Mac (if any) answered. */
  dialed: string[];
}

function harness(
  o: {
    mac?: FakeMac;
    /** Other Macs on the network, by address. The phone's sockets go to whichever listens where it dials. */
    others?: FakeMac[];
    vault?: FakeVault;
    enrolled?: boolean;
    discovery?: FakeDiscovery;
    deps?: Partial<ConnectionDeps>;
  } = {},
): Harness {
  const mac = o.mac ?? new FakeMac();
  const vault = o.vault ?? fakeVault();
  const timers = new TestTimers();
  const discovery = o.discovery ?? new FakeDiscovery();
  const network = fakeNetwork(mac, ...(o.others ?? []));
  const store = createConnectionStore({
    vault: vault.vault,
    probeAuth: async () => ({ hasHardware: true, isEnrolled: o.enrolled !== false }),
    randomBytes,
    socket: network.factory,
    discovery,
    deviceFacts: { name: 'Test phone', platform: 'ios', appVersion: '0.1.0', buildNumber: 1 },
    setTimer: timers.set,
    clearTimer: timers.clear,
    random: () => 0,
    tickIntervalMs: 60_000,
    ...o.deps,
  });
  return { store, mac, vault, timers, discovery, dialed: network.dialed };
}

/** Real time, for the few waits that sit inside a `RemoteConnection` (its own timers are not the store's injected ones). */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The Mac drops the phone and the retry timer fires once: one reconnect attempt, run to its end. */
async function reconnectOnce(h: Harness): Promise<void> {
  h.timers.run();
  await settle(60);
}

const MOVED = { host: '192.168.1.60', port: 7845 };
const ORIGINAL = '192.168.1.24:7845';
const writesToRecord = (h: Harness): number => h.vault.calls.filter((c) => c === `write ${VAULT_KEY}`).length;

/** A vault whose protected record opens until `deny()`: the device lock, with the owner not yet through it. */
function lockableVault(): { vault: FakeVault; deny: () => void } {
  const base = fakeVault();
  let allowed = true;
  const gated: Vault = { ...base.vault, open: async () => (allowed ? base.vault.open() : { ok: false, reason: 'locked' }) };
  return { vault: { ...base, vault: gated }, deny: () => void (allowed = false) };
}

/** Pairs, and leaves the store connected. */
async function paired(h: Harness): Promise<void> {
  const outcome = await h.store.getState().pairWith(h.mac.invite());
  expect(outcome.ok).toBe(true);
  await settle(20);
}

describe('pairing', () => {
  it('shows six digits, then stores the key only once the Mac says welcome', async () => {
    const h = harness();
    const seen: string[] = [];
    const outcome = await h.store.getState().pairWith(h.mac.invite(), { onSas: (sas) => seen.push(sas) });

    expect(outcome).toEqual({ ok: true });
    expect(seen[0]).toMatch(/^[0-9]{6}$/);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().paired).toBe(true);
    // The key, the pinned Mac and the address are one record (§4.4).
    const stored = decodeVault(h.vault.items.get('muxcode.remote.v1')?.value);
    expect(stored).toMatchObject({ host: '192.168.1.24', port: 7845 });
    expect(stored?.sk.length).toBeGreaterThan(0);
    expect(stored?.macStatic.length).toBeGreaterThan(0);
    // Nothing armed: a device is paired into read-plus-prompt and nothing more (§3.2).
    expect(h.store.getState().caps).toEqual({ write: false, shell: false, bypass: false, rules: false });
  });

  it('stores nothing at all when the Mac never confirms', async () => {
    const h = harness({ mac: new FakeMac({ withholdWelcome: true }) });
    const outcome = await h.store.getState().pairWith(h.mac.invite(), { onSas: () => h.mac.last?.close(REMOTE_CLOSE.HANDSHAKE) });
    expect(outcome.ok).toBe(false);
    expect(h.vault.items.size).toBe(0);
    expect(h.store.getState().paired).toBe(false);
  });

  it('records how the key is protected, and pairs anyway on a phone with no passcode', async () => {
    const h = harness({ enrolled: false });
    await paired(h);
    expect(h.store.getState().protection).toBe('unprotected');
    expect(h.store.getState().protectionNote).toMatch(/passcode/i);
    expect(h.vault.items.get('muxcode.remote.v1')?.protection).toBe('unprotected');
  });

  it('syncs once connected, so the UI has a "last synced" to show when nothing is live', async () => {
    const h = harness();
    await paired(h);
    expect(h.store.getState().lastSyncedAt).toBeGreaterThan(0);
    expect(h.store.getState().mac?.appVersion).toBe('0.1.0');
    // The stamp is in the unprotected marker, so refreshing it never costs a Face ID prompt.
    expect(h.vault.items.get('muxcode.remote.paired.v1')?.protection).toBe('unprotected');
  });
});

describe('starting up again', () => {
  it('reads the marker, unlocks and reconnects with IK', async () => {
    const h = harness();
    await paired(h);

    const next = harness({ mac: h.mac, vault: h.vault });
    await next.store.getState().start();
    await settle(30);

    expect(next.store.getState().machine.phase).toBe('connected');
    expect(next.mac.last?.handshake).toBe('reconnect');
    expect(next.store.getState().mac?.address).toBe('192.168.1.24:7845');
  });

  it('is unpaired, and asks nothing of the device lock, when no Mac was ever paired', async () => {
    const h = harness();
    await h.store.getState().start();
    await settle();
    expect(h.store.getState().machine.phase).toBe('unpaired');
    expect(h.vault.calls).not.toContain('read muxcode.remote.v1');
  });
});

describe('losing the Mac', () => {
  it('retries on the backoff and comes back', async () => {
    const h = harness();
    await paired(h);

    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.timers.scheduled).toHaveLength(1);

    h.timers.run();
    await settle(30);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().machine.attempt).toBe(0);
  });

  it('names the state rather than spinning once patience has run out', async () => {
    const h = harness({ mac: new FakeMac({ refuseConnect: true }) });
    // Pair against a Mac that answers, then start again against one that does not: a phone that came home to a Mac that is off.
    const live = new FakeMac();
    const first = harness({ mac: live });
    await first.store.getState().pairWith(live.invite());
    await settle(20);

    const dead = harness({ mac: h.mac, vault: first.vault });
    await dead.store.getState().start();
    await settle(20);
    for (let i = 0; i < 6 && dead.timers.scheduled.length > 0; i += 1) {
      dead.timers.run();
      await settle(20);
    }
    expect(dead.store.getState().machine.phase).toBe('offline');
    expect(dead.store.getState().copy.title).toMatch(/failed straight away|could not be reached/i);
    expect(dead.store.getState().copy.detail).toBeTruthy();
  });

  it('wipes the key and goes back to pairing when the Mac says revoked, and closes 4403', async () => {
    const h = harness();
    await paired(h);

    h.mac.last?.bye('revoked');                        // the sealed frame, then the close, as `RemoteSession.bye` does it
    await settle(10);

    expect(h.store.getState().machine.phase).toBe('revoked');
    expect(h.vault.items.size).toBe(0);
    // Nothing is retried: the key is gone at the Mac, which is where enforcement lives (§4.3).
    expect(h.timers.scheduled).toHaveLength(0);

    h.store.getState().acknowledgeRevoked();
    expect(h.store.getState().machine.phase).toBe('unpaired');
  });

  it('does not wipe on a bare 4403 from a live connection: a close code is not authenticated', async () => {
    const h = harness();
    await paired(h);

    // The Mac never closes a live session 4403 without the sealed `bye{revoked}` before it, so this is whoever is on the path.
    h.mac.last?.close(REMOTE_CLOSE.UNAUTHORISED);
    await settle(10);

    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.store.getState().machine.cause).toBe('dropped');
    expect(h.store.getState().paired).toBe(true);
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
    expect(h.vault.items.has(MARKER_KEY)).toBe(true);
    expect(h.vault.calls).not.toContain(`remove ${VAULT_KEY}`);
    expect(h.timers.scheduled).toHaveLength(1);

    // ...and the ordinary retry brings it back.
    await reconnectOnce(h);
    expect(h.store.getState().machine.phase).toBe('connected');
  });

  it('is not un-paired by a relay behind a forged announcement that closes 4403 once it has the connection', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);

    // The Mac's lease moved. A device on the Wi-Fi announced `MuxCode <id>` and relays to it: the handshake and `welcome` go through
    // because the real Mac behind it answers them, so the phone adopts the connection. Then the relay closes 4403 with no `bye`.
    const relayAt = { host: '192.168.1.66', port: 7845 };
    const relay = new FakeMac({ like: real, listensAt: [relayAt] });
    real.moveTo('192.168.1.99', 7845);
    const h = harness({ mac: real, others: [relay], vault: first.vault });
    h.discovery.found = [relayAt];
    await h.store.getState().start();
    await settle(80);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('192.168.1.66:7845');

    relay.last?.close(REMOTE_CLOSE.UNAUTHORISED);
    await settle(10);

    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.store.getState().machine.cause).toBe('dropped');
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
    expect(h.vault.items.has(MARKER_KEY)).toBe(true);
    expect(h.vault.calls).not.toContain(`remove ${VAULT_KEY}`);
    expect(h.timers.scheduled).toHaveLength(1);
  });

  it('believes a sealed bye{revoked} on a connection it found by browsing: the Mac itself said it', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);

    // The frame is sealed under the session the pinned key made, so it cannot come from a relay however the address was found.
    real.moveTo(MOVED.host, MOVED.port);
    const h = harness({ mac: real, vault: first.vault });
    h.discovery.found = [MOVED];
    await h.store.getState().start();
    await settle(80);
    expect(h.store.getState().mac?.address).toBe('192.168.1.60:7845');

    real.last?.bye('revoked');
    await settle(10);

    expect(h.store.getState().machine.phase).toBe('revoked');
    expect(h.vault.items.size).toBe(0);
  });

  it('closes the socket itself when the app leaves the screen, and reconnects on return', async () => {
    const h = harness();
    await paired(h);
    const before = h.mac.connections.length;

    h.store.getState().setActive(false);
    await settle(10);
    expect(h.store.getState().machine.phase).toBe('offline');
    expect(h.store.getState().copy.detail).toMatch(/no push notification/i);

    h.store.getState().setActive(true);
    await settle(30);
    expect(h.mac.connections.length).toBeGreaterThan(before);
    expect(h.store.getState().machine.phase).toBe('connected');
  });
});

describe('the device lock', () => {
  it('puts the key back behind it after five minutes off screen, and asks once', async () => {
    let clock = 1_700_000_000_000;
    const mac = new FakeMac();
    const h = harness({ mac, deps: { now: () => clock } });
    await paired(h);
    const reads = () => h.vault.calls.filter((c) => c === 'read muxcode.remote.v1').length;
    const before = reads();

    h.store.getState().setActive(false);
    await settle(10);
    clock += RELOCK_AFTER_MS + 1;
    h.store.getState().setActive(true);
    await settle(40);

    // One prompt for one return, and the connection comes back on the far side of it.
    expect(reads()).toBe(before + 1);
    expect(h.store.getState().machine.phase).toBe('connected');
  });

  it('does not relock a phone whose key was never behind a lock', async () => {
    let clock = 1_700_000_000_000;
    const h = harness({ enrolled: false, deps: { now: () => clock } });
    await paired(h);

    h.store.getState().setActive(false);
    await settle(10);
    clock += RELOCK_AFTER_MS + 1;
    h.store.getState().setActive(true);
    await settle(40);

    expect(h.store.getState().machine.phase).toBe('connected');
  });

  it('shares one prompt between two callers asking at once', async () => {
    const h = harness();
    await paired(h);
    const next = harness({ mac: h.mac, vault: h.vault });
    const reads = () => next.vault.calls.filter((c) => c === 'read muxcode.remote.v1').length;

    // Two callers, one keychain sheet. `start()` is deliberately not in the race: its own unlock arrives a tick later and would
    // make this assert a scheduling detail rather than the guard.
    await next.vault.vault.marker();                   // the protection the record was written with, as a cold start reads it
    await Promise.all([next.store.getState().unlock(), next.store.getState().unlock()]);
    expect(reads()).toBe(1);
  });
});

describe('an address the owner types', () => {
  it('goes first, is remembered beside the unchanged pinned key, and the old one is kept', async () => {
    const mac = new FakeMac();
    const h = harness({ mac });
    await paired(h);

    // The Mac moved and the owner typed where, exactly where the UI offers it (§2.2). The fake answers only at its new address, so
    // a phone that went on dialling the old one would not get back in.
    mac.moveTo('10.0.0.8', 7845);
    h.mac.last?.close(REMOTE_CLOSE.GOING_AWAY);
    await settle(10);
    await h.store.getState().useAddress({ host: '10.0.0.8', port: 7845 });
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('10.0.0.8:7845');
    expect(h.dialed.at(-1)).toBe('10.0.0.8:7845');
    const stored = decodeVault(h.vault.items.get(VAULT_KEY)?.value);
    // The pinned key is untouched: an address typed wrongly costs a failed handshake and nothing else (§1.1).
    expect(stored?.addresses).toContain(ORIGINAL);
    expect(stored?.host).toBe('10.0.0.8');
    expect(stored?.macStatic.length).toBeGreaterThan(0);
    // ...and the unprotected marker agrees, so the next launch tries it first without asking for a face.
    expect(decodeMarker(h.vault.items.get(MARKER_KEY)?.value)?.seen).toBe('10.0.0.8:7845');
  });

  it('falls back to the other addresses the Mac has answered on, when the typed one is wrong', async () => {
    const h = harness();
    await paired(h);

    // Typed wrongly: nothing is there, and the Mac is still where it was paired. The old address is in the record's list.
    h.mac.last?.close(REMOTE_CLOSE.GOING_AWAY);
    await settle(10);
    await h.store.getState().useAddress({ host: '10.0.0.9', port: 7845 });
    await settle(60);

    expect(h.dialed.slice(-2)).toEqual(['10.0.0.9:7845', ORIGINAL]);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe(ORIGINAL);
  });
});

describe('a Mac that has moved, and the network that says where', () => {
  it('finds it by what the network announces, and writes down where without a biometric prompt', async () => {
    const h = harness();
    await paired(h);
    const recordWrites = writesToRecord(h);
    const syncedBefore = h.store.getState().lastSyncedAt;

    h.mac.moveTo(MOVED.host, MOVED.port);
    h.discovery.found = [MOVED];
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(h);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('192.168.1.60:7845');
    // The protected record is not touched: writing it is a Face ID or fingerprint prompt, and the Mac announces its address to the
    // whole network anyway. The unprotected marker takes the sighting, and keeps what else it held.
    expect(writesToRecord(h)).toBe(recordWrites);
    const marker = decodeMarker(h.vault.items.get(MARKER_KEY)?.value);
    expect(marker?.seen).toBe('192.168.1.60:7845');
    expect(marker?.lastSyncedAt).toBeGreaterThanOrEqual(syncedBefore ?? 0);
    expect(decodeVault(h.vault.items.get(VAULT_KEY)?.value)).toMatchObject({ host: '192.168.1.24', port: 7845 });
    // It browsed for this Mac and no other: the id is derived from the key that was pinned at pairing (no re-pairing needed).
    expect(h.discovery.asked[0]?.id).toBe(macDiscoveryId(h.mac.staticKeyPair.publicKey));
    expect(h.discovery.asked[0]?.timeoutMs).toBe(DISCOVERY_TIMEOUT_MS);
  });

  it('dials the new address first the next time, and does not wait for the network to say it again', async () => {
    const h = harness();
    await paired(h);
    h.mac.moveTo(MOVED.host, MOVED.port);
    h.discovery.found = [MOVED];
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(h);
    expect(h.store.getState().machine.phase).toBe('connected');

    h.discovery.found = [];
    const before = h.dialed.length;
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(h);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.dialed.slice(before)).toEqual(['192.168.1.60:7845']);
  });

  it('dials where it was last seen first after a restart, from the marker alone', async () => {
    const first = harness();
    await paired(first);
    first.mac.moveTo(MOVED.host, MOVED.port);
    first.discovery.found = [MOVED];
    first.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(first);
    expect(first.store.getState().machine.phase).toBe('connected');

    // A new process: no memory of this run, no discovery at all, and a record that still says where the phone was paired.
    const next = harness({ mac: first.mac, vault: first.vault });
    await next.store.getState().start();
    await settle(60);

    expect(next.store.getState().machine.phase).toBe('connected');
    expect(next.dialed).toEqual(['192.168.1.60:7845']);
    // Settings shows where the Mac answered, not where it was paired.
    expect(next.store.getState().mac?.address).toBe('192.168.1.60:7845');
  });

  it('puts a sighting that has already arrived ahead of a stored guess it has not tried yet', async () => {
    const first = harness();
    await paired(first);
    // The marker remembers an address from an earlier run, where someone else's MuxCode has since turned up and cannot complete the
    // handshake; the record still holds the pairing address; the real Mac is at a third place the network knows about.
    await first.vault.vault.rememberSeen({ host: '192.168.1.50', port: 7845 });
    first.mac.moveTo(MOVED.host, MOVED.port);
    const stranger = new FakeMac({ listensAt: [{ host: '192.168.1.50', port: 7845 }], closeHandshakeWith: REMOTE_CLOSE.HANDSHAKE });

    const next = harness({ mac: first.mac, others: [stranger], vault: first.vault });
    next.discovery.found = [MOVED];
    await next.store.getState().start();
    await settle(80);

    expect(next.store.getState().machine.phase).toBe('connected');
    // The hint was tried and failed after the network had answered, so the sighting went next; the pairing address, a guess from
    // an older day than either, never cost a connect.
    expect(next.dialed).toEqual(['192.168.1.50:7845', '192.168.1.60:7845']);
  });

  it('follows a Mac that fell back to an ephemeral port on the same host', async () => {
    const h = harness();
    await paired(h);
    h.mac.moveTo('192.168.1.24', 52_731);
    h.discovery.found = [{ host: '192.168.1.24', port: 52_731 }];
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(h);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('192.168.1.24:52731');
    expect(decodeMarker(h.vault.items.get(MARKER_KEY)?.value)?.seen).toBe('192.168.1.24:52731');
  });

  it('keeps retrying on the backoff when the network does not know where it went, and never wipes', async () => {
    const h = harness();
    await paired(h);
    h.mac.moveTo(MOVED.host, MOVED.port);                // moved, and nothing announces it
    h.discovery.found = [];
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);

    for (let i = 0; i < 7; i += 1) {
      expect(h.timers.scheduled).toHaveLength(1);
      await reconnectOnce(h);
    }

    expect(h.store.getState().machine.phase).toBe('offline');
    expect(h.store.getState().paired).toBe(true);
    // The key, the pinned Mac and the marker are all still there, and the next try is already scheduled.
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
    expect(h.vault.items.has(MARKER_KEY)).toBe(true);
    expect(h.vault.calls).not.toContain(`remove ${VAULT_KEY}`);
    expect(h.timers.scheduled).toHaveLength(1);
    // ...and it asked the network every time, because the answer is allowed to change.
    expect(h.discovery.asked.length).toBeGreaterThanOrEqual(7);

    // Then the Mac announces itself, and the very next try finds it.
    h.discovery.found = [MOVED];
    await reconnectOnce(h);
    expect(h.store.getState().machine.phase).toBe('connected');
  });

  it('does not take a different Mac at the stale address for the one it paired with', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);

    // The lease was reissued: someone else's MuxCode now answers at the old address and cannot complete the handshake (4401),
    // while the real Mac is a few addresses away and the network knows it.
    const stranger = new FakeMac();
    real.moveTo(MOVED.host, MOVED.port);
    const h = harness({ mac: real, others: [stranger], vault: first.vault });
    h.discovery.found = [MOVED];
    await h.store.getState().start();
    await settle(80);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('192.168.1.60:7845');
    expect(h.dialed).toEqual([ORIGINAL, '192.168.1.60:7845']);
    expect(stranger.last?.handshake).toBe('reconnect');
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
  });

  it('reports a different Mac as unverifiable, and keeps retrying, when nothing better turns up', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);

    real.moveTo(MOVED.host, MOVED.port);
    const stranger = new FakeMac();                       // answers at the stale address, with the wrong key
    const h = harness({ mac: real, others: [stranger], vault: first.vault });
    await h.store.getState().start();
    await settle(80);

    // Something answered, so "unreachable" would be wrong, and its verdict is the handshake's - but the key stays.
    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.store.getState().machine.cause).toBe('handshake');
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
    expect(h.timers.scheduled).toHaveLength(1);
  });

  it('believes a 4403 from the address it was paired at: the Mac forgot this phone, and the key goes', async () => {
    const real = new FakeMac({ refuseReconnect: true });
    const first = harness({ mac: real });
    await paired(first);

    // The network offers somewhere else, and it would answer; none of that matters, because the first answer was authoritative.
    const elsewhere = new FakeMac();
    elsewhere.moveTo(MOVED.host, MOVED.port);
    const h = harness({ mac: real, others: [elsewhere], vault: first.vault });
    h.discovery.found = [MOVED];
    await h.store.getState().start();
    await settle(80);

    expect(h.store.getState().machine.phase).toBe('revoked');
    expect(h.vault.items.size).toBe(0);
    expect(h.dialed).toEqual([ORIGINAL]);
    expect(h.timers.scheduled).toHaveLength(0);
  });

  it('does not wipe on a 4403 from an address that was only ever announced', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);

    // Anything on the Wi-Fi can announce `MuxCode <id>` - the id comes from a public key - and a 4403 is sent before any sealed
    // frame exists, so it needs no key. If that wiped the phone, discovery would hand the whole LAN the power to un-pair it.
    const hostile = new FakeMac({ listensAt: [{ host: '192.168.1.66', port: 7845 }], closeHandshakeWith: REMOTE_CLOSE.UNAUTHORISED });
    real.moveTo('192.168.1.99', 7845);                    // really moved, and not (yet) announced
    const h = harness({ mac: real, others: [hostile], vault: first.vault });
    h.discovery.found = [{ host: '192.168.1.66', port: 7845 }];
    await h.store.getState().start();
    await settle(80);

    expect(h.dialed).toEqual([ORIGINAL, '192.168.1.66:7845']);
    expect(h.store.getState().machine.phase).not.toBe('revoked');
    expect(h.store.getState().machine.phase).toBe('reconnecting');
    // "Could not be verified", the honest reading of a refusal nobody can vouch for.
    expect(h.store.getState().machine.cause).toBe('handshake');
    expect(h.store.getState().paired).toBe(true);
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
    expect(h.vault.items.has(MARKER_KEY)).toBe(true);
    expect(h.vault.calls).not.toContain(`remove ${VAULT_KEY}`);
    expect(h.timers.scheduled).toHaveLength(1);
  });

  it('goes on past that hostile announcement to the real Mac when the network offers it too', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);

    const hostile = new FakeMac({ listensAt: [{ host: '192.168.1.66', port: 7845 }], closeHandshakeWith: REMOTE_CLOSE.UNAUTHORISED });
    real.moveTo(MOVED.host, MOVED.port);
    const h = harness({ mac: real, others: [hostile], vault: first.vault });
    h.discovery.found = [{ host: '192.168.1.66', port: 7845 }, MOVED];
    await h.store.getState().start();
    await settle(80);

    expect(h.dialed).toEqual([ORIGINAL, '192.168.1.66:7845', '192.168.1.60:7845']);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('192.168.1.60:7845');
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
  });

  it('still believes a 4403 when the announced address is also one of its own: own wins', async () => {
    const real = new FakeMac({ refuseReconnect: true });
    const first = harness({ mac: real });
    await paired(first);

    // The network lists the very address the phone was paired at. It is tried once, as the address of its own that it is - not twice, and
    // not as a stranger's.
    const h = harness({ mac: real, vault: first.vault });
    h.discovery.found = [{ host: '192.168.1.24', port: 7845 }];
    await h.store.getState().start();
    await settle(80);

    expect(h.dialed).toEqual([ORIGINAL]);
    expect(h.store.getState().machine.phase).toBe('revoked');
    expect(h.vault.items.size).toBe(0);
  });

  it('does not let an address that once answered through a relay become one it believes a 4403 from', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);

    // The Mac moved, and the only thing the network says is an announcement that leads through a relay: same key, same registry, so
    // the handshake and `welcome` succeed and that address becomes where the Mac "last answered".
    const relayAt = { host: '192.168.1.66', port: 7845 };
    const relay = new FakeMac({ like: real, listensAt: [relayAt] });
    real.moveTo('192.168.1.99', 7845);
    const h = harness({ mac: real, others: [relay], vault: first.vault });
    h.discovery.found = [relayAt];
    await h.store.getState().start();
    await settle(80);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(decodeMarker(h.vault.items.get(MARKER_KEY)?.value)?.seen).toBe('192.168.1.66:7845');

    // Next connect: the relay is dialled first as the hint it is, and answers the IK message with 4403 - which anyone can send.
    relay.refuseReconnects(true);
    h.discovery.found = [];
    relay.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    const before = h.dialed.length;
    await reconnectOnce(h);

    expect(h.dialed.slice(before)).toEqual(['192.168.1.66:7845', ORIGINAL]);
    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.store.getState().machine.cause).toBe('handshake');
    expect(h.store.getState().paired).toBe(true);
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
    expect(h.vault.items.has(MARKER_KEY)).toBe(true);
    expect(h.vault.calls).not.toContain(`remove ${VAULT_KEY}`);
    expect(h.timers.scheduled).toHaveLength(1);

    // The real Mac is still found once it is announced, past the relay that is dialled first and no longer believed.
    real.moveTo(MOVED.host, MOVED.port);
    h.discovery.found = [MOVED];
    await reconnectOnce(h);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('192.168.1.60:7845');
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
  });

  it('does not make the marker\'s hint one of its own addresses after a restart either', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);
    // A previous run wrote the relay's address into the unprotected marker as where the Mac was last seen.
    const relayAt = { host: '192.168.1.66', port: 7845 };
    await first.vault.vault.rememberSeen(relayAt);
    const relay = new FakeMac({ like: real, listensAt: [relayAt], refuseReconnect: true });
    real.moveTo(MOVED.host, MOVED.port);

    const h = harness({ mac: real, others: [relay], vault: first.vault });
    h.discovery.found = [MOVED];
    await h.store.getState().start();
    await settle(80);

    expect(h.dialed[0]).toBe('192.168.1.66:7845');     // the hint goes first...
    expect(h.store.getState().machine.phase).toBe('connected');   // ...and its 4403 is one more failed candidate
    expect(h.store.getState().mac?.address).toBe('192.168.1.60:7845');
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
    expect(h.vault.calls).not.toContain(`remove ${VAULT_KEY}`);
  });

  it('still believes a 4403 from an address the owner typed: it is one of the phone\'s own', async () => {
    const real = new FakeMac();
    const first = harness({ mac: real });
    await paired(first);
    real.moveTo('10.0.0.8', 7845);
    first.mac.last?.close(REMOTE_CLOSE.GOING_AWAY);
    await settle(10);
    await first.store.getState().useAddress({ host: '10.0.0.8', port: 7845 });
    await settle(30);
    expect(first.store.getState().machine.phase).toBe('connected');

    // The Mac forgot this phone since. The typed address is in the record, so what answers there is believed.
    real.refuseReconnects(true);
    first.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(first);

    expect(first.store.getState().machine.phase).toBe('revoked');
    expect(first.vault.items.size).toBe(0);
  });

  it('survives a scanner that breaks its promise and rejects', async () => {
    const h = harness();
    await paired(h);
    h.discovery.find = () => Promise.reject(new Error('the scanner is broken'));
    h.mac.moveTo(MOVED.host, MOVED.port);
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(h);

    // Nothing found, nothing thrown, nothing wiped: it is the ordinary retry.
    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.vault.items.has(VAULT_KEY)).toBe(true);
  });
});

describe('a walk that the machine has called off', () => {
  /**
   * A phone whose Mac has moved, mid-reconnect: the address it knows has failed, and the walk is parked on a browse that has not
   * answered yet. This is when the owner is looking at "Connecting…" and most likely to press Forget or switch apps, and it is the
   * one stretch of the walk with no socket for the machine's `close` effect to reach.
   */
  async function parkedOnTheBrowse(o: Parameters<typeof harness>[0] = {}): Promise<Harness> {
    const h = harness(o);
    await paired(h);
    h.mac.moveTo(MOVED.host, MOVED.port);
    h.discovery.found = [MOVED];                       // what the browse will say once it answers
    h.discovery.hold();
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    h.timers.run();                                    // the retry: the old address is dialled, refused, and the walk waits on the browse
    await settle(30);
    expect(h.store.getState().machine.phase).toBe('connecting');
    expect(h.dialed.at(-1)).toBe(ORIGINAL);
    return h;
  }
  const moved = (h: Harness): number => h.dialed.filter((d) => d === '192.168.1.60:7845').length;

  it('calls off a walk in flight when the owner types an address, and dials what they typed at once', async () => {
    const h = await parkedOnTheBrowse();
    const connections = h.mac.connections.length;

    // The browse is still held, so only a fresh walk can reach the typed address: the parked one would sit on the browse first.
    await h.store.getState().useAddress(MOVED);
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.dialed.at(-1)).toBe('192.168.1.60:7845');
    expect(h.mac.connections.length).toBe(connections + 1);

    // ...and the walk that was called off stays called off when its browse finally answers: no second connection.
    h.discovery.release();
    await settle(60);
    expect(h.mac.connections.length).toBe(connections + 1);
    expect(h.store.getState().machine.phase).toBe('connected');
  });

  it('does not adopt a connection after Forget, when the browse answers late', async () => {
    const h = await parkedOnTheBrowse();
    const connections = h.mac.connections.length;

    await h.store.getState().forget();
    h.discovery.release();
    await settle(60);

    // Before the fix the walk woke up, dialled the moved address with the key it had captured, and the Mac - which still has the
    // registry entry, as it does after any Forget - let it in: a forgotten Mac, connected, with a "last synced" on it.
    expect(moved(h)).toBe(0);
    expect(h.mac.connections.length).toBe(connections);
    expect(h.store.getState().machine.phase).toBe('unpaired');
    expect(h.store.getState().paired).toBe(false);
    expect(h.store.getState().api()).toBeUndefined();
    expect(h.store.getState().connection()).toBeUndefined();
    expect(h.store.getState().lastSyncedAt).toBeUndefined();
    expect(h.store.getState().mac).toBeUndefined();
    expect(h.vault.items.size).toBe(0);
    expect(h.timers.scheduled).toHaveLength(0);
  });

  it('does not adopt a connection after the app left the screen, and reconnects normally on return', async () => {
    const h = await parkedOnTheBrowse();
    const connections = h.mac.connections.length;
    const syncedBefore = h.store.getState().lastSyncedAt;

    h.store.getState().setActive(false);
    h.discovery.release();
    await settle(60);

    // The socket iOS is about to kill must not be shown as live until the heartbeat notices 25 to 40 seconds later.
    expect(moved(h)).toBe(0);
    expect(h.mac.connections.length).toBe(connections);
    expect(h.store.getState().machine.phase).toBe('offline');
    expect(h.store.getState().machine.cause).toBe('backgrounded');
    expect(h.store.getState().api()).toBeUndefined();
    expect(h.store.getState().lastSyncedAt).toBe(syncedBefore);
    expect(h.timers.scheduled).toHaveLength(0);

    // ...and coming back is its own walk, which is not affected by the one that was called off.
    h.store.getState().setActive(true);
    await settle(60);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(moved(h)).toBe(1);
  });

  it('does not adopt a connection after the key went back behind the device lock', async () => {
    let clock = 1_700_000_000_000;
    const lock = lockableVault();
    const h = await parkedOnTheBrowse({ vault: lock.vault, deps: { now: () => clock } });
    const connections = h.mac.connections.length;

    // Off screen for five minutes, and the owner has not yet passed the lock when the browse answers.
    h.store.getState().setActive(false);
    clock += RELOCK_AFTER_MS + 1;
    lock.deny();
    h.store.getState().setActive(true);
    await settle(20);
    expect(h.store.getState().machine.phase).toBe('locked');

    h.discovery.release();
    await settle(60);

    expect(moved(h)).toBe(0);
    expect(h.mac.connections.length).toBe(connections);
    expect(h.store.getState().machine.phase).toBe('locked');
    expect(h.store.getState().api()).toBeUndefined();
  });

  it('closes the socket of a handshake that is still waiting for welcome when the owner presses Forget', async () => {
    const h = harness();
    await paired(h);
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    h.mac.withholdWelcome(true);                       // took the handshake, then went quiet: the walk sits in `hello`

    h.timers.run();
    await settle(30);
    expect(h.store.getState().machine.phase).toBe('connecting');
    expect(h.mac.last?.handshake).toBe('reconnect');
    expect(h.mac.last?.closed).toBe(false);

    await h.store.getState().forget();
    await settle(10);

    // At once, and not when the 15-second wait runs out: the Mac must not be left with a live session for a phone that forgot it.
    expect(h.mac.last?.closed).toBe(true);
    h.mac.withholdWelcome(false);
    await settle(30);
    expect(h.store.getState().machine.phase).toBe('unpaired');
    expect(h.store.getState().api()).toBeUndefined();
    expect(h.timers.scheduled).toHaveLength(0);
  });

  it('leaves a walk alone that nothing has called off', async () => {
    const h = await parkedOnTheBrowse();

    h.discovery.release();
    await settle(60);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('192.168.1.60:7845');
    expect(moved(h)).toBe(1);
  });
});

describe('the network changing under the phone', () => {
  it('tries at once, with the backoff started over, when it was waiting on a retry', async () => {
    const h = harness();
    await paired(h);
    h.mac.moveTo(MOVED.host, MOVED.port);                // gone from the paired address; the new network will bring it back
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(h);
    await reconnectOnce(h);
    await reconnectOnce(h);
    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.store.getState().machine.attempt).toBe(4);
    expect(h.timers.scheduled).toHaveLength(1);          // the next rung of the backoff, waiting

    h.discovery.found = [MOVED];
    h.store.getState().networkChanged();
    await settle(60);

    // No timer was run: the change itself was the retry.
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().machine.attempt).toBe(0);
    expect(h.timers.scheduled).toHaveLength(0);
  });

  it('starts the count over even when the attempt that follows fails', async () => {
    const h = harness();
    await paired(h);
    h.mac.moveTo(MOVED.host, MOVED.port);
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    await reconnectOnce(h);
    await reconnectOnce(h);
    expect(h.store.getState().machine.attempt).toBe(3);

    h.store.getState().networkChanged();
    await settle(60);

    // One failure since the change, so the next wait is the short first rung and not the long one the old network had earned.
    expect(h.store.getState().machine.attempt).toBe(1);
    expect(h.timers.scheduled).toEqual([backoffDelay(1, () => 0)]);
  });

  it('gives an offline phone a fresh chance too', async () => {
    const h = harness();
    await paired(h);
    h.mac.moveTo(MOVED.host, MOVED.port);
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    for (let i = 0; i < 6; i += 1) await reconnectOnce(h);
    expect(h.store.getState().machine.phase).toBe('offline');

    h.discovery.found = [MOVED];
    h.store.getState().networkChanged();
    await settle(60);

    expect(h.store.getState().machine.phase).toBe('connected');
  });

  it('leaves a phone alone that is off screen', async () => {
    const h = harness();
    await paired(h);
    h.store.getState().setActive(false);
    await settle(10);
    const dials = h.dialed.length;
    const asked = h.discovery.asked.length;

    h.store.getState().networkChanged();
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('offline');
    expect(h.store.getState().machine.cause).toBe('backgrounded');
    expect(h.dialed.length).toBe(dials);
    expect(h.discovery.asked.length).toBe(asked);
  });

  it('leaves a phone alone whose key is still behind the device lock', async () => {
    let clock = 1_700_000_000_000;
    const lock = lockableVault();
    const h = harness({ vault: lock.vault, deps: { now: () => clock } });
    await paired(h);
    h.store.getState().setActive(false);
    clock += RELOCK_AFTER_MS + 1;
    lock.deny();
    h.store.getState().setActive(true);
    await settle(30);
    expect(h.store.getState().machine.phase).toBe('locked');
    const dials = h.dialed.length;
    const asked = h.discovery.asked.length;

    h.store.getState().networkChanged();
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('locked');
    expect(h.dialed.length).toBe(dials);
    expect(h.discovery.asked.length).toBe(asked);
  });

  it('leaves a phone alone that is showing a version mismatch: another network does not fix a build', async () => {
    const h = harness();
    await paired(h);
    h.mac.last?.bye('version');
    await settle(10);
    expect(h.store.getState().machine.phase).toBe('offline');
    expect(h.store.getState().machine.cause).toBe('version');
    const dials = h.dialed.length;
    const asked = h.discovery.asked.length;

    h.store.getState().networkChanged();
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('offline');
    expect(h.store.getState().machine.cause).toBe('version');
    expect(h.dialed.length).toBe(dials);
    expect(h.discovery.asked.length).toBe(asked);
    expect(h.timers.scheduled).toHaveLength(0);
  });

  it('asks a connection that looks live whether it is, and replaces one that has gone half-open', async () => {
    const h = harness({ deps: { probeTimeoutMs: 25 } });
    await paired(h);
    const before = h.mac.connections.length;

    // The old Wi-Fi's socket: still open as far as the phone can tell, and nothing goes through it any more.
    h.mac.last?.mute();
    h.store.getState().networkChanged();
    expect(h.store.getState().machine.phase).toBe('connected');   // nothing is assumed before the answer is due
    await sleep(80);
    await settle(10);

    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.store.getState().machine.cause).toBe('dropped');
    expect(h.store.getState().api()).toBeUndefined();

    await reconnectOnce(h);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.mac.connections.length).toBe(before + 1);
  });

  it('leaves a connection alone that answers', async () => {
    const h = harness({ deps: { probeTimeoutMs: 25 } });
    await paired(h);
    const before = h.mac.connections.length;

    h.store.getState().networkChanged();
    await sleep(80);
    await settle(10);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.mac.connections.length).toBe(before);
    expect(h.mac.last?.received.some((f) => f.t === 'ping')).toBe(true);
  });
});

describe('a key that cannot be read when a connect needs it', () => {
  /** A vault whose protected record will not open, on a phone that never prompted for it, so `start()` goes straight to connecting. */
  async function stuckVault(reason: 'locked' | 'unreadable'): Promise<{ vault: FakeVault; mac: FakeMac; allow: () => void }> {
    const first = harness({ enrolled: false });
    await paired(first);
    let allowed = false;
    const real = first.vault.vault;
    const wrapped: Vault = {
      ...real,
      open: async () => (allowed ? real.open() : { ok: false, reason }),
    };
    return {
      vault: { ...first.vault, vault: wrapped },
      mac: first.mac,
      allow: () => {
        allowed = true;
      },
    };
  }

  it('leaves `connecting` for the unlock screen instead of sitting there for good', async () => {
    const { vault, mac, allow } = await stuckVault('locked');
    const h = harness({ mac, vault });
    await h.store.getState().start();
    await settle(30);

    // It used to stay in `connecting`: `connect` is ignored in that phase, so even "Try again" did nothing.
    expect(h.store.getState().machine.phase).toBe('locked');
    expect(h.store.getState().vaultProblem).toBe('locked');
    expect(h.dialed).toEqual([]);

    // ...and the way out works: unlocking connects.
    allow();
    await h.store.getState().unlock();
    await settle(60);
    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().vaultProblem).toBeUndefined();
  });

  it('offers to pair again when the key can never be read', async () => {
    const { vault } = await stuckVault('unreadable');
    const h = harness({ vault });
    await h.store.getState().start();
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('locked');
    expect(h.store.getState().vaultProblem).toBe('unreadable');
  });

  it('treats a record whose key will not decode the same way, without asking the keychain twice', async () => {
    const first = harness({ enrolled: false });
    await paired(first);
    const real = first.vault.vault;
    let opens = 0;
    const wrapped: Vault = {
      ...real,
      open: async () => {
        opens += 1;
        const opened = await real.open();
        return opened.ok ? { ok: true, record: { ...opened.record, sk: '!' } } : opened;
      },
    };
    const h = harness({ vault: { ...first.vault, vault: wrapped } });
    await h.store.getState().start();
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('locked');
    expect(h.store.getState().vaultProblem).toBe('unreadable');
    expect(opens).toBe(1);
  });

  it('is simply unpaired when the record turns out to be gone', async () => {
    const first = harness({ enrolled: false });
    await paired(first);
    first.vault.items.delete(VAULT_KEY);                  // the marker says paired; the record has gone
    const h = harness({ vault: first.vault });
    await h.store.getState().start();
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('unpaired');
  });
});

describe('how long a reconnect waits for the Mac to say welcome', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is much shorter than the wait for a person to type six digits', () => {
    expect(RECONNECT_WELCOME_TIMEOUT_MS).toBe(15_000);
    expect(WELCOME_TIMEOUT_MS).toBe(120_000);
  });

  it('gives up at the short default on a Mac that took the handshake and went quiet, with nothing injected', async () => {
    vi.useFakeTimers();
    const h = harness();                               // neither welcome timeout is overridden: this is what the app runs with
    await paired(h);
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    h.mac.withholdWelcome(true);

    h.timers.run();
    await vi.advanceTimersByTimeAsync(RECONNECT_WELCOME_TIMEOUT_MS - 1_000);
    expect(h.store.getState().machine.phase).toBe('connecting');       // still inside the wait
    await vi.advanceTimersByTimeAsync(2_000);

    // Past 15 s and nowhere near 120: a half-open Mac no longer holds the phone in "Connecting…" for two minutes.
    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.store.getState().machine.cause).toBe('dropped');
    expect(h.timers.scheduled).toHaveLength(1);
  });

  it('gives up on a Mac that took the handshake and went quiet, and tries again', async () => {
    const h = harness({ deps: { reconnectWelcomeTimeoutMs: 30 } });
    await paired(h);
    h.mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    h.mac.withholdWelcome(true);

    h.timers.run();
    await sleep(100);
    await settle(20);

    expect(h.store.getState().machine.phase).toBe('reconnecting');
    expect(h.store.getState().machine.cause).toBe('dropped');
    expect(h.timers.scheduled).toHaveLength(1);

    h.mac.withholdWelcome(false);
    await reconnectOnce(h);
    expect(h.store.getState().machine.phase).toBe('connected');
  });

  it('still gives pairing the long wait by default, where somebody is typing six digits', async () => {
    vi.useFakeTimers();
    const mac = new FakeMac({ withholdWelcome: true });
    const h = harness({ mac });
    let outcome: PairOutcome | undefined;
    void h.store.getState().pairWith(mac.invite()).then((o) => {
      outcome = o;
    });

    await vi.advanceTimersByTimeAsync(RECONNECT_WELCOME_TIMEOUT_MS + 5_000);
    expect(outcome).toBeUndefined();                   // well past the reconnect wait, and still waiting for the owner
    expect(h.store.getState().pairing).toBe(true);

    await vi.advanceTimersByTimeAsync(WELCOME_TIMEOUT_MS);
    expect(outcome?.ok).toBe(false);
    expect(h.store.getState().pairing).toBe(false);
    expect(h.vault.items.size).toBe(0);
  });

  it('takes pairing\'s wait from `welcomeTimeoutMs`, and never from the reconnect one', async () => {
    const mac = new FakeMac({ withholdWelcome: true });
    const h = harness({ mac, deps: { welcomeTimeoutMs: 30, reconnectWelcomeTimeoutMs: 10_000 } });
    const started = Date.now();
    const outcome = await h.store.getState().pairWith(mac.invite());

    expect(outcome.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('forgetting', () => {
  it('closes, wipes and leaves the phone unpaired', async () => {
    const h = harness();
    await paired(h);

    await h.store.getState().forget();
    await settle(10);

    expect(h.store.getState().machine.phase).toBe('unpaired');
    expect(h.store.getState().paired).toBe(false);
    expect(h.store.getState().mac).toBeUndefined();
    expect(h.vault.items.size).toBe(0);
    expect(h.store.getState().api()).toBeUndefined();
  });
});

describe('the stream', () => {
  it('hands every signal to whoever asked for one', async () => {
    const signals: string[] = [];
    const mac = new FakeMac();
    const h = harness({ mac, deps: { onSignal: (s) => signals.push(s.type) } });
    await paired(h);

    h.store.getState().subscribe({ focus: 'c1' });
    mac.last?.send({
      t: 'items',
      seq: 1,
      conversationId: 'c1',
      deltas: [{ op: 'put', item: { kind: 'assistant_text', id: 'a1', text: 'Hi', ts: 1, segmentIndex: 0 } }],
    });
    await settle(10);

    expect(signals).toContain('items');
    // The subscription is per-connection state on the Mac, so the phone re-sends it rather than assuming it survived.
    expect(mac.last?.received.some((f) => f.t === 'sub' && f.focus === 'c1')).toBe(true);
  });

  it('announces `welcome`, which is the only thing that starts a cold sync', async () => {
    const signals: string[] = [];
    const mac = new FakeMac();
    const h = harness({ mac, deps: { onSignal: (s) => signals.push(s.type) } });
    await paired(h);

    // The regression this pins: the connection raises `welcome` during the handshake, while `connection` is still the socket this one
    // is replacing, so `onSignal`'s dying-socket guard drops it — correctly, and every time. It has to be announced from
    // `adoptConnection` instead. Without it `dataStore.sync()` never runs, `projects.summaries()` is never called, and the Sessions
    // list has no populating path but a `summaries.changed` that a quiet Mac never sends.
    expect(signals).toContain('welcome');
    // ...and it is announced only once the link is usable, so a listener that calls straight back finds one.
    expect(h.store.getState().api()).toBeDefined();
  });

  it('announces it again on a reconnect, so a phone that dropped rebuilds its lists', async () => {
    const signals: string[] = [];
    const mac = new FakeMac();
    const h = harness({ mac, deps: { onSignal: (s) => signals.push(s.type) } });
    await paired(h);
    signals.length = 0;

    mac.last?.close(REMOTE_CLOSE.IDLE);
    await settle(10);
    h.timers.run();
    await settle(30);

    expect(signals).toContain('welcome');
  });
});
