// Two in-memory endpoints: a Mac and a phone, wired together with no socket in between.
//
// It is the whole connection — the connection-id prelude, the mode byte, one of the two Noise handshakes, the split into a record
// channel, and both `RemoteSession`s opened — so a test can say `connect({ psk })` and then assert on what the link does. Nothing
// here is test-only cleverness: it is exactly the sequence `apps/desktop/src/main/remote/server.ts` and the headless probe run,
// which is the point of having it (docs/REMOTE.md §4.1, §5.1).

import { RecordChannel, deriveSas } from '@protocol/crypto';
import type { ClientFrame, HostFrame } from '@protocol/frames';
import {
  HandshakeState,
  buildPrologue,
  createPairingHandshake,
  createReconnectHandshake,
  utf8Encode,
  type NoiseKeyPair,
} from '@protocol/noise/index';
import {
  RemoteSession,
  createClientSession,
  createHostSession,
  decodeHandshakeEnvelope,
  encodeHandshakeEnvelope,
  type HandshakeMode,
} from '@protocol/session';
import { PROTOCOL_VERSION } from '@protocol/version';
import { counterRandom } from './bytes';
import type { FakeClock } from './clock';

export interface ConnectOptions {
  clock: FakeClock;
  macStatic: NoiseKeyPair;
  phoneStatic: NoiseKeyPair;
  /** The psk from the QR. Present means pairing (XXpsk0); absent means reconnect (IK). */
  psk?: Uint8Array;
  /** The psk the Mac opened the window with, when it is not the one the phone is using: a scanner that guessed. */
  macPsk?: Uint8Array;
  /** What the phone pinned. Defaults to the Mac's real static key, which is what a correct pairing leaves it holding. */
  pinned?: Uint8Array;
  /** The Mac's registry check on reconnect. Unknown and revoked both return false, and must be indistinguishable. */
  known?: (staticKey: Uint8Array) => boolean;
  /** Make the phone build its prologue from a different connection id: an attacker substituting the Mac's first write. */
  spliceConnectionId?: string;
  /** Feed the Mac a handshake message captured from another connection. */
  replayFirstMessage?: Uint8Array;
  seed?: number;
}

export interface Connection {
  mode: HandshakeMode;
  mac: RemoteSession<HostFrame, ClientFrame>;
  phone: RemoteSession<ClientFrame, HostFrame>;
  connectionId: string;
  /** The six digits the phone shows and the owner types at the Mac. Both sides derive it; a mismatch is a failed test, not a UI bug. */
  sas: string;
  macSas: string;
  /** The phone's static key as the Mac learned it. Null on reconnect, where the Mac knew it already. */
  phoneStaticAtMac: Uint8Array | null;
  /** The phone's first Noise message, envelope and all, so a test can replay it into a fresh connection. */
  firstMessage: Uint8Array;
}

/** The payload IK's message 1 carries. Never a secret: IK's first payload has only weak forward secrecy (docs/REMOTE.md §4.1). */
export function helloPayload(deviceId = 'dev-1'): Uint8Array {
  return utf8Encode(JSON.stringify({ v: PROTOCOL_VERSION, deviceId, appVersion: '1.0.0 (1)' }));
}

export function connect(o: ConnectOptions): Connection {
  const { clock } = o;
  const seed = o.seed ?? 11;
  const mode: HandshakeMode = o.psk ? 'pair' : 'reconnect';
  const pinned = o.pinned ?? o.macStatic.publicKey;

  const mac = createHostSession({ now: () => clock.now, randomBytes: counterRandom(seed) });
  const phone = createClientSession({ now: () => clock.now });

  // The Mac writes the connection id first; the phone echoes it into its prologue. Unauthenticated by construction — substituting
  // one only produces a handshake that fails, which is what `spliceConnectionId` proves.
  const prelude = mac.openPrelude();
  const seenByPhone = phone.acceptPrelude(prelude.bytes);
  const macPrologue = buildPrologue(prelude.connectionId);
  const phonePrologue = buildPrologue(o.spliceConnectionId ?? seenByPhone);

  let initiator: HandshakeState;
  let responder: HandshakeState;
  if (o.psk) {
    initiator = createPairingHandshake({
      role: 'initiator', randomBytes: counterRandom(seed + 31), prologue: phonePrologue,
      staticKeyPair: o.phoneStatic, psk: o.psk, expectRemoteStatic: pinned,
    });
    responder = createPairingHandshake({
      role: 'responder', randomBytes: counterRandom(seed + 61), prologue: macPrologue,
      staticKeyPair: o.macStatic, psk: o.macPsk ?? o.psk,
    });
  } else {
    initiator = createReconnectHandshake({
      role: 'initiator', randomBytes: counterRandom(seed + 31), prologue: phonePrologue,
      staticKeyPair: o.phoneStatic, remoteStatic: pinned,
    });
    responder = createReconnectHandshake({
      role: 'responder', randomBytes: counterRandom(seed + 61), prologue: macPrologue,
      staticKeyPair: o.macStatic, ...(o.known ? { onRemoteStatic: o.known } : {}),
    });
  }

  const messages = o.psk ? 3 : 2;
  let firstMessage: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < messages; i++) {
    const from = i % 2 === 0 ? initiator : responder;
    const to = i % 2 === 0 ? responder : initiator;
    let message: Uint8Array = from.writeMessage(i === 0 ? helloPayload() : undefined);
    if (i === 0) {
      // Message 0 is the only one that carries the mode byte, and it is the only thing the listener parses before authentication.
      firstMessage = encodeHandshakeEnvelope(mode, message);
      const envelope = decodeHandshakeEnvelope(o.replayFirstMessage ?? firstMessage);
      if (!envelope || envelope.mode !== mode) throw new Error('the listener refused the handshake envelope');
      message = envelope.message;
    }
    to.readMessage(message);
  }

  const phoneTransport = initiator.split();
  const macTransport = responder.split();
  phone.established(RecordChannel.fromHandshake(phoneTransport));
  mac.established(RecordChannel.fromHandshake(macTransport));

  return {
    mode,
    mac,
    phone,
    connectionId: prelude.connectionId,
    sas: deriveSas(phoneTransport.handshakeHash),
    macSas: deriveSas(macTransport.handshakeHash),
    phoneStaticAtMac: o.psk ? macTransport.remoteStatic : null,
    firstMessage,
  };
}
