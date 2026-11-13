// One session in the list (DESIGN §0 R1 session row, §6.8 Mission Control card).
//
// A 64 pt row that says four things, in the order a phone is read: what it is doing (the dot), what it is called, where it is
// and when it last moved, and which account is paying for it. The status *word* is not on the row — the dot carries the tone,
// amber for anything waiting, and the sessions that are waiting are lifted into their own block at the top of the list, so
// repeating "Needs you" on the row would be the third time the screen said it. It is still the first thing VoiceOver reads,
// along with the detail (`accessibilityLabel` below), because a dot is not a word.
//
// The second line is the branch in mono and the age beside it. A session with no branch — a plain conversation, an imported
// one — would leave that line empty, so it falls back to what the session is actually doing, in its own tone.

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
  /** Hairline under the row. The awaiting block's rows have none: its rail already binds them. */
  divider: boolean;
  /**
   * The row sits inside the awaiting block, which carries its own 16 pt margin and a 2 px rail. Its padding is 2 pt tighter
   * on each side so the dot still lands on the same centre line as every other dot in the list.
   */
  inset?: boolean;
  /**
   * The session open beside the list, on a tablet (DESIGN §6.17 "On a tablet"): the row sits on `surface-3`, the queue sheet's
   * "on screen" fill, so the list says which session the pane is showing. A phone never sets it: its session covers the list.
   */
  selected?: boolean;
}

export const SessionRow = memo(function SessionRow({ summary, status, account, movedAt, now, onPress, divider, inset = false, selected = false }: SessionRowProps) {
  const theme = useTheme();
  const { conversation } = summary;
  const branch = summary.branch ?? conversation.worktree?.branch;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${conversation.title}. ${status.label}${status.detail ? `. ${status.detail}` : ''}`}
      onPress={() => onPress(conversation.id)}
      android_ripple={{ color: theme.colours.surface2 }}
      style={({ pressed }) => [
        styles.row,
        {
          height: theme.layout.sessionRowHeight,
          paddingLeft: inset ? 10 : 14,
          paddingRight: inset ? 12 : theme.layout.listGutter,
          borderBottomColor: theme.colours.borderSoft,
          borderBottomWidth: divider ? StyleSheet.hairlineWidth : 0,
        },
        selected && { backgroundColor: theme.colours.surface3 },
        pressed && { backgroundColor: theme.colours.surface2 },
      ]}
    >
      <StatusDot tone={status.tone} label={status.label} />
      <View style={styles.body}>
        <Text variant="sessionTitle" numberOfLines={1}>
          {conversation.title}
        </Text>
        <View style={styles.metaLine}>
          {branch ? (
            <Text variant="mono" numberOfLines={1} style={styles.where}>
              {branch}
            </Text>
          ) : (
            <Text variant="meta" tone={SESSION_TONE_TEXT[status.tone]} numberOfLines={1} style={styles.where}>
              {status.detail ?? status.label}
            </Text>
          )}
          <Text variant="meta" style={styles.age}>
            {timeAgo(movedAt, now, 'short')}
          </Text>
        </View>
      </View>
      <AccountBadge account={account} size="md" />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  body: { flex: 1, minWidth: 0 },
  metaLine: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 3 },
  where: { flexShrink: 1, minWidth: 0 },
  age: { flexShrink: 0 },
});
