// Settings › Archived sessions — the way back from an archive, on the phone (docs/REMOTE.md §3.3, ARCHITECTURE §5.8c, DESIGN §6.18).
//
// This screen exists because without it Archive is a one-way door from the sofa. The Mac opened `conversations:unarchive` and
// `storage:archived` to a paired device for exactly that reason: a device that can archive a session and cannot list the archived
// ones sends its owner to the Mac to undo a tap it offered them. Archiving hides a session from `projects.summaries`, from
// `projects.sessions` and from every list this app draws, so **this is the only list it appears in**, and it is one `storage.archived()`
// rather than anything the event stream carries.
//
// Two things the screen deliberately does not do:
//   - **Restore does not open the session.** The Mac's own Restore does not either, and DESIGN §6.18 gives the reason: a session
//     reappearing must not read as one that had started working again. Nothing is started; the notice names where it went.
//   - **It offers one action per row, and says why.** Deleting an archived session and its transcripts is `conversations:remove`
//     behind `write` plus a guard, and `storage:remove` and `app:revealPath` are closed to a phone outright — so the absence is
//     stated under the list rather than left as a shorter row than the Mac's (REMOTE.md §9).
//
// A stack route outside `(tabs)`, so it does not inherit the tab layout's provider and wraps its own `LiveRemote` — without it
// `useRemoteStore()` falls through to `disconnectedStore` and the screen says "not connected" for ever.
//
// On a tablet the page keeps a column's width, centred (src/layout `Column`, DESIGN §6.17 "On a tablet").

import { router } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { ArchivedSession } from '@shared/models';

import { ArchivedRow, Banner, Notice, Screen, Text } from '../src/components';
import { CapabilityNote } from '../src/components/sheets/OptionRow';
import { Column } from '../src/layout';
import { archivedTotalLine, restoredLine } from '../src/session/archived';
import { sessionControls, type ControlContext } from '../src/session/controls';
import { LiveRemote } from '../src/session/live';
import { useAccess, useRemoteStatus, useRemoteStore } from '../src/session/remote';
import { useNow } from '../src/session/useNow';
import { useTheme } from '../src/theme';

export default function ArchivedScreen() {
  return (
    <LiveRemote>
      <ArchivedView />
    </LiveRemote>
  );
}

/** The desktop's own shape (StorageSection): loading, ready or a named error — never a spinner standing in for all three. */
type ListState = { status: 'loading' } | { status: 'ready'; rows: ArchivedSession[] } | { status: 'error'; error: string };

/**
 * Something the owner has to read once. Two tones, as on the session screen: a restore that worked and one that was refused
 * wearing the same word would teach the owner to skip both.
 */
type Notice = { tone: 'info' | 'warn'; text: string };

function ArchivedView() {
  const theme = useTheme();
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const access = useAccess();
  const now = useNow();
  const [state, setState] = useState<ListState>({ status: 'loading' });
  const [busyId, setBusyId] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  /** Bumped per attempt and on unmount, so only the newest `storage.archived()` may write to `state`. */
  const loadSeq = useRef(0);

  const connected = status.phase === 'connected';
  const controlContext: ControlContext = useMemo(
    () => ({ connected, caps: access.caps, ...(access.capsUntil !== undefined ? { capsUntil: access.capsUntil } : {}), ...(access.policy ? { policy: access.policy } : {}), now }),
    [connected, access, now],
  );
  const controls = useMemo(() => sessionControls(controlContext), [controlContext]);
  const listable = controls.archivedList.enabled;
  const listReason = controls.archivedList.reason;

  // A notice is read and then gone, on the session screen's own six seconds.
  useEffect(() => {
    if (notice === undefined) return;
    const timer = setTimeout(() => setNotice(undefined), 6_000);
    return () => clearTimeout(timer);
  }, [notice]);

  /**
   * One `storage.archived()`. The policy is asked first, so a Mac that has moved this channel behind a capability gives its own
   * sentence here instead of costing a round trip that ends in a refusal (session/controls.ts).
   */
  const load = useCallback(() => {
    const api = store.api();
    if (!listable || !api) {
      setState({ status: 'error', error: listReason ?? 'Not connected to your Mac.' });
      return;
    }
    // `storage.archived` does one `stat` per segment across every archived session and takes the ordinary 15 s timeout, so it is
    // the call on this screen most likely to outlive the answer the owner is still waiting for. The sequence number is what makes
    // a slow first attempt unable to overwrite the "Try again" that followed it.
    const seq = (loadSeq.current += 1);
    setState({ status: 'loading' });
    void api.storage.archived().then(
      (rows) => {
        if (loadSeq.current === seq) setState({ status: 'ready', rows });
      },
      (e: unknown) => {
        if (loadSeq.current === seq) setState({ status: 'error', error: messageOf(e) });
      },
    );
  }, [store, listable, listReason]);

  // On mount, and again whenever the channel opens or closes underneath the screen — a reconnect is the common one.
  useEffect(() => {
    load();
    return () => {
      loadSeq.current += 1;
    };
  }, [load]);

  const restore = useCallback(
    async (row: ArchivedSession) => {
      const api = store.api();
      if (!api || !controls.unarchive.enabled) {
        setNotice({ tone: 'warn', text: controls.unarchive.reason ?? 'Not available from this phone.' });
        return;
      }
      const conversationId = row.conversation.id;
      setBusyId(conversationId);
      try {
        await api.conversations.unarchive(conversationId);
        // The row leaves this list here, because nothing tells it to: this list is a one-shot call with no event behind it. The
        // Sessions list puts itself back on its own — `unarchive` bumps the record, so the Mac emits `conversation.updated` and
        // then a debounced `summaries.changed`, both of which are always streamed to a paired device. A cold sync would re-run
        // five calls to learn what is already on its way.
        setState((s) => (s.status === 'ready' ? { status: 'ready', rows: s.rows.filter((r) => r.conversation.id !== conversationId) } : s));
        setNotice({ tone: 'info', text: restoredLine(row.conversation.title) });
      } catch (e) {
        setNotice({ tone: 'warn', text: messageOf(e) });
      } finally {
        setBusyId(undefined);
      }
    },
    [store, controls.unarchive],
  );

  const rows = state.status === 'ready' ? state.rows : [];
  // The rows are full-bleed and inset themselves, so the panels around them take the same `listGutter` off the theme rather
  // than a number — the title, the notices and a row's title all have to start on one line (Sessions and Approvals do this).
  const gutter = { paddingHorizontal: theme.layout.listGutter };

  return (
    <Screen edges={PAGE_EDGES}>
      <Column>
        <View style={[styles.header, { paddingHorizontal: theme.layout.listGutter, paddingBottom: theme.space.lg }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to settings"
            onPress={() => router.back()}
            hitSlop={12}
            style={styles.chevron}
          >
            <ChevronLeft size={20} color={theme.colours.text2} />
          </Pressable>
          <View style={styles.headerBody}>
            <Text variant="screenTitle">Archived sessions</Text>
            {rows.length > 0 ? <Text variant="meta">{archivedTotalLine(rows)}</Text> : null}
          </View>
        </View>

        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: theme.space['4xl'] }]} keyboardShouldPersistTaps="handled">
          {notice ? (
            <View style={[gutter, styles.notice]}>
              <Banner
                tone={notice.tone === 'warn' ? 'warning' : 'primary'}
                title={notice.tone === 'warn' ? "That didn't go through" : 'Done'}
                detail={notice.text}
              />
            </View>
          ) : null}

          {!connected ? (
            <View style={gutter}>
              <Notice
                title={status.title}
                detail={status.detail ?? 'The archive is read from your Mac, so this list needs the connection.'}
                {...(status.retrying ? {} : { action: { label: 'Try again', onPress: load } })}
              />
            </View>
          ) : state.status === 'loading' ? (
            <View style={gutter}>
              <Notice
                title="Reading the archive…"
                detail="Your Mac is measuring what each archived session still has on disk, which is why this is not instant."
              />
            </View>
          ) : state.status === 'error' ? (
            <View style={gutter}>
              <Notice title="Couldn't read the archived sessions" detail={state.error} action={{ label: 'Try again', onPress: load }} />
            </View>
          ) : rows.length === 0 ? (
            <View style={gutter}>
              <Notice title="Nothing is archived" detail="Archive a session from its ⋯ menu and it waits here." />
            </View>
          ) : (
            <View>
              {rows.map((row) => (
                <ArchivedRow
                  key={row.conversation.id}
                  row={row}
                  now={now}
                  busy={busyId === row.conversation.id}
                  control={controls.unarchive}
                  onRestore={restore}
                />
              ))}
            </View>
          )}

          {/* The two actions the Mac's row has and this one cannot: `conversations:remove` needs `write` and passes a guard, and
              `storage:remove` and `app:revealPath` are closed to a phone at any capability. Said, rather than silently missing. */}
          <View style={[gutter, styles.foot]}>
            <CapabilityNote reason="Deleting an archived session and its transcripts is done at your Mac, in Settings › Storage." />
          </View>
        </ScrollView>
      </Column>
    </Screen>
  );
}

/** This screen owns its bottom inset: it is a stack route, so there is no tab bar underneath to have inset it already. */
const PAGE_EDGES = ['top', 'left', 'right', 'bottom'] as const;

function messageOf(e: unknown): string {
  return e instanceof Error && e.message.trim() ? e.message.trim() : 'Your Mac did not answer.';
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  chevron: { width: 28, height: 28, alignItems: 'flex-start', justifyContent: 'center' },
  headerBody: { flex: 1, minWidth: 0, gap: 2 },
  content: { paddingTop: 4 },
  notice: { paddingBottom: 12 },
  foot: { paddingTop: 16 },
});
