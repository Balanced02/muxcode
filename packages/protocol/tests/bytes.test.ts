// The hand-rolled UTF-8 and base64url codecs, against the platform's own.
//
// These exist because Hermes has shipped without `TextEncoder` and with a partial `URL`, so the record layer cannot depend on either
// (src/noise/bytes.ts). The price of that decision is that they have to be proved equivalent to the implementations everyone else
// uses — which is what this file does, with node's `TextEncoder` and `Buffer` as the reference.

import { describe, expect, it } from 'vitest';
import {
  equalBytes,
  fromBase64Url,
  toBase64Url,
  utf8Decode,
  utf8Encode,
} from '@protocol/noise/bytes';
import { readUint64BE, writeUint64BE } from '@protocol/noise/bytes';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const strings = [
  '',
  'a',
  'hello world',
  '{"t":"ping","n":1}',
  'naïve café',
  'Größe — ß, ø, å',
  '日本語のテキスト',
  'emoji: 🙂🚀👩‍💻',
  'surrogate pair at the end: 𝄞',
  'tab\tnewline\nquote"backslash\\',
  'combining: é à',
  'private use: ',
  'U+FFFF boundary: ￿',
];

describe('utf8', () => {
  it('encodes exactly as TextEncoder does', () => {
    for (const text of strings) {
      expect([...utf8Encode(text)], text).toEqual([...encoder.encode(text)]);
    }
  });

  it('decodes exactly as TextDecoder does', () => {
    for (const text of strings) {
      expect(utf8Decode(encoder.encode(text)), text).toBe(text);
    }
  });

  it('agrees with TextEncoder on every BMP code point', () => {
    // The cheapest way to be sure about the 2-byte and 3-byte boundaries, lone surrogates included.
    let mismatches = 0;
    for (let cp = 0; cp < 0x10000; cp++) {
      const text = String.fromCharCode(cp);
      if (!equalBytes(utf8Encode(text), encoder.encode(text))) mismatches++;
    }
    expect(mismatches).toBe(0);
  });

  it('agrees with TextEncoder on astral code points', () => {
    let mismatches = 0;
    for (let cp = 0x10000; cp <= 0x10ffff; cp += 977) {
      const text = String.fromCodePoint(cp);
      if (!equalBytes(utf8Encode(text), encoder.encode(text))) mismatches++;
    }
    expect(mismatches).toBe(0);
  });

  it('replaces a lone surrogate rather than emitting nonsense', () => {
    for (const text of ['\uD800', 'before \uDC00 after', '\uD83D not a pair']) {
      expect([...utf8Encode(text)], text).toEqual([...encoder.encode(text)]);
    }
  });

  it('survives malformed input the way TextDecoder does, without throwing', () => {
    const malformed: number[][] = [
      [0x80],
      [0xc0, 0x80],
      [0xe0, 0x80, 0x80],
      [0xed, 0xa0, 0x80],
      [0xf5, 0x80, 0x80, 0x80],
      [0xf0, 0x9f],
      [0x41, 0xff, 0x42],
    ];
    for (const bytes of malformed) {
      const decoded = utf8Decode(new Uint8Array(bytes));
      expect(typeof decoded).toBe('string');
      // Not a byte-for-byte match with TextDecoder's error recovery, which is a spec of its own; what matters is that a malformed
      // body cannot throw out of the record layer and that it stays obviously broken for the JSON.parse that follows.
      expect(decoded).toContain('�');
    }
  });

  it('round-trips a megabyte without blowing the stack', () => {
    const text = 'the quick brown fox — 日本 🙂 '.repeat(40000);
    expect(utf8Decode(utf8Encode(text))).toBe(text);
    expect(decoder.decode(utf8Encode(text))).toBe(text);
  });
});

describe('base64url', () => {
  it('encodes as Buffer does, unpadded', () => {
    for (let length = 0; length < 40; length++) {
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) bytes[i] = (i * 37 + length) & 0xff;
      expect(toBase64Url(bytes), `length ${length}`).toBe(Buffer.from(bytes).toString('base64url'));
      expect([...fromBase64Url(toBase64Url(bytes))!]).toEqual([...bytes]);
    }
  });

  it('refuses a bad character, a bad length and non-zero trailing bits', () => {
    expect(fromBase64Url('A')).toBeNull();
    expect(fromBase64Url('AAAA=')).toBeNull();
    expect(fromBase64Url('AA+/')).toBeNull();
    expect(fromBase64Url('a b')).toBeNull();
    // 'AB' would decode to one byte plus four set bits that no encoder would have produced.
    expect(fromBase64Url('AB')).toBeNull();
    expect([...fromBase64Url('AA')!]).toEqual([0]);
  });
});

describe('big-endian counters', () => {
  it('round-trips the values the header can hold', () => {
    for (const value of [0, 1, 255, 256, 65535, 2 ** 24, 2 ** 32 - 1, 2 ** 32, 2 ** 40, 2 ** 48 - 1]) {
      const out = new Uint8Array(8);
      writeUint64BE(out, 0, value);
      expect(readUint64BE(out, 0), String(value)).toBe(value);
    }
  });

  it('refuses a counter at or above 2^48, rather than returning a lossy double', () => {
    const out = new Uint8Array(8);
    writeUint64BE(out, 0, 2 ** 48);
    expect(readUint64BE(out, 0)).toBeNull();
    expect(readUint64BE(new Uint8Array(8).fill(0xff), 0)).toBeNull();
  });
});
