// One theme object, assembled from the tokens. Screens read `useTheme()` and never import the palettes directly, so the light
// theme is a value rather than a set of conditionals scattered through the tree.
//
// Pure TypeScript — no React, no React Native — so a test can assert the light theme has every token the dark one has.

import { ACCOUNT_COLORS } from '@shared/accounts';

import { alpha, mix } from './colour';
import {
  accountBadgeMix,
  borderWidth,
  colours,
  layout,
  motion,
  NEUTRAL_ACCOUNT_COLOUR,
  radii,
  shadows,
  space,
  type AccountBadgeMix,
  type ColourTokens,
  type ShadowToken,
  type ThemeName,
} from './tokens';
import { fontFamilies, typeScale, type TypeRole, type TypeStyle } from './typography';

export interface AccountBadgeStyle {
  fill: string;
  stroke: string;
  text: string;
}

export interface Theme {
  name: ThemeName;
  /** True for dark. Read this instead of comparing `name`, so a third theme would not break every call site. */
  isDark: boolean;
  colours: ColourTokens;
  type: Readonly<Record<TypeRole, TypeStyle>>;
  fonts: typeof fontFamilies;
  radii: typeof radii;
  space: typeof space;
  motion: typeof motion;
  layout: typeof layout;
  borderWidth: number;
  shadows: { modal: ShadowToken; popover: ShadowToken };
  /**
   * The monogram badge for the n-th account, tinted for this theme (DESIGN §2). The colours come from ACCOUNT_COLORS in
   * @shared/accounts — the desktop's list, not a second one — and the index wraps, because a seventh account is a real thing
   * and a crash is not. A negative or non-integer index, and an account with no colour, both fall back to the neutral grey.
   */
  accountBadge(index: number): AccountBadgeStyle;
}

function badgeFor(rule: AccountBadgeMix) {
  return (index: number): AccountBadgeStyle => {
    const length = ACCOUNT_COLORS.length;
    const colour =
      Number.isInteger(index) && index >= 0 ? (ACCOUNT_COLORS[index % length] ?? NEUTRAL_ACCOUNT_COLOUR) : NEUTRAL_ACCOUNT_COLOUR;
    return {
      // The renderer mixes these against `transparent`, so they composite over whatever surface the badge lands on rather than
      // baking in one assumed background. Keep it that way: a badge sits on rows, cards and sheets alike.
      fill: alpha(colour, rule.fillPercent),
      stroke: alpha(colour, rule.strokePercent),
      text: mix(colour, rule.textMix, rule.textPercent),
    };
  };
}

function build(name: ThemeName): Theme {
  return {
    name,
    isDark: name === 'dark',
    colours: colours[name],
    type: typeScale,
    fonts: fontFamilies,
    radii,
    space,
    motion,
    layout,
    borderWidth,
    shadows: shadows[name],
    accountBadge: badgeFor(accountBadgeMix[name]),
  };
}

export const darkTheme: Theme = build('dark');
export const lightTheme: Theme = build('light');

/**
 * Everything React Native's `useColorScheme()` can report. Spelled out as literals rather than imported as
 * `ColorSchemeName`, so this module stays free of React Native (docs/REMOTE.md §7: packages/shared is pure, and the theme is
 * held to the same rule so it can be unit-tested).
 */
export type SchemeHint = ThemeName | 'unspecified' | 'no-preference' | null | undefined;

/**
 * Dark-first: `null` and `'unspecified'` are what a platform reports when it has no preference, and the design's default is
 * dark, so anything that is not explicitly light resolves to dark rather than to the platform's own default of light.
 */
export function themeFor(scheme: SchemeHint): Theme {
  return scheme === 'light' ? lightTheme : darkTheme;
}
