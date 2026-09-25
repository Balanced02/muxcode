// favicons.ts (ARCHITECTURE §5.19a): the tab strip's icons are fetched by MuxCode's main process, outside Chrome. A web page names the
// icon URL, so it must not be able to aim that fetch at the Mac itself or its local network (a dev server, a router, a remote-control
// port), directly or through a redirect. A page that is itself on the local network keeps its own icon.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cachedIconFetcher, checkedLookup, fetchIconDataUrl, iconAllowed, isLocalAddress, isLocalNetworkHost, LOCAL_ADDRESS, pickIcon, pinnedIconFetch,
  type FetchLike, type Resolver,
} from '../../../../src/main/browser/favicons';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

/** A fake web: url → a response (a redirect, an image, a 404); every request is recorded. */
function web(routes: Record<string, { status?: number; location?: string; type?: string }>) {
  const asked: { url: string; redirect: string; credentials: string }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    asked.push({ url, redirect: init.redirect, credentials: init.credentials });
    const r = routes[url] ?? { status: 404 };
    const status = r.status ?? 200;
    const headers = new Map<string, string>(Object.entries({ ...(r.location ? { location: r.location } : {}), ...(r.type ? { 'content-type': r.type } : {}) }));
    return { ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null }, arrayBuffer: async () => PNG.buffer };
  };
  return { fetchImpl, asked };
}

describe('the local network, by host name', () => {
  it('knows loopback, private, link-local and local-only names; public hosts are not local', () => {
    for (const host of [
      'localhost', 'harbor.localhost', '127.0.0.1', '127.8.0.1', '[::1]', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.1.1',
      '169.254.169.254', '100.64.0.1', '[fd00::1]', '[fe80::1]', '[::ffff:7f00:1]', '[::]', 'router', 'nas.local', 'build.internal', 'printer.lan',
      'hub.home.arpa',
    ]) expect(isLocalNetworkHost(host), host).toBe(true);
    for (const host of ['harbor.example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', '100.128.0.1', '[2001:db8::1]', 'tempo.example']) {
      expect(isLocalNetworkHost(host), host).toBe(false);
    }
    // What a URL parser makes of the tricks (decimal, hex, trailing dot) is what gets checked.
    expect(isLocalNetworkHost(new URL('http://2130706433/').hostname)).toBe(true);
    expect(isLocalNetworkHost(new URL('http://0x7f.1/').hostname)).toBe(true);
    expect(isLocalNetworkHost(new URL('http://localhost./').hostname)).toBe(true);
  });

  it('a public page may not name a local icon; a local page may', () => {
    expect(iconAllowed('http://127.0.0.1:4321/reboot', 'https://harbor.example.com/')).toBe(false);
    expect(iconAllowed('http://192.168.1.1/admin', 'https://harbor.example.com/')).toBe(false);
    expect(iconAllowed('https://cdn.example.com/icon.png', 'https://harbor.example.com/')).toBe(true);
    expect(iconAllowed('http://localhost:3000/favicon.ico', 'http://localhost:3000/')).toBe(true);
    expect(iconAllowed('data:image/png;base64,iVBORw0KGgo=', 'https://harbor.example.com/')).toBe(true);
    expect(iconAllowed('file:///etc/hosts', 'http://localhost:3000/')).toBe(false);
  });
});

describe('pickIcon', () => {
  it('skips a public page\'s local icon links for its next best, and keeps a local page\'s own', () => {
    const links = [
      { href: 'http://127.0.0.1:9/icon-32.png', sizes: '32x32', type: 'image/png' },
      { href: 'https://harbor.example.com/icon-16.png', sizes: '16x16', type: 'image/png' },
    ];
    expect(pickIcon(links, 'https://harbor.example.com/')).toBe('https://harbor.example.com/icon-16.png');
    expect(pickIcon([links[0]!], 'https://harbor.example.com/')).toBe('https://harbor.example.com/favicon.ico');
    expect(pickIcon([{ href: 'http://localhost:3000/icon.png', sizes: '32x32', type: 'image/png' }], 'http://localhost:3000/')).toBe('http://localhost:3000/icon.png');
  });
});

describe('fetchIconDataUrl', () => {
  it('fetches without cookies, following redirects one checked hop at a time', async () => {
    const w = web({
      'https://harbor.example.com/favicon.ico': { status: 301, location: '/static/icon.png' },
      'https://harbor.example.com/static/icon.png': { status: 302, location: 'https://cdn.example.com/icon.png' },
      'https://cdn.example.com/icon.png': { type: 'image/png' },
    });
    expect(await fetchIconDataUrl('https://harbor.example.com/favicon.ico', w.fetchImpl)).toBe(`data:image/png;base64,${Buffer.from(PNG).toString('base64')}`);
    expect(w.asked.map((a) => a.url)).toEqual(['https://harbor.example.com/favicon.ico', 'https://harbor.example.com/static/icon.png', 'https://cdn.example.com/icon.png']);
    expect(w.asked.every((a) => a.redirect === 'manual' && a.credentials === 'omit')).toBe(true);
  });

  it('never requests a local URL for a public page, nor follows a redirect into the local network', async () => {
    const w = web({
      'https://harbor.example.com/favicon.ico': { status: 302, location: 'http://127.0.0.1:4321/reboot' },
      'http://127.0.0.1:4321/reboot': { type: 'image/png' },
      'http://192.168.1.1/admin': { type: 'image/png' },
    });
    expect(await fetchIconDataUrl('http://192.168.1.1/admin', w.fetchImpl)).toBeUndefined();
    expect(await fetchIconDataUrl('https://harbor.example.com/favicon.ico', w.fetchImpl)).toBeUndefined();
    expect(w.asked.map((a) => a.url)).toEqual(['https://harbor.example.com/favicon.ico']);
    // A page on the local network: its own icon is fetched.
    expect(await fetchIconDataUrl('http://127.0.0.1:4321/reboot', w.fetchImpl, { allowLocal: true })).toMatch(/^data:image\/png;base64,/);
  });

  it('gives up after 3 redirects', async () => {
    const w = web({
      'https://a.example.com/i': { status: 302, location: 'https://b.example.com/i' },
      'https://b.example.com/i': { status: 302, location: 'https://c.example.com/i' },
      'https://c.example.com/i': { status: 302, location: 'https://d.example.com/i' },
      'https://d.example.com/i': { status: 302, location: 'https://e.example.com/i' },
      'https://e.example.com/i': { type: 'image/png' },
    });
    expect(await fetchIconDataUrl('https://a.example.com/i', w.fetchImpl)).toBeUndefined();
    expect(w.asked).toHaveLength(4);
  });

  it('the cache keeps a local page\'s answer apart from a public page\'s', async () => {
    const w = web({ 'http://localhost:3000/icon.png': { type: 'image/png' } });
    const fetchIcon = cachedIconFetcher(w.fetchImpl);
    expect(await fetchIcon('http://localhost:3000/icon.png')).toBeUndefined();
    expect(await fetchIcon('http://localhost:3000/icon.png', { allowLocal: true })).toMatch(/^data:image\/png;base64,/);
    expect(w.asked).toHaveLength(1);
  });
});

// DNS rebinding: a public name (which passes isLocalNetworkHost) whose DNS answer is this Mac or its network. The fetch MuxCode uses resolves
// the name itself, refuses any local answer, and connects to exactly the address it checked. The resolver is stubbed: no test asks real DNS.
describe('pinnedIconFetch: what a name resolves to, checked at connect time', () => {
  /** A stubbed DNS: name → addresses; every question is recorded. */
  const dnsOf = (table: Record<string, string[]>) => {
    const asked: string[] = [];
    const resolve: Resolver = async (host) => {
      asked.push(host);
      const list = table[host];
      if (!list) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return list.map((address) => ({ address, family: net.isIP(address.replace(/%.*$/, '')) }));
    };
    return { resolve, asked };
  };
  const PNG_URL = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`;
  let server: http.Server;
  let port = 0;
  const hits: { host?: string; url?: string; cookie?: string }[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits.push({ host: req.headers.host, url: req.url, ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}) });
      res.setHeader('content-type', 'image/png');
      res.end(Buffer.from(PNG));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('calls every loopback, private, link-local, unique-local, CGNAT, unspecified and IPv4-mapped address local; public ones are not', () => {
    for (const address of [
      '127.0.0.1', '127.8.0.1', '10.0.0.5', '172.16.1.1', '172.31.255.254', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.1',
      '0.0.0.0', '0.1.2.3', '::1', '::', '0:0:0:0:0:0:0:1', 'fd12:3456::1', 'fc00::1', 'fe80::1', 'fe80::1%en0', '::ffff:127.0.0.1', '::ffff:192.168.1.1',
      'not-an-address', '',
    ]) expect(isLocalAddress(address), address).toBe(true);
    for (const address of ['93.184.215.14', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::6810:84e5', '2001:4860:4860::8888']) {
      expect(isLocalAddress(address), address).toBe(false);
    }
  });

  it('the lookup a connection uses refuses a local answer, and a name with any local address among its answers', async () => {
    const { resolve } = dnsOf({
      'rebind.example.com': ['127.0.0.1'], 'router.example.com': ['192.168.1.1'], 'v6.example.com': ['::1'],
      'mixed.example.com': ['93.184.215.14', '10.0.0.5'], 'cdn.example.com': ['93.184.215.14', '2606:4700::6810:84e5'],
    });
    const ask = (host: string, o: { all?: boolean; family?: number }, check = true) => new Promise<{ code?: string; address: unknown; family?: number }>((done) => {
      checkedLookup(resolve, check)(host, o as never, ((err: NodeJS.ErrnoException | null, address: unknown, family?: number) => done({ ...(err ? { code: err.code } : {}), address, family })) as never);
    });
    for (const host of ['rebind.example.com', 'router.example.com', 'v6.example.com', 'mixed.example.com']) {
      expect((await ask(host, {})).code, host).toBe(LOCAL_ADDRESS);
      expect((await ask(host, { all: true })).code, host).toBe(LOCAL_ADDRESS);
    }
    expect(await ask('cdn.example.com', {})).toEqual({ address: '93.184.215.14', family: 4 });
    expect(await ask('cdn.example.com', { family: 6 })).toEqual({ address: '2606:4700::6810:84e5', family: 6 });
    expect((await ask('cdn.example.com', { all: true })).address).toEqual([{ address: '93.184.215.14', family: 4 }, { address: '2606:4700::6810:84e5', family: 6 }]);
    expect((await ask('nowhere.example.com', {})).code).toBe('ENOTFOUND');
    // Unchecked (a page on the local network): the answer is passed on as it is.
    expect(await ask('rebind.example.com', {}, false)).toEqual({ address: '127.0.0.1', family: 4 });
  });

  it('never requests an icon whose public name resolves to this Mac; a page on the local network still gets its icon, from the address checked, under its own name', async () => {
    const { resolve, asked } = dnsOf({ 'icons.example.com': ['127.0.0.1'] });
    const fetchImpl = pinnedIconFetch({ resolve });
    const url = `http://icons.example.com:${port}/icon.png`;
    expect(iconAllowed(url, 'https://harbor.example.com/')).toBe(true);   // by its name alone it passes: only DNS says where it goes
    hits.length = 0;
    expect(await fetchIconDataUrl(url, fetchImpl)).toBeUndefined();
    expect(hits).toEqual([]);   // no connection was made
    expect(asked).toEqual(['icons.example.com']);   // one lookup: the one the connection uses (nothing can answer differently later)
    expect(await cachedIconFetcher(fetchImpl)(url)).toBeUndefined();
    expect(hits).toEqual([]);
    // A page on the local network may use a local icon: fetched from the address the name resolved to, with the name as its Host, no cookie.
    expect(await fetchIconDataUrl(url, fetchImpl, { allowLocal: true })).toBe(PNG_URL);
    expect(hits).toEqual([{ host: `icons.example.com:${port}`, url: '/icon.png' }]);
  });

  it('checks every redirect hop the same way: a hop to a name that resolves locally is not requested', async () => {
    const { resolve } = dnsOf({ 'icons.example.com': ['127.0.0.1'] });
    const pinned = pinnedIconFetch({ resolve });
    // The first hop is a public site (answered here without a network), its redirect a public name pointing at this Mac.
    const fetchImpl: FetchLike = async (url, init) => (url === 'https://harbor.example.com/favicon.ico'
      ? { ok: false, status: 302, headers: { get: (n: string) => (n.toLowerCase() === 'location' ? `http://icons.example.com:${port}/icon.png` : null) }, arrayBuffer: async () => new ArrayBuffer(0) }
      : pinned(url, init));
    hits.length = 0;
    expect(await fetchIconDataUrl('https://harbor.example.com/favicon.ico', fetchImpl)).toBeUndefined();
    expect(hits).toEqual([]);
  });

  it('keeps TLS on the name while connecting to the checked address: SNI (and so the certificate check) is the name, never the IP', async (ctx) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-favicon-tls-'));
    try {
      const key = path.join(dir, 'key.pem');
      const cert = path.join(dir, 'cert.pem');
      try {
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore', timeout: 20_000 });
      } catch {
        ctx.skip();
      }
      const names: (string | undefined)[] = [];
      const tls = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert), SNICallback: (name, cb) => { names.push(name); cb(null); } }, (_req, res) => {
        res.setHeader('content-type', 'image/png');
        res.end(Buffer.from(PNG));
      });
      await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
      try {
        const { resolve } = dnsOf({ 'icons.example.com': ['127.0.0.1'] });
        const url = `https://icons.example.com:${(tls.address() as AddressInfo).port}/icon.png`;
        // A certificate not trusted for icons.example.com: nothing comes back, and the handshake named the host, not 127.0.0.1.
        expect(await fetchIconDataUrl(url, pinnedIconFetch({ resolve }), { allowLocal: true })).toBeUndefined();
        expect(names).toEqual(['icons.example.com']);
      } finally {
        await new Promise<void>((resolve) => tls.close(() => resolve()));
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
