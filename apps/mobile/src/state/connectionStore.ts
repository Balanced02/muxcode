// The one place that owns a connection: the state machine, the vault, the socket and the retry timer, wired together.
//
// `machine.ts` decides *what* should happen and returns effects; this decides *when* and does them. Keeping those apart is what
// makes the rules testable — "a 4403 wipes the keys", "a version mismatch does not retry", "the app in the background does not
// open a socket" are assertions about a pure reducer, and everything here is the plumbing that carries them out.
//
// Every dependency is injected (`ConnectionDeps`), and nothing in this file imports React Native or expo: `state/remote.ts` is the
// half that does, and it is the half no test loads. A vitest drives this whole store against a fake Mac.

import { createStore, type StoreApi } from 'zustand/vanilla';

import { generateKeyPair, fromBase64Url, toBase64Url, type NoiseKeyPair, type RandomBytes } from '@protocol/noise/index';
import { noCaps, normaliseCaps, type PolicyView, type RemoteCaps } from '@protocol/policy';
import type { PairingInvite } from '@protocol/crypto';
import type { RemoteDeviceInfo, SubscriptionFrame } from '@protocol/frames';
import type { RemoteMux } from '@protocol/client';

import { RemoteConnection, isConnectionFailure, type ConnectionSignal, type Welcome } from '../remote/connection';
import { describeDevice, newDeviceId, type DeviceFacts } from '../remote/identity';
import {
  describeConnection,
  initialMachineState,
  step,
  RELOCK_AFTER_MS,
  type ConnectionCopy,
  type LostCause,
  type MachineEffect,
  type MachineEvent,
  type MachineState,
} from '../remote/machine';
import type { SocketFactory } from '../remote/socket';
import {
  addressOf,
  addressesToTry,
  chooseProtection,
  rememberAddress,
  type AuthProbe,
  type Protection,
  type Vault,
  type VaultFailure,
  type VaultRecord,
} from '../remote/vault';

// ---------------------------------------------------------------------------------------------------------------------------------
// What the screens read
// ---------------------------------------------------------------------------------------------------------------------------------

/** The Mac this phone is paired with, as Settings shows it. Never a key. */
export interface MacSummary {
  host: string;
  port: number;
  /** `192.168.1.24:7845` — the same string the Mac shows in Settings › Remote control, so the two can be compared by eye. */
  address: string;
  pairedAt: number;
  /** From `app.getInfo` on the last cold sync. */
  appVersion?: string;
}

export interface RemoteState {
  machine: MachineState;
  /** The sentence the owner reads. Derived from `machine`, never a spinner (docs/REMOTE.md §9). */
  copy: ConnectionCopy;
  paired: boolean;
  protection?: Protection;
  /** What Settings says about how the key is held. The passcode-less case has to be visible (vault.ts `chooseProtection`). */
  protectionNote?: string;
  /** A protected record that would not open: a cancelled prompt, or a key the system invalidated. */
  vaultProblem?: VaultFailure;
  mac?: MacSummary;
  /** The last completed cold sync. What the UI shows when nothing is live (§2.5). */
  lastSyncedAt?: number;
  /**
   * The capabilities the Mac reports in `welcome`, and when they lapse. **Read-only here**: they are armed at the Mac, behind
   * physical access, and a phone that could change them would be the whole of §3.4 undone.
   */
  caps: RemoteCaps;
  capsUntil?: number;
  /**
   * The Mac's own policy table, as `welcome` sends it. The phone greys a control with the Mac's reason instead of making a
   * round trip that fails (docs/REMOTE.md §3.1), and it matters most when the two builds differ: a channel this phone thinks
   * is free may have moved behind a capability on a newer Mac. Absent until the first `welcome`.
   */
  policy?: PolicyView;
  /** The six digits, while a pairing attempt is in flight. Shown, never sent. */
  sas?: string;
  pairing: boolean;

  // ---- actions ----
  /** Reads the marker and starts. Safe to call more than once; only the first does anything. */
  start(): Promise<void>;
  /** The retry timer, "Try again", or coming back on screen. */
  connectNow(): void;
  /** Foreground/background. iOS suspends a background socket within seconds, so the phone closes it first (§9). */
  setActive(active: boolean): void;
  /** Reads the protected record, which on a `biometric` phone is the Face ID prompt itself (§3.4). */
  unlock(): Promise<void>;
  /** Pair this phone. Resolves once the owner has typed the six digits at the Mac and `welcome` has arrived. */
  pairWith(invite: PairingInvite, o?: { onSas?: (sas: string) => void }): Promise<PairOutcome>;
  /** Abandons a pairing attempt in flight. */
  cancelPairing(): void;
  /** Forget this Mac, at this phone: the socket closes and the secure store is wiped. The Mac keeps its registry entry. */
  forget(): Promise<void>;
  /** The owner has read the revoked notice and is back at pairing. */
  acknowledgeRevoked(): void;
  /**
   * Point this phone at a different address for the same Mac — the typed `host:port` fallback of §2.2, for a Mac whose DHCP lease
   * moved. It re-points the record beside the **unchanged** pinned key, so an address typed wrongly (or maliciously) still cannot
   * connect to anything: the handshake authenticates the key, never the address (§1.1).
   *
   * Only meaningful while nothing is connected, which is also the only time the UI offers it.
   */
  useAddress(target: { host: string; port: number }): Promise<void>;
  /** What to stream (§2.4). Remembered across reconnects, so a screen sets it once. */
  subscribe(patch: Partial<SubscriptionFrame>): void;
  /** The live `MuxApi`, or undefined while nothing is connected. Screens must handle the undefined. */
  api(): RemoteMux['api'] | undefined;
  /** The live connection, for a screen that needs `forget(conversationId)` after re-opening one. */
  connection(): RemoteConnection | undefined;
}

export type PairOutcome = { ok: true } | { ok: false; cause: LostCause; message: string };

export interface ConnectionDeps {
  vault: Vault;
  /** What `expo-local-authentication` reports. Called once, at pairing, to choose how the record is protected. */
  probeAuth: () => Promise<AuthProbe>;
  randomBytes: RandomBytes;
  socket: SocketFactory;
  /** What this phone calls itself. Read once at startup by the RN layer. */
  deviceFacts: DeviceFacts;
  now?: () => number;
  /** The backoff's jitter, injectable so a test can pin it. */
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Connection knobs, passed straight through. A test shortens them. */
  connectTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  welcomeTimeoutMs?: number;
  tickIntervalMs?: number;
  /** Every signal from the live connection, for the screens that render sessions and transcripts. */
  onSignal?: (signal: ConnectionSignal) => void;
}

export type RemoteStore = StoreApi<RemoteState>;

// ---------------------------------------------------------------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------------------------------------------------------------

export function createConnectionStore(deps: ConnectionDeps): RemoteStore {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  // Held outside the store's state because none of it is renderable, and a React state update per frame would be the phone's
  // biggest cost long before the bytes were (§9).
  let record: VaultRecord | undefined;
  let keyPair: NoiseKeyPair | undefined;
  let connection: RemoteConnection | undefined;
  let retry: unknown;
  let started = false;
  let backgroundedAt: number | undefined;
  let subscription: SubscriptionFrame = { focus: null };
  /** Guards the address walk of §2.2 and every other async open: only the newest one may settle into the store. */
  let openToken = 0;
  /** The unlock in flight, so two callers share one keychain prompt. */
  let unlocking: Promise<void> | undefined;

  const store = createStore<RemoteState>((set, get) => ({
    machine: initialMachineState,
    copy: describeConnection(initialMachineState),
    paired: false,
    caps: noCaps(),
    pairing: false,

    async start() {
      if (started) return;
      started = true;
      const marker = await deps.vault.marker();
      if (!marker?.paired) {
        dispatch({ type: 'restored', paired: false, needsUnlock: false });
        return;
      }
      const patch: Partial<RemoteState> = { paired: true, protection: marker.protection };
      if (marker.lastSyncedAt !== undefined) patch.lastSyncedAt = marker.lastSyncedAt;
      set(patch);
      dispatch({ type: 'restored', paired: true, needsUnlock: marker.protection === 'biometric' });
    },

    connectNow() {
      set({ vaultProblem: undefined });
      dispatch({ type: 'connect' });
    },

    setActive(active) {
      if (active) {
        const away = backgroundedAt === undefined ? 0 : now() - backgroundedAt;
        backgroundedAt = undefined;
        // Five minutes off screen and the key goes back behind the device lock (§3.4). Nothing to relock on a phone whose record
        // was never protected in the first place.
        if (away >= RELOCK_AFTER_MS && get().protection === 'biometric') {
          record = undefined;
          keyPair = undefined;
          // `relock` first, and only then `active`: relocking from a live phase would otherwise race the `open` that coming back
          // on screen schedules, and the owner would be asked for their face twice for one return.
          dispatch({ type: 'relock' });
          dispatch({ type: 'active', active: true });
          void get().unlock();
          return;
        }
      } else {
        backgroundedAt = now();
      }
      dispatch({ type: 'active', active });
    },

    async unlock() {
      // One prompt at a time. Two `vault.open()` calls in flight would be two keychain sheets for one intent — from a tap landing
      // on top of the automatic unlock, or from `openConnection` finding no record while the store was already asking.
      if (unlocking) return unlocking;
      unlocking = runUnlock().finally(() => {
        unlocking = undefined;
      });
      return unlocking;
    },

    async pairWith(invite, o) {
      if (get().pairing) return { ok: false, cause: 'handshake', message: 'A pairing attempt is already running.' };
      set({ pairing: true, sas: undefined });
      const token = ++openToken;
      const pair = generateKeyPair(deps.randomBytes);
      const deviceId = newDeviceId(deps.randomBytes);
      let attempt: RemoteConnection | undefined;
      try {
        attempt = await RemoteConnection.open({
          host: invite.host,
          port: invite.port,
          socket: deps.socket,
          randomBytes: deps.randomBytes,
          device: deviceFor(deviceId),
          staticKeyPair: pair,
          now,
          ...optionalTimings(),
          onSignal: (signal) => onSignal(attempt, signal),
        });
        const { sas, macStatic } = await attempt.pair(invite);
        set({ sas });
        o?.onSas?.(sas);
        // Nothing is enrolled until the owner types the digits at the Mac; `welcome` is what says they did (§4.1).
        const welcome = await attempt.hello({ timeoutMs: deps.welcomeTimeoutMs });
        if (token !== openToken) {
          attempt.close();
          return { ok: false, cause: 'dropped', message: 'The pairing attempt was cancelled.' };
        }

        const { protection, note } = chooseProtection(await deps.probeAuth());
        const next: VaultRecord = {
          version: 1,
          sk: toBase64Url(pair.secretKey),
          macStatic: toBase64Url(macStatic),
          host: invite.host,
          port: invite.port,
          deviceId,
          pairedAt: now(),
          addresses: [addressOf({ host: invite.host, port: invite.port })],
        };
        await deps.vault.save(next, protection);
        adoptRecord(next);
        set({ paired: true, protection, protectionNote: note, pairing: false, sas: undefined, vaultProblem: undefined });
        adoptConnection(attempt, welcome);
        dispatch({ type: 'paired' });
        void coldSync(attempt);
        return { ok: true };
      } catch (e) {
        attempt?.close();
        set({ pairing: false, sas: undefined });
        const cause = isConnectionFailure(e) ? e.lostCause : 'handshake';
        return { ok: false, cause, message: e instanceof Error ? e.message : 'Pairing did not finish.' };
      }
    },

    cancelPairing() {
      openToken += 1;
      set({ pairing: false, sas: undefined });
    },

    async forget() {
      dispatch({ type: 'forget' });
      set({ paired: false, mac: undefined, lastSyncedAt: undefined, protection: undefined, protectionNote: undefined, vaultProblem: undefined, caps: noCaps(), capsUntil: undefined, policy: undefined });
    },

    acknowledgeRevoked() {
      dispatch({ type: 'acknowledge' });
    },

    async useAddress(target) {
      if (!record || get().machine.phase === 'connected') return;
      const moved = rememberAddress(record, target);
      adoptRecord(moved);
      await deps.vault.update(moved);
      clearRetry();
      closeConnection();
      dispatch({ type: 'connect' });
    },

    subscribe(patch) {
      subscription = { ...subscription, ...patch };
      connection?.subscribe(subscription);
    },

    api() {
      return connection && !connection.closed ? connection.api : undefined;
    },

    connection() {
      return connection && !connection.closed ? connection : undefined;
    },
  }));

  // ---- the machine, and its effects ----------------------------------------------------------------------------------------------

  function dispatch(event: MachineEvent): void {
    const before = store.getState().machine;
    const result = step(before, event, deps.random ? { random: deps.random } : {});
    if (result.state !== before) store.setState({ machine: result.state, copy: describeConnection(result.state) });
    for (const effect of result.effects) perform(effect);
  }

  function perform(effect: MachineEffect): void {
    switch (effect.type) {
      case 'open':
        void openConnection();
        return;
      case 'close':
        closeConnection();
        return;
      case 'retry-in':
        clearRetry();
        retry = setTimer(() => {
          retry = undefined;
          dispatch({ type: 'connect' });
        }, effect.delayMs);
        return;
      case 'cancel-retry':
        clearRetry();
        return;
      case 'wipe':
        record = undefined;
        keyPair = undefined;
        void deps.vault.wipe();
        return;
      case 'unlock':
        void store.getState().unlock();
        return;
    }
  }

  /** The body of `unlock`, kept out of the store object so the one-at-a-time guard has something to await. */
  async function runUnlock(): Promise<void> {
    const opened = await deps.vault.open();
    if (opened.ok) {
      adoptRecord(opened.record);
      store.setState({ vaultProblem: undefined, paired: true });
      dispatch({ type: 'unlocked' });
      return;
    }
    if (opened.reason === 'empty') {
      // The marker said paired and the record is gone: a restore, or a half-finished wipe. Nothing to unlock and nothing to
      // mourn — the marker is cleared so the next launch does not ask again.
      await deps.vault.wipe();
      store.setState({ paired: false, mac: undefined, vaultProblem: undefined });
      dispatch({ type: 'restored', paired: false, needsUnlock: false });
      return;
    }
    store.setState({ vaultProblem: opened.reason });
  }

  function clearRetry(): void {
    if (retry === undefined) return;
    clearTimer(retry);
    retry = undefined;
  }

  /** Drops the current connection without telling the machine: the `closed` signal it emits is deliberately ignored. */
  function closeConnection(): void {
    const live = connection;
    connection = undefined;
    live?.close();
  }

  // ---- opening -------------------------------------------------------------------------------------------------------------------

  /**
   * One IK connection, walking the addresses this Mac has answered on (§2.2). A *connect* failure moves to the next address; a
   * failure after the socket opened does not, because a Mac that answered and then refused is the Mac, and trying its old address
   * would only replace a clear reason with a vaguer one.
   */
  async function openConnection(): Promise<void> {
    const token = ++openToken;
    if (!record || !keyPair) {
      // The record has not been unlocked yet. `unlock` re-enters here through the machine once it has.
      await store.getState().unlock();
      if (!record || !keyPair) return;
      if (token !== openToken) return;
    }
    const current = record;
    const pair = keyPair;
    const macStatic = fromBase64Url(current.macStatic);
    if (!macStatic) {
      // A record that decoded but whose pinned key is not 32 bytes of base64url cannot authenticate anything.
      dispatch({ type: 'lost', cause: 'handshake' });
      return;
    }

    let lastCause: LostCause = 'unreachable';
    for (const at of addressesToTry(current)) {
      if (token !== openToken) return;
      let attempt: RemoteConnection | undefined;
      try {
        attempt = await RemoteConnection.open({
          host: at.host,
          port: at.port,
          socket: deps.socket,
          randomBytes: deps.randomBytes,
          device: deviceFor(current.deviceId),
          staticKeyPair: pair,
          now,
          ...optionalTimings(),
          onSignal: (signal) => onSignal(attempt, signal),
        });
      } catch (e) {
        lastCause = isConnectionFailure(e) ? e.lostCause : 'unreachable';
        continue;                                      // the Mac may have moved; try the next address it has answered on
      }
      try {
        await attempt.reconnect({ macStatic, deviceId: current.deviceId });
        const welcome = await attempt.hello({ timeoutMs: deps.welcomeTimeoutMs });
        if (token !== openToken) {
          attempt.close();
          return;
        }
        if (at.host !== current.host || at.port !== current.port) {
          const moved = rememberAddress(current, at);
          adoptRecord(moved);
          void deps.vault.update(moved);
        }
        adoptConnection(attempt, welcome);
        dispatch({ type: 'welcome' });
        void coldSync(attempt);
        return;
      } catch (e) {
        attempt.close();
        if (token !== openToken) return;
        dispatch({ type: 'lost', cause: isConnectionFailure(e) ? e.lostCause : 'dropped' });
        return;
      }
    }
    if (token !== openToken) return;
    dispatch({ type: 'lost', cause: lastCause });
  }

  function adoptRecord(next: VaultRecord): void {
    record = next;
    const secretKey = fromBase64Url(next.sk);
    // `generateKeyPair` derives the public half from the stored private one, which is why only the private key is ever stored.
    keyPair = secretKey && secretKey.length === 32 ? generateKeyPair(() => secretKey) : undefined;
    const previous = store.getState().mac;
    const mac: MacSummary = { host: next.host, port: next.port, address: addressOf(next), pairedAt: next.pairedAt };
    if (previous?.appVersion !== undefined) mac.appVersion = previous.appVersion;
    store.setState({ mac });
  }

  function adoptConnection(live: RemoteConnection, welcome: Welcome): void {
    connection = live;
    const mac = store.getState().mac;
    store.setState({
      caps: normaliseCaps(welcome.caps),
      capsUntil: welcome.capsUntil,
      policy: welcome.policy,
      ...(mac ? { mac: { ...mac, appVersion: welcome.appVersion } } : {}),
    });
    // A subscription is per-connection state on the Mac, so it is re-sent on every connection rather than remembered there.
    live.subscribe(subscription);
    // The welcome has to be announced from HERE, not from `onSignal`. The connection raises it during the handshake, while `connection`
    // is still the socket this one is replacing, so `onSignal`'s dying-socket guard drops it — correctly, and every time. The effect was
    // that `dataStore.sync()`, the only caller of `projects.summaries()`, never ran on a device: the Sessions list had no populating path
    // except a `summaries.changed` that a quiet Mac never sends, so a fresh launch sat on "Getting your sessions…" indefinitely.
    // Announced after `connection` is assigned and after `subscribe`, so a listener that calls straight back finds a live link.
    deps.onSignal?.({ type: 'welcome', welcome });
  }

  /**
   * The cold sync of §2.5, in its phase-4 shape: one call that proves the link, then a timestamp. The screens fetch what they
   * render — this is only what makes "Last synced 14:31" true.
   */
  async function coldSync(live: RemoteConnection): Promise<void> {
    try {
      const info = await live.api.app.getInfo();
      if (live.closed || connection !== live) return;
      const at = now();
      const mac = store.getState().mac;
      store.setState({ lastSyncedAt: at, ...(mac ? { mac: { ...mac, appVersion: info.version } } : {}) });
      await deps.vault.markSynced(at);
    } catch {
      // A cold sync that fails is not a connection that failed: the socket says when it is gone, and this is one call on it.
    }
  }

  /**
   * Signals reach the store only from the **adopted** connection. One that is still being handshook reports its failures through
   * the promise `openConnection` is already awaiting, and one that has been replaced is history — letting either through would
   * mean a dying socket overwriting the state of the socket that replaced it.
   */
  function onSignal(live: RemoteConnection | undefined, signal: ConnectionSignal): void {
    if (live === undefined || live !== connection) return;
    if (signal.type === 'welcome') {
      store.setState({ caps: normaliseCaps(signal.welcome.caps), capsUntil: signal.welcome.capsUntil, policy: signal.welcome.policy });
    }
    if (signal.type === 'closed') {
      connection = undefined;
      dispatch({ type: 'lost', cause: signal.cause });
    }
    deps.onSignal?.(signal);
  }

  function deviceFor(deviceId: string): RemoteDeviceInfo {
    return describeDevice({ deviceId, ...deps.deviceFacts });
  }

  function optionalTimings(): { connectTimeoutMs?: number; handshakeTimeoutMs?: number; tickIntervalMs?: number } {
    const out: { connectTimeoutMs?: number; handshakeTimeoutMs?: number; tickIntervalMs?: number } = {};
    if (deps.connectTimeoutMs !== undefined) out.connectTimeoutMs = deps.connectTimeoutMs;
    if (deps.handshakeTimeoutMs !== undefined) out.handshakeTimeoutMs = deps.handshakeTimeoutMs;
    if (deps.tickIntervalMs !== undefined) out.tickIntervalMs = deps.tickIntervalMs;
    return out;
  }

  return store;
}
