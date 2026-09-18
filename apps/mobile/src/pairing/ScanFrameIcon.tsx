// The glyph on "Scan the code on your Mac": four bracket corners around a small panel — the reticle the next screen draws,
// shrunk to 16×14 so the button says what pressing it turns into.
//
// Drawn rather than taken from lucide, because the canvas's corners are open at a different angle from `scan`'s and the two
// sitting side by side (this button, then the viewfinder) would not match.

import Svg, { Path, Rect } from 'react-native-svg';

/** Defaults to the canvas's 16×14 at the 1.4 pt stroke a 14/600 label sits beside. */
export function ScanFrameIcon({ colour, width = 16, height = 14 }: { colour: string; width?: number; height?: number }) {
  return (
    <Svg width={width} height={height} viewBox="0 0 16 14">
      <Path
        d="M1 4V1h3M15 4V1h-3M1 10v3h3M15 10v3h-3"
        stroke={colour}
        strokeWidth={1.4}
        fill="none"
        strokeLinecap="round"
      />
      <Rect x={4} y={4} width={8} height={6} rx={1} stroke={colour} strokeWidth={1.4} fill="none" />
    </Svg>
  );
}
