// Tab icons for the in-app browser's tab strip (ARCHITECTURE §5.19a). The renderer's CSP allows images only from itself and `data:`, so
// an icon travels as a data: URL in `browser.favicon`, once per change. MuxCode fetches an icon itself, WITHOUT the profile's cookies
// (credentials omitted): an icon behind a sign-in shows the neutral globe instead. Icons never touch the disk.
//
// The page names the URL, and MuxCode's main process fetches it — outside Chrome, so outside Chrome's rules for a public page reaching
// the local network. A web page must not be able to make the Mac send requests to itself or its network (a dev server, a router, MuxCode's
// own remote-control port) just by naming them as its icon: an icon on this Mac or its network is fetched only for a page that is on
// it too, and every redirect hop is checked the same way.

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
 * resolves to a local address is not caught here (DNS is not asked).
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

/** A minimal fetch, so tests can pass their own. Redirects come back as they are (`manual`): each hop is checked before it is followed. */
export type FetchLike = (url: string, init: { credentials: 'omit'; redirect: 'manual'; signal: AbortSignal }) => Promise<{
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
 * redirect) on this Mac or its network is never fetched unless `allowLocal`.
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
      res = await fetchImpl(at, { credentials: 'omit', redirect: 'manual', signal });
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

/** fetchIconDataUrl behind an LRU of 256 icon URLs (a failure is remembered too, so a missing icon is not asked for on every load). */
export function cachedIconFetcher(
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike,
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
