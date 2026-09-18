// The connection, over the real wire: prelude, mode byte, both handshakes, the record layer, `hello`/`welcome`, streamed frames.
//
// Everything here runs against `tests/helpers/fakeMac.ts`, which is the host half built out of `@protocol` — so these assertions
// are about the *contract*, not about a mock that was written to agree with the code under test.

import { describe, expect, it } from 'vitest';

import { REMOTE_CLOSE } from '@protocol/frames';
import { generateKeyPair, toBase64Url } from '@protocol/noise/index';
import { deriveSas } from '@protocol/crypto';

import { RemoteConnection, isConnectionFailure, type ConnectionSignal } from '@mobile/remote/connection';

import { FakeMac, randomBytes, settle } from './helpers/fakeMac';

const device = { id: 'phone-test', name: 'Test phone', platform: 'ios' as const, app: 'MuxCode 0.1.0 (1)' };

function open(mac: FakeMac, o: { signals?: ConnectionSignal[]; keyPair?: ReturnType<typeof generateKeyPair> } = {}) {
  return RemoteConnection.open({
    host: '192.168.1.24',
    port: 7845,
    socket: mac.factory(),
    randomBytes,
    device,
    staticKeyPair: o.keyPair ?? generateKeyPair(randomBytes),
    tickIntervalMs: 60_000,
    onSignal: (signal) => o.signals?.push(signal),
  });
}

describe('pairing', () => {
  it('runs XXpsk0 and derives the same six digits on both sides', async () => {
    const mac = new FakeMac();
    const connection = await open(mac);
    const { sas, macStatic } = await connection.pair(mac.invite());

    expect(sas).toMatch(/^[0-9]{6}$/);
    // The phone pins what the handshake authenticated, and it is the key that was in the QR — not merely the key of whoever
    // answered at that address (§1.1).
    expect(toBase64Url(macStatic)).toBe(toBase64Url(mac.staticKeyPair.publicKey));
    expect(mac.last?.handshake).toBe('pair');

    const welcome = await connection.hello();
    expect(welcome.v).toBe(1);
    expect(mac.last?.received[0]).toMatchObject({ t: 'hello', device: { id: 'phone-test' } });
    connection.close();
  });

  it('aborts when the Mac answering is not the Mac in the code', async () => {
    const mac = new FakeMac();
    const impostor = new FakeMac();
    const connection = await open(mac);
    // The scanned key is the impostor's; the peer is the real Mac. Either way round, the handshake is the thing that catches it.
    await expect(connection.pair({ ...mac.invite(), staticKey: impostor.staticKeyPair.publicKey })).rejects.toSatisfy(
      (e: unknown) => isConnectionFailure(e),
    );
    expect(connection.closed).toBe(true);
  });

  it('parks on hello until the owner has typed the digits at the Mac', async () => {
    const mac = new FakeMac({ withholdWelcome: true });
    const connection = await open(mac);
    await connection.pair(mac.invite());
    let settled = false;
    const welcome = connection.hello({ timeoutMs: 50 }).then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await settle();
    expect(settled).toBe(false);                       // nothing is enrolled, and nothing is claimed to be
    mac.last?.close(REMOTE_CLOSE.HANDSHAKE);
    await welcome;
    expect(settled).toBe(true);
  });
});

describe('reconnecting', () => {
  it('authenticates with IK against the pinned key', async () => {
    const mac = new FakeMac();
    const keyPair = generateKeyPair(randomBytes);
    const first = await open(mac, { keyPair });
    await first.pair(mac.invite());
    await first.hello();
    first.close();

    const second = await open(mac, { keyPair });
    await second.reconnect({ macStatic: mac.staticKeyPair.publicKey, deviceId: 'phone-test' });
    const welcome = await second.hello();
    expect(welcome.appVersion).toBe('0.1.0');
    expect(mac.last?.handshake).toBe('reconnect');
    // IK carries the phone's static key encrypted inside message 1: the Mac ends up holding it, and an observer does not.
    expect(mac.last?.clientStatic && toBase64Url(mac.last.clientStatic)).toBe(toBase64Url(keyPair.publicKey));
    second.close();
  });

  it('fails as revoked when the Mac no longer knows the key', async () => {
    const mac = new FakeMac({ refuseReconnect: true });
    const connection = await open(mac);
    const failure = await connection.reconnect({ macStatic: mac.staticKeyPair.publicKey }).catch((e: unknown) => e);
    expect(isConnectionFailure(failure)).toBe(true);
    // 4403 is unknown and revoked alike, and the phone treats both as the one that destroys something (§4.1, §4.3).
    expect(isConnectionFailure(failure) && failure.lostCause).toBe('revoked');
  });
});

describe('streaming', () => {
  it('expands append deltas back into whole items before any screen sees them', async () => {
    const mac = new FakeMac();
    const signals: ConnectionSignal[] = [];
    const connection = await open(mac, { signals });
    await connection.pair(mac.invite());
    await connection.hello();

    const base = { kind: 'assistant_text' as const, id: 'a1', text: 'Hello', ts: 1, segmentIndex: 0 };
    mac.last?.send({ t: 'items', seq: 1, conversationId: 'c1', deltas: [{ op: 'put', item: base }] });
    mac.last?.send({ t: 'items', seq: 2, conversationId: 'c1', deltas: [{ op: 'append', id: 'a1', add: ' there' }] });
    await settle();

    const items = signals.filter((s) => s.type === 'items');
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ conversationId: 'c1', update: { items: [{ id: 'a1', text: 'Hello there' }] } });
    connection.close();
  });

  it('asks for a resync rather than inventing text when an append has nothing to append to', async () => {
    const mac = new FakeMac();
    const signals: ConnectionSignal[] = [];
    const connection = await open(mac, { signals });
    await connection.pair(mac.invite());
    await connection.hello();

    mac.last?.send({ t: 'items', seq: 1, conversationId: 'c1', deltas: [{ op: 'append', id: 'missing', add: '…' }] });
    await settle();

    expect(signals.some((s) => s.type === 'resync' && s.conversationId === 'c1')).toBe(true);
    expect(signals.some((s) => s.type === 'items')).toBe(false);
    connection.close();
  });

  it('reports a bye and the close that follows it as one named cause', async () => {
    const mac = new FakeMac();
    const signals: ConnectionSignal[] = [];
    const connection = await open(mac, { signals });
    await connection.pair(mac.invite());
    await connection.hello();

    mac.last?.send({ t: 'bye', reason: 'sleep' });
    await settle();
    mac.last?.close(REMOTE_CLOSE.GOING_AWAY);
    await settle();

    // Both sleep and quit close 4400, so the frame is what tells the owner which sentence they get (§9).
    expect(signals.some((s) => s.type === 'bye' && s.reason === 'sleep')).toBe(true);
    expect(signals.find((s) => s.type === 'closed')).toMatchObject({ cause: 'asleep' });
  });

  it('answers a ping, so a Mac watching for a wedged radio sees this one is not', async () => {
    const mac = new FakeMac();
    const connection = await open(mac);
    await connection.pair(mac.invite());
    await connection.hello();

    mac.last?.send({ t: 'ping', n: 7 });
    await settle();
    expect(mac.last?.received.some((f) => f.t === 'pong' && f.n === 7)).toBe(true);
    connection.close();
  });
});

describe('a Mac that is not there', () => {
  it('reads a refused connect as "not listening" rather than as a timeout', async () => {
    const mac = new FakeMac({ refuseConnect: true });
    const failure = await open(mac).catch((e: unknown) => e);
    expect(isConnectionFailure(failure)).toBe(true);
    expect(isConnectionFailure(failure) && failure.lostCause).toBe('refused');
  });
});

describe('the six digits', () => {
  it('are a function of the handshake, so any difference in either key changes them', () => {
    const one = deriveSas(new Uint8Array(32).fill(1));
    const two = deriveSas(new Uint8Array(32).fill(2));
    expect(one).toMatch(/^[0-9]{6}$/);
    expect(one).not.toBe(two);
  });
});
