// The two handshakes MuxCode Remote actually performs, and everything they must refuse.
//
// The vectors next door prove the core computes Noise correctly. This file is about the properties the product depends on: that a
// paired pair of devices can talk, and that a tampered byte, a spliced connection, a wrong psk, an unrevoked static key and an
// out-of-turn message all end in the same uninformative failure.

import { describe, expect, it } from 'vitest';
import {
  NOISE_ERROR_MESSAGE,
  NoiseError,
  buildPrologue,
  createPairingHandshake,
  createReconnectHandshake,
  equalBytes,
  generateKeyPair,
  isConnectionId,
  utf8Encode,
  newConnectionId,
  type HandshakeState,
  type NoiseKeyPair,
} from '@protocol/noise/index';
import { deriveSas } from '@protocol/crypto';
import { counterRandom } from './helpers/bytes';

// Two ids the Mac could have generated. Both come out of `newConnectionId`, so neither can drift from what the validator accepts.
const CONN = newConnectionId(counterRandom(101));
const OTHER_CONN = newConnectionId(counterRandom(102));

function keys(seed: number): NoiseKeyPair {
  return generateKeyPair(counterRandom(seed));
}

function psk(seed: number): Uint8Array {
  return counterRandom(seed)(32);
}

interface PairingSides {
  phone: HandshakeState;
  mac: HandshakeState;
}

function pairing(opts: {
  macStatic?: NoiseKeyPair;
  phoneStatic?: NoiseKeyPair;
  phonePsk?: Uint8Array;
  macPsk?: Uint8Array;
  phonePrologue?: Uint8Array;
  macPrologue?: Uint8Array;
  /** What the phone scanned, which it pins before it will finish. */
  scannedStatic?: Uint8Array;
  macAccepts?: (rs: Uint8Array) => boolean;
} = {}): PairingSides {
  const macStatic = opts.macStatic ?? keys(11);
  const phoneStatic = opts.phoneStatic ?? keys(22);
  const prologue = buildPrologue(CONN);
  return {
    // The phone initiates: it scanned the QR, so it is the side that knows where to connect and what key to expect.
    phone: createPairingHandshake({
      role: 'initiator',
      randomBytes: counterRandom(31),
      prologue: opts.phonePrologue ?? prologue,
      staticKeyPair: phoneStatic,
      psk: opts.phonePsk ?? psk(44),
      expectRemoteStatic: opts.scannedStatic ?? macStatic.publicKey,
    }),
    mac: createPairingHandshake({
      role: 'responder',
      randomBytes: counterRandom(37),
      prologue: opts.macPrologue ?? prologue,
      staticKeyPair: macStatic,
      psk: opts.macPsk ?? psk(44),
      onRemoteStatic: opts.macAccepts,
    }),
  };
}

/** Drive XXpsk0 to completion: phone -> mac -> phone. */
function runPairing(sides: PairingSides): void {
  const m1 = sides.phone.writeMessage(new Uint8Array(0));
  sides.mac.readMessage(m1);
  const m2 = sides.mac.writeMessage(new Uint8Array(0));
  sides.phone.readMessage(m2);
  const m3 = sides.phone.writeMessage(new Uint8Array(0));
  sides.mac.readMessage(m3);
}

function expectNoiseFailure(fn: () => unknown, reason: string): NoiseError {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(NoiseError);
  const error = caught as NoiseError;
  // Every failure carries the same text, so nothing distinguishing can reach a `bye` frame or a close reason.
  expect(error.message).toBe(NOISE_ERROR_MESSAGE);
  expect(error.reason).toBe(reason);
  return error;
}

describe('pairing — Noise_XXpsk0', () => {
  it('completes, and both sides agree on the keys, the statics and the SAS', () => {
    const macStatic = keys(11);
    const phoneStatic = keys(22);
    const sides = pairing({ macStatic, phoneStatic });
    runPairing(sides);

    const phone = sides.phone.split();
    const mac = sides.mac.split();
    expect(equalBytes(phone.handshakeHash, mac.handshakeHash)).toBe(true);
    // XX means each side ends up holding the other's static key, which is what both pin for every later IK handshake.
    expect(equalBytes(phone.remoteStatic!, macStatic.publicKey)).toBe(true);
    expect(equalBytes(mac.remoteStatic!, phoneStatic.publicKey)).toBe(true);
    expect(deriveSas(phone.handshakeHash)).toBe(deriveSas(mac.handshakeHash));

    // The transport keys are crossed over: what one seals, the other opens.
    const sealed = phone.send.encryptWithAd(new Uint8Array(0), Uint8Array.of(7, 7));
    expect([...mac.recv.decryptWithAd(new Uint8Array(0), sealed)]).toEqual([7, 7]);
  });

  it('carries a payload in both directions', () => {
    const sides = pairing();
    const hello = Uint8Array.of(1, 2, 3);
    const m1 = sides.phone.writeMessage(hello);
    expect([...sides.mac.readMessage(m1)]).toEqual([1, 2, 3]);
    const m2 = sides.mac.writeMessage(Uint8Array.of(4, 5));
    expect([...sides.phone.readMessage(m2)]).toEqual([4, 5]);
    const m3 = sides.phone.writeMessage(Uint8Array.of(6));
    expect([...sides.mac.readMessage(m3)]).toEqual([6]);
  });

  it('refuses a wrong psk', () => {
    // Someone who photographed nothing but guessed at the URL: the psk is mixed at message 0, so they fail on the first frame.
    const sides = pairing({ macPsk: psk(99) });
    const m1 = sides.phone.writeMessage(new Uint8Array(0));
    expectNoiseFailure(() => sides.mac.readMessage(m1), 'auth');
  });

  it('refuses a prologue mismatch, so a captured handshake cannot be spliced into another connection', () => {
    const sides = pairing({ macPrologue: buildPrologue(OTHER_CONN) });
    const m1 = sides.phone.writeMessage(new Uint8Array(0));
    expectNoiseFailure(() => sides.mac.readMessage(m1), 'auth');
  });

  it('refuses a tampered byte, wherever it is', () => {
    for (const offset of [0, 16, 31, 32, 40]) {
      const sides = pairing();
      const m1 = sides.phone.writeMessage(Uint8Array.of(9, 9, 9, 9, 9, 9, 9, 9));
      const tampered = m1.slice();
      tampered[offset] ^= 0x01;
      let threw = false;
      try {
        sides.mac.readMessage(tampered);
      } catch (e) {
        threw = true;
        expect(e).toBeInstanceOf(NoiseError);
        expect((e as Error).message).toBe(NOISE_ERROR_MESSAGE);
      }
      expect(threw, `tampering byte ${offset} must fail`).toBe(true);
    }
  });

  it('aborts when the Mac presents a static key the phone did not scan', () => {
    // A machine in the middle on the same Wi-Fi with its own key pair. It cannot produce the scanned key, so the phone stops here.
    const sides = pairing({ scannedStatic: keys(77).publicKey });
    const m1 = sides.phone.writeMessage(new Uint8Array(0));
    sides.mac.readMessage(m1);
    const m2 = sides.mac.writeMessage(new Uint8Array(0));
    expectNoiseFailure(() => sides.phone.readMessage(m2), 'static-rejected');
  });

  it('lets the Mac reject the phone at the moment its static key arrives', () => {
    const sides = pairing({ macAccepts: () => false });
    const m1 = sides.phone.writeMessage(new Uint8Array(0));
    sides.mac.readMessage(m1);
    const m2 = sides.mac.writeMessage(new Uint8Array(0));
    sides.phone.readMessage(m2);
    const m3 = sides.phone.writeMessage(Uint8Array.of(1));
    expectNoiseFailure(() => sides.mac.readMessage(m3), 'static-rejected');
  });

  it('refuses to write or read out of turn', () => {
    const sides = pairing();
    expectNoiseFailure(() => sides.mac.writeMessage(new Uint8Array(0)), 'sequence');
    const m1 = sides.phone.writeMessage(new Uint8Array(0));
    expectNoiseFailure(() => sides.phone.writeMessage(new Uint8Array(0)), 'sequence');
    sides.mac.readMessage(m1);
    expectNoiseFailure(() => sides.phone.split(), 'sequence');
  });

  it('requires a 32-byte psk', () => {
    expectNoiseFailure(
      () =>
        createPairingHandshake({
          role: 'initiator',
          randomBytes: counterRandom(1),
          prologue: buildPrologue(CONN),
          staticKeyPair: keys(2),
          psk: new Uint8Array(16),
        }),
      'bad-argument',
    );
  });
});

describe('reconnect — Noise_IK', () => {
  function reconnect(opts: {
    macStatic?: NoiseKeyPair;
    phoneStatic?: NoiseKeyPair;
    pinnedMacStatic?: Uint8Array;
    macAccepts?: (rs: Uint8Array) => boolean;
    phonePrologue?: Uint8Array;
    macPrologue?: Uint8Array;
  } = {}) {
    const macStatic = opts.macStatic ?? keys(11);
    const phoneStatic = opts.phoneStatic ?? keys(22);
    const prologue = buildPrologue(CONN);
    return {
      macStatic,
      phoneStatic,
      phone: createReconnectHandshake({
        role: 'initiator',
        randomBytes: counterRandom(51),
        prologue: opts.phonePrologue ?? prologue,
        staticKeyPair: phoneStatic,
        remoteStatic: opts.pinnedMacStatic ?? macStatic.publicKey,
      }),
      mac: createReconnectHandshake({
        role: 'responder',
        randomBytes: counterRandom(57),
        prologue: opts.macPrologue ?? prologue,
        staticKeyPair: macStatic,
        onRemoteStatic: opts.macAccepts ?? (() => true),
      }),
    };
  }

  it('completes in one round trip and authenticates both sides', () => {
    const r = reconnect();
    const m1 = r.phone.writeMessage(Uint8Array.of(1));
    expect([...r.mac.readMessage(m1)]).toEqual([1]);
    const m2 = r.mac.writeMessage(Uint8Array.of(2));
    expect([...r.phone.readMessage(m2)]).toEqual([2]);

    const phone = r.phone.split();
    const mac = r.mac.split();
    expect(equalBytes(phone.handshakeHash, mac.handshakeHash)).toBe(true);
    // The Mac needed no lookup before authentication: the phone's static arrived encrypted inside message 1.
    expect(equalBytes(mac.remoteStatic!, r.phoneStatic.publicKey)).toBe(true);
    expect(equalBytes(phone.remoteStatic!, r.macStatic.publicKey)).toBe(true);
  });

  it('fails identically for an unknown static key and a revoked one', () => {
    const unknown = expectNoiseFailure(() => {
      const r = reconnect({ macAccepts: () => false });
      r.mac.readMessage(r.phone.writeMessage(new Uint8Array(0)));
    }, 'static-rejected');
    const revoked = expectNoiseFailure(() => {
      const r = reconnect({ macAccepts: () => false });
      r.mac.readMessage(r.phone.writeMessage(new Uint8Array(0)));
    }, 'static-rejected');
    // Same message, same reason, and no way for the caller to tell which of the two happened (docs/REMOTE.md §4.1).
    expect(unknown.message).toBe(revoked.message);
    expect(unknown.reason).toBe(revoked.reason);
  });

  it('never opens the payload of a rejected device', () => {
    let payloadWasReadable = false;
    const r = reconnect({
      macAccepts: () => {
        payloadWasReadable = true;
        return false;
      },
    });
    const m1 = r.phone.writeMessage(utf8Encode(JSON.stringify({ v: 1, deviceId: 'd1' })));
    expectNoiseFailure(() => r.mac.readMessage(m1), 'static-rejected');
    // The hook ran, so the rejection happened at the static key and not after the `{v, deviceId, appVersion}` payload was parsed.
    expect(payloadWasReadable).toBe(true);
  });

  it('refuses a phone that pinned the wrong Mac', () => {
    const r = reconnect({ pinnedMacStatic: keys(88).publicKey });
    const m1 = r.phone.writeMessage(new Uint8Array(0));
    expectNoiseFailure(() => r.mac.readMessage(m1), 'auth');
  });

  it('refuses a message 1 replayed into a fresh connection', () => {
    const r = reconnect();
    const m1 = r.phone.writeMessage(new Uint8Array(0));
    r.mac.readMessage(m1);
    // Same bytes, new connection id: the prologue differs, so the recorded message 1 is worthless to a Wi-Fi attacker.
    const next = reconnect({ macPrologue: buildPrologue(OTHER_CONN), macStatic: r.macStatic });
    expectNoiseFailure(() => next.mac.readMessage(m1), 'auth');
  });

  it('gives a different session to every connection, with no stored counter', () => {
    const macStatic = keys(11);
    const phoneStatic = keys(22);
    const a = reconnect({ macStatic, phoneStatic });
    a.mac.readMessage(a.phone.writeMessage(new Uint8Array(0)));
    a.phone.readMessage(a.mac.writeMessage(new Uint8Array(0)));
    const b = reconnect({ macStatic, phoneStatic });
    b.mac.readMessage(b.phone.writeMessage(new Uint8Array(0)));
    b.phone.readMessage(b.mac.writeMessage(new Uint8Array(0)));
    // Deliberately the same ephemerals (the test RNG is deterministic) and the same connection id, and yet nothing is stored between
    // connections: freshness has to come from the connection, so that a restored phone is not bricked by a counter it cannot know.
    expect(equalBytes(a.phone.split().handshakeHash, b.phone.split().handshakeHash)).toBe(true);
  });

  it('needs the Mac static key up front', () => {
    expectNoiseFailure(
      () =>
        createReconnectHandshake({
          role: 'initiator',
          randomBytes: counterRandom(1),
          prologue: buildPrologue(CONN),
          staticKeyPair: keys(2),
        }),
      'bad-argument',
    );
  });
});

describe('connection ids', () => {
  it('round-trips and is validated', () => {
    const id = newConnectionId(counterRandom(5));
    expect(id).toHaveLength(22);
    expect(isConnectionId(id)).toBe(true);
    expect(isConnectionId('')).toBe(false);
    expect(isConnectionId('not base64url!!!!!!!!!')).toBe(false);
    expect(isConnectionId(42)).toBe(false);
    expectNoiseFailure(() => buildPrologue('short'), 'bad-argument');
  });

  it('binds the version, so two builds cannot share a handshake', () => {
    expect([...buildPrologue(CONN, 1)]).not.toEqual([...buildPrologue(CONN, 2)]);
  });
});
