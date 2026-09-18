// One choice in a sheet, and the sentence a choice that is not available wears instead of a disabled state nobody can read.
//
// `OptionRow` is the picker row: a title, an optional description, a mark for the current value, and — when the channel behind
// it needs a capability that is not armed — the Mac's own refusal underneath, with a lock. It stays visible and it stays
// tappable for a screen reader; what it does not do is make the call (docs/REMOTE.md §9: never a dead button, never a silent
// failure).
//
// The canvas draws the choice two ways, and both are here:
//   - **A radio card** (the handoff screen's "Continue with a summary" / "Start clean"): a 16 pt circle on the left, filled
//     clay when it is the chosen one, with a 1.5 pt clay ring around the whole card and a 6 % clay wash inside it.
//   - **A row with a leading glyph** (a model, a project, an account): the glyph takes the left, so the selection is said on
//     the right with a tick instead. One component, because these are the same control with different furniture.
//
// `CapabilityNote` is the same sentence on its own, for a control that is not a row: the composer's Send, a sheet's footer.

import Check from 'lucide-react-native/icons/check';
import Lock from 'lucide-react-native/icons/lock';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { alpha } from '../../theme/colour';
import { useTheme } from '../../theme/ThemeProvider';
import { TOUCH_TARGET } from '../Button';
import { Text } from '../Text';

export interface OptionRowProps {
  title: string;
  description?: string;
  /** A short mono line: a model id, an account alias, a path. */
  meta?: string;
  selected?: boolean;
  /** Why this option cannot be chosen. Present means unavailable — the row explains rather than disappears. */
  unavailable?: string;
  onPress(): void;
  /** A badge on the right: "Recommended", "Needs Files and Git". */
  badge?: string;
  leading?: ReactNode;
  /**
   * `radio` for one of a set of values (a model, a mode, an account); `button` for a row that goes somewhere (Rename,
   * Archive). VoiceOver announces "selected, 2 of 6" for the first and not for the second, and a menu row that claims to be a
   * radio is a menu that sounds like a choice nobody made.
   */
  role?: 'radio' | 'button';
}

export function OptionRow({ title, description, meta, selected, unavailable, onPress, badge, leading, role = 'radio' }: OptionRowProps) {
  const theme = useTheme();
  const blocked = unavailable !== undefined;
  // The canvas's radio circle belongs to a card with nothing else on its left. A row that already carries a glyph or a
  // monogram keeps the trailing tick instead, rather than growing a second marker.
  const circle = role === 'radio' && !leading;
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={role === 'radio' ? { selected: !!selected, disabled: blocked } : { disabled: blocked }}
      {...(blocked ? { accessibilityHint: unavailable } : {})}
      // Still pressable when blocked: the press does nothing but the row is reachable, so the reason is announced rather than
      // skipped over by the focus order.
      onPress={blocked ? () => {} : onPress}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed && !blocked ? theme.colours.surfaceHover : selected ? alpha(theme.colours.primary, 6) : 'transparent',
          borderColor: selected ? theme.colours.primary : theme.colours.border,
          // 1.5 when it is the chosen one: the canvas says "this is the answer" with the weight of the ring, and a hairline
          // clay border on a dark card is a colour nobody sees.
          borderWidth: selected ? 1.5 : StyleSheet.hairlineWidth,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      {circle ? (
        <View
          style={[
            styles.circle,
            {
              borderColor: selected ? theme.colours.primary : theme.colours.inputBorder,
              backgroundColor: selected ? theme.colours.primary : 'transparent',
            },
          ]}
        />
      ) : null}
      {leading ? <View style={styles.leading}>{leading}</View> : null}
      <View style={styles.body}>
        <View style={styles.titleRow}>
          <Text variant="ui" tone={blocked ? 'text3' : 'text'} numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          {badge ? (
            <View style={[styles.badge, { backgroundColor: alpha(theme.colours.primary, 18), borderRadius: theme.radii.chip }]}>
              <Text variant="tag" numberOfLines={1}>
                {badge}
              </Text>
            </View>
          ) : null}
        </View>
        {description ? (
          <Text variant="secondary" tone={blocked ? 'text3' : 'text2'} numberOfLines={3}>
            {description}
          </Text>
        ) : null}
        {meta ? (
          <Text variant="mono" numberOfLines={1}>
            {meta}
          </Text>
        ) : null}
        {blocked ? (
          <View style={styles.lockRow}>
            <Lock size={11} color={theme.colours.warningText} />
            <Text variant="meta" tone="warningText" style={styles.lockText}>
              {unavailable}
            </Text>
          </View>
        ) : null}
      </View>
      {selected && !blocked && !circle ? <Check size={16} color={theme.colours.primary} style={styles.tick} /> : null}
    </Pressable>
  );
}

export interface CapabilityNoteProps {
  /** The Mac's own sentence — `capMessage(cap)`, a `never` reason, or the bypass gate. */
  reason: string;
  /** "Check again": re-runs the cold sync, for a setting the owner has just changed at the Mac. */
  action?: { label: string; onPress(): void };
}

export function CapabilityNote({ reason, action }: CapabilityNoteProps) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.note,
        { backgroundColor: alpha(theme.colours.warning, 7), borderColor: alpha(theme.colours.warning, 28), borderRadius: theme.radii.card },
      ]}
    >
      <Lock size={13} color={theme.colours.warningText} style={styles.noteIcon} />
      <View style={styles.noteBody}>
        <Text variant="secondary" tone="warningText">
          {reason}
        </Text>
        {action ? (
          <Pressable accessibilityRole="button" onPress={action.onPress} hitSlop={8}>
            <Text variant="ui" tone="primaryText">
              {action.label}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: TOUCH_TARGET,
    flexDirection: 'row',
    // Top, not centre: a card whose description runs to two lines keeps its circle beside the title, as the canvas draws it.
    alignItems: 'flex-start',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  circle: { width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, marginTop: 2 },
  tick: { marginTop: 2 },
  leading: { width: 24, alignItems: 'center', marginTop: 1 },
  body: { flex: 1, minWidth: 0, gap: 3 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flexShrink: 1 },
  badge: { paddingHorizontal: 6, paddingVertical: 2 },
  lockRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 5, paddingTop: 2 },
  lockText: { flex: 1 },
  note: { flexDirection: 'row', gap: 8, padding: 12, borderWidth: StyleSheet.hairlineWidth },
  noteIcon: { marginTop: 1 },
  noteBody: { flex: 1, minWidth: 0, gap: 6 },
});
