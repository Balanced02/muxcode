// A bordered surface (DESIGN §2 radii, §4 cards). One component so every list, banner and transcript card shares a radius and
// a hairline, rather than each screen re-deriving them from the tokens.

import { StyleSheet, View, type ViewProps } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';
import type { ColourTokens } from '../theme/tokens';

export interface CardProps extends ViewProps {
  /** `surface` for a list card, `toolCard` for a transcript card, `inset` for output. */
  fill?: keyof ColourTokens;
  /**
   * Defaults to `borderSoft` (#1F2126): on the phone canvas a card sitting on the page carries the quiet hairline, and the
   * louder `border` (#27292E) is kept for chrome that has to separate two surfaces — a sheet, the tab bar, a field.
   */
  border?: keyof ColourTokens;
  radius?: number;
  /** A coloured 2 px bar down the left edge (a limit card, a permission banner). */
  accent?: string;
}

export function Card({ fill = 'surface', border = 'borderSoft', radius, accent, style, children, ...rest }: CardProps) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.colours[fill],
          borderColor: theme.colours[border],
          borderRadius: radius ?? theme.radii.card,
          ...(accent ? { borderLeftWidth: 2, borderLeftColor: accent } : {}),
        },
        style,
      ]}
      {...rest}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
});
