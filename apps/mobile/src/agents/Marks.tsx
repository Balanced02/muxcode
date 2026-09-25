// The Agents wall's small marks (docs/REMOTE.md §7; the d2 samples): an agent's monogram — a circle, so an agent never reads as an
// account, which is a square — its state pill, and the LIVE mark that says the monitors are receiving what the agents do.

import Check from 'lucide-react-native/icons/check';
import { StyleSheet, View } from 'react-native';

import type { NodeTone } from '@shared/agents/viewModel';

import { Text } from '../components/Text';
import { alpha, mix } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { ColourTokens } from '../theme/tokens';

/** A tone as the pill draws it: its wash and its text. `queued` is a dashed outline and no wash. */
export const TONE: Readonly<Record<NodeTone, { fill?: keyof ColourTokens; text: keyof ColourTokens; border?: keyof ColourTokens; dashed?: boolean }>> = {
  active: { fill: 'primarySoft', text: 'primaryText' },
  warning: { fill: 'warningSoft', text: 'warningText', border: 'warningBorder' },
  queued: { text: 'text3', border: 'borderStrong', dashed: true },
  success: { fill: 'successSoft', text: 'successText' },
  error: { fill: 'errorSoft', text: 'errorText' },
  muted: { fill: 'surface2', text: 'text3' },
};

export function AgentMark({ monogram, color, size = 20, ghost = false, done = false }: { monogram: string; color: string; size?: number; ghost?: boolean; done?: boolean }) {
  const theme = useTheme();
  const glyph = size >= 32 ? 11.5 : size >= 24 ? 9.5 : size >= 20 ? 8 : 7;
  const text = mix(color, theme.isDark ? '#FFFFFF' : '#000000', theme.isDark ? 70 : 60);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.mark,
        {
          width: size, height: size, borderRadius: size / 2,
          backgroundColor: alpha(color, ghost ? 8 : 16), borderColor: alpha(color, 60), borderStyle: ghost ? 'dashed' : 'solid',
          opacity: ghost ? 0.7 : 1,
        },
      ]}
    >
      <Text style={{ color: text, fontFamily: theme.fonts.sans.semibold, fontSize: glyph }}>{monogram}</Text>
      {done ? (
        <View style={[styles.check, { backgroundColor: theme.colours.success, borderColor: theme.colours.bg }]}>
          <Check size={8} strokeWidth={3.5} color="#FFFFFF" />
        </View>
      ) : null}
    </View>
  );
}

export function StatePill({ label, tone, dot }: { label: string; tone: NodeTone; dot?: boolean }) {
  const theme = useTheme();
  const t = TONE[tone];
  return (
    <View
      style={[
        styles.pill,
        {
          backgroundColor: t.fill ? theme.colours[t.fill] : 'transparent',
          borderColor: t.border ? theme.colours[t.border] : 'transparent',
          borderWidth: t.border ? (t.dashed ? 1 : StyleSheet.hairlineWidth) : 0,
          borderStyle: t.dashed ? 'dashed' : 'solid',
        },
      ]}
    >
      {dot ? <View style={[styles.pillDot, { backgroundColor: theme.colours[t.text] }]} /> : null}
      <Text variant="badge" tone={t.text} style={styles.pillText}>{label}</Text>
    </View>
  );
}

/** "● LIVE": the clay dot with its halo. Drawn only while the phone really is receiving the agents' activity. */
export function LiveMark() {
  const theme = useTheme();
  return (
    <View style={styles.live} accessible accessibilityLabel="Live">
      <View style={[styles.liveHalo, { backgroundColor: alpha(theme.colours.primary, 18) }]}>
        <View style={[styles.liveDot, { backgroundColor: theme.colours.primary }]} />
      </View>
      <Text variant="tag" tone="primaryText">Live</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  check: { position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 20, paddingHorizontal: 7, borderRadius: 999 },
  pillDot: { width: 6, height: 6, borderRadius: 3 },
  pillText: { fontSize: 10.5 },
  live: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  liveHalo: { width: 12, height: 12, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  liveDot: { width: 6, height: 6, borderRadius: 3 },
});
