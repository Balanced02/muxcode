// Hold to confirm (docs/REMOTE.md §3.4: "hold-to-allow on a dangerous call with the full, never-truncated command visible").
//
// A tap is one muscle twitch, and the thumb that scrolls a transcript is over the buttons. So a call that writes, deletes or runs
// a command is held for a second, with the bar filling under the label — the delay is not the point, noticing is. Deny is never
// held: the safe direction stays one tap.
//
// The fill is animated off the native driver because it animates `width`, which the native driver cannot carry. One element, one
// second, only while a thumb is down: the cost is a frame's layout, and the alternative (a scaleX with a hand-rolled origin) is
// three transforms nobody can read.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, View } from 'react-native';

import { TOUCH_TARGET } from '../components/Button';
import { Text } from '../components/Text';
import { useTheme } from '../theme/ThemeProvider';

/** Long enough to be a decision, short enough not to be a chore. */
export const HOLD_MS = 1_000;

export interface HoldToConfirmProps {
  label: string;
  /** What it says while the thumb is down. */
  holdingLabel?: string;
  disabled?: boolean;
  busy?: boolean;
  onConfirm(): void;
  durationMs?: number;
}

export function HoldToConfirm({ label, holdingLabel = 'Keep holding…', disabled, busy, onConfirm, durationMs = HOLD_MS }: HoldToConfirmProps) {
  const theme = useTheme();
  const progress = useRef(new Animated.Value(0)).current;
  const [holding, setHolding] = useState(false);
  const off = disabled || busy;

  // The confirm must not fire after the card has gone: a request answered elsewhere unmounts this while a thumb is still down.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const reset = useCallback(() => {
    setHolding(false);
    progress.stopAnimation(() => {
      Animated.timing(progress, { toValue: 0, duration: theme.motion.fast, easing: Easing.out(Easing.quad), useNativeDriver: false }).start();
    });
  }, [progress, theme.motion.fast]);

  const start = useCallback(() => {
    if (off) return;
    setHolding(true);
    progress.setValue(0);
    Animated.timing(progress, { toValue: 1, duration: durationMs, easing: Easing.linear, useNativeDriver: false }).start(({ finished }) => {
      if (!finished || !live.current) return;
      setHolding(false);
      progress.setValue(0);
      onConfirm();
    });
  }, [durationMs, off, onConfirm, progress]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      accessibilityLabel={label}
      accessibilityHint="Press and hold for a second to confirm."
      // VoiceOver cannot hold a button. Its double tap is the same deliberate act, so it confirms directly rather than leaving the
      // control unusable — the hold is a speed bump for a thumb, not a security boundary (§3.4).
      accessibilityActions={ACTIONS}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'activate' && !off) onConfirm();
      }}
      disabled={off}
      onPressIn={start}
      onPressOut={reset}
      style={[styles.button, { borderRadius: theme.radii.control, borderColor: theme.colours.warningBorder, backgroundColor: theme.colours.surface2, opacity: off ? 0.55 : 1 }]}
    >
      <Animated.View
        aria-hidden
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: theme.colours.warning,
            opacity: 0.28,
            width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
          },
        ]}
      />
      <View style={styles.body}>
        <Text variant="ui" style={{ color: theme.colours.warningText }} numberOfLines={1}>
          {holding ? holdingLabel : label}
        </Text>
      </View>
    </Pressable>
  );
}

const ACTIONS = [{ name: 'activate', label: 'Confirm' }];

const styles = StyleSheet.create({
  button: { minHeight: TOUCH_TARGET, justifyContent: 'center', paddingHorizontal: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  body: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
});
