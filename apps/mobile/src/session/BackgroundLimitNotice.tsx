// The background time-limit notice above the session's composer (DESIGN §6.17; the Mac's notice, DESIGN §6.1; TF 5.8): a slim card in
// the screen's bottom stack, above the chips — and above a waiting permission card, so the card that needs a decision stays next to
// the input — about one background command that is about to reach, or has just reached, Claude Code's time limit.
//
//   soon     warning · "The dev server stops in about 5 min" · `npm run dev` · ≈ 30 min limit · ⓘ (the estimate, as a sheet) · Let it stop
//   stopped  neutral · "The dev server stopped at its time limit" · ✕ · `npm run dev` · Ask Claude to start it again (the exact message,
//            as a sheet: Queue it while a turn runs, else Send) · "Run it in a terminal on your Mac: no time limit there."
//   several  one line for them all, ✕
//
// Everything it says is src/session/limitNotice.ts's (the Mac's words, from @shared/agents/backgroundLimit); everything it does is one
// `conversations.send` or a dismissal on this phone (src/inbox/memory.ts). The task list is the session's own, followed without an
// Agents watch (`useBackgroundTasks`); whether there is anything to say is the session summary's (`backgroundLimit`, main's verdict over
// the whole transcript), and nothing is drawn until the first page of the transcript has landed. A polite status, announced once per
// state by `announceForAccessibility` when the state changes — not a live region, which TalkBack would read again at every minute of
// the countdown.

import CircleStop from 'lucide-react-native/icons/circle-stop';
import Clock3 from 'lucide-react-native/icons/clock-3';
import Info from 'lucide-react-native/icons/info';
import Laptop from 'lucide-react-native/icons/laptop';
import RotateCcw from 'lucide-react-native/icons/rotate-ccw';
import Timer from 'lucide-react-native/icons/timer';
import X from 'lucide-react-native/icons/x';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, View } from 'react-native';

import { indexBashCalls, readSummaryLimit } from '@shared/agents/backgroundLimit';
import type { ChatItem } from '@shared/chat';
import type { SessionPhase } from '@shared/models';

import { Button } from '../components/Button';
import { Text } from '../components/Text';
import { Sheet } from '../components/sheets/Sheet';
import { deckMemory, dismissedTaskIds } from '../inbox/memory';
import { useDeckMemory } from '../inbox/useDeck';
import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { ControlState } from './controls';
import {
  askBlocker, askSheetModel, createAskFlow, limitNoticeModel, type AskApi, type AskFlowState, type EstimateSheetModel, type LimitNoticeModel,
} from './limitNotice';
import { useBackgroundTasks, useSummary } from './remote';

export interface BackgroundLimitNoticeProps {
  conversationId: string;
  /** The session's transcript: the Bash calls behind the tasks (their command, description and timeout). */
  items: readonly ChatItem[];
  /** The first `conversations.open` has not landed yet: nothing is drawn (or announced) from a task list with no calls beside it. */
  opening?: boolean;
  /** The live phase: whether a turn holds the message until it ends ("Queue it"), or blocks it (limited, switching, starting). */
  phase?: SessionPhase;
  archived?: boolean;
  connected: boolean;
  /** `controls.send`: the Mac's policy for `conversations:send`. */
  send: ControlState;
  api: AskApi | null;
  now: number;
}

type OpenSheet = 'none' | 'estimate' | 'ask';

export function BackgroundLimitNotice({ conversationId, items, opening, phase, archived, connected, send, api, now }: BackgroundLimitNoticeProps) {
  const tasks = useBackgroundTasks(conversationId);
  const calls = useMemo(() => indexBashCalls(items), [items]);
  const summaryLimit = useSummary(conversationId)?.backgroundLimit;
  const limit = useMemo(() => readSummaryLimit(summaryLimit), [summaryLimit]);
  const memory = useDeckMemory();
  const dismissed = useMemo(() => dismissedTaskIds(memory.dismissedLimits, conversationId), [memory.dismissedLimits, conversationId]);
  const notice = useMemo(
    () => (opening ? undefined : limitNoticeModel({ tasks, calls, limit, now, dismissed })),
    [opening, tasks, calls, limit, now, dismissed],
  );

  const [sheet, setSheet] = useState<OpenSheet>('none');
  const [ask, setAsk] = useState<AskFlowState>({ busy: false });
  const apiRef = useRef(api);
  apiRef.current = api;
  const flow = useMemo(
    () => createAskFlow({ api: () => apiRef.current, onAsked: (id, taskIds) => deckMemory.dismissLimits(id, taskIds), onChange: setAsk }),
    [],
  );

  // A notice that changed (or went: Claude started it again) takes its sheet with it — unless a send is in flight, whose answer the
  // owner is waiting to read. The ask sheet's message was fixed when it opened, so nothing changes under a thumb either way.
  const key = notice?.key;
  const shownKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (shownKey.current === key) return;
    shownKey.current = key;
    if (!flow.state().busy) {
      setSheet('none');
      flow.close();
    }
    if (notice) AccessibilityInfo.announceForAccessibility(notice.title);
    // `notice` is read for its title only when the key changed: one announcement per state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, flow]);

  const conditions = { connected, ...(phase ? { phase } : {}), ...(archived ? { archived: true } : {}), send };
  const blocked = askBlocker(conditions);

  return (
    <>
      {notice ? (
        <NoticeCard
          notice={notice}
          blocked={blocked}
          onWhy={() => setSheet('estimate')}
          onAsk={() => {
            if (notice.state !== 'stopped') return;
            flow.open({ conversationId, taskIds: notice.taskIds, message: notice.message });
            setSheet('ask');
          }}
          onDismiss={() => deckMemory.dismissLimits(conversationId, notice.taskIds)}
        />
      ) : null}
      {notice?.state === 'soon' ? <EstimateSheet open={sheet === 'estimate'} onClose={() => setSheet('none')} model={notice.sheet} /> : null}
      {/* Drawn whatever the notice does meanwhile: a send in flight keeps its sheet until the Mac answers (the effect above). */}
      {ask.open ? (
        <AskSheet
          open={sheet === 'ask'}
          state={ask}
          model={askSheetModel(ask.open.message, conditions)}
          onClose={() => {
            flow.close();
            if (!flow.state().busy) setSheet('none');
          }}
          onConfirm={() => {
            void flow.confirm(blocked).then((sent) => {
              if (sent) setSheet('none');
            });
          }}
        />
      ) : null}
    </>
  );
}

function NoticeCard({ notice, blocked, onWhy, onAsk, onDismiss }: {
  notice: LimitNoticeModel; blocked?: string; onWhy(): void; onAsk(): void; onDismiss(): void;
}) {
  const theme = useTheme();
  const warning = notice.tone === 'warning';
  const Glyph = notice.state === 'stopped' || !warning ? CircleStop : Timer;
  return (
    <View
      accessibilityRole="summary"
      style={[
        styles.card,
        warning
          ? { backgroundColor: theme.colours.warningSoft, borderColor: theme.colours.warningBorder }
          : { backgroundColor: theme.colours.surface, borderColor: theme.colours.border },
      ]}
    >
      <View
        style={[
          styles.tile,
          warning
            ? { backgroundColor: alpha(theme.colours.warning, 14), borderColor: alpha(theme.colours.warning, 30) }
            : { backgroundColor: theme.colours.surface2, borderColor: theme.colours.borderSoft },
        ]}
      >
        <Glyph size={14} strokeWidth={2.1} color={warning ? theme.colours.warningText : theme.colours.text3} />
      </View>
      <View style={styles.body}>
        <View style={styles.head}>
          <NoticeTitle notice={notice} />
          {notice.state !== 'soon' ? (
            // No ✕ on a soon notice: Let it stop is its dismissal, as on the Mac.
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss on this phone" onPress={onDismiss} hitSlop={10} style={styles.close}>
              <X size={15} strokeWidth={2} color={theme.colours.text3} />
            </Pressable>
          ) : null}
        </View>

        {notice.state === 'soon' ? (
          <View style={styles.line}>
            <View style={styles.detail}>
              {notice.command ? <Text variant="mono" style={styles.code} numberOfLines={1}>{notice.command}</Text> : null}
              {notice.command ? <Text variant="meta" tone="text4">·</Text> : null}
              <Text variant="meta" numberOfLines={1}>{notice.limitText}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="About this estimate" onPress={onWhy} hitSlop={14} style={styles.info}>
                <Info size={13} strokeWidth={2} color={theme.colours.text3} />
              </Pressable>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityHint="Puts this notice away on this phone. The command stops at its limit."
              onPress={onDismiss}
              hitSlop={8}
              style={({ pressed }) => [
                styles.chip,
                { borderColor: theme.colours.warningBorder, backgroundColor: pressed ? alpha(theme.colours.warning, 10) : theme.isDark ? 'transparent' : alpha(theme.colours.surface, 50) },
              ]}
            >
              <Text variant="buttonSmall" tone="text2" style={styles.chipLabel}>Let it stop</Text>
            </Pressable>
          </View>
        ) : null}

        {notice.state === 'stopped' ? (
          <>
            {notice.command ? <Text variant="mono" style={styles.code} numberOfLines={1}>{notice.command}</Text> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: blocked !== undefined }}
              {...(blocked ? { accessibilityHint: blocked } : { accessibilityHint: 'Shows the message before it is sent' })}
              onPress={onAsk}
              disabled={blocked !== undefined}
              hitSlop={6}
              style={({ pressed }) => [
                styles.ask,
                { backgroundColor: pressed ? theme.colours.surface3 : theme.colours.surface2, borderColor: theme.colours.border, opacity: blocked ? 0.45 : 1 },
              ]}
            >
              <RotateCcw size={14} strokeWidth={2.1} color={theme.colours.text2} />
              <Text variant="buttonSmall" style={styles.askLabel}>Ask Claude to start it again</Text>
            </Pressable>
            {/* A disabled ask keeps its place and says why, in the composer's own words. */}
            {blocked ? <Text variant="meta" tone="warningText" style={styles.blocked}>{blocked}</Text> : null}
            <View style={styles.mac}>
              <Laptop size={13} strokeWidth={1.9} color={theme.colours.text4} />
              <Text variant="meta" style={styles.grow}>{notice.macLine}</Text>
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
}

/** "The dev server stops in about 5 min", or "`npm run dev` stops in about 5 min" with the command in mono, as the Mac draws it. */
function NoticeTitle({ notice }: { notice: LimitNoticeModel }) {
  const theme = useTheme();
  if (notice.state === 'several' || !notice.name.mono) {
    return <Text variant="sessionTitle" style={styles.title}>{notice.title}</Text>;
  }
  return (
    <Text variant="sessionTitle" style={styles.title}>
      <Text variant="monoStrong" style={{ fontSize: 12.5, color: theme.colours.text }}>{notice.name.title}</Text>
      {` ${notice.verb}`}
    </Text>
  );
}

/** The ⓘ, as a sheet: a phone has no hover. The Mac's tooltip words, the times the notice dropped, and where the terminal is. */
function EstimateSheet({ open, onClose, model }: { open: boolean; onClose(): void; model: EstimateSheetModel }) {
  const theme = useTheme();
  return (
    <Sheet open={open} onClose={onClose} title={model.title} subtitle={model.subtitle} closeButton>
      <Text variant="paragraph" tone="text">{model.note}</Text>
      <View style={[styles.facts, { backgroundColor: theme.colours.surface, borderColor: theme.colours.borderSoft }]}>
        {model.facts.map((f, i) => (
          <View
            key={f.key}
            style={[styles.fact, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colours.borderSoft } : null]}
            accessible
            accessibilityLabel={`${f.key}: ${f.value}${f.note ? `, ${f.note}` : ''}`}
          >
            <Text variant="secondary" tone="text3">{f.key}</Text>
            <View style={styles.factValue}>
              <Text variant="mono" tone="text" numberOfLines={1} style={styles.shrink}>{f.value}</Text>
              {f.note ? <Text variant="meta">{f.note}</Text> : null}
            </View>
          </View>
        ))}
      </View>
      <Text variant="secondary">{model.detail}</Text>
      <View style={styles.noteLine}>
        <Laptop size={14} strokeWidth={1.9} color={theme.colours.text3} style={styles.noteGlyph} />
        <Text variant="secondary" style={styles.grow}>
          {model.mac.lead}
          <Text variant="secondary" tone="text" style={{ fontFamily: theme.fonts.sans.semibold }}>{model.mac.strong}</Text>
          {model.mac.tail}
        </Text>
      </View>
    </Sheet>
  );
}

/** What "Ask Claude to start it again" sends, before anything is sent: the exact message, where it goes, and Queue it or Send. */
function AskSheet({ open, state, model, onClose, onConfirm }: {
  open: boolean; state: AskFlowState; model: ReturnType<typeof askSheetModel>; onClose(): void; onConfirm(): void;
}) {
  const theme = useTheme();
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={model.title}
      subtitle={model.subtitle}
      footer={
        <>
          <Button label="Cancel" variant="ghost" disabled={state.busy} onPress={onClose} />
          <Button
            label={model.confirmLabel}
            variant="primary"
            size="regular"
            block
            busy={state.busy}
            disabled={!model.enabled}
            {...(model.reason ? { disabledReason: model.reason } : {})}
            onPress={onConfirm}
          />
        </>
      }
    >
      <Text variant="section">{model.section}</Text>
      {/* Literally, backticks included: the session's user bubble will show it the same way. */}
      <View style={[styles.message, { backgroundColor: theme.colours.surface, borderColor: theme.colours.borderSoft }]}>
        <Text variant="transcript" selectable>{model.message}</Text>
      </View>
      <View style={styles.noteLine}>
        <Clock3 size={14} strokeWidth={2} color={theme.colours.text3} style={styles.noteGlyph} />
        <Text variant="secondary" style={styles.grow}>{model.sentence}</Text>
      </View>
      {model.reason ? <Text variant="secondary" tone="warningText">{model.reason}</Text> : null}
      {state.problem && state.problem !== model.reason ? <Text variant="secondary" tone="warningText">{state.problem}</Text> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  // radius 10, 10 pt of padding, a 24 pt tile (radius 6), the title at 13/600 and the rest on a second line (P1).
  // 8 pt above whatever follows it in the bottom stack: the permission card, else the chips.
  card: { flexDirection: 'row', gap: 10, padding: 10, marginBottom: 8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  tile: { width: 24, height: 24, borderRadius: 6, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, marginTop: -1 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  title: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 17, paddingTop: 2 },
  close: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center', marginTop: -1, marginRight: -4 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 16 },
  detail: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 5 },
  code: { fontSize: 11, flexShrink: 1 },
  info: { padding: 2, margin: -2 },
  chip: { height: 28, paddingHorizontal: 10, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  chipLabel: { fontSize: 12, lineHeight: 14 },
  ask: {
    alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, height: 32, marginTop: 8, paddingLeft: 10, paddingRight: 12,
    borderRadius: 8, borderWidth: StyleSheet.hairlineWidth,
  },
  askLabel: { fontSize: 12.5 },
  blocked: { marginTop: 4 },
  mac: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 7 },
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  facts: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  fact: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 30 },
  factValue: { flexDirection: 'row', alignItems: 'baseline', gap: 6, flexShrink: 1 },
  noteLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  noteGlyph: { marginTop: 2 },
  message: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, paddingVertical: 12, paddingHorizontal: 14 },
});
