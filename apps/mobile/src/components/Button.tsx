// A button, in the three weights DESIGN §4 uses: primary (the one thing this screen is for), secondary (a real alternative),
// ghost (the way out).
//
// Phase 4 had none: it was a read-only app, and a read-only screen has nothing to press. Phase 5 has Send, Allow, Deny,
// Continue and Archive, so the weights land here rather than in each sheet.
//
// Two phone-specific rules, and both are accessibility rather than taste:
//   - **44 points, always.** Apple's own minimum target. A 26 px desktop button reproduced literally is a button people miss.
//   - **A disabled button still says why.** `accessibilityState.disabled` announces it, and the caller passes the sentence as
//     the hint — a control that is off and silent is the thing docs/REMOTE.md §9 forbids.

import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ReactNode } from 'react';

import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import { Text } from './Text';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export interface ButtonProps {
  label: string;
  onPress(): void;
  variant?: ButtonVariant;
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

export function Button({
  label, onPress, variant = 'secondary', disabled, disabledReason, busy, icon, block, style, testID,
}: ButtonProps) {
  const theme = useTheme();
  const off = !!disabled || !!busy;

  const fill = (pressed: boolean): string => {
    if (variant === 'primary') return pressed ? theme.colours.primaryHover : theme.colours.primary;
    if (variant === 'danger') return pressed ? alpha(theme.colours.error, 22) : alpha(theme.colours.error, 12);
    if (variant === 'ghost') return pressed ? theme.colours.surfaceHover : 'transparent';
    return pressed ? theme.colours.surface3 : theme.colours.surface2;
  };
  const border = variant === 'primary' ? 'transparent' : variant === 'danger' ? alpha(theme.colours.error, 34) : theme.colours.border;
  const labelTone = variant === 'primary' ? 'onPrimary' : variant === 'danger' ? 'errorText' : 'text';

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
          backgroundColor: fill(pressed && !off),
          borderColor: border,
          borderRadius: theme.radii.control,
          opacity: off ? 0.45 : 1,
        },
        block ? styles.block : null,
        style,
      ]}
    >
      {icon ? <View style={styles.icon}>{icon}</View> : null}
      <Text variant="ui" tone={labelTone} numberOfLines={1}>
        {label}
      </Text>
      {busy ? <ActivityIndicator size="small" color={theme.colours[labelTone]} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  block: { flex: 1 },
  icon: { marginLeft: -2 },
});
