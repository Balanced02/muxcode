// One account in the switcher sheet (canvas s08: "Run this session with").
//
// It is deliberately not an `OptionRow`. A picker row is a card with a border and a description; this is a 56 pt row of
// identity — the monogram, the alias, the address the account signs in with — and the account's own state read off to the
// right in the Mac's words (`accountAvailability`): "Available", "Current", "Limited · resets 14:20". The current one is the
// only filled row, and it carries the terracotta tick.
//
// Two things it keeps that the canvas does not draw, because they are the difference between a list and an honest list:
//   - **A reason.** When `usage.rankFor` says a candidate is not eligible, its sentence goes under the address rather than the
//     row quietly going missing (docs/REMOTE.md §9).
//   - **A row that is not a choice is not pressable.** The account the session already runs on is announced as selected and
//     does nothing when tapped, instead of opening a preview whose only answer would be "this session already runs here". So is an
//     `unavailable` one (a Grok account while the Mac runs no Grok sessions, ARCHITECTURE §2e), whose reason is the line under it.

import Check from 'lucide-react-native/icons/check';
import { Pressable, StyleSheet, View } from 'react-native';

import type { Account } from '@shared/models';

import { useTheme } from '../../theme/ThemeProvider';
import { AccountBadge } from '../AccountBadge';
import { Text } from '../Text';

export interface AccountRowProps {
  account: Account;
  /** `accountAvailability(...).label` — the Mac's own words for the state, shown on the right. */
  status: string;
  /** The account this session runs on now: filled, ticked, and not a choice. */
  current?: boolean;
  /** Why the Mac would not rank this one as ready, in its own words. Shown, never used to hide the row. */
  reason?: string;
  /** Not a choice at all (the Mac would refuse it): not pressable, and `reason` says why. */
  unavailable?: boolean;
  onPress(): void;
}

export function AccountRow({ account, status, current, reason, unavailable, onPress }: AccountRowProps) {
  const theme = useTheme();
  const email = account.identity?.email;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!current, disabled: !!current || !!unavailable }}
      accessibilityLabel={`${account.alias}${email ? `, ${email}` : ''}, ${status}`}
      {...(reason ? { accessibilityHint: reason } : {})}
      disabled={current || unavailable}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: current ? theme.colours.surface3 : pressed ? theme.colours.surfaceHover : 'transparent',
          borderRadius: theme.radii.control,
        },
      ]}
    >
      <AccountBadge account={account} size="lg" />
      <View style={styles.body}>
        <Text variant="ui" numberOfLines={1}>
          {account.alias}
        </Text>
        {email ? (
          <Text variant="meta" numberOfLines={1}>
            {email}
          </Text>
        ) : null}
        {reason ? (
          <Text variant="meta" tone="warningText" numberOfLines={2}>
            {reason}
          </Text>
        ) : null}
      </View>
      <Text variant="secondary" numberOfLines={1} style={styles.status}>
        {status}
      </Text>
      {current ? <Check size={16} color={theme.colours.primary} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // 56 is the canvas's row; `minHeight` rather than `height`, because an eligibility sentence is allowed to make it taller.
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 6, paddingVertical: 8 },
  body: { flex: 1, minWidth: 0, gap: 1 },
  status: { flexShrink: 0 },
});
