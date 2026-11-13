// A session's agents, as a wall of live monitors (docs/REMOTE.md §7; the owner's chosen direction, "One by one").
//
// The desktop's Agents view model (`@shared/agents/viewModel`), at phone size: the workflow's phases as a strip, then a tile per agent
// with a mini monitor of what it is doing now — the diff it is writing, the command it is running, the range it is reading — the lead
// first. Tap a tile for its monitor full screen, and swipe from agent to agent there.
//
// Live only while this screen is open: it follows the session with `conversations.watchAgents` and names it in `sub.agents`, which is
// the heaviest stream a phone can ask for (up to four events a second), and the Mac sends none of it in low-data mode. It focuses the
// session too (`conversations.open`), because the task list itself streams only for the focused conversation (§2.4).
//
// Stopping (src/agents/stop.ts): a long press on a tile asks to stop that agent (or, on the lead's, the workflow); the "…" sheet holds
// the workflow's Stop and Stop all. Each is held, and each refusal is said where it was asked; a stop that went through shows when the
// stream says the task stopped.
//
// The scope on screen stays put, as on the Mac (its Agents view's `shownKey`): the default follows the live work only until a scope
// is shown, so the wall, the sheet's workflow hold that names it and the monitor a tile opens never swap to another workflow because
// two live counts crossed.
//
// Two tiles across on every phone, as the canvas draws them; on a tablet as many as fit at 220 pt or wider, up to four
// (src/layout `wallColumns`, DESIGN §6.17 "On a tablet"), re-counted when the window turns or resizes.

import { useLocalSearchParams, useRouter } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NOTHING_TO_DRAW, buildAgentsView } from '@shared/agents/viewModel';

import { Tile, PhaseStrip } from '../../../src/agents/WallTiles';
import { LiveMark } from '../../../src/agents/Marks';
import { READ_ONLY_STOP_HINT, scopeStopTarget, sheetStopsView, stillStoppable, stopAllModel } from '../../../src/agents/stop';
import { StopSheet, useSheetStops, useStopControl, useStopTask } from '../../../src/agents/StopControls';
import { wallModel } from '../../../src/agents/wall';
import { HoldToConfirm } from '../../../src/approvals';
import { Notice, OptionRow, Screen, Sheet, Text } from '../../../src/components';
import { TILE_GAP, tileWidth, wallColumns } from '../../../src/layout';
import { deckMemory } from '../../../src/inbox/memory';
import { LiveRemote } from '../../../src/session/live';
import { useAgents, useCatalogue, useConversation, useRemoteStatus, useSummary } from '../../../src/session/remote';
import { useNow } from '../../../src/session/useNow';
import { useTheme } from '../../../src/theme';

export default function AgentsScreen() {
  return (
    <LiveRemote>
      <AgentsWall />
    </LiveRemote>
  );
}

function AgentsWall() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = typeof id === 'string' ? id : '';
  const status = useRemoteStatus();
  const catalogue = useCatalogue();
  const conv = useConversation(conversationId);
  const summary = useSummary(conversationId);
  const agents = useAgents(conversationId);
  // A second's tick: the tiles' "running 0:12" and elapsed times are clocks.
  const now = useNow(1_000);
  const [scopeKey, setScopeKey] = useState<string | undefined>(undefined);
  const [shownKey, setShownKey] = useState<string | undefined>(undefined);
  // The "…" sheet: its two stops share one call at a time, and a refusal stays under the hold that was asked until the next press or close.
  const sheet = useSheetStops(conversationId);
  const connected = status.phase === 'connected';

  const view = useMemo(
    () => buildAgentsView({
      tasks: agents.tasks ?? [], ...(agents.activity ? { activity: agents.activity } : {}), now,
      ...(scopeKey ? { scopeKey } : {}), ...(shownKey ? { shownKey } : {}),
    }),
    [agents.tasks, agents.activity, now, scopeKey, shownKey],
  );
  const onScreen = view.scope?.key;
  useEffect(() => {
    if (onScreen && onScreen !== shownKey) setShownKey(onScreen);
  }, [onScreen, shownKey]);
  // The lead's request is read from the session this screen holds open when it has it: fresher than the debounced summary.
  const lead = summary && conv.live ? { ...summary, live: conv.live } : summary;
  const wall = wallModel(view, { ...(lead ? { summary: lead } : {}), projects: catalogue.projects, accounts: catalogue.accounts, now });
  const across = width - theme.layout.cardGutter * 2;
  const tile = tileWidth(across, wallColumns(across));
  const stop = useStopControl(now);
  const stopper = useStopTask(conversationId);
  const all = useMemo(() => stopAllModel(agents.tasks ?? []), [agents.tasks]);
  const holds = sheetStopsView(sheet, { workflow: scopeStopTarget(view.scope), all, tasks: agents.tasks });
  const workflowHold = holds.workflow;
  const allHold = holds.all;

  // The monitor opens in the scope its tile was on, so its pager cannot pick another one by the default rules.
  const open = (key: string) => router.push(`/agents/${encodeURIComponent(conversationId)}/${encodeURIComponent(key)}${onScreen ? `?scope=${encodeURIComponent(onScreen)}` : ''}`);
  const answer = () => {
    deckMemory.show(conversationId);
    router.navigate('/inbox');
  };

  const liveLine = wall && wall.live && agents.live;
  return (
    <Screen>
      <View style={[styles.header, { borderBottomColor: theme.colours.borderSoft, paddingHorizontal: theme.layout.cardGutter }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} hitSlop={14} style={styles.back}>
          <ChevronLeft size={30} strokeWidth={1.45} color={theme.colours.text2} style={styles.chevron} />
        </Pressable>
        <View style={styles.headBody}>
          <Text variant="meta" numberOfLines={1}>{wall?.context ?? summary?.conversation.title ?? 'Agents'}</Text>
          <Text variant="screenTitle" numberOfLines={1}>{wall?.title ?? 'Agents'}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Agents options" onPress={sheet.open} style={styles.more}>
          <Ellipsis size={20} strokeWidth={2} color={theme.colours.text3} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={[styles.body, { paddingHorizontal: theme.layout.cardGutter, paddingBottom: insets.bottom + 24 }]}>
        {wall ? (
          <>
            <View style={styles.liveRow}>
              {liveLine ? <LiveMark /> : null}
              {wall.elapsed ? <Text variant="meta">{wall.elapsed}</Text> : null}
              <View style={styles.grow} />
              {wall.counts.map((c) => (
                <View key={c.key} style={styles.count}>
                  <Text variant="meta" tone={c.tone === 'active' ? 'primary' : c.tone === 'success' ? 'success' : c.tone === 'error' ? 'errorText' : 'text3'}>{c.glyph}</Text>
                  <Text variant="meta">{`${c.n} ${c.label}`}</Text>
                </View>
              ))}
            </View>
            <PhaseStrip phases={wall.phases} />
            <View style={styles.grid}>
              {wall.tiles.map((t) => <Tile key={t.key} tile={t} width={tile} onOpen={open} onAnswer={answer} onStop={stopper.open} />)}
            </View>
            <Text variant="meta" style={styles.note}>
              {agents.live
                ? 'Live while this screen is open. A read shows its range, never the file; output arrives trimmed.'
                : agents.error
                  ? `Not live: ${agents.error}`
                  : connected
                    ? 'Not live yet: asking your Mac to follow these agents.'
                    : 'Not live: this is what the phone last received from your Mac.'}
            </Text>
          </>
        ) : agents.loading ? (
          <Notice title="Reading this session's agents…" detail="One round trip to your Mac for the task list, and one to start following them." />
        ) : agents.error && !agents.tasks ? (
          <Notice title="Your Mac did not send the agents" detail={agents.error} />
        ) : (
          <Notice
            title={connected ? 'No agents to watch' : status.title}
            detail={connected ? NOTHING_TO_DRAW : (status.detail ?? 'The wall needs your Mac to follow the agents.')}
          />
        )}
      </ScrollView>

      <Sheet open={sheet.shown} onClose={sheet.close} title="Agents" {...(summary ? { subtitle: summary.conversation.title } : {})}>
        {view.scopes.length > 1
          ? view.scopes.map((s) => (
              <OptionRow
                key={s.key}
                title={s.label}
                description={s.detail}
                selected={s.key === view.scope?.key}
                // Not while a stop is out: the sheet stays until its answer, which belongs under the hold that was pressed.
                {...(sheet.busy ? { unavailable: 'After your Mac answers the stop.' } : {})}
                onPress={() => {
                  if (sheet.close()) setScopeKey(s.key);
                }}
              />
            ))
          : null}
        {workflowHold ? (
          <>
            <HoldToConfirm
              label={workflowHold.label}
              holdingLabel={workflowHold.holdingLabel}
              busy={workflowHold.busy}
              disabled={!stop.enabled || workflowHold.spent}
              onConfirm={() => sheet.stopWorkflow(workflowHold.target)}
            />
            <Text variant="meta">Stop is per workflow, as on the Mac: the run stops as a whole, never one agent inside it.</Text>
            {workflowHold.ended ? <Text variant="meta">{workflowHold.ended}</Text> : null}
            {workflowHold.problem ? <Text variant="secondary" tone="warningText">{workflowHold.problem}</Text> : null}
          </>
        ) : view.scope?.readOnlyHint ? (
          <Text variant="secondary">{READ_ONLY_STOP_HINT}</Text>
        ) : null}
        {/* Stop all, by the Mac header's rule (stopAllTasks): backgrounded tasks only, so a turn Claude is in goes on. Offered for two
            or more, or for a command, which the wall does not draw and so has no Stop of its own here — and kept while its call or its
            refusal is on the sheet, however few the stream has left (sheetStopsView). */}
        {allHold ? (
          <>
            <Text variant="section" style={styles.section}>All background work</Text>
            {allHold.body ? <Text variant="secondary">{allHold.body}</Text> : null}
            <HoldToConfirm
              label={allHold.label}
              busy={allHold.busy}
              disabled={!stop.enabled || allHold.spent}
              onConfirm={() => sheet.stopAll(all)}
            />
            {allHold.problem ? <Text variant="secondary" tone="warningText">{allHold.problem}</Text> : null}
          </>
        ) : null}
        {(workflowHold || allHold) && !stop.enabled && stop.reason ? <Text variant="meta">{stop.reason}</Text> : null}
        <Text variant="meta">
          The monitors follow the agents only while this screen is open, and never in low-data mode. The office view and the browser's
          pages stay on the Mac.
        </Text>
      </Sheet>
      <StopSheet stop={stopper} control={stop} ended={!!stopper.target && !stillStoppable(agents.tasks, stopper.target.taskId)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 52, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { justifyContent: 'center', minHeight: 44 },
  chevron: { marginHorizontal: -10.5 },
  headBody: { flex: 1, minWidth: 0, marginLeft: 4 },
  more: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  body: { paddingTop: 10, gap: 10 },
  grow: { flex: 1 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 22 },
  count: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: TILE_GAP },
  note: { marginTop: 4 },
  section: { marginTop: 6 },
});
