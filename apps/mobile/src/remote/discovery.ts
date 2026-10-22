// Finding the Mac again when its address has moved (docs/REMOTE.md §2.2). Pure TypeScript over an injected browser, so the rules —
// which result is the Mac, what is never dialled, how many callers share one scan, when the scan stops — run in a vitest.
// `bonjourDiscovery.ts` is the thin half that drives the native scanner, and the one no test loads.
//
// **What it is for.** The phone used to dial only the address it was paired at, so a new DHCP lease, another network or a Mac that
// fell back to an ephemeral port left it knocking on a door nobody was behind, until the owner forgot the pairing and scanned a
// fresh QR. The Mac now announces `_muxcode._tcp` (packages/protocol/src/discovery.ts), and every connect asks the network where it
// is *while* it tries the addresses it already knows. The id in the announcement is derived from the key the phone pinned at
// pairing, so a phone paired before discovery existed finds its Mac with no re-pairing.
//
// **What it is not: a trust decision.** Anything on the Wi-Fi can announce any instance name, so an address from here is only a
// place to *try*. The handshake still runs against the pinned key (§1.1) and a peer without the private half fails it before a
// payload byte moves. Three things follow, and all are in this file or in the store that calls it: a found address is never
// persisted in the protected record (the connect, not the announcement, is what earns it a place in the marker, and then only as a
// hint to dial first, never as one of the phone's own addresses); a close that is unauthenticated by construction — 4403 — is never
// believed from an address that came only from here, and a 4403 on a connection that is already live is never believed at all
// (connectionStore.ts, machine.ts `causeFromClose`); and a browse does not stop at the first match, because the first match may be
// the decoy (`DISCOVERY_SETTLE_MS`).
//
// **Only the addresses worth dialling.** The scanner reports IPv4 and IPv6, and an IPv6 result is the one that caused trouble on
// Android — a link-local address needs a scope id the socket URL cannot carry — so only IPv4 is used. And only a private or
// link-local one: the Mac's listener refuses everything else on the accept (§2.2), so a result pointing anywhere else is not the
// Mac, and this phone never dials it as one.
//
// **That bounds what the phone dials, not what the scanner touches.** The filters below run on the scanner's *results*, and on iOS
// the library has already acted on an announcement by then: it resolves every `_muxcode._tcp` service it browses, whatever the
// instance is called and wherever it points, by opening a connection to it and waiting for it to become ready (an NWConnection,
// cancelled at once; no payload moves). So a stranger's announcement can make a phone with the app open knock once on an address of
// the stranger's choosing, and a MuxCode Mac on the same network sees each browse as one short socket that never upgrades: the
// resolver hangs up as soon as the connection is ready, so it is a pre-handshake accept that spends none of the per-source budget
// (that is spent at the upgrade, which never comes) and holds one of the listener's 32 socket slots for a moment, with the 5-second
// upgrade deadline as the backstop (§2.2, §5.1). That is accepted: it is one handshake-less TCP connect, and the only way to avoid it
// is a resolver of our own that checks the name first.

import { mdnsInstanceMatches } from '@protocol/discovery';

/** Where a Mac was seen. Never a key: whoever answers there still has to prove they hold the pinned one. */
export interface FoundAddress {
  host: string;
  port: number;
}

export interface MacDiscovery {
  /**
   * Browse for the Mac with this id. Resolves with every address seen up to `DISCOVERY_SETTLE_MS` after the first (at most
   * `MAX_FOUND_ADDRESSES`, in the order they were first seen), or `[]` at the deadline; never rejects, because "the scan could not
   * run" (permission refused, no radio, a native failure) and "the Mac is not on this network" are the same answer to the caller —
   * keep trying the addresses it already has.
   */
  find(id: string, o: { timeoutMs: number }): Promise<FoundAddress[]>;
}

/** No discovery: resolves empty at once. The default, so a store built without a scanner behaves exactly as it did before one existed. */
export const noDiscovery: MacDiscovery = Object.freeze({
  find: () => Promise.resolve([]),
});

/**
 * How long a connect waits for the network to name the Mac. mDNS answers a query in tens of milliseconds on a healthy LAN, but the
 * scanner also has to resolve an address after it has seen the name, and a phone that has just joined a network may need a moment
 * to get its multicast going. Four seconds is long enough for that and short enough that a Mac which is simply off does not hold up
 * the retry that follows.
 */
export const DISCOVERY_TIMEOUT_MS = 4_000;

/**
 * How long a browse keeps collecting after its first match. Anything on the network can announce a name that carries the Mac's id (the
 * id is public — the real Mac announces it), and a stale record from a Mac that has since moved lingers until its TTL runs out, so the
 * first result to resolve is not necessarily the Mac. A window this short costs a moved Mac well under a second, and is long enough
 * for the real announcement to resolve behind a decoy's on any LAN (§2.2: "one more failed candidate, not the end of the walk"). Never
 * past the caller's own deadline.
 */
export const DISCOVERY_SETTLE_MS = 600;

/**
 * The most addresses one browse hands back. The walk dials them one after another, up to 8 s to connect and 8 s to hear the prelude
 * each, so a list a stranger can grow at will is a way to hold a phone in "Connecting…" for as long as the stranger likes.
 */
export const MAX_FOUND_ADDRESSES = 4;

// ---------------------------------------------------------------------------------------------------------------------------------
// Reading a scan
// ---------------------------------------------------------------------------------------------------------------------------------

/** What the native scanner reports for one service. Structural, so the library's own type satisfies it and a test needs no import. */
export interface BrowsedService {
  name: string;
  ipv4?: string | undefined;
  ipv6?: string | undefined;
  hostname?: string | undefined;
  port?: number | undefined;
}

/**
 * Whether this is a dotted-quad the Mac's listener would accept a connection from: `10/8`, `172.16/12`, `192.168/16` or link-local
 * `169.254/16` (§2.2). Loopback is left out on purpose — this phone dialling itself finds no Mac — and so is the CGNAT range, which
 * the listener refuses by default.
 */
export function isLanIPv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/**
 * The addresses in one batch of scan results that belong to the Mac with this id, in the order the scanner listed them. IPv4 only,
 * LAN only, and a result with no address or no port is skipped rather than guessed at. Duplicates collapse: the same Mac reached
 * through two interfaces is two results with one name and, often, one address.
 */
export function foundAddresses(results: readonly BrowsedService[], id: string): FoundAddress[] {
  const out: FoundAddress[] = [];
  if (!Array.isArray(results)) return out;
  for (const r of results) {
    if (!r || typeof r.name !== 'string' || !mdnsInstanceMatches(r.name, id)) continue;
    if (typeof r.ipv4 !== 'string' || !isLanIPv4(r.ipv4)) continue;
    const port = r.port;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (out.some((a) => a.host === r.ipv4 && a.port === port)) continue;
    out.push({ host: r.ipv4, port });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Sharing one scan
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The native scanner, as far as this file needs it. `start` begins browsing and calls `onBatch` with the **whole** list of services
 * resolved so far each time it changes (the library's own contract, and it may call with an empty list first); it resolves with the
 * function that stops the browse. It may reject — a refused permission is a rejection — and `createDiscovery` reads that as "nothing
 * found".
 */
export interface ServiceBrowser {
  start(onBatch: (results: readonly BrowsedService[]) => void): Promise<() => void>;
}

export interface DiscoveryOptions {
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface Waiter {
  id: string;
  /** The caller's own deadline. */
  timer: unknown;
  /** Running once the first match has been seen: the end of the settle window. */
  settleTimer?: unknown;
  /** Every address seen for this id so far, in the order first seen, so one that drops out of the scan mid-window is still reported. */
  seen: FoundAddress[];
  resolve: (found: FoundAddress[]) => void;
}

interface Browse {
  /** Everyone who wanted this scan has been answered, so it must stop — even if it has not finished starting. */
  cancelled: boolean;
  stop?: () => void;
}

/**
 * A `MacDiscovery` over any `ServiceBrowser`.
 *
 * **One scan, however many callers.** The library's `Scanner` is a process-wide singleton: a second `scan()` while one runs is
 * ignored, and a `stop()` ends it for everybody. A connect that overlaps another — the retry timer and the owner's "Try again", or
 * a network change landing mid-attempt — must therefore share the scan that is running, and the scan must stop only when no `find`
 * is left waiting on it. A new scan also never starts before the previous one's `start` has finished, so the `stop()` of a browse
 * that was still waiting on a permission sheet cannot kill the one that replaced it. (That is the JS side. On Android the native
 * scanner goes on reporting "scanning" for a moment after `stop()`, and `whenScanIdle` is what `bonjourDiscovery.ts` waits on.)
 *
 * **A browse does not end at its first match.** Whoever resolves first is not necessarily the Mac: a stale record, or a stranger
 * who announced a name carrying the (public) id, can beat it, and ending the scan at once would also cancel the real Mac's pending
 * address resolve. So a `find` that has seen a match keeps collecting for `DISCOVERY_SETTLE_MS`, and answers with every matching
 * address, at most `MAX_FOUND_ADDRESSES`. It answers sooner only when that cap is already full, and never later than its own
 * deadline — at the deadline it answers with what it has, which is `[]` only when it saw nothing.
 *
 * A `find` that joins a running scan starts from what that scan has already seen, and gets the same window from there.
 */
export function createDiscovery(browser: ServiceBrowser, o: DiscoveryOptions = {}): MacDiscovery {
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  const waiters = new Set<Waiter>();
  let current: Browse | undefined;
  let latest: readonly BrowsedService[] = [];
  /** The previous browse's start-and-stop. A new one chains behind it. */
  let previous: Promise<void> = Promise.resolve();

  const stopQuietly = (stop: () => void): void => {
    try {
      stop();
    } catch {
      /* a scanner that is already gone has nothing left to stop */
    }
  };

  const endBrowse = (): void => {
    const browse = current;
    current = undefined;
    latest = [];
    if (!browse) return;
    browse.cancelled = true;
    if (browse.stop) stopQuietly(browse.stop);
  };

  const settle = (waiter: Waiter): void => {
    if (!waiters.delete(waiter)) return;
    clearTimer(waiter.timer);
    if (waiter.settleTimer !== undefined) clearTimer(waiter.settleTimer);
    waiter.resolve(waiter.seen.map((a) => ({ ...a })));
    if (waiters.size === 0) endBrowse();
  };

  const flush = (): void => {
    for (const waiter of [...waiters]) {
      for (const at of foundAddresses(latest, waiter.id)) {
        if (waiter.seen.length >= MAX_FOUND_ADDRESSES) break;
        if (!waiter.seen.some((a) => a.host === at.host && a.port === at.port)) waiter.seen.push(at);
      }
      if (waiter.seen.length === 0) continue;
      if (waiter.seen.length >= MAX_FOUND_ADDRESSES) settle(waiter);
      else if (waiter.settleTimer === undefined) waiter.settleTimer = setTimer(() => settle(waiter), DISCOVERY_SETTLE_MS);
    }
  };

  const begin = (): void => {
    const browse: Browse = { cancelled: false };
    current = browse;
    latest = [];
    previous = previous.then(async () => {
      if (browse.cancelled) return;                    // everyone gave up before this browse got its turn
      try {
        const stop = await browser.start((batch) => {
          if (current !== browse) return;
          latest = batch;
          flush();
        });
        if (browse.cancelled) stopQuietly(stop);       // the last caller left while the scanner was still starting
        else browse.stop = stop;
      } catch {
        if (current !== browse) return;
        for (const waiter of [...waiters]) settle(waiter);
      }
    });
  };

  return {
    find(id, { timeoutMs }) {
      return new Promise<FoundAddress[]>((resolve) => {
        const waiter: Waiter = { id, timer: undefined, seen: [], resolve };
        waiters.add(waiter);
        waiter.timer = setTimer(() => settle(waiter), timeoutMs);
        if (current) flush();
        else begin();
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Starting a scan on a scanner that may still be stopping
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * How long `whenScanIdle` waits for a stopping scanner to say so. NsdManager reports a stop within a few milliseconds when it
 * reports one at all; this is only the bound for the day it does not (`onStopDiscoveryFailed` never clears the flag), so that a
 * wedged scanner costs a browse a second and a half and not the whole `DISCOVERY_TIMEOUT_MS`.
 */
export const SCAN_IDLE_WAIT_MS = 1_500;

/** The native scanner's "running" flag, as far as `whenScanIdle` needs it. The library's `Scanner` satisfies this with two arrows. */
export interface ScanStateSource {
  isScanning(): boolean;
  /** Calls `onChange` with the current state soon after it is attached, and again at every change (the library's `listenForScanState`). */
  listen(onChange: (scanning: boolean) => void): { remove(): void };
}

/**
 * Resolves when the native scanner is not scanning, or after `SCAN_IDLE_WAIT_MS`, whichever comes first. Never rejects.
 *
 * **Why `Scanner.stop()` is not the end of a scan.** On Android the library's `scan()` returns at once, without a word, while its
 * `isScanning` flag is set; `stop()` asks NsdManager to stop but leaves the flag alone, and the flag is cleared later, by
 * `onDiscoveryStopped`, on the manager's own thread. A browse that started in that gap was a `scan()` that did nothing: no results,
 * and a caller that waited its whole deadline for nothing. `createDiscovery` serialises the JS side only, so the wait for the native
 * side is this, called by `bonjourDiscovery.ts` just before it scans. On iOS `stop()` clears the flag itself and this resolves at
 * once, as it does on any scanner that is idle — then without attaching a listener at all.
 *
 * If the flag never clears the wait is cut off and the scan is attempted anyway: that is a no-op on the library's side, and the
 * caller's own deadline ends the browse as it would end any other that found nothing.
 */
export function whenScanIdle(source: ScanStateSource, o: DiscoveryOptions & { capMs?: number } = {}): Promise<void> {
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  return new Promise<void>((resolve) => {
    let done = false;
    let timer: unknown;
    let listener: { remove(): void } | undefined;
    const finish = (): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimer(timer);
      try {
        listener?.remove();
      } catch {
        /* a listener that is already gone has nothing left to remove */
      }
      resolve();
    };
    try {
      if (!source.isScanning()) {
        finish();
        return;
      }
      timer = setTimer(finish, o.capMs ?? SCAN_IDLE_WAIT_MS);
      listener = source.listen((scanning) => {
        if (!scanning) finish();
      });
      if (done) listener.remove();                     // the first callback can be synchronous, before `listener` was assigned
    } catch {
      finish();                                        // a scanner that cannot say whether it is running will say so again at `scan()`
    }
  });
}
