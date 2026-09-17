// Account colour tints (DESIGN §2): monogram fill = account colour at ~18 % over the surface, stroke ~45 %, text lifted toward
// white (dark) / black (light). Percentages come from CSS variables so the light theme can soften them.

import type { CSSProperties } from 'react';
import { ACCOUNT_COLORS } from '@shared/accounts';

/** Fallback when an account has no colour (unknown/removed account). */
export const NEUTRAL_ACCOUNT_COLOR = '#6B6E74';

export function accountFill(color: string): string {
  return `color-mix(in srgb, ${color} var(--mux-account-fill-pct), transparent)`;
}
export function accountStroke(color: string, pct = 'var(--mux-account-stroke-pct)'): string {
  return `color-mix(in srgb, ${color} ${pct}, transparent)`;
}
export function accountText(color: string): string {
  return `color-mix(in srgb, ${color} var(--mux-account-text-pct), var(--mux-account-text-mix))`;
}

/** Inline style for a soft account tile/badge. */
export function accountTintStyle(color: string | undefined, o: { stroke?: boolean } = {}): CSSProperties {
  const c = color || NEUTRAL_ACCOUNT_COLOR;
  return {
    backgroundColor: accountFill(c),
    color: accountText(c),
    ...(o.stroke ? { boxShadow: `inset 0 0 0 1px ${accountStroke(c)}` } : {}),
  };
}

/** Colour for the n-th account (ACCOUNT_COLORS order). */
export function paletteColor(index: number): string {
  return ACCOUNT_COLORS[((index % ACCOUNT_COLORS.length) + ACCOUNT_COLORS.length) % ACCOUNT_COLORS.length]!;
}
