// A full-panel explanation: no Mac paired, not on this network, nothing to show (DESIGN §6.9 empty and error states).
//
// Never a bare spinner. docs/REMOTE.md §9 is explicit that the phone must say where it stands, because "not on this network",
// "the Mac is asleep" and a connect that failed have different answers and a spinner has none. Where the phone cannot tell the
// causes apart — a failed connect is one opaque error — the honest form is to name the possibilities, not to pick one.

import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from './Button';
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
  return (
    <Card style={styles.card}>
      {/* Said at a size worth reading. A situation the owner has to act on is not a 10 px section label. */}
      <Text variant="sheetTitle">{title}</Text>
      {detail ? <Text variant="paragraph">{detail}</Text> : null}
      {children}
      {meta ? <Text variant="meta">{meta}</Text> : null}
      {action ? (
        <View style={styles.action}>
          <Button label={action.label} variant="secondary" onPress={action.onPress} />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { padding: 20, gap: 10 },
  // Hugging its own label rather than the card's width: a notice offers a way out, it does not demand one.
  action: { alignSelf: 'flex-start', marginTop: 2 },
});
