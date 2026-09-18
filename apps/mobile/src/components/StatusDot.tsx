// The leading status mark of a session row (DESIGN §0 R1): a 7 px dot in the status colour, pulsing while the session runs.
//
// The pulse is a real signal, not decoration: a still amber dot and a still green dot look alike at a glance on a phone held
// at arm's length, and "is it still going" is the question this screen exists to answer. It runs on the native driver, so a
// screen full of running sessions costs nothing on the JS thread — and it stops when the session does.

import { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import type { SessionTone } from '../session/status';
import { useTheme } from '../theme/ThemeProvider';
import { SESSION_TONE_COLOUR } from './tones';

const SIZE = 7;

export function StatusDot({ tone, label }: { tone: SessionTone; label?: string }) {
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
    <View style={styles.box} accessible accessibilityRole="image" accessibilityLabel={label}>
      <Animated.View style={[styles.dot, { backgroundColor: colour, opacity: running ? pulse : 1 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { width: SIZE + 4, height: SIZE + 4, alignItems: 'center', justifyContent: 'center' },
  dot: { width: SIZE, height: SIZE, borderRadius: SIZE / 2 },
});
