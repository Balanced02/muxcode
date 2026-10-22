// How the phone finds the Mac again, without trusting what it finds (docs/REMOTE.md §2.2, §1.1).
//
// Two halves, both pure: which scan results are the Mac's and worth dialling, and how many callers share one scan and when it
// stops. The native scanner is not here - `bonjourDiscovery.ts` is the thin translation into it - so a fake browser stands in,
// and what matters about it is only that it can be slow, can refuse, and can only be asked to start one scan at a time.

import { describe, expect, it } from 'vitest';

import { MDNS_SERVICE_TYPE, macDiscoveryId, mdnsInstanceName } from '@protocol/discovery';
import { generateKeyPair } from '@protocol/noise/index';

import {
  DISCOVERY_SETTLE_MS,
  DISCOVERY_TIMEOUT_MS,
  MAX_FOUND_ADDRESSES,
  SCAN_IDLE_WAIT_MS,
  createDiscovery,
  foundAddresses,
  isLanIPv4,
  noDiscovery,
  whenScanIdle,
  type BrowsedService,
  type ScanStateSource,
  type ServiceBrowser,
} from '@mobile/remote/discovery';

import { randomBytes, settle } from './helpers/fakeMac';
import { TestTimers } from './helpers/fakeVault';

const id = macDiscoveryId(generateKeyPair(randomBytes).publicKey);
const otherId = macDiscoveryId(generateKeyPair(randomBytes).publicKey);
const mine = (extra: Partial<BrowsedService> = {}): BrowsedService => ({
  name: mdnsInstanceName(id),
  ipv4: '192.168.1.60',
  hostname: 'a-mac.local',
  port: 7845,
  ...extra,
});

describe('which scan results are the Mac', () => {
  it('keeps the results whose instance name carries the id, and nobody else', () => {
    const results: BrowsedService[] = [mine(), { ...mine(), name: mdnsInstanceName(otherId) }, { ...mine(), name: 'Living Room TV' }];
    expect(foundAddresses(results, id)).toEqual([{ host: '192.168.1.60', port: 7845 }]);
  });

  it('knows the instance after mDNS has renamed it or escaped the space', () => {
    expect(foundAddresses([mine({ name: `${mdnsInstanceName(id)} (2)` })], id)).toHaveLength(1);
    expect(foundAddresses([mine({ name: `MuxCode\\032${id}` })], id)).toHaveLength(1);
  });

  it('uses IPv4 only: a result with no IPv4 is skipped, IPv6 or not', () => {
    expect(foundAddresses([mine({ ipv4: undefined, ipv6: 'fe80:0:0:0:1c2b:3d4e:5f60:7182' })], id)).toEqual([]);
    expect(foundAddresses([mine({ ipv4: undefined })], id)).toEqual([]);
    // Both present: the v4 address is what is dialled.
    expect(foundAddresses([mine({ ipv6: 'fe80:0:0:0:1c2b:3d4e:5f60:7182' })], id)).toEqual([{ host: '192.168.1.60', port: 7845 }]);
  });

  it('skips a result with no usable port rather than guessing the default', () => {
    expect(foundAddresses([mine({ port: undefined })], id)).toEqual([]);
    expect(foundAddresses([mine({ port: 0 })], id)).toEqual([]);
    expect(foundAddresses([mine({ port: 70_000 })], id)).toEqual([]);
    expect(foundAddresses([mine({ port: 7845.5 })], id)).toEqual([]);
  });

  it('collapses the same address seen twice and keeps different ports apart', () => {
    const results = [mine(), mine({ name: `${mdnsInstanceName(id)} (2)` }), mine({ port: 52_731 })];
    expect(foundAddresses(results, id)).toEqual([
      { host: '192.168.1.60', port: 7845 },
      { host: '192.168.1.60', port: 52_731 },
    ]);
  });

  it('never returns an address outside the ranges the Mac would accept a connection from', () => {
    // The Mac refuses everything else at the TCP accept (§2.2), and following an announcement to a public host would let a stranger
    // steer this phone's connection to an arbitrary place.
    for (const ipv4 of ['8.8.8.8', '127.0.0.1', '100.64.0.9', '172.32.0.1', '172.15.0.1', '0.0.0.0', '224.0.0.251', '192.169.1.1']) {
      expect(foundAddresses([mine({ ipv4 })], id), ipv4).toEqual([]);
    }
    for (const ipv4 of ['10.0.0.8', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.10.20']) {
      expect(foundAddresses([mine({ ipv4 })], id), ipv4).toHaveLength(1);
    }
  });

  it('tolerates garbage from the native side', () => {
    expect(foundAddresses(undefined as unknown as BrowsedService[], id)).toEqual([]);
    expect(foundAddresses([null, {}, { name: 5 }] as unknown as BrowsedService[], id)).toEqual([]);
    expect(foundAddresses([mine()], 'not-an-id')).toEqual([]);
  });

  it('reads a dotted quad strictly', () => {
    expect(isLanIPv4('192.168.1.24')).toBe(true);
    expect(isLanIPv4('192.168.1')).toBe(false);
    expect(isLanIPv4('192.168.1.24.5')).toBe(false);
    expect(isLanIPv4('192.168.1.x')).toBe(false);
    expect(isLanIPv4('192.168.1.256')).toBe(false);
    expect(isLanIPv4('::ffff:192.168.1.24')).toBe(false);
    expect(isLanIPv4('')).toBe(false);
  });

  it('pins the service type the Mac announces, and a deadline of a few seconds', () => {
    expect(MDNS_SERVICE_TYPE).toBe('_muxcode._tcp');
    expect(DISCOVERY_TIMEOUT_MS).toBeGreaterThan(1_000);
    expect(DISCOVERY_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});

/** A scanner by hand: counts starts and stops, and is told what it has seen. */
class FakeBrowser implements ServiceBrowser {
  starts = 0;
  stops = 0;
  /** When set, `start` waits on it (a permission sheet), or rejects. */
  gate: Promise<void> | undefined;
  failWith: Error | undefined;
  private onBatch: ((results: readonly BrowsedService[]) => void) | undefined;
  /** The scan this browser is running right now; the real library has exactly one. */
  running = false;

  async start(onBatch: (results: readonly BrowsedService[]) => void): Promise<() => void> {
    this.starts += 1;
    if (this.gate) await this.gate;
    if (this.failWith) throw this.failWith;
    this.running = true;
    this.onBatch = onBatch;
    onBatch([]);                                       // the library calls back once as soon as it is attached
    return () => {
      this.stops += 1;
      this.running = false;
      this.onBatch = undefined;
    };
  }

  see(...results: BrowsedService[]): void {
    this.onBatch?.(results);
  }
}

describe('discovery that answers nothing', () => {
  it('resolves empty at once', async () => {
    await expect(noDiscovery.find(id, { timeoutMs: 4_000 })).resolves.toEqual([]);
  });
});

describe('one scan, however many callers', () => {
  function discover() {
    const browser = new FakeBrowser();
    const timers = new TestTimers();
    const discovery = createDiscovery(browser, { setTimer: timers.set, clearTimer: timers.clear });
    return { browser, timers, discovery };
  }

  it('answers once the settle window after the first match has passed, and stops scanning', async () => {
    const { browser, timers, discovery } = discover();
    const found = discovery.find(id, { timeoutMs: 4_000 });
    await settle();
    expect(browser.running).toBe(true);

    browser.see({ ...mine(), name: mdnsInstanceName(otherId) });     // somebody else's: not an answer, and no window opens for it
    expect(timers.scheduled).toEqual([4_000]);
    browser.see(mine());
    expect(timers.scheduled).toEqual([4_000, DISCOVERY_SETTLE_MS]);
    await settle();
    expect(browser.running).toBe(true);                // still collecting: the first match is not the end of the browse

    timers.fire(DISCOVERY_SETTLE_MS);
    await expect(found).resolves.toEqual([{ host: '192.168.1.60', port: 7845 }]);
    await settle();
    expect(browser.stops).toBe(1);
    expect(browser.running).toBe(false);
    expect(timers.scheduled).toEqual([]);              // neither timer outlives the answer
  });

  it('resolves empty at the deadline, stops scanning, and does not reject', async () => {
    const { browser, timers, discovery } = discover();
    const found = discovery.find(id, { timeoutMs: 4_000 });
    await settle();
    expect(timers.scheduled).toEqual([4_000]);

    timers.run();
    await expect(found).resolves.toEqual([]);
    await settle();
    expect(browser.stops).toBe(1);
  });

  it('shares a scan between callers that overlap, and stops it only when the last one has its answer', async () => {
    const { browser, timers, discovery } = discover();
    const a = discovery.find(id, { timeoutMs: 4_000 });
    const b = discovery.find(id, { timeoutMs: 4_000 });
    const other = discovery.find(otherId, { timeoutMs: 4_000 });
    await settle();
    expect(browser.starts).toBe(1);

    browser.see(mine());
    timers.fire(DISCOVERY_SETTLE_MS);
    await expect(a).resolves.toHaveLength(1);
    await expect(b).resolves.toHaveLength(1);
    await settle();
    expect(browser.stops).toBe(0);                     // somebody is still waiting on this scan

    timers.run();
    await expect(other).resolves.toEqual([]);
    await settle();
    expect(browser.stops).toBe(1);
    expect(browser.starts).toBe(1);
  });

  it('answers a caller that joins a running scan from what it has already seen, after its own settle window', async () => {
    const { browser, timers, discovery } = discover();
    const first = discovery.find(otherId, { timeoutMs: 4_000 });
    await settle();
    browser.see(mine());
    const joined = discovery.find(id, { timeoutMs: 4_000 });
    await settle();
    expect(browser.starts).toBe(1);
    expect(timers.scheduled).toContain(DISCOVERY_SETTLE_MS);

    timers.fire(DISCOVERY_SETTLE_MS);
    await expect(joined).resolves.toEqual([{ host: '192.168.1.60', port: 7845 }]);
    void first;
  });

  it('starts a fresh scan for a caller that arrives after the last one finished', async () => {
    const { browser, timers, discovery } = discover();
    const first = discovery.find(id, { timeoutMs: 4_000 });
    await settle();
    browser.see(mine());
    timers.fire(DISCOVERY_SETTLE_MS);
    await first;
    await settle();

    const second = discovery.find(id, { timeoutMs: 4_000 });
    await settle();
    expect(browser.starts).toBe(2);
    browser.see(mine({ ipv4: '192.168.1.61' }));
    timers.fire(DISCOVERY_SETTLE_MS);
    await expect(second).resolves.toEqual([{ host: '192.168.1.61', port: 7845 }]);
  });

  it('reads a scanner that refuses to start as "not found", for every caller waiting on it', async () => {
    const { browser, discovery } = discover();
    browser.failWith = new Error('local network permission refused');
    const a = discovery.find(id, { timeoutMs: 4_000 });
    const b = discovery.find(id, { timeoutMs: 4_000 });
    await expect(a).resolves.toEqual([]);
    await expect(b).resolves.toEqual([]);
  });

  it('stops a scan whose last caller left while it was still waiting on a permission sheet', async () => {
    const { browser, timers, discovery } = discover();
    let allow!: () => void;
    browser.gate = new Promise<void>((resolve) => {
      allow = resolve;
    });
    const found = discovery.find(id, { timeoutMs: 4_000 });
    await settle();
    timers.run();                                      // the deadline passes with the sheet still up
    await expect(found).resolves.toEqual([]);

    allow();
    await settle(20);
    // It started after all, found nobody to tell, and was stopped at once rather than left scanning for a caller that is gone.
    expect(browser.starts).toBe(1);
    expect(browser.stops).toBe(1);
    expect(browser.running).toBe(false);
  });

  it('never starts a second scan on top of one that is still starting', async () => {
    const { browser, timers, discovery } = discover();
    let allow!: () => void;
    browser.gate = new Promise<void>((resolve) => {
      allow = resolve;
    });
    const first = discovery.find(id, { timeoutMs: 4_000 });
    await settle();
    timers.run();
    await first;

    // A new caller while the old browse is still stuck in `start`: the library has one scanner, so this must queue behind it.
    const second = discovery.find(id, { timeoutMs: 4_000 });
    await settle();
    expect(browser.starts).toBe(1);

    browser.gate = undefined;
    allow();
    await settle(30);
    expect(browser.starts).toBe(2);
    expect(browser.stops).toBe(1);                     // the first browse, stopped before the second began
    browser.see(mine());
    timers.fire(DISCOVERY_SETTLE_MS);
    await expect(second).resolves.toHaveLength(1);
  });
});

describe('a browse does not end at its first match', () => {
  function discover() {
    const browser = new FakeBrowser();
    const timers = new TestTimers();
    const discovery = createDiscovery(browser, { setTimer: timers.set, clearTimer: timers.clear });
    return { browser, timers, discovery };
  }
  const decoy = mine({ name: `${mdnsInstanceName(id)} b`, ipv4: '192.168.1.66' });

  it('keeps the real Mac in the answer when a decoy resolves first', async () => {
    const { browser, timers, discovery } = discover();
    const found = discovery.find(id, { timeoutMs: 4_000 });
    await settle();

    // Anyone can announce a name that carries the (public) id. The decoy resolves first; the Mac's own record a moment later, inside
    // the window. Resolving at the first match would have stopped the scan and returned the decoy alone.
    browser.see(decoy);
    browser.see(decoy, mine());
    timers.fire(DISCOVERY_SETTLE_MS);

    await expect(found).resolves.toEqual([
      { host: '192.168.1.66', port: 7845 },
      { host: '192.168.1.60', port: 7845 },
    ]);
  });

  it('opens one window per caller, at its first match, and does not extend it for the ones that follow', async () => {
    const { browser, timers, discovery } = discover();
    const found = discovery.find(id, { timeoutMs: 4_000 });
    await settle();

    browser.see(decoy);
    browser.see(decoy, mine());
    browser.see(decoy, mine(), mine({ ipv4: '192.168.1.61' }));
    expect(timers.scheduled).toEqual([4_000, DISCOVERY_SETTLE_MS]);
    timers.fire(DISCOVERY_SETTLE_MS);
    await expect(found).resolves.toHaveLength(3);
  });

  it(`hands back at most ${MAX_FOUND_ADDRESSES} addresses, and does not wait out the window once it has them`, async () => {
    const { browser, timers, discovery } = discover();
    const found = discovery.find(id, { timeoutMs: 4_000 });
    await settle();

    // A stranger can announce as many instance names as it likes, and the walk dials every address in series (8 s to connect, 8 s to
    // hear the prelude, each): the list a browse hands back is bounded, in the order the results were first seen.
    const many = Array.from({ length: 9 }, (_, i) => mine({ name: `${mdnsInstanceName(id)} ${i}`, ipv4: `192.168.1.${100 + i}` }));
    browser.see(...many);

    await expect(found).resolves.toEqual(many.slice(0, MAX_FOUND_ADDRESSES).map((r) => ({ host: r.ipv4, port: 7845 })));
    await settle();
    expect(browser.stops).toBe(1);
    expect(timers.scheduled).toEqual([]);
  });

  it('keeps an address that dropped out of the scan again before the window closed', async () => {
    const { browser, timers, discovery } = discover();
    const found = discovery.find(id, { timeoutMs: 4_000 });
    await settle();

    browser.see(decoy);
    browser.see(mine());                               // the decoy's record lapsed; the Mac's is all that is listed now
    timers.fire(DISCOVERY_SETTLE_MS);

    await expect(found).resolves.toEqual([
      { host: '192.168.1.66', port: 7845 },
      { host: '192.168.1.60', port: 7845 },
    ]);
  });

  it('never outlasts the caller\'s own deadline: at the deadline it answers with what it has', async () => {
    const { browser, timers, discovery } = discover();
    const found = discovery.find(id, { timeoutMs: 4_000 });
    await settle();

    browser.see(mine());
    timers.fire(4_000);                                // the deadline lands inside the settle window

    await expect(found).resolves.toEqual([{ host: '192.168.1.60', port: 7845 }]);
    await settle();
    expect(browser.stops).toBe(1);
    expect(timers.scheduled).toEqual([]);              // the settle timer was cleared with the answer, not left to fire on a stranger
  });

  it('has a window of well under a second inside a deadline of several', () => {
    expect(DISCOVERY_SETTLE_MS).toBeGreaterThan(0);
    expect(DISCOVERY_SETTLE_MS).toBeLessThan(1_000);
    expect(DISCOVERY_SETTLE_MS).toBeLessThan(DISCOVERY_TIMEOUT_MS);
    expect(MAX_FOUND_ADDRESSES).toBe(4);
  });
});

/** The native scanner's running flag, by hand: a stop that has been asked for and has not yet been reported. */
class FakeScanState implements ScanStateSource {
  scanning: boolean;
  listeners = 0;
  removed = 0;
  failWith: Error | undefined;
  private subscribers = new Set<(scanning: boolean) => void>();

  constructor(scanning: boolean) {
    this.scanning = scanning;
  }

  isScanning(): boolean {
    if (this.failWith) throw this.failWith;
    return this.scanning;
  }

  listen(onChange: (scanning: boolean) => void): { remove(): void } {
    if (this.failWith) throw this.failWith;
    this.listeners += 1;
    this.subscribers.add(onChange);
    return {
      remove: () => {
        this.removed += 1;
        this.subscribers.delete(onChange);
      },
    };
  }

  /** NsdManager's `onDiscoveryStopped` (or a scan starting) arriving. */
  report(scanning: boolean): void {
    this.scanning = scanning;
    for (const fn of [...this.subscribers]) fn(scanning);
  }
}

describe('starting a scan on a scanner that is still stopping', () => {
  const idleWait = (state: ScanStateSource, timers: TestTimers) => whenScanIdle(state, { setTimer: timers.set, clearTimer: timers.clear });

  it('goes straight ahead on a scanner that is idle, without attaching a listener', async () => {
    const state = new FakeScanState(false);
    const timers = new TestTimers();
    await idleWait(state, timers);
    expect(state.listeners).toBe(0);
    expect(timers.scheduled).toEqual([]);
  });

  it('waits for a scanner that reports it is still scanning to say that it has stopped', async () => {
    // Android: `Scanner.stop()` has returned, `isScanning` is still true, and `scan()` would be a silent no-op until it clears.
    const state = new FakeScanState(true);
    const timers = new TestTimers();
    let idle = false;
    const waiting = idleWait(state, timers).then(() => {
      idle = true;
    });
    await settle(20);
    expect(idle).toBe(false);
    expect(timers.scheduled).toEqual([SCAN_IDLE_WAIT_MS]);

    state.report(true);                                // a repeat of the state it is already in is not the stop
    await settle(20);
    expect(idle).toBe(false);

    state.report(false);
    await waiting;
    expect(idle).toBe(true);
    expect(state.removed).toBe(1);                     // the listener is not left attached
    expect(timers.scheduled).toEqual([]);              // ...and neither is the cap
  });

  it('gives up after the cap on a scanner whose stop is never reported, and removes its listener', async () => {
    const state = new FakeScanState(true);
    const timers = new TestTimers();
    const waiting = idleWait(state, timers);
    await settle(20);

    timers.fire(SCAN_IDLE_WAIT_MS);
    await waiting;
    expect(state.removed).toBe(1);
    state.report(false);                               // a late report changes nothing and does not throw
    expect(state.removed).toBe(1);
  });

  it('copes with a listener that calls back before it has been handed back', async () => {
    // The library reports the current state soon after `listen` and may do it before `listen` returns; the listener is still removed.
    const timers = new TestTimers();
    let removed = 0;
    await whenScanIdle(
      {
        isScanning: () => true,
        listen: (onChange) => {
          onChange(false);
          return { remove: () => void (removed += 1) };
        },
      },
      { setTimer: timers.set, clearTimer: timers.clear },
    );
    expect(removed).toBe(1);
    expect(timers.scheduled).toEqual([]);
  });

  it('never rejects: a scanner that cannot say whether it is running is left to fail at `scan()`', async () => {
    const state = new FakeScanState(true);
    state.failWith = new Error('the native module is not linked');
    await expect(idleWait(state, new TestTimers())).resolves.toBeUndefined();
  });

  it('waits for less than the deadline of a browse, so a wedged scanner does not eat the whole of it', () => {
    expect(SCAN_IDLE_WAIT_MS).toBeGreaterThan(0);
    expect(SCAN_IDLE_WAIT_MS).toBeLessThan(DISCOVERY_TIMEOUT_MS);
  });
});
