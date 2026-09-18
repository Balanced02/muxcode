// The SAS both screens show, and the invite the QR carries.

import { describe, expect, it } from 'vitest';
import {
  PAIRING_URL_MAX_CHARS,
  PAIRING_URL_PREFIX,
  REMOTE_DEFAULT_PORT,
  SAS_DIGITS,
  deriveSas,
  encodePairingInvite,
  isValidHost,
  parseHostPort,
  parsePairingInvite,
  type PairingInvite,
} from '@protocol/crypto';
import {
  NoiseError,
  buildPrologue,
  createPairingHandshake,
  equalBytes,
  generateKeyPair,
  newConnectionId,
  type NoiseKeyPair,
} from '@protocol/noise/index';
import { PROTOCOL_VERSION } from '@protocol/version';
import { counterRandom } from './helpers/bytes';

const CONN = newConnectionId(counterRandom(201));

function keys(seed: number): NoiseKeyPair {
  return generateKeyPair(counterRandom(seed));
}

/** A distinct 32-byte "handshake hash" per seed. `counterRandom` repeats every 256 seeds, which is not what these tests want. */
function distinctHash(seed: number): Uint8Array {
  const out = new Uint8Array(32);
  out[0] = seed & 0xff;
  out[1] = (seed >> 8) & 0xff;
  return out;
}

/** Pair once and return the handshake hash both sides ended up with. */
function pairAndHash(opts: { macStatic: NoiseKeyPair; phoneStatic: NoiseKeyPair; psk: Uint8Array }): {
  phone: Uint8Array;
  mac: Uint8Array;
} {
  const prologue = buildPrologue(CONN);
  const phone = createPairingHandshake({
    role: 'initiator',
    randomBytes: counterRandom(61),
    prologue,
    staticKeyPair: opts.phoneStatic,
    psk: opts.psk,
    expectRemoteStatic: opts.macStatic.publicKey,
  });
  const mac = createPairingHandshake({
    role: 'responder',
    randomBytes: counterRandom(67),
    prologue,
    staticKeyPair: opts.macStatic,
    psk: opts.psk,
  });
  mac.readMessage(phone.writeMessage(new Uint8Array(0)));
  phone.readMessage(mac.writeMessage(new Uint8Array(0)));
  mac.readMessage(phone.writeMessage(new Uint8Array(0)));
  return { phone: phone.split().handshakeHash, mac: mac.split().handshakeHash };
}

describe('SAS', () => {
  const macStatic = keys(11);
  const phoneStatic = keys(22);
  const psk = counterRandom(33)(32);

  it('is six digits, and the same six on both screens', () => {
    const hashes = pairAndHash({ macStatic, phoneStatic, psk });
    expect(equalBytes(hashes.phone, hashes.mac)).toBe(true);
    const sas = deriveSas(hashes.phone);
    expect(sas).toMatch(/^[0-9]{6}$/);
    expect(sas).toHaveLength(SAS_DIGITS);
    expect(deriveSas(hashes.mac)).toBe(sas);
  });

  it('keeps leading zeros, so the owner always types six characters', () => {
    // Found by search rather than asserted blind: a five-character prompt would be a real bug in the pairing sheet.
    let withLeadingZero: string | null = null;
    for (let seed = 0; seed < 200 && withLeadingZero === null; seed++) {
      const sas = deriveSas(distinctHash(seed));
      if (sas.startsWith('0')) withLeadingZero = sas;
    }
    expect(withLeadingZero).not.toBeNull();
    expect(withLeadingZero).toHaveLength(SAS_DIGITS);
  });

  it('differs when the Mac key differs', () => {
    const a = deriveSas(pairAndHash({ macStatic, phoneStatic, psk }).phone);
    const b = deriveSas(pairAndHash({ macStatic: keys(12), phoneStatic, psk }).phone);
    expect(b).not.toBe(a);
  });

  it('differs when the phone key differs', () => {
    const a = deriveSas(pairAndHash({ macStatic, phoneStatic, psk }).phone);
    const b = deriveSas(pairAndHash({ macStatic, phoneStatic: keys(23), psk }).phone);
    expect(b).not.toBe(a);
  });

  it('differs when the psk differs, so a second attempt never shows the same digits', () => {
    const a = deriveSas(pairAndHash({ macStatic, phoneStatic, psk }).phone);
    const b = deriveSas(pairAndHash({ macStatic, phoneStatic, psk: counterRandom(34)(32) }).phone);
    expect(b).not.toBe(a);
  });

  it('is spread across the whole six-digit range', () => {
    // Not a statistical test, a sanity one: a derivation that truncated or folded badly would cluster. A handful of collisions in
    // 300 draws from a million values is the birthday paradox doing its job, not a defect.
    const seen = new Set<string>();
    for (let seed = 0; seed < 300; seed++) seen.add(deriveSas(distinctHash(seed)));
    expect(seen.size).toBeGreaterThanOrEqual(295);
    const firstDigits = new Set([...seen].map((sas) => sas[0]));
    expect(firstDigits.size).toBe(10);
  });
});

describe('pairing invite', () => {
  function invite(over: Partial<PairingInvite> = {}): PairingInvite {
    return {
      version: PROTOCOL_VERSION,
      host: '192.168.1.24',
      port: REMOTE_DEFAULT_PORT,
      staticKey: keys(11).publicKey,
      psk: counterRandom(44)(32),
      ...over,
    };
  }

  it('round-trips, and stays short enough to scan', () => {
    const original = invite();
    const url = encodePairingInvite(original);
    expect(url.startsWith(PAIRING_URL_PREFIX)).toBe(true);
    expect(url.length).toBeLessThanOrEqual(PAIRING_URL_MAX_CHARS);
    // About 130 characters: a version 6 QR at low error correction, which scans instantly at 240 px.
    expect(url.length).toBeLessThan(140);
    const parsed = parsePairingInvite(url);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.invite.host).toBe(original.host);
    expect(parsed.invite.port).toBe(original.port);
    expect(parsed.invite.version).toBe(original.version);
    expect(equalBytes(parsed.invite.staticKey, original.staticKey)).toBe(true);
    expect(equalBytes(parsed.invite.psk, original.psk)).toBe(true);
  });

  it('carries a public key and a psk, and nothing else', () => {
    // Read as prose: the QR names where to connect, which version, which key to expect and a one-off psk. No token, no private key,
    // no session id, nothing derived from the owner's account.
    const url = encodePairingInvite(invite());
    const params = url.slice(PAIRING_URL_PREFIX.length).split('&').map((p) => p.slice(0, p.indexOf('=')));
    expect(params).toEqual(['v', 'h', 'p', 's', 'k']);
  });

  it('accepts a hostname and a bracketed IPv6 literal', () => {
    for (const host of ['tempo.local', 'harbor', 'harbor.example.net', '[fe80::1%25en0]', '[::1]']) {
      const url = encodePairingInvite(invite({ host }));
      const parsed = parsePairingInvite(url);
      expect(parsed.ok, host).toBe(true);
      if (parsed.ok) expect(parsed.invite.host).toBe(host);
    }
  });

  it('ignores an unknown parameter a newer Mac might add', () => {
    const url = `${encodePairingInvite(invite())}&x=later`;
    expect(parsePairingInvite(url).ok).toBe(true);
  });

  it('refuses a repeated parameter rather than letting the last one win', () => {
    const base = invite();
    const url = `${encodePairingInvite(base)}&s=${'A'.repeat(43)}`;
    const parsed = parsePairingInvite(url);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.problem).toBe('duplicate-parameter');
  });

  it('refuses everything malformed, with a reason the sheet can show', () => {
    const cases: [string, string][] = [
      ['https://example.com/pair?v=1', 'scheme'],
      ['muxcode://pair?v=0&h=a&p=1&s=x&k=y', 'version'],
      [encodePairingInvite(invite()).replace('h=192.168.1.24', 'h=has%2Fslash'), 'host'],
      [encodePairingInvite(invite()).replace(`p=${REMOTE_DEFAULT_PORT}`, 'p=0'), 'port'],
      [encodePairingInvite(invite()).replace(`p=${REMOTE_DEFAULT_PORT}`, 'p=99999'), 'port'],
      [encodePairingInvite(invite()).replace(`p=${REMOTE_DEFAULT_PORT}`, 'p=12x'), 'port'],
      [encodePairingInvite(invite({ staticKey: keys(11).publicKey })).replace(/&s=[^&]+/, '&s=AAAA'), 'static-key'],
      [encodePairingInvite(invite()).replace(/&k=[^&]+/, '&k=AAAA'), 'psk'],
      [`muxcode://pair?${'v=1&'.repeat(80)}`, 'too-long'],
      ['', 'scheme'],
      ['muxcode://pair?v=1', 'host'],
    ];
    for (const [text, problem] of cases) {
      const parsed = parsePairingInvite(text);
      expect(parsed.ok, text.slice(0, 60)).toBe(false);
      if (!parsed.ok) expect(parsed.problem, text.slice(0, 60)).toBe(problem);
    }
  });

  it('refuses to encode a key of the wrong length', () => {
    expect(() => encodePairingInvite(invite({ staticKey: new Uint8Array(16) }))).toThrow(NoiseError);
    expect(() => encodePairingInvite(invite({ psk: new Uint8Array(31) }))).toThrow(NoiseError);
    expect(() => encodePairingInvite(invite({ host: 'not a host' }))).toThrow(NoiseError);
    expect(() => encodePairingInvite(invite({ port: 0 }))).toThrow(NoiseError);
  });

  it('tolerates whitespace around a scanned string', () => {
    expect(parsePairingInvite(`  ${encodePairingInvite(invite())}\n`).ok).toBe(true);
  });
});

describe('manual host:port entry', () => {
  it('parses the forms someone would actually type', () => {
    expect(parseHostPort('192.168.1.24:51789')).toEqual({ host: '192.168.1.24', port: 51789 });
    expect(parseHostPort('tempo.local')).toEqual({ host: 'tempo.local', port: REMOTE_DEFAULT_PORT });
    expect(parseHostPort('  harbor:8080 ')).toEqual({ host: 'harbor', port: 8080 });
    expect(parseHostPort('[fe80::1%25en0]:51789')).toEqual({ host: '[fe80::1%25en0]', port: 51789 });
    expect(parseHostPort('[::1]')).toEqual({ host: '[::1]', port: REMOTE_DEFAULT_PORT });
  });

  it('refuses what it cannot dial', () => {
    for (const text of ['', '   ', 'ws://tempo.local', 'tempo.local:0', 'tempo.local:70000', 'tempo.local:abc', '::1', '[::1']) {
      expect(parseHostPort(text), text).toBeNull();
    }
  });

  it('keeps the host validator narrow', () => {
    expect(isValidHost('tempo.local')).toBe(true);
    expect(isValidHost('192.168.1.24')).toBe(true);
    for (const bad of ['', '-tempo', 'tempo-', 'tempo.', 'te mpo', 'tempo/x', 'user@tempo', 'tempo?x', `${'a'.repeat(254)}`]) {
      expect(isValidHost(bad), bad).toBe(false);
    }
  });
});
