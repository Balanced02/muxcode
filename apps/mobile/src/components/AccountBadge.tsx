// The account monogram badge (DESIGN §2 "Account colours"): a 2-letter monogram on the account's colour at 18 %, with a 1 px
// stroke of the same colour at 45 %. The monogram and the colour list come from @shared/accounts — the desktop's, not a second
// set — so CW is the same purple square on both screens.
//
// The phone canvas draws it at four sizes, and they are not a free scale: 18 in an approval card's header, 24 beside a session
// row, 32 in the account sheet, 36 on the handoff screen. Its corner is a quarter of its side at each of them (5 / 6 / 8 / 9),
// and its monogram is 8 / 10 / 12 / 13 — a ramp that flattens as the tile grows, which is why the named sizes carry measured
// numbers rather than one multiplier. A bare number still works, and falls back to the formula.
//
// A Grok, Copilot or Codex account's badge carries the provider pip on its bottom-right corner (DESIGN §2; providerPip.ts), as on the desktop.

import { StyleSheet, View } from 'react-native';

import { ACCOUNT_COLORS, accountMonogram } from '@shared/accounts';
import type { Account } from '@shared/models';
import { PROVIDER_CAPS } from '@shared/providers';

import { useTheme } from '../theme/ThemeProvider';
import { providerPipKind, providerPipMetrics } from './providerPip';
import { Text } from './Text';

/** `sm` an approval card header · `md` a session row · `lg` an account sheet row · `xl` the handoff screen. */
export type AccountBadgeSize = 'sm' | 'md' | 'lg' | 'xl';

interface Metrics {
  side: number;
  radius: number;
  glyph: number;
}

const SIZES: Readonly<Record<AccountBadgeSize, Metrics>> = Object.freeze({
  sm: { side: 18, radius: 5, glyph: 8 },
  md: { side: 24, radius: 6, glyph: 10 },
  lg: { side: 32, radius: 8, glyph: 12 },
  xl: { side: 36, radius: 9, glyph: 13 },
});

export interface AccountBadgeProps {
  account?: Account;
  /** Shown when the phone has an account id but no account record yet (a cold start mid-sync). */
  fallback?: string;
  /** One of the canvas's four tiles, or a literal side in points. Defaults to `md` — the session row's 24. */
  size?: AccountBadgeSize | number;
}

function metricsFor(size: AccountBadgeSize | number): Metrics {
  if (typeof size !== 'number') return SIZES[size];
  return { side: size, radius: Math.round(size / 4), glyph: Math.max(8, Math.round(size * 0.42)) };
}

export function AccountBadge({ account, fallback = '··', size = 'md' }: AccountBadgeProps) {
  const theme = useTheme();
  const { side, radius, glyph } = metricsFor(size);
  // The account's own colour decides the tint; its index in the shared list is how theme.accountBadge() is keyed.
  const index = account ? ACCOUNT_COLORS.indexOf(account.color) : -1;
  const badge = theme.accountBadge(index);
  const label = account ? account.monogram || accountMonogram(account.alias) : fallback;
  const kind = providerPipKind(account);
  const pip = kind ? providerPipMetrics(side) : undefined;
  const inner = pip ? Math.max(3, Math.round(pip.side * 0.38)) : 0;
  return (
    <View
      accessible
      accessibilityLabel={account ? `Account ${account.alias}${kind ? ` (${PROVIDER_CAPS[kind].name})` : ''}` : 'Account unknown'}
      style={[
        styles.badge,
        {
          width: side,
          height: side,
          borderRadius: radius,
          backgroundColor: badge.fill,
          borderColor: badge.stroke,
        },
      ]}
    >
      <Text style={[styles.text, { color: badge.text, fontFamily: theme.fonts.sans.semibold, fontSize: glyph }]}>
        {label}
      </Text>
      {pip && (
        <View
          testID={kind === 'grok' ? 'provider-pip' : `provider-pip-${kind}`}
          style={[
            styles.pip,
            {
              width: pip.side, height: pip.side, borderRadius: pip.side / 2, right: -pip.offset, bottom: -pip.offset,
              backgroundColor: theme.colours.surface3, borderColor: theme.colours.surface,
            },
          ]}
        >
          {kind === 'grok' && pip.glyph > 0 && (
            <Text style={{ color: theme.colours.text2, fontFamily: theme.fonts.sans.semibold, fontSize: pip.glyph, lineHeight: pip.glyph + 1 }}>G</Text>
          )}
          {kind === 'copilot' && (
            <View style={{ width: inner, height: inner, borderRadius: 1, backgroundColor: theme.colours.text2 }} />
          )}
          {kind === 'codex' && (
            <View style={{ width: inner, height: inner, borderRadius: 1, backgroundColor: theme.colours.text2, transform: [{ rotate: '45deg' }] }} />
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  text: { lineHeight: undefined },
  pip: { position: 'absolute', alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 },
});
