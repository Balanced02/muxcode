// Colour arithmetic, because React Native has no `color-mix()`.
//
// The renderer expresses a tint as `color-mix(in srgb, var(--mux-success) 12%, var(--mux-terminal))` and an alpha as
// `color-mix(… 60%, transparent)`. On the phone those have to be numbers, so the same two operations live here and are applied
// once, at module load, in tokens.ts. Pure TypeScript with no React Native import, so vitest can check the maths directly.

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** `#abc`, `#aabbcc` and `#AABBCC` all parse. Throws on anything else: a bad token is a build-time mistake, not a runtime colour. */
export function parseHex(hex: string): Rgb {
  const body = hex.startsWith('#') ? hex.slice(1) : hex;
  const full = body.length === 3 ? body.replace(/./g, (c) => c + c) : body;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) throw new Error(`Not a hex colour: ${hex}`);
  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
  };
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
}

export function toHex({ r, g, b }: Rgb): string {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

/**
 * `mix(a, b, 12)` is `color-mix(in srgb, a 12%, b)`: 12 % of `a` over `b`, in plain sRGB, which is what the renderer's tokens
 * mean and therefore what has to be reproduced — not a perceptually nicer space that would give different bytes.
 */
export function mix(a: string, b: string, percentOfA: number): string {
  const weight = Math.max(0, Math.min(100, percentOfA)) / 100;
  const from = parseHex(a);
  const to = parseHex(b);
  return toHex({
    r: from.r * weight + to.r * (1 - weight),
    g: from.g * weight + to.g * (1 - weight),
    b: from.b * weight + to.b * (1 - weight),
  });
}

/**
 * `color-mix(…, transparent)` as an `rgba()` string. React Native accepts `rgba()` everywhere it accepts a colour, and unlike a
 * mix against a surface this one composites at draw time, so a translucent overlay still shows whatever is behind it.
 */
export function alpha(hex: string, percent: number): string {
  const { r, g, b } = parseHex(hex);
  const a = Math.max(0, Math.min(100, percent)) / 100;
  // Three decimals: enough to round-trip the percentages the design uses, short enough to read in a style dump.
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}
