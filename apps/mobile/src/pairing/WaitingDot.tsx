// The grey dot beside "Waiting on your Mac…": 6 pt, breathing between full and 35 % opacity on a 1.2 s ease-in-out loop.
//
// Not `StatusDot`: that one carries a session's *state* in its colour and only pulses when a session is running. This is the
// canvas's own pairing dot — one neutral colour, and the pulse is the whole of its meaning, which is "this is still live and
// the wait is normal". It runs on the native driver, so the screen it sits on stays free to receive the handshake.

import { useEffect, useRef } from 'react';
import { Animated, Easing } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';

const SIZE = 6;
/** The canvas's `@keyframes dotPulse`: 1.2 s for the round trip, so 600 ms each way. */
const HALF_CYCLE = 600;

export function WaitingDot({ size = SIZE }: { size?: number }) {
  const theme = useTheme();
  const pulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.35, duration: HALF_CYCLE, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: HALF_CYCLE, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <Animated.View
      // The sentence beside it already says what it means; announced on its own it would only be "image".
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: theme.colours.text2, opacity: pulse }}
    />
  );
}
