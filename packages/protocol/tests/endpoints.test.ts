// A Mac and a phone, end to end in memory: pair with XXpsk0, reconnect with IK, carry a MuxApi call through the sealed channel,
// and refuse everything docs/REMOTE.md says must not get through.
//
// The pieces are unit-tested elsewhere — the patterns in noise-handshake.test.ts, the framing in record.test.ts, the SAS and the
// invite in pairing.test.ts. What this file checks is that they compose into a connection, because that is where a wrong prologue,
// a missed registry check or a record channel wired back to front would actually show up.

import { describe, expect, it } from 'vitest';
import { createRemoteMux } from '@protocol/client';
import { REMOTE_CLOSE, type ClientFrame, type HostFrame } from '@protocol/frames';
import { encodePairingInvite, parsePairingInvite } from '@protocol/crypto';
import { NoiseError, equalBytes, generateKeyPair, utf8Encode, type NoiseKeyPair } from '@protocol/noise/index';
import { closeCodeForHandshakeFailure, isSessionError } from '@protocol/session';
import { PROTOCOL_VERSION } from '@protocol/version';
import { counterRandom } from './helpers/bytes';
import { fakeClock, type FakeClock } from './helpers/clock';
import { connect, type Connection } from './helpers/endpoints';

const macStatic: NoiseKeyPair = generateKeyPair(counterRandom(101));
const phoneStatic: NoiseKeyPair = generateKeyPair(counterRandom(103));
const otherPhone: NoiseKeyPair = generateKeyPair(counterRandom(107));
const psk = counterRandom(109)(32);

/** Everything a paired device holds afterwards, and nothing else: the phone pins a key, never an address (docs/REMOTE.md §1.1). */
function scanTheQr(): { staticKey: Uint8Array; psk: Uint8Array } {
  const url = encodePairingInvite({
    version: PROTOCOL_VERSION, host: '192.168.1.24', port: 7845, staticKey: macStatic.publicKey, psk,
  });
  const parsed = parsePairingInvite(url);
  if (!parsed.ok) throw new Error(`the QR did not parse: ${parsed.problem}`);
  return { staticKey: parsed.invite.staticKey, psk: parsed.invite.psk };
}

/** The close a sealed record failed with. The reason stays on this machine; only the code crosses the wire. */
function failedToOpen(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return isSessionError(e) ? e.close : e;
  }
  throw new Error('the record opened when it should not have');
}

function closeFor(fn: () => unknown): number {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(NoiseError);
    return closeCodeForHandshakeFailure(e);
  }
  throw new Error('the handshake completed when it should not have');
}

describe('pairing, then reconnecting', () => {
  it('pairs from the scanned QR and shows the owner the same six digits on both screens', () => {
    const clock = fakeClock();
    const scanned = scanTheQr();
    const conn = connect({ clock, macStatic, phoneStatic, psk: scanned.psk, pinned: scanned.staticKey });

    expect(conn.mode).toBe('pair');
    expect(conn.sas).toHaveLength(6);
    expect(conn.sas).toBe(conn.macSas);
    expect(conn.mac.phase).toBe('open');
    expect(conn.phone.phase).toBe('open');
    // XX leaves each side holding the other's static: that is what the Mac writes into its registry and pins for every later IK.
    expect(conn.phoneStaticAtMac && equalBytes(conn.phoneStaticAtMac, phoneStatic.publicKey)).toBe(true);
  });

  it('reconnects with IK in one round trip, on a fresh connection with fresh keys', () => {
    const clock = fakeClock();
    const first = connect({ clock, macStatic, phoneStatic, psk, seed: 11 });
    const second = connect({ clock, macStatic, phoneStatic, seed: 29, known: (k) => equalBytes(k, phoneStatic.publicKey) });

    expect(second.mode).toBe('reconnect');
    expect(second.connectionId).not.toBe(first.connectionId);
    // No stored per-device counter: freshness comes from the ephemerals and the connection id, so a restored phone is not bricked.
    expect(second.sas).toBe(second.macSas);
    expect(second.sas).not.toBe(first.sas);

    const record = second.mac.send({ t: 'pong', n: 1 });
    expect(second.phone.receive(record).frame).toEqual({ t: 'pong', n: 1 });
    // The two connections' keys are unrelated — fresh ephemerals every time — so the first connection cannot open the second's
    // frame, which is the same property that makes a captured transcript useless on the next connection.
    expect(failedToOpen(() => first.phone.receive(record))).toEqual({ code: REMOTE_CLOSE.HANDSHAKE, reason: 'channel' });
  });
});

describe('a call across the link', () => {
  /** The phone's mux over the sealed channel, and a Mac that answers `req` frames from a table. */
  function link(conn: Connection, clock: FakeClock, handlers: Record<string, unknown>) {
    const onTheWire: Uint8Array[] = [];

    function deliver(frame: HostFrame): void {
      const record = conn.mac.send(frame);
      onTheWire.push(record);
      mux.receive(conn.phone.receive(record).frame);
    }

    const mux = createRemoteMux({
      timers: clock.timers,
      send(frame: ClientFrame) {
        const record = conn.phone.send(frame);
        onTheWire.push(record);
        const got = conn.mac.receive(record);
        if (got.reply) deliver(got.reply as HostFrame);
        if (got.frame?.t !== 'req') return;
        const value = handlers[got.frame.ch];
        if (value === undefined) {
          deliver({ t: 'res', id: got.frame.id, ok: false, e: { message: 'No such channel here.', code: 'UNKNOWN_CHANNEL' } });
          return;
        }
        deliver({ t: 'res', id: got.frame.id, ok: true, v: value });
      },
    });
    return { mux, onTheWire };
  }

  it('carries a request and its reply, with nothing recognisable in between', async () => {
    const clock = fakeClock();
    const conn = connect({ clock, macStatic, phoneStatic, psk });
    const { mux, onTheWire } = link(conn, clock, { 'projects:list': [{ id: 'proj-1', name: 'Harbor' }] });

    await expect(mux.api.projects.list()).resolves.toEqual([{ id: 'proj-1', name: 'Harbor' }]);
    expect(mux.inflight).toBe(0);
    expect(onTheWire.length).toBe(2);

    // The project name and the channel are both in the plaintext, so if either appears in a record the channel is not sealing.
    for (const needle of ['Harbor', 'projects:list']) {
      const bytes = utf8Encode(needle);
      for (const record of onTheWire) expect(indexOfBytes(record, bytes)).toBe(-1);
    }
  });

  it('turns the Mac\'s refusal into a RemoteError the phone can branch on', async () => {
    const clock = fakeClock();
    const conn = connect({ clock, macStatic, phoneStatic, psk });
    const { mux } = link(conn, clock, {});
    await expect(mux.api.accounts.list()).rejects.toMatchObject({ code: 'UNKNOWN_CHANNEL' });
  });

  it('answers the phone\'s heartbeat inside the sealed channel', () => {
    const clock = fakeClock();
    const conn = connect({ clock, macStatic, phoneStatic, psk });
    const { mux } = link(conn, clock, {});
    void mux;
    const answer = conn.mac.receive(conn.phone.send({ t: 'ping', n: 7 }));
    expect(answer.reply).toEqual({ t: 'pong', n: 7 });
    expect(conn.phone.receive(conn.mac.send(answer.reply as HostFrame)).frame).toEqual({ t: 'pong', n: 7 });
  });
});

describe('what never gets through', () => {
  it('refuses a psk that did not come from this QR', () => {
    const clock = fakeClock();
    // The Mac's window is open with `psk`; this caller guessed. Message 0's payload is sealed under the psk, so it fails there.
    expect(closeFor(() => connect({ clock, macStatic, phoneStatic, psk: counterRandom(200)(32), macPsk: psk })))
      .toBe(REMOTE_CLOSE.HANDSHAKE);
  });

  it('aborts when the Mac is not the one the phone scanned, which is what makes the address untrusted', () => {
    const clock = fakeClock();
    const impostor = generateKeyPair(counterRandom(151));
    // The attacker is on the same Wi-Fi with the photographed QR, answering on the Mac's address with its own key. This one is the
    // *phone* refusing: it reports that this is not its Mac and sends no payload, rather than closing with a code of ours.
    let caught: unknown;
    try {
      connect({ clock, macStatic: impostor, phoneStatic, psk, pinned: macStatic.publicKey });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NoiseError);
    expect((caught as NoiseError).reason).toBe('static-rejected');
  });

  it('fails identically for an unknown static key and a revoked one', () => {
    const clock = fakeClock();
    const registry = (k: Uint8Array) => equalBytes(k, phoneStatic.publicKey);
    const unknown = closeFor(() => connect({ clock, macStatic, phoneStatic: otherPhone, known: registry }));
    const revoked = closeFor(() => connect({ clock, macStatic, phoneStatic, known: () => false }));
    expect(unknown).toBe(REMOTE_CLOSE.UNAUTHORISED);
    expect(revoked).toBe(unknown);
  });

  it('refuses a phone that pinned the wrong Mac on reconnect', () => {
    const clock = fakeClock();
    const impostor = generateKeyPair(counterRandom(163));
    expect(closeFor(() => connect({ clock, macStatic, phoneStatic, pinned: impostor.publicKey, known: () => true })))
      .toBe(REMOTE_CLOSE.HANDSHAKE);
  });

  it('refuses a connection id that was substituted on the way', () => {
    const clock = fakeClock();
    // A Wi-Fi attacker can rewrite the Mac's first write; all it achieves is a handshake that fails, which is the whole value of
    // binding the prologue to the connection (docs/REMOTE.md §4.1).
    const spliced = connect({ clock, macStatic, phoneStatic, psk, seed: 41 }).connectionId;
    expect(closeFor(() => connect({ clock, macStatic, phoneStatic, psk, seed: 43, spliceConnectionId: spliced })))
      .toBe(REMOTE_CLOSE.HANDSHAKE);
  });

  it('refuses a first message captured on one connection and replayed onto another', () => {
    const clock = fakeClock();
    const registry = () => true;
    const captured = connect({ clock, macStatic, phoneStatic, seed: 53, known: registry }).firstMessage;
    expect(closeFor(() => connect({ clock, macStatic, phoneStatic, seed: 59, known: registry, replayFirstMessage: captured })))
      .toBe(REMOTE_CLOSE.HANDSHAKE);
  });

  it('tears the connection down on a tampered byte, with no detail on the wire', () => {
    const clock = fakeClock();
    const conn = connect({ clock, macStatic, phoneStatic, psk });
    const record = conn.mac.send({ t: 'pong', n: 1 });
    record[record.length - 1] ^= 0x01;
    let caught: unknown;
    try {
      conn.phone.receive(record);
    } catch (e) {
      caught = e;
    }
    expect(isSessionError(caught)).toBe(true);
    expect(isSessionError(caught) && caught.close).toEqual({ code: REMOTE_CLOSE.HANDSHAKE, reason: 'channel' });
  });
});

/** Where `needle` starts inside `haystack`, or -1. Test-only: nothing in the package searches bytes. */
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}
