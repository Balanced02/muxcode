// The device half of discovery: `@dawidzawada/bonjour-zeroconf` over Bonjour (iOS) and NsdManager (Android) (docs/REMOTE.md §2.2).
//
// Everything that can be decided without a device is decided in `discovery.ts` — which result is the Mac, which address is worth
// dialling, how concurrent callers share a scan — and this is only the translation into the library's API. Like `expoVault.ts` it
// is the one module here that no test loads. What is worth knowing about it:
//
//  - **A failure of any kind is "nothing found".** A refused Local Network permission, a native module that is not linked, a
//    scanner that throws on a radio that is off: the caller's answer to all of them is the same — keep trying the addresses it
//    already has. `createDiscovery` turns a rejected `start` into an empty answer, and nothing here logs: not the service names,
//    not the addresses, not the error text.
//  - **The permission is asked for before the scan.** On iOS the library's `requestLocalNetworkPermission()` is the Local Network
//    sheet (§5.3), and a browse started without it never reports anything. It resolves `true` at once on Android, which has no
//    such permission. The answer is remembered once granted, because the check publishes and browses a throwaway service each time
//    it runs and a connect should not pay for that on every attempt; a refusal is not remembered, so an owner who switches the
//    permission on in Settings is picked up by the next connect rather than after a restart.
//  - **The scanner is a process-wide singleton**, so this must never run two scans or stop one that someone else started. That
//    is `createDiscovery`'s job (one shared scan, stopped when no `find` is waiting); this adds only the start and stop of that one.
//  - **A stop is not instant on Android.** `Scanner.stop()` returns before NsdManager has stopped, the library's `isScanning` flag
//    stays set until `onDiscoveryStopped` arrives, and `scan()` returns without doing anything while it is set. So `start` waits for
//    the flag to clear before it scans (`whenScanIdle`), or a browse begun soon after the last one was a silent no-op.
//  - **The library resolves what it browses.** On iOS every `_muxcode._tcp` service the scanner sees is resolved by opening a
//    connection to it, before `createDiscovery` ever looks at the name (see the header of `discovery.ts`). Nothing here can filter
//    that; the Mac's listener sees a short socket that never upgrades and spends no per-source budget on it (§2.2).
//  - **The service type is `_muxcode._tcp` in the `local` domain.** iOS only delivers a type listed in `NSBonjourServices`, which
//    is why app.config.ts lists it — after the two the library's own permission check browses and publishes.
//
// The library calls its result callback once as soon as it is attached — with whatever the scanner has cached, which is nothing
// for a scan that has not started — and again, with the whole list, each time a service resolves. `createDiscovery` expects
// exactly that and tolerates the empty first batch.

import { Scanner, requestLocalNetworkPermission } from '@dawidzawada/bonjour-zeroconf';

import { MDNS_SERVICE_TYPE } from '@protocol/discovery';

import { createDiscovery, whenScanIdle, type MacDiscovery, type ServiceBrowser } from './discovery';

/** Resolved once, and only while it is `true`. */
let permission: Promise<boolean> | undefined;

function localNetworkAllowed(): Promise<boolean> {
  if (!permission) {
    permission = requestLocalNetworkPermission().then(
      (granted) => {
        if (!granted) permission = undefined;
        return granted;
      },
      () => {
        permission = undefined;
        return false;
      },
    );
  }
  return permission;
}

const browser: ServiceBrowser = {
  async start(onBatch) {
    if (!(await localNetworkAllowed())) throw new Error('local network permission refused');
    // The previous browse's `stop()` may still be in flight on Android, where `scan()` below would do nothing at all (see above).
    await whenScanIdle({ isScanning: () => Scanner.isScanning, listen: (onChange) => Scanner.listenForScanState(onChange) });
    const listener = Scanner.listenForScanResults((results) => onBatch(results));
    try {
      Scanner.scan(MDNS_SERVICE_TYPE, 'local');
    } catch (e) {
      listener.remove();
      throw e;
    }
    return () => {
      listener.remove();
      Scanner.stop();
    };
  },
};

/** The discovery the app uses: one shared scan for `_muxcode._tcp`, and every failure an empty answer. */
export function createBonjourDiscovery(): MacDiscovery {
  return createDiscovery(browser);
}
