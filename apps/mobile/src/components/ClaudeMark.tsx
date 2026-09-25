// Claude's mark: the clay asterisk in a rounded square (the phone parity samples' "claude-mark"). It stands beside what Claude said
// on an Inbox card and heads the lead session's tile on the Agents wall — the session itself, as opposed to one of its agents, whose
// marks are circles.

import Asterisk from 'lucide-react-native/icons/asterisk';
import { StyleSheet, View } from 'react-native';

import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';

export function ClaudeMark({ size = 20 }: { size?: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.mark,
        {
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.3),
          backgroundColor: alpha(theme.colours.primary, 18),
          borderColor: alpha(theme.colours.primary, 45),
        },
      ]}
    >
      <Asterisk size={Math.round(size * 0.62)} strokeWidth={2.4} color={theme.colours.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
});
