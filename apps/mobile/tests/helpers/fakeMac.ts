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
import { REMOTE_CLOSE, type ClientFrame, type HostFrame } from '@protocol/frames';
import {
  buildPrologue,
  createPairingHandshake,
  createReconnectHandshake,
  equalBytes,
  generateKeyPair,
  type NoiseKeyPair,
} from '@protocol/noise/index';
import { createHostSession, decodeHandshakeEnvelope, type RemoteSession } from '@protocol/session';
import { PROTOCOL_VERSION } from '@protocol/version';

import type { RemoteSocket, SocketFactory, SocketHandlers } from '@mobile/remote/socket';

export const randomBytes = (n: number): Uint8Array => new Uint8Array(nodeRandomBytes(n));

export interface FakeMacOptions {
  /** Refuse to accept the phone's static key on reconnect — an unknown device, or a revoked one: indistinguishable (§4.1). */
  refuseReconnect?: boolean;
  /** Never answer `hello`. What an owner who has not yet typed the six digits looks like. */
  withholdWelcome?: boolean;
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
  /** Every client frame this connection opened, in order. */
  readonly received: ClientFrame[];
  readonly handshake: 'pair' | 'reconnect' | undefined;
  /** The phone's static key as this connection authenticated it. */
  readonly clientStatic: Uint8Array | undefined;
}

export class FakeMac {
  readonly staticKeyPair: NoiseKeyPair = generateKeyPair(randomBytes);
  /** Fresh per pairing attempt, and destroyed with it (§4.1). One attempt is all a test needs. */
  readonly psk: Uint8Array = randomBytes(32);
  readonly connections: FakeMacConnection[] = [];
  /** Static keys this Mac's registry knows. Pairing adds one; `refuseReconnect` ignores the list. */
  readonly known: Uint8Array[] = [];

  constructor(private readonly options: FakeMacOptions = {}) {}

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

  /** The `SocketFactory` to hand the phone. Every call is a new connection to this Mac. */
  factory(): SocketFactory {
    return (_url, handlers) => this.accept(handlers);
  }

  private accept(handlers: SocketHandlers): RemoteSocket {
    const o = this.options;
    let closed = false;
    const toPhone = (bytes: Uint8Array): void => {
      if (closed) return;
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
      } catch {
        shut(REMOTE_CLOSE.UNAUTHORISED);
        return;
      }
      const transport = hs.split();
      channel = RecordChannel.fromHandshake(transport);
      session.established(channel);
    };

    return {
      send: (bytes) => {
        if (closed) return;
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
