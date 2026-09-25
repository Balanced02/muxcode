// favicons.ts (ARCHITECTURE §5.19a): the tab strip's icons are fetched by MuxCode's main process, outside Chrome. A web page names the
// icon URL, so it must not be able to aim that fetch at the Mac itself or its local network (a dev server, a router, a remote-control
// port), directly or through a redirect. A page that is itself on the local network keeps its own icon.
import { describe, expect, it } from 'vitest';
import { cachedIconFetcher, fetchIconDataUrl, iconAllowed, isLocalNetworkHost, pickIcon, type FetchLike } from '../../../../src/main/browser/favicons';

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
