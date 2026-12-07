// Hosts and sites, by their names as a URL parser writes them: the activity views' site labels and the page snapshots' local-network check.

const LOOPBACK_HOST = /^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/** localhost, *.localhost, 127.0.0.0/8 and [::1], case-insensitive. */
export function isLoopbackHost(host: string): boolean {
  return typeof host === 'string' && LOOPBACK_HOST.test(host);
}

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

/** The site of a URL: the host of an http(s) URL without "www.", lowercase; undefined for anything else. */
export function siteOf(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return u.hostname.toLowerCase().replace(/^www\./, '') || undefined;
  } catch {
    return undefined;
  }
}
