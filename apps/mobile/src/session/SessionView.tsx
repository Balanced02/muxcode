// One session, now driveable (docs/REMOTE.md §8 phase 5, DESIGN §6.1). Drawn by two places: the `/session/[id]` route a phone
// pushes over its list (app/session/[id].tsx), and the detail pane of a tablet's Sessions split (app/(tabs)/index.tsx, DESIGN §6.17
// "On a tablet"), where the list stays beside it and there is no back chevron to draw.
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
//   - **A Grok session** (ARCHITECTURE §2e, DESIGN §6.22) reads its own model and effort (`agentSettings.grok`), offers Ask and Bypass
//     only, has no Ultracode and no Agents wall, and — when Claude's settings give Grok a default mode of their own (TF 10.12) — says so
//     in a banner. Every gate reads `sessionProvider`, the rule the Mac's controls read.
//   - **A background command's time limit** sits at the top of the bottom stack (src/session/BackgroundLimitNotice), above the
//     permission card and the chips, as the Mac's notice sits above the composer: it is about one command, and it sits where the
//     owner types the answer. Not with the banners under the header, which are about the whole session.
//   - **A wide screen.** The transcript, the banners and everything in the bottom stack are held to the desktop's readable measure
//     (src/layout `readableGutter`, DESIGN §5) as padding, measured off this view's own width — a pane in the split and a pushed
//     screen are different widths on the same iPad. The header and the composer's footer still run edge to edge. On a phone the
//     padding is the card gutter it always was.

import { useIsFocused, useRouter } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import Workflow from 'lucide-react-native/icons/workflow';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { EffortLevel, PermissionMode } from '@shared/models';
import { inheritedModeRemedy, inheritedModeWarning } from '@shared/permissionModes';
import { PROVIDER_CAPS, latestSegmentOf, sessionModelSettings, sessionProvider } from '@shared/providers';

import { SessionApprovalCard } from '../approvals';
import { AccountBadge, Banner, Notice, Screen, StatusDot, Text, TranscriptList, TranscriptProvider } from '../components';
import { SESSION_TONE_COLOUR } from '../components/tones';
import { EffortSheet } from '../components/session/EffortSheet';
import { ModeSheet } from '../components/session/ModeSheet';
import { ModelSheet } from '../components/session/ModelSheet';
import { SessionControlsRow } from '../components/session/SessionControls';
import { SessionMenu } from '../components/session/SessionMenu';
import { SwitchSheet } from '../components/session/SwitchSheet';
import { Composer, type NativeCommand } from '../composer/Composer';
import { readableGutter } from '../layout/windowClass';
import { useTheme } from '../theme';
import { BackgroundLimitNotice } from './BackgroundLimitNotice';
import { effortPickSteps, sessionControls, ultracodeRefusal, type ControlContext } from './controls';
import { useAccess, useCatalogue, useConversation, useRemoteStatus, useRemoteStore, useSummary } from './remote';
import { buildRows, type TranscriptRow } from './rows';
import { limitLine, sessionStatus } from './status';
import { useNow } from './useNow';

export interface SessionViewProps {
  conversationId: string;
  /**
   * Drawn as the tablet split's detail pane rather than as a pushed screen: no back chevron, because the list it was chosen from is
   * beside it; and its stream follows its tab — let go while another tab is in front, taken up again on the way back, which is the
   * watch a phone makes by pushing the session again (`useConversation`'s `live`).
   */
  pane?: boolean;
  /** Where the view goes once its session is archived: back, on a phone; an empty detail pane, on a tablet. */
  onClose?(): void;
}

type OpenSheet = 'none' | 'model' | 'effort' | 'mode' | 'menu' | 'switch';

/**
 * Something the owner has to read once: a refusal from the Mac, a slash command MuxCode will not run, or the confirmation that
 * a session has moved to another account. Two tones, because a success and a refusal wearing the same amber would teach the
 * owner to ignore both.
 */
type Notice = { tone: 'info' | 'warn'; text: string };

export function SessionView({ conversationId, pane = false, onClose }: SessionViewProps) {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const inFront = useIsFocused();
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const catalogue = useCatalogue();
  const access = useAccess();
  const view = useConversation(conversationId, !pane || inFront);
  const summary = useSummary(conversationId);
  const now = useNow(10_000);
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState<OpenSheet>('none');
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const warn = useCallback((text: string) => setNotice({ tone: 'warn', text }), []);
  const inform = useCallback((text: string) => setNotice({ tone: 'info', text }), []);
  const [keyboardUp, setKeyboardUp] = useState(false);
  // This view's own width, not the window's: in the split it is one pane of three columns. Zero until the first layout, which
  // reads as the phone's gutters for that one frame.
  const [width, setWidth] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width)), []);
  /** The card gutter on a phone; on a wide pane, the padding that holds the column to the readable measure. */
  const gutter = readableGutter(width, theme.layout.cardGutter);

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
  // The agent the session runs on: the live tag, the latest segment, the account (the Mac's rule, @shared/providers).
  const provider = sessionProvider(live ?? summary?.live, latestSegmentOf(conversation?.segments), account);
  const caps = PROVIDER_CAPS[provider];
  // What the model and effort controls read: Claude's Conversation fields, or a Grok session's agentSettings.grok.
  const settings = sessionModelSettings(conversation, provider);
  // The live process is authoritative while it runs; the stored conversation is what a cold session shows.
  const model = live?.model ?? settings.model;
  const permissionMode = live?.permissionMode ?? conversation?.permissionMode ?? 'default';
  const state = summary ? sessionStatus(summary, { accounts: catalogue.accounts, usage: catalogue.usage, now }) : undefined;
  // The worktree's branch, else the cwd's — read exactly as the sessions list reads it, so the two screens never disagree.
  const branch = summary?.branch ?? conversation?.worktree?.branch;
  // Background work the session has run or is running: the way into its Agents wall (docs/REMOTE.md §7).
  const background = summary?.backgroundTasks ?? live?.backgroundTasks;
  // A Grok session's background work is not shown yet (its shape is unknown, TF 10.9): no way into a wall.
  const hasAgents = caps.backgroundAgents && (background?.total ?? 0) > 0;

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
    if (onClose) onClose();
    else router.back();
  }, [api, conversationId, router, onClose]);

  /** `/model`, `/effort`, `/clear` and `/rename` typed into the composer run through the same controls the sheets use. */
  const runNativeCommand = useCallback(
    async (action: NativeCommand) => {
      if (action.kind === 'model') return setModel(action.model);
      // `/effort <choice>` makes the sheet's own ordered pick (effortPickSteps), so a typed level turns ultracode off just as
      // tapping that row does, and `/effort ultracode` is the Ultracode row.
      if (action.kind === 'effort') {
        // `/effort ultracode` on a Grok session: refused here with the Mac's own sentence, never half-sent.
        const refused = action.choice === 'ultracode' ? ultracodeRefusal(provider) : undefined;
        if (refused) throw new Error(refused);
        for (const step of effortPickSteps(action.choice, { ultracode: conversation?.ultracode, appliedUltracode: live?.ultracode?.applied, provider })) {
          if (step.kind === 'effort') await setEffort(step.level);
          else await setUltracode(step.on);
        }
        return;
      }
      // The composer's send gate is `conversations:send`, so this channel's own refusal has to be thrown here to be seen.
      if (action.kind === 'clear') {
        if (!controls.clearContext.enabled) throw new Error(controls.clearContext.reason ?? 'Not available from this phone.');
        return api?.conversations.clearContext(conversationId, action.message ? { message: action.message } : undefined);
      }
      return rename(action.title);
    },
    [api, conversationId, controls, conversation?.ultracode, live?.ultracode?.applied, provider, setModel, setEffort, setUltracode, rename],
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
    provider === 'grok' && live?.inheritedPermissionMode ? (
      <Banner
        key="inherited"
        tone="warning"
        title={inheritedModeWarning(live.inheritedPermissionMode)}
        detail={inheritedModeRemedy(live.inheritedPermissionMode)}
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
        onLayout={onLayout}
      >
        {/* Two lines, as the canvas draws them: what this session *is* (project over title, with the account and the menu at
            the right), then what it is *doing* (the branch, then the live word and its dot). The second line is the one a
            glance lands on, so it is the one that gets the colour. */}
        <View style={[styles.header, { borderBottomColor: theme.colours.borderSoft, paddingHorizontal: theme.layout.cardGutter }]}>
          <View style={styles.headerTop}>
            {/* No way back from a pane: the list it was chosen from is beside it. */}
            {pane ? null : (
              <Pressable accessibilityRole="button" accessibilityLabel="Back to sessions" onPress={() => router.back()} hitSlop={14} style={styles.back}>
                {/* The canvas's chevron is 9 × 15 at a 1.8 stroke. lucide draws inside a 24-unit box and its chevron is half
                    that box tall, so 15 points of glyph is `size={30}`, and the stroke scales back by the same 24/30. The
                    negative margin trims the box's empty sides back to the 9 points the glyph actually occupies. */}
                <ChevronLeft size={30} strokeWidth={1.45} color={theme.colours.text2} style={styles.chevron} />
              </Pressable>
            )}
            <View style={styles.headerBody}>
              {project ? (
                <Text variant="meta" numberOfLines={1}>
                  {project.name}
                </Text>
              ) : null}
              <Text variant="sessionTitle" numberOfLines={1}>
                {conversation?.title ?? 'Session'}
              </Text>
            </View>
            {hasAgents ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={background && background.running > 0 ? `Agents, ${background.running} running` : 'Agents'}
                onPress={() => router.push(`/agents/${encodeURIComponent(conversationId)}`)}
                style={styles.agents}
              >
                <Workflow size={18} strokeWidth={2} color={background && background.running > 0 ? theme.colours.primaryText : theme.colours.text3} />
              </Pressable>
            ) : null}
            <AccountBadge account={account} size="md" />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Session actions"
              onPress={() => setSheet('menu')}
              hitSlop={10}
              style={styles.more}
            >
              <MoreDots colour={theme.colours.text3} />
            </Pressable>
          </View>

          {branch || state ? (
            <View style={styles.headerMeta}>
              {branch ? (
                <Text variant="mono" numberOfLines={1} style={styles.branch}>
                  {branch}
                </Text>
              ) : null}
              {branch && state ? <View style={[styles.metaDot, { backgroundColor: theme.colours.border }]} /> : null}
              {state ? <StatusDot tone={state.tone} size={6} padded={false} label={state.label} /> : null}
              {/* The word wears the dot's own colour, not the softer text tint: at 11 px on #0D0E10 the base status colour
                  still clears 4.5:1, and the canvas draws the dot and the word as one mark. */}
              {state ? (
                <Text variant="meta" tone={SESSION_TONE_COLOUR[state.tone]}>
                  {state.label}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>

        {/* Pinned under the header, not scrolled with the transcript (DESIGN §6.1): what a session wants from the owner must
            not be something they have to scroll back up to find. */}
        {banners.length > 0 ? <View style={[styles.banners, { paddingHorizontal: gutter }]}>{banners}</View> : null}

        {rows.length === 0 && !view.loading ? (
          <View style={[styles.empty, { paddingHorizontal: readableGutter(width, theme.layout.gutter) }]}>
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
                gutter={gutter}
                bottomInset={theme.space.lg}
                onRefresh={view.earlier ? refresh : undefined}
                refreshing={refreshing}
              />
            </TranscriptProvider>
          </View>
        )}

        <View style={{ paddingBottom: keyboardUp ? 0 : insets.bottom }}>
          {/* No vertical padding of its own: with nothing to say the notice renders nothing, and this takes no room. */}
          <View style={{ paddingHorizontal: gutter }}>
            <BackgroundLimitNotice
              conversationId={conversationId}
              items={view.items}
              opening={view.loading && view.items.length === 0}
              {...(live?.phase ? { phase: live.phase } : {})}
              {...(conversation?.archived ? { archived: true } : {})}
              connected={connected}
              send={controls.send}
              api={api}
              now={now}
            />
          </View>
          {pending.length > 0 ? (
            <View style={[styles.approval, { paddingHorizontal: gutter }]}>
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
            gutter={gutter}
            {...(account?.models ? { models: account.models } : {})}
            {...(model ? { model } : {})}
            {...(settings.model ? { chosenModel: settings.model } : {})}
            {...(live?.model ? { runningModel: live.model } : {})}
            {...(settings.effort !== undefined ? { effort: settings.effort } : {})}
            {...(live?.effort?.applied !== undefined ? { applied: live.effort.applied } : {})}
            {...(conversation?.ultracode !== undefined && caps.ultracode ? { ultracode: conversation.ultracode } : {})}
            {...(live?.ultracode?.applied !== undefined && caps.ultracode ? { appliedUltracode: live.ultracode.applied } : {})}
            permissionMode={permissionMode}
            {...(live?.permissionModePending ? { permissionModePending: true } : {})}
            provider={provider}
            onOpenModel={() => setSheet('model')}
            onOpenEffort={() => setSheet('effort')}
            onOpenMode={() => setSheet('mode')}
          />

          <Composer
            conversationId={conversationId}
            gutter={gutter}
            cwd={conversation?.cwd ?? ''}
            {...(live ? { live } : {})}
            connected={connected}
            // `conversations.open` keeps working on an archived session, and `conversation.updated` is always streamed to a paired
            // device, so this gate flips live when the Mac archives or restores underneath the screen.
            {...(conversation?.archived ? { archived: true } : {})}
            controls={controls}
            api={api}
            draft={draft}
            onDraftChange={setDraft}
            {...(pending.length > 0 ? { awaitingPermission: true } : {})}
            onNotice={warn}
            onNativeCommand={runNativeCommand}
            now={now}
            provider={provider}
          />
        </View>
      </KeyboardAvoidingView>

      <ModelSheet
        open={sheet === 'model'}
        onClose={() => setSheet('none')}
        conversationId={conversationId}
        api={api}
        {...(settings.model ? { chosen: settings.model } : {})}
        control={controls.model}
        onPick={setModel}
        onNotice={warn}
      />
      <EffortSheet
        open={sheet === 'effort'}
        onClose={() => setSheet('none')}
        {...(account?.models ? { models: account.models } : {})}
        {...(model ? { model } : {})}
        {...(settings.effort !== undefined ? { effort: settings.effort } : {})}
        {...(live?.effort?.applied !== undefined ? { applied: live.effort.applied } : {})}
        {...(conversation?.ultracode !== undefined && caps.ultracode ? { ultracode: conversation.ultracode } : {})}
        {...(live?.ultracode?.applied !== undefined && caps.ultracode ? { appliedUltracode: live.ultracode.applied } : {})}
        effortControl={controls.effort}
        provider={provider}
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
        provider={provider}
        {...(provider === 'grok' && live?.inheritedPermissionMode ? { inherited: live.inheritedPermissionMode } : {})}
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
        grokSessions={catalogue.grokSessions === true}
        copilotSessions={catalogue.copilotSessions === true}
        codexSessions={catalogue.codexSessions === true}
        control={controls.switchAccount}
        onDone={inform}
        onNotice={warn}
        now={now}
      />
    </Screen>
  );
}

/**
 * The header's "…" menu glyph: three 4 pt dots, 2.5 apart, as the canvas draws them.
 *
 * Drawn rather than imported. lucide's ellipsis is three 1-unit circles in a 24-unit box, so a dot of the canvas's 4 points
 * would need `size={48}` — a 48 pt square in a 44 pt header row. Three views cost nothing and land on the measurement.
 */
function MoreDots({ colour }: { colour: string }) {
  return (
    <View style={styles.dots}>
      <View style={[styles.dot, { backgroundColor: colour }]} />
      <View style={[styles.dot, { backgroundColor: colour }]} />
      <View style={[styles.dot, { backgroundColor: colour }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { paddingTop: 4, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  headerTop: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 10 },
  back: { justifyContent: 'center' },
  chevron: { marginHorizontal: -10.5 },
  headerBody: { flex: 1, minWidth: 0 },
  headerMeta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  branch: { flexShrink: 1 },
  /** The 4 pt full stop between the branch and the live word. */
  metaDot: { width: 4, height: 4, borderRadius: 2 },
  /** 44 pt square around an 18 pt glyph, pulled in so the glyph sits where a badge would. */
  agents: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginHorizontal: -8 },
  /** The dots are drawn at their own size, so the row's right edge is the gutter itself. */
  more: { justifyContent: 'center' },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 2.5 },
  dot: { width: 4, height: 4, borderRadius: 2 },
  banners: { gap: 10, paddingTop: 10 },
  approval: { paddingBottom: 8 },
  empty: { paddingTop: 16 },
});
