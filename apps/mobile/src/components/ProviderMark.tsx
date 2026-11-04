// The mark of the agent a session's words are from (DESIGN §6.1, §6.22): ClaudeMark for Claude, for Grok a neutral tile of the same
// size and radius, `surface3` holding a "G" in `text2` at half its side — the account pip's glyph (DESIGN §2), the desktop's own
// ProviderMark, an in-house mark and never xAI's logo. Copilot is the same tile with a small square and no letter, never a GitHub mark;
// Codex with a small diamond, never an OpenAI mark.

import { StyleSheet, View } from 'react-native';

import type { AgentProvider } from '@shared/providers';

import { useTheme } from '../theme/ThemeProvider';
import { ClaudeMark } from './ClaudeMark';
import { Text } from './Text';

export function ProviderMark({ provider, size = 20 }: { provider: AgentProvider; size?: number }) {
  const theme = useTheme();
  if (provider === 'copilot' || provider === 'codex') {
    const inner = Math.max(4, Math.round(size * 0.38));
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        testID={`provider-mark-${provider}`}
        style={[styles.mark, { width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: theme.colours.surface3 }]}
      >
        <View style={{ width: inner, height: inner, borderRadius: provider === 'codex' ? 1 : 2, backgroundColor: theme.colours.text2, ...(provider === 'codex' ? { transform: [{ rotate: '45deg' }] } : {}) }} />
      </View>
    );
  }
  if (provider !== 'grok') return <ClaudeMark size={size} />;
  const glyph = Math.round(size * 0.5);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID="provider-mark-grok"
      style={[styles.mark, { width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: theme.colours.surface3 }]}
    >
      <Text style={{ color: theme.colours.text2, fontFamily: theme.fonts.sans.semibold, fontSize: glyph, lineHeight: glyph + 1 }}>G</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { alignItems: 'center', justifyContent: 'center' },
});
