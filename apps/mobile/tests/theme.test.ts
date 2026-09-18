// The design system, checked where it can be checked without a device: the token sets, the colour arithmetic that replaces
// CSS's color-mix, and the type scale's conversion from ratios to points.
//
// Only the pure modules are imported. ThemeProvider, Glass, Screen and Text need React Native and are deliberately out of
// scope here (see vitest.config.ts).

import { describe, expect, it } from 'vitest';

import { alpha, mix, parseHex, toHex } from '@mobile/theme/colour';
import { darkTheme, lightTheme, themeFor } from '@mobile/theme/theme';
import { colours, radii, space } from '@mobile/theme/tokens';
import { REQUIRED_FONT_FAMILIES, fontFamilies, typeScale } from '@mobile/theme/typography';

describe('colour arithmetic', () => {
  it('parses both hex forms', () => {
    expect(parseHex('#D97757')).toEqual({ r: 0xd9, g: 0x77, b: 0x57 });
    expect(parseHex('#abc')).toEqual({ r: 0xaa, g: 0xbb, b: 0xcc });
    expect(toHex(parseHex('#0d0e10'))).toBe('#0d0e10');
    expect(() => parseHex('rebeccapurple')).toThrow();
  });

  it('mixes like color-mix(in srgb, a p%, b)', () => {
    expect(mix('#ffffff', '#000000', 100)).toBe('#ffffff');
    expect(mix('#ffffff', '#000000', 0)).toBe('#000000');
    expect(mix('#ffffff', '#000000', 50)).toBe('#808080');
  });

  it('writes alpha as rgba, so it composites over whatever is behind', () => {
    expect(alpha('#D97757', 60)).toBe('rgba(217, 119, 87, 0.6)');
    expect(alpha('#D97757', 0)).toBe('rgba(217, 119, 87, 0)');
  });
});

describe('tokens', () => {
  it('has every token in both themes', () => {
    expect(Object.keys(colours.light).sort()).toEqual(Object.keys(colours.dark).sort());
  });

  it('is dark-first: anything but an explicit light preference resolves to dark', () => {
    expect(themeFor('light')).toBe(lightTheme);
    expect(themeFor('dark')).toBe(darkTheme);
    expect(themeFor(null)).toBe(darkTheme);
    expect(themeFor(undefined)).toBe(darkTheme);
  });

  it('keeps DESIGN §2’s radii', () => {
    expect(radii).toMatchObject({ chip: 6, control: 8, input: 9, card: 10, modal: 12 });
  });

  it('spaces on the steps the design actually uses', () => {
    expect(space['3xl']).toBe(20);
    expect(space['4xl']).toBe(22);
  });

  it('tints an account badge without assuming a background', () => {
    const badge = darkTheme.accountBadge(0);
    // The fill and stroke are the account colour at the theme's percentages, composited — matching the renderer's
    // color-mix(…, transparent).
    expect(badge.fill).toBe('rgba(217, 119, 87, 0.18)');
    expect(badge.stroke).toBe('rgba(217, 119, 87, 0.45)');
    // The label is the colour pulled towards white until it clears 5:1.
    expect(badge.text).toBe(mix('#D97757', '#FFFFFF', 78));
  });

  it('wraps past the sixth account and falls back for a nonsense index', () => {
    expect(darkTheme.accountBadge(6).fill).toBe(darkTheme.accountBadge(0).fill);
    expect(darkTheme.accountBadge(-1).fill).toBe(alpha('#6B6E74', 18));
  });
});

describe('type scale', () => {
  it('turns CSS ratios into React Native points', () => {
    // DESIGN §3: transcript body is 13.5 / 400 at line-height 1.55. The points are rounded to two decimals, so these are
    // close rather than exact — the rounding is the thing being asserted as much as the ratio.
    expect(typeScale.transcript.fontSize).toBe(13.5);
    expect(typeScale.transcript.lineHeight).toBeCloseTo(13.5 * 1.55, 1);
    expect(typeScale.transcript.lineHeight).toBe(20.93);
    // …and 0.06em of tracking on a 10.5 px section label.
    expect(typeScale.section.letterSpacing).toBeCloseTo(10.5 * 0.06, 2);
    expect(typeScale.section.textTransform).toBe('uppercase');
  });

  it('carries a family per weight, never a fontWeight (the Geist faces are static)', () => {
    for (const role of Object.values(typeScale)) {
      expect(REQUIRED_FONT_FAMILIES).toContain(role.fontFamily);
      expect(role).not.toHaveProperty('fontWeight');
    }
  });

  it('asks for exactly the six faces fonts.ts loads', () => {
    expect([...REQUIRED_FONT_FAMILIES].sort()).toEqual(
      [
        fontFamilies.sans.regular,
        fontFamilies.sans.medium,
        fontFamilies.sans.semibold,
        fontFamilies.mono.regular,
        fontFamilies.mono.medium,
        fontFamilies.mono.semibold,
      ].sort(),
    );
  });

  it('names a colour token every role can resolve', () => {
    for (const role of Object.values(typeScale)) {
      expect(colours.dark).toHaveProperty(role.colour);
      expect(colours.light).toHaveProperty(role.colour);
    }
  });
});
