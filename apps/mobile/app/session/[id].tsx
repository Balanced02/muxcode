// One session's transcript (docs/REMOTE.md phase 4, DESIGN §6.1).
//
// Read-only, deliberately and visibly: there is no composer, no Allow / Deny and no terminal. What replaces them is a sentence.
// A session waiting on a permission says what is waiting and that the answer happens at the Mac; a limited one says which
// account ran out and when it comes back. A dead control would be worse than an absent one — it would look like the phone
// could act and had failed to.

import { useRouter, useLocalSearchParams } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { plural } from '@shared/format';

import { AccountBadge, Banner, Notice, Screen, StatusDot, Text, TranscriptList, TranscriptProvider } from '../../src/components';
import { SESSION_TONE_TEXT } from '../../src/components/tones';
import { LiveRemote } from '../../src/session/live';
import { useConversation, useCatalogue, useRemoteStatus, useRemoteStore, useSummary } from '../../src/session/remote';
import { buildRows, type TranscriptRow } from '../../src/session/rows';
import { limitLine, permissionLine, sessionStatus } from '../../src/session/status';
import { useNow } from '../../src/session/useNow';
import { useTheme } from '../../src/theme';

export default function SessionScreen() {
  return (
    <LiveRemote>
      <SessionView />
    </LiveRemote>
  );
}

function SessionView() {
  const theme = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = typeof id === 'string' ? id : '';
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const catalogue = useCatalogue();
  const view = useConversation(conversationId);
  const summary = useSummary(conversationId);
  const now = useNow(10_000);
  const [refreshing, setRefreshing] = useState(false);

  // The previous rows are kept so `buildRows` can hand back the same object for every row whose items did not change; that is
  // what lets the memoised row components skip a streaming flush instead of reconciling the whole list.
  const previous = useRef<readonly TranscriptRow[]>([]);
  const rows = useMemo(() => {
    const next = buildRows(view.items, { previous: previous.current, ...(view.earlier ? { earlier: view.earlier } : {}) });
    previous.current = next;
    return next;
  }, [view.items, view.earlier]);

  const conversation = view.conversation ?? summary?.conversation;
  const project = catalogue.projects.find((p) => p.id === conversation?.projectId);
  const accountId = view.live?.accountId ?? summary?.accountId;
  const account = catalogue.accounts.find((a) => a.id === accountId);
  const aliasOf = useCallback(
    (accountIdToName: string) => catalogue.accounts.find((a) => a.id === accountIdToName)?.alias ?? accountIdToName,
    [catalogue.accounts],
  );
  const context = useMemo(
    () => ({ cwd: conversation?.cwd ?? '', userInitial: 'Y', accountAlias: aliasOf }),
    [conversation?.cwd, aliasOf],
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.loadEarlier(conversationId).finally(() => setRefreshing(false));
  }, [store, conversationId]);

  const state = summary ? sessionStatus(summary, { accounts: catalogue.accounts, usage: catalogue.usage, now }) : undefined;
  const pending = view.live?.pendingPermissions ?? [];
  const limit = view.live?.limit;

  // What is absent on purpose, said out loud. Phase 4 has no Allow, no Deny and no composer, so each of these names the thing
  // that is waiting and sends the owner to the Mac (docs/REMOTE.md §8, §9).
  const banners = [
    pending.length > 0 ? (
      <Banner
        key="pending"
        tone="warning"
        title={pending.length === 1 ? 'Waiting for you at the Mac' : `${plural(pending.length, 'request')} waiting at the Mac`}
        detail="This phone can watch but not answer. Approve or deny it on your Mac — until then the session waits, and nothing is lost."
        meta={permissionLine(pending[0]!)}
      />
    ) : null,
    limit ? (
      <Banner
        key="limit"
        tone="warning"
        title="This account has hit its limit"
        detail="The session is paused until the window resets. Switch it to another account on your Mac to carry on now."
        {...(summary ? { meta: limitLine(summary, { accounts: catalogue.accounts, now }) } : {})}
      />
    ) : null,
    view.live?.phase === 'error' && view.live.lastError ? (
      <Banner key="error" tone="error" title="The session stopped with an error" detail={view.live.lastError} />
    ) : null,
    status.phase !== 'connected' ? (
      <Banner
        key="offline"
        tone="text3"
        title={status.title}
        detail={status.detail ?? 'This transcript is what the phone had when it last synced.'}
      />
    ) : null,
  ].filter((node) => node !== null);

  return (
    <Screen>
      <View style={[styles.header, { borderBottomColor: theme.colours.border, paddingHorizontal: theme.space['2xl'] }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to sessions" onPress={() => router.back()} hitSlop={10} style={styles.back}>
          <ChevronLeft size={20} color={theme.colours.text2} />
        </Pressable>
        <View style={styles.headerBody}>
          <Text variant="sessionTitle" numberOfLines={1}>
            {conversation?.title ?? 'Session'}
          </Text>
          <View style={styles.headerMeta}>
            {state ? <StatusDot tone={state.tone} label={state.label} /> : null}
            {state ? (
              <Text variant="meta" tone={SESSION_TONE_TEXT[state.tone]}>
                {state.label}
              </Text>
            ) : null}
            {project ? <Text variant="meta" numberOfLines={1}>{`· ${project.name}`}</Text> : null}
          </View>
        </View>
        <AccountBadge account={account} size={24} />
      </View>

      {/* Pinned under the header, not scrolled with the transcript (DESIGN §6.1 availability banner): what a session wants
          from the owner must not be something they have to scroll back up to find. */}
      {banners.length > 0 ? <View style={[styles.banners, { paddingHorizontal: theme.space['2xl'] }]}>{banners}</View> : null}

      {rows.length === 0 && !view.loading ? (
        <View style={[styles.empty, { paddingHorizontal: theme.space['2xl'] }]}>
          <Notice
            title={status.phase === 'connected' ? 'Nothing here yet' : status.title}
            detail={status.phase === 'connected' ? 'This session has not said anything.' : status.detail}
            {...(view.error ? { meta: view.error } : {})}
          />
        </View>
      ) : (
        <TranscriptProvider value={context}>
          <TranscriptList
            rows={rows}
            bottomInset={theme.space['3xl']}
            onRefresh={view.earlier ? refresh : undefined}
            refreshing={refreshing}
          />
        </TranscriptProvider>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { marginLeft: -6 },
  headerBody: { flex: 1, minWidth: 0, gap: 2 },
  headerMeta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  banners: { gap: 10, paddingTop: 10 },
  empty: { paddingTop: 16 },
});
