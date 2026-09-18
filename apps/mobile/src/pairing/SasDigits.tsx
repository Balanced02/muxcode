// The six digits, one per tile, as the canvas sets them: 38×52 cells of `surface3` behind a `borderStrong` hairline, inside a
// `surface2` box, the figures in Geist Mono 26/600 (`digit`).
//
// Never masked and never grouped three-and-three here: they are read off this screen and typed **at the Mac** (docs/REMOTE.md
// §4.2), and one cell per figure is what keeps a 9 from a 0 at arm's length while the other hand is on the Mac's keyboard.
//
// The whole row is one accessibility element, labelled with the digits spaced out: "four one nine eight zero two" read as a
// single number is unusable by ear, and six separately focusable tiles are six swipes.

import { StyleSheet, View } from 'react-native';

import { Text } from '../components/Text';
import { useTheme } from '../theme/ThemeProvider';

export function SasDigits({ sas }: { sas: string }) {
  const theme = useTheme();
  const digits = sas.split('');
  return (
    <View
      accessible
      accessibilityLabel={digits.join(' ')}
      style={[
        styles.box,
        {
          backgroundColor: theme.colours.surface2,
          borderColor: theme.colours.border,
          borderRadius: theme.radii.modal,
          gap: theme.space.md,
        },
      ]}
    >
      {digits.map((digit, index) => (
        <View
          // The digits repeat — 4 1 9 2 0 6 has no unique key in it — so the position is the identity.
          key={index}
          style={[
            styles.cell,
            { backgroundColor: theme.colours.surface3, borderColor: theme.colours.borderStrong, borderRadius: theme.radii.control },
          ]}
        >
          <Text variant="digit">{digit}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexDirection: 'row', paddingVertical: 16, paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth },
  // `flexShrink`, because six 38 pt cells and their gaps are 296 pt: they fit a 393 pt frame with room to spare and a 320 pt
  // one only if they may give a little.
  cell: { width: 38, height: 52, flexShrink: 1, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
});
