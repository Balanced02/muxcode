// Hold to confirm (docs/REMOTE.md §3.4: "hold-to-allow on a dangerous call with the full, never-truncated command visible").
//
// A tap is one muscle twitch, and the thumb that scrolls a transcript is over the buttons. So a call that writes, deletes or runs
// a command is held for a second, with the bar filling under the label — the delay is not the point, noticing is. Deny is never
// held: the safe direction stays one tap.
//
// The fill is animated off the native driver because it animates `width`, which the native driver cannot carry. One element, one
// second, only while a thumb is down: the cost is a frame's layout, and the alternative (a scaleX with a hand-rolled origin) is
// three transforms nobody can read.
//
// The canvas draws it as the red twin of the Allow beside it: the same 44 pt row button, radius 8, on #212328, but ringed in
// #D65C5C at 1.5 px rather than a hairline, its label at full contrast, and the fill sweeping in from the left at 25 % red. The
// red is the card's red — a held button always sits inside a card the same colour has already outlined.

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
  /** Fills the row it is in — the canvas's "Deny | Hold to allow" pair, each half the card's width. */
  block?: boolean;
  onConfirm(): void;
  durationMs?: number;
}

export function HoldToConfirm({ label, holdingLabel = 'Keep holding…', disabled, busy, block, onConfirm, durationMs = HOLD_MS }: HoldToConfirmProps) {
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
      style={[
        styles.button,
        {
          borderRadius: theme.radii.control,
          borderColor: theme.colours.error,
          backgroundColor: theme.colours.surface3,
          opacity: off ? 0.55 : 1,
        },
        block ? styles.block : null,
      ]}
    >
      <Animated.View
        aria-hidden
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: theme.colours.error,
            opacity: 0.25,
            width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
          },
        ]}
      />
      <View style={styles.body}>
        <Text variant="buttonSmall" numberOfLines={1}>
          {holding ? holdingLabel : label}
        </Text>
      </View>
    </Pressable>
  );
}

const ACTIONS = [{ name: 'activate', label: 'Confirm' }];

const styles = StyleSheet.create({
  // 1.5, not a hairline: the destructive ring is drawn thicker than every other border in the design, and that weight is the
  // warning (Button does the same for its `danger` variant).
  button: { minHeight: TOUCH_TARGET, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1.5, overflow: 'hidden' },
  block: { flex: 1 },
  body: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
});
