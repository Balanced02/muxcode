// When the phone's own network has really changed (docs/REMOTE.md §2.5, §9). Pure TypeScript; `state/remote.ts` feeds it the events
// `expo-network` raises, and the store's `networkChanged()` is what it calls.
//
// **Why it is a filter and not a pass-through.** Both platforms raise an event more often than the network changes: Android calls
// back on every capability change (a signal-strength step is one), and iOS's path monitor reports each time the path is re-evaluated.
// The store acts on the call — it resets the backoff and dials now, or pings a live socket — so a storm of events that all say
// "Wi-Fi, connected" would be a storm of reconnect attempts with no backoff between them. An event counts only when what it says
// differs from the last one: the kind of network, whether it is connected, whether the internet is reachable.
//
// **The first event is the baseline, not a change.** Both platforms report the current state once when the listener is attached,
// and the phone did not just join that network; reacting to it would reset the backoff on every launch. (A baseline can also be
// set from `getNetworkStateAsync()`, which is why `seed` exists: it closes the gap if the first event is late.)
//
// **Losing the network is not a reason to try.** An event that says nothing is connected is remembered — so that the network coming
// back counts as a change — but does not fire: a dial with no route fails at once and would spend an attempt on nothing.
//
// What this does not see: a switch between two networks of the same kind that the platform reports as one unbroken Wi-Fi
// connection. Android reports the gap between them (the old network is lost before the new one is available), and iOS may not;
// there the connection's own heartbeat is the backstop, 25 to 40 seconds later.

/** The slice of `expo-network`'s `NetworkState` this uses. Structural, so the library's type satisfies it and a test needs no import. */
export interface NetworkSnapshot {
  type?: string | undefined;
  isConnected?: boolean | undefined;
  isInternetReachable?: boolean | undefined;
}

export interface NetworkChangeFilter {
  /** One event from the platform's listener. */
  (event: NetworkSnapshot): void;
  /** Sets the baseline from a read of the current state, without firing. Ignored once any event has set one. */
  seed(state: NetworkSnapshot): void;
}

const keyOf = (s: NetworkSnapshot): string => `${s.type ?? ''}|${s.isConnected === true}|${s.isInternetReachable === true}`;

export function createNetworkChangeFilter(onChange: () => void): NetworkChangeFilter {
  let last: string | undefined;
  const filter = ((event: NetworkSnapshot): void => {
    const key = keyOf(event);
    const before = last;
    last = key;
    if (before === undefined || before === key) return;
    if (event.isConnected === false) return;
    onChange();
  }) as NetworkChangeFilter;
  filter.seed = (state) => {
    if (last === undefined) last = keyOf(state);
  };
  return filter;
}
