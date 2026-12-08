// Hosts and sites (packages/shared/src/sites.ts): the loopback hosts, the local network by host name, and the site of a URL.
import { describe, expect, it } from 'vitest';
import { isLocalNetworkHost, isLoopbackHost, siteOf } from '@shared/sites';

describe('isLoopbackHost', () => {
  it('knows the loopback hosts', () => {
    for (const h of ['localhost', 'LOCALHOST', 'app.localhost', '127.0.0.1', '127.1.2.3', '[::1]']) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ['example.com', '128.0.0.1', 'localhost.example.com', '::1', '']) expect(isLoopbackHost(h), h).toBe(false);
  });
});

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
});

describe('siteOf', () => {
  it('is the lowercase host of an http or https URL without "www."', () => {
    expect(siteOf('https://calendar.example.com/week?day=2026-09-17#now')).toBe('calendar.example.com');
    expect(siteOf('http://example.com')).toBe('example.com');
    expect(siteOf('https://www.example.com/')).toBe('example.com');
    expect(siteOf('HTTPS://WWW.Example.COM/Path')).toBe('example.com');
    expect(siteOf('https://Portal.Example.com')).toBe('portal.example.com');
  });

  it('strips only one leading "www." label', () => {
    expect(siteOf('https://www.www.example.com')).toBe('www.example.com');
    expect(siteOf('https://www2.example.com')).toBe('www2.example.com');
    expect(siteOf('https://wwwexample.com')).toBe('wwwexample.com');
    expect(siteOf('https://example.www.com')).toBe('example.www.com');
    expect(siteOf('https://www.')).toBeUndefined();
  });

  it('ignores ports, credentials, paths and query strings', () => {
    expect(siteOf('http://calendar.example.com:8080/x')).toBe('calendar.example.com');
    expect(siteOf('https://www.example.com:443')).toBe('example.com');
    expect(siteOf('http://localhost:5173/')).toBe('localhost');
    expect(siteOf('http://127.0.0.1:3000/api')).toBe('127.0.0.1');
    expect(siteOf('http://[::1]:8080/')).toBe('[::1]');
    expect(siteOf('https://alex:secret@portal.example.com/login')).toBe('portal.example.com');
    expect(siteOf('https://example.com/?next=https://other.example.org')).toBe('example.com');
  });

  it('reports the host a browser would really open, not a look-alike in the userinfo or path', () => {
    expect(siteOf('https://calendar.example.com@attacker.example.net/')).toBe('attacker.example.net');
    expect(siteOf('https://attacker.example.net\\@calendar.example.com')).toBe('attacker.example.net');
    expect(siteOf('https://attacker.example.net/calendar.example.com')).toBe('attacker.example.net');
    expect(siteOf('https://calendar.example.com.attacker.example.net')).toBe('calendar.example.com.attacker.example.net');
    expect(siteOf('https://bücher.example')).toBe('xn--bcher-kva.example');
    expect(siteOf('  https://example.com  ')).toBe('example.com');
  });

  it('is undefined for anything but an http or https URL', () => {
    for (const v of ['file:///etc/hosts', 'javascript:alert(1)', 'about:blank', 'not a url', '', undefined, 42]) expect(siteOf(v), String(v)).toBeUndefined();
  });
});
