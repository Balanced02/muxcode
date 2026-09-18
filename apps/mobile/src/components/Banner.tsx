// A pinned explanation at the top of a screen (DESIGN §6.1 availability banner, §6.9 empty and error states).
//
// Phase 4 is read-only, so a banner never carries an action that changes anything on the Mac. What it carries instead is where
// to go — "answer it on your Mac" — which docs/REMOTE.md §9 asks for in place of a dead control.

import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { ColourTokens } from '../theme/tokens';
import { Card } from './Card';
import { Text } from './Text';

export interface BannerProps {
  tone: keyof ColourTokens;
  title: string;
  detail?: string;
  /** A last line in mono: an account alias, a reset time, a tool and its command. */
  meta?: string;
  icon?: ReactNode;
}

export function Banner({ tone, title, detail, meta, icon }: BannerProps) {
  const theme = useTheme();
  const colour = theme.colours[tone];
  return (
    <Card
      accent={colour}
      fill="surface"
      style={[styles.card, { backgroundColor: alpha(colour, 7), borderColor: alpha(colour, 28) }]}
    >
      <View style={styles.row}>
        {icon ? <View style={styles.icon}>{icon}</View> : null}
        <View style={styles.body}>
          <Text variant="ui" style={{ color: colour }}>
            {title}
          </Text>
          {detail ? (
            <Text variant="secondary">
              {detail}
            </Text>
          ) : null}
          {meta ? (
            <Text variant="mono">
              {meta}
            </Text>
          ) : null}
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { padding: 12 },
  row: { flexDirection: 'row', gap: 10 },
  icon: { paddingTop: 1 },
  body: { flex: 1, minWidth: 0, gap: 3 },
});
