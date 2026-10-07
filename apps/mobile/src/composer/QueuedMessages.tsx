// The message queue, above the composer (ARCHITECTURE §5.8, DESIGN §4 Composer).
//
// The desktop hides the take-back behind ↑ on an empty composer. A phone has no ↑, so every queued message carries its three
// actions on the row: send it now (into the running turn; never a slash command, which waits for the turn), edit it (back into the
// draft), and remove it. Without them a message queued by mistake could only be undone by walking to the Mac.

import Clock3 from 'lucide-react-native/icons/clock-3';
import CornerDownLeft from 'lucide-react-native/icons/corner-down-left';
import Pencil from 'lucide-react-native/icons/pencil';
import X from 'lucide-react-native/icons/x';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { QueuedMessage } from '@shared/models';

import { Text } from '../components';
import { useTheme } from '../theme';
import { isSlashCommand, queuedLabel } from './queue';

export interface QueuedMessagesProps {
  messages: readonly QueuedMessage[];
  /** A turn is running, so "send now" has a turn to send into. */
  canSendNow: boolean;
  onSendNow(m: QueuedMessage): void;
  onEdit(m: QueuedMessage): void;
  onRemove(m: QueuedMessage): void;
}

export const QueuedMessages = memo(function QueuedMessages({ messages, canSendNow, onSendNow, onEdit, onRemove }: QueuedMessagesProps) {
  const theme = useTheme();
  if (messages.length === 0) return null;
  return (
    <View accessibilityRole="list" accessibilityLabel="Queued messages" style={styles.list}>
      {messages.map((m) => (
        <View
          key={m.id}
          style={[styles.row, { borderColor: theme.colours.borderStrong, borderRadius: theme.radii.control, backgroundColor: theme.colours.surface }]}
        >
          {m.interrupt ? <CornerDownLeft size={12} color={theme.colours.primary} /> : <Clock3 size={12} color={theme.colours.text3} />}
          <Text variant="meta" tone={m.interrupt ? 'primaryText' : 'text3'}>
            {queuedLabel(m)}
          </Text>
          <Text variant="secondary" numberOfLines={1} style={styles.text}>
            {m.text}
          </Text>
          {canSendNow && !m.interrupt && !isSlashCommand(m.text) ? (
            <RowAction label="Send now" onPress={() => onSendNow(m)}>
              <CornerDownLeft size={13} color={theme.colours.text3} />
            </RowAction>
          ) : null}
          <RowAction label="Edit this queued message" onPress={() => onEdit(m)}>
            <Pencil size={13} color={theme.colours.text3} />
          </RowAction>
          <RowAction label="Remove from the queue" onPress={() => onRemove(m)}>
            <X size={13} color={theme.colours.text3} />
          </RowAction>
        </View>
      ))}
    </View>
  );
});

/** 28 points rather than 44: three of them share a 40-point row, and `hitSlop` is what actually makes them hittable. */
function RowAction({ label, onPress, children }: { label: string; onPress(): void; children: React.ReactNode }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={10} style={styles.action}>
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 34, paddingLeft: 10, paddingRight: 6, borderWidth: StyleSheet.hairlineWidth, borderStyle: 'dashed' },
  text: { flex: 1, minWidth: 0 },
  action: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
});
