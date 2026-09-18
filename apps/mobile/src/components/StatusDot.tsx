// The leading status mark of a session row (DESIGN §0 R1): a filled dot in the status colour, pulsing while the session runs.
//
// The phone canvas draws it at 8 pt in a session row and at 6 pt beside the branch in a transcript header, in four colours a
// glance can tell apart: grey for idle, green for running, amber for awaiting you, purple for a worktree session under review.
// Which colour belongs to which state is not decided here — it is SESSION_TONE_COLOUR in tones.ts, shared with the banners.
//
// The pulse is a real signal, not decoration: a still amber dot and a still green dot look alike at a glance on a phone held
// at arm's length, and "is it still going" is the question this screen exists to answer. It runs on the native driver, so a
// screen full of running sessions costs nothing on the JS thread — and it stops when the session does.

import { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import type { SessionTone } from '../session/status';
import { useTheme } from '../theme/ThemeProvider';
import { SESSION_TONE_COLOUR } from './tones';

/** A session row's dot. Pass 6 for the smaller one a transcript header carries. */
const SIZE = 8;

export interface StatusDotProps {
  tone: SessionTone;
  label?: string;
  /** The dot's diameter in points. Defaults to the canvas's 8. */
  size?: number;
  /**
   * Whether to centre the dot in a box 4 pt wider than itself. A session row wants it: the row sets a 10 pt gap and the 2 pt of
   * padding either side make the canvas's 12. A run of inline text does not — there the box turns the gap the caller asked for
   * into a gap 2 pt wider, and the mark drifts away from the word it belongs to.
   */
  padded?: boolean;
}

export function StatusDot({ tone, label, size = SIZE, padded = true }: StatusDotProps) {
  const theme = useTheme();
  const colour = theme.colours[SESSION_TONE_COLOUR[tone]];
  const pulse = useRef(new Animated.Value(1)).current;
  const running = tone === 'running';

  useEffect(() => {
    if (!running) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.35, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [running, pulse]);

  return (
    <View
      style={[styles.box, { width: padded ? size + 4 : size, height: padded ? size + 4 : size }]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
    >
      <Animated.View
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colour, opacity: running ? pulse : 1 }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
});
