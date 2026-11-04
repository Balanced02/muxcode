// The phone's account badge pip (DESIGN §2, §6.17): a Grok account's badge only, 40 % of the badge, never under 7 points, the "G"
// from 10 points up — the desktop's rule (AccountMonogram).
import { describe, expect, it } from 'vitest';

import { hasProviderPip, providerPipKind, providerPipMetrics } from '../src/components/providerPip';

describe('provider pip', () => {
  it('marks a Grok account with a G, a Copilot account with a square and a Codex account with a diamond; a Claude account has none', () => {
    expect(hasProviderPip({ provider: 'grok' })).toBe(true);
    expect(providerPipKind({ provider: 'grok' })).toBe('grok');
    expect(hasProviderPip({ provider: 'copilot' })).toBe(true);
    expect(providerPipKind({ provider: 'copilot' })).toBe('copilot');
    expect(hasProviderPip({})).toBe(false);
    expect(providerPipKind({})).toBeUndefined();
    expect(hasProviderPip(undefined)).toBe(false);
    expect(hasProviderPip({ provider: 'codex' })).toBe(true);
    expect(providerPipKind({ provider: 'codex' })).toBe('codex');
    expect(hasProviderPip({ provider: 'junk' as never })).toBe(false);
  });

  it("sizes itself off the badge's four tiles", () => {
    expect([18, 24, 32, 36].map((s) => providerPipMetrics(s))).toEqual([
      { side: 7, offset: 2, glyph: 0 },
      { side: 10, offset: 3, glyph: 6 },
      { side: 13, offset: 4, glyph: 8 },
      { side: 14, offset: 5, glyph: 9 },
    ]);
  });
});
