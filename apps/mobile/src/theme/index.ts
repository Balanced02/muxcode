// The design system's public surface. Screens import from '@mobile/theme', never from the individual modules, so the tokens can
// be reorganised without touching the app.

export { alpha, mix, parseHex, toHex, type Rgb } from './colour';
export { useMuxFonts, FONT_MAP } from './fonts';
export { darkTheme, lightTheme, themeFor, type AccountBadgeStyle, type SchemeHint, type Theme } from './theme';
export { ThemeProvider, useTheme, type ThemePreference, type ThemeProviderProps } from './ThemeProvider';
export {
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
export {
  fontFamilies,
  REQUIRED_FONT_FAMILIES,
  typeScale,
  type TypeRole,
  type TypeStyle,
} from './typography';
