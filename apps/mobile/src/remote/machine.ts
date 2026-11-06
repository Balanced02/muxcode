// The connection state machine, as a pure reducer (docs/REMOTE.md §2.5, §4.3, §9).
//
// Every rule about *when* the phone talks to the Mac lives here and nowhere else: what happens when the socket dies, when the Mac
// sleeps, when iOS suspends the app, when the owner is revoked. It holds no socket, no timer and no clock — `step()` returns the
// effects to perform — so the whole of it can be driven in a test in a few lines, which is the only way rules like "a revoked
// device wipes its keys" ever get checked.
//
// Two of its decisions are worth reading before changing anything:
//
//  1. **A spinner is never a state.** §9 requires the phone to name which of the three situations it is in — not on this network,
//     the Mac is not listening, the Mac is asleep — because each has a different answer. So every way out of `connected` carries a
//     `LostCause`, and `describeConnection` turns it into the sentence the owner reads.
//  2. **Revocation is the one close the phone acts on.** `bye{reason:'revoked'}`, or a 4403 that ended a handshake, wipes the secure
//     store and the cache and sends the phone back to pairing (§4.3). Everything else is a connection to retry — including a bare
//     4403 on a socket that was already live, which only a peer in the middle can produce (`causeFromClose`).

import { REMOTE_CLOSE, type ByeReason } from '@protocol/frames';

import { backoffDelay, RETRY_PATIENCE, type BackoffPolicy } from './backoff';

// ---------------------------------------------------------------------------------------------------------------------------------
// The states
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * `connecting`, `connected`, `reconnecting`, `offline` and `revoked` are the five the task and the contract name. The other three
 * are the phone's own bookends: `starting` is the secure-store read, `unpaired` is a phone with no Mac, and `locked` is a paired
 * phone whose key the device has not unlocked yet (§3.4's second gate).
 */
export type ConnectionPhase =
  | 'starting'
  | 'unpaired'
  | 'locked'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'revoked';

/**
 * Why the phone is not connected. Every one of these produces a different sentence, and several produce a different *answer* —
 * which is the entire reason the close codes are the Mac's own (§2.2).
 */
export type LostCause =
  /** The connect ran and never completed: a different network, client isolation, or a full-tunnel VPN. */
  | 'unreachable'
  /** The connect failed at once: refused at the address, no route off this phone, or blocked before it left it (§5.3). */
  | 'refused'
  /** `bye{reason:'sleep'}` — `powerMonitor` suspend on the Mac. */
  | 'asleep'
  /** `bye{reason:'quit'}` — MuxCode closed, or remote access was switched off. */
  | 'quit'
  | 'policy'
  | 'version'
  /** `bye{reason:'revoked'}`, or close 4403 on a handshake: the only cause that destroys anything. */
  | 'revoked'
  /** Close 4408: the Mac closed a socket that had gone quiet. */
  | 'idle'
  /** Close 4429. */
  | 'rate-limited'
  /** Close 4413. */
  | 'too-large'
  /** Close 4401: the handshake failed, or a pairing attempt was refused or ran out. */
  | 'handshake'
  /** The socket died without a code either side chose. */
  | 'dropped'
  /** This phone closed it, because iOS was about to anyway. */
  | 'backgrounded';

export interface MachineState {
  phase: ConnectionPhase;
  /** Set for `reconnecting`, `offline` and `revoked`; cleared by a `welcome`. */
  cause?: LostCause;
  /** Failed attempts since the last `welcome`. Drives the backoff and the wording. */
  attempt: number;
  /** Whether the app is on screen. iOS suspends a background socket within seconds (§9), so the phone closes it first. */
  active: boolean;
}

export const initialMachineState: MachineState = Object.freeze({ phase: 'starting', attempt: 0, active: true });

// ---------------------------------------------------------------------------------------------------------------------------------
// The events and the effects
// ---------------------------------------------------------------------------------------------------------------------------------

export type MachineEvent =
  /** The secure store has been read. */
  | { type: 'restored'; paired: boolean; needsUnlock: boolean }
  | { type: 'unlocked' }
  /** The device lock goes back in front of the key: a cold start, or five minutes off screen (§3.4). */
  | { type: 'relock' }
  /** The owner typed the six digits at the Mac and the `welcome` arrived on the pairing socket. */
  | { type: 'paired' }
  /** Try now: a launch, the retry timer, coming back on screen, or the owner pressing Try again. */
  | { type: 'connect' }
  /**
   * This phone's own network changed (joined another Wi-Fi, lost one and got it back). From `reconnecting` or `offline` it is a
   * fresh chance, like coming back on screen: try now, and start the backoff over rather than waiting out its next rung.
   */
  | { type: 'network' }
  | { type: 'welcome' }
  | { type: 'lost'; cause: LostCause }
  | { type: 'active'; active: boolean }
  /** Forget this Mac, at this phone. Equivalent to a revoke for this device's own state, but the Mac keeps its registry entry. */
  | { type: 'forget' }
  /** The owner has read the revoked notice. */
  | { type: 'acknowledge' };

export type MachineEffect =
  /** Open a socket and run IK against the pinned key. */
  | { type: 'open' }
  /** Tear down whatever connection exists. Safe when there is none. */
  | { type: 'close' }
  | { type: 'retry-in'; delayMs: number }
  | { type: 'cancel-retry' }
  /** Delete every secret this app holds (docs/REMOTE.md §4.3). Never reversible, and never done for an ordinary close. */
  | { type: 'wipe' }
  /** Ask the device for the owner, so the key can be read. */
  | { type: 'unlock' };

export interface StepResult {
  state: MachineState;
  effects: MachineEffect[];
}

export interface StepOptions {
  /** Injected so a test can pin the jitter. */
  random?: () => number;
  policy?: BackoffPolicy;
  patience?: number;
}

/** A phase from which a `connect` may be attempted, and in which a dying socket means something. */
const LIVE: ReadonlySet<ConnectionPhase> = new Set<ConnectionPhase>(['connecting', 'connected', 'reconnecting', 'offline']);

/**
 * One event. Returns the next state and what to do about it; performing the effects is the store's job, so this module stays free
 * of sockets, timers and the clock.
 */
export function step(state: MachineState, event: MachineEvent, o: StepOptions = {}): StepResult {
  switch (event.type) {
    case 'restored':
      if (!event.paired) return { state: { ...state, phase: 'unpaired', attempt: 0 }, effects: [] };
      if (event.needsUnlock) return { state: { ...state, phase: 'locked', attempt: 0 }, effects: [{ type: 'unlock' }] };
      return { state: { ...state, phase: 'connecting', attempt: 0 }, effects: [{ type: 'open' }] };

    case 'unlocked':
      if (state.phase !== 'locked') return { state, effects: [] };
      // An unlock that lands while the app is off screen must not open a socket iOS is about to kill; the foreground does it.
      if (!state.active) return { state: { ...state, phase: 'offline', cause: 'backgrounded' }, effects: [] };
      return { state: { ...state, phase: 'connecting', cause: undefined, attempt: 0 }, effects: [{ type: 'open' }] };

    case 'relock':
      if (state.phase === 'unpaired' || state.phase === 'revoked' || state.phase === 'starting') return { state, effects: [] };
      return { state: { ...state, phase: 'locked', cause: undefined, attempt: 0 }, effects: [{ type: 'cancel-retry' }, { type: 'close' }] };

    case 'paired':
      // Pairing finishes on a socket that is already up and has already had its `welcome`, so this lands in `connected` rather
      // than starting a second connection (docs/REMOTE.md §4.1).
      return { state: { ...state, phase: 'connected', cause: undefined, attempt: 0 }, effects: [{ type: 'cancel-retry' }] };

    case 'connect':
      if (!LIVE.has(state.phase) || state.phase === 'connecting' || state.phase === 'connected') return { state, effects: [] };
      if (!state.active) return { state, effects: [] };
      return { state: { ...state, phase: 'connecting' }, effects: [{ type: 'cancel-retry' }, { type: 'open' }] };

    case 'network':
      // Only the two phases that are waiting on a retry. `connecting` already has an attempt in flight, `connected` is the store's to
      // probe (it holds the socket), and a version mismatch is not a thing a different network fixes. Off screen there is nothing to
      // open: iOS would close it within seconds (§9), and coming back on screen is its own fresh chance.
      if (!state.active || (state.phase !== 'reconnecting' && state.phase !== 'offline')) return { state, effects: [] };
      if (state.cause === 'version' || state.cause === 'backgrounded') return { state, effects: [] };
      return { state: { ...state, phase: 'connecting', attempt: 0 }, effects: [{ type: 'cancel-retry' }, { type: 'open' }] };

    case 'welcome':
      if (!LIVE.has(state.phase)) return { state, effects: [] };
      return { state: { ...state, phase: 'connected', cause: undefined, attempt: 0 }, effects: [{ type: 'cancel-retry' }] };

    case 'lost':
      return lost(state, event.cause, o);

    case 'active':
      if (event.active === state.active) return { state, effects: [] };
      if (!event.active) {
        if (!LIVE.has(state.phase)) return { state: { ...state, active: false }, effects: [] };
        // Closing first is politeness with a payoff: the Mac logs a close code it chose rather than a reset, and the 90-second
        // owner grace keeps this device's pty and git watches alive for the blip (§2.5).
        return {
          state: { ...state, active: false, phase: 'offline', cause: 'backgrounded' },
          effects: [{ type: 'cancel-retry' }, { type: 'close' }],
        };
      }
      if (state.phase !== 'offline' && state.phase !== 'reconnecting') return { state: { ...state, active: true }, effects: [] };
      // Back on screen is a fresh chance, not the next rung of the backoff: the network the phone woke up on is usually a
      // different one from the network it went to sleep on.
      return { state: { ...state, active: true, phase: 'connecting', attempt: 0 }, effects: [{ type: 'cancel-retry' }, { type: 'open' }] };

    case 'forget':
      return {
        state: { ...state, phase: 'unpaired', cause: undefined, attempt: 0 },
        effects: [{ type: 'cancel-retry' }, { type: 'close' }, { type: 'wipe' }],
      };

    case 'acknowledge':
      if (state.phase !== 'revoked') return { state, effects: [] };
      return { state: { ...state, phase: 'unpaired', cause: undefined, attempt: 0 }, effects: [] };
  }
}

function lost(state: MachineState, cause: LostCause, o: StepOptions): StepResult {
  // Revocation is the one close that destroys something, and it is honoured from any phase: the Mac deleted the key, so there is
  // nothing left for this phone to hold (docs/REMOTE.md §4.3).
  if (cause === 'revoked') {
    return {
      state: { ...state, phase: 'revoked', cause, attempt: 0 },
      effects: [{ type: 'cancel-retry' }, { type: 'close' }, { type: 'wipe' }],
    };
  }
  if (!LIVE.has(state.phase)) return { state, effects: [] };

  // A retry cannot fix a version mismatch, and a phone that hammers the Mac over one only burns its connection budget.
  if (cause === 'version') {
    return { state: { ...state, phase: 'offline', cause, attempt: 0 }, effects: [{ type: 'cancel-retry' }, { type: 'close' }] };
  }
  // Already off screen: record why, but do not open a socket iOS will close within seconds (§9).
  if (!state.active || cause === 'backgrounded') {
    return { state: { ...state, phase: 'offline', cause }, effects: [{ type: 'cancel-retry' }, { type: 'close' }] };
  }

  const attempt = state.attempt + 1;
  const patience = o.patience ?? RETRY_PATIENCE;
  return {
    state: { ...state, phase: attempt <= patience ? 'reconnecting' : 'offline', cause, attempt },
    effects: [{ type: 'close' }, { type: 'retry-in', delayMs: backoffDelay(attempt, o.random, o.policy) }],
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Reading a close, and reading a failed connect
// ---------------------------------------------------------------------------------------------------------------------------------


const BY_CLOSE_CODE: Readonly<Record<number, LostCause>> = Object.freeze({
  [REMOTE_CLOSE.HANDSHAKE]: 'handshake',
  [REMOTE_CLOSE.UNAUTHORISED]: 'revoked',
  [REMOTE_CLOSE.IDLE]: 'idle',
  [REMOTE_CLOSE.TOO_LARGE]: 'too-large',
  [REMOTE_CLOSE.RATE_LIMITED]: 'rate-limited',
  [REMOTE_CLOSE.GOING_AWAY]: 'quit',
});

const BY_BYE: Readonly<Record<ByeReason, LostCause>> = Object.freeze({
  quit: 'quit',
  sleep: 'asleep',
  revoked: 'revoked',
  policy: 'policy',
  version: 'version',
  // A reason a newer Mac gave that this build does not know (frames.ts). It is deliberately read as an ordinary dropped
  // connection — retried, nothing destroyed — because the one reason that must never be guessed at is `revoked`, and a Mac that
  // means revoked says so in a word this build has had since v1.
  other: 'dropped',
});

/**
 * Why the connection ended. The `bye` wins when there is one: the Mac says *sleep* or *quit* in the frame and then closes 4400 for
 * both, so the close code alone cannot tell "the lid shut" from "the app quit" — and those are two different sentences (§9).
 *
 * **`sealed` is whether the Noise session was up when the socket closed, and it changes what a 4403 means.** Before it, the Mac
 * writes 4403 for a static key it does not know, ahead of any sealed frame, so the close code is all there is and it is read as
 * `revoked` (the store then decides whether to believe it, by where it came from). After it, the only 4403 the Mac ever sends
 * follows a sealed `bye{reason:'revoked'}` (`RemoteSession.bye`, from `revokeDevice`), and that `bye` is what is believed. A bare
 * 4403 on a live socket therefore comes from something other than the Mac: a code is not authenticated, and a relay behind a forged
 * announcement carries the handshake and `welcome` through to the phone and can then close with any code it likes. It is read as a
 * dropped connection, retried, and wipes nothing. Nothing legitimate is lost: a phone revoked while it was connected got the `bye`,
 * and a phone revoked while it was away meets 4403 at the handshake of its next connect (§1.1, §4.3).
 */
export function causeFromClose(code: number, bye?: ByeReason, o: { sealed?: boolean } = {}): LostCause {
  if (bye) return BY_BYE[bye] ?? 'dropped';
  if (o.sealed && code === REMOTE_CLOSE.UNAUTHORISED) return 'dropped';
  return BY_CLOSE_CODE[code] ?? 'dropped';
}

/**
 * How long a connect may fail in and still be read as *immediate* rather than as nothing answering.
 *
 * This is a heuristic and has to be named as one: React Native's WebSocket reports a failure as one opaque error, with no errno,
 * so the phone cannot see ECONNREFUSED — or anything else. What it can see is the clock, and the clock separates two groups, not
 * two causes. **Fast** is a rejection: a TCP reset from a host that is there and not listening (a round trip on a LAN, a
 * millisecond or two), "no route to host" when the radio is off, or the platform refusing to open the socket at all — Android
 * blocks cleartext to a LAN address unless the app declares it, and a denied Local Network permission on iOS behaves the same way.
 * None of those ever leaves the phone for long, and the app cannot tell them apart, so `refused` names a *shape* of failure and
 * the copy has to name the possibilities rather than pick one. **Slow** is silence: the wrong network, client isolation or a
 * full-tunnel VPN, ending in a timeout.
 *
 * The gap between the two is about three orders of magnitude, so the split belongs near the fast end rather than in the middle:
 * 250 ms is an order of magnitude above a Wi-Fi round trip and two below the shortest silence worth waiting through. The 1500 ms
 * this used to be sat in the empty middle, and dressed a *slow* failure up as a confident "nothing is listening".
 */
export const REFUSED_WITHIN_MS = 250;

/** The cause for a connect that never opened. */
export function causeFromConnectFailure(o: { elapsedMs: number; timedOut?: boolean }): LostCause {
  if (o.timedOut) return 'unreachable';
  return o.elapsedMs <= REFUSED_WITHIN_MS ? 'refused' : 'unreachable';
}

// ---------------------------------------------------------------------------------------------------------------------------------
// What the owner reads
// ---------------------------------------------------------------------------------------------------------------------------------

export type ConnectionTone = 'neutral' | 'live' | 'working' | 'warning' | 'error';

export interface ConnectionCopy {
  title: string;
  detail?: string;
  tone: ConnectionTone;
  /** True while the phone is going to try again by itself, so the UI can offer "Try again" only when it would mean something. */
  retrying: boolean;
}

const CAUSE_COPY: Readonly<Record<LostCause, { title: string; detail: string; tone: ConnectionTone }>> = Object.freeze({
  unreachable: {
    title: 'Your Mac could not be reached',
    detail:
      'Nothing answered before this phone gave up. Most often that is the network: remote control works only while this phone and your Mac are on the same Wi-Fi, or both on Tailscale with that switched on at the Mac, and some networks stop devices from seeing each other at all — a café, a hotel, a guest network — and a VPN on either device routes the Mac out of reach. It can also be MuxCode being closed or remote control switched off, if the answer was slow in coming. On an iPhone, a refused Local Network permission looks exactly like this too.',
    tone: 'warning',
  },
  refused: {
    title: 'That connection failed straight away',
    detail:
      'This phone is told only that it failed, never why, so what follows is the short list rather than an answer. Nothing may be listening at that address, because MuxCode is closed or remote control is switched off in Settings › Remote control. This phone may have no working network. Or this phone may not be letting MuxCode open a connection on the local network at all — on an iPhone that is the Local Network permission, in this phone’s own settings.',
    tone: 'warning',
  },
  asleep: {
    title: 'Your Mac is asleep',
    detail: 'A closed lid sleeps it, and no setting on this phone changes that. Nothing is lost: a session waiting for you simply waits until the Mac is back.',
    tone: 'neutral',
  },
  quit: {
    title: 'MuxCode closed on your Mac',
    detail: 'It quit, or remote control was switched off. This phone reconnects by itself once it is back.',
    tone: 'neutral',
  },
  policy: {
    title: 'Your Mac ended the connection',
    detail: 'Something about what this device is allowed to do changed while it was connected.',
    tone: 'neutral',
  },
  version: {
    title: 'This app and your Mac speak different versions',
    detail: 'Update whichever of the two is older. Nothing is wrong with the pairing, and it will work again afterwards.',
    tone: 'error',
  },
  revoked: {
    title: 'This phone is no longer paired',
    detail: 'Your Mac deleted the key that identified it, so this app has deleted its own copy and everything it had cached. Pair again at the Mac to come back.',
    tone: 'error',
  },
  idle: {
    title: 'The connection went quiet',
    detail: 'Your Mac closed a socket that had stopped carrying anything. Reconnecting costs one round trip.',
    tone: 'neutral',
  },
  'rate-limited': {
    title: 'Too many attempts',
    detail: 'Your Mac is refusing new connections from this phone for a moment. It will let it back in shortly.',
    tone: 'warning',
  },
  'too-large': {
    title: 'A message was too large',
    detail: 'Your Mac refused a message this app could not have sent. Reconnecting starts from a clean state.',
    tone: 'warning',
  },
  handshake: {
    title: 'Your Mac could not be verified',
    detail: 'The key this phone pinned when it paired did not match. That is either a Mac whose keys were reset, or something on this network answering in its place. Pair again, at the Mac.',
    tone: 'error',
  },
  dropped: {
    title: 'The connection dropped',
    detail: 'The Wi-Fi went, or the Mac went. Either way this is the ordinary case, and reconnecting is one round trip.',
    tone: 'neutral',
  },
  backgrounded: {
    title: 'Not connected',
    detail:
      'iOS closes a socket seconds after an app leaves the screen, so MuxCode reconnects when you open it. While it is closed nothing reaches this phone at all — there is no push notification, so a session waiting for you simply waits.',
    tone: 'neutral',
  },
});

/**
 * The two sentences for one cause, on their own. `describeConnection` is what a *state* reads; this is for the places that hold a
 * cause without a state — a pairing attempt that ended, a reconnect the owner asked for by hand.
 */
export function describeCause(cause: LostCause): { title: string; detail: string; tone: ConnectionTone } {
  return CAUSE_COPY[cause];
}

/** The line the UI shows for a state. Never a bare spinner: §9 wants the phone to say which situation it is in. */
export function describeConnection(state: MachineState): ConnectionCopy {
  switch (state.phase) {
    case 'starting':
      return { title: 'Starting…', tone: 'working', retrying: false };
    case 'unpaired':
      return {
        title: 'No Mac paired',
        detail: 'On your Mac, open Settings › Remote control, turn it on and press Pair a device.',
        tone: 'neutral',
        retrying: false,
      };
    case 'locked':
      return { title: 'Locked', detail: 'Unlock this phone to let MuxCode read the key that identifies it to your Mac.', tone: 'neutral', retrying: false };
    case 'connecting':
      return { title: 'Connecting to your Mac…', tone: 'working', retrying: true };
    case 'connected':
      return { title: 'Connected', tone: 'live', retrying: false };
    case 'reconnecting': {
      const cause = state.cause ? CAUSE_COPY[state.cause] : undefined;
      return { title: 'Reconnecting…', detail: cause?.title, tone: 'working', retrying: true };
    }
    case 'offline': {
      const copy = state.cause ? CAUSE_COPY[state.cause] : undefined;
      return {
        title: copy?.title ?? 'Not connected',
        detail: copy?.detail,
        tone: copy?.tone ?? 'neutral',
        retrying: state.active && state.cause !== 'version' && state.cause !== 'backgrounded',
      };
    }
    case 'revoked': {
      const copy = CAUSE_COPY.revoked;
      return { title: copy.title, detail: copy.detail, tone: copy.tone, retrying: false };
    }
  }
}

/** Five minutes off screen and the key goes back behind the device lock (docs/REMOTE.md §3.4). */
export const RELOCK_AFTER_MS = 5 * 60_000;
