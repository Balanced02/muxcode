// One session, now driveable (docs/REMOTE.md §8 phase 5, DESIGN §6.1).
//
// Phase 4 read this screen. Phase 5 writes from it: the transcript is unchanged, and under it sit the permission card, the
// session's chips and the composer. The four things worth stating, because they are what a phone gets wrong:
//
//   - **The keyboard.** One `KeyboardAvoidingView` around the whole column, `padding` on iOS and `height` on Android (which
//     resizes the window itself). The transcript is the flexing child, so the keyboard shortens the list rather than pushing the
//     composer off the bottom. The safe-area bottom inset is applied to the composer **only while the keyboard is down**: the
//     keyboard's own frame already covers the home indicator, so keeping the inset would leave a 34-point gap above it.
//   - **The safe areas.** `Screen` insets top and sides; the bottom is this screen's (there is no tab bar here), which is why it
//     is handled at the composer and not at the canvas.
//   - **A streaming turn while the owner is typing.** The draft is state on *this* screen, not inside the composer and not in
//     the transcript's tree, so 125 ms `items` flushes cannot touch it. The list keeps its own position
//     (`maintainVisibleContentPosition`) and follows the tail only when the reader is already at it, so a reply growing under a
//     half-typed message neither steals the scroll nor drops a keystroke.
//   - **The draft is shared with the approval card.** ExitPlanMode's "Keep planning" sends the composer's text as the deny
//     feedback and then clears it — the same behaviour as the desktop, where it is literally the same text box. The card itself
//     is `src/approvals`; this screen supplies the queue, the transcript the plan is read from, and the capability snapshot its
//     own toolbar is already drawn from, and it answers nothing itself.

import { useRouter, useLocalSearchParams } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { EffortLevel, PermissionMode } from '@shared/models';

import { SessionApprovalCard } from '../../src/approvals';
import { AccountBadge, Banner, Notice, Screen, StatusDot, Text, TranscriptList, TranscriptProvider } from '../../src/components';
import { SESSION_TONE_TEXT } from '../../src/components/tones';
import { EffortSheet } from '../../src/components/session/EffortSheet';
import { ModeSheet } from '../../src/components/session/ModeSheet';
import { ModelSheet } from '../../src/components/session/ModelSheet';
import { SessionControlsRow } from '../../src/components/session/SessionControls';
import { SessionMenu } from '../../src/components/session/SessionMenu';
import { SwitchSheet } from '../../src/components/session/SwitchSheet';
import { Composer, type NativeCommand } from '../../src/composer/Composer';
import { sessionControls, type ControlContext } from '../../src/session/controls';
import { LiveRemote } from '../../src/session/live';
import { useAccess, useCatalogue, useConversation, useRemoteStatus, useRemoteStore, useSummary } from '../../src/session/remote';
import { buildRows, type TranscriptRow } from '../../src/session/rows';
import { limitLine, sessionStatus } from '../../src/session/status';
import { useNow } from '../../src/session/useNow';
import { useTheme } from '../../src/theme';

export default function SessionScreen() {
  return (
    <LiveRemote>
      <SessionView />
    </LiveRemote>
  );
}

type OpenSheet = 'none' | 'model' | 'effort' | 'mode' | 'menu' | 'switch';

/**
 * Something the owner has to read once: a refusal from the Mac, a slash command MuxCode will not run, or the confirmation that
 * a session has moved to another account. Two tones, because a success and a refusal wearing the same amber would teach the
 * owner to ignore both.
 */
type Notice = { tone: 'info' | 'warn'; text: string };

function SessionView() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = typeof id === 'string' ? id : '';
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const catalogue = useCatalogue();
  const access = useAccess();
  const view = useConversation(conversationId);
  const summary = useSummary(conversationId);
  const now = useNow(10_000);
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState<OpenSheet>('none');
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const warn = useCallback((text: string) => setNotice({ tone: 'warn', text }), []);
  const inform = useCallback((text: string) => setNotice({ tone: 'info', text }), []);
  const [keyboardUp, setKeyboardUp] = useState(false);

  // The bottom inset belongs to the composer only while the keyboard is down (see the header note).
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboardUp(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // A notice is read and then gone. Long enough for a sentence from the Mac; the failed action is still there to retry.
  useEffect(() => {
    if (notice === undefined) return;
    const timer = setTimeout(() => setNotice(undefined), 6_000);
    return () => clearTimeout(timer);
  }, [notice]);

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

  const connected = status.phase === 'connected';
  const controlContext: ControlContext = useMemo(
    () => ({ connected, caps: access.caps, ...(access.capsUntil !== undefined ? { capsUntil: access.capsUntil } : {}), ...(access.policy ? { policy: access.policy } : {}), now }),
    [connected, access, now],
  );
  const controls = useMemo(() => sessionControls(controlContext), [controlContext]);

  const api = store.api();
  const live = view.live;
  const pending = live?.pendingPermissions ?? [];
  const limit = live?.limit;
  // The live process is authoritative while it runs; the stored conversation is what a cold session shows.
  const model = live?.model ?? conversation?.model;
  const permissionMode = live?.permissionMode ?? conversation?.permissionMode ?? 'default';
  const state = summary ? sessionStatus(summary, { accounts: catalogue.accounts, usage: catalogue.usage, now }) : undefined;

  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.loadEarlier(conversationId).finally(() => setRefreshing(false));
  }, [store, conversationId]);

  // ---- the calls this screen owns ---------------------------------------------------------------------------------------
  const setModel = useCallback(async (model: string) => {
    await api?.conversations.setModel(conversationId, model);
  }, [api, conversationId]);
  const setEffort = useCallback(async (effort: EffortLevel | null) => {
    await api?.conversations.setEffort(conversationId, effort);
  }, [api, conversationId]);
  const setUltracode = useCallback(async (on: boolean) => {
    await api?.conversations.setUltracode(conversationId, on);
  }, [api, conversationId]);
  const setMode = useCallback(async (mode: PermissionMode) => {
    await api?.conversations.setPermissionMode(conversationId, mode);
  }, [api, conversationId]);
  const rename = useCallback(async (title: string) => {
    await api?.conversations.rename(conversationId, title);
  }, [api, conversationId]);
  const archive = useCallback(async () => {
    await api?.conversations.archive(conversationId);
    router.back();
  }, [api, conversationId, router]);

  /** `/model`, `/effort` and `/rename` typed into the composer run through the same controls the sheets use. */
  const runNativeCommand = useCallback(
    async (action: NativeCommand) => {
      if (action.kind === 'model') return setModel(action.model);
      if (action.kind === 'effort') return setEffort(action.effort);
      return rename(action.title);
    },
    [setModel, setEffort, rename],
  );

  // Phase 4 put a banner here saying a request was waiting and that the answer happened at the Mac. It is gone: the card below
  // *is* the answer now, and a banner repeating what the card already says would only push the card further down the screen.
  const banners = [
    limit ? (
      <Banner
        key="limit"
        tone="warning"
        title="This account has hit its limit"
        detail="The session is paused until the window resets, or until you continue it on another account."
        {...(summary ? { meta: limitLine(summary, { accounts: catalogue.accounts, now }) } : {})}
      />
    ) : null,
    live?.phase === 'error' && live.lastError ? (
      <Banner key="error" tone="error" title="The session stopped with an error" detail={live.lastError} />
    ) : null,
    !connected ? (
      <Banner
        key="offline"
        tone="text3"
        title={status.title}
        detail={status.detail ?? 'This transcript is what the phone had when it last synced.'}
      />
    ) : null,
    notice ? (
      <Banner
        key="notice"
        tone={notice.tone === 'warn' ? 'warning' : 'primary'}
        title={notice.tone === 'warn' ? "That didn't go through" : 'Done'}
        detail={notice.text}
      />
    ) : null,
  ].filter((node) => node !== null);

  return (
    <Screen>
      <KeyboardAvoidingView
        style={styles.fill}
        // `padding` on iOS: the window does not resize, so the column has to give the keyboard its room. Android resizes the
        // window itself (`adjustResize`), and `height` is the behaviour that cooperates with that rather than doubling it.
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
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
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Session actions"
            onPress={() => setSheet('menu')}
            hitSlop={10}
            style={styles.more}
          >
            <Ellipsis size={20} color={theme.colours.text2} />
          </Pressable>
        </View>

        {/* Pinned under the header, not scrolled with the transcript (DESIGN §6.1): what a session wants from the owner must
            not be something they have to scroll back up to find. */}
        {banners.length > 0 ? <View style={[styles.banners, { paddingHorizontal: theme.space['2xl'] }]}>{banners}</View> : null}

        {rows.length === 0 && !view.loading ? (
          <View style={[styles.empty, { paddingHorizontal: theme.space['2xl'] }]}>
            <Notice
              title={connected ? 'Nothing here yet' : status.title}
              detail={connected ? 'Send the first message below.' : status.detail}
              {...(view.error ? { meta: view.error } : {})}
            />
          </View>
        ) : (
          <View style={styles.fill}>
            <TranscriptProvider value={context}>
              <TranscriptList
                rows={rows}
                bottomInset={theme.space.lg}
                onRefresh={view.earlier ? refresh : undefined}
                refreshing={refreshing}
              />
            </TranscriptProvider>
          </View>
        )}

        <View style={{ paddingBottom: keyboardUp ? 0 : insets.bottom }}>
          {pending.length > 0 ? (
            <View style={[styles.approval, { paddingHorizontal: theme.space['2xl'] }]}>
              <SessionApprovalCard
                conversationId={conversationId}
                requests={pending}
                cwd={conversation?.cwd ?? ''}
                items={view.items}
                access={access}
                connected={connected}
                draft={draft}
                onDraftConsumed={() => setDraft('')}
              />
            </View>
          ) : null}

          <SessionControlsRow
            controls={controls}
            {...(account?.models ? { models: account.models } : {})}
            {...(model ? { model } : {})}
            {...(conversation?.effort !== undefined ? { effort: conversation.effort } : {})}
            {...(conversation?.ultracode !== undefined ? { ultracode: conversation.ultracode } : {})}
            permissionMode={permissionMode}
            {...(live?.permissionModePending ? { permissionModePending: true } : {})}
            onOpenModel={() => setSheet('model')}
            onOpenEffort={() => setSheet('effort')}
            onOpenMode={() => setSheet('mode')}
          />

          <Composer
            conversationId={conversationId}
            cwd={conversation?.cwd ?? ''}
            {...(live ? { live } : {})}
            connected={connected}
            controls={controls}
            api={api}
            draft={draft}
            onDraftChange={setDraft}
            {...(pending.length > 0 ? { awaitingPermission: true } : {})}
            onNotice={warn}
            onNativeCommand={runNativeCommand}
            now={now}
          />
        </View>
      </KeyboardAvoidingView>

      <ModelSheet
        open={sheet === 'model'}
        onClose={() => setSheet('none')}
        conversationId={conversationId}
        api={api}
        {...(model ? { current: model } : {})}
        control={controls.model}
        onPick={setModel}
        onNotice={warn}
      />
      <EffortSheet
        open={sheet === 'effort'}
        onClose={() => setSheet('none')}
        {...(account?.models ? { models: account.models } : {})}
        {...(model ? { model } : {})}
        {...(conversation?.effort !== undefined ? { effort: conversation.effort } : {})}
        {...(live?.effort?.applied !== undefined ? { applied: live.effort.applied } : {})}
        {...(conversation?.ultracode !== undefined ? { ultracode: conversation.ultracode } : {})}
        effortControl={controls.effort}
        ultracodeControl={controls.ultracode}
        onPickEffort={setEffort}
        onSetUltracode={setUltracode}
        onNotice={warn}
      />
      <ModeSheet
        open={sheet === 'mode'}
        onClose={() => setSheet('none')}
        current={permissionMode}
        {...(live?.permissionModePending ? { pending: true } : {})}
        access={controlContext}
        settings={catalogue.settings ?? {}}
        onPick={setMode}
        onRefresh={() => void store.refresh()}
        onNotice={warn}
      />
      <SessionMenu
        open={sheet === 'menu'}
        onClose={() => setSheet('none')}
        title={conversation?.title ?? 'Session'}
        controls={controls}
        onRename={rename}
        onArchive={archive}
        onSwitchAccount={() => setSheet('switch')}
        onNotice={warn}
      />
      <SwitchSheet
        open={sheet === 'switch'}
        onClose={() => setSheet('none')}
        conversationId={conversationId}
        api={api}
        accounts={catalogue.accounts}
        usage={catalogue.usage}
        {...(accountId ? { fromAccountId: accountId } : {})}
        {...(catalogue.settings?.confirmCrossOrgSwitch !== undefined ? { confirmCrossOrgSwitch: catalogue.settings.confirmCrossOrgSwitch } : {})}
        control={controls.switchAccount}
        onDone={inform}
        onNotice={warn}
        now={now}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { marginLeft: -6 },
  headerBody: { flex: 1, minWidth: 0, gap: 2 },
  headerMeta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  more: { marginRight: -4 },
  banners: { gap: 10, paddingTop: 10 },
  approval: { paddingBottom: 8 },
  empty: { paddingTop: 16 },
});
