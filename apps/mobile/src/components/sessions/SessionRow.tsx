// One session in the list (DESIGN §0 R1 session row, §6.8 Mission Control card).
//
// Four facts, in the order a phone is read: what it is doing (the dot and the word), what it is called, what it is doing
// *now* (the detail line), and when it last moved. The account monogram closes the row, as it does in the Mac's sidebar.

import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { timeAgo } from '@shared/format';
import type { Account, SessionSummary } from '@shared/models';

import type { SessionStatus } from '../../session/status';
import { useTheme } from '../../theme/ThemeProvider';
import { AccountBadge } from '../AccountBadge';
import { StatusDot } from '../StatusDot';
import { Text } from '../Text';
import { SESSION_TONE_TEXT } from '../tones';

export interface SessionRowProps {
  summary: SessionSummary;
  status: SessionStatus;
  account?: Account;
  movedAt: number;
  now: number;
  onPress(conversationId: string): void;
  /** Hairline under the row; the last row of a group has none. */
  divider: boolean;
}

export const SessionRow = memo(function SessionRow({ summary, status, account, movedAt, now, onPress, divider }: SessionRowProps) {
  const theme = useTheme();
  const { conversation } = summary;
  const branch = summary.branch ?? conversation.worktree?.branch;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${conversation.title}. ${status.label}${status.detail ? `. ${status.detail}` : ''}`}
      onPress={() => onPress(conversation.id)}
      android_ripple={{ color: theme.colours.surface2 }}
      style={({ pressed }) => [
        styles.row,
        { borderBottomColor: theme.colours.borderSoft, borderBottomWidth: divider ? StyleSheet.hairlineWidth : 0 },
        pressed && { backgroundColor: theme.colours.surface2 },
      ]}
    >
      <StatusDot tone={status.tone} label={status.label} />
      <View style={styles.body}>
        <View style={styles.titleLine}>
          <Text variant="sessionTitle" numberOfLines={1} style={styles.title}>
            {conversation.title}
          </Text>
          <Text variant="meta" style={styles.time}>
            {timeAgo(movedAt, now, 'short')}
          </Text>
        </View>
        <View style={styles.detailLine}>
          <Text variant="meta" tone={SESSION_TONE_TEXT[status.tone]} style={styles.statusWord}>
            {status.label}
          </Text>
          {status.detail ? (
            <Text variant="meta" numberOfLines={1} style={styles.detail} ellipsizeMode="tail">
              {`· ${status.detail}`}
            </Text>
          ) : null}
        </View>
        {branch ? (
          <Text variant="mono" tone="text4" numberOfLines={1}>
            {`⎇ ${branch}`}
          </Text>
        ) : null}
      </View>
      <AccountBadge account={account} size={22} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  title: { flex: 1, minWidth: 0 },
  time: { flexShrink: 0 },
  detailLine: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  statusWord: { flexShrink: 0 },
  detail: { flex: 1, minWidth: 0 },
});
