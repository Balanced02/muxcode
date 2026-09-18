// A full-panel explanation: no Mac paired, not on this network, nothing to show (DESIGN §6.9 empty and error states).
//
// Never a bare spinner. docs/REMOTE.md §9 is explicit that the phone must name which situation it is in, because "not on this
// network", "the Mac is not listening" and "the Mac is asleep" have three different answers and a spinner has none.

import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';
import { Card } from './Card';
import { Text } from './Text';

export interface NoticeProps {
  title: string;
  detail?: string;
  /** A last, quieter line: when the phone last synced, what it is doing about it. */
  meta?: string;
  action?: { label: string; onPress(): void };
  children?: ReactNode;
}

export function Notice({ title, detail, meta, action, children }: NoticeProps) {
  const theme = useTheme();
  return (
    <Card style={styles.card}>
      <Text variant="section">{title}</Text>
      {detail ? <Text variant="secondary">{detail}</Text> : null}
      {children}
      {meta ? <Text variant="meta">{meta}</Text> : null}
      {action ? (
        <Pressable
          accessibilityRole="button"
          onPress={action.onPress}
          style={({ pressed }) => [
            styles.action,
            { backgroundColor: pressed ? theme.colours.surface3 : theme.colours.surface2, borderColor: theme.colours.border, borderRadius: theme.radii.control },
          ]}
        >
          <Text variant="ui">{action.label}</Text>
        </Pressable>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { padding: 20, gap: 10 },
  action: { alignSelf: 'flex-start', paddingVertical: 8, paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth, marginTop: 2 },
});
