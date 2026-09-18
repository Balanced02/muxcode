// The pre-handshake address check, and the addresses the pairing QR offers (docs/REMOTE.md §2.2).
//
// "LAN-only" is made true at the socket rather than only in prose: a connection is refused unless its remote address is loopback, an
// RFC1918 private address, link-local, or an IPv6 unique-local or link-local address. If the Mac ever sits on a public IP — a hotel
// that hands out routable addresses, a co-located machine — the port is simply not an internet service.
//
// **Where the refusal happens** matters as much as the list, so it is stated exactly: `server.ts` asks this on the TCP accept
// (`connection`), so nothing a refused peer sent is read, parsed or answered — not the HTTP request line, not a header, not the 404.
// It asks again at the WebSocket upgrade, as the backstop. Both are before any handshake byte.
//
// The CGNAT range `100.64.0.0/10` is refused by default and is exactly the one line a Tailscale mode would relax (§5.6), which is why
// it is a flag here rather than a missing branch.
//
// This is deliberately string work over the address the accepted socket reports — the kernel's, not the peer's — so nothing a
// stranger sent is decoded before the check passes, and nothing it sent is ever logged (§5.5).

import { networkInterfaces } from 'node:os';

export interface AddressPolicy {
  /** Allow `100.64.0.0/10`, the range a WireGuard mesh such as Tailscale uses. Off by default (REMOTE.md §5.6). */
  allowCgnat?: boolean;
}

/** `::ffff:192.168.1.24` is how a dual-stack listener reports an IPv4 peer; the zone id of a link-local address is dropped. */
export function normaliseAddress(address: string): string {
  const bare = address.trim().replace(/^\[|\]$/g, '');
  const zone = bare.indexOf('%');
  const withoutZone = zone >= 0 ? bare.slice(0, zone) : bare;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(withoutZone);
  return (mapped ? mapped[1]! : withoutZone).toLowerCase();
}

function ipv4Octets(address: string): number[] | undefined {
  const parts = address.split('.');
  if (parts.length !== 4) return undefined;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const n = Number(part);
    if (n > 255) return undefined;
    out.push(n);
  }
  return out;
}

/**
 * True for an address on a network the owner plausibly controls. The list is exactly REMOTE.md §2.2's, and adding to it is a change
 * to what "LAN-only" means, so it wants a reason in the document rather than a line here.
 */
export function isPrivateAddress(address: string, policy: AddressPolicy = {}): boolean {
  const a = normaliseAddress(address);
  if (a === '') return false;

  const v4 = ipv4Octets(a);
  if (v4) {
    const [p, q] = v4 as [number, number, number, number];
    if (p === 127) return true;                                   // loopback
    if (p === 10) return true;                                    // 10/8
    if (p === 172 && q >= 16 && q <= 31) return true;             // 172.16/12
    if (p === 192 && q === 168) return true;                      // 192.168/16
    if (p === 169 && q === 254) return true;                      // 169.254/16 link-local
    if (p === 100 && q >= 64 && q <= 127) return policy.allowCgnat === true;   // 100.64/10 CGNAT: off unless asked for
    return false;
  }

  // IPv6. Only the four shapes the document names; anything else — including a global unicast address — is refused.
  if (a === '::1') return true;                                   // loopback
  if (a === '::') return false;                                   // unspecified: never a peer
  if (/^fe[89ab][0-9a-f]:/.test(a)) return true;                  // fe80::/10 link-local
  if (/^f[cd][0-9a-f]{2}:/.test(a)) return true;                  // fc00::/7 unique-local
  return false;
}

export interface LocalAddress {
  address: string;
  family: 'ipv4' | 'ipv6';
  /** The interface it belongs to, e.g. `en0`. Shown nowhere; used only to order the list. */
  iface: string;
  loopback: boolean;
}

/**
 * The private addresses this Mac answers on, best first: a real LAN address before loopback, IPv4 before IPv6, because the address
 * in the QR is the one the owner may end up typing on the phone.
 *
 * Link-local IPv6 is excluded: it needs a zone id that means nothing on the phone. Loopback is kept last so the headless probe and the
 * tests have something to dial when the Mac is on no network at all.
 */
export function localAddresses(policy: AddressPolicy = {}): LocalAddress[] {
  const out: LocalAddress[] = [];
  for (const [iface, list] of Object.entries(networkInterfaces())) {
    for (const info of list ?? []) {
      const family = info.family === 'IPv4' || (info.family as unknown) === 4 ? 'ipv4' : 'ipv6';
      const address = normaliseAddress(info.address);
      if (family === 'ipv6' && /^fe[89ab][0-9a-f]:/.test(address)) continue;
      if (!isPrivateAddress(address, policy)) continue;
      out.push({ address, family, iface, loopback: info.internal === true });
    }
  }
  out.sort((a, b) => {
    if (a.loopback !== b.loopback) return a.loopback ? 1 : -1;
    if (a.family !== b.family) return a.family === 'ipv4' ? -1 : 1;
    return a.iface.localeCompare(b.iface);
  });
  return out;
}

/** The address to put in the QR, or '' when this Mac has none. A bracketed literal for IPv6, as a URL needs it. */
export function preferredAddress(policy: AddressPolicy = {}): string {
  const first = localAddresses(policy)[0];
  if (!first) return '';
  return first.family === 'ipv6' ? `[${first.address}]` : first.address;
}
