// The prompt history, as a sheet (ARCHITECTURE §5.18).
//
// This is the affordance the desktop does not need. There, ↑ from the composer walks the history one message at a time and the
// caret decides whether a press means "move" or "recall". A phone has neither key nor caret, so the same history is a button
// and a list: tap it, tap a message, it fills the draft. Nothing is recalled by accident, which is worth the extra tap.

import Clock3 from 'lucide-react-native/icons/clock-3';
import { Pressable, StyleSheet, View } from 'react-native';

import { timeAgo } from '@shared/format';

import { Text } from '../components';
import { Sheet } from '../components/sheets/Sheet';
import { useTheme } from '../theme';
import type { HistoryRow } from './history';

export interface HistorySheetProps {
  open: boolean;
  onClose(): void;
  rows: readonly HistoryRow[];
  loading: boolean;
  /** Why the history could not be read, in the Mac's words. */
  error?: string;
  now: number;
  onPick(row: HistoryRow): void;
}

export function HistorySheet({ open, onClose, rows, loading, error, now, onPick }: HistorySheetProps) {
  const theme = useTheme();
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Recent messages"
      subtitle="This session first, then the rest of the project — the same order the Claude Code CLI walks with ↑."
    >
      {rows.length === 0 ? (
        <Text variant="secondary">
          {error ?? (loading ? 'Reading the history…' : 'Nothing sent from this project yet.')}
        </Text>
      ) : (
        rows.map((row) => (
          <Pressable
            key={row.key}
            accessibilityRole="button"
            accessibilityLabel={`Use: ${row.text}`}
            onPress={() => onPick(row)}
            style={({ pressed }) => [
              styles.row,
              {
                backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface,
                borderColor: theme.colours.border,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text variant="secondary" tone="text" numberOfLines={4}>
              {row.text}
            </Text>
            <View style={styles.meta}>
              <Clock3 size={11} color={theme.colours.text4} />
              <Text variant="meta">{timeAgo(row.at, now, 'short')}</Text>
              {/* Naming the other session is the point: the same words mean something different in another session's cwd. */}
              {row.scope === 'project' ? <Text variant="meta">· from another session</Text> : null}
              {row.attachments?.length ? (
                <Text variant="meta">{`· ${row.attachments.length} file${row.attachments.length === 1 ? '' : 's'}`}</Text>
              ) : null}
            </View>
          </Pressable>
        ))
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: { gap: 6, padding: 12, borderWidth: StyleSheet.hairlineWidth },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
