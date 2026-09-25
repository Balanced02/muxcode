// The snapshot browser's only way out (ARCHITECTURE §5.8f). The off-screen window that takes page pictures (offscreenCapturer.ts) sends
// every connection through this forward proxy on 127.0.0.1: an https page as a CONNECT tunnel, an http one as an absolute-form request.
// The proxy resolves the name itself, checks EVERY address it resolves to, and connects to exactly the addresses it checked. That is the
// resolve-and-pin favicons.ts uses for tab icons, applied to a browser whose sockets are Chromium's:
//
//   - Chromium, told to use a proxy, never resolves a page's names itself, so a name that answers differently between a check and the
//     connection (DNS rebinding: public at first, 127.0.0.1 next) cannot reach this Mac or its network. The capturer's own DNS check
//     (onBeforeRequest) still refuses the obvious cases early; this is the check that holds.
//   - Everything Chromium opens goes through here, including what never becomes a webRequest (a <link rel=preconnect> to a LAN address).
//   - A name on this Mac or its network, an address that is (any one of a name's answers), a failed or slow lookup: refused. A refused
//     CONNECT is answered 403 (Chromium fails the load); a refused plain-http request gets no answer at all, so Chromium never draws an
//     error page of the proxy's as if it were the site's.
//   - Only GET and HEAD, no upgrades (no WebSockets), no Cookie, Authorization or Proxy-* header forwarded, no Set-Cookie back.
//   - Each connection may carry SNAPSHOT_PROXY_MAX_BYTES from the site and sit idle SNAPSHOT_PROXY_IDLE_MS; at most
//     SNAPSHOT_PROXY_MAX_CONNECTIONS at once. A page streaming forever is cut here as well as by the capture's own timeout.
//   - Only the snapshot windows may use it. Every proxy request must carry `Proxy-Authorization: Basic` with a credential made at
//     random when the proxy starts (32 random bytes, never stored, never logged); offscreenCapturer.ts hands it to Chromium only from
//     its own windows' `login` event, and only for this proxy's challenge. A request without it is answered 407 before its target is
//     even read: no lookup, no connection, no `onRefused`. Without this, any process on the Mac could use the proxy as an open one.
// The E2E override (allowLoopback) lets loopback through, and nothing else local. The proxy listens on 127.0.0.1 only; a request that is
// not a proxy request (an origin-form GET, a browser page that DNS-rebinds onto the port) gets 400 and nothing else (no challenge).

import { randomBytes, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import net, { type LookupFunction, type Socket } from 'node:net';
import { hostIsLocal, hostIsLoopback, ipIsLocal } from './PageSnapshots';

/** Every address a name resolves to (dns.lookup with `all`, what a connection would use). Tests pass their own. */
export type SnapshotResolver = (host: string) => Promise<{ address: string; family: number }[]>;
const systemResolver: SnapshotResolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** The proxy's address: loopback only, never reachable from the network. */
export const SNAPSHOT_PROXY_HOST = '127.0.0.1';
/** Bytes one connection may bring from a site (a snapshot needs a page, its styles and its images). */
export const SNAPSHOT_PROXY_MAX_BYTES = 24 * 1024 * 1024;
/** A connection with no traffic this long is closed. */
export const SNAPSHOT_PROXY_IDLE_MS = 15_000;
/** A lookup, or a connection to the site, that takes longer than this fails. */
export const SNAPSHOT_PROXY_CONNECT_MS = 5_000;
/** Connections at once (the two capture windows together). */
export const SNAPSHOT_PROXY_MAX_CONNECTIONS = 48;
/** The error a connection gets when its name resolves to an address on this Mac or its network. */
export const LOCAL_ADDRESS = 'ELOCALADDRESS';
/** The realm of the proxy's Basic challenge, and the user name of its credential (the password is what is secret). */
export const SNAPSHOT_PROXY_REALM = 'muxcode-page-snapshots';
export const SNAPSHOT_PROXY_USER = 'muxcode-snapshots';

export interface SnapshotProxyOptions {
  /** Default: dns.promises.lookup(host, { all: true, verbatim: true }). */
  resolve?: SnapshotResolver;
  /** The E2E override (snapshotTestOverride): loopback hosts and addresses are allowed. Read for every connection. */
  allowLoopback(): boolean;
  /** A connection refused because its name, or an address it resolves to, is on this Mac or its network (the capturer ends a page
   *  whose own host this is as `local`). `host` as URL.hostname writes it. */
  onRefused?(host: string): void;
  maxBytes?: number;
  idleMs?: number;
  connectMs?: number;
}

export interface SnapshotProxy {
  readonly host: string;
  readonly port: number;
  /** What every request must present (Proxy-Authorization: Basic): the password is 64 random hex characters, new at every start.
   *  Only the snapshot windows' `login` handler may hand it out (offscreenCapturer.ts). */
  readonly credentials: { readonly username: string; readonly password: string };
  /** Stops listening and closes every connection. */
  close(): Promise<void>;
}

/** Whether a Proxy-Authorization header carries exactly the expected Basic credential (compared in constant time). */
function authorized(header: string | string[] | undefined, expected: Buffer): boolean {
  const m = typeof header === 'string' ? /^\s*basic\s+([A-Za-z0-9+/]+={0,2})\s*$/i.exec(header) : null;
  if (!m) return false;
  const got = Buffer.from(m[1]!, 'base64');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

const localError = (host: string) => Object.assign(new Error(`${host} is on this Mac or its network`), { code: LOCAL_ADDRESS });

/** Whether an address may be connected to: public, or loopback while the override allows it. */
function addressAllowed(address: string, allowLoopback: boolean): boolean {
  if (allowLoopback && hostIsLoopback(address)) return true;
  return ipIsLocal(address) === false;
}

/**
 * The `lookup` a proxied connection's socket uses: the name is resolved once, here (within `timeoutMs`), and the socket connects to
 * exactly the addresses returned, so the name cannot answer differently between the check and the connect. Any address that is on this
 * Mac or its network refuses the connection (LOCAL_ADDRESS): a name answering with a public and a local address could otherwise be
 * reached on the local one.
 */
export function pinnedLookup(resolve: SnapshotResolver, allowLoopback: () => boolean, timeoutMs = SNAPSHOT_PROXY_CONNECT_MS): LookupFunction {
  return (hostname, options, callback) => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${hostname}: lookup timed out`), { code: 'ETIMEOUT' })), timeoutMs);
    });
    Promise.race([resolve(hostname), timeout]).then((found) => {
      const all = Array.isArray(found) ? found.filter((a) => a && typeof a.address === 'string') : [];
      const wanted = options.family === 4 || options.family === 6 ? all.filter((a) => a.family === options.family) : all;
      if (!wanted.length) throw Object.assign(new Error(`${hostname} has no address`), { code: 'ENOTFOUND' });
      const loopback = allowLoopback();
      if (wanted.some((a) => !addressAllowed(a.address, loopback))) throw localError(hostname);
      if (options.all) (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, wanted);
      else callback(null, wanted[0]!.address, wanted[0]!.family);
    }).catch((e: NodeJS.ErrnoException) => callback(e, '', 0)).finally(() => clearTimeout(timer));
  };
}

/** A target's host and port, from a CONNECT authority ("host:443", "[::1]:443") or an absolute http URL; undefined when unusable. */
function targetOf(raw: string, connect: boolean): { host: string; bare: string; port: number; path: string } | undefined {
  let u: URL;
  try {
    u = new URL(connect ? `http://${raw}` : raw);
  } catch {
    return undefined;
  }
  if (connect ? `${u.pathname}${u.search}${u.hash}` !== '/' || u.username || u.password : u.protocol !== 'http:') return undefined;
  if (connect && !/:\d{1,5}$/.test(raw)) return undefined;   // a CONNECT names its port
  const port = u.port ? Number(u.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !u.hostname) return undefined;
  return { host: u.hostname, bare: u.hostname.replace(/^\[/, '').replace(/\]$/, ''), port, path: `${u.pathname}${u.search}` };
}

/** Whether the target may be tried at all: its name (or literal address) is not local, loopback allowed only under the override. */
function nameAllowed(host: string, bare: string, allowLoopback: boolean): boolean {
  if (allowLoopback && hostIsLoopback(host)) return true;
  if (hostIsLocal(host)) return false;
  return net.isIP(bare) === 0 || addressAllowed(bare, false);
}

const HOP_BY_HOP = new Set([
  'connection', 'proxy-connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade',
  'cookie', 'authorization', 'set-cookie',
]);

/** A header record without hop-by-hop headers (and those Connection names), credentials and cookies. */
function forwardable(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const named = String(headers.connection ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  const out: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase();
    if (v === undefined || HOP_BY_HOP.has(key) || named.includes(key)) continue;
    out[key] = v;
  }
  return out;
}

/** Starts the proxy on 127.0.0.1 at a free port. */
export async function startSnapshotProxy(o: SnapshotProxyOptions): Promise<SnapshotProxy> {
  const resolve = o.resolve ?? systemResolver;
  const maxBytes = o.maxBytes ?? SNAPSHOT_PROXY_MAX_BYTES;
  const idleMs = o.idleMs ?? SNAPSHOT_PROXY_IDLE_MS;
  const connectMs = o.connectMs ?? SNAPSHOT_PROXY_CONNECT_MS;
  const lookup = pinnedLookup(resolve, () => o.allowLoopback(), connectMs);
  const credentials = { username: SNAPSHOT_PROXY_USER, password: randomBytes(32).toString('hex') };
  const expected = Buffer.from(`${credentials.username}:${credentials.password}`, 'utf8');
  const challenge = `Basic realm="${SNAPSHOT_PROXY_REALM}"`;
  const sockets = new Set<Socket>();
  const track = (s: Socket) => {
    sockets.add(s);
    s.once('close', () => sockets.delete(s));
    s.setTimeout(idleMs, () => s.destroy());
    s.on('error', () => undefined);
  };
  const refused = (host: string) => {
    try {
      o.onRefused?.(host);
    } catch {
      /* the capturer's business */
    }
  };
  /** Counts what the site sends; past maxBytes both ends are closed. */
  const capped = (from: NodeJS.ReadableStream & { destroy(): void }, also: { destroy(): void }) => {
    let bytes = 0;
    from.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        from.destroy();
        also.destroy();
      }
    });
  };

  const server = http.createServer({ requestTimeout: 30_000, headersTimeout: 10_000 });
  server.maxConnections = SNAPSHOT_PROXY_MAX_CONNECTIONS;
  server.on('connection', track);

  // https (and anything else Chromium tunnels): CONNECT host:port.
  server.on('connect', (req: http.IncomingMessage, client: Socket, head: Buffer) => {
    const deny = (status: string, extra = '') => client.end(`HTTP/1.1 ${status}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`);
    // No credential, no tunnel: nothing about the target is read, resolved or reported.
    if (!authorized(req.headers['proxy-authorization'], expected)) return deny('407 Proxy Authentication Required', `Proxy-Authenticate: ${challenge}\r\n`);
    const t = targetOf(String(req.url ?? ''), true);
    if (!t) return deny('400 Bad Request');
    if (!nameAllowed(t.host, t.bare, o.allowLoopback())) {
      refused(t.host);
      return deny('403 Forbidden');
    }
    const upstream = net.connect({ host: t.bare, port: t.port, lookup, timeout: connectMs });
    let open = false;
    track(upstream);
    upstream.once('timeout', () => upstream.destroy());
    upstream.once('error', (e: NodeJS.ErrnoException) => {
      if (e.code === LOCAL_ADDRESS) refused(t.host);
      if (open || client.destroyed) client.destroy();   // mid-tunnel: nothing may be written into the site's stream
      else deny(e.code === LOCAL_ADDRESS ? '403 Forbidden' : '502 Bad Gateway');
    });
    client.once('close', () => {
      if (!open) upstream.destroy();
    });
    upstream.once('connect', () => {
      open = true;
      upstream.setTimeout(idleMs, () => upstream.destroy());
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      capped(upstream, client);
      upstream.pipe(client);
      client.pipe(upstream);
      upstream.once('close', () => client.destroy());
      client.once('close', () => upstream.destroy());
    });
  });

  // Plain http: an absolute-form request (GET http://host/path). Anything else is not a proxy request.
  server.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
    const raw = String(req.url ?? '');
    const notProxy = () => res.writeHead(400, { 'content-type': 'text/plain', connection: 'close' }).end('Not a proxy request.');
    // Origin-form ("/path") is never a proxy request: a plain 400, no challenge (a browser page DNS-rebinding onto the port gets nothing).
    if (!/^[a-z][a-z\d+.-]*:/i.test(raw)) return notProxy();
    if (!authorized(req.headers['proxy-authorization'], expected)) {
      res.writeHead(407, { 'proxy-authenticate': challenge, 'content-length': 0, connection: 'close' }).end();
      return;
    }
    const t = /^http:\/\//i.test(raw) ? targetOf(raw, false) : undefined;
    if (!t || (req.method !== 'GET' && req.method !== 'HEAD')) return notProxy();
    // A refusal is a closed connection, not a response: Chromium would draw a proxy's error page as the site's.
    const drop = () => req.socket.destroy();
    if (!nameAllowed(t.host, t.bare, o.allowLoopback())) {
      refused(t.host);
      drop();
      return;
    }
    const headers = forwardable(req.headers);
    headers.host = t.port === 80 ? t.host : `${t.host}:${t.port}`;
    const upstream = http.request({
      host: t.bare, port: t.port, path: t.path, method: req.method, headers, lookup, agent: false, timeout: connectMs,
    });
    upstream.once('socket', (s) => track(s));
    upstream.once('timeout', () => upstream.destroy());
    upstream.once('error', (e: NodeJS.ErrnoException) => {
      if (e.code === LOCAL_ADDRESS) refused(t.host);
      drop();
    });
    upstream.once('response', (answer) => {
      // A 407 only ever comes from this proxy itself: a site's would read to Chromium as this proxy asking for its credential again.
      const status = answer.statusCode === 407 ? 502 : answer.statusCode ?? 502;
      res.writeHead(status, forwardable(answer.headers));
      capped(answer, req.socket);
      answer.pipe(res);
      answer.once('error', drop);
    });
    req.pipe(upstream);
  });
  server.on('upgrade', (_req: http.IncomingMessage, socket: Socket) => socket.destroy());
  server.on('clientError', (_e: Error, socket: Socket) => socket.destroy());

  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, SNAPSHOT_PROXY_HOST, () => {
      server.off('error', fail);
      done();
    });
  });
  const port = (server.address() as net.AddressInfo).port;
  return {
    host: SNAPSHOT_PROXY_HOST,
    port,
    credentials,
    close: () => new Promise<void>((done) => {
      for (const s of sockets) s.destroy();
      server.close(() => done());
    }),
  };
}
