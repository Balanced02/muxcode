// Sessions — every session on the paired Mac, grouped by project, newest first (docs/REMOTE.md phase 4).
//
// This is the screen the app exists for in this phase: open it, and see what the Mac has been doing. It is read-only and says
// so — a session that needs an answer points at the Mac rather than offering a control that would refuse.

import { FlashList } from '@shopify/flash-list';
import { useBottomTabBarHeight } from 'expo-router/js-tabs';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';

import { timeAgo } from '@shared/format';

import { Card, Notice, Screen, StatusDot, Text } from '../../src/components';
import { GroupHeader } from '../../src/components/sessions/GroupHeader';
import { SessionRow } from '../../src/components/sessions/SessionRow';
import { CONNECTION_TONE_COLOUR } from '../../src/components/tones';
import { groupSessions, sessionListRows, sessionsLine, type SessionListRow } from '../../src/session/groups';
import { LiveRemote } from '../../src/session/live';
import { useCatalogue, useRemoteStatus, useRemoteStore } from '../../src/session/remote';
import { accountOf, movedAt, sessionStatus } from '../../src/session/status';
import { useNow } from '../../src/session/useNow';
import { useTheme } from '../../src/theme';

export default function SessionsScreen() {
  // The store is provided here rather than in the root layout: the layout belongs to the connection half of the app, and the
  // store underneath is a singleton either way (src/session/live.tsx).
  return (
    <LiveRemote>
      <SessionsView />
    </LiveRemote>
  );
}

function SessionsView() {
  const theme = useTheme();
  const router = useRouter();
  const tabBarHeight = useBottomTabBarHeight();
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const catalogue = useCatalogue();
  const now = useNow();
  const [refreshing, setRefreshing] = useState(false);

  const groups = useMemo(() => groupSessions(catalogue.summaries, catalogue.projects), [catalogue.summaries, catalogue.projects]);
  const rows = useMemo(() => sessionListRows(groups), [groups]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.refresh().finally(() => setRefreshing(false));
  }, [store]);

  const open = useCallback((conversationId: string) => router.push(`/session/${conversationId}`), [router]);

  const renderItem = useCallback(
    ({ item }: { item: SessionListRow }) => {
      if (item.kind === 'group') return <GroupHeader group={item.group} />;
      const summary = item.summary;
      // The group reads as one card, drawn a row at a time: the corners are rounded only where the card actually ends, and the
      // hairline between rows is the row's own. A card per row would put two borders between every pair of sessions.
      return (
        <Card
          radius={0}
          style={[
            styles.rowCard,
            item.first && { borderTopLeftRadius: theme.radii.card, borderTopRightRadius: theme.radii.card, borderTopWidth: StyleSheet.hairlineWidth },
            item.last && { borderBottomLeftRadius: theme.radii.card, borderBottomRightRadius: theme.radii.card, borderBottomWidth: StyleSheet.hairlineWidth },
          ]}
        >
          <SessionRow
            summary={summary}
            status={sessionStatus(summary, { accounts: catalogue.accounts, usage: catalogue.usage, now })}
            account={accountOf(summary, catalogue.accounts)}
            movedAt={movedAt(summary)}
            now={now}
            onPress={open}
            divider={!item.last}
          />
        </Card>
      );
    },
    [catalogue.accounts, catalogue.usage, now, open, theme.radii.card],
  );

  const connected = status.phase === 'connected';
  const stale = !connected && catalogue.syncedAt !== undefined;

  return (
    <Screen>
      <View style={[styles.header, { paddingHorizontal: theme.space['3xl'] }]}>
        <Text variant="pageTitle">Sessions</Text>
        <View style={styles.statusLine}>
          <StatusDot tone={connected ? 'running' : 'idle'} label={status.title} />
          <Text variant="meta" style={{ color: theme.colours[CONNECTION_TONE_COLOUR[status.tone]] }}>
            {status.title}
          </Text>
          {catalogue.summaries.length > 0 ? <Text variant="meta">{`· ${sessionsLine(catalogue.summaries, groups)}`}</Text> : null}
        </View>
      </View>

      <FlashList
        data={rows}
        renderItem={renderItem}
        keyExtractor={keyOf}
        getItemType={typeOf}
        contentContainerStyle={{ paddingHorizontal: theme.space['2xl'], paddingBottom: tabBarHeight + theme.space['3xl'] }}
        ListEmptyComponent={<EmptyList status={status} syncedAt={catalogue.syncedAt} now={now} onRetry={refresh} />}
        ListHeaderComponent={
          stale ? (
            <View style={styles.staleBanner}>
              <Notice
                title={status.title}
                detail={status.detail}
                meta={`Last synced ${timeAgo(catalogue.syncedAt!, now, 'long')}. What you see below is what this phone had then.`}
                {...(status.retrying ? {} : { action: { label: 'Try again', onPress: refresh } })}
              />
            </View>
          ) : null
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.colours.text3} colors={[theme.colours.primary]} />}
      />
    </Screen>
  );
}

const keyOf = (row: SessionListRow) => row.key;
const typeOf = (row: SessionListRow) => row.kind;

function EmptyList({
  status,
  syncedAt,
  now,
  onRetry,
}: {
  status: ReturnType<typeof useRemoteStatus>;
  syncedAt?: number;
  now: number;
  onRetry(): void;
}) {
  if (status.phase === 'unpaired') {
    return (
      <View style={styles.empty}>
        <Notice
          title="No Mac paired"
          detail="On your Mac, open Settings › Remote control, turn it on and press Pair a device. Scan the code it shows, then type the six digits it asks for — at the Mac, not here."
          meta="Remote control works only while this phone and your Mac are on the same Wi-Fi. There is no relay and no account: nothing leaves your network."
        />
      </View>
    );
  }
  if (status.phase === 'connected') {
    return (
      <View style={styles.empty}>
        <Notice title="No sessions yet" detail="Start one on your Mac and it appears here." />
      </View>
    );
  }
  return (
    <View style={styles.empty}>
      <Notice
        title={status.title}
        detail={status.detail}
        meta={syncedAt === undefined ? 'This phone has not synced with your Mac yet.' : `Last synced ${timeAgo(syncedAt, now, 'long')}.`}
        {...(status.retrying ? {} : { action: { label: 'Try again', onPress: onRetry } })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingTop: 12, paddingBottom: 8, gap: 4 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  rowCard: { borderTopWidth: 0, borderBottomWidth: 0 },
  staleBanner: { paddingTop: 8, paddingBottom: 4 },
  empty: { paddingTop: 16 },
});
