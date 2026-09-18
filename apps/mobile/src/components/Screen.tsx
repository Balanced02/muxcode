// A screen's canvas: the `bg` token, the safe areas that actually matter, and nothing else.
//
// `edges` defaults to top and the two sides. The bottom is deliberately excluded, because the tab bar already inset itself by
// the home indicator — insetting twice leaves a visible band of background under the bar.

import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { StyleSheet, type ViewProps } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';

const DEFAULT_EDGES: readonly Edge[] = ['top', 'left', 'right'];

export interface ScreenProps extends ViewProps {
  edges?: readonly Edge[];
}

export function Screen({ edges = DEFAULT_EDGES, style, children, ...rest }: ScreenProps) {
  const theme = useTheme();
  return (
    <SafeAreaView edges={edges} style={[styles.fill, { backgroundColor: theme.colours.bg }, style]} {...rest}>
      {children}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
