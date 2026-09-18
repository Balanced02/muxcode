// The account monogram badge (DESIGN §2 "Account colours"): a 2-letter monogram on the account's colour at ~18 %, with a
// 1 px stroke of the same colour. The monogram and the colour list come from @shared/accounts — the desktop's, not a second
// set — so CW is the same purple square on both screens.

import { StyleSheet, View } from 'react-native';

import { ACCOUNT_COLORS, accountMonogram } from '@shared/accounts';
import type { Account } from '@shared/models';

import { useTheme } from '../theme/ThemeProvider';
import { Text } from './Text';

export interface AccountBadgeProps {
  account?: Account;
  /** Shown when the phone has an account id but no account record yet (a cold start mid-sync). */
  fallback?: string;
  size?: number;
}

export function AccountBadge({ account, fallback = '··', size = 20 }: AccountBadgeProps) {
  const theme = useTheme();
  // The account's own colour decides the tint; its index in the shared list is how theme.accountBadge() is keyed.
  const index = account ? ACCOUNT_COLORS.indexOf(account.color) : -1;
  const badge = theme.accountBadge(index);
  const label = account ? account.monogram || accountMonogram(account.alias) : fallback;
  return (
    <View
      accessible
      accessibilityLabel={account ? `Account ${account.alias}` : 'Account unknown'}
      style={[
        styles.badge,
        {
          width: size,
          height: size,
          borderRadius: theme.radii.chip,
          backgroundColor: badge.fill,
          borderColor: badge.stroke,
        },
      ]}
    >
      <Text style={[styles.text, { color: badge.text, fontFamily: theme.fonts.sans.semibold, fontSize: Math.round(size * 0.45) }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  text: { lineHeight: undefined },
});
