// Text in one of the design's roles (docs/DESIGN.md §3), never with a loose fontSize.
//
// `variant`, not `role`: React Native's own TextProps already has a `role` (the ARIA one), and shadowing it would quietly cost
// the accessibility prop.

import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';
import type { ColourTokens } from '../theme/tokens';
import type { TypeRole } from '../theme/typography';

export interface TextProps extends RNTextProps {
  variant?: TypeRole;
  /** Overrides the role's own colour. Still a token: a screen never writes a hex. */
  tone?: keyof ColourTokens;
}

export function Text({ variant = 'ui', tone, style, ...rest }: TextProps) {
  const theme = useTheme();
  const { colour, ...typeStyle } = theme.type[variant];
  return <RNText style={[typeStyle, { color: theme.colours[tone ?? colour] }, style]} {...rest} />;
}
