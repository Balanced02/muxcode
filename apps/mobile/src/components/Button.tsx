// A button, in the weights DESIGN §4 and the phone canvas use: primary (the one thing this screen is for), secondary (a real
// alternative), ghost (the way out), danger (a destructive answer) and link (a bare, terracotta sentence).
//
// Phase 4 had none: it was a read-only app, and a read-only screen has nothing to press. Phase 5 has Send, Allow, Deny,
// Continue and Archive, so the weights land here rather than in each sheet.
//
// Two phone-specific rules, and both are accessibility rather than taste:
//   - **44 points, always.** Apple's own minimum target. A 26 px desktop button reproduced literally is a button people miss,
//     and the canvas's 40 pt "Cancel" is rounded back up to 44 here for the same reason.
//   - **A disabled button still says why.** `accessibilityState.disabled` announces it, and the caller passes the sentence as
//     the hint — a control that is off and silent is the thing docs/REMOTE.md §9 forbids.
//
// The canvas's metrics, for the record: a screen's own call to action is 50 pt tall, radius 8, 14/600, white on #D97757; a
// button in a row of buttons is 44 pt at 13/600; a bare text button is 44 pt at 13/600 in #E09878.

import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ReactNode } from 'react';

import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { ColourTokens } from '../theme/tokens';
import { Text } from './Text';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';

/** `large` is the canvas's 50 pt call to action; `regular` is its 44 pt row button, and the floor for every other variant. */
export type ButtonSize = 'regular' | 'large';

export interface ButtonProps {
  label: string;
  onPress(): void;
  variant?: ButtonVariant;
  /** Defaults to `large` for a primary button — the canvas's full-width CTA — and to `regular` for everything else. */
  size?: ButtonSize;
  disabled?: boolean;
  /** Why it is unavailable. Announced as the accessibility hint; the caller shows it on screen too. */
  disabledReason?: string;
  busy?: boolean;
  icon?: ReactNode;
  /** Fills the row it is in. */
  block?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** The minimum comfortable target on a touch screen. Nothing here is ever smaller. */
export const TOUCH_TARGET = 44;

const LABEL_TONE: Readonly<Record<ButtonVariant, keyof ColourTokens>> = {
  primary: 'onPrimaryLabel',
  secondary: 'text',
  ghost: 'text',
  danger: 'text',
  link: 'primaryText',
};

export function Button({
  label, onPress, variant = 'secondary', size, disabled, disabledReason, busy, icon, block, style, testID,
}: ButtonProps) {
  const theme = useTheme();
  const off = !!disabled || !!busy;
  const scale = size ?? (variant === 'primary' ? 'large' : 'regular');

  const fill = (pressed: boolean): string => {
    if (variant === 'primary') return pressed ? theme.colours.primaryHover : theme.colours.primary;
    // The canvas fills a destructive button like a secondary one and says "destructive" with the border alone, so the word on
    // it stays at full contrast: a red-on-red label is the one you misread in a hurry.
    if (variant === 'danger') return pressed ? alpha(theme.colours.error, 18) : theme.colours.surface3;
    if (variant === 'link') return pressed ? alpha(theme.colours.primary, 10) : 'transparent';
    if (variant === 'ghost') return pressed ? theme.colours.surfaceHover : 'transparent';
    return pressed ? theme.colours.surface3 : theme.colours.surface2;
  };
  // A link carries no border at all: it is a sentence you can press, and a hairline around it would make it a second button.
  const border =
    variant === 'primary' || variant === 'link'
      ? 'transparent'
      : variant === 'danger'
        ? theme.colours.error
        : theme.colours.border;
  const labelTone = LABEL_TONE[variant];

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off }}
      {...(off && disabledReason ? { accessibilityHint: disabledReason } : {})}
      disabled={off}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        {
          minHeight: scale === 'large' ? theme.layout.buttonHeightLarge : TOUCH_TARGET,
          backgroundColor: fill(pressed && !off),
          borderColor: border,
          borderRadius: theme.radii.control,
          opacity: off ? 0.45 : 1,
        },
        variant === 'link' ? styles.bare : null,
        // 1.5, not a hairline: the canvas draws the destructive border thicker than every other, and that weight is the warning.
        variant === 'danger' ? styles.loud : null,
        block ? styles.block : null,
        style,
      ]}
    >
      {icon ? <View style={styles.icon}>{icon}</View> : null}
      <Text variant={scale === 'large' ? 'button' : 'buttonSmall'} tone={labelTone} numberOfLines={1}>
        {label}
      </Text>
      {busy ? <ActivityIndicator size="small" color={theme.colours[labelTone]} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bare: { borderWidth: 0, paddingHorizontal: 8 },
  loud: { borderWidth: 1.5 },
  block: { flex: 1 },
  icon: { marginLeft: -2 },
});
