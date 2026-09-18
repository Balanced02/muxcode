// Test-only byte helpers. The package's own sources deliberately have no hex codec (nothing on the wire is hex), so the vector
// tests bring their own rather than widening the shipped surface.

export function hex(text: string): Uint8Array {
  if (text.length % 2 !== 0) throw new Error(`odd hex length: ${text.length}`);
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * A deterministic stand-in for the injected `randomBytes`: byte i of call n is `seed + n*97 + i`. Tests that need a *specific* key
 * pass it in directly; this exists so a handshake can run twice and produce the same bytes, which is what makes a replay or a
 * tamper test reproducible.
 */
export function counterRandom(seed = 1): (n: number) => Uint8Array {
  let call = 0;
  return (n: number) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (seed + call * 97 + i) & 0xff;
    call++;
    return out;
  };
}
