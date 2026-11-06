// The LAN listener (docs/REMOTE.md §5.1, §2.2): `ws` on a `node:http` server inside Electron main, no framework.
//
// It is not bound at all unless remote access is on, it is bound and unbound with that switch, and it is closed on quit and on
// `powerMonitor 'suspend'`. That matters because §1.1 and §1.3 put everything below in reach of anything on the network: the Mac's own
// pre-handshake code is now the attack surface that used to belong to a server.
//
// So the pre-handshake surface is deliberately tiny, and this file is where that promise is kept:
//
//   check the remote address against the allowed ranges, on the TCP accept  ->  write connId  ->  read ONE message: one mode byte
//   and one handshake message, both length-checked  ->  hand it to RemoteService  ->  sealed frames only, from then on.
//
// The address check is on `connection` rather than only on `upgrade` because node emits `upgrade` only once it has read and parsed a
// request line and a set of headers: checking there would leave the HTTP parser, and the 404 responder below it, reachable by
// anything that can open a TCP socket to the port. `upgrade` keeps the same check as its backstop.
//
// No path routing (the upgrade path is `/` and carries no identifier), no query string parsed, no JSON decoded before the first
// sealed frame, nothing a stranger sent ever logged, and `permessage-deflate` disabled because compression happens above the cipher
// (crypto.ts) and sealed bytes do not compress anyway.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { MAX_FRAME_BYTES, REMOTE_CLOSE, WS_PING_INTERVAL_MS } from '@protocol/frames';
import {
  HANDSHAKE_TIMEOUT_MS, MAX_CONNECTIONS_PER_MINUTE, MAX_PAIRED_DEVICES, MAX_PAIRING_ATTEMPTS_PER_MINUTE,
  MAX_SOCKETS_PER_DEVICE, TokenBucket, createHostSession, decodeHandshakeEnvelope, type HandshakeMode,
  type RemoteSession as HostSession,
} from '@protocol/session';
import type { ClientFrame, HostFrame } from '@protocol/frames';
import type { RandomBytes } from '@protocol/noise/handshake';
import { isPrivateAddress } from './addresses';
import { bucketAddress, errorClass, type RemoteLogger } from './log';

/**
 * The pre-handshake bytes are `@protocol/session`'s, not this file's: the prelude, the mode byte and the ceiling on the first
 * message are a wire contract the phone and the headless probe encode against, and a listener that invented its own would be a
 * second contract to keep in step.
 */
export interface HandshakeOffer {
  mode: HandshakeMode;
  /** The client's first Noise message, verbatim. Nothing has parsed it. */
  message: Uint8Array;
}

/** One accepted socket, as `RemoteService` and `RemoteSession` use it. Bytes in, bytes out; it knows nothing about frames. */
export interface RemoteConnection {
  /** The 16 random bytes, base64url, that this socket's prologue is bound to — the ones actually written, not a second draw. */
  readonly connectionId: string;
  /**
   * This connection's state machine, already past its prelude. It is created here rather than by the caller so that the id it holds
   * and the id on the wire cannot be two different values.
   */
  readonly session: HostSession<HostFrame, ClientFrame>;
  /** The peer's address, normalised. Never logged in full (log.ts). */
  readonly address: string;
  readonly closed: boolean;
  send(bytes: Uint8Array): void;
  /** The next binary message, for the remaining handshake messages only. Rejects when the socket closes or the wait times out. */
  readNext(timeoutMs?: number): Promise<Uint8Array>;
  /** Switches to streaming delivery. Anything already queued is delivered first, in order. */
  onMessage(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: (code: number) => void): void;
  close(code: number): void;
}

/** How far above the frame cap `ws` will still deliver a message, so the close code the phone sees is ours and not the library's. */
const FRAME_CAP_HEADROOM = 4 * 1024;

/**
 * What the listener will hold open before the handshake has anything to say about it, sized against the legitimate ceiling §2.2
 * states. A socket that connects and sends nothing is otherwise free: it reaches no rate limit (those are spent at the upgrade,
 * which never arrives), no session and no timeout, and it holds a file descriptor in the Electron main process for as long as it
 * likes. These four numbers are the answer, and each is what it is for its own reason.
 */
export const PRE_HANDSHAKE_LIMITS = {
  /**
   * 8 paired devices x 2 sockets each is 32 — twice §2.2's legitimate maximum of 16, which leaves room for a pairing socket, for a
   * reconnect overlapping a socket the Mac has not finished tearing down, and for the headless probe. Above it node destroys the
   * accept without emitting anything at all. A local attacker can still fill those 32 and deny service to the phone; §1.1 already
   * accepts that it can deny service, and what this stops is the unbounded case, where it costs the Mac descriptors instead.
   */
  maxSockets: 2 * MAX_PAIRED_DEVICES * MAX_SOCKETS_PER_DEVICE,
  /**
   * A client writes its upgrade request in the same breath as it connects, so five seconds is already many round trips on a bad
   * Wi-Fi; node's own default of 60 s is sized for browsers on the internet, which is not what this port is for.
   */
  headersTimeoutMs: 5_000,
  /** The whole request, headers included. There is no body and no second request: the socket either upgrades or it is over. */
  requestTimeoutMs: 10_000,
  /**
   * How often those two deadlines are checked. Node's default is 30 s, which would let a silent socket live for 35; one second
   * costs a single timer over at most `maxSockets` entries and makes the deadline mean roughly what it says.
   */
  checkIntervalMs: 1_000,
} as const;

/**
 * How hard the listener tries to keep the configured port before it gives up and takes an ephemeral one. Quitting MuxCode and opening
 * it again at once is the ordinary way to find the port still held: the old instance's socket has not finished letting go, and the
 * new one would otherwise move to a port nobody has stored. Five more tries 400 ms apart is two seconds, which is long enough for
 * that and short enough that a port some other program really owns costs the owner almost no wait.
 */
export const PORT_RECLAIM = { retries: 5, delayMs: 400 } as const;

export interface PortReclaim {
  /** Further attempts at the configured port after the first is refused with `EADDRINUSE`. Default `PORT_RECLAIM.retries`. */
  retries?: number;
  /** The pause before each of them. Default `PORT_RECLAIM.delayMs`. */
  delayMs?: number;
  /** Injected so a test does not wait in real time. Default: `setTimeout`. */
  sleep?(ms: number): Promise<void>;
}

export interface RemoteServerOptions {
  /**
   * The configured port. When it is taken the listener retries it a few times (`reclaim`), and only then binds an ephemeral one
   * instead and reports it (REMOTE.md §2.2).
   */
  port: number;
  reclaim?: PortReclaim;
  /**
   * The allowlist itself, `isPrivateAddress` unless it is given. RemoteService gives `acceptsPeer`, which needs `local`, the address the
   * socket reached, for Tailscale. A test gives one too: loopback is always allowed — it has to be, for the probe and the tests — so a test
   * dialling 127.0.0.1 has no other way to watch a refusal happen over a real socket, and what is worth pinning here is *when* a peer is
   * refused rather than which ranges are private (addresses.ts owns those, and addresses.test.ts spells them out).
   */
  allowAddress?(address: string, local: string | undefined): boolean;
  randomBytes: RandomBytes;
  /** Called once a socket has produced its mode byte and first handshake message, and nothing sooner. */
  onHandshake(conn: RemoteConnection, offer: HandshakeOffer): void;
  log?: RemoteLogger;
  now?: () => number;
}

export interface ListenResult {
  port: number;
  /** True when the configured port was taken and an ephemeral one was used. */
  ephemeral: boolean;
  /** False when `::` was refused and the listener fell back to IPv4 only. */
  dualStack: boolean;
}

export class RemoteServer {
  private http: Server | undefined;
  private wss: WebSocketServer | undefined;
  private readonly sockets = new Set<SocketChannel>();
  /** One bucket per source network, for connections and for pairing attempts. In memory only, and dropped with the listener. */
  private readonly connectionsBy = new Map<string, TokenBucket>();
  private readonly pairingBy = new Map<string, TokenBucket>();
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private bound: ListenResult | undefined;
  private readonly now: () => number;
  private readonly log: RemoteLogger;

  constructor(private readonly o: RemoteServerOptions) {
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => undefined);
  }

  get listening(): ListenResult | undefined {
    return this.bound;
  }

  get connectionCount(): number {
    return this.sockets.size;
  }

  /**
   * Binds one dual-stack listener on all interfaces: `::` so it answers on loopback (which the tests and the headless probe use) and
   * on every LAN interface, falling back to `0.0.0.0` where `::` is refused, and to an ephemeral port where the configured one is
   * still taken after `reclaim`'s retries. Never a privileged port, never UPnP, never a router change.
   */
  async start(): Promise<ListenResult> {
    if (this.bound) return this.bound;
    const http = createServer(
      {
        headersTimeout: PRE_HANDSHAKE_LIMITS.headersTimeoutMs,
        requestTimeout: PRE_HANDSHAKE_LIMITS.requestTimeoutMs,
        connectionsCheckingInterval: PRE_HANDSHAKE_LIMITS.checkIntervalMs,
      },
      (_req, res) => {
        // There is no HTTP surface. Anything that is not the WebSocket upgrade gets four bytes and a closed socket.
        res.writeHead(404, { 'content-length': '0', connection: 'close' });
        res.end();
      },
    );
    // Not a `createServer` option: it belongs to `net.Server`, which destroys an accept above it without emitting anything at all.
    http.maxConnections = PRE_HANDSHAKE_LIMITS.maxSockets;
    // The address check, on the accept: node parses a request line and headers before it emits `upgrade`, so this is the only place
    // where "refused before anything it sent is parsed" (§2.2) is literally true — the HTTP parser and the 404 responder are behind
    // it, not in front of it. The same check runs again in `upgrade()` as the backstop.
    http.on('connection', (socket) => {
      const address = socket.remoteAddress ?? '';
      if (this.allowed(address, socket.localAddress)) return;
      this.log({ at: this.now(), event: 'refused', net: bucketAddress(address), error: 'NotPrivate' });
      socket.destroy();
    });
    // `noServer` keeps the address check in front of the WebSocket handshake rather than inside it. `maxPayload` sits a little
    // ABOVE the frame cap on purpose: `ws` answers its own limit with a 1009, which tells the phone nothing, whereas one byte over
    // the cap reaching `RemoteSession` is refused with the documented 4413 (REMOTE.md §2.2). The `ws` limit stays as the backstop
    // for something absurd, so nothing pathological is ever buffered.
    const wss = new WebSocketServer({
      noServer: true, maxPayload: MAX_FRAME_BYTES + FRAME_CAP_HEADROOM, perMessageDeflate: false, skipUTF8Validation: true,
    });
    http.on('upgrade', (req, socket, head) => this.upgrade(wss, req, socket, head));
    http.on('clientError', (_e, socket) => socket.destroy());

    this.http = http;
    this.wss = wss;

    let result: ListenResult;
    try {
      result = await this.listenConfigured(http, '::');
    } catch (e) {
      if (isAddrInUse(e)) result = await listen(http, 0, '::', true);
      else if (isAddressUnavailable(e)) {
        try {
          result = await this.listenConfigured(http, '0.0.0.0');
        } catch (e2) {
          if (!isAddrInUse(e2)) throw await this.failed(e2);
          result = await listen(http, 0, '0.0.0.0', true);
        }
      } else throw await this.failed(e);
    }
    this.bound = result;

    // The transport ping, in addition to the app-level one inside the sealed channel: cheaper, and it also keeps a NAT entry warm.
    this.pingTimer = setInterval(() => {
      for (const s of this.sockets) s.ping();
    }, WS_PING_INTERVAL_MS);
    this.pingTimer.unref?.();

    this.log({ at: this.now(), event: 'listen', port: result.port });
    return result;
  }

  /**
   * The configured port on `host`, retried while something holds it (`PORT_RECLAIM`). Only `EADDRINUSE` is waited out: any other
   * refusal means a retry cannot help, and `start()` sorts it into IPv4-only or a failure. Port 0 is "any port", which cannot be
   * taken, so it never waits.
   */
  private async listenConfigured(http: Server, host: string): Promise<ListenResult> {
    const retries = this.o.reclaim?.retries ?? PORT_RECLAIM.retries;
    const delayMs = this.o.reclaim?.delayMs ?? PORT_RECLAIM.delayMs;
    const sleep = this.o.reclaim?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await listen(http, this.o.port, host, false);
      } catch (e) {
        if (!isAddrInUse(e) || this.o.port === 0 || attempt >= retries) throw e;
        await sleep(delayMs);
      }
    }
  }

  /** Unbinds the socket entirely, so the feature stops existing on the network rather than merely refusing (REMOTE.md §4.3). */
  async stop(code: number = REMOTE_CLOSE.GOING_AWAY): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    for (const s of [...this.sockets]) s.close(code);
    this.sockets.clear();
    this.connectionsBy.clear();
    this.pairingBy.clear();
    const wss = this.wss;
    const http = this.http;
    this.wss = undefined;
    this.http = undefined;
    const was = this.bound;
    this.bound = undefined;
    if (wss) await new Promise<void>((resolve) => wss.close(() => resolve()));
    if (http) {
      // Drop half-open sockets too — one that completed a TCP connect and never sent an upgrade would otherwise keep `close`
      // waiting, and "remote access off" has to mean the port is free, not that it will be shortly.
      http.closeAllConnections?.();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
    if (was) this.log({ at: this.now(), event: 'stop', port: was.port });
  }

  private async failed(e: unknown): Promise<unknown> {
    this.log({ at: this.now(), event: 'listen-failed', error: errorClass(e) });
    await this.stop();
    return e;
  }

  /**
   * The whole pre-handshake HTTP surface. A peer from a public address is gone before this runs (`connection`, above); the check is
   * repeated here as the backstop, and every refusal is a destroyed socket with no body, which tells it nothing.
   */
  private upgrade(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const address = req.socket.remoteAddress ?? '';
    const at = this.now();
    if (!this.allowed(address, req.socket.localAddress)) {
      this.log({ at, event: 'refused', net: bucketAddress(address), error: 'NotPrivate' });
      socket.destroy();
      return;
    }
    // A WebSocket is exempt from the same-origin policy, so any page the owner happens to open can dial this port from their own
    // network and read the 16-byte prelude the Mac writes first — which is a fingerprint, and enough to sweep a LAN for MuxCode from
    // a tab. A browser stamps every request it makes with `Sec-Fetch-*`; those are forbidden header names, so script can neither
    // remove nor forge them, and a request carrying one is not our client. `Origin` is deliberately NOT the key: React Native's
    // WebSocket sets one, and keying on it would refuse the phone (§5.3). A browser too old to send fetch metadata is not caught —
    // this bounds what a drive-by page can learn, and the handshake, not this line, is what authenticates (§4.1).
    if (hasFetchMetadata(req.headers)) {
      this.log({ at, event: 'refused', net: bucketAddress(address), error: 'BrowserOrigin' });
      socket.destroy();
      return;
    }
    // The upgrade path is `/` and carries no identifier (§5.1). A request for anything else is not a MuxCode client.
    const path = (req.url ?? '/').split('?')[0];
    if (path !== '/' && path !== '') {
      socket.destroy();
      return;
    }
    if (!this.allow(this.connectionsBy, address, MAX_CONNECTIONS_PER_MINUTE)) {
      this.log({ at, event: 'refused', net: bucketAddress(address), code: REMOTE_CLOSE.RATE_LIMITED, error: 'TooManyConnections' });
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, address));
  }

  private accept(ws: WebSocket, address: string): void {
    const session = createHostSession({ now: this.now, randomBytes: this.o.randomBytes });
    // The first thing on an accepted socket: 16 random bytes the phone echoes into its prologue, so handshake bytes captured on one
    // socket cannot be replayed onto another (REMOTE.md §4.1). It costs one short write and binds the handshake to this connection.
    const prelude = session.openPrelude();
    const channel = new SocketChannel(ws, address, prelude.connectionId, session);
    this.sockets.add(channel);
    channel.onClose(() => this.sockets.delete(channel));
    channel.send(prelude.bytes);

    void channel
      .readNext(HANDSHAKE_TIMEOUT_MS)
      .then((first) => {
        // One mode byte, then one Noise message. This is every byte the listener parses before the peer is authenticated, and the
        // decoder is the shared one, so what a stranger may send is defined in exactly one place.
        const offer = decodeHandshakeEnvelope(first);
        if (!offer) {
          channel.close(REMOTE_CLOSE.HANDSHAKE);
          return;
        }
        if (offer.mode === 'pair' && !this.allow(this.pairingBy, address, MAX_PAIRING_ATTEMPTS_PER_MINUTE)) {
          this.log({ at: this.now(), event: 'refused', net: bucketAddress(address), role: 'pair', code: REMOTE_CLOSE.RATE_LIMITED, error: 'TooManyPairings' });
          channel.close(REMOTE_CLOSE.RATE_LIMITED);
          return;
        }
        this.o.onHandshake(channel, offer);
      })
      .catch(() => channel.close(REMOTE_CLOSE.HANDSHAKE));
  }

  /** The one allowlist, asked in two places: on the accept, and again at the upgrade. */
  private allowed(address: string, local: string | undefined): boolean {
    return this.o.allowAddress ? this.o.allowAddress(address, local) : isPrivateAddress(address);
  }

  /**
   * A per-minute allowance per source network, keyed by the /24 the log already buckets to — so one machine cannot spend a whole
   * neighbourhood's budget and a scan from one subnet cannot cost every other one.
   */
  private allow(buckets: Map<string, TokenBucket>, address: string, perMinute: number): boolean {
    const key = bucketAddress(address) || address;
    let bucket = buckets.get(key);
    if (!bucket) {
      // One entry per network while the listener is up, cleared when it stops. The cap keeps a spoofed source range from growing it.
      if (buckets.size > 256) buckets.clear();
      bucket = new TokenBucket({ perSecond: perMinute / 60, burst: perMinute, now: this.now });
      buckets.set(key, bucket);
    }
    return bucket.take();
  }
}

/** One WebSocket, as bytes. The queue exists so the handshake can read messages one at a time without losing any that arrive early. */
class SocketChannel implements RemoteConnection {
  private readonly queue: Uint8Array[] = [];
  private waiting: { resolve: (b: Uint8Array) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  private stream: ((bytes: Uint8Array) => void) | undefined;
  private readonly closeCbs: ((code: number) => void)[] = [];
  private done = false;

  constructor(
    private readonly ws: WebSocket,
    readonly address: string,
    readonly connectionId: string,
    readonly session: HostSession<HostFrame, ClientFrame>,
  ) {
    ws.binaryType = 'nodebuffer';
    ws.on('message', (data: unknown, isBinary: boolean) => this.receive(data, isBinary));
    ws.on('error', () => this.finish(REMOTE_CLOSE.HANDSHAKE));
    ws.on('close', (code: number) => this.finish(code));
  }

  get closed(): boolean {
    return this.done;
  }

  send(bytes: Uint8Array): void {
    // Byte and frame counts live on the state machine (`session.stats`), which is also what the log line reports: one counter, not two.
    if (this.done || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(bytes, { binary: true });
  }

  ping(): void {
    if (this.done || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.ping();
    } catch {
      /* the socket is on its way out; the close handler does the rest */
    }
  }

  readNext(timeoutMs = HANDSHAKE_TIMEOUT_MS): Promise<Uint8Array> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.done) return Promise.reject(new Error('closed'));
    if (this.waiting) return Promise.reject(new Error('already reading'));
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = undefined;
        this.close(REMOTE_CLOSE.HANDSHAKE);
        reject(new Error('timeout'));
      }, timeoutMs);
      timer.unref?.();
      this.waiting = { resolve, reject, timer };
    });
  }

  onMessage(cb: (bytes: Uint8Array) => void): void {
    this.stream = cb;
    while (this.queue.length > 0 && !this.done) cb(this.queue.shift()!);
  }

  onClose(cb: (code: number) => void): void {
    if (this.done) {
      cb(REMOTE_CLOSE.GOING_AWAY);
      return;
    }
    this.closeCbs.push(cb);
  }

  close(code: number): void {
    if (this.done) return;
    try {
      this.ws.close(code);
    } catch {
      /* already gone */
    }
    // `ws` may take a moment to emit 'close'; terminate so a peer holding the socket cannot stretch it out.
    setTimeout(() => {
      try {
        this.ws.terminate();
      } catch {
        /* already gone */
      }
    }, 1_000).unref?.();
    this.finish(code);
  }

  private receive(data: unknown, isBinary: boolean): void {
    if (this.done) return;
    // Text frames are not part of this protocol. Refusing them keeps "nothing is parsed before the handshake" literally true.
    if (!isBinary) {
      this.close(REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    const bytes = toBytes(data);
    if (!bytes) {
      this.close(REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    if (this.stream) {
      this.stream(bytes);
      return;
    }
    const w = this.waiting;
    if (w) {
      this.waiting = undefined;
      clearTimeout(w.timer);
      w.resolve(bytes);
      return;
    }
    // Nobody is reading yet. A couple of early messages are ordinary pipelining; a flood before the handshake is not.
    if (this.queue.length >= 4) {
      this.close(REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    this.queue.push(bytes);
  }

  private finish(code: number): void {
    if (this.done) return;
    this.done = true;
    const w = this.waiting;
    this.waiting = undefined;
    if (w) {
      clearTimeout(w.timer);
      w.reject(new Error('closed'));
    }
    this.queue.length = 0;
    const cbs = [...this.closeCbs];
    this.closeCbs.length = 0;
    for (const cb of cbs) cb(code);
  }
}

/**
 * True when the request carries fetch metadata, which means a browser engine built it: `Sec-Fetch-Site` and friends are added by the
 * user agent itself and cannot be set, changed or removed from script. Node's `ws` sends none of them, and neither does React
 * Native's WebSocket.
 */
function hasFetchMetadata(headers: IncomingMessage['headers']): boolean {
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase().startsWith('sec-fetch-')) return true;
  }
  return false;
}

function toBytes(data: unknown): Uint8Array | undefined {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) {
    const parts = data.filter((d): d is Uint8Array => d instanceof Uint8Array);
    if (parts.length !== data.length) return undefined;
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return undefined;
}

function listen(http: Server, port: number, host: string, ephemeral: boolean): Promise<ListenResult> {
  return new Promise<ListenResult>((resolve, reject) => {
    const onError = (e: unknown) => {
      http.off('listening', onListening);
      reject(e);
    };
    const onListening = () => {
      http.off('error', onError);
      const addr = http.address();
      resolve({ port: typeof addr === 'object' && addr ? addr.port : port, ephemeral, dualStack: host === '::' });
    };
    http.once('error', onError);
    http.once('listening', onListening);
    http.listen({ port, host });
  });
}

function isAddrInUse(e: unknown): boolean {
  return (e as { code?: string } | undefined)?.code === 'EADDRINUSE';
}

/** `::` is refused on a host without IPv6; `EAFNOSUPPORT`/`EADDRNOTAVAIL` is the signal to bind IPv4 only. */
function isAddressUnavailable(e: unknown): boolean {
  const code = (e as { code?: string } | undefined)?.code;
  return code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL' || code === 'EINVAL';
}
