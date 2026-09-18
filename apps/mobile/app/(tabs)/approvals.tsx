// Approvals — every request waiting on the Mac, newest first (docs/REMOTE.md §6, phase 5).
//
// This is the screen the owner opens when a notification arrives, so it is built to be answered in one tap plus a confirm: each
// card carries its own project and session, what is being asked and how long it has waited, and the answer happens here rather
// than after a navigation.
//
// The list is `LiveSessionState.pendingPermissions` across every live session and nothing else (§6). A request answered at the
// Mac leaves that list on the next `summaries.changed`, so a card cannot go stale into a wrong state — and one answered here is
// hidden immediately, because the Mac's summaries are debounced and a card that lingers for half a second is a card that gets
// answered twice.

import { useBottomTabBarHeight } from 'expo-router/js-tabs';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { timeAgo } from '@shared/format';

import { ApprovalCard, approvalInbox, inboxLine, waitedLabel, type AnsweredEvent } from '../../src/approvals';
import { Notice, Screen, StatusDot, Text } from '../../src/components';
import { CONNECTION_TONE_COLOUR } from '../../src/components/tones';
import { LiveRemote } from '../../src/session/live';
import { useCatalogue, useRemoteStatus, useRemoteStore } from '../../src/session/remote';
import { useNow } from '../../src/session/useNow';
import { useTheme } from '../../src/theme';

export default function ApprovalsScreen() {
  return (
    <LiveRemote>
      <ApprovalsView />
    </LiveRemote>
  );
}

function ApprovalsView() {
  const theme = useTheme();
  const router = useRouter();
  const tabBarHeight = useBottomTabBarHeight();
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const catalogue = useCatalogue();
  const now = useNow(30_000);
  const [refreshing, setRefreshing] = useState(false);
  // Answered here, and not yet gone from the Mac's summaries. Keyed by conversation and request, so a new request in the same
  // session is never hidden by an old answer. It grows only with the number of cards answered in one sitting.
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());

  const entries = useMemo(() => approvalInbox(catalogue.summaries, catalogue.projects), [catalogue.summaries, catalogue.projects]);
  const waiting = useMemo(() => entries.filter((entry) => !answered.has(entry.key)), [entries, answered]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.refresh().finally(() => setRefreshing(false));
  }, [store]);

  const onAnswered = useCallback((event: AnsweredEvent) => {
    setAnswered((set) => new Set(set).add(`${event.conversationId}:${event.requestId}`));
  }, []);

  const connected = status.phase === 'connected';
  const line = inboxLine(waiting);

  return (
    <Screen>
      <View style={[styles.header, { paddingHorizontal: theme.space['3xl'] }]}>
        <Text variant="pageTitle">Approvals</Text>
        <View style={styles.statusLine}>
          <StatusDot tone={connected ? 'running' : 'idle'} label={status.title} />
          <Text variant="meta" style={{ color: theme.colours[CONNECTION_TONE_COLOUR[status.tone]] }}>
            {status.title}
          </Text>
          {line ? <Text variant="meta">{`· ${line}`}</Text> : null}
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[styles.list, { paddingHorizontal: theme.space['2xl'], paddingBottom: tabBarHeight + theme.space['3xl'] }]}
        // A ScrollView rather than a FlashList: the inbox is a handful of tall cards, two of which hold a text field, and a
        // recycled cell that re-mounts a field under the keyboard loses what was typed into it.
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.colours.text3} colors={[theme.colours.primary]} />
        }
      >
        {waiting.length === 0 ? (
          <Empty connected={connected} status={status} syncedAt={catalogue.syncedAt} now={now} onRetry={refresh} />
        ) : (
          waiting.map((entry) => (
            <ApprovalCard
              key={entry.key}
              conversationId={entry.conversationId}
              request={entry.request}
              waiting={entry.waiting}
              position={entry.position}
              cwd={entry.cwd}
              context={entry.projectName ? `${entry.projectName} · ${entry.sessionTitle}` : entry.sessionTitle}
              waited={waitedLabel(entry, now)}
              onOpenSession={() => router.push(`/session/${entry.conversationId}`)}
              onAnswered={onAnswered}
            />
          ))
        )}
      </ScrollView>
    </Screen>
  );
}

function Empty({
  connected,
  status,
  syncedAt,
  now,
  onRetry,
}: {
  connected: boolean;
  status: ReturnType<typeof useRemoteStatus>;
  syncedAt?: number;
  now: number;
  onRetry(): void;
}) {
  if (connected) {
    return (
      <View style={styles.empty}>
        <Notice
          title="Nothing is waiting"
          detail="When a session on your Mac needs an answer — a tool to allow, a plan to approve, a question to answer — it appears here."
          meta="This phone shows what is waiting only while it is open and on the same Wi-Fi as your Mac. A session that needs you while the app is closed simply waits."
        />
      </View>
    );
  }
  return (
    <View style={styles.empty}>
      <Notice
        title={status.title}
        detail={status.detail ?? 'Nothing can be answered from here until this phone can reach your Mac.'}
        meta={syncedAt === undefined ? 'This phone has not synced with your Mac yet.' : `Last synced ${timeAgo(syncedAt, now, 'long')}.`}
        {...(status.retrying ? {} : { action: { label: 'Try again', onPress: onRetry } })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingTop: 12, paddingBottom: 8, gap: 4 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  list: { paddingTop: 8, gap: 12 },
  empty: { paddingTop: 16 },
});
