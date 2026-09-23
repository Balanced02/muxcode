// The headless phone (docs/REMOTE.md §7, Phase 2). A terminal-sized client of the same wire contract the mobile app will speak:
// it pairs, shows the six digits, reconnects with IK, cold-syncs, subscribes to a session and prints its transcript as it streams.
//
// It exists for three reasons, and all three are worth stating because they shape what belongs in here:
//
//  1. **It is how the owner tries remote control before there is a phone.** Phase 3 renders the QR at the Mac; this is what scans it.
//  2. **It is the second implementation the contract needs.** Everything on the wire — the prelude, the mode byte, both handshakes,
//     the record layer, acks, the heartbeat, the delta codec — is driven here through `@muxcode/protocol` exactly as `RemoteSession`
//     drives it on the Mac. A rule only one side obeys shows up here rather than on a phone in six weeks' time.
//  3. **It is where the numbers come from.** The mobile budget hangs on measured bytes and latency (§9), so every run prints the
//     handshake time, the time to the first streamed item, and the bytes a turn cost.
//
// It is a developer tool and not a phone: it has no biometrics, no encrypted cache, and the static key it keeps is a plain file in
// a scratch directory. Run it on the owner's own machine, against the owner's own Mac, and nowhere else.
//
// ---------------------------------------------------------------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------------------------------------------------------------
//
//   npm run probe -w apps/desktop -- pair "muxcode://pair?v=1&h=192.168.1.24&p=7845&s=…&k=…"
//   pbpaste | npm run probe -w apps/desktop -- pair            # the URL on stdin, e.g. from the QR decoded elsewhere
//   npm run probe -w apps/desktop -- connect                   # reconnect with IK, using the pinned key from the state file
//   npm run probe -w apps/desktop -- connect 192.168.1.24:7845 # …at an address that has moved since pairing
//
//   pair     Turn remote access on at the Mac, press Pair a device, and pass what the QR encodes. The probe completes XXpsk0 and
//            prints six digits: **type them on the Mac** and press Confirm. Nothing is enrolled until you do, and the digits on the
//            Mac's screen are the attacker's if they differ from these (§4.2).
//   connect  One IK round trip against the pinned static key. This is what every connection after pairing looks like.
//
//   --session <conversationId>   the session to subscribe to (default: the most recently updated one)
//   --send "<text>"              send a message once connected, and watch the turn stream back
//   --state <file>               where the phone's own keys live (default: $TMPDIR/muxcode-remote-probe.json, mode 0600)
//   --no-follow                  cold-sync, print, and leave rather than streaming
//   --quiet                      only the measurements and the transcript, no frame log
//
// Ctrl-C closes the socket politely and prints the totals. A close code the Mac chose is printed with the sentence the phone would
// show for it: 4401 pair again, 4403 this device is no longer paired, 4408 idle, 4413 too large, 4429 slow down (§2.2).

import { randomBytes as nodeRandomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';

import type { IpcChannel } from '@protocol/channels';
import { createRemoteMux, type RemoteMux } from '@protocol/client';
import {
  RecordChannel, deriveSas, parseHostPort, parsePairingInvite, type PairingInvite,
} from '@protocol/crypto';
import { DeltaExpander } from '@protocol/deltas';
import {
  MAX_FRAME_BYTES, REMOTE_CLOSE, RemoteError, isRemoteError, type ClientFrame, type HostFrame, type ItemsBody, type SubscriptionFrame,
} from '@protocol/frames';
import {
  buildPrologue, createPairingHandshake, createReconnectHandshake, fromBase64Url, generateKeyPair, toBase64Url, utf8Encode,
  type NoiseKeyPair,
} from '@protocol/noise/index';
import {
  closeCodeMessage, createClientSession, encodeHandshakeEnvelope, isSessionError, type RemoteSession as ClientSession,
} from '@protocol/session';
import { PROTOCOL_VERSION } from '@protocol/version';
import type { ChatItem } from '@shared/chat';
import type { EarlierHistory, MuxEvent, MuxHandlers } from '@shared/ipc';
import { applyItemsEvent, type ItemsEntry } from '@shared/transcript/items';

// ---------------------------------------------------------------------------------------------------------------------------------
// Options and state
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * How the probe introduces itself. `platform` has to be one the Mac knows, because it names the device in Settings › Remote.
 *
 * `id` is the device's **own** label and never an identifier the Mac trusts: the Mac assigns the real device id at pairing, keys the
 * registry by the pinned static key, and never sends the id back. It still has to be non-empty, because `hello` is refused without
 * one and a refused `hello` is a connection that simply never gets its `welcome` (frames.ts `decodeDeviceInfo`).
 */
export interface ProbeDevice {
  id: string;
  name: string;
  platform: 'ios' | 'android';
  app: string;
}

export interface ProbeOptions {
  host: string;
  port: number;
  device?: Partial<ProbeDevice>;
  /** The phone's long-term static key pair. Generated when absent; `pair()` pins the Mac's against the one in the invite. */
  staticKeyPair?: NoiseKeyPair;
  /** Human-readable output. Silence it in a test. */
  print?: (line: string) => void;
  /** Raw transcript text, printed without a newline so a streaming reply reads as one paragraph. */
  write?: (text: string) => void;
  /**
   * The ack half of §2.5. On by default; a test turns it off to fill the Mac's window on purpose and watch the yielding lanes hold
   * off while `ctrl` and `rpc` keep answering.
   */
  autoAck?: boolean;
  /** How often deadlines are checked. The deadlines themselves are tens of seconds, so this is not a precision instrument. */
  tickIntervalMs?: number;
  connectTimeoutMs?: number;
  now?: () => number;
}

/** What the probe keeps between runs: its own key, the Mac's pinned key, and where that Mac was last seen. */
export interface ProbeState {
  version: 1;
  /** base64url of the phone's X25519 private key. */
  sk: string;
  /** base64url of the Mac's static **public** key, pinned at pairing and checked on every reconnect (§1.1). */
  macStatic: string;
  host: string;
  port: number;
  /**
   * What the probe calls itself in IK's first payload. The Mac does not read it — it identifies a device by the pinned key alone —
   * so this is a label, never an identifier the Mac trusts.
   */
  deviceId: string;
}

export const DEFAULT_TICK_INTERVAL_MS = 1_000;
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/** What a run reports, in milliseconds and bytes, because the phone's budget is decided by these and not by guesses (§9). */
export interface ProbeTimings {
  /** TCP connect and WebSocket upgrade. */
  connectMs: number;
  /** From the first byte of the handshake to the sealed channel being live: one round trip for IK, two for XXpsk0. */
  handshakeMs: number;
  /** From `hello` to `welcome`. After pairing this includes however long the owner took to type six digits. */
  welcomeMs: number;
}

type FrameListener = (frame: HostFrame) => void;

/** The calls the probe itself makes that must not run twice if the socket dies mid-flight (§2.3). */
const IDEMPOTENT_CHANNELS: ReadonlySet<string> = new Set(['conversations:send', 'conversations:respondPermission', 'prompts:record']);

// ---------------------------------------------------------------------------------------------------------------------------------
// The probe
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * One connection, from the socket up. The order of operations is the contract's, and the same one `server.ts` and
 * `RemoteService.ts` run from the other end:
 *
 *   open() -> read the connection id -> pair() or reconnect() -> hello() -> welcome -> calls, subscriptions and streamed frames.
 *
 * Nothing here retries or reconnects on its own: a dropped connection is replaced by a new probe, because append-deltas and request
 * ids are per-connection state and replaying them into a fresh connection corrupts the transcript (§2.5).
 */
export class RemoteProbe {
  readonly host: string;
  readonly port: number;
  readonly staticKeyPair: NoiseKeyPair;
  readonly device: ProbeDevice;

  /** The six digits the owner types at the Mac. Set by `pair()`, and never sent anywhere. */
  sas = '';
  /** The Mac's static public key, as this connection authenticated it. Pin it; every later IK handshake is checked against it. */
  macStatic: Uint8Array | undefined;
  welcome: Extract<HostFrame, { t: 'welcome' }> | undefined;
  bye: Extract<HostFrame, { t: 'bye' }> | undefined;
  readonly timings: ProbeTimings = { connectMs: 0, handshakeMs: 0, welcomeMs: 0 };
  /** One counter per host frame type: enough for a test to say "the transcript streamed" without keeping every frame. */
  readonly counts: Record<string, number> = {};
  /** Every `MuxEvent` that arrived in an `ev` frame, oldest first. `session.items` arrives as `items` and lands in the transcript. */
  readonly events: MuxEvent[] = [];

  private readonly ws: WebSocket;
  private readonly session: ClientSession<ClientFrame, HostFrame>;
  private readonly expander = new DeltaExpander();
  private readonly transcripts = new Map<string, ItemsEntry>();
  private readonly listeners = new Set<FrameListener>();
  private readonly print: (line: string) => void;
  private readonly writeOut: (text: string) => void;
  private readonly now: () => number;
  private readonly tickIntervalMs: number;

  private mux: RemoteMux | undefined;
  private queue: Uint8Array[] = [];
  private waiting: { resolve: (b: Uint8Array) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  private streaming = false;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private autoAck: boolean;
  private done = false;
  private sentAt: number | undefined;
  private closeInfo: { code: number; reason: string } | undefined;
  private readonly closedAt: Promise<{ code: number; reason: string }>;
  private settleClosed!: (v: { code: number; reason: string }) => void;
  private sub: SubscriptionFrame = { focus: null };
  private followed: string | undefined;
  private streamedItemAt: number | undefined;

  private constructor(ws: WebSocket, o: ProbeOptions) {
    this.ws = ws;
    this.host = o.host;
    this.port = o.port;
    this.staticKeyPair = o.staticKeyPair ?? generateKeyPair((n) => new Uint8Array(nodeRandomBytes(n)));
    this.device = {
      id: o.device?.id ?? `probe-${randomUUID().slice(0, 8)}`,
      name: o.device?.name ?? 'Remote probe',
      platform: o.device?.platform ?? 'ios',
      app: o.device?.app ?? 'probe',
    };
    this.print = o.print ?? ((line) => console.log(line));
    this.writeOut = o.write ?? ((text) => process.stdout.write(text));
    this.now = o.now ?? Date.now;
    this.tickIntervalMs = o.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.autoAck = o.autoAck !== false;
    this.session = createClientSession({ now: this.now });
    this.closedAt = new Promise((resolve) => {
      this.settleClosed = resolve;
    });

    ws.binaryType = 'nodebuffer';
    ws.on('message', (data: Buffer, isBinary: boolean) => this.receive(data, isBinary));
    ws.on('error', () => this.finish(REMOTE_CLOSE.HANDSHAKE, 'socket'));
    ws.on('close', (code: number) => this.finish(code, 'peer'));
  }

  // ---- connecting --------------------------------------------------------------------------------------------------------------

  /** Opens the socket and reads the Mac's first write: 16 random bytes that bind this connection's handshake to this connection. */
  static async open(o: ProbeOptions): Promise<RemoteProbe> {
    const started = (o.now ?? Date.now)();
    const url = `ws://${o.host}:${o.port}/`;
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: MAX_FRAME_BYTES, handshakeTimeout: o.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS });
    const probe = new RemoteProbe(ws, o);
    await new Promise<void>((resolve, reject) => {
      const fail = (e: unknown): void => reject(e instanceof Error ? e : new Error(String(e)));
      ws.once('open', () => resolve());
      ws.once('error', fail);
      // This is node, so ECONNREFUSED really is distinguishable here and a refused connect really does mean nothing is listening.
      // The PHONE cannot do this: React Native hands it one opaque error, so it sorts failures by shape and names possibilities
      // rather than causes (`causeFromConnectFailure`). Do not carry this certainty across to the app.
      ws.once('close', () => fail(new Error(`${url} closed before it opened`)));
    });
    probe.timings.connectMs = (o.now ?? Date.now)() - started;
    probe.session.acceptPrelude(await probe.readNext(o.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS));
    return probe;
  }

  /**
   * `Noise_XXpsk0_25519_ChaChaPoly_SHA256` with the psk from the QR. The Mac's static key is checked against the scanned one inside
   * the handshake, so a machine in the middle on the same Wi-Fi is refused before any payload is written — which is exactly why the
   * address in the invite need not be trusted (§1.1, §4.1).
   *
   * Returns the six digits. Nothing is enrolled until the owner types them at the Mac: until then this socket is parked and the Mac
   * will not answer a single frame on it.
   */
  async pair(invite: PairingInvite, o: { psk?: Uint8Array } = {}): Promise<{ sas: string; macStatic: Uint8Array }> {
    const connectionId = this.session.connectionId;
    if (!connectionId) throw new Error('the probe has no connection id: open() first');
    const started = this.now();
    const hs = createPairingHandshake({
      role: 'initiator',
      randomBytes: (n) => new Uint8Array(nodeRandomBytes(n)),
      prologue: buildPrologue(connectionId),
      staticKeyPair: this.staticKeyPair,
      psk: o.psk ?? invite.psk,
      expectRemoteStatic: invite.staticKey,
    });
    // Message 1 carries what the Mac shows the owner beside the six digits. It is sealed under the psk, so only a peer that saw the
    // QR can read it, and the Mac treats every field as untrusted anyway (RemoteService.deviceInfo).
    const first = hs.writeMessage(utf8Encode(JSON.stringify({ v: PROTOCOL_VERSION, ...this.device })));
    this.sendBytes(encodeHandshakeEnvelope('pair', first));
    hs.readMessage(await this.readNext());
    // Message 3 carries no payload: the Mac has everything it needs, and the SAS is derived from the handshake hash on both sides.
    this.sendBytes(hs.writeMessage());

    const transport = hs.split();
    const macStatic = transport.remoteStatic ?? invite.staticKey;
    this.macStatic = macStatic;
    this.sas = deriveSas(transport.handshakeHash);
    this.session.established(RecordChannel.fromHandshake(transport), this.now());
    this.timings.handshakeMs = this.now() - started;
    return { sas: this.sas, macStatic };
  }

  /**
   * `Noise_IK_25519_ChaChaPoly_SHA256`, which is every connection after pairing: one round trip, mutually authenticated, forward
   * secret through fresh ephemerals. An unknown or revoked key fails identically here — the socket simply closes 4403 with nothing
   * said — so a port scanner learns that a port is open and nothing else (§1.1).
   */
  async reconnect(o: { macStatic: Uint8Array; deviceId?: string }): Promise<void> {
    const connectionId = this.session.connectionId;
    if (!connectionId) throw new Error('the probe has no connection id: open() first');
    const started = this.now();
    const hs = createReconnectHandshake({
      role: 'initiator',
      randomBytes: (n) => new Uint8Array(nodeRandomBytes(n)),
      prologue: buildPrologue(connectionId),
      staticKeyPair: this.staticKeyPair,
      remoteStatic: o.macStatic,
    });
    // IK's first payload has only weak forward secrecy, so it carries nothing secret: a version, a label and a build string (§4.1).
    const first = hs.writeMessage(utf8Encode(JSON.stringify({ v: PROTOCOL_VERSION, deviceId: o.deviceId ?? this.device.id, appVersion: this.device.app })));
    this.sendBytes(encodeHandshakeEnvelope('reconnect', first));
    hs.readMessage(await this.readNext());
    const transport = hs.split();
    this.macStatic = o.macStatic;
    this.session.established(RecordChannel.fromHandshake(transport), this.now());
    this.timings.handshakeMs = this.now() - started;
  }

  /**
   * Introduces the device and waits for `welcome`. After pairing this is also the wait for the owner to type six digits: the Mac
   * parks the socket until then and builds nothing that could answer a frame.
   *
   * The heartbeat starts here rather than at the handshake, and deliberately: a probe that pinged while parked would close its own
   * socket for a missing pong long before the 90-second pairing window was up.
   */
  async hello(o: { timeoutMs?: number } = {}): Promise<Extract<HostFrame, { t: 'welcome' }>> {
    const started = this.now();
    this.startStreaming();
    this.send({ t: 'hello', v: PROTOCOL_VERSION, device: this.device });
    const welcome = await this.waitFor((f): f is Extract<HostFrame, { t: 'welcome' }> => f.t === 'welcome', o.timeoutMs ?? 120_000, 'welcome');
    this.welcome = welcome;
    this.timings.welcomeMs = this.now() - started;
    this.ticker = setInterval(() => this.tick(), this.tickIntervalMs);
    this.ticker.unref?.();
    return welcome;
  }

  // ---- calling and subscribing -------------------------------------------------------------------------------------------------

  /** The Mac's own `MuxApi`, narrowed by the policy table. `mux.conversations.open(id)` is the desktop's method, argument for argument. */
  get api(): MuxHandlers {
    return this.requireMux().api;
  }

  /** One call with its request id exposed, and a `msgId` when the caller wants the Mac to replay rather than re-run it (§2.3). */
  request(ch: IpcChannel, args: readonly unknown[] = [], o: { msgId?: string } = {}): { id: number; result: Promise<unknown> } {
    return this.requireMux().request(ch, args, o);
  }

  /** What to stream. Everything else is dropped before it reaches the socket, on the Mac (coalesce.ts). */
  subscribe(patch: Partial<SubscriptionFrame>): void {
    this.sub = { ...this.sub, ...patch };
    this.send({ t: 'sub', ...this.sub });
  }

  /** The conversation whose items are echoed to the terminal as they arrive. */
  follow(conversationId: string | undefined): void {
    this.followed = conversationId;
  }

  /** The transcript this probe holds for a conversation, folded exactly as the renderer folds it (`@shared/transcript/items`). */
  items(conversationId: string): ChatItem[] {
    return this.transcripts.get(conversationId)?.items ?? [];
  }

  /** Seeds the transcript from a `conversations.open` result, which is always authoritative (§2.5). */
  seed(conversationId: string, o: { items: ChatItem[]; earlier?: EarlierHistory }): void {
    const index: Record<string, number> = {};
    o.items.forEach((item, i) => {
      index[item.id] ??= i;
    });
    const entry: ItemsEntry = { items: [...o.items], index };
    if (o.earlier !== undefined) entry.earlier = o.earlier;
    this.transcripts.set(conversationId, entry);
    this.expander.forget(conversationId);
  }

  // ---- observing ---------------------------------------------------------------------------------------------------------------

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

  /** Resolves with the close code once the socket has gone, whoever closed it. */
  whenClosed(): Promise<{ code: number; reason: string }> {
    return this.closedAt;
  }

  /** Milliseconds from the last `conversations.send` to the first item that arrived for it. Undefined until one has. */
  get firstStreamedItemMs(): number | undefined {
    return this.streamedItemAt;
  }

  markSent(): void {
    this.sentAt = this.now();
    this.streamedItemAt = undefined;
  }

  /**
   * The ack half of §2.5, as a switch: a test that wants the Mac's window to fill turns it off. Turning it back on sends one
   * catch-up ack, which is all that is needed — the ack is cumulative, so one makes good every one that was skipped, and it is also
   * what a phone does when it comes back from the background.
   */
  setAutoAck(on: boolean): void {
    this.autoAck = on;
    if (on) this.ackNow();
  }

  /** Acks everything opened so far. The state machine's own cadence does this; this is the manual version. */
  ackNow(): void {
    if (this.done) return;
    this.send({ t: 'ack', bytes: this.session.stats.bytesIn });
  }

  // ---- sending -----------------------------------------------------------------------------------------------------------------

  send(frame: ClientFrame): void {
    if (this.done) return;
    this.sendBytes(this.session.send(frame));
  }

  /**
   * Bytes straight onto the socket, sealing nothing. Only two callers are legitimate: the handshake above, and a test that wants to
   * see what the Mac does with a record it should never have been sent.
   */
  sendRaw(bytes: Uint8Array): void {
    this.sendBytes(bytes);
  }

  /** Closes politely. The Mac needs no reason from us: it logs the code and releases the owner scope after the 90-second grace. */
  close(code: number = REMOTE_CLOSE.GOING_AWAY): void {
    if (this.done) return;
    try {
      this.ws.close(code);
    } catch {
      /* already gone */
    }
    this.finish(code, 'local');
  }

  // ---- the read loop -----------------------------------------------------------------------------------------------------------

  private sendBytes(bytes: Uint8Array): void {
    if (this.done || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(bytes, { binary: true });
  }

  private receive(data: Buffer, isBinary: boolean): void {
    if (this.done) return;
    if (!isBinary) {
      // This protocol has no text frames; a Mac that sent one is not a Mac this build understands.
      this.close(REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    const bytes = new Uint8Array(data);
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
      // A tampered byte, a counter gap, a replay, a record above the cap: all of them mean this is not the Mac we handshook with, or
      // that something is rewriting bytes in flight. There is nothing to negotiate and nothing to say back (§2.2).
      const code = isSessionError(e) ? e.close.code : REMOTE_CLOSE.HANDSHAKE;
      this.print(`! the sealed channel failed (${isSessionError(e) ? e.close.reason : 'channel'}); closing`);
      this.close(code);
      return;
    }
    if (received.reply) this.send(received.reply as ClientFrame);
    if (!received.frame) return;                      // an unknown frame type: ignored, never fatal
    const frame = received.frame;
    this.counts[frame.t] = (this.counts[frame.t] ?? 0) + 1;
    this.handle(frame);
    for (const listener of [...this.listeners]) listener(frame);
  }

  private handle(frame: HostFrame): void {
    switch (frame.t) {
      case 'res':
        this.requireMux().receive(frame);
        return;
      case 'ev':
        this.events.push(frame.e);
        this.render(frame.e);
        return;
      case 'items':
        this.applyItems(frame);
        return;
      case 'resync':
        // The Mac gave up on merging or on the window: `conversations.open` is authoritative, so the phone re-opens rather than
        // patching what it has (§2.5). A probe run without `--follow` simply notes it.
        this.print(`~ resync ${frame.conversationId}`);
        this.expander.forget(frame.conversationId);
        void this.resync(frame.conversationId);
        return;
      case 'bye':
        this.bye = frame;
        this.print(`· the Mac said goodbye: ${frame.reason}${frame.message ? ` — ${frame.message}` : ''}`);
        return;
      case 'welcome':
      case 'blob':
      case 'term':
      case 'ping':
      case 'pong':
        return;                                        // welcome is awaited in hello(); the rest are Phase 6 and 7 screens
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
      this.print(`~ an append arrived for an item this probe does not hold; re-opening ${frame.conversationId}`);
      void this.resync(frame.conversationId);
      return;
    }
    const entry = this.transcripts.get(frame.conversationId) ?? { items: [], index: {} };
    const next = applyItemsEvent(entry, expanded.event);
    this.transcripts.set(frame.conversationId, { ...entry, items: next.items, index: next.index });
    if (this.sentAt !== undefined && this.streamedItemAt === undefined) {
      this.streamedItemAt = this.now() - this.sentAt;
    }
    if (frame.conversationId !== this.followed) return;
    // The deltas are what the terminal echoes, not the merged list: an append is the new text and nothing else, which is what makes
    // a streaming reply read as one paragraph rather than as a hundred redrawn copies of itself.
    for (const delta of frame.deltas) {
      if (delta.op === 'append') this.writeOut(delta.add);
      else this.writeOut(describeItem(delta.item));
    }
  }

  private async resync(conversationId: string): Promise<void> {
    if (this.done) return;
    try {
      const opened = await this.api.conversations.open(conversationId, { limit: 60 });
      this.seed(conversationId, { items: opened.items, earlier: opened.earlier });
    } catch (e) {
      if (!this.done) this.print(`! re-opening ${conversationId} failed: ${messageOf(e)}`);
    }
  }

  private render(e: MuxEvent): void {
    if (e.type === 'session.state' && e.state.conversationId === this.followed) {
      const pending = e.state.pendingPermissions?.length ?? 0;
      if (pending > 0) this.print(`\n? ${pending} permission request${pending === 1 ? '' : 's'} waiting — answer them on the Mac, or in Phase 5 from here`);
    }
    if (e.type === 'notice') this.print(`\n· ${e.level}: ${e.message}`);
  }

  private tick(): void {
    if (this.done) return;
    const action = this.session.tick(this.now());
    if (action.ping) this.send({ t: 'ping', n: action.ping.n });
    // The ack is cumulative, so a skipped one is made good by the next: turning acks off only fills the Mac's window (§2.5).
    if (action.ack && this.autoAck) this.send({ t: 'ack', bytes: action.ack.bytes });
    if (action.close) this.close(action.close.code);
  }

  private requireMux(): RemoteMux {
    if (!this.mux) {
      this.mux = createRemoteMux({
        send: (frame) => this.send(frame),
        // A retried call must not double-send a message or double-answer a permission; the Mac replays the stored result instead.
        msgId: (ch) => (IDEMPOTENT_CHANNELS.has(ch) ? randomUUID() : undefined),
        close: () => this.close(),
      });
    }
    return this.mux;
  }

  private readNext(timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS): Promise<Uint8Array> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.done) return Promise.reject(new Error('the connection closed'));
    if (this.waiting) return Promise.reject(new Error('already reading'));
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = undefined;
        reject(new Error('the Mac did not answer the handshake in time'));
      }, timeoutMs);
      timer.unref?.();
      this.waiting = { resolve, reject, timer };
    });
  }

  private waitFor<T extends HostFrame>(match: (f: HostFrame) => f is T, timeoutMs: number, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`timed out waiting for ${what}`));
      }, timeoutMs);
      timer.unref?.();
      const off = this.on((frame) => {
        if (!match(frame)) return;
        clearTimeout(timer);
        off();
        resolve(frame);
      });
      void this.closedAt.then((info) => {
        clearTimeout(timer);
        off();
        reject(new Error(`the connection closed (${info.code}: ${closeCodeMessage(info.code)}) before ${what}`));
      });
    });
  }

  private finish(code: number, reason: string): void {
    if (this.done) return;
    this.done = true;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = undefined;
    const w = this.waiting;
    this.waiting = undefined;
    if (w) {
      clearTimeout(w.timer);
      w.reject(new Error('the connection closed'));
    }
    this.closeInfo = { code, reason };
    this.settleClosed(this.closeInfo);
    this.mux?.failAll(new RemoteError('CANCELLED', 'The connection to your Mac ended.'));
    try {
      this.ws.terminate();
    } catch {
      /* already gone */
    }
  }

  get closedWith(): { code: number; reason: string } | undefined {
    return this.closeInfo;
  }
}

/** One item as a terminal line. Deliberately plain: this is a probe, and anything richer belongs in the phone's renderer. */
function describeItem(item: ChatItem): string {
  switch (item.kind) {
    case 'user':
      return `\n> ${item.text}\n`;
    case 'assistant_text':
      return `\n${item.text}`;
    case 'thinking':
      return `\n(thinking) ${item.text}\n`;
    case 'tool_use':
      return `\n[${item.name} · ${item.status}]\n`;
    case 'system_note':
      return `\n· ${item.text}\n`;
    case 'limit':
      return `\n· usage limit reached\n`;
    case 'account_switch':
      return `\n· continued on another account\n`;
    case 'turn_result':
      return `\n[turn ${item.isError ? 'failed' : 'done'}${item.durationMs !== undefined ? ` in ${Math.round(item.durationMs / 100) / 10}s` : ''}]\n`;
    default:
      return '';
  }
}

function messageOf(e: unknown): string {
  if (isRemoteError(e)) return `${e.code}: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// State on disk
// ---------------------------------------------------------------------------------------------------------------------------------

export function defaultStateFile(): string {
  return path.join(os.tmpdir(), 'muxcode-remote-probe.json');
}

export function readProbeState(file: string): ProbeState | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  if (typeof s.sk !== 'string' || typeof s.macStatic !== 'string' || typeof s.host !== 'string' || typeof s.port !== 'number') return undefined;
  return { version: 1, sk: s.sk, macStatic: s.macStatic, host: s.host, port: s.port, deviceId: typeof s.deviceId === 'string' ? s.deviceId : 'probe' };
}

/** 0600, because this file holds the probe's private key. It is still a scratch file and not a secure store — see the header. */
export function writeProbeState(file: string, state: ProbeState): void {
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

export function keyPairFromSecret(sk: string): NoiseKeyPair | undefined {
  const secretKey = fromBase64Url(sk);
  if (!secretKey || secretKey.length !== 32) return undefined;
  return generateKeyPair(() => secretKey);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------------------------------------------------------------

interface Args {
  command: 'pair' | 'connect';
  url?: string;
  address?: string;
  session?: string;
  send?: string;
  state: string;
  follow: boolean;
  quiet: boolean;
}

export function parseArgs(argv: readonly string[]): Args {
  const rest = [...argv];
  const command = rest.shift();
  if (command !== 'pair' && command !== 'connect') {
    throw new Error('usage: remote-probe.ts pair "muxcode://pair?…" | remote-probe.ts connect [host:port]');
  }
  const out: Args = { command, state: defaultStateFile(), follow: true, quiet: false };
  while (rest.length > 0) {
    const arg = rest.shift()!;
    if (arg === '--session') out.session = rest.shift();
    else if (arg === '--send') out.send = rest.shift();
    else if (arg === '--state') out.state = rest.shift() ?? out.state;
    else if (arg === '--no-follow') out.follow = false;
    else if (arg === '--quiet') out.quiet = true;
    else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else if (command === 'pair') out.url = arg;
    else out.address = arg;
  }
  return out;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  const log = (line: string): void => console.log(line);
  const note = (line: string): void => {
    if (!args.quiet) console.log(line);
  };

  let probe: RemoteProbe;
  let state: ProbeState;

  if (args.command === 'pair') {
    const text = args.url ?? (await readStdin());
    const parsed = parsePairingInvite(text);
    if (!parsed.ok) {
      console.error(`that is not a MuxCode pairing URL (${parsed.problem}). Open Settings › Remote on the Mac and press Pair a device.`);
      return 2;
    }
    const invite = parsed.invite;
    note(`· connecting to ${invite.host}:${invite.port}`);
    probe = await RemoteProbe.open({ host: invite.host, port: invite.port, print: note });
    const { sas, macStatic } = await probe.pair(invite);
    log('');
    log(`    Type these six digits on your Mac:   ${sas.slice(0, 3)} ${sas.slice(3)}`);
    log('');
    log('    They must match the ones the Mac is asking for. If the Mac shows a different device, or different digits,');
    log('    someone else on this network scanned the code: reject it there (docs/REMOTE.md §4.2).');
    log('');
    state = { version: 1, sk: toBase64Url(probe.staticKeyPair.secretKey), macStatic: toBase64Url(macStatic), host: invite.host, port: invite.port, deviceId: `probe-${randomUUID().slice(0, 8)}` };
  } else {
    const stored = readProbeState(args.state);
    if (!stored) {
      console.error(`no paired state in ${args.state}. Run \`pair\` first.`);
      return 2;
    }
    const keyPair = keyPairFromSecret(stored.sk);
    const macStatic = fromBase64Url(stored.macStatic);
    if (!keyPair || !macStatic) {
      console.error(`the state in ${args.state} is not usable. Pair again.`);
      return 2;
    }
    const where = args.address ? parseHostPort(args.address) : { host: stored.host, port: stored.port };
    if (!where) {
      console.error(`"${args.address}" is not a host:port.`);
      return 2;
    }
    note(`· connecting to ${where.host}:${where.port}`);
    probe = await RemoteProbe.open({ host: where.host, port: where.port, staticKeyPair: keyPair, print: note });
    await probe.reconnect({ macStatic, deviceId: stored.deviceId });
    state = { ...stored, host: where.host, port: where.port };
  }

  const stop = (): void => probe.close();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  const welcome = await probe.hello();
  writeProbeState(args.state, state);
  note(`· welcome from MuxCode ${welcome.appVersion} (protocol v${welcome.v}); capabilities ${describeCaps(welcome.caps)}`);
  note(`· connect ${probe.timings.connectMs} ms · handshake ${probe.timings.handshakeMs} ms · welcome ${probe.timings.welcomeMs} ms`);

  // The cold sync of §2.5: calls that all already exist, pipelined, and then the focused conversation.
  const syncStarted = Date.now();
  const [info, summaries] = await Promise.all([probe.api.app.getInfo(), probe.api.projects.summaries()]);
  const chosen = args.session ?? summaries[0]?.conversation.id;
  note(`· ${info.name} ${info.version} · ${summaries.length} session${summaries.length === 1 ? '' : 's'} · cold sync ${Date.now() - syncStarted} ms`);
  for (const s of summaries.slice(0, 10)) log(`    ${s.conversation.id === chosen ? '*' : ' '} ${s.conversation.id}  ${s.conversation.title}`);

  if (!chosen) {
    log('· this Mac has no sessions to watch. Start one on the Mac, or pass --session.');
    probe.close();
    return 0;
  }

  const opened = await probe.api.conversations.open(chosen, { limit: 60 });
  probe.seed(chosen, { items: opened.items, earlier: opened.earlier });
  probe.follow(chosen);
  probe.subscribe({ focus: chosen });
  log('');
  log(`—— ${opened.conversation.title} ————————————————————————————————`);
  for (const item of opened.items) process.stdout.write(describeItem(item));
  log('');

  const before = probe.stats;
  if (args.send !== undefined) {
    probe.markSent();
    await probe.api.conversations.send(chosen, args.send);
  }

  if (!args.follow) {
    probe.close();
  } else {
    note('· streaming. Ctrl-C to stop.');
    await probe.whenClosed();
  }
  const closed = probe.closedWith;

  log('');
  log(`—— totals ————————————————————————————————`);
  if (probe.firstStreamedItemMs !== undefined) log(`    first streamed item   ${probe.firstStreamedItemMs} ms after send`);
  log(`    bytes in / out        ${probe.stats.bytesIn - before.bytesIn} / ${probe.stats.bytesOut - before.bytesOut} since the transcript loaded`);
  log(`    frames in / out       ${probe.stats.framesIn} / ${probe.stats.framesOut} on this connection`);
  if (closed) log(`    closed                ${closed.code} — ${closeCodeMessage(closed.code)}`);
  return 0;
}

function describeCaps(caps: Record<string, boolean>): string {
  const on = Object.entries(caps).filter(([, v]) => v).map(([k]) => k);
  return on.length > 0 ? on.join(', ') : 'none (read and prompt)';
}

// Only when run as a script: the integration tests import `RemoteProbe` from here, which is the point — the tool and the tests
// drive the same client, so a rule the probe gets wrong fails a test rather than surprising the owner.
const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry === import.meta.url) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(messageOf(e));
      process.exit(1);
    },
  );
}
