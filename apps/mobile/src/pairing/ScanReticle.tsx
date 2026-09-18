// The scanner's viewfinder: a dimmed camera with four terracotta corner brackets around the square the QR has to land in.
//
// Four brackets rather than a full outline, because the frame is a hint and not a mask: expo-camera reads the code wherever it
// appears in the frame, and a closed rectangle would promise that only what is inside it counts.
//
// The paths are the design canvas's own (a 36×36 corner, a 4 pt inner radius, a 2.5 pt stroke with round caps), laid over a
// 240 pt square. `react-native-svg` is already a dependency — lucide-react-native draws through it — so this is no new module.

import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { useTheme } from '../theme/ThemeProvider';

/**
 * The veil over the camera. 0.55, not the `scrim` token's 0.72: a scanner is the one screen where the owner has to *see*
 * through the dim to aim, and the canvas dims it exactly this far. It is a single named constant rather than a hex scattered
 * through the screen — see `themeGaps`: the palette has no soft scrim.
 */
export const SCAN_DIM = 'rgba(8, 9, 11, 0.55)';

/** The side of the square the QR should fill, from the canvas. */
export const RETICLE_SIZE = 240;

const CORNER = 36;

/** Each corner's path in its own 36×36 box, clockwise from the top left. */
const CORNERS: readonly { key: string; d: string; style: object }[] = [
  { key: 'tl', d: 'M2 20V6a4 4 0 0 1 4-4h14', style: { top: -1, left: -1 } },
  { key: 'tr', d: 'M34 20V6a4 4 0 0 0-4-4H16', style: { top: -1, right: -1 } },
  { key: 'bl', d: 'M2 16v14a4 4 0 0 0 4 4h14', style: { bottom: -1, left: -1 } },
  { key: 'br', d: 'M34 16v14a4 4 0 0 1-4 4H16', style: { bottom: -1, right: -1 } },
];

export function ScanReticle({ size = RETICLE_SIZE }: { size?: number }) {
  const theme = useTheme();
  return (
    // Decorative: what to do is said in words under it, and a screen reader announcing "image" here would say nothing useful.
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {CORNERS.map((corner) => (
        <Svg key={corner.key} width={CORNER} height={CORNER} viewBox="0 0 36 36" style={[styles.corner, corner.style]}>
          <Path d={corner.d} stroke={theme.colours.primary} strokeWidth={2.5} fill="none" strokeLinecap="round" />
        </Svg>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  corner: { position: 'absolute' },
});
