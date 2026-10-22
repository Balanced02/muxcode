// When the phone's own network has really changed, as opposed to the platform saying so again (docs/REMOTE.md §9).

import { describe, expect, it } from 'vitest';

import { createNetworkChangeFilter, type NetworkSnapshot } from '@mobile/remote/networkWatch';

const wifi: NetworkSnapshot = { type: 'WIFI', isConnected: true, isInternetReachable: true };
const cellular: NetworkSnapshot = { type: 'CELLULAR', isConnected: true, isInternetReachable: true };
const none: NetworkSnapshot = { type: 'NONE', isConnected: false, isInternetReachable: false };

function watch() {
  let changes = 0;
  const filter = createNetworkChangeFilter(() => {
    changes += 1;
  });
  return { filter, changes: () => changes };
}

describe('the network filter', () => {
  it('treats the first event as the state the phone is already in, not as a change', () => {
    const w = watch();
    w.filter(wifi);
    expect(w.changes()).toBe(0);
  });

  it('fires when the kind of network changes', () => {
    const w = watch();
    w.filter(wifi);
    w.filter(cellular);
    expect(w.changes()).toBe(1);
    w.filter(wifi);
    expect(w.changes()).toBe(2);
  });

  it('ignores an event that repeats the last one, which both platforms raise constantly', () => {
    const w = watch();
    w.filter(wifi);
    for (let i = 0; i < 20; i += 1) w.filter({ ...wifi });
    expect(w.changes()).toBe(0);
  });

  it('notices internet reachability changing on the same kind of network', () => {
    const w = watch();
    w.filter(wifi);
    w.filter({ ...wifi, isInternetReachable: false });
    expect(w.changes()).toBe(1);
  });

  it('does not fire for losing the network, but does for getting one back', () => {
    const w = watch();
    w.filter(wifi);
    w.filter(none);
    expect(w.changes()).toBe(0);                       // a dial with no route would spend an attempt on nothing
    w.filter(wifi);
    expect(w.changes()).toBe(1);                       // back on the same Wi-Fi after a gap is still a fresh chance
  });

  it('takes a baseline from a read of the current state, and lets a real event override it', () => {
    const seeded = watch();
    seeded.filter.seed(wifi);
    seeded.filter(cellular);
    expect(seeded.changes()).toBe(1);

    const late = watch();
    late.filter(wifi);
    late.filter.seed(cellular);                        // too late to matter: an event had set the baseline already
    late.filter(wifi);
    expect(late.changes()).toBe(0);
  });
});
