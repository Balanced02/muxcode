// The provider pip on an account badge (DESIGN §2, §6.17; ARCHITECTURE §2e): a Grok account's badge carries a small round mark on its
// bottom-right corner, the desktop's own rule — 40 % of the badge, never under 7 points, `surface3` with a `surface` ring, and a neutral
// "G" from 10 points up. Copilot uses the same tile with a small square and no letter, Codex with a small diamond. An in-house mark, never a vendor logo.
// A Claude account's badge has none. Pure, so the phone's tests can read it.

import { runsOnDriver, providerOf, type ProviderTagged } from '@shared/providers';

export interface ProviderPipMetrics {
  /** Side of the round pip, in points. */
  side: number;
  /** How far it hangs past the badge's right and bottom edges. */
  offset: number;
  /** The "G" glyph's size; 0 when the pip is too small to hold one. */
  glyph: number;
}

/** Whether this account's badge carries a provider pip: Grok's "G", Copilot's square or Codex's diamond. A Claude account's badge has none. */
export function hasProviderPip(account: ProviderTagged | null | undefined): boolean {
  const provider = providerOf(account);
  return runsOnDriver(provider);
}

/** Which pip the badge draws. Undefined for Claude. */
export function providerPipKind(account: ProviderTagged | null | undefined): 'grok' | 'copilot' | 'codex' | undefined {
  const provider = providerOf(account);
  return runsOnDriver(provider) ? provider : undefined;
}

/** The pip for a badge of `badgeSide` points. */
export function providerPipMetrics(badgeSide: number): ProviderPipMetrics {
  const side = Math.max(7, Math.round(badgeSide * 0.4));
  return { side, offset: Math.round(side / 3), glyph: side >= 10 ? Math.max(6, Math.round(side * 0.62)) : 0 };
}
