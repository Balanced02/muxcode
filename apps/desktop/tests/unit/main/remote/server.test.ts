// The listener's own lifecycle (docs/REMOTE.md §5.1): it binds, it writes the connection id first, it parses nothing else before the
// peer is authenticated, and it lets go of the port completely when it stops.
//
// Deliberately small. The handshakes over it — pairing, reconnect, revocation, a refusal from a non-private address — are the next
// stage's to test with a real peer; what is pinned here is that the socket exists, behaves and disappears. Every server started here
// is stopped in afterEach, and every port is ephemeral.
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { REMOTE_CLOSE } from '@protocol/frames';
import { CONNECTION_ID_BYTES } from '@protocol/noise/prologue';
import { HANDSHAKE_MODE_CODES, decodeConnectionPrelude } from '@protocol/session';
import { RemoteServer, type HandshakeOffer, type RemoteConnection } from '../../../../src/main/remote/server';

const started: RemoteServer[] = [];
const opened: WebSocket[] = [];

function serve(onHandshake: (conn: RemoteConnection, offer: HandshakeOffer) => void = () => undefined): RemoteServer {
  // Port 0: the ephemeral fallback of §2.2, which is also what keeps this test off whatever is on 7845 on the machine running it.
  const server = new RemoteServer({ port: 0, randomBytes: (n) => new Uint8Array(n).fill(4), onHandshake });
  started.push(server);
  return server;
}

function connect(port: number): WebSocket {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  opened.push(ws);
  return ws;
}

/** The next binary message, or a rejection when the socket closes first. */
function nextMessage(ws: WebSocket): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    ws.once('message', (data: Buffer) => resolve(new Uint8Array(data)));
    ws.once('close', () => reject(new Error('closed')));
    ws.once('error', reject);
  });
}

function closeCode(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once('close', (code: number) => resolve(code)));
}

afterEach(async () => {
  for (const ws of opened.splice(0)) ws.terminate();
  for (const server of started.splice(0)) await server.stop();
});

describe('binding', () => {
  it('reports the port it actually bound, and frees it again on stop', async () => {
    const server = serve();
    const bound = await server.start();
    expect(bound.port).toBeGreaterThan(0);
    expect(server.listening?.port).toBe(bound.port);

    await server.stop();
    expect(server.listening).toBeUndefined();

    // The port is genuinely free: a second listener can take it. "Remote access off" unbinds the socket entirely, so the feature
    // stops existing on the network rather than merely refusing (§4.3).
    const again = new RemoteServer({ port: bound.port, randomBytes: (n) => new Uint8Array(n).fill(4), onHandshake: () => undefined });
    started.push(again);
    const rebound = await again.start();
    expect(rebound.port).toBe(bound.port);
    expect(rebound.ephemeral).toBe(false);
  });
});

describe('the pre-handshake surface', () => {
  it('writes the connection id first and nothing else', async () => {
    const server = serve();
    const { port } = await server.start();
    const ws = connect(port);
    const prelude = await nextMessage(ws);
    expect(prelude).toHaveLength(CONNECTION_ID_BYTES);
    expect(decodeConnectionPrelude(prelude)).not.toBeNull();
  });

  it('closes 4401 on a mode byte it does not know', async () => {
    const server = serve();
    const { port } = await server.start();
    const ws = connect(port);
    await nextMessage(ws);
    const garbage = new Uint8Array(64);
    garbage[0] = 0x7f;                            // neither `pair` nor `reconnect`
    ws.send(garbage);
    expect(await closeCode(ws)).toBe(REMOTE_CLOSE.HANDSHAKE);
  });

  it('closes 4401 on a text frame: this protocol has none, so nothing text-shaped is ever parsed', async () => {
    const server = serve();
    const { port } = await server.start();
    const ws = connect(port);
    await nextMessage(ws);
    ws.send('{"t":"hello"}');
    expect(await closeCode(ws)).toBe(REMOTE_CLOSE.HANDSHAKE);
  });

  it('hands a well-formed envelope on with its Noise message untouched', async () => {
    const offers: HandshakeOffer[] = [];
    const server = serve((_conn, offer) => void offers.push(offer));
    const { port } = await server.start();
    const ws = connect(port);
    await nextMessage(ws);

    const message = new Uint8Array(48).fill(9);
    const envelope = new Uint8Array(1 + message.length);
    envelope[0] = HANDSHAKE_MODE_CODES.reconnect;
    envelope.set(message, 1);
    ws.send(envelope);

    await expect.poll(() => offers.length).toBe(1);
    expect(offers[0]?.mode).toBe('reconnect');
    expect([...(offers[0]?.message ?? [])]).toEqual([...message]);
  });
});
