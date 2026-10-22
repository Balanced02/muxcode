// One connection to the Mac, from the socket up (docs/REMOTE.md §2.1, §2.2, §4.1).
//
// This is the phone's half of `apps/desktop/tools/remote-probe.ts`, and deliberately the same order of operations, because the
// probe is the second implementation the wire contract is checked against:
//
//   open() -> read the connection id -> pair() or reconnect() -> hello() -> welcome -> calls, subscriptions and streamed frames.
//
// **Nothing here reconnects.** A dropped connection is replaced by a new `RemoteConnection`, never repaired: append-deltas and
// request ids are per-connection state, and replaying them into a fresh connection corrupts the transcript (§2.5). Reconnection,
// backoff and the states the owner reads live in `machine.ts` and the store above it.
//
// **Nothing here is React Native.** The socket, the entropy and the clock are injected, so the whole of it — both handshakes, the
// record layer, acks, the heartbeat, the delta codec — runs in a vitest against a fake Mac rather than only on a device.

import type { IpcChannel } from '@protocol/channels';
import { createRemoteMux, type RemoteMux } from '@protocol/client';
import { RecordChannel, deriveSas, type PairingInvite } from '@protocol/crypto';
import { DeltaExpander } from '@protocol/deltas';
import {
  MAX_FRAME_BYTES,
  REMOTE_CLOSE,
  RemoteError,
  type ByeReason,
  type ClientFrame,
  type HostFrame,
  type ItemsBody,
  type RemoteDeviceInfo,
  type SubscriptionFrame,
} from '@protocol/frames';
import {
  buildPrologue,
  createPairingHandshake,
  createReconnectHandshake,
  utf8Encode,
  type NoiseKeyPair,
  type RandomBytes,
} from '@protocol/noise/index';
import { createClientSession, encodeHandshakeEnvelope, isSessionError, type RemoteSession } from '@protocol/session';
import { PROTOCOL_VERSION } from '@protocol/version';
import type { MuxEvent } from '@shared/ipc';
import type { ItemsUpdate } from '@shared/transcript/items';

import { causeFromClose, causeFromConnectFailure, type LostCause } from './machine';
import type { RemoteSocket, SocketFactory } from './socket';

export type Welcome = Extract<HostFrame, { t: 'welcome' }>;

/**
 * What a connection tells the world. Everything the screens need arrives through one stream, so the store has one subscription
 * rather than six, and a frame type this build does not know simply produces no signal (CLAUDE.md: decode leniently).
 */
export type ConnectionSignal =
  | { type: 'welcome'; welcome: Welcome }
  /** A `MuxEvent` exactly as the desktop renderer receives it. */
  | { type: 'event'; event: MuxEvent }
  /** Deltas already expanded back into a `session.items` update, so no screen ever sees the wire's compression (§2.4). */
  | { type: 'items'; conversationId: string; update: ItemsUpdate }
  /** Re-open this conversation: `conversations.open` is always authoritative (§2.5). */
  | { type: 'resync'; conversationId: string }
  | { type: 'bye'; reason: ByeReason; message?: string }
  | { type: 'closed'; code: number; cause: LostCause };

export interface ConnectionOptions {
  host: string;
  port: number;
  socket: SocketFactory;
  /** `expo-crypto` on the phone; `node:crypto` in a test. */
  randomBytes: RandomBytes;
  device: RemoteDeviceInfo;
  /** The phone's long-term static key pair. Held in the vault and passed in; never generated here. */
  staticKeyPair: NoiseKeyPair;
  now?: () => number;
  tickIntervalMs?: number;
  connectTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  onSignal?: (signal: ConnectionSignal) => void;
}

export const DEFAULT_TICK_INTERVAL_MS = 1_000;
/**
 * How long a connect may take. Short, because a failure that is a silence has nothing else to end it: the phone is handed one
 * opaque error with no reason in it, so the deadline is what turns "still trying" into something it can say out loud. It does not
 * tell the phone *why* — see `causeFromConnectFailure`, which sorts failures by shape and never claims a cause. Eight seconds is well past a LAN round trip and well short of
 * the owner deciding the app has hung.
 */
export const DEFAULT_CONNECT_TIMEOUT_MS = 8_000;
/** The Mac's own handshake deadline is 10 s (`HANDSHAKE_TIMEOUT_MS`); the phone gives up first, so the reason is the phone's. */
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 8_000;
/**
 * `hello` to `welcome`. On a reconnect that is a round trip; **at pairing it is however long the owner takes to type six digits at
 * the Mac**, and the Mac's own window is 90 s, so anything shorter here would time out a pairing that was about to succeed.
 */
export const WELCOME_TIMEOUT_MS = 120_000;
/**
 * `hello` to `welcome` on a **reconnect**, where nobody is typing anything: the Mac answers in a round trip or not at all. The
 * 120 seconds above is for pairing, and applied here it let a half-open socket — a Mac that took the handshake and then went quiet,
 * or a Wi-Fi that dropped under it — hold the phone in "Connecting…" for two minutes with no retry (§9). Fifteen seconds is well
 * past a slow Wi-Fi round trip and short enough that the next address, or the next attempt, is not far behind.
 */
export const RECONNECT_WELCOME_TIMEOUT_MS = 15_000;

/** The `n` of a probe's ping. The session's own heartbeat counts up from 1; the Mac echoes whatever it is sent, so this is only a label. */
const PROBE_PING_N = 1_000_000;

/** Calls that must not run twice if the socket dies mid-flight (§2.3). Read-only phase 4 makes none of them; phase 5 does. */
const IDEMPOTENT_CHANNELS: ReadonlySet<string> = new Set<string>([
  'conversations:send',
  'conversations:respondPermission',
  'prompts:record',
]);

export interface ConnectionTimings {
  /** TCP connect and WebSocket upgrade. */
  connectMs: number;
  /** The first handshake byte to a live sealed channel: one round trip for IK, two for XXpsk0. */
  handshakeMs: number;
  /** `hello` to `welcome`. At pairing this includes however long the owner took to type six digits. */
  welcomeMs: number;
}

/**
 * Thrown by `open`, `pair`, `reconnect` and `hello`. `lostCause` is already the `LostCause` the UI words (§9), so a caller never
 * has to read a close code twice.
 *
 * Deliberately not named `cause`: `Error.cause` means "the error underneath this one", and a `LostCause` is not that.
 */
export class ConnectionFailure extends Error {
  readonly lostCause: LostCause;

  constructor(lostCause: LostCause, message: string) {
    super(message);
    this.name = 'ConnectionFailure';
    this.lostCause = lostCause;
  }
}

export function isConnectionFailure(e: unknown): e is ConnectionFailure {
  return !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'ConnectionFailure';
}

type FrameListener = (frame: HostFrame) => void;

export class RemoteConnection {
  readonly host: string;
  readonly port: number;
  readonly device: RemoteDeviceInfo;
  readonly staticKeyPair: NoiseKeyPair;
  readonly timings: ConnectionTimings = { connectMs: 0, handshakeMs: 0, welcomeMs: 0 };

  /** The six digits the owner types **at the Mac**. Set by `pair()`, and sent nowhere. */
  sas = '';
  /** The Mac's static public key as this connection authenticated it. Pin it; every later IK handshake is checked against it. */
  macStatic: Uint8Array | undefined;
  welcome: Welcome | undefined;
  bye: Extract<HostFrame, { t: 'bye' }> | undefined;

  private readonly session: RemoteSession<ClientFrame, HostFrame>;
  private readonly expander = new DeltaExpander();
  private readonly listeners = new Set<FrameListener>();
  private readonly now: () => number;
  private readonly tickIntervalMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly onSignal: (signal: ConnectionSignal) => void;
  private readonly randomBytes: RandomBytes;

  private socket: RemoteSocket | undefined;
  private mux: RemoteMux | undefined;
  private queue: Uint8Array[] = [];
  private waiting: { resolve: (b: Uint8Array) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  private streaming = false;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private done = false;
  private closeCause: LostCause | undefined;
  /** The Noise session is up (`pair` or `reconnect` finished): from here a bare 4403 is no longer the Mac's word (`causeFromClose`). */
  private sealed = false;
  private sub: SubscriptionFrame = { focus: null };
  private opened = false;
  /** The probe in flight, if any: anything at all that arrives is proof of life, which is all it waits for. */
  private probing: Promise<boolean> | undefined;
  private probeWaiter: ((alive: boolean) => void) | undefined;
  private probes = 0;
  private openWaiter: { resolve: () => void; reject: (e: Error) => void } | undefined;
  private readonly closedAt: Promise<LostCause>;
  private settleClosed!: (cause: LostCause) => void;

  private constructor(o: ConnectionOptions) {
    this.host = o.host;
    this.port = o.port;
    this.device = o.device;
    this.staticKeyPair = o.staticKeyPair;
    this.randomBytes = o.randomBytes;
    this.now = o.now ?? Date.now;
    this.tickIntervalMs = o.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.handshakeTimeoutMs = o.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.onSignal = o.onSignal ?? (() => {});
    this.session = createClientSession({ now: this.now });
    this.closedAt = new Promise<LostCause>((resolve) => {
      this.settleClosed = resolve;
    });
    // Last, because a factory may call back synchronously and every field it could touch has to exist by then.
    this.socket = o.socket(`ws://${o.host}:${o.port}/`, {
      onOpen: () => {
        this.opened = true;
        this.openWaiter?.resolve();
      },
      onMessage: (bytes) => this.receive(bytes),
      onClose: (code) => this.finish(code),
    });
  }

  // ---- connecting --------------------------------------------------------------------------------------------------------------

  /**
   * Opens the socket and reads the Mac's first write: 16 random bytes that bind this connection's handshake to this connection.
   *
   * A connect that fails **at once** was turned away before it could cross the network: nothing listening at that address, no
   * route off this phone, or the platform refusing to open a cleartext socket to a LAN address at all (§5.3). One that fails
   * **slowly** was never answered: the wrong network, client isolation, or a VPN (§9). React Native reports every one of them as
   * the same opaque error, so the clock is all there is to sort them by — into those two groups and no finer
   * (`causeFromConnectFailure`, which is also why the copy for the fast case names possibilities rather than a cause).
   */
  static async open(o: ConnectionOptions): Promise<RemoteConnection> {
    const clock = o.now ?? Date.now;
    const started = clock();
    const connection = new RemoteConnection(o);
    try {
      await connection.waitForOpen(o.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);
    } catch (e) {
      const timedOut = !isConnectionFailure(e) && (e as Error).message === 'timeout';
      // A socket that closed before it ever opened is a **connect** that failed, and React Native reports it with no code at all.
      // That is the case `causeFromConnectFailure` exists for, so `dropped` — the cause a codeless close otherwise produces — is
      // deliberately re-read here through the clock. A close that did carry one of the Mac's own codes is kept as it is.
      const given = isConnectionFailure(e) && e.lostCause !== 'dropped' ? e.lostCause : undefined;
      const cause = given ?? causeFromConnectFailure({ elapsedMs: clock() - started, timedOut });
      connection.close(REMOTE_CLOSE.GOING_AWAY);
      throw new ConnectionFailure(cause, 'Your Mac could not be reached.');
    }
    connection.timings.connectMs = clock() - started;
    try {
      connection.session.acceptPrelude(await connection.readNext(connection.handshakeTimeoutMs));
    } catch (e) {
      connection.close(REMOTE_CLOSE.HANDSHAKE);
      throw isConnectionFailure(e) ? e : new ConnectionFailure('handshake', 'Your Mac did not answer the way MuxCode expects.');
    }
    return connection;
  }

  /**
   * `Noise_XXpsk0_25519_ChaChaPoly_SHA256` with the psk from the QR. The Mac's static key is checked against the scanned one
   * **inside** the handshake, so a machine in the middle on the same Wi-Fi is refused before any payload is written — which is why
   * the address in the invite need not be trusted (§1.1, §4.1).
   *
   * Returns the six digits. Nothing is enrolled until the owner types them at the Mac; until then this socket is parked and the
   * Mac answers not one frame on it.
   */
  async pair(invite: PairingInvite): Promise<{ sas: string; macStatic: Uint8Array }> {
    const connectionId = this.session.connectionId;
    if (!connectionId) throw new ConnectionFailure('handshake', 'The connection was not opened.');
    const started = this.now();
    const hs = createPairingHandshake({
      role: 'initiator',
      randomBytes: this.randomBytes,
      prologue: buildPrologue(connectionId),
      staticKeyPair: this.staticKeyPair,
      psk: invite.psk,
      expectRemoteStatic: invite.staticKey,
    });
    try {
      // Message 1 carries what the Mac shows the owner beside the six digits. It is sealed under the psk, so only a peer that saw
      // the QR can read it, and the Mac treats every field as untrusted anyway.
      const first = hs.writeMessage(utf8Encode(JSON.stringify({ v: PROTOCOL_VERSION, ...this.device })));
      this.sendBytes(encodeHandshakeEnvelope('pair', first));
      hs.readMessage(await this.readNext(this.handshakeTimeoutMs));
      // Message 3 carries no payload: the Mac has everything it needs, and the SAS comes from the handshake hash on both sides.
      this.sendBytes(hs.writeMessage());
    } catch (e) {
      throw this.handshakeFailure(e);
    }

    const transport = hs.split();
    const macStatic = transport.remoteStatic ?? invite.staticKey;
    this.macStatic = macStatic;
    this.sas = deriveSas(transport.handshakeHash);
    this.session.established(RecordChannel.fromHandshake(transport), this.now());
    this.sealed = true;
    this.timings.handshakeMs = this.now() - started;
    return { sas: this.sas, macStatic };
  }

  /**
   * `Noise_IK_25519_ChaChaPoly_SHA256`, which is every connection after pairing: one round trip, mutually authenticated, forward
   * secret through fresh ephemerals. An unknown key and a revoked one fail identically — the socket closes 4403 with nothing said —
   * so a port scanner learns that a port is open and nothing else (§1.1).
   */
  async reconnect(o: { macStatic: Uint8Array; deviceId?: string }): Promise<void> {
    const connectionId = this.session.connectionId;
    if (!connectionId) throw new ConnectionFailure('handshake', 'The connection was not opened.');
    const started = this.now();
    const hs = createReconnectHandshake({
      role: 'initiator',
      randomBytes: this.randomBytes,
      prologue: buildPrologue(connectionId),
      staticKeyPair: this.staticKeyPair,
      remoteStatic: o.macStatic,
    });
    try {
      // IK's first payload has only weak forward secrecy, so it carries nothing secret: a version, a label and a build string.
      const first = hs.writeMessage(
        utf8Encode(JSON.stringify({ v: PROTOCOL_VERSION, deviceId: o.deviceId ?? this.device.id, appVersion: this.device.app })),
      );
      this.sendBytes(encodeHandshakeEnvelope('reconnect', first));
      hs.readMessage(await this.readNext(this.handshakeTimeoutMs));
    } catch (e) {
      throw this.handshakeFailure(e);
    }
    const transport = hs.split();
    this.macStatic = o.macStatic;
    this.session.established(RecordChannel.fromHandshake(transport), this.now());
    this.sealed = true;
    this.timings.handshakeMs = this.now() - started;
  }

  /**
   * Introduces the device and waits for `welcome`. After pairing this is also the wait for the owner to type six digits: the Mac
   * parks the socket until then and builds nothing that could answer a frame.
   *
   * The heartbeat starts here rather than at the handshake, and deliberately: a phone that pinged while parked would close its own
   * socket for a missing pong long before the 90-second pairing window was up.
   */
  async hello(o: { timeoutMs?: number } = {}): Promise<Welcome> {
    const started = this.now();
    this.startStreaming();
    this.send({ t: 'hello', v: PROTOCOL_VERSION, device: this.device });
    const welcome = await this.waitFor((f): f is Welcome => f.t === 'welcome', o.timeoutMs ?? WELCOME_TIMEOUT_MS);
    this.timings.welcomeMs = this.now() - started;
    this.ticker = setInterval(() => this.tick(), this.tickIntervalMs);
    return welcome;
  }

  // ---- calling and subscribing -------------------------------------------------------------------------------------------------

  /** The Mac's own `MuxApi`, narrowed by the policy table. `api.conversations.open(id)` is the desktop's method, argument for argument. */
  get api(): RemoteMux['api'] {
    return this.requireMux().api;
  }

  /** One call with its request id exposed, for a screen that may need to `cancel` it. */
  request(ch: IpcChannel, args: readonly unknown[] = [], o: { msgId?: string } = {}): { id: number; result: Promise<unknown> } {
    return this.requireMux().request(ch, args, o);
  }

  cancel(id: number): boolean {
    return this.mux?.cancel(id) ?? false;
  }

  /** What to stream. Everything else is dropped before it reaches the socket, on the Mac (coalesce.ts). */
  subscribe(patch: Partial<SubscriptionFrame>): void {
    this.sub = { ...this.sub, ...patch };
    this.send({ t: 'sub', ...this.sub });
  }

  get subscription(): SubscriptionFrame {
    return this.sub;
  }

  /**
   * A fresh `conversations.open` landed, so the per-connection delta state for it is stale. Forgetting it means the next `append`
   * for an item this connection no longer holds asks for a resync rather than fabricating text.
   */
  forget(conversationId: string): void {
    this.expander.forget(conversationId);
  }

  /** Raw host frames, for a test or a measurement. Screens read `ConnectionSignal` instead. */
  on(listener: FrameListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Sealed bytes and frames, both directions, as the Mac counts them too. */
  get stats(): { framesIn: number; framesOut: number; bytesIn: number; bytesOut: number } {
    return this.session.stats;
  }

  get closed(): boolean {
    return this.done;
  }

  /** Resolves with the cause once the socket has gone, whoever closed it. */
  whenClosed(): Promise<LostCause> {
    return this.closedAt;
  }

  // ---- probing -----------------------------------------------------------------------------------------------------------------

  /**
   * Asks the Mac, now, whether this connection still reaches it: sends an app-level `ping` and waits for **any** frame. Resolves
   * `true` the moment one arrives. If none does within `timeoutMs` it closes the connection — as `dropped`, so the store's ordinary
   * `closed` path reconnects it — and resolves `false`.
   *
   * It exists for the moment the phone's own network changes. A socket that was open on the old Wi-Fi is usually half-open on the
   * new one: the phone thinks it is connected and nothing it sends goes anywhere, and the heartbeat only notices 25 to 40 seconds
   * later (`RemoteSession.tick`: a ping after 25 s of silence, and 15 s to answer it). This is the same ping, sent when there is a
   * reason to doubt the link rather than when a timer says so. It does not touch the heartbeat's own bookkeeping: that stays the
   * backstop, and a probe that finds the link alive costs one small frame.
   *
   * One probe at a time; a second call while one is outstanding shares its answer.
   */
  probe(timeoutMs: number): Promise<boolean> {
    if (this.done) return Promise.resolve(false);
    if (this.probing) return this.probing;
    const result = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (this.done) return;
        // `idle` is what the Mac's own heartbeat would call this, and it would put the Mac's name on a silence that is as likely to be
        // this phone's network. `dropped` is the honest word, and it is the ordinary case the copy already explains.
        this.closeCause ??= 'dropped';
        this.close(REMOTE_CLOSE.IDLE);
      }, timeoutMs);
      this.probeWaiter = (alive) => {
        clearTimeout(timer);
        this.probeWaiter = undefined;
        this.probing = undefined;
        resolve(alive);
      };
    });
    this.probing = result;
    this.send({ t: 'ping', n: PROBE_PING_N + this.probes++ });
    return result;
  }

  // ---- closing -----------------------------------------------------------------------------------------------------------------

  /** Closes politely. The Mac logs the code and releases this device's owner scope after the 90-second grace (§2.5). */
  close(code: number = REMOTE_CLOSE.GOING_AWAY): void {
    if (this.done) return;
    this.socket?.close(code);
    this.finish(code);
  }

  // ---- the read loop -----------------------------------------------------------------------------------------------------------

  private send(frame: ClientFrame): void {
    if (this.done) return;
    try {
      this.sendBytes(this.session.send(frame));
    } catch (e) {
      // Sealing fails only for a frame above the cap or a spent counter, and both mean this connection is over. Closing here
      // rather than throwing keeps one failed frame from becoming an unhandled rejection inside a screen.
      this.close(isSessionError(e) ? e.close.code : REMOTE_CLOSE.TOO_LARGE);
    }
  }

  private sendBytes(bytes: Uint8Array): void {
    if (this.done) return;
    this.socket?.send(bytes);
  }

  private receive(bytes: Uint8Array): void {
    if (this.done) return;
    if (bytes.length > MAX_FRAME_BYTES) {
      // The Mac caps what it sends at the same number; anything larger is not the Mac we handshook with.
      this.close(REMOTE_CLOSE.TOO_LARGE);
      return;
    }
    if (!this.streaming) {
      const w = this.waiting;
      if (w) {
        this.waiting = undefined;
        clearTimeout(w.timer);
        w.resolve(bytes);
        return;
      }
      this.queue.push(bytes);
      return;
    }
    this.handleRecord(bytes);
  }

  private startStreaming(): void {
    this.streaming = true;
    const queued = this.queue;
    this.queue = [];
    for (const bytes of queued) this.handleRecord(bytes);
  }

  private handleRecord(bytes: Uint8Array): void {
    let received;
    try {
      received = this.session.receive(bytes, this.now());
    } catch (e) {
      // A tampered byte, a counter gap, a replay, a record above the cap: all of them mean this is not the Mac we handshook with,
      // or that something is rewriting bytes in flight. There is nothing to negotiate and nothing to say back (§2.2).
      this.close(isSessionError(e) ? e.close.code : REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    this.probeWaiter?.(true);                          // an unknown frame type is still traffic, so it answers a probe too
    if (received.reply) this.send(received.reply as ClientFrame);
    if (!received.frame) return;                       // an unknown frame type: ignored, never fatal
    const frame = received.frame;
    this.handle(frame);
    for (const listener of [...this.listeners]) listener(frame);
  }

  private handle(frame: HostFrame): void {
    switch (frame.t) {
      case 'welcome':
        this.welcome = frame;
        this.onSignal({ type: 'welcome', welcome: frame });
        return;
      case 'res':
        this.requireMux().receive(frame);
        return;
      case 'ev':
        this.onSignal({ type: 'event', event: frame.e });
        return;
      case 'items':
        this.applyItems(frame);
        return;
      case 'resync':
        this.expander.forget(frame.conversationId);
        this.onSignal({ type: 'resync', conversationId: frame.conversationId });
        return;
      case 'bye':
        // The frame, not the close code, is what distinguishes "the lid shut" from "the app quit": both close 4400 (§9). It is
        // recorded here because the close that follows it is where the cause is finally read.
        this.bye = frame;
        this.closeCause = causeFromClose(REMOTE_CLOSE.GOING_AWAY, frame.reason);
        this.onSignal(
          frame.message === undefined
            ? { type: 'bye', reason: frame.reason }
            : { type: 'bye', reason: frame.reason, message: frame.message },
        );
        return;
      case 'blob':
      case 'term':
      case 'ping':
      case 'pong':
        return;                                        // ping and pong are answered inside the session; blobs and terminals are later phases
      default: {
        const never: never = frame;
        void never;
      }
    }
  }

  private applyItems(frame: Extract<HostFrame, { t: 'items' }>): void {
    const body: ItemsBody = {
      conversationId: frame.conversationId,
      deltas: frame.deltas,
      ...(frame.reset !== undefined ? { reset: frame.reset } : {}),
      ...(frame.removedIds !== undefined ? { removedIds: frame.removedIds } : {}),
      ...(frame.earlier !== undefined ? { earlier: frame.earlier } : {}),
    };
    const expanded = this.expander.expand(body);
    if (expanded.resync) {
      // An append arrived for an item this connection does not hold. Nothing is fabricated: the conversation is re-opened.
      this.expander.forget(frame.conversationId);
      this.onSignal({ type: 'resync', conversationId: frame.conversationId });
      return;
    }
    this.onSignal({ type: 'items', conversationId: frame.conversationId, update: expanded.event });
  }

  private tick(): void {
    if (this.done) return;
    const action = this.session.tick(this.now());
    if (action.ping) this.send({ t: 'ping', n: action.ping.n });
    // Cumulative, so a skipped ack is made good by the next one (§2.5).
    if (action.ack) this.send({ t: 'ack', bytes: action.ack.bytes });
    if (action.close) this.close(action.close.code);
  }

  private requireMux(): RemoteMux {
    if (!this.mux) {
      this.mux = createRemoteMux({
        send: (frame) => this.send(frame),
        // A retried call must not double-send a message or double-answer a permission; the Mac replays the stored result instead.
        msgId: (ch) => (IDEMPOTENT_CHANNELS.has(ch) ? this.newMsgId() : undefined),
        close: () => this.close(),
      });
    }
    return this.mux;
  }

  /** 16 random bytes as hex. Not a UUID: the Mac keys its LRU by the string and never parses it (§2.3). */
  private newMsgId(): string {
    let hex = '';
    for (const b of this.randomBytes(16)) hex += b.toString(16).padStart(2, '0');
    return hex;
  }

  private waitForOpen(timeoutMs: number): Promise<void> {
    if (this.opened) return Promise.resolve();
    if (this.done) return Promise.reject(new ConnectionFailure(this.closeCause ?? 'dropped', 'The connection closed.'));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.openWaiter = undefined;
        reject(new Error('timeout'));
      }, timeoutMs);
      this.openWaiter = {
        resolve: () => {
          clearTimeout(timer);
          this.openWaiter = undefined;
          resolve();
        },
        reject: (e) => {
          clearTimeout(timer);
          this.openWaiter = undefined;
          reject(e);
        },
      };
    });
  }

  private readNext(timeoutMs: number): Promise<Uint8Array> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.done) return Promise.reject(new ConnectionFailure(this.closeCause ?? 'dropped', 'The connection closed.'));
    if (this.waiting) return Promise.reject(new Error('already reading'));
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = undefined;
        reject(new ConnectionFailure('unreachable', 'Your Mac did not answer in time.'));
      }, timeoutMs);
      this.waiting = { resolve, reject, timer };
    });
  }

  private waitFor<T extends HostFrame>(match: (f: HostFrame) => f is T, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new ConnectionFailure('dropped', 'Your Mac did not finish connecting.'));
      }, timeoutMs);
      const off = this.on((frame) => {
        if (!match(frame)) return;
        clearTimeout(timer);
        off();
        resolve(frame);
      });
      void this.closedAt.then((cause) => {
        clearTimeout(timer);
        off();
        reject(new ConnectionFailure(cause, 'The connection to your Mac ended.'));
      });
    });
  }

  private handshakeFailure(e: unknown): ConnectionFailure {
    const cause = isConnectionFailure(e) ? e.lostCause : (this.closeCause ?? 'handshake');
    this.close(REMOTE_CLOSE.HANDSHAKE);
    // A 4403 close during the handshake is the Mac saying it does not know this key: unknown and revoked are indistinguishable by
    // design (§4.1), and the phone treats both as revoked, which is the one that destroys something.
    return new ConnectionFailure(cause, cause === 'revoked' ? 'Your Mac no longer knows this phone.' : 'Your Mac could not be verified.');
  }

  private finish(code: number): void {
    if (this.done) return;
    this.done = true;
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
    const cause = this.closeCause ?? causeFromClose(code, this.bye?.reason, { sealed: this.sealed });
    this.closeCause = cause;
    const w = this.waiting;
    this.waiting = undefined;
    if (w) {
      clearTimeout(w.timer);
      w.reject(new ConnectionFailure(cause, 'The connection to your Mac ended.'));
    }
    this.openWaiter?.reject(new ConnectionFailure(cause, 'The connection to your Mac ended.'));
    this.probeWaiter?.(false);
    this.mux?.failAll(new RemoteError('CANCELLED', 'The connection to your Mac ended.'));
    this.settleClosed(cause);
    this.onSignal({ type: 'closed', code, cause });
  }
}
