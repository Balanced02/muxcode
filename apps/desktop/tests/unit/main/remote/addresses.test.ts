// The pre-handshake address check (docs/REMOTE.md §2.2). This is what makes "LAN-only" true at the socket rather than only in prose,
// so the list it accepts is a security decision and gets a test that spells the ranges out.
import { describe, expect, it } from 'vitest';
import { isPrivateAddress, normaliseAddress } from '../../../../src/main/remote/addresses';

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

  it('refuses CGNAT by default, and accepts it only when a Tailscale-style mode asks for it (§5.6)', () => {
    for (const address of ['100.64.0.1', '100.100.100.100', '100.127.255.254']) {
      expect(isPrivateAddress(address), address).toBe(false);
      expect(isPrivateAddress(address, { allowCgnat: true }), address).toBe(true);
    }
    // The neighbours of the range are ordinary public space either way.
    expect(isPrivateAddress('100.63.255.255', { allowCgnat: true })).toBe(false);
    expect(isPrivateAddress('100.128.0.1', { allowCgnat: true })).toBe(false);
  });
});
