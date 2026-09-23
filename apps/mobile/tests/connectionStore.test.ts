// The store: the machine's effects actually carried out, against a Mac that speaks the real wire and a secure store that behaves
// like the real one.
//
// This is where the rules stop being assertions about a reducer and become assertions about the app: pairing writes the key,
// a drop reconnects, 4403 wipes, Forget leaves nothing, and a Mac that has moved is found at the other address it answered on.

import { describe, expect, it } from 'vitest';

import { REMOTE_CLOSE } from '@protocol/frames';
import { RELOCK_AFTER_MS } from '@mobile/remote/machine';
import { decodeVault } from '@mobile/remote/vault';
import { createConnectionStore, type ConnectionDeps, type RemoteStore } from '@mobile/state/connectionStore';

import { FakeMac, randomBytes, settle } from './helpers/fakeMac';
import { TestTimers, fakeVault, type FakeVault } from './helpers/fakeVault';

interface Harness {
  store: RemoteStore;
  mac: FakeMac;
  vault: FakeVault;
  timers: TestTimers;
}

function harness(o: { mac?: FakeMac; vault?: FakeVault; enrolled?: boolean; deps?: Partial<ConnectionDeps> } = {}): Harness {
  const mac = o.mac ?? new FakeMac();
  const vault = o.vault ?? fakeVault();
  const timers = new TestTimers();
  const store = createConnectionStore({
    vault: vault.vault,
    probeAuth: async () => ({ hasHardware: true, isEnrolled: o.enrolled !== false }),
    randomBytes,
    socket: mac.factory(),
    deviceFacts: { name: 'Test phone', platform: 'ios', appVersion: '0.1.0', buildNumber: 1 },
    setTimer: timers.set,
    clearTimer: timers.clear,
    random: () => 0,
    tickIntervalMs: 60_000,
    ...o.deps,
  });
  return { store, mac, vault, timers };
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

  it('wipes the key and goes back to pairing when the Mac closes 4403', async () => {
    const h = harness();
    await paired(h);

    h.mac.last?.close(REMOTE_CLOSE.UNAUTHORISED);
    await settle(10);

    expect(h.store.getState().machine.phase).toBe('revoked');
    expect(h.vault.items.size).toBe(0);
    // Nothing is retried: the key is gone at the Mac, which is where enforcement lives (§4.3).
    expect(h.timers.scheduled).toHaveLength(0);

    h.store.getState().acknowledgeRevoked();
    expect(h.store.getState().machine.phase).toBe('unpaired');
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

describe('a Mac whose address has moved', () => {
  it('finds it at another address it has answered on, and remembers the new one', async () => {
    const mac = new FakeMac();
    const h = harness({ mac });
    await paired(h);

    // The owner types the new address while nothing is connected, exactly where the UI offers it (§2.2).
    h.mac.last?.close(REMOTE_CLOSE.GOING_AWAY);
    await settle(10);
    await h.store.getState().useAddress({ host: '10.0.0.8', port: 7845 });
    await settle(30);

    expect(h.store.getState().machine.phase).toBe('connected');
    expect(h.store.getState().mac?.address).toBe('10.0.0.8:7845');
    const stored = decodeVault(h.vault.items.get('muxcode.remote.v1')?.value);
    // The pinned key is untouched: an address typed wrongly costs a failed handshake and nothing else (§1.1).
    expect(stored?.addresses).toContain('192.168.1.24:7845');
    expect(stored?.macStatic.length).toBeGreaterThan(0);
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
