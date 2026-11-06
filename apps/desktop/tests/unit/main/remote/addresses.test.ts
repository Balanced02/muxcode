// The pre-handshake address check (docs/REMOTE.md §2.2). This is what makes "LAN-only" true at the socket rather than only in prose,
// so the list it accepts is a security decision and gets a test that spells the ranges out.
import { describe, expect, it } from 'vitest';
import { acceptsPeer, isPrivateAddress, isTailnetAddress, localAddresses, normaliseAddress, preferredAddress, tailnetAddresses, type Interfaces } from '../../../../src/main/remote/addresses';

describe('normaliseAddress', () => {
  it('unwraps what a dual-stack listener reports for an IPv4 peer', () => {
    expect(normaliseAddress('::ffff:192.168.1.24')).toBe('192.168.1.24');
    expect(normaliseAddress('::FFFF:10.0.0.4')).toBe('10.0.0.4');
    expect(normaliseAddress('[fe80::1%en0]')).toBe('fe80::1');
    expect(normaliseAddress('  127.0.0.1 ')).toBe('127.0.0.1');
  });
});

describe('the private-address allowlist', () => {
  it('accepts loopback, RFC1918, link-local and IPv6 unique-local', () => {
    for (const address of [
      '127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1',
      '10.0.0.4', '10.255.255.255',
      '172.16.0.1', '172.31.255.254',
      '192.168.1.24', '192.168.0.1',
      '169.254.10.1',
      'fe80::1', 'fe80::1%en0', 'febf::abcd',
      'fc00::1', 'fd12:3456:789a::1',
    ]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
  });

  it('refuses public addresses, so the port is not an internet service if the Mac ever sits on one', () => {
    for (const address of [
      '8.8.8.8', '1.1.1.1', '203.0.113.7',
      '172.15.0.1', '172.32.0.1',           // just outside 172.16/12
      '192.169.1.1', '11.0.0.1',
      '169.253.1.1', '169.255.1.1',
      '2001:db8::1', '2606:4700::1111',
      '::', '', '   ', 'not-an-address', '999.1.1.1', '192.168.1',
    ]) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it("never lists Tailscale's ranges: acceptsPeer decides those (§5.6)", () => {
    for (const address of ['100.64.0.1', '100.100.100.100', '100.127.255.254', 'fd7a:115c:a1e0::1']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
    expect(isPrivateAddress('fd00::1')).toBe(true);   // the rest of fc00::/7 stays a LAN address
  });
});

describe('Tailscale (§5.6)', () => {
  const info = (address: string, family: 'IPv4' | 'IPv6' = 'IPv4') => ({ address, family, netmask: '', mac: '', internal: false, cidr: null }) as Interfaces[string] extends (infer L)[] | undefined ? L : never;
  const TAILNET = '100.101.102.103';
  const LAN = '192.168.1.24';
  const interfaces: Interfaces = { en0: [info(LAN)], utun4: [info(TAILNET), info('fd7a:115c:a1e0::1234', 'IPv6')] };
  /** A Mac on a phone hotspot: a carrier's CGNAT address on Wi-Fi, and no Tailscale. */
  const hotspot: Interfaces = { en0: [info('100.70.1.2')] };
  const on = { tailscale: true, interfaces: () => interfaces };

  it('knows the ranges, and their neighbours are not in them', () => {
    for (const a of ['100.64.0.1', '100.127.255.254', '::ffff:100.101.102.103', 'fd7a:115c:a1e0::1']) expect(isTailnetAddress(a), a).toBe(true);
    for (const a of ['100.63.255.255', '100.128.0.1', 'fd7a:115c:a1e1::1', 'fd00::1', '192.168.1.24']) expect(isTailnetAddress(a), a).toBe(false);
  });

  it('counts an address as this Mac\'s only on a tunnel interface', () => {
    expect(tailnetAddresses(interfaces)).toEqual([TAILNET, 'fd7a:115c:a1e0::1234']);
    expect(tailnetAddresses(hotspot)).toEqual([]);
  });

  it('lets a tailnet peer in only with the switch on, reaching this Mac on its own Tailscale address', () => {
    expect(acceptsPeer('100.90.0.7', TAILNET, on)).toBe(true);
    expect(acceptsPeer('::ffff:100.90.0.7', `::ffff:${TAILNET}`, on)).toBe(true);
    expect(acceptsPeer('fd7a:115c:a1e0::9', 'fd7a:115c:a1e0::1234', on)).toBe(true);
    expect(acceptsPeer('100.90.0.7', TAILNET, { ...on, tailscale: false })).toBe(false);
    expect(acceptsPeer('fd7a:115c:a1e0::9', 'fd7a:115c:a1e0::1234', { ...on, tailscale: false })).toBe(false);   // inside fc00::/7, refused all the same
  });

  it('refuses a carrier-grade NAT peer on a Mac whose own such address is not a tunnel\'s', () => {
    expect(acceptsPeer('100.70.9.9', '100.70.1.2', { tailscale: true, interfaces: () => hotspot })).toBe(false);
    expect(acceptsPeer('100.70.9.9', LAN, on)).toBe(false);                 // reached the LAN address, not the tailnet's
    expect(acceptsPeer('100.70.9.9', undefined, on)).toBe(false);
  });

  it('leaves everyone else as the allowlist says, without reading the interfaces', () => {
    const interfacesRead = () => { throw new Error('read'); };
    expect(acceptsPeer('192.168.1.50', LAN, { tailscale: false, interfaces: interfacesRead })).toBe(true);
    expect(acceptsPeer('127.0.0.1', '127.0.0.1', { tailscale: true, interfaces: interfacesRead })).toBe(true);
    expect(acceptsPeer('8.8.8.8', TAILNET, { tailscale: true, interfaces: interfacesRead })).toBe(false);
  });

  it('puts the Tailscale address first only while the switch is on', () => {
    expect(preferredAddress({ tailscale: true }, interfaces)).toBe(TAILNET);
    expect(preferredAddress({}, interfaces)).toBe(LAN);
    expect(localAddresses({}, interfaces).map((a) => a.address)).toEqual([LAN]);
    expect(localAddresses({ tailscale: true }, interfaces).map((a) => a.address)).toEqual([TAILNET, 'fd7a:115c:a1e0::1234', LAN]);
    expect(preferredAddress({ tailscale: true }, hotspot)).toBe('');         // never offers a carrier's address
  });
});
