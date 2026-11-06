// The listener's own lifecycle (docs/REMOTE.md §5.1): it binds, it writes the connection id first, it parses nothing else before the
// peer is authenticated, and it lets go of the port completely when it stops.
//
// Deliberately small. The handshakes over it — pairing, reconnect, revocation, a refusal from a non-private address — are the next
// stage's to test with a real peer; what is pinned here is that the socket exists, behaves and disappears. Every server started here
// is stopped in afterEach, and every port is ephemeral.
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createConnection, type AddressInfo, type Socket } from 'node:net';
import { WebSocket } from 'ws';
import { REMOTE_CLOSE } from '@protocol/frames';
import { CONNECTION_ID_BYTES } from '@protocol/noise/prologue';
import { HANDSHAKE_MODE_CODES, decodeConnectionPrelude } from '@protocol/session';
import { PORT_RECLAIM, PRE_HANDSHAKE_LIMITS, RemoteServer, type HandshakeOffer, type PortReclaim, type RemoteConnection } from '../../../../src/main/remote/server';

const started: RemoteServer[] = [];
const opened: WebSocket[] = [];
const holders: Server[] = [];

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
  for (const server of holders.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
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

/** Something else holding a port, on `::` so the listener's own dual-stack bind really collides with it. */
async function hold(): Promise<{ port: number; release(): Promise<void> }> {
  const server: Server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: 0, host: '::' }, () => resolve());
  });
  holders.push(server);
  return {
    port: (server.address() as AddressInfo).port,
    release: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('the configured port', () => {
  function serveOn(port: number, reclaim: PortReclaim): RemoteServer {
    const server = new RemoteServer({ port, reclaim, randomBytes: (n) => new Uint8Array(n).fill(4), onHandshake: () => undefined });
    started.push(server);
    return server;
  }

  it('is retried for a couple of seconds by default, which is long enough for a quit and a relaunch', () => {
    expect(PORT_RECLAIM).toEqual({ retries: 5, delayMs: 400 });
  });

  it('is taken as soon as the instance that held it lets go, rather than falling back to another port', async () => {
    const other = await hold();
    const waits: number[] = [];
    // The old instance finishes letting go during the second wait.
    const sleep = async (ms: number) => {
      waits.push(ms);
      if (waits.length === 2) await other.release();
    };
    const bound = await serveOn(other.port, { retries: 5, delayMs: 400, sleep }).start();
    expect(bound.port).toBe(other.port);
    expect(bound.ephemeral).toBe(false);
    expect(waits).toEqual([400, 400]);
  });

  it('falls back to an ephemeral port exactly as before once the retries are spent', async () => {
    const other = await hold();
    const waits: number[] = [];
    const bound = await serveOn(other.port, { retries: 3, delayMs: 10, sleep: async (ms) => void waits.push(ms) }).start();
    expect(bound.port).not.toBe(other.port);
    expect(bound.port).toBeGreaterThan(0);
    expect(bound.ephemeral).toBe(true);
    expect(waits).toEqual([10, 10, 10]);
  });

  it('does not wait at all when retries are off, and not for a port that is free', async () => {
    const other = await hold();
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    expect((await serveOn(other.port, { retries: 0, sleep }).start()).ephemeral).toBe(true);

    // A free port is bound at the first attempt.
    const free = await hold();
    await free.release();
    const bound = await serveOn(free.port, { retries: 5, sleep }).start();
    expect(bound).toMatchObject({ port: free.port, ephemeral: false });
    expect(waits).toEqual([]);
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

describe('what the listener refuses before the handshake', () => {
  it('drops a peer from a public address on the accept, before the HTTP parser sees anything it sent', async () => {
    // The allowlist has to be injected: loopback is always private (the probe and these tests need it), so this is the only way to
    // watch a refusal happen over a real socket. What is pinned is *when* it happens — addresses.test.ts owns which ranges count.
    const seen: string[] = [];
    const locals: (string | undefined)[] = [];
    const server = new RemoteServer({
      port: 0,
      randomBytes: (n) => new Uint8Array(n).fill(4),
      onHandshake: () => undefined,
      allowAddress: (address, local) => {
        seen.push(address);
        locals.push(local);
        return false;
      },
    });
    started.push(server);
    const { port } = await server.start();

    // A plain HTTP request, not an upgrade: before the fix this was answered with a 404 by anything that could reach the port.
    const answered = await new Promise<string>((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port }, () => socket.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n'));
      let out = '';
      socket.on('data', (chunk: Buffer) => { out += chunk.toString(); });
      socket.on('close', () => resolve(out));
      socket.on('error', () => resolve(out));
    });
    expect(answered).toBe('');                       // no status line, no headers, nothing
    expect(seen.length).toBeGreaterThan(0);          // and the check ran on the accept, not on the upgrade
    expect(locals[0]).toMatch(/127\.0\.0\.1$/);       // with the address the socket reached, which the Tailscale check rests on (§5.6)
  });

  it('refuses an upgrade a browser built, so a page the owner opens cannot fingerprint the Mac', async () => {
    const server = serve();
    const { port } = await server.start();
    // `Sec-Fetch-*` is a forbidden header: a browser always sends it and page script can neither remove nor forge it. Node's `ws`
    // and React Native's WebSocket send none, so this refuses the tab without refusing the phone.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { 'sec-fetch-mode': 'websocket', 'sec-fetch-site': 'cross-site' } });
    opened.push(ws);
    await expect(nextMessage(ws)).rejects.toThrow();  // no prelude: the socket is destroyed instead
  });

  it('holds no more than its share of silent sockets', async () => {
    const server = serve();
    const { port } = await server.start();
    // Sockets that connect and say nothing reach no rate limit, no session and no handshake timeout, so the cap is the http
    // server's own. Past it node destroys the accept without emitting anything.
    const sockets = await Promise.all(Array.from({ length: PRE_HANDSHAKE_LIMITS.maxSockets + 8 }, () => new Promise<Socket>((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port }, () => resolve(socket));
      socket.on('error', () => resolve(socket));
    })));
    const dropped = await Promise.all(sockets.map((socket) => new Promise<boolean>((resolve) => {
      if (socket.closed || socket.destroyed) return resolve(true);
      socket.once('close', () => resolve(true));
      setTimeout(() => resolve(false), 250);
    })));
    for (const socket of sockets) socket.destroy();
    expect(dropped.filter(Boolean).length).toBeGreaterThanOrEqual(8);
  });
});
