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
import { alpha, useTheme } from '../../src/theme';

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
  // The account behind each card's monogram. A map rather than a find per card: the inbox can hold a session's whole queue, and
  // every one of those cards asks the same question of the same short list.
  const accounts = useMemo(() => new Map((catalogue.accounts ?? []).map((a) => [a.id, a])), [catalogue.accounts]);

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
      <View style={[styles.header, { paddingHorizontal: theme.layout.listGutter }]}>
        <View style={styles.titleRow}>
          <Text variant="pageTitle">Approvals</Text>
          {/* The canvas's count pill: clay at 18 % inside a 45 % ring. It says the same number as the tab's badge, which is the
              point — the badge that brought the owner here is still on screen beside the title that answers it. */}
          {waiting.length > 0 ? (
            <View
              style={[
                styles.pill,
                { backgroundColor: alpha(theme.colours.primary, 18), borderColor: alpha(theme.colours.primary, 45), borderRadius: theme.radii.pill },
              ]}
            >
              <Text variant="badge" tone="primaryText" accessibilityLabel={`${waiting.length} waiting`}>
                {waiting.length}
              </Text>
            </View>
          ) : null}
        </View>
        {/* Not on the canvas, which draws a phone that is always connected. Kept, and kept here: a card that cannot be answered
            has to say so before it is read, not after it is pressed (docs/REMOTE.md §9). */}
        <View style={styles.statusLine}>
          <StatusDot tone={connected ? 'running' : 'idle'} label={status.title} />
          <Text variant="meta" style={{ color: theme.colours[CONNECTION_TONE_COLOUR[status.tone]] }}>
            {status.title}
          </Text>
          {line ? <Text variant="meta">{`· ${line}`}</Text> : null}
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[styles.list, { paddingHorizontal: theme.layout.cardGutter, paddingBottom: tabBarHeight + theme.space['3xl'] }]}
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
          waiting.map((entry) => {
            const account = entry.accountId === undefined ? undefined : accounts.get(entry.accountId);
            return (
              <ApprovalCard
                key={entry.key}
                conversationId={entry.conversationId}
                request={entry.request}
                waiting={entry.waiting}
                position={entry.position}
                cwd={entry.cwd}
                context={entry.projectName ? `${entry.projectName} · ${entry.sessionTitle}` : entry.sessionTitle}
                {...(account ? { account } : {})}
                waited={waitedLabel(entry, now)}
                onOpenSession={() => router.push(`/session/${entry.conversationId}`)}
                onAnswered={onAnswered}
              />
            );
          })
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
    // Same window as the Sessions tab: the socket is up before the first `summaries()` lands, and "nothing is waiting" is a
    // claim about the Mac that this phone cannot make until it has been told. An approval the owner is waiting on is the worst
    // thing to be wrong about.
    if (syncedAt === undefined) {
      return (
        <View style={styles.empty}>
          <Notice
            title="Checking with your Mac…"
            detail="Nothing can be said about what is waiting until this phone has heard back. It is one round trip; the first one after pairing is the slowest."
          />
        </View>
      );
    }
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
  header: { paddingTop: 6, paddingBottom: 14, gap: 4 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pill: { minWidth: 20, height: 20, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  list: { gap: 12 },
  empty: { paddingTop: 16 },
});
