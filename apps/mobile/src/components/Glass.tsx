// A translucent surface, drawn with whatever the device can actually do.
//
// Three renderings, one API (docs/REMOTE.md §7: the phone may look richer than the desktop):
//
//   1. **iOS 26 and later** — `expo-glass-effect`'s `GlassView`: real Liquid Glass, which refracts and specularly highlights
//      what moves behind it. `isLiquidGlassAvailable()` decides, at runtime, per device.
//   2. **Older iOS** — `expo-blur`'s `BlurView`: a UIVisualEffectView, which is the same idea a generation back.
//   3. **Android, and any iOS where the owner has asked for reduced transparency** — a solid token colour. Not a degraded
//      blur: a flat `chrome` surface is exactly what the desktop draws, and it is legible everywhere.
//
// **Where this may be used.** Floating chrome only — a tab bar, a toolbar that hangs over a scrolling list, a sheet's header.
// Never behind dense transcript text: a transcript is the thing the phone exists to read (phase 4), and text over a live blur
// loses contrast the moment something light scrolls under it. Put transcript text on `bg` and keep glass to the edges.

import { BlurView } from 'expo-blur';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform, View, type ViewProps } from 'react-native';

import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { ColourTokens } from '../theme/tokens';

/**
 * The single prop that decides how much the surface separates from what is behind it.
 *
 * - `thin` — a hint of separation. A toolbar over its own scrolling content.
 * - `regular` — the default. The tab bar, a sheet's header.
 * - `thick` — near-opaque. A sheet over a busy screen, where the content behind should stop competing.
 */
export type GlassIntensity = 'thin' | 'regular' | 'thick';

interface GlassSpec {
  /** iOS 26: Liquid Glass's own two styles. `clear` lets more through, `regular` does the adaptive tinting. */
  glass: 'clear' | 'regular';
  /** Older iOS: UIVisualEffectView strength, 1–100. */
  blur: number;
  /** The wash under the blur, so contrast holds when what is behind is very light or very dark. */
  washPercent: number;
  /** The token used when there is no translucency at all. */
  solid: keyof ColourTokens;
}

const SPEC: Readonly<Record<GlassIntensity, GlassSpec>> = Object.freeze({
  thin: { glass: 'clear', blur: 24, washPercent: 35, solid: 'chrome' },
  regular: { glass: 'regular', blur: 52, washPercent: 55, solid: 'chrome' },
  thick: { glass: 'regular', blur: 82, washPercent: 78, solid: 'elevated' },
});

// An OS-version capability, fixed for the life of the process, so it is read once rather than on every render.
const LIQUID_GLASS = Platform.OS === 'ios' && isLiquidGlassAvailable();

/**
 * Settings › Accessibility › Reduce Transparency. Honouring it is not decoration: the owner has said, at the OS level, that
 * translucent chrome is hard for them to read, and a blurred tab bar is precisely what they turned off.
 */
function useReduceTransparency(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceTransparencyEnabled().then((value) => {
      if (live) setReduced(value);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setReduced);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}

export interface GlassProps extends ViewProps {
  intensity?: GlassIntensity;
}

export function Glass({ intensity = 'regular', style, children, ...rest }: GlassProps) {
  const theme = useTheme();
  const reduceTransparency = useReduceTransparency();
  const spec = SPEC[intensity];

  if (Platform.OS !== 'ios' || reduceTransparency) {
    return (
      <View style={[{ backgroundColor: theme.colours[spec.solid] }, style]} {...rest}>
        {children}
      </View>
    );
  }

  if (LIQUID_GLASS) {
    return (
      // `colorScheme` rather than 'auto': the app has its own Light/Dark/System setting, and glass that follows the system
      // while the app follows the owner's choice is the one place the two visibly disagree.
      <GlassView
        glassEffectStyle={spec.glass}
        colorScheme={theme.isDark ? 'dark' : 'light'}
        style={style}
        {...rest}
      >
        {children}
      </GlassView>
    );
  }

  return (
    <BlurView
      intensity={spec.blur}
      tint={theme.isDark ? 'dark' : 'light'}
      // The wash is the contrast floor. A UIVisualEffectView over a white photo is still bright, and the design's text tones
      // are drawn for `chrome`, not for whatever happens to be scrolling past.
      style={[{ backgroundColor: alpha(theme.colours[spec.solid], spec.washPercent) }, style]}
      {...rest}
    >
      {children}
    </BlurView>
  );
}
