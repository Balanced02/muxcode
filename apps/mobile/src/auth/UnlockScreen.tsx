// The Face ID gate, as the canvas draws it: a full-bleed `bg`, the app's own tile, its name, a face, one bare terracotta button,
// and a line along the bottom about what this gate is and is not (design frame s04).
//
// Presentation only — every word and every decision is `unlockCopy.ts`, and the state it is drawn from is `UnlockScreen`'s
// container, `UnlockGate.tsx`. Nothing here reads the vault, the store or the clock.
//
// The canvas's own measurements, for the record: a 44 pt tile at radius 10 in `surface2` over a `border` hairline, a 9 pt
// terracotta dot inside it, 22 pt between every element of the stack, a 64 pt glyph, and a 12 px line in `text4` at 1.5 in a
// 40 pt gutter. Two of those come from the theme's named roles rather than from here: the title is `pageTitle` (22/600, where
// the canvas drew 20 — the theme has no 20 and one step of the scale is cheaper than a new role), and the bottom line is
// `secondary` in `text4`, which is 12/18 in #55585E, value for value what the canvas asks for.

import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../components/Button';
import { Text } from '../components/Text';
import { useTheme } from '../theme/ThemeProvider';
import { UNLOCK_FOOTNOTE, type UnlockCopy } from './unlockCopy';

export interface UnlockScreenProps {
  copy: UnlockCopy;
  /** The button. While the system sheet is up this is still live, because the store's own one-at-a-time guard makes a second
   *  tap a no-op — a button that is drawn and does nothing when pressed is worse than one that asks again. */
  onAct(): void;
}

/** The tile's side, its dot, and the glyph. Named here because they are this screen's drawing and nothing else's. */
const TILE = 44;
const DOT = 9;
const GLYPH = 64;
/** The canvas's stack gap and its bottom gutter. */
const STACK_GAP = 22;
const FOOT_GUTTER = 40;

export function UnlockScreen({ copy, onAct }: UnlockScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <View
      // Opaque, over everything: until the key opens there is no session, no transcript and no approval to see behind it, and a
      // screen reader must not reach the tab bar underneath either.
      accessibilityViewIsModal
      // And it swallows the touch. Opaque is not enough on Android, where a ViewGroup passes a touch no child claimed on to the
      // next child *underneath* — which here is the tab bar of an app whose key has not been read. The bubble phase, not the
      // capture one, so the button above still wins its own taps.
      onStartShouldSetResponder={() => true}
      style={[StyleSheet.absoluteFill, styles.root, { backgroundColor: theme.colours.bg }]}
    >
      <View style={[styles.stack, { paddingTop: insets.top, paddingHorizontal: theme.layout.gutter }]}>
        <View
          style={[
            styles.tile,
            { backgroundColor: theme.colours.surface2, borderColor: theme.colours.border, borderRadius: theme.radii.card },
          ]}
        >
          <View style={[styles.dot, { backgroundColor: theme.colours.primary }]} />
        </View>

        <Text variant="pageTitle">{copy.title}</Text>

        {/* A face only where a face is the way in. Over "Pair again" it would promise a scan that cannot work: that key is gone,
            and the owner's next move is at the Mac. */}
        {copy.action.does === 'unlock' ? <FaceGlyph colour={theme.colours.text} /> : null}

        {copy.detail ? (
          <View style={styles.words}>
            <Text variant="paragraph" style={styles.centred}>
              {copy.detail}
            </Text>
            {copy.hint ? (
              <Text variant="secondary" tone="text3" style={styles.centred}>
                {copy.hint}
              </Text>
            ) : null}
          </View>
        ) : null}

        <Button variant="link" label={copy.action.label} onPress={onAct} testID="unlock-action" />
      </View>

      <View style={[styles.foot, { paddingBottom: Math.max(insets.bottom + 16, FOOT_GUTTER) }]}>
        <Text variant="secondary" tone="text4" style={styles.centred}>
          {UNLOCK_FOOTNOTE}
        </Text>
      </View>
    </View>
  );
}

/**
 * The canvas's own Face ID mark: four bracket corners, two eyes and a smile, at the weight it draws them (2.5 on the frame,
 * 2 on the smile). lucide's `ScanFace` is the same shape at twice the stroke; this is the design's, traced.
 */
function FaceGlyph({ colour }: { colour: string }) {
  return (
    <View accessibilityRole="image" accessibilityLabel="Face ID">
      <Svg width={GLYPH} height={GLYPH} viewBox="0 0 64 64">
        <Path d="M6 20V12a6 6 0 0 1 6-6h8" stroke={colour} strokeWidth={2.5} fill="none" strokeLinecap="round" />
        <Path d="M58 20V12a6 6 0 0 0-6-6h-8" stroke={colour} strokeWidth={2.5} fill="none" strokeLinecap="round" />
        <Path d="M6 44v8a6 6 0 0 0 6 6h8" stroke={colour} strokeWidth={2.5} fill="none" strokeLinecap="round" />
        <Path d="M58 44v8a6 6 0 0 1-6 6h-8" stroke={colour} strokeWidth={2.5} fill="none" strokeLinecap="round" />
        <Circle cx={24} cy={26} r={2} fill={colour} />
        <Circle cx={40} cy={26} r={2} fill={colour} />
        <Path d="M24 36c2.5 2 5.5 3 8 3s5.5-1 8-3" stroke={colour} strokeWidth={2} fill="none" strokeLinecap="round" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { justifyContent: 'space-between' },
  stack: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: STACK_GAP },
  tile: { width: TILE, height: TILE, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
  // Tighter than the stack's own gap: the two lines are one paragraph, not two elements of the composition.
  words: { gap: 8, maxWidth: 320 },
  centred: { textAlign: 'center' },
  foot: { paddingHorizontal: FOOT_GUTTER },
});
