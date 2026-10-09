// "Everything in the deck" (docs/REMOTE.md §7; the d2 queue sample): the old Approvals list, surviving as the deck's one overview.
// Every card in order with the desktop's row words and the card on screen marked, then where the running and idle sessions are
// (Sessions), then what this phone cleared today — only this phone's own decisions, because main keeps no decision log.

import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Check from 'lucide-react-native/icons/check';
import CircleAlert from 'lucide-react-native/icons/circle-alert';
import ClipboardList from 'lucide-react-native/icons/clipboard-list';
import GitCommitHorizontal from 'lucide-react-native/icons/git-commit-horizontal';
import Hourglass from 'lucide-react-native/icons/hourglass';
import MessageCircleQuestionMark from 'lucide-react-native/icons/message-circle-question-mark';
import PanelTop from 'lucide-react-native/icons/panel-top';
import SquareTerminal from 'lucide-react-native/icons/square-terminal';
import Timer from 'lucide-react-native/icons/timer';
import TimerOff from 'lucide-react-native/icons/timer-off';
import type { LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { InboxKind } from '@shared/inbox/model';
import type { Account } from '@shared/models';

import { AccountBadge } from '../components/AccountBadge';
import { Text } from '../components/Text';
import { Sheet } from '../components/sheets/Sheet';
import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { ColourTokens } from '../theme/tokens';
import { clearedRows, type QueueModel, type QueueRow, type TileTone } from './deck';
import type { ClearedEntry } from '@shared/inbox/cleared';

const KIND_ICON: Partial<Record<InboxKind, LucideIcon>> = {
  permission: SquareTerminal, plan: ClipboardList, question: MessageCircleQuestionMark, limit: Hourglass, error: CircleAlert, timeLimit: Timer,
  review: GitCommitHorizontal,
};
const TILE: Readonly<Record<TileTone, { base: keyof ColourTokens; text: keyof ColourTokens }>> = {
  warning: { base: 'warning', text: 'warningText' }, error: { base: 'error', text: 'errorText' }, purple: { base: 'purple', text: 'purpleText' },
};
const LINE_TONE: Readonly<Record<string, keyof ColourTokens>> = {
  warning: 'warningText', error: 'errorText', purple: 'purpleText', primary: 'primaryText', success: 'successText', muted: 'text3',
};

export interface QueueSheetProps {
  open: boolean;
  onClose(): void;
  model: QueueModel;
  cleared: readonly ClearedEntry[];
  accounts: readonly Account[];
  onPick(conversationId: string): void;
  onSessions(): void;
}

export function QueueSheet({ open, onClose, model, cleared, accounts, onPick, onSessions }: QueueSheetProps) {
  const theme = useTheme();
  const [showAll, setShowAll] = useState(false);
  const clearedList = clearedRows(cleared, showAll);
  const bleed = { marginHorizontal: -theme.layout.gutter, paddingHorizontal: theme.layout.listGutter };
  return (
    <Sheet open={open} onClose={onClose} title="Everything in the deck" subtitle={model.subtitle} closeButton>
      {model.needs.length > 0 ? <SectionHead label="Needs you" count={model.needs.length} dot="warning" tone="warningText" /> : null}
      {model.needs.map((row) => <Row key={row.id} row={row} accounts={accounts} bleed={bleed} onPress={() => onPick(row.id)} />)}
      {model.review.length > 0 ? <SectionHead label="Ready to review" count={model.review.length} dot="purple" tone="text3" /> : null}
      {model.review.map((row) => <Row key={row.id} row={row} accounts={accounts} bleed={bleed} onPress={() => onPick(row.id)} />)}
      {model.needs.length === 0 && model.review.length === 0 ? (
        <Text variant="secondary">Nothing needs you. A request, a limit, a failed turn, a command at its time limit or a finished session to review appears here.</Text>
      ) : null}

      {model.elsewhere ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Opens Sessions"
          onPress={onSessions}
          style={({ pressed }) => [
            styles.elsewhere,
            { backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface, borderColor: theme.colours.borderSoft, borderRadius: theme.radii.control },
          ]}
        >
          <PanelTop size={15} strokeWidth={2} color={theme.colours.text3} />
          <Text variant="secondary" style={styles.grow}>{model.elsewhere}</Text>
          <ChevronRight size={14} strokeWidth={2} color={theme.colours.text3} />
        </Pressable>
      ) : null}

      {cleared.length > 0 ? (
        <>
          <SectionHead label="Cleared on this phone today" count={cleared.length} />
          {clearedList.rows.map((r) => (
            <View key={r.id} style={[styles.cleared, bleed]}>
              <View style={styles.clearedMark}>
                <Check size={14} strokeWidth={2.6} color={theme.colours.success} />
              </View>
              <Text variant="secondary" numberOfLines={1} style={styles.grow}>
                <Text variant="secondary" tone="text" style={{ fontFamily: theme.fonts.sans.medium }}>{r.verb}</Text>
                {r.what ? <Text variant="mono" style={styles.mono11}>{` ${r.what}`}</Text> : null}
                {` · ${r.title}`}
              </Text>
              <Text variant="meta">{r.time}</Text>
            </View>
          ))}
          <Pressable
            accessibilityRole="button"
            disabled={clearedList.earlier === 0 && !showAll}
            onPress={() => setShowAll((v) => !v)}
            style={styles.more}
          >
            <Text variant="meta">
              {clearedList.earlier > 0 ? `newest first · ${clearedList.earlier} earlier` : showAll && cleared.length > 2 ? 'newest first · show fewer' : 'newest first'}
            </Text>
          </Pressable>
        </>
      ) : (
        <Text variant="meta">Cleared today lists what this phone decided. A request answered at your Mac simply leaves the deck.</Text>
      )}
    </Sheet>
  );
}

function SectionHead({ label, count, dot, tone = 'text3' }: { label: string; count: number; dot?: keyof ColourTokens; tone?: keyof ColourTokens }) {
  const theme = useTheme();
  return (
    <View style={styles.section} accessibilityRole="header">
      {dot ? <View style={[styles.dot, { backgroundColor: theme.colours[dot] }]} /> : null}
      <Text variant="section" tone={tone}>{label}</Text>
      <Text variant="section" tone="text4">{count}</Text>
    </View>
  );
}

function Row({ row, accounts, bleed, onPress }: { row: QueueRow; accounts: readonly Account[]; bleed: object; onPress(): void }) {
  const theme = useTheme();
  // A time limit's tile is a timer while its command is still ahead of its stop, and the timer struck through once one stopped.
  const Icon = row.kind === 'timeLimit' && row.limitStopped ? TimerOff : (KIND_ICON[row.kind] ?? CircleAlert);
  const tile = TILE[row.tone];
  const account = accounts.find((a) => a.id === row.accountId);
  const line = row.line;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: row.current }}
      accessibilityLabel={`${row.title}${row.project ? `, ${row.project}` : ''}. ${[line.verb, line.text].filter(Boolean).join(' ')}. ${row.current ? 'On screen' : row.time}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        bleed,
        { backgroundColor: row.current ? theme.colours.surface3 : pressed ? theme.colours.surfaceHover : 'transparent' },
      ]}
    >
      <View
        style={[
          styles.tile,
          { backgroundColor: alpha(theme.colours[tile.base], 14), borderColor: alpha(theme.colours[tile.base], 30), borderRadius: 7 },
        ]}
      >
        <Icon size={15} strokeWidth={2} color={theme.colours[tile.text]} />
      </View>
      <View style={styles.grow}>
        <View style={styles.titleLine}>
          <Text variant="sessionTitle" numberOfLines={1} style={styles.shrink}>{row.title}</Text>
          {row.project ? <Text variant="meta" numberOfLines={1}>{row.project}</Text> : null}
        </View>
        <Text variant="secondary" numberOfLines={1} style={styles.line}>
          {line.verb ? <Text variant="secondary" tone={LINE_TONE[line.tone] ?? 'text2'} style={{ fontFamily: theme.fonts.sans.medium }}>{`${line.verb} `}</Text> : null}
          <Text variant={line.mono ? 'mono' : 'secondary'} tone="text2" style={line.mono ? styles.mono11 : null}>{line.text}</Text>
          {line.stats ? (
            <>
              {' '}
              <Text variant="secondary" tone="successText">{`+${line.stats.add}`}</Text>
              {' '}
              <Text variant="secondary" tone="errorText">{`−${line.stats.del}`}</Text>
            </>
          ) : null}
          {line.tail ? <Text variant="secondary" tone="text2">{` ${line.tail}`}</Text> : null}
        </Text>
      </View>
      <View style={styles.aside}>
        {row.current ? <Text variant="tag" tone="text2">On screen</Text> : <Text variant="meta">{row.time}</Text>}
        {account ? <AccountBadge account={account} size="sm" /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  section: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 28, marginTop: 4 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, paddingVertical: 8 },
  tile: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  line: { marginTop: 3 },
  mono11: { fontSize: 11 },
  aside: { alignItems: 'flex-end', gap: 4 },
  elsewhere: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, borderWidth: StyleSheet.hairlineWidth, marginTop: 8 },
  cleared: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  clearedMark: { width: 28, alignItems: 'center' },
  more: { minHeight: 44, justifyContent: 'center', paddingLeft: 38 },
});
