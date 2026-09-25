// The snapshot browser's pinning proxy (src/main/agents/snapshotProxy.ts, ARCHITECTURE §5.8f) with real sockets on loopback and a
// stubbed resolver: names that exist nowhere (pinned.example, rebind.example) prove the connection goes to the address the proxy
// checked, never to a second lookup. No network. Placeholder hosts only.
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCAL_ADDRESS, SNAPSHOT_PROXY_REALM, SNAPSHOT_PROXY_USER, pinnedLookup, startSnapshotProxy, type SnapshotProxy, type SnapshotResolver,
} from '../../../../src/main/agents/snapshotProxy';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

/** A TCP server on 127.0.0.1 that answers every line with "echo:<line>" and counts its connections. */
async function echoServer() {
  let connections = 0;
  const server = net.createServer((s) => {
    connections++;
    s.on('data', (d) => s.write(`echo:${d.toString()}`));
    s.on('error', () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => server.close(() => r())));
  return { port: (server.address() as AddressInfo).port, connections: () => connections };
}

/** An http server on 127.0.0.1 recording each request; `respond` decides the answer. */
async function httpServer(respond: (req: http.IncomingMessage, res: http.ServerResponse) => void = (_q, r) => r.end('ok')) {
  const seen: { url?: string; headers: http.IncomingHttpHeaders; method?: string }[] = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers, method: req.method });
    respond(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return { port: (server.address() as AddressInfo).port, seen };
}

async function proxyWith(o: { resolve: SnapshotResolver; allowLoopback?: boolean; maxBytes?: number; connectMs?: number }) {
  const refused: string[] = [];
  const p = await startSnapshotProxy({
    resolve: o.resolve, allowLoopback: () => o.allowLoopback === true, onRefused: (h) => refused.push(h),
    ...(o.maxBytes ? { maxBytes: o.maxBytes } : {}), ...(o.connectMs ? { connectMs: o.connectMs } : {}),
  });
  closers.push(() => p.close());
  return { p, refused };
}

/** The Proxy-Authorization header of the proxy's own credential (what Chromium sends once the snapshot window's login answered). */
const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const authOf = (p: SnapshotProxy) => ({ 'Proxy-Authorization': basic(p.credentials.username, p.credentials.password) });

/** CONNECT through the proxy (with its credential unless `headers` is given): the status line, its headers, and the tunnel's socket. */
function connect(p: SnapshotProxy, authority: string, headers: Record<string, string> = authOf(p)): Promise<{ status: number; headers: http.IncomingHttpHeaders; socket: net.Socket }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: p.host, port: p.port, method: 'CONNECT', path: authority, headers });
    req.on('connect', (res, socket) => {
      closers.push(() => void socket.destroy());
      resolve({ status: res.statusCode ?? 0, headers: res.headers, socket });
    });
    req.on('error', reject);
    req.end();
  });
}

/** Writes a line into a tunnel and reads the first answer. */
function roundTrip(socket: net.Socket, line: string): Promise<string> {
  return new Promise((resolve) => {
    socket.once('data', (d) => resolve(d.toString()));
    socket.write(line);
  });
}

/** An absolute-form GET through the proxy (what Chromium sends for an http page), with the proxy's credential unless `auth` is false
 *  (a Proxy-Authorization in `headers` wins): the response, or 'dropped' when the proxy closed. */
function proxiedGet(p: SnapshotProxy, url: string, headers: Record<string, string> = {}, method = 'GET', auth = true): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string } | 'dropped'> {
  return new Promise((resolve) => {
    const all = { ...(auth ? authOf(p) : {}), ...headers };
    const req = http.request({ host: p.host, port: p.port, method, path: url, headers: all, agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on('error', () => resolve('dropped'));
      res.on('aborted', () => resolve('dropped'));
    });
    req.on('error', () => resolve('dropped'));
    req.end();
  });
}

const at = (...addresses: string[]) => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

describe('pinnedLookup', () => {
  it('connects to exactly the addresses it checked; any local answer refuses; the override admits loopback only', async () => {
    const resolve = vi.fn(async (h: string) => (h === 'mixed.example' ? at('93.184.216.34', '10.0.0.7') : h === 'meta.example' ? at('169.254.169.254') : at('127.0.0.1')));
    const ask = (host: string, loopback: boolean, all = true) => new Promise<{ err?: NodeJS.ErrnoException | null; out?: unknown }>((done) => {
      pinnedLookup(resolve, () => loopback)(host, { all } as never, ((err: NodeJS.ErrnoException | null, out: unknown) => done({ err, out })) as never);
    });
    expect((await ask('rebind.example', false)).err?.code).toBe(LOCAL_ADDRESS);
    expect((await ask('mixed.example', false)).err?.code).toBe(LOCAL_ADDRESS);
    expect((await ask('meta.example', true)).err?.code).toBe(LOCAL_ADDRESS);
    expect(await ask('rebind.example', true)).toEqual({ err: null, out: at('127.0.0.1') });
    expect(await ask('rebind.example', true, false)).toMatchObject({ err: null });
  });

  it('a lookup that fails, answers nothing or never answers refuses', async () => {
    const lk = (r: SnapshotResolver) => new Promise<string | undefined>((done) => {
      pinnedLookup(r, () => false, 30)('x.example', { all: true } as never, ((err: NodeJS.ErrnoException | null) => done(err?.code)) as never);
    });
    expect(await lk(async () => { throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' }); })).toBe('ENOTFOUND');
    expect(await lk(async () => [])).toBe('ENOTFOUND');
    expect(await lk(() => new Promise(() => undefined))).toBe('ETIMEOUT');
  });
});

describe('CONNECT (https pages)', () => {
  it('the tunnel goes to the address the proxy resolved and checked (a name nothing else can resolve), once', async () => {
    const echo = await echoServer();
    const resolve = vi.fn(async () => at('127.0.0.1'));
    const { p } = await proxyWith({ resolve, allowLoopback: true });
    const t = await connect(p, `pinned.example:${echo.port}`);
    expect(t.status).toBe(200);
    expect(await roundTrip(t.socket, 'hello')).toBe('echo:hello');
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith('pinned.example');
  });

  it('DNS rebinding: a name whose answer is this Mac is refused at connect time, and the local server never sees a connection', async () => {
    const echo = await echoServer();
    const { p, refused } = await proxyWith({ resolve: async () => at('127.0.0.1') });
    expect((await connect(p, `rebind.example:${echo.port}`)).status).toBe(403);
    expect(refused).toEqual(['rebind.example']);
    // A name with one public and one local answer is refused too (it could be reached on the local one).
    const mixed = await proxyWith({ resolve: async () => at('93.184.216.34', '10.1.2.3') });
    expect((await connect(mixed.p, 'mixed.example:443')).status).toBe(403);
    expect(mixed.refused).toEqual(['mixed.example']);
    expect(echo.connections()).toBe(0);
  });

  it('local names and addresses are refused by name, without a lookup — loopback, LAN, link-local, metadata, IPv6 and encoded forms', async () => {
    const resolve = vi.fn(async () => at('93.184.216.34'));
    const { p, refused } = await proxyWith({ resolve });
    const targets = [
      'localhost:443', '127.0.0.1:443', '127.1:443', '2130706433:443', '0x7f.1:443', '[::1]:443', '[::ffff:127.0.0.1]:443', '0.0.0.0:443',
      '10.0.0.5:443', '172.16.0.1:443', '192.168.1.1:443', '169.254.169.254:80', '100.64.0.1:443', '[fc00::1]:443', '[fe80::1]:443',
      'printer.local:443', 'router.lan:443', 'intranet:443', 'app.localhost:443', '[::ffff:a00:1]:443', '[64:ff9b::a00:1]:443',
    ];
    for (const target of targets) expect((await connect(p, target)).status, target).toBe(403);
    expect(resolve).not.toHaveBeenCalled();
    expect(refused).toHaveLength(targets.length);
    // Unusable authorities: no port, a path, credentials.
    for (const bad of ['example.com', 'example.com:443/x', 'alex:pw@example.com:443', 'example.com:99999']) {
      expect((await connect(p, bad)).status, bad).toBe(400);
    }
  });

  it('under the override loopback is let through, and nothing else local', async () => {
    const echo = await echoServer();
    const { p } = await proxyWith({ resolve: async (h) => (h === 'lan.example' ? at('192.168.1.9') : at('127.0.0.1')), allowLoopback: true });
    expect((await connect(p, `127.0.0.1:${echo.port}`)).status).toBe(200);
    for (const target of ['192.168.1.1:443', '169.254.169.254:80', '10.0.0.1:443', 'lan.example:443']) {
      expect((await connect(p, target)).status, target).toBe(403);
    }
  });

  it('a name that does not resolve is a 502; a site that sends more than the cap is cut off', async () => {
    const { p } = await proxyWith({ resolve: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); } });
    expect((await connect(p, 'gone.example:443')).status).toBe(502);
    const flood = net.createServer((s) => {
      s.on('error', () => undefined);
      s.write(Buffer.alloc(64 * 1024, 7));
      s.write(Buffer.alloc(64 * 1024, 7));
    });
    await new Promise<void>((r) => flood.listen(0, '127.0.0.1', r));
    closers.push(() => new Promise<void>((r) => flood.close(() => r())));
    const capped = await proxyWith({ resolve: async () => at('127.0.0.1'), allowLoopback: true, maxBytes: 32 * 1024 });
    const t = await connect(capped.p, `pinned.example:${(flood.address() as AddressInfo).port}`);
    expect(t.status).toBe(200);
    let got = 0;
    await new Promise<void>((done) => {
      t.socket.on('data', (d) => { got += d.length; });
      t.socket.on('close', () => done());
    });
    expect(got).toBeLessThan(128 * 1024);
  });
});

describe('absolute-form http (plain http pages)', () => {
  it('forwards a GET to the checked address with the name as Host, and strips cookies, credentials and proxy headers both ways', async () => {
    const site = await httpServer((_q, r) => {
      r.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'session=placeholder' });
      r.end('<p>berths</p>');
    });
    const { p } = await proxyWith({ resolve: async () => at('127.0.0.1'), allowLoopback: true });
    // The request carries the proxy's credential (Proxy-Authorization): it is the proxy's, and never reaches the site.
    const res = await proxiedGet(p, `http://pinned.example:${site.port}/berths?x=1`, {
      Cookie: 'a=1', Authorization: 'Basic x', 'Proxy-Connection': 'keep-alive', 'User-Agent': 'UA',
    });
    expect(res).toMatchObject({ status: 200, body: '<p>berths</p>' });
    expect((res as { headers: http.IncomingHttpHeaders }).headers['set-cookie']).toBeUndefined();
    expect(site.seen).toHaveLength(1);
    expect(site.seen[0]!.url).toBe('/berths?x=1');
    expect(site.seen[0]!.headers.host).toBe(`pinned.example:${site.port}`);
    expect(site.seen[0]!.headers['user-agent']).toBe('UA');
    for (const h of ['cookie', 'authorization', 'proxy-authorization', 'proxy-connection']) expect(site.seen[0]!.headers[h], h).toBeUndefined();
  });

  it('a refused http target gets no answer at all (Chromium would draw a proxy error page as the site); the site sees nothing', async () => {
    const site = await httpServer();
    const { p, refused } = await proxyWith({ resolve: async () => at('127.0.0.1') });
    expect(await proxiedGet(p, `http://rebind.example:${site.port}/`)).toBe('dropped');
    expect(await proxiedGet(p, `http://127.0.0.1:${site.port}/`)).toBe('dropped');
    expect(await proxiedGet(p, 'http://169.254.169.254/latest/meta-data/')).toBe('dropped');
    expect(refused).toEqual(['rebind.example', '127.0.0.1', '169.254.169.254']);
    expect(site.seen).toHaveLength(0);
  });

  it('not a proxy request (origin-form, another scheme, a POST, an upgrade): refused', async () => {
    const site = await httpServer();
    const { p } = await proxyWith({ resolve: async () => at('127.0.0.1'), allowLoopback: true });
    expect(await proxiedGet(p, '/berths')).toMatchObject({ status: 400 });
    expect(await proxiedGet(p, 'https://pinned.example/')).toMatchObject({ status: 400 });
    expect(await proxiedGet(p, 'ftp://pinned.example/')).toMatchObject({ status: 400 });
    expect(await proxiedGet(p, `http://pinned.example:${site.port}/form`, {}, 'POST')).toMatchObject({ status: 400 });
    expect(await proxiedGet(p, `http://pinned.example:${site.port}/ws`, { Connection: 'Upgrade', Upgrade: 'websocket' })).toBe('dropped');
    expect(site.seen).toHaveLength(0);
  });
});

describe('only the snapshot windows may use it: the per-start credential', () => {
  it('a credential is random per start, 64 hex characters, under a fixed user name', async () => {
    const a = await proxyWith({ resolve: async () => at('93.184.216.34') });
    const b = await proxyWith({ resolve: async () => at('93.184.216.34') });
    expect(a.p.credentials.username).toBe(SNAPSHOT_PROXY_USER);
    expect(a.p.credentials.password).toMatch(/^[0-9a-f]{64}$/);
    expect(b.p.credentials.password).not.toBe(a.p.credentials.password);
  });

  it('a CONNECT without it, or with a wrong one, gets 407 and a Basic challenge: no lookup, no connection, nothing reported', async () => {
    const echo = await echoServer();
    const resolve = vi.fn(async () => at('127.0.0.1'));
    const { p, refused } = await proxyWith({ resolve, allowLoopback: true });
    const other = await proxyWith({ resolve, allowLoopback: true });
    const wrong: Record<string, string>[] = [
      {},
      { 'Proxy-Authorization': basic(SNAPSHOT_PROXY_USER, 'guess') },
      { 'Proxy-Authorization': basic('someone', p.credentials.password) },
      { 'Proxy-Authorization': basic(other.p.credentials.username, other.p.credentials.password) },   // another start's
      { 'Proxy-Authorization': `Bearer ${p.credentials.password}` },
      { 'Proxy-Authorization': `Basic ${p.credentials.password}` },
      { Authorization: basic(p.credentials.username, p.credentials.password) },   // not the proxy's header
    ];
    for (const headers of wrong) {
      const t = await connect(p, `pinned.example:${echo.port}`, headers);
      expect(t.status, JSON.stringify(headers)).toBe(407);
      expect(t.headers['proxy-authenticate']).toBe(`Basic realm="${SNAPSHOT_PROXY_REALM}"`);
    }
    // A local target without the credential is not even judged (no onRefused: an outsider cannot end a capture).
    expect((await connect(p, '169.254.169.254:80', {})).status).toBe(407);
    expect(resolve).not.toHaveBeenCalled();
    expect(refused).toEqual([]);
    expect(echo.connections()).toBe(0);
    // With it, the same tunnel opens.
    const ok = await connect(p, `pinned.example:${echo.port}`);
    expect(ok.status).toBe(200);
    expect(await roundTrip(ok.socket, 'hello')).toBe('echo:hello');
  });

  it('a plain http request without it gets 407 and the site sees nothing; origin-form is a 400 with no challenge', async () => {
    const site = await httpServer();
    const resolve = vi.fn(async () => at('127.0.0.1'));
    const { p, refused } = await proxyWith({ resolve, allowLoopback: true });
    const res = await proxiedGet(p, `http://pinned.example:${site.port}/berths`, {}, 'GET', false);
    expect(res).toMatchObject({ status: 407, body: '' });
    expect((res as { headers: http.IncomingHttpHeaders }).headers['proxy-authenticate']).toBe(`Basic realm="${SNAPSHOT_PROXY_REALM}"`);
    expect(await proxiedGet(p, `http://pinned.example:${site.port}/`, { 'Proxy-Authorization': basic(SNAPSHOT_PROXY_USER, 'guess') })).toMatchObject({ status: 407 });
    expect(await proxiedGet(p, 'http://169.254.169.254/latest/meta-data/', {}, 'GET', false)).toMatchObject({ status: 407 });
    expect(await proxiedGet(p, `http://pinned.example:${site.port}/form`, {}, 'POST', false)).toMatchObject({ status: 407 });
    const origin = await proxiedGet(p, '/berths', {}, 'GET', false);
    expect(origin).toMatchObject({ status: 400 });
    expect((origin as { headers: http.IncomingHttpHeaders }).headers['proxy-authenticate']).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
    expect(refused).toEqual([]);
    expect(site.seen).toHaveLength(0);
    // With it, the page comes back.
    expect(await proxiedGet(p, `http://pinned.example:${site.port}/berths`)).toMatchObject({ status: 200, body: 'ok' });
    expect(site.seen).toHaveLength(1);
  });

  it('a site answering 407 cannot pass as the proxy asking again: it becomes a 502 with no challenge', async () => {
    const site = await httpServer((_q, r) => {
      r.writeHead(407, { 'proxy-authenticate': 'Basic realm="phish"' });
      r.end();
    });
    const { p } = await proxyWith({ resolve: async () => at('127.0.0.1'), allowLoopback: true });
    const res = await proxiedGet(p, `http://pinned.example:${site.port}/`);
    expect(res).toMatchObject({ status: 502 });
    expect((res as { headers: http.IncomingHttpHeaders }).headers['proxy-authenticate']).toBeUndefined();
  });
});
