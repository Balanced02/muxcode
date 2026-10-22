// A Mac, for the tests: the host half of the wire, built out of `@protocol` rather than out of assumptions about it.
//
// It exists because the connection half of the phone is almost entirely *protocol* — the prelude, the mode byte, XXpsk0, IK, the
// record layer, `hello`/`welcome`, acks and the heartbeat — and none of that is provable with a mock socket that echoes bytes. So
// this runs the real responder handshakes and the real `RemoteSession`, in memory, and a phone that gets any of it wrong fails
// here rather than on a device.
//
// It is **not** a substitute for `apps/desktop/tests/integration/remote`, which drives the actual `RemoteService` over an actual
// socket. It is the phone's side of the same contract, so that a change to either can only break one of the two at a time.

import { randomBytes as nodeRandomBytes } from 'node:crypto';

import { RecordChannel, encodePairingInvite, type PairingInvite } from '@protocol/crypto';
import { REMOTE_CLOSE, type ByeReason, type ClientFrame, type HostFrame } from '@protocol/frames';
import {
  buildPrologue,
  createPairingHandshake,
  createReconnectHandshake,
  equalBytes,
  generateKeyPair,
  type NoiseKeyPair,
} from '@protocol/noise/index';
import { closeCodeForBye, closeCodeForHandshakeFailure, createHostSession, decodeHandshakeEnvelope, type RemoteSession } from '@protocol/session';
import { PROTOCOL_VERSION } from '@protocol/version';

import type { RemoteSocket, SocketFactory, SocketHandlers } from '@mobile/remote/socket';

export const randomBytes = (n: number): Uint8Array => new Uint8Array(nodeRandomBytes(n));

/** The address every Mac listens at unless a test moves it: the one `invite()` puts in the QR. */
export const DEFAULT_ADDRESS = { host: '192.168.1.24', port: 7845 };

export interface FakeMacOptions {
  /**
   * Where this Mac answers. A connect anywhere else fails the way a refused TCP connect does, which is what makes "the Mac has moved"
   * mean something: a fake that answered at every address would pass a test of the phone dialling the wrong one.
   */
  listensAt?: { host: string; port: number }[];
  /**
   * Close every handshake with this code, having read nothing: what a stranger that announced itself as this Mac does. 4403 is the
   * one that matters, because it is the one close that makes the phone wipe its key, and it needs no key to send.
   */
  closeHandshakeWith?: number;
  /** Refuse to accept the phone's static key on reconnect — an unknown device, or a revoked one: indistinguishable (§4.1). */
  refuseReconnect?: boolean;
  /** Never answer `hello`. What an owner who has not yet typed the six digits looks like. */
  withholdWelcome?: boolean;
  /**
   * Be a second listener for another Mac: the same static key and the same registry of paired phones. What a transparent relay looks
   * like to the phone — it passes the handshake and `welcome` because the real Mac behind it would — and what the same Mac on its
   * second interface looks like. Behaviour (where it listens, what it refuses) stays its own.
   */
  like?: FakeMac;
  /** Refuse the connect entirely: no Mac at this address. */
  refuseConnect?: boolean;
  caps?: Record<string, boolean>;
  capsUntil?: number;
  appVersion?: string;
  /**
   * What a `req` gets back. Returning undefined refuses the channel the way the policy table does, which is also what a phone
   * calling something it should not would see.
   */
  onRequest?: (ch: string, args: unknown[]) => unknown;
}

export interface FakeMacConnection {
  /** Seal and send one host frame. Only valid once the handshake has finished. */
  send(frame: HostFrame): void;
  /** Close with one of the Mac's own codes. */
  close(code: number): void;
  /**
   * How the real Mac ends a live session (`RemoteSession.bye`): a sealed `bye` with this reason, then the socket closes with the code
   * that goes with it — 4403 for `revoked`, 4400 for the rest.
   */
  bye(reason: ByeReason): void;
  /** Whether this socket is closed, by either side. */
  readonly closed: boolean;
  /**
   * The link goes half-open: nothing more reaches the phone and nothing it sends is answered, and neither side is told. What a
   * socket opened on the old Wi-Fi looks like on the new one.
   */
  mute(): void;
  /** Every client frame this connection opened, in order. */
  readonly received: ClientFrame[];
  readonly handshake: 'pair' | 'reconnect' | undefined;
  /** The phone's static key as this connection authenticated it. */
  readonly clientStatic: Uint8Array | undefined;
}

export class FakeMac {
  readonly staticKeyPair: NoiseKeyPair;
  /** Fresh per pairing attempt, and destroyed with it (§4.1). One attempt is all a test needs. */
  readonly psk: Uint8Array = randomBytes(32);
  readonly connections: FakeMacConnection[] = [];
  private listening: Set<string>;
  private readonly alone = fakeNetwork(this);
  /** Static keys this Mac's registry knows. Pairing adds one; `refuseReconnect` ignores the list. */
  readonly known: Uint8Array[];

  private readonly options: FakeMacOptions;

  constructor(options: FakeMacOptions = {}) {
    this.options = { ...options };
    this.staticKeyPair = options.like?.staticKeyPair ?? generateKeyPair(randomBytes);
    this.known = options.like?.known ?? [];
    this.listening = new Set((options.listensAt ?? [DEFAULT_ADDRESS]).map((a) => `${a.host}:${a.port}`));
  }

  /** Every `host:port` a phone dialled through `factory()`, answered or not, in order. */
  get dialed(): string[] {
    return this.alone.dialed;
  }

  /** From now on, `hello` is (or is no longer) left unanswered: a Mac that took the handshake and then went quiet. */
  withholdWelcome(on: boolean): void {
    this.options.withholdWelcome = on;
  }

  /** From now on, a reconnect is (or is no longer) refused with 4403 before any sealed frame: an unknown key, a revoked one, or a relay's say-so. */
  refuseReconnects(on: boolean): void {
    this.options.refuseReconnect = on;
  }

  /** The Mac moves: it stops answering where it was and answers here instead. The pinned key goes with it. */
  moveTo(host: string, port: number): void {
    this.listening = new Set([`${host}:${port}`]);
  }

  /** The Mac also answers here, as one with two interfaces does. */
  listenAlso(host: string, port: number): void {
    this.listening.add(`${host}:${port}`);
  }

  isListeningAt(host: string, port: number): boolean {
    return this.listening.has(`${host}:${port}`);
  }

  get last(): FakeMacConnection | undefined {
    return this.connections[this.connections.length - 1];
  }

  /** What the QR encodes, for a host and port that only this fake answers on. */
  invite(host = '192.168.1.24', port = 7845): PairingInvite {
    return { version: PROTOCOL_VERSION, host, port, staticKey: this.staticKeyPair.publicKey, psk: this.psk };
  }

  inviteUrl(host?: string, port?: number): string {
    return encodePairingInvite(this.invite(host, port));
  }

  /** The `SocketFactory` to hand the phone. A connect to an address this Mac is not listening at is refused. */
  factory(): SocketFactory {
    return this.alone.factory;
  }

  /** @internal Reached through `fakeNetwork`, which has already chosen this Mac for the address. */
  accept(handlers: SocketHandlers): RemoteSocket {
    const o = this.options;
    let closed = false;
    let muted = false;
    const toPhone = (bytes: Uint8Array): void => {
      if (closed || muted) return;
      queueMicrotask(() => {
        if (!closed) handlers.onMessage(bytes);
      });
    };
    const shut = (code: number): void => {
      if (closed) return;
      closed = true;
      queueMicrotask(() => handlers.onClose(code));
    };

    if (o.refuseConnect) {
      // A refused TCP connect: the socket never opens and closes with no code of ours (§9 reads that as "not listening").
      queueMicrotask(() => handlers.onClose(0));
      return { send: () => {}, close: () => {}, open: false };
    }

    const session: RemoteSession<HostFrame, ClientFrame> = createHostSession({ now: Date.now, randomBytes });
    const prelude = session.openPrelude();
    let channel: RecordChannel | undefined;
    let handshake: 'pair' | 'reconnect' | undefined;
    let clientStatic: Uint8Array | undefined;
    let pending: ((message: Uint8Array) => void) | undefined;
    const received: ClientFrame[] = [];

    const connection: FakeMacConnection = {
      send: (frame) => {
        if (!channel || closed) return;
        toPhone(session.send(frame));
      },
      close: (code) => shut(code),
      bye: (reason) => {
        connection.send({ t: 'bye', reason });
        // One microtask later, so the frame is delivered ahead of the close as a real socket would (`toPhone` drops what is still
        // queued once `closed` is set).
        queueMicrotask(() => shut(closeCodeForBye(reason)));
      },
      get closed() {
        return closed;
      },
      mute: () => {
        muted = true;
      },
      received,
      get handshake() {
        return handshake;
      },
      get clientStatic() {
        return clientStatic;
      },
    };
    this.connections.push(connection);

    queueMicrotask(() => {
      handlers.onOpen();
      toPhone(prelude.bytes);
    });

    const onHandshake = (bytes: Uint8Array): void => {
      if (o.closeHandshakeWith !== undefined) {
        shut(o.closeHandshakeWith);
        return;
      }
      const envelope = decodeHandshakeEnvelope(bytes);
      if (!envelope) {
        shut(REMOTE_CLOSE.HANDSHAKE);
        return;
      }
      handshake = envelope.mode;
      const prologue = buildPrologue(prelude.connectionId);
      if (envelope.mode === 'pair') {
        const hs = createPairingHandshake({
          role: 'responder',
          randomBytes,
          prologue,
          staticKeyPair: this.staticKeyPair,
          psk: this.psk,
          onRemoteStatic: (rs) => {
            clientStatic = rs;
            return true;
          },
        });
        try {
          hs.readMessage(envelope.message);
          toPhone(hs.writeMessage());
        } catch {
          shut(REMOTE_CLOSE.HANDSHAKE);
          return;
        }
        // Message 3 arrives raw, exactly as the probe writes it.
        pending = (third) => {
          try {
            hs.readMessage(third);
          } catch {
            shut(REMOTE_CLOSE.HANDSHAKE);
            return;
          }
          const transport = hs.split();
          if (clientStatic) this.known.push(clientStatic);
          channel = RecordChannel.fromHandshake(transport);
          session.established(channel);
          pending = undefined;
        };
        return;
      }

      const hs = createReconnectHandshake({
        role: 'responder',
        randomBytes,
        prologue,
        staticKeyPair: this.staticKeyPair,
        onRemoteStatic: (rs) => {
          clientStatic = rs;
          // Unknown and revoked fail identically, with no distinguishing error (§4.1).
          return !o.refuseReconnect && this.known.some((k) => equalBytes(k, rs));
        },
      });
      try {
        hs.readMessage(envelope.message);
        toPhone(hs.writeMessage());
      } catch (e) {
        // The real Mac's own rule (`closeCodeForHandshakeFailure`): 4403 only when it decrypted the phone's key and does not know
        // it; 4401 for everything else, including a message sealed to a key that is not this Mac's - which is what a different Mac
        // at a stale address makes of the phone's first message.
        shut(closeCodeForHandshakeFailure(e));
        return;
      }
      const transport = hs.split();
      channel = RecordChannel.fromHandshake(transport);
      session.established(channel);
    };

    return {
      send: (bytes) => {
        if (closed || muted) return;
        if (pending) {
          const take = pending;
          pending = undefined;
          take(bytes);
          return;
        }
        if (!channel) {
          onHandshake(bytes);
          return;
        }
        let opened;
        try {
          opened = session.receive(bytes);
        } catch {
          shut(REMOTE_CLOSE.TOO_LARGE);
          return;
        }
        if (opened.reply) toPhone(session.send(opened.reply as HostFrame));
        if (!opened.frame) return;
        received.push(opened.frame);
        if (opened.frame.t === 'req') {
          const answer = (o.onRequest ?? defaultRequest)(opened.frame.ch, opened.frame.a);
          const id = opened.frame.id;
          queueMicrotask(() => {
            if (answer === undefined) connection.send({ t: 'res', id, ok: false, e: { message: 'Not available from a phone.', code: 'REMOTE_DENIED' } });
            else connection.send({ t: 'res', id, ok: true, v: answer });
          });
          return;
        }
        if (opened.frame.t === 'hello' && !o.withholdWelcome) {
          connection.send({
            t: 'welcome',
            v: PROTOCOL_VERSION,
            appVersion: o.appVersion ?? '0.1.0',
            caps: { write: false, shell: false, bypass: false, rules: false, ...o.caps },
            ...(o.capsUntil !== undefined ? { capsUntil: o.capsUntil } : {}),
            policy: { v: PROTOCOL_VERSION, never: {}, caps: {}, guards: {} },
          });
        }
      },
      close: (code) => shut(code ?? 1000),
      get open(): boolean {
        return !closed;
      },
    };
  }
}

/** The one call the phase-4 cold sync makes (docs/REMOTE.md §2.5). Deliberately thin: it is a stand-in, not a desktop. */
function defaultRequest(ch: string): unknown {
  if (ch === 'app:getInfo') return { name: 'MuxCode', version: '0.1.0', platform: 'darwin' };
  return undefined;
}

/** Waits for the microtask queue to drain a few times, which is all the fake's delivery ever needs. */
export async function settle(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** `ws://host:port/` back into its parts, the way the connection built it. */
function dialedAddress(url: string): { host: string; port: number } | undefined {
  const m = /^ws:\/\/(.+):(\d+)\/?$/.exec(url);
  return m ? { host: m[1] as string, port: Number(m[2]) } : undefined;
}

/**
 * Several Macs on one network, and a socket factory that connects each dial to whichever of them listens at that address — or
 * refuses it, as a connect to an address nothing is behind does. `dialed` is every address in the order the phone tried it.
 */
export function fakeNetwork(...macs: FakeMac[]): { factory: SocketFactory; dialed: string[] } {
  const dialed: string[] = [];
  const factory: SocketFactory = (url, handlers) => {
    const at = dialedAddress(url);
    const key = at ? `${at.host}:${at.port}` : url;
    dialed.push(key);
    const answering = at ? macs.find((mac) => mac.isListeningAt(at.host, at.port)) : undefined;
    if (!answering) {
      // A refused TCP connect: the socket never opens and closes with no code of ours (§9 reads that as "not listening").
      queueMicrotask(() => handlers.onClose(0));
      return { send: () => {}, close: () => {}, open: false };
    }
    return answering.accept(handlers);
  };
  return { factory, dialed };
}
