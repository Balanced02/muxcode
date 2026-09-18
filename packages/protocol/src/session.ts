// The per-connection state machine both ends drive (docs/REMOTE.md §2.2, §2.5). Pure TS: no sockets, no timers, no `Date.now`.
//
// A connection is the same shape on both sides — a prelude, one handshake, then sealed records until somebody closes — so it is
// written once here and driven identically by `RemoteSession` on the Mac and by the headless probe. The parts that are NOT
// symmetric are the ones the frame unions already made asymmetric, and they are the interesting ones:
//
//   - only the phone sends `ack`, so the phone owns the ack cadence and the Mac owns the send window;
//   - only the Mac closes an idle socket, so the close code is its own and diagnosable (the phone just reconnects).
//
// The heartbeat is symmetric — either side may `ping` and both answer `pong` — because either side can be the one that goes quiet
// behind a proxy on a hostile access point or a wedged radio.
//
// Time and randomness are injected, so a test can drive sixty seconds of silence in one line and the probe and the Mac cannot
// disagree about what the clock said. `tick()` is the only place a deadline fires, and it returns what to do rather than doing it:
// this module never touches a socket, which is what lets the same object run under fake timers, in Electron main and in Hermes.

import {
  ACK_BYTES,
  ACK_INTERVAL_MS,
  IDLE_TIMEOUT_MS,
  MAX_FRAME_BYTES,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
  REMOTE_CLOSE,
  RESERVED_LANES,
  RESERVE_BYTES,
  WINDOW_BYTES,
  YIELD_ORDER,
  decodeClientFrame,
  decodeHostFrame,
  laneForClientFrame,
  laneForHostFrame,
  type ByeReason,
  type ClientFrame,
  type HostFrame,
  type Lane,
  type RemoteCloseCode,
} from './frames';
import { RecordChannel } from './crypto';
import { isNoiseError } from './noise/errors';
import { CONNECTION_ID_BYTES, isConnectionId } from './noise/prologue';
import { fromBase64Url, toBase64Url } from './noise/bytes';
import type { RandomBytes } from './noise/handshake';

// ---------------------------------------------------------------------------------------------------------------------------------
// Closing
// ---------------------------------------------------------------------------------------------------------------------------------

/** Why this side closed. Local only: it is logged (docs/REMOTE.md §5.5) and never put on the wire, because the code is the message. */
export type SessionCloseReason =
  /** Nothing arrived for the idle timeout. */
  | 'idle'
  /** A ping went unanswered: the socket is up and the peer is not. */
  | 'no-pong'
  /** The peer sent, or this side tried to send, a record above the frame cap. */
  | 'frame-too-large'
  /** The handshake did not finish inside its window, or a socket asked to pair while no pairing window was open. */
  | 'handshake'
  /** A sealed record failed to open: a tampered byte, a counter gap, a replay, a body that was not JSON. */
  | 'channel'
  /** The peer's static key is unknown or revoked, or the device was revoked while connected. */
  | 'unauthorised'
  /** A token bucket refused. */
  | 'rate-limited'
  /** This side is going away for an ordinary reason: quit, sleep, or the master switch. */
  | 'going-away';

export interface SessionClose {
  code: RemoteCloseCode;
  reason: SessionCloseReason;
}

/**
 * A condition that ends the connection. `message` is deliberately uninformative and is never transmitted: §2.2 wants a teardown
 * with no detail on the wire, and §1.1 wants an unknown key and a revoked one to be indistinguishable. The close code is all the
 * peer gets.
 */
export class SessionError extends Error {
  readonly code: RemoteCloseCode;
  readonly reason: SessionCloseReason;

  constructor(code: RemoteCloseCode, reason: SessionCloseReason) {
    super('remote session closed');
    this.name = 'SessionError';
    this.code = code;
    this.reason = reason;
  }

  get close(): SessionClose {
    return { code: this.code, reason: this.reason };
  }
}

export function isSessionError(e: unknown): e is SessionError {
  return e instanceof SessionError;
}

const CLOSE_MESSAGES: Readonly<Record<RemoteCloseCode, string>> = {
  [REMOTE_CLOSE.HANDSHAKE]: 'MuxCode could not verify your Mac. Pair this device again.',
  [REMOTE_CLOSE.UNAUTHORISED]: 'This device is no longer paired with your Mac. Pair it again.',
  [REMOTE_CLOSE.IDLE]: 'The connection went quiet and your Mac closed it.',
  [REMOTE_CLOSE.TOO_LARGE]: 'Your Mac refused a message that was too large.',
  [REMOTE_CLOSE.RATE_LIMITED]: 'Too many attempts. Wait a moment and try again.',
  [REMOTE_CLOSE.GOING_AWAY]: 'Your Mac closed the connection.',
};

/**
 * What the phone shows for a close code. **The phone's own UI only** — it is never sent, and the Mac never logs it: §5.5 keeps
 * bodies and names out of the log, and §1.1 keeps the reason off the wire.
 */
export function closeCodeMessage(code: number): string {
  return CLOSE_MESSAGES[code as RemoteCloseCode] ?? 'The connection to your Mac ended.';
}

/**
 * The close code that follows a `bye`. Revocation is the one reason that has to be distinguishable, because the phone wipes its
 * secure store and its cache on it (docs/REMOTE.md §4.3); quit, sleep, a policy change and a version mismatch are all ordinary
 * departures, and the `bye` frame already said which.
 */
export function closeCodeForBye(reason: ByeReason): RemoteCloseCode {
  return reason === 'revoked' ? REMOTE_CLOSE.UNAUTHORISED : REMOTE_CLOSE.GOING_AWAY;
}

/**
 * The close code for a handshake that did not complete. A static key the registry refused is 4403 and everything else is 4401 —
 * and the distinction costs nothing, because an unknown key and a revoked one take the identical path: the registry check returns
 * false for both, so a port scanner learns that a port is open and nothing else (docs/REMOTE.md §1.1, §4.1).
 */
export function closeCodeForHandshakeFailure(e: unknown): RemoteCloseCode {
  return isNoiseError(e) && e.reason === 'static-rejected' ? REMOTE_CLOSE.UNAUTHORISED : REMOTE_CLOSE.HANDSHAKE;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The pre-handshake bytes
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The listener's pre-handshake surface is reachable by anything on the network (docs/REMOTE.md §1.1, §5.1), so it is three fixed
 * shapes and nothing else: the Mac writes `CONNECTION_ID_BYTES` of entropy, the phone writes one mode byte followed by its first
 * Noise message, and from there on every byte is sealed. No path routing, no query string, and no JSON parsed before the first
 * sealed frame.
 */
export type HandshakeMode = 'pair' | 'reconnect';

/** The mode byte. Written out rather than derived, so reordering a list can never change what a `0x02` means to an older phone. */
export const HANDSHAKE_MODE_CODES = {
  pair: 0x01,
  reconnect: 0x02,
} as const satisfies Record<HandshakeMode, number>;

type MissingModes = Exclude<HandshakeMode, keyof typeof HANDSHAKE_MODE_CODES>;
const _allModesCoded: [MissingModes] extends [never] ? true : MissingModes = true;
void _allModesCoded;

const MODE_BY_CODE: Readonly<Record<number, HandshakeMode>> = {
  [HANDSHAKE_MODE_CODES.pair]: 'pair',
  [HANDSHAKE_MODE_CODES.reconnect]: 'reconnect',
};

/**
 * A ceiling on the one message a stranger may send before authentication. The longest legitimate first message is IK's — an
 * ephemeral, a sealed static and a sealed `{v, deviceId, appVersion}` payload — which is comfortably under 300 bytes; the rest is
 * headroom for a payload a later version adds. Anything larger is dropped without being parsed.
 */
export const MAX_HANDSHAKE_BYTES = 1024;

/** The Mac's first write on an accepted socket: 16 random bytes that bind the handshake to this connection (§4.1). */
export function encodeConnectionPrelude(connectionId: string): Uint8Array {
  const bytes = fromBase64Url(connectionId);
  if (!bytes || bytes.length !== CONNECTION_ID_BYTES) throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'handshake');
  return bytes;
}

/** The phone reading that prelude. Returns the connection id to feed to `buildPrologue`, or null for anything else. */
export function decodeConnectionPrelude(bytes: Uint8Array): string | null {
  if (bytes.length !== CONNECTION_ID_BYTES) return null;
  const id = toBase64Url(bytes);
  return isConnectionId(id) ? id : null;
}

/** `[1B mode][Noise message]`. One WebSocket message, so the mode cannot be split from the message it describes. */
export function encodeHandshakeEnvelope(mode: HandshakeMode, message: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + message.length);
  out[0] = HANDSHAKE_MODE_CODES[mode];
  out.set(message, 1);
  return out;
}

/** Null for an unknown mode byte, an empty message or anything above `MAX_HANDSHAKE_BYTES`: the socket is closed, nothing is logged. */
export function decodeHandshakeEnvelope(bytes: Uint8Array): { mode: HandshakeMode; message: Uint8Array } | null {
  if (bytes.length < 2 || bytes.length > MAX_HANDSHAKE_BYTES) return null;
  const mode = MODE_BY_CODE[bytes[0]];
  if (!mode) return null;
  return { mode, message: bytes.subarray(1) };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Listener limits (docs/REMOTE.md §2.2, §2.5, §4.1)
// ---------------------------------------------------------------------------------------------------------------------------------

/** A pairing window is one at a time, single use, and this long. The psk dies with it. */
export const PAIRING_WINDOW_MS = 90_000;
/** A `remote:<deviceId>` owner scope outlives a dropped socket by this long, so a lock-screen blip does not kill a pty or a git watch. */
export const OWNER_GRACE_MS = 90_000;
/** A handshake that has not finished by then is a socket holding a slot for nothing. Our own bound, not a wire contract. */
export const HANDSHAKE_TIMEOUT_MS = 10_000;
/** Paired devices. More than this is a fleet, not one owner's phone and tablet. */
export const MAX_PAIRED_DEVICES = 8;
/** A reconnect may overlap a dying socket; a third is refused. */
export const MAX_SOCKETS_PER_DEVICE = 2;
/** Per source address, before 4429. */
export const MAX_CONNECTIONS_PER_MINUTE = 20;
export const MAX_PAIRING_ATTEMPTS_PER_MINUTE = 5;
/** A device with no handshake for this long is revoked automatically (§4.3). */
export const DEVICE_IDLE_REVOKE_MS = 30 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------------------------------------------
// Token bucket
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The shape behind every rate limit here: the per-channel buckets of §2.3, and the per-source connection and pairing limits of
 * §2.2. Refilled from the injected clock rather than a timer, so a bucket costs nothing while nobody is calling.
 */
export class TokenBucket {
  private readonly perMs: number;
  private readonly burst: number;
  private readonly clock: () => number;
  private tokens: number;
  private last: number;

  constructor(o: { perSecond: number; burst: number; now: () => number }) {
    this.perMs = o.perSecond / 1000;
    this.burst = o.burst;
    this.clock = o.now;
    this.tokens = o.burst;
    this.last = o.now();
  }

  /** True when the call may proceed. A refusal takes nothing, so a caller that retries is not punished twice for one call. */
  take(cost = 1): boolean {
    this.refill();
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  get available(): number {
    this.refill();
    return this.tokens;
  }

  private refill(): void {
    const now = this.clock();
    // A clock that went backwards (a manual change, a suspend/resume) must not hand out free tokens or freeze the bucket.
    if (now <= this.last) {
      this.last = Math.min(this.last, now);
      return;
    }
    this.tokens = Math.min(this.burst, this.tokens + (now - this.last) * this.perMs);
    this.last = now;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------------------------------------------------------------

export type SessionRole = 'host' | 'client';

/**
 * `prelude` → the connection id has not crossed yet; `handshake` → it has, and the Noise messages are in flight; `open` → the
 * record channel is live and frames may flow; `closed` → nothing more happens on this object, ever. There is no `resuming`: §2.5
 * is resync-always, so a dropped connection is replaced rather than repaired.
 */
export type SessionPhase = 'prelude' | 'handshake' | 'open' | 'closed';

export type SessionFrame = ClientFrame | HostFrame;

export interface SessionTimings {
  idleTimeoutMs: number;
  pingIntervalMs: number;
  pingTimeoutMs: number;
  handshakeTimeoutMs: number;
  ackBytes: number;
  ackIntervalMs: number;
  windowBytes: number;
  reserveBytes: number;
  maxFrameBytes: number;
}

export const DEFAULT_SESSION_TIMINGS: SessionTimings = {
  idleTimeoutMs: IDLE_TIMEOUT_MS,
  pingIntervalMs: PING_INTERVAL_MS,
  pingTimeoutMs: PING_TIMEOUT_MS,
  handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS,
  ackBytes: ACK_BYTES,
  ackIntervalMs: ACK_INTERVAL_MS,
  windowBytes: WINDOW_BYTES,
  reserveBytes: RESERVE_BYTES,
  maxFrameBytes: MAX_FRAME_BYTES,
};

export interface SessionOptions {
  role: SessionRole;
  /** Epoch ms. Injected so a test can jump an hour and the probe and the Mac cannot disagree about what the clock said. */
  now: () => number;
  /** Only the host needs entropy, and only for the connection id: `node:crypto` on the Mac, `expo-crypto` on the phone. */
  randomBytes?: RandomBytes;
  timings?: Partial<SessionTimings>;
}

/** What `tick()` says to do now. Every field is optional and an empty object is the normal answer. */
export interface SessionTick {
  /** Send this `ping`. `tick` has already recorded it, so it must actually be sent. */
  ping?: { n: number };
  /** Send this `ack` (the phone's half: `ack` is a client frame). `bytes` is cumulative, so a lost ack is made good by the next. */
  ack?: { bytes: number };
  /** Close the socket with this code and stop ticking. */
  close?: SessionClose;
}

export interface ReceivedFrame<Peer extends SessionFrame> {
  /** Undefined for a frame type this build does not know: ignored, never fatal (CLAUDE.md, docs/REMOTE.md §2.1). */
  frame: Peer | undefined;
  /** Null for a lane code this build does not know. Advisory: the frame's own `t` decides what happens. */
  lane: Lane | null;
  counter: number;
  /** A frame to send straight back — a `pong` for a `ping`. The caller sends it; this module owns no socket. */
  reply?: SessionFrame;
}

/**
 * One connection's state, driven identically by the Mac and by the phone. `role` decides the two things that are not symmetric:
 * only the phone sends `ack` (it is a client frame), and only the Mac closes an idle socket. The heartbeat is the same both ways.
 */
export class RemoteSession<Own extends SessionFrame = SessionFrame, Peer extends SessionFrame = SessionFrame> {
  readonly role: SessionRole;
  readonly timings: SessionTimings;

  private readonly clock: () => number;
  private readonly random: RandomBytes | undefined;
  private readonly decodePeer: (v: unknown) => Peer | undefined;
  private readonly laneOfOwn: (f: Own) => Lane;

  private state: SessionPhase = 'prelude';
  private connId: string | null = null;
  private channel: RecordChannel | null = null;
  private closedWith: SessionClose | null = null;

  private phaseSince: number;
  private lastReceivedAt = 0;
  private lastAckAt = 0;

  /** Sealed bytes written and opened on this connection. Both cumulative, because the ack is (`ClientFrame.ack`). */
  private sentBytes = 0;
  private receivedBytes = 0;
  private ackedBytes = 0;
  /** Bytes this side has already acked to the peer. Client-side only; the host's mirror of it is `ackedBytes`. */
  private ackedIn = 0;
  private framesIn = 0;
  private framesOut = 0;

  private pingCounter = 0;
  private pingSentAt: number | null = null;

  constructor(o: SessionOptions) {
    this.role = o.role;
    this.clock = o.now;
    this.random = o.randomBytes;
    this.timings = { ...DEFAULT_SESSION_TIMINGS, ...o.timings };
    this.phaseSince = o.now();
    // The peer's frames are the ones this side does not write: the Mac decodes `ClientFrame`, the phone decodes `HostFrame`.
    this.decodePeer = (o.role === 'host' ? decodeClientFrame : decodeHostFrame) as (v: unknown) => Peer | undefined;
    this.laneOfOwn = (o.role === 'host' ? laneForHostFrame : laneForClientFrame) as (f: Own) => Lane;
  }

  get phase(): SessionPhase {
    return this.state;
  }

  get connectionId(): string | null {
    return this.connId;
  }

  get closeInfo(): SessionClose | null {
    return this.closedWith;
  }

  /** Frame and byte counts, which is all §5.5 lets the log carry alongside the close code. */
  get stats(): { framesIn: number; framesOut: number; bytesIn: number; bytesOut: number } {
    return { framesIn: this.framesIn, framesOut: this.framesOut, bytesIn: this.receivedBytes, bytesOut: this.sentBytes };
  }

  // ---- the prelude -------------------------------------------------------------------------------------------------------------

  /**
   * Host: the connection id, as the bytes to write first and as the string to feed `buildPrologue`. Binding the handshake to this
   * connection is replay containment, not authentication — a Wi-Fi attacker who substitutes an id of its choosing only produces a
   * handshake that fails (docs/REMOTE.md §4.1).
   */
  openPrelude(): { connectionId: string; bytes: Uint8Array } {
    if (this.role !== 'host') throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'handshake');
    if (this.state !== 'prelude' || !this.random) throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'handshake');
    const bytes = this.random(CONNECTION_ID_BYTES);
    if (bytes.length !== CONNECTION_ID_BYTES) throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'handshake');
    const connectionId = toBase64Url(bytes);
    this.connId = connectionId;
    this.enter('handshake');
    return { connectionId, bytes };
  }

  /** Client: the Mac's first write. Anything that is not a connection id ends the connection before a byte is sent back. */
  acceptPrelude(bytes: Uint8Array): string {
    if (this.role !== 'client' || this.state !== 'prelude') throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'handshake');
    const connectionId = decodeConnectionPrelude(bytes);
    if (!connectionId) throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'handshake');
    this.connId = connectionId;
    this.enter('handshake');
    return connectionId;
  }

  /** The handshake finished: from here every byte is sealed. `at` defaults to now, and starts the idle and heartbeat clocks. */
  established(channel: RecordChannel, at: number = this.clock()): void {
    if (this.state !== 'handshake') throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'handshake');
    this.channel = channel;
    this.lastReceivedAt = at;
    this.lastAckAt = at;
    this.enter('open', at);
  }

  // ---- frames ------------------------------------------------------------------------------------------------------------------

  /** Seal one frame. The lane comes from the frame itself unless the caller overrides it (a `res` carrying a blob chunk, say). */
  send(frame: Own, lane: Lane = this.laneOfOwn(frame)): Uint8Array {
    const channel = this.requireOpen();
    // Refuse our own oversized frame rather than watching the peer close on it: the peer's cap is ours, and 4413 at the far end
    // would cost the whole connection for one frame that should have been chunked (blobs.ts). The refusal must not spend a counter —
    // the peer would read the next record as a gap and close — so this seals into a rewindable nonce (crypto.ts trySealJson).
    const record = channel.trySealJson(lane, frame, this.timings.maxFrameBytes);
    if (!record) throw new SessionError(REMOTE_CLOSE.TOO_LARGE, 'frame-too-large');
    this.sentBytes += record.length;
    this.framesOut++;
    return record;
  }

  /**
   * Open one sealed record. The size check comes before any AEAD work, and so does the record layer's own counter check, so a
   * replay costs a comparison rather than a ChaCha20 pass (crypto.ts).
   */
  receive(record: Uint8Array, at: number = this.clock()): ReceivedFrame<Peer> {
    const channel = this.requireOpen();
    if (record.length > this.timings.maxFrameBytes) throw new SessionError(REMOTE_CLOSE.TOO_LARGE, 'frame-too-large');

    let opened: { value: unknown; lane: Lane | null; counter: number };
    try {
      opened = channel.openJson(record);
    } catch {
      // A tampered byte, a counter gap, a replay, a body that was not JSON: the same teardown for all of them, with no detail on
      // the wire. The recovery is a fresh handshake, which is why this is 4401 and not a code of its own (docs/REMOTE.md §2.2).
      throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'channel');
    }

    this.receivedBytes += record.length;
    this.framesIn++;
    this.lastReceivedAt = at;
    // Any frame at all is proof of life, so it answers an outstanding ping. Waiting for the matching `pong` would close a
    // connection that is plainly working, and a peer that answers with traffic instead of a pong has still answered.
    this.pingSentAt = null;

    const frame = this.decodePeer(opened.value);
    const out: ReceivedFrame<Peer> = { frame, lane: opened.lane, counter: opened.counter };
    if (!frame) return out;                     // an unknown frame type still counted: it was real traffic, and `t` may be newer

    if (frame.t === 'ping') out.reply = { t: 'pong', n: frame.n };
    // `ack` is a client frame, so this only ever fires on the Mac. It is cumulative and may only move forwards; a peer that acks
    // bytes nobody sent is clamped rather than believed.
    else if (frame.t === 'ack') this.noteAck(frame.bytes);
    return out;
  }

  // ---- backpressure ------------------------------------------------------------------------------------------------------------

  /** Host: the phone's cumulative ack. Clamped to what was actually sent, and never allowed to move backwards. */
  noteAck(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes <= this.ackedBytes) return;
    this.ackedBytes = Math.min(bytes, this.sentBytes);
  }

  /** Sealed bytes sent but not yet acked, against the window. */
  get unacked(): number {
    return this.sentBytes - this.ackedBytes;
  }

  /**
   * Whether a lane may put `bytes` on the wire now. `ctrl`, `rpc` and `live` may spend the reserve and therefore never yield: a
   * permission request queueing behind transcript bytes is what makes approving a command feel unsafe (docs/REMOTE.md §2.5).
   */
  canSend(lane: Lane, bytes = 0): boolean {
    const limit = RESERVED_LANES.includes(lane) ? this.timings.windowBytes : this.timings.windowBytes - this.timings.reserveBytes;
    return this.unacked + bytes <= limit;
  }

  /** The lanes that must hold off right now, in the order they give way: blob, then term, then bulk. */
  yieldingLanes(): Lane[] {
    return YIELD_ORDER.filter((lane) => !this.canSend(lane));
  }

  // ---- deadlines ---------------------------------------------------------------------------------------------------------------

  /**
   * The one place a deadline fires. Not a pure read: the ping and the ack it returns are recorded as sent, because the caller's
   * only job is to put them on the wire. Call it on a timer of a second or two; nothing here needs to be precise.
   */
  tick(at: number = this.clock()): SessionTick {
    if (this.state === 'closed') return {};
    if (this.state !== 'open') {
      // A socket that connects, takes the connection id and then says nothing holds a slot for free (docs/REMOTE.md §1.3).
      if (at - this.phaseSince >= this.timings.handshakeTimeoutMs) return { close: this.close(REMOTE_CLOSE.HANDSHAKE, 'handshake') };
      return {};
    }

    const out: SessionTick = {};
    const silent = at - this.lastReceivedAt;

    // The Mac owns the idle close, so the close code is ours and diagnosable rather than a bare socket reset. It is checked first:
    // a socket that has been silent for a minute is closed as idle, not as a ping nobody answered.
    if (this.role === 'host' && silent >= this.timings.idleTimeoutMs) return { close: this.close(REMOTE_CLOSE.IDLE, 'idle') };

    // The heartbeat, both ways: what it catches is a peer that holds the socket open while frames stop arriving.
    if (this.pingSentAt !== null) {
      if (at - this.pingSentAt >= this.timings.pingTimeoutMs) return { close: this.close(REMOTE_CLOSE.IDLE, 'no-pong') };
    } else if (silent >= this.timings.pingIntervalMs) {
      this.pingCounter++;
      this.pingSentAt = at;
      out.ping = { n: this.pingCounter };
    }

    if (this.role === 'client') {
      // `ack` is a client frame: the phone acks what it has opened, and the Mac spends the window that answers.
      const owed = this.receivedBytes - this.ackedIn;
      if (owed > 0 && (owed >= this.timings.ackBytes || at - this.lastAckAt >= this.timings.ackIntervalMs)) {
        this.ackedIn = this.receivedBytes;
        this.lastAckAt = at;
        out.ack = { bytes: this.receivedBytes };
      }
    }
    return out;
  }


  /** End the connection. Idempotent: the first close wins, because that is the one the log and the phone's UI should carry. */
  close(code: RemoteCloseCode, reason: SessionCloseReason): SessionClose {
    if (this.closedWith) return this.closedWith;
    this.closedWith = { code, reason };
    this.enter('closed');
    return this.closedWith;
  }

  private requireOpen(): RecordChannel {
    if (this.state !== 'open' || !this.channel) throw new SessionError(REMOTE_CLOSE.HANDSHAKE, 'handshake');
    return this.channel;
  }

  private enter(phase: SessionPhase, at: number = this.clock()): void {
    this.state = phase;
    this.phaseSince = at;
  }
}

/** The Mac's side: writes `HostFrame`s, reads `ClientFrame`s, owns the idle close and the send window. */
export function createHostSession(o: Omit<SessionOptions, 'role'>): RemoteSession<HostFrame, ClientFrame> {
  return new RemoteSession<HostFrame, ClientFrame>({ ...o, role: 'host' });
}

/** The phone's side (and the probe's): writes `ClientFrame`s, reads `HostFrame`s, owns the heartbeat and the ack cadence. */
export function createClientSession(o: Omit<SessionOptions, 'role'>): RemoteSession<ClientFrame, HostFrame> {
  return new RemoteSession<ClientFrame, HostFrame>({ ...o, role: 'client' });
}
