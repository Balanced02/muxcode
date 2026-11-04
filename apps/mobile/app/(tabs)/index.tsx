// Sessions — every session on the paired Mac, the ones waiting on the owner first, the rest grouped by project (docs/REMOTE.md
// phase 4, phase 5).
//
// This is the screen the app exists for: open it, and see what the Mac has been doing. The block at the top is the sharpened
// version of that — the sessions that need an answer, lifted out of their projects behind an amber rail, so the reason to pick
// the phone up is the first thing on it. Everything below is the list: a project heading, then full-bleed 64 pt rows separated
// by hairlines.
//
// Phase 5 adds one control — a + that starts a session in a project — because a phone that can drive a session but not begin
// one sends the owner back to the Mac for the cheapest step of all. `conversations:create` is an `allow` channel; a worktree,
// which is not offered here, is the part of it that needs a capability (src/components/sessions/NewSessionSheet.tsx).

import { FlashList } from '@shopify/flash-list';
import { useBottomTabBarHeight } from 'expo-router/js-tabs';
import { useRouter } from 'expo-router';
import Plus from 'lucide-react-native/icons/plus';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import type { CreateConversationOptions } from '@shared/ipc';
import { timeAgo } from '@shared/format';

import { Notice, Screen, StatusDot, Text } from '../../src/components';
import { NewSessionSheet } from '../../src/components/sessions/NewSessionSheet';
import { GroupHeader } from '../../src/components/sessions/GroupHeader';
import { SessionRow } from '../../src/components/sessions/SessionRow';
import { CONNECTION_TONE_COLOUR } from '../../src/components/tones';
import { sessionControls, type ControlContext } from '../../src/session/controls';
import { AWAITING, awaitingGroup, groupSessions, sessionListRows, sessionsLine, type SessionListRow } from '../../src/session/groups';
import { LiveRemote } from '../../src/session/live';
import { useAccess, useCatalogue, useRemoteStatus, useRemoteStore } from '../../src/session/remote';
import { accountOf, movedAt, sessionStatus } from '../../src/session/status';
import { useNow } from '../../src/session/useNow';
import { alpha, useTheme } from '../../src/theme';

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
  const access = useAccess();
  const now = useNow();
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const groups = useMemo(() => groupSessions(catalogue.summaries, catalogue.projects), [catalogue.summaries, catalogue.projects]);
  const awaiting = useMemo(() => awaitingGroup(catalogue.summaries), [catalogue.summaries]);
  const rows = useMemo(() => sessionListRows(groups, awaiting), [groups, awaiting]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.refresh().finally(() => setRefreshing(false));
  }, [store]);

  const open = useCallback((conversationId: string) => router.push(`/session/${conversationId}`), [router]);

  const connected = status.phase === 'connected';
  const controlContext: ControlContext = useMemo(
    () => ({ connected, caps: access.caps, ...(access.capsUntil !== undefined ? { capsUntil: access.capsUntil } : {}), ...(access.policy ? { policy: access.policy } : {}), now }),
    [connected, access, now],
  );
  const controls = useMemo(() => sessionControls(controlContext), [controlContext]);

  /**
   * A new session, then straight into it. The mode and the effort are deliberately absent from the options: leaving them out
   * means the Mac's own `defaultPermissionMode` and `defaultEffort` apply, which is both what the owner already chose and the
   * one shape of `conversations:create` that passes the `permissionMode` guard without a capability (REMOTE.md §3.3).
   */
  const create = useCallback(
    async (projectId: string, accountId: string) => {
      const api = store.api();
      if (!api) return;
      const opts: CreateConversationOptions = { accountId };
      const conversation = await api.conversations.create(projectId, opts);
      router.push(`/session/${conversation.id}`);
    },
    [store, router],
  );

  // The awaiting block's chrome: a 6 % warning wash behind a 2 px warning rail, inset from both edges. Drawn on the header and
  // on each of its rows rather than on one wrapper, so the block is still a run of cells FlashList can recycle.
  const awaitingChrome = useMemo(
    () => ({
      marginHorizontal: theme.layout.listGutter,
      backgroundColor: alpha(theme.colours.warning, 6),
      borderLeftColor: theme.colours.warning,
    }),
    [theme],
  );

  const renderItem = useCallback(
    ({ item }: { item: SessionListRow }) => {
      if (item.kind === 'group') return <GroupHeader group={item.group} first={item.first} />;
      const summary = item.summary;
      const inset = item.groupKey === AWAITING;
      const row = (
        <SessionRow
          summary={summary}
          status={sessionStatus(summary, { accounts: catalogue.accounts, usage: catalogue.usage, now })}
          account={accountOf(summary, catalogue.accounts)}
          movedAt={movedAt(summary)}
          now={now}
          onPress={open}
          divider={!inset}
          inset={inset}
        />
      );
      if (!inset) return row;
      return (
        <View
          style={[
            styles.awaitingBody,
            awaitingChrome,
            // The block closes on its last waiting session: 8 pt of floor, the corner the rail does not round, and the gap
            // before the first project heading.
            item.last && { paddingBottom: 8, marginBottom: theme.space['2xl'], borderBottomRightRadius: theme.radii.control },
          ]}
        >
          {row}
        </View>
      );
    },
    [awaitingChrome, catalogue.accounts, catalogue.usage, now, open, theme.radii.control, theme.space],
  );

  const stale = !connected && catalogue.syncedAt !== undefined;

  return (
    <Screen>
      <View style={[styles.header, { paddingHorizontal: theme.layout.listGutter }]}>
        <View style={styles.headerRow}>
          <Text
            variant="pageTitle"
            style={styles.title}
            // The canvas has no room for a count under the title, so the count is what a screen reader hears instead.
            {...(catalogue.summaries.length > 0 ? { accessibilityLabel: `Sessions. ${sessionsLine(catalogue.summaries, groups)}` } : {})}
          >
            Sessions
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="New session"
            accessibilityState={{ disabled: !controls.create.enabled }}
            {...(controls.create.enabled ? {} : { accessibilityHint: controls.create.reason })}
            onPress={() => setCreating(true)}
            hitSlop={10}
            style={({ pressed }) => [
              styles.new,
              {
                backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface2,
                borderColor: theme.colours.border,
                borderRadius: theme.radii.control,
                opacity: controls.create.enabled ? 1 : 0.5,
              },
            ]}
          >
            <Plus size={18} color={theme.colours.text} />
          </Pressable>
        </View>
        {/* The link, said out loud only when it has news. Connected and current is the state the whole screen already shows;
            anything else — connecting, asleep, Local Network denied, unpaired — is a fact the list below cannot carry. */}
        {connected ? null : (
          <View style={styles.statusLine}>
            <StatusDot tone="idle" size={6} label={status.title} />
            <Text variant="meta" style={{ color: theme.colours[CONNECTION_TONE_COLOUR[status.tone]] }}>
              {status.title}
            </Text>
          </View>
        )}
        {notice ? (
          <Text variant="meta" tone="warningText">
            {notice}
          </Text>
        ) : null}
      </View>

      <FlashList
        data={rows}
        renderItem={renderItem}
        keyExtractor={keyOf}
        getItemType={typeOf}
        // No horizontal padding: a row's hairline runs the full width of the screen, and the rows hold their own gutter.
        contentContainerStyle={{ paddingBottom: tabBarHeight + theme.space['3xl'] }}
        ListEmptyComponent={<EmptyList status={status} syncedAt={catalogue.syncedAt} now={now} onRetry={refresh} />}
        ListHeaderComponent={
          stale ? (
            <View style={[styles.banner, { paddingHorizontal: theme.layout.listGutter }]}>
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

      <NewSessionSheet
        open={creating}
        onClose={() => setCreating(false)}
        projects={catalogue.projects}
        accounts={catalogue.accounts}
        usage={catalogue.usage}
        {...(catalogue.settings?.defaultAccountId ? { defaultAccountId: catalogue.settings.defaultAccountId } : {})}
        grokSessions={catalogue.grokSessions === true}
        copilotSessions={catalogue.copilotSessions === true}
        codexSessions={catalogue.codexSessions === true}
        control={controls.create}
        onCreate={create}
        onNotice={setNotice}
        now={now}
      />
    </Screen>
  );
}

const keyOf = (row: SessionListRow) => row.key;
/** A waiting row and a project row are the same component but not the same cell: one carries the block's rail, the other a
 *  hairline, and the same is true of the two headings. Telling FlashList so keeps it from recycling one shape into the other. */
const typeOf = (row: SessionListRow) => {
  const awaiting = row.kind === 'group' ? row.group.key === AWAITING : row.groupKey === AWAITING;
  return awaiting ? `awaiting-${row.kind}` : row.kind;
};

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
  const theme = useTheme();
  const gutter = { paddingHorizontal: theme.layout.listGutter };
  if (status.phase === 'unpaired') {
    return (
      <View style={[styles.empty, gutter]}>
        <Notice
          title="No Mac paired"
          detail="On your Mac, open Settings › Remote control, turn it on and press Pair a device. Scan the code it shows, then type the six digits it asks for — at the Mac, not here."
          meta="Remote control works only while this phone and your Mac are on the same Wi-Fi. There is no relay and no account: nothing leaves your network."
        />
      </View>
    );
  }
  if (status.phase === 'connected') {
    // Connected is not the same as synced. The cold sync is one round trip plus whatever `summaries()` costs the Mac — a git
    // status and a transcript tail per session — so there is a real window where the socket is up and this phone has been told
    // nothing yet. Saying "no sessions yet" in that window is a confident lie about the owner's own Mac, and it is the one the
    // owner reads first after pairing.
    if (syncedAt === undefined) {
      return (
        <View style={[styles.empty, gutter]}>
          <Notice
            title="Getting your sessions…"
            detail="Your Mac is gathering them. It looks at every session's branch and what it last did, so the first list after pairing is the slowest one."
          />
        </View>
      );
    }
    return (
      <View style={[styles.empty, gutter]}>
        <Notice title="No sessions yet" detail="Start one on your Mac and it appears here." />
      </View>
    );
  }
  return (
    <View style={[styles.empty, gutter]}>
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
  // 6 above the title and 14 below it: the canvas's top gutter, measured from the safe area rather than the status bar.
  header: { paddingTop: 6, paddingBottom: 14, gap: 6 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flex: 1, minWidth: 0 },
  new: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  awaitingBody: { borderLeftWidth: 2 },
  banner: { paddingBottom: 12 },
  empty: { paddingTop: 8 },
});
