// The one place the screens' data store meets the real connection.
//
// `dataStore.ts` takes a `SessionFeed` and knows nothing about sockets; `src/state/remote.ts` owns the socket and knows nothing
// about sessions. This file is the adapter between them, and it is deliberately the only file that imports both — so the fold
// stays unit-testable and the connection stays replaceable.
//
// The store is a module singleton for the same reason the connection is: a store rebuilt per navigation would re-open the
// conversation and re-run the cold sync on every back gesture.

import { useEffect, useState, type ReactNode } from 'react';

import type { ConnectionSignal } from '../remote/connection';
import { onRemoteSignal, remoteActions, remoteStore } from '../state/remote';
import { createSessionStore, type SessionFeed, type SessionSignal } from './dataStore';
import { RemoteProvider, type RemoteStatus, type RemoteStore } from './remote';

/**
 * The connection's signal union, narrowed to the five this store acts on. A `bye` and a `closed` are the same thing here — the
 * link is gone — because why it went is the connection's sentence to write, not this store's.
 */
function toSessionSignal(signal: ConnectionSignal): SessionSignal | undefined {
  switch (signal.type) {
    case 'welcome':
      return { type: 'welcome' };
    case 'event':
      return { type: 'event', event: signal.event };
    case 'items':
      return { type: 'items', conversationId: signal.conversationId, update: signal.update };
    case 'resync':
      return { type: 'resync', conversationId: signal.conversationId };
    case 'bye':
    case 'closed':
      return { type: 'closed' };
    default:
      return undefined;
  }
}

const feed: SessionFeed = {
  onSignal(listener) {
    return onRemoteSignal((signal) => {
      const mapped = toSessionSignal(signal);
      if (mapped) listener(mapped);
    });
  },
  status(): RemoteStatus {
    const state = remoteStore.getState();
    return { phase: state.machine.phase, ...state.copy };
  },
  onStatusChange(listener) {
    return remoteStore.subscribe(listener);
  },
  api: () => remoteActions().api() ?? null,
  access: () => {
    const state = remoteStore.getState();
    // Rebuilt per call, and that is fine: `useAccess` compares the four bits and the two references rather than the object,
    // so a fresh wrapper around unchanged capabilities does not re-render a single control.
    return { caps: state.caps, ...(state.capsUntil !== undefined ? { capsUntil: state.capsUntil } : {}), ...(state.policy ? { policy: state.policy } : {}) };
  },
  focus(conversationId) {
    // One focused conversation, and the Mac keeps streaming the previous one too (docs/REMOTE.md §2.4). No terminals, and git
    // watches belong to the Files and Git screens of phase 6; the Agents screen adds its session to `agents` (below).
    remoteActions().subscribe({ focus: conversationId });
  },
  agents(conversationIds) {
    // The sessions whose agents' live activity this phone draws (docs/REMOTE.md §2.4): the Mac sends `session.agentActivity` only
    // for these, and only once `conversations.watchAgents` has been called for them too (src/session/agentWatches.ts).
    remoteActions().subscribe({ agents: conversationIds });
  },
  forget(conversationId) {
    remoteActions().connection()?.forget(conversationId);
  },
  // Blobs are not carried yet: the connection drops `blob` frames until the screens that need them land, so an image row says
  // "on your Mac" rather than spinning for ever. When `blobreq` exists, these two are the whole of the wiring.
};

let store: RemoteStore | undefined;

function liveStore(): RemoteStore {
  store ??= createSessionStore(feed);
  return store;
}

/**
 * Wraps a screen in the live store, and starts the connection.
 *
 * Mounted per screen rather than in the root layout: the layout belongs to the connection half of this app, and a provider
 * added there by two hands at once is a merge conflict for no gain — the store underneath is the same singleton either way.
 */
export function LiveRemote({ children }: { children: ReactNode }) {
  const [value] = useState(liveStore);
  useEffect(() => {
    void remoteActions().start();
  }, []);
  return <RemoteProvider store={value}>{children}</RemoteProvider>;
}
