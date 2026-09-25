// Tab icons for the in-app browser's tab strip (ARCHITECTURE §5.19a). The renderer's CSP allows images only from itself and `data:`, so
// an icon travels as a data: URL in `browser.favicon`, once per change. MuxCode fetches an icon itself, WITHOUT the profile's cookies
// (credentials omitted): an icon behind a sign-in shows the neutral globe instead. Icons never touch the disk.
//
// The page names the URL, and MuxCode's main process fetches it — outside Chrome, so outside Chrome's rules for a public page reaching
// the local network. A web page must not be able to make the Mac send requests to itself or its network (a dev server, a router, MuxCode's
// own remote-control port) just by naming them as its icon: an icon on this Mac or its network is fetched only for a page that is on
// it too, and every redirect hop is checked the same way — by its name, and by every address that name resolves to at the moment the
// connection is made (a public name can point at 127.0.0.1: DNS rebinding), the connection then going to exactly the address checked.

import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net, { type LookupFunction } from 'node:net';
import { isLoopbackHost, siteOf } from '@shared/browser';

export interface IconLink { href: string; sizes: string; type: string }

/** The largest icon the tab strip is sent, in bytes of image. */
export const FAVICON_MAX_BYTES = 32 * 1024;
const FETCH_TIMEOUT_MS = 3_000;
const CACHE_MAX = 256;
const MAX_REDIRECTS = 3;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * A host on this Mac or its local network, by its name as a URL parser writes it (WHATWG URL normalises 2130706433 and 0x7f.1 to
 * 127.0.0.1): loopback, unspecified, private (10/8, 172.16/12, 192.168/16, 100.64/10), link-local, IPv6 unique-local, link-local and
 * IPv4-mapped addresses, and names that only resolve locally (no dot, .local, .localhost, .internal, .lan, .home.arpa). A public name that
 * resolves to a local address is not caught here (DNS is not asked): the fetch itself checks the addresses (pinnedIconFetch).
 */
export function isLocalNetworkHost(host: string): boolean {
  if (typeof host !== 'string' || !host) return true;
  if (isLoopbackHost(host)) return true;
  const h = host.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  const v4 = IPV4.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(':')) return h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:');
  return !h.includes('.') || /\.(local|localhost|internal|lan|home\.arpa)$/.test(h);
}

/**
 * An address DNS answered with that is on this Mac or its local network: every range isLocalNetworkHost knows — loopback, 0.0.0.0/8 and
 * ::, private, CGNAT, link-local, IPv6 unique- and link-local, IPv4-mapped — plus anything that is not an IP address at all.
 */
export function isLocalAddress(address: string): boolean {
  const bare = typeof address === 'string' ? address.replace(/%.*$/, '') : '';   // an IPv6 zone ("fe80::1%en0")
  const family = net.isIP(bare);
  if (family === 4) return isLocalNetworkHost(bare);
  if (family !== 6) return true;
  try {
    return isLocalNetworkHost(new URL(`http://[${bare}]/`).hostname);   // canonical form (0:0:0:0:0:0:0:1 → [::1])
  } catch {
    return true;
  }
}

/** Every address a name resolves to (dns.lookup with `all`, what the connection would use). A test passes its own. */
export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
const systemResolver: Resolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** The error a connection gets when its name resolves to an address on this Mac or its network. */
export const LOCAL_ADDRESS = 'ELOCALADDRESS';

/**
 * The `lookup` a request's socket uses: the name is resolved once, here, and the connection goes to exactly the addresses returned, so the
 * name cannot answer differently between the check and the connect. With `check`, any local address among them refuses the connection:
 * a name answering with a public and a local address could otherwise be reached on the local one.
 */
export function checkedLookup(resolve: Resolver, check: boolean): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then((found) => {
      const wanted = options.family === 4 || options.family === 6 ? found.filter((a) => a.family === options.family) : found;
      if (!wanted.length) throw Object.assign(new Error(`${hostname} has no address`), { code: 'ENOTFOUND' });
      if (check && wanted.some((a) => isLocalAddress(a.address))) {
        throw Object.assign(new Error(`${hostname} resolves to an address on this Mac or its network`), { code: LOCAL_ADDRESS });
      }
      if (options.all) (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, wanted);
      else callback(null, wanted[0]!.address, wanted[0]!.family);
    }).catch((e: NodeJS.ErrnoException) => callback(e, '', 0));
  };
}

/**
 * The icon fetch MuxCode uses (FetchLike over node:http / node:https): the name is looked up through checkedLookup — unless the page is
 * on the local network itself (`allowLocal`), every address it resolves to must be off it — and the socket connects to that address, with
 * the Host header and TLS SNI (and the certificate check) still the name. No connection pooling: each request resolves and checks its
 * name again. Redirects are returned as they are; the body is read up to FAVICON_MAX_BYTES + 1 bytes, then the response is dropped.
 */
export function pinnedIconFetch(o: { resolve?: Resolver } = {}): FetchLike {
  const resolve = o.resolve ?? systemResolver;
  return (url, init) => new Promise((done, fail) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch (e) {
      fail(e);
      return;
    }
    const client = target.protocol === 'https:' ? https : target.protocol === 'http:' ? http : undefined;
    if (!client) {
      fail(new Error('Only http(s) icons are fetched.'));
      return;
    }
    const req = client.request(target, {
      method: 'GET', agent: false, signal: init.signal, lookup: checkedLookup(resolve, init.allowLocal !== true),
      headers: { accept: 'image/*', 'user-agent': 'MuxCode' },   // no cookies, no credentials: nothing but the name and the path
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        const body = Buffer.concat(chunks);
        const status = res.statusCode ?? 0;
        done({
          ok: status >= 200 && status < 300,
          status,
          headers: { get: (name: string) => { const v = res.headers[name.toLowerCase()]; return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v; } },
          arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer,
        });
      };
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        chunks.push(chunk);
        if (size > FAVICON_MAX_BYTES) {   // too big to be used: no need to read the rest
          res.destroy();
          finish();
        }
      });
      res.on('end', finish);
      res.on('error', (e) => {
        if (!settled) fail(e);
        settled = true;
      });
      res.on('close', () => {
        if (!settled) fail(new Error('The icon response ended early.'));
        settled = true;
      });
    });
    req.on('error', fail);
    req.end();
  });
}

/** Whether MuxCode may fetch `iconUrl` for a page at `pageUrl`: a data:image, or http(s) off the local network unless the page is on it. */
export function iconAllowed(iconUrl: string, pageUrl: string): boolean {
  if (/^data:image\//i.test(iconUrl)) return true;
  try {
    const icon = new URL(iconUrl);
    if (icon.protocol !== 'http:' && icon.protocol !== 'https:') return false;
    if (!isLocalNetworkHost(icon.hostname)) return true;
    return isLocalNetworkHost(new URL(pageUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * The icon a tab shows: a <link rel~=icon> near 32 px (then 16 px, then the smallest at least 16, then the first), else the site's
 * /favicon.ico. Undefined for a page that is not a web page.
 */
export function pickIcon(links: readonly IconLink[], pageUrl: string): string | undefined {
  const usable = links.filter((l) => typeof l.href === 'string' && (/^https?:/i.test(l.href) || /^data:image\//i.test(l.href)) && iconAllowed(l.href, pageUrl));
  const px = (l: IconLink): number | undefined => {
    const sizes = l.sizes.toLowerCase().split(/\s+/).map((s) => /^(\d+)x(\d+)$/.exec(s)).filter((m): m is RegExpExecArray => !!m).map((m) => Number(m[1]));
    return sizes.length ? Math.min(...sizes) : undefined;
  };
  const exact = (n: number) => usable.find((l) => px(l) === n);
  const pick = exact(32) ?? exact(16)
    ?? [...usable].filter((l) => (px(l) ?? 0) >= 16).sort((a, b) => (px(a) ?? 0) - (px(b) ?? 0))[0]
    ?? usable[0];
  if (pick) return pick.href;
  if (!siteOf(pageUrl)) return undefined;
  try {
    return new URL('/favicon.ico', pageUrl).href;
  } catch {
    return undefined;
  }
}

/**
 * A minimal fetch, so tests can pass their own. Redirects come back as they are (`manual`): each hop is checked before it is followed.
 * `allowLocal`: the page is on the local network, so the addresses its icon's name resolves to are not checked (pinnedIconFetch).
 */
export type FetchLike = (url: string, init: { credentials: 'omit'; redirect: 'manual'; signal: AbortSignal; allowLocal?: boolean }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface IconFetchOptions {
  /** The page is on this Mac or its network (isLocalNetworkHost): its icon may be too. Default false. */
  allowLocal?: boolean;
}

/**
 * An icon as a data: URL, or undefined. A page's own data:image icon is used as it is (when small enough); an http(s) one is fetched
 * without cookies, within 3 s, following at most 3 redirects, only when it answers with an image of at most FAVICON_MAX_BYTES. A URL (or a
 * redirect) on this Mac or its network — by its name here, by the addresses its name resolves to in the fetch (pinnedIconFetch) — is
 * never fetched unless `allowLocal`.
 */
export async function fetchIconDataUrl(url: string, fetchImpl: FetchLike, o: IconFetchOptions = {}): Promise<string | undefined> {
  if (/^data:image\/[a-z0-9.+-]+(;[^,]*)?,/i.test(url)) {
    return url.length <= Math.ceil((FAVICON_MAX_BYTES * 4) / 3) + 100 ? url : undefined;
  }
  const allowed = (u: string): boolean => {
    try {
      const parsed = new URL(u);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && (o.allowLocal === true || !isLocalNetworkHost(parsed.hostname));
    } catch {
      return false;
    }
  };
  try {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    let at = url;
    let res: Awaited<ReturnType<FetchLike>> | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!allowed(at)) return undefined;
      res = await fetchImpl(at, { credentials: 'omit', redirect: 'manual', signal, allowLocal: o.allowLocal === true });
      if (res.status < 300 || res.status > 399) break;
      const location = res.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) return undefined;
      at = new URL(location, at).href;
    }
    if (!res?.ok) return undefined;
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!/^image\/[a-z0-9.+-]+$/.test(type)) return undefined;
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > FAVICON_MAX_BYTES) return undefined;
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length === 0 || body.length > FAVICON_MAX_BYTES) return undefined;
    return `data:${type};base64,${body.toString('base64')}`;
  } catch {
    return undefined;
  }
}

/**
 * fetchIconDataUrl behind an LRU of 256 icon URLs (a failure is remembered too, so a missing icon is not asked for on every load). The
 * fetch is pinnedIconFetch: never the global fetch, whose connection would resolve the name again, unchecked.
 */
export function cachedIconFetcher(
  fetchImpl: FetchLike = pinnedIconFetch(),
): (url: string, o?: IconFetchOptions) => Promise<string | undefined> {
  const cache = new Map<string, Promise<string | undefined>>();
  return (url, o = {}) => {
    const key = `${o.allowLocal === true ? 'local' : 'web'} ${url}`;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const pending = fetchIconDataUrl(url, fetchImpl, o);
    cache.set(key, pending);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    return pending;
  };
}
