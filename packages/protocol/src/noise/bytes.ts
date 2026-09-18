// Byte helpers for the crypto layer. Pure TS, no host globals.
//
// Why hand-rolled UTF-8 and base64url instead of TextEncoder/atob: this file runs in Electron main, in Hermes on the phone and in
// the headless probe, and Hermes has historically shipped without TextEncoder and with a partial URL implementation. A record layer
// that throws "TextEncoder is not defined" on a phone is a worse outcome than sixty lines of well-tested encoding, and the
// alternative (a polyfill) would be one more thing the mobile build has to remember to load before the first frame is sealed.

/** The empty byte string, shared: Noise passes one to HKDF and to the AEAD often enough for the allocation to be worth avoiding. */
export const EMPTY = new Uint8Array(0);

export function concat(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Length-independent-ish equality: the loop runs over the whole of `a` whatever the contents, so a comparison of two equal-length
 * keys leaks no byte position. A length difference is still visible, which is fine — key and tag lengths are fixed and public.
 */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Overwrite a secret in place. Best effort: JS gives no guarantee the GC has not already copied the buffer. */
export function wipe(bytes: Uint8Array): void {
  bytes.fill(0);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// UTF-8
// ---------------------------------------------------------------------------------------------------------------------------------

/** UTF-8 encode. Lone surrogates become U+FFFD, matching what `TextEncoder` does, so the two never disagree on a frame. */
export function utf8Encode(text: string): Uint8Array {
  // Three bytes per UTF-16 code unit is the worst case: a 4-byte sequence costs two units, so it is 2 bytes per unit.
  const out = new Uint8Array(text.length * 3);
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) {
      out[n++] = cp;
    } else if (cp < 0x800) {
      out[n++] = 0xc0 | (cp >> 6);
      out[n++] = 0x80 | (cp & 0x3f);
    } else if (cp < 0x10000) {
      out[n++] = 0xe0 | (cp >> 12);
      out[n++] = 0x80 | ((cp >> 6) & 0x3f);
      out[n++] = 0x80 | (cp & 0x3f);
    } else {
      out[n++] = 0xf0 | (cp >> 18);
      out[n++] = 0x80 | ((cp >> 12) & 0x3f);
      out[n++] = 0x80 | ((cp >> 6) & 0x3f);
      out[n++] = 0x80 | (cp & 0x3f);
    }
  }
  return out.subarray(0, n);
}

/** UTF-8 decode, with U+FFFD for anything malformed: a decoded frame is JSON.parse'd next, which will reject the garbage. */
export function utf8Decode(bytes: Uint8Array): string {
  const units: number[] = [];
  let out = '';
  const flush = (): void => {
    // Chunked so a 1 MB frame does not spread a million arguments into one call and overflow the stack.
    out += String.fromCharCode.apply(null, units);
    units.length = 0;
  };
  for (let i = 0; i < bytes.length; ) {
    const b0 = bytes[i];
    let cp: number;
    let size: number;
    if (b0 < 0x80) {
      cp = b0;
      size = 1;
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      cp = b0 & 0x1f;
      size = 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      cp = b0 & 0x0f;
      size = 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      cp = b0 & 0x07;
      size = 4;
    } else {
      // 0x80..0xc1 is a stray continuation or an overlong two-byte lead; 0xf5..0xff is out of range.
      units.push(0xfffd);
      i++;
      if (units.length > 4096) flush();
      continue;
    }
    let ok = i + size <= bytes.length;
    if (ok) {
      for (let k = 1; k < size; k++) {
        const b = bytes[i + k];
        if ((b & 0xc0) !== 0x80) {
          ok = false;
          break;
        }
        cp = (cp << 6) | (b & 0x3f);
      }
    }
    // Overlong, surrogate and above-Unicode forms are all rejected rather than round-tripped.
    if (ok && size === 3 && (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff))) ok = false;
    if (ok && size === 4 && (cp < 0x10000 || cp > 0x10ffff)) ok = false;
    if (!ok) {
      units.push(0xfffd);
      i++;
    } else {
      i += size;
      if (cp < 0x10000) {
        units.push(cp);
      } else {
        const v = cp - 0x10000;
        units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
      }
    }
    if (units.length > 4096) flush();
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// base64url — the QR alphabet, so a pairing URL survives a scanner that upper-cases or breaks on '+' and '/'
// ---------------------------------------------------------------------------------------------------------------------------------

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Unpadded base64url: '=' costs QR modules and every consumer here knows the expected length. */
export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64URL[(v >> 18) & 63] + B64URL[(v >> 12) & 63] + B64URL[(v >> 6) & 63] + B64URL[v & 63];
  }
  const left = bytes.length - i;
  if (left === 1) {
    const v = bytes[i] << 16;
    out += B64URL[(v >> 18) & 63] + B64URL[(v >> 12) & 63];
  } else if (left === 2) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64URL[(v >> 18) & 63] + B64URL[(v >> 12) & 63] + B64URL[(v >> 6) & 63];
  }
  return out;
}

/** Strict base64url decode: `null` for a bad character, a bad length or non-zero trailing bits. Never throws. */
export function fromBase64Url(text: string): Uint8Array | null {
  const len = text.length;
  if (len % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let n = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const v = B64URL.indexOf(text[i]);
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  // Leftover bits of a truncated group must be zero, so one byte string has exactly one encoding.
  if (bits > 0 && (acc & ((1 << bits) - 1)) !== 0) return null;
  return out.subarray(0, n);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Big-endian 64-bit counters — the record header's field (crypto.ts)
// ---------------------------------------------------------------------------------------------------------------------------------

/** Write `value` as 8 bytes big-endian. `value` must be a non-negative integer below 2^53 (the caller's limit is far lower). */
export function writeUint64BE(out: Uint8Array, offset: number, value: number): void {
  const hi = Math.floor(value / 0x1_0000_0000);
  const lo = value - hi * 0x1_0000_0000;
  out[offset] = (hi >>> 24) & 0xff;
  out[offset + 1] = (hi >>> 16) & 0xff;
  out[offset + 2] = (hi >>> 8) & 0xff;
  out[offset + 3] = hi & 0xff;
  out[offset + 4] = (lo >>> 24) & 0xff;
  out[offset + 5] = (lo >>> 16) & 0xff;
  out[offset + 6] = (lo >>> 8) & 0xff;
  out[offset + 7] = lo & 0xff;
}

/**
 * Read 8 bytes big-endian, or `null` when the value is 2^48 or more. Returning null rather than a lossy number matters: above 2^53
 * a double cannot represent every integer, so a hostile counter could otherwise round onto the expected one. The wire's own frame
 * limit is 2^48 (crypto.ts), so refusing at that boundary loses nothing.
 */
export function readUint64BE(bytes: Uint8Array, offset: number): number | null {
  if (bytes[offset] !== 0 || bytes[offset + 1] !== 0) return null;
  const hi = (bytes[offset + 2] << 8) | bytes[offset + 3];
  const lo =
    bytes[offset + 4] * 0x100_0000 + (bytes[offset + 5] << 16) + (bytes[offset + 6] << 8) + bytes[offset + 7];
  return hi * 0x1_0000_0000 + lo;
}
