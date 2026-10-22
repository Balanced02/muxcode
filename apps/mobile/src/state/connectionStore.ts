// The one place that owns a connection: the state machine, the vault, the socket and the retry timer, wired together.
//
// `machine.ts` decides *what* should happen and returns effects; this decides *when* and does them. Keeping those apart is what
// makes the rules testable — "a 4403 wipes the keys", "a version mismatch does not retry", "the app in the background does not
// open a socket" are assertions about a pure reducer, and everything here is the plumbing that carries them out.
//
// Every dependency is injected (`ConnectionDeps`), and nothing in this file imports React Native or expo: `state/remote.ts` is the
// half that does, and it is the half no test loads. A vitest drives this whole store against a fake Mac.
//
// **Finding the Mac is this file's job too, and it is the part with a security edge** (docs/REMOTE.md §2.2, §1.1). The address
// the phone was paired at goes stale — a new DHCP lease, another network, a Mac that fell back to an ephemeral port — so every
// connect also asks the network where the Mac is (`discovery`) while it tries the addresses it already knows. What is learned that
// way is only ever a place to *try*, and `openConnection` is where that is enforced. So is the other half of the rule: a walk that
// the machine has called off (Forget, the app leaving the screen, the key going back behind the lock) is called off for good, and
// cannot wake up later and adopt the connection it was in the middle of (`walkEpoch`).

import { createStore, type StoreApi } from 'zustand/vanilla';

import { macDiscoveryId } from '@protocol/discovery';
import { generateKeyPair, fromBase64Url, toBase64Url, type NoiseKeyPair, type RandomBytes } from '@protocol/noise/index';
import { noCaps, normaliseCaps, type PolicyView, type RemoteCaps } from '@protocol/policy';
import type { PairingInvite } from '@protocol/crypto';
import type { RemoteDeviceInfo, SubscriptionFrame } from '@protocol/frames';
import type { RemoteMux } from '@protocol/client';

import {
  RECONNECT_WELCOME_TIMEOUT_MS,
  RemoteConnection,
  isConnectionFailure,
  type ConnectionSignal,
  type Welcome,
} from '../remote/connection';
import { DISCOVERY_TIMEOUT_MS, noDiscovery, type FoundAddress, type MacDiscovery } from '../remote/discovery';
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
  parseAddress,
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
  /**
   * `192.168.1.24:7845` — the same string the Mac shows in Settings › Remote control, so the two can be compared by eye. It is
   * where the Mac last **answered**, which after a move is not the address the phone was paired at.
   */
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
  /**
   * This phone's own network changed. A phone waiting on a retry tries now, with the backoff started over — the network it just
   * joined is a fresh chance, and the 30-second rung it was on belonged to the last one. A phone that believes it is connected
   * asks the Mac whether it still is, because a socket opened on the old Wi-Fi is usually half-open on the new one.
   */
  networkChanged(): void;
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
  /** `hello` to `welcome` when **pairing**, where the owner is typing six digits at the Mac. */
  welcomeTimeoutMs?: number;
  /** The same wait on a **reconnect**, where nobody is typing anything (`RECONNECT_WELCOME_TIMEOUT_MS`). */
  reconnectWelcomeTimeoutMs?: number;
  tickIntervalMs?: number;
  /** How the Mac is found again when its address has moved (§2.2). Defaults to none: only the addresses already known are tried. */
  discovery?: MacDiscovery;
  /** How long a connect waits for `discovery` once the known addresses have failed. */
  discoveryTimeoutMs?: number;
  /** How long a `networkChanged` probe waits for any frame from a connection that believes it is live. */
  probeTimeoutMs?: number;
  /** Every signal from the live connection, for the screens that render sessions and transcripts. */
  onSignal?: (signal: ConnectionSignal) => void;
}

export type RemoteStore = StoreApi<RemoteState>;

/**
 * A LAN round trip is milliseconds; this is long enough for a phone that has just joined a network to finish getting an address
 * and a route, and short enough that a half-open socket is replaced while the owner is still looking at the screen.
 */
const PROBE_TIMEOUT_MS = 5_000;

/** How much a close that came after the socket opened tells the owner, so the best of several is the one shown (`openConnection`). */
const CAUSE_RANK: Partial<Record<LostCause, number>> = { asleep: 3, handshake: 2 };
const rankOf = (cause: LostCause): number => CAUSE_RANK[cause] ?? 1;

/**
 * An address to dial and whether it is one of the phone's **own**: the address it was paired at, or one the owner typed — the record's
 * `host:port` and `addresses`, and nothing else. Where the Mac last answered (`lastGood`, the marker's `seen`) is dialled first but
 * is not "own": it may have been learned from a browse, and a relay answers the handshake as well as the Mac does.
 */
interface Candidate extends FoundAddress {
  own: boolean;
}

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
  /**
   * Bumped by the machine's `close` effect, which is Forget, the app leaving the screen, the key going back behind the lock, a
   * revoke, and every `lost`. A walk remembers the value it started under and gives up when it has moved, exactly as it does when
   * `openToken` has. It is a second counter rather than a bump of `openToken` because `pairWith` is guarded by `openToken` too, and
   * a `close` effect has no business cancelling a pairing the owner is in the middle of.
   */
  let walkEpoch = 0;
  /** The socket the walk is in the middle of handshaking, so that calling the walk off can close it at once instead of at its timeout. */
  let walkAttempt: RemoteConnection | undefined;
  /** The unlock in flight, so two callers share one keychain prompt. */
  let unlocking: Promise<void> | undefined;
  /**
   * Where the Mac last answered a handshake in this run. Tried first: nothing is more likely to still be right. **Only a hint**: a
   * relay answers a handshake too, so this is never what a 4403 is believed from (`openConnection`).
   */
  let lastGood: FoundAddress | undefined;
  /** The marker's `seen`: where it last answered in a *previous* run, readable before the key is unlocked. `host:port`. Also only a hint. */
  let seen: string | undefined;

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
      seen = marker.seen;
      const patch: Partial<RemoteState> = { paired: true, protection: marker.protection };
      if (marker.lastSyncedAt !== undefined) patch.lastSyncedAt = marker.lastSyncedAt;
      set(patch);
      dispatch({ type: 'restored', paired: true, needsUnlock: marker.protection === 'biometric' });
    },

    connectNow() {
      set({ vaultProblem: undefined });
      dispatch({ type: 'connect' });
    },

    networkChanged() {
      if (get().machine.phase === 'connected') {
        // Not awaited, and nothing to do with the answer: a probe that finds the link dead closes it, and the `closed` signal that
        // follows is the ordinary path to `lost` and a reconnect.
        void connection?.probe(deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS);
        return;
      }
      dispatch({ type: 'network' });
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
        // A fresh pairing starts a fresh history: `save` writes a marker with no `seen`, and the socket in hand is the one that
        // answered at the invite's address.
        lastGood = { host: invite.host, port: invite.port };
        seen = undefined;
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
      // What the owner just typed goes first, ahead of an address this run or the marker remembers: they typed it because those
      // did not work. The marker is pointed at it too, without a prompt, so the next launch agrees.
      lastGood = undefined;
      seen = addressOf(target);
      adoptRecord(moved);
      await deps.vault.update(moved);
      void deps.vault.rememberSeen(target).catch(() => undefined);
      clearRetry();
      closeConnection();
      if (get().machine.phase === 'connecting') {
        // A walk already in flight took its candidates from the record as it was, and the machine ignores `connect` while one runs,
        // so the typed address would wait behind every address the owner has just told us is wrong. Call that walk off and start
        // again from what they typed.
        abandonWalk();
        void openConnection();
        return;
      }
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
        abandonWalk();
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
        lastGood = undefined;
        seen = undefined;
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

  /**
   * Calls off the address walk that is in flight, if any (`openConnection`). `closeConnection` only reaches a connection that has
   * been adopted; a walk waiting on the browse, or between a handshake and its `welcome`, holds a socket nobody else can see, and
   * would otherwise carry on with the record and key it captured and adopt the result after the machine had moved on — a Mac the
   * owner had just forgotten, a socket iOS is about to kill, a key that is back behind the device lock.
   */
  function abandonWalk(): void {
    walkEpoch += 1;
    const attempt = walkAttempt;
    walkAttempt = undefined;
    attempt?.close();
  }

  // ---- opening -------------------------------------------------------------------------------------------------------------------

  /**
   * One IK connection to the Mac, wherever it has got to (§2.2).
   *
   * **Where it looks.** The moment this starts it also asks the network where the Mac is (`discovery`), and that runs *while* the
   * addresses the phone already knows are tried, so a Mac that has not moved costs nothing extra. Three rounds, each skipping what
   * an earlier one tried:
   *
   *  1. **Known first**: where it last answered in this run, then the marker's `seen`, then the address it was paired at. These are
   *     one address in the ordinary case, and a connect that succeeds here is the whole of the work.
   *  2. **What the network says**: wait for `discovery`, then every address it found. A found address that is also a known one is
   *     tried as the known one (below). If discovery has already answered by the time round 1 fails, its addresses go ahead of
   *     the known ones not yet tried — a sighting from this second beats a guess from the last launch.
   *  3. **The rest of the remembered list**: the other addresses the Mac has answered on (`record.addresses`).
   *
   * **A connect failure moves on; so now does most of what comes after.** This used to stop at the first address that answered and
   * then refused, on the argument that a Mac which answered and refused *is the Mac*, and trying its old address would only
   * replace a clear reason with a vaguer one. That argument needed the address to be stable, and it no longer is: with a moving
   * address, "something answered at the old address" does not mean "it was the Mac". A DHCP lease is reissued to another device,
   * and a different MuxCode — someone else's Mac on the same Wi-Fi, a Mac whose keys were reset — answers 4401 at the very place the
   * phone remembers, while the right one is two seconds away in the discovery result. So a failure after the socket opened is
   * remembered as the most informative cause so far, and the walk continues. If every address fails, it is that cause that is
   * shown, and the last connect failure only when nothing ever answered.
   *
   * **Two causes are believed at once.** `version`, because it destroys nothing and is only ever said by a peer that completed the
   * handshake; and `revoked` — **but only from one of the phone's own addresses**: the one it was paired at, or one the owner typed
   * (`record.host`, `record.addresses`). A 4403 is not authenticated: the Mac sends it before any sealed frame exists, so anything
   * that answers a socket can send it, and the phone wipes its key on it. Before discovery an attacker had to take over the stored
   * IP to do that. Discovery must not widen who can un-pair the phone: anything on the Wi-Fi can announce `MuxCode <id>` (the id is
   * public, and derived from a public key) and answer 4403 at whatever address it likes. So a 4403 from any other address is read
   * as `handshake` — "your Mac could not be verified" — and the walk goes on. The only cost is a phone that was really revoked at a
   * Mac that has also moved: it reads "could not be verified, pair again" instead of "no longer paired", which is the right action
   * for the owner in either case.
   *
   * **Where the Mac last answered is a hint, not one of the phone's own addresses.** `lastGood` and the marker's `seen` are dialled
   * first because nothing is more likely to still be right, but they are set by *any* connect that completed — and a transparent
   * relay completes the handshake and `welcome` exactly as the Mac does, so an address first learned from a browse can have been
   * one. If that one connect made the address "own", the relay would be believed the next time it answered 4403, and the rule
   * above would be undone by a single relayed connection. The same reasoning is why a 4403 on a connection that is *already live*
   * never reaches the machine as `revoked` unless a sealed `bye{reason:'revoked'}` came first (`causeFromClose`).
   *
   * **A walk the machine has called off stays called off.** Anything that emits `close` — Forget, the app leaving the screen, the
   * key going back behind the device lock, a revoke — bumps `walkEpoch`, and every await below is followed by a check that
   * neither it nor `openToken` has moved. The walk is also long now: after the known addresses fail it can sit on the browse for
   * `DISCOVERY_TIMEOUT_MS`, which is exactly when the owner is looking at "Connecting…" and presses Forget or switches apps. Without
   * the check it would wake up, dial the address the browse produced with the key it captured, and adopt a live connection to a
   * Mac that had just been forgotten.
   *
   * Every address is dialled with the same pinned key, so none of this is a trust decision: a peer that does not hold it cannot
   * complete the handshake, wherever the phone found it (§1.1).
   */
  async function openConnection(): Promise<void> {
    const token = ++openToken;
    const epoch = walkEpoch;
    const superseded = (): boolean => token !== openToken || epoch !== walkEpoch;
    if (!record) {
      // The record has not been unlocked yet. `unlock` re-enters here through the machine once it has.
      try {
        await store.getState().unlock();
      } catch {
        // A vault that threw is a vault that did not open: the same outcome as the cases `unlock` reports itself.
      }
      if (superseded()) return;
    }
    if (!record || !keyPair) {
      // The key is not in memory and this attempt could not put it there: the owner cancelled the prompt, the system invalidated the
      // key, or the record's key would not decode. Returning silently here left the machine in `connecting` for good — `connect` is
      // ignored in that phase, so even "Try again" did nothing. `relock` is the machine's own word for "the key is not available",
      // and `locked` is the phase the unlock screen and Settings already draw a way out of, from `vaultProblem`: Use passcode for a
      // cancelled prompt, Pair again for a key that can never be read. (An unpaired phone ignores it.)
      if (record) store.setState({ vaultProblem: 'unreadable' });
      dispatch({ type: 'relock' });
      return;
    }
    const current = record;
    const pair = keyPair;
    const macStatic = fromBase64Url(current.macStatic);
    if (!macStatic) {
      // A record that decoded but whose pinned key is not 32 bytes of base64url cannot authenticate anything.
      dispatch({ type: 'lost', cause: 'handshake' });
      return;
    }

    // Started now and never awaited until the known addresses have had their turn. `find` is specified never to reject; the guard is
    // for an implementation that breaks that, because an unhandled rejection here would be a crash on a phone with a bad scanner.
    const discoveryId = macDiscoveryId(macStatic);
    const discoveryTimeoutMs = deps.discoveryTimeoutMs ?? DISCOVERY_TIMEOUT_MS;
    const searching: Promise<FoundAddress[]> = Promise.resolve()
      .then(() => (deps.discovery ?? noDiscovery).find(discoveryId, { timeoutMs: discoveryTimeoutMs }))
      .catch((): FoundAddress[] => []);
    let found: FoundAddress[] | undefined;
    void searching.then((list) => {
      found = list;
    });

    const hint = seen === undefined ? undefined : parseAddress(seen);
    const known: FoundAddress[] = [];
    for (const at of [lastGood, hint, { host: current.host, port: current.port }]) {
      if (at && !known.some((k) => k.host === at.host && k.port === at.port)) known.push(at);
    }
    const remembered = addressesToTry(current);
    // The phone's own addresses, and only those: what a 4403 may be believed from. `known` is a dialling order, not this.
    const own = new Set(remembered.map(addressOf));
    const tried = new Set<string>();

    const untried = (list: readonly FoundAddress[]): Candidate | undefined => {
      for (const at of list) {
        const key = addressOf(at);
        if (tried.has(key)) continue;
        tried.add(key);
        // Own wins: an address that is both one of the phone's own and found is its own, with everything that implies for a 4403.
        return { host: at.host, port: at.port, own: own.has(key) };
      }
      return undefined;
    };
    const next = async (): Promise<Candidate | undefined> => {
      const early = found && untried(found);
      if (early) return early;
      const first = untried(known);
      if (first) return first;
      if (found === undefined) found = await searching;
      if (superseded()) return undefined;
      return untried(found) ?? untried(remembered);
    };

    let connectCause: LostCause = 'unreachable';
    let answeredCause: LostCause | undefined;
    for (let at = await next(); at; at = await next()) {
      if (superseded()) return;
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
        // Nothing opened, so nothing was said that could be believed; a 4403 here is the same unauthenticated close and wipes nothing.
        const cause = isConnectionFailure(e) ? e.lostCause : 'unreachable';
        connectCause = cause === 'revoked' ? 'unreachable' : cause;
        continue;                                      // the Mac may have moved; try the next address
      }
      try {
        if (superseded()) {
          attempt.close();
          return;
        }
        walkAttempt = attempt;                         // so that calling the walk off closes this socket now, not when `hello` times out
        await attempt.reconnect({ macStatic, deviceId: current.deviceId });
        const welcome = await attempt.hello({ timeoutMs: deps.reconnectWelcomeTimeoutMs ?? RECONNECT_WELCOME_TIMEOUT_MS });
        if (walkAttempt === attempt) walkAttempt = undefined;
        if (superseded()) {
          attempt.close();
          return;
        }
        lastGood = { host: at.host, port: at.port };
        showAddress(lastGood);
        adoptConnection(attempt, welcome);
        noteSeen(current, lastGood);
        dispatch({ type: 'welcome' });
        void coldSync(attempt);
        return;
      } catch (e) {
        attempt.close();
        if (walkAttempt === attempt) walkAttempt = undefined;
        if (superseded()) return;
        const cause = isConnectionFailure(e) ? e.lostCause : 'dropped';
        if (cause === 'version' || (cause === 'revoked' && at.own)) {
          dispatch({ type: 'lost', cause });
          return;
        }
        // Everything else that can follow an open socket is a reason to try somewhere else, not a verdict: 4401 is a different
        // device at a stale address, `dropped` and a timeout are a peer that went quiet. A 4403 from an address that was only
        // ever announced is the unauthenticated case above, and is worth no more than the handshake failure it looks like.
        const read = cause === 'revoked' ? 'handshake' : cause;
        if (answeredCause === undefined || rankOf(read) >= rankOf(answeredCause)) answeredCause = read;
      }
    }
    if (superseded()) return;
    dispatch({ type: 'lost', cause: answeredCause ?? connectCause });
  }

  /** The Mac summary Settings shows, pointed at where it actually answered. The record still says where it was paired. */
  function showAddress(at: FoundAddress): void {
    const mac = store.getState().mac;
    if (!mac || (mac.host === at.host && mac.port === at.port)) return;
    store.setState({ mac: { ...mac, host: at.host, port: at.port, address: addressOf(at) } });
  }

  /**
   * Remembers where the Mac answered, when that is not already what the next connect would try first. Into the marker, never the
   * record: the record's write is a biometric prompt on both platforms, and where a Mac is on the network is not worth one when it
   * announces itself to the whole network anyway (vault.ts). A failed write is not worth reporting either: `lastGood` already
   * covers this run, and the next success tries again.
   */
  function noteSeen(from: VaultRecord, at: FoundAddress): void {
    const text = addressOf(at);
    if (text === (seen ?? addressOf(from))) return;
    void deps.vault.rememberSeen(at).then(
      () => {
        seen = text;
      },
      () => undefined,
    );
  }

  function adoptRecord(next: VaultRecord): void {
    record = next;
    const secretKey = fromBase64Url(next.sk);
    // `generateKeyPair` derives the public half from the stored private one, which is why only the private key is ever stored.
    keyPair = secretKey && secretKey.length === 32 ? generateKeyPair(() => secretKey) : undefined;
    const previous = store.getState().mac;
    // Where the Mac last answered, when this run or the marker knows: the record only says where the phone was paired.
    const shown = lastGood ?? (seen === undefined ? undefined : parseAddress(seen)) ?? { host: next.host, port: next.port };
    const mac: MacSummary = { host: shown.host, port: shown.port, address: addressOf(shown), pairedAt: next.pairedAt };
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
