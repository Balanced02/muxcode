// The app's one connection store, wired to the real device.
//
// `connectionStore.ts` is the logic and takes every dependency as a parameter; this is the half that knows about React Native,
// expo-crypto, expo-secure-store and the app's own version — and it is deliberately the half no test imports. Anything worth
// asserting belongs on the other side of this file.
//
// It is a module singleton rather than a React context because the connection outlives every screen: a socket that was torn down
// and re-handshaken on each navigation would cost a round trip and a cold sync for nothing, and §2.5's owner grace assumes the
// opposite.

import Constants from 'expo-constants';
import { getRandomBytes } from 'expo-crypto';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { useStore } from 'zustand';

import { createExpoVaultBackend, probeDeviceAuth } from '../remote/expoVault';
import { webSocketFactory, type WebSocketCtor } from '../remote/socket';
import { createVault } from '../remote/vault';
import type { ConnectionSignal } from '../remote/connection';
import { createConnectionStore, type RemoteState, type RemoteStore } from './connectionStore';

/** Anything that wants every frame — the sessions list, a transcript — registers here rather than owning a second socket. */
const signalListeners = new Set<(signal: ConnectionSignal) => void>();

export function onRemoteSignal(listener: (signal: ConnectionSignal) => void): () => void {
  signalListeners.add(listener);
  return () => signalListeners.delete(listener);
}

export const remoteStore: RemoteStore = createConnectionStore({
  vault: createVault(createExpoVaultBackend()),
  probeAuth: probeDeviceAuth,
  // `expo-crypto`'s CSPRNG. The protocol takes entropy as an injected seam precisely so that `packages/protocol` stays free of
  // `node:crypto` and runs unchanged in Hermes (docs/REMOTE.md §4.1).
  randomBytes: (n) => getRandomBytes(n),
  // React Native's own WebSocket. `ws://` with Noise above it is the design, not a shortcut (§5.2), and ATS is opened to private
  // addresses only by `NSAllowsLocalNetworking` in app.config.ts (§5.3).
  socket: webSocketFactory(WebSocket as unknown as WebSocketCtor),
  deviceFacts: {
    // The name the owner gave their own phone, shown beside the device at their own Mac. Absent on a simulator, where the
    // fallback in identity.ts stands in.
    name: Constants.deviceName,
    platform: Platform.OS,
    appVersion: Constants.expoConfig?.version,
    buildNumber: Constants.expoConfig?.ios?.buildNumber,
  },
  onSignal: (signal) => {
    for (const listener of [...signalListeners]) listener(signal);
  },
});

// iOS suspends a background socket within seconds, so the phone closes it first and reopens on return (§9). `inactive` — the app
// switcher, a notification shade, an incoming call — is deliberately **not** backgrounded: it is usually a half-second, and
// tearing the connection down for it would make switching apps feel like losing the Mac.
AppState.addEventListener('change', (next) => {
  // `next !== 'background'` rather than `next === 'active'`: the comment above has always said `inactive` is not a backgrounding, but
  // the test did make it one, so opening Control Center or taking a call tore the socket down and cost a reconnect on the way back.
  remoteStore.getState().setActive(next !== 'background');
});

/**
 * The hook screens use. Starting is idempotent and cheap — it reads the unprotected marker — so it is done from the first render
 * rather than at module load, which keeps a Face ID prompt from appearing over the splash screen.
 */
export function useRemote<T>(selector: (state: RemoteState) => T): T {
  useEffect(() => {
    void remoteStore.getState().start();
  }, []);
  return useStore(remoteStore, selector);
}

/** The actions, without subscribing a component to the state. */
export function remoteActions(): RemoteState {
  return remoteStore.getState();
}
