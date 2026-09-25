// A session's agents, as a wall of live monitors (docs/REMOTE.md §7; the owner's chosen direction, "One by one").
//
// The desktop's Agents view model (`@shared/agents/viewModel`), at phone size: the workflow's phases as a strip, then a tile per agent
// with a mini monitor of what it is doing now — the diff it is writing, the command it is running, the range it is reading — the lead
// first. Tap a tile for its monitor full screen, and swipe from agent to agent there.
//
// Live only while this screen is open: it follows the session with `conversations.watchAgents` and names it in `sub.agents`, which is
// the heaviest stream a phone can ask for (up to four events a second), and the Mac sends none of it in low-data mode. It focuses the
// session too (`conversations.open`), because the task list itself streams only for the focused conversation (§2.4).

import { useLocalSearchParams, useRouter } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NOTHING_TO_DRAW, buildAgentsView } from '@shared/agents/viewModel';

import { Tile, PhaseStrip } from '../../../src/agents/WallTiles';
import { LiveMark } from '../../../src/agents/Marks';
import { wallModel } from '../../../src/agents/wall';
import { HoldToConfirm } from '../../../src/approvals';
import { Notice, OptionRow, Screen, Sheet, Text } from '../../../src/components';
import { deckMemory } from '../../../src/inbox/memory';
import { controlFor } from '../../../src/session/controls';
import { LiveRemote } from '../../../src/session/live';
import { useAccess, useAgents, useCatalogue, useConversation, useRemoteStatus, useRemoteStore, useSummary } from '../../../src/session/remote';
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
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const catalogue = useCatalogue();
  const access = useAccess();
  const conv = useConversation(conversationId);
  const summary = useSummary(conversationId);
  const agents = useAgents(conversationId);
  // A second's tick: the tiles' "running 0:12" and elapsed times are clocks.
  const now = useNow(1_000);
  const [scopeKey, setScopeKey] = useState<string | undefined>(undefined);
  const [menu, setMenu] = useState(false);
  const [stopProblem, setStopProblem] = useState<string | undefined>(undefined);
  const connected = status.phase === 'connected';

  const view = useMemo(
    () => buildAgentsView({ tasks: agents.tasks ?? [], ...(agents.activity ? { activity: agents.activity } : {}), now, ...(scopeKey ? { scopeKey } : {}) }),
    [agents.tasks, agents.activity, now, scopeKey],
  );
  // The lead's request is read from the session this screen holds open when it has it: fresher than the debounced summary.
  const lead = summary && conv.live ? { ...summary, live: conv.live } : summary;
  const wall = wallModel(view, { ...(lead ? { summary: lead } : {}), projects: catalogue.projects, accounts: catalogue.accounts, now });
  const tileWidth = Math.floor((width - theme.layout.cardGutter * 2 - 8) / 2);
  const stop = controlFor('conversations:stopBackgroundTask', { connected, caps: access.caps, ...(access.capsUntil !== undefined ? { capsUntil: access.capsUntil } : {}), ...(access.policy ? { policy: access.policy } : {}), now });

  const open = (key: string) => router.push(`/agents/${encodeURIComponent(conversationId)}/${encodeURIComponent(key)}${scopeKey ? `?scope=${encodeURIComponent(scopeKey)}` : ''}`);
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
        <Pressable accessibilityRole="button" accessibilityLabel="Agents options" onPress={() => setMenu(true)} style={styles.more}>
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
              {wall.tiles.map((t) => <Tile key={t.key} tile={t} width={tileWidth} onOpen={open} onAnswer={answer} />)}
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

      <Sheet open={menu} onClose={() => setMenu(false)} title="Agents" {...(summary ? { subtitle: summary.conversation.title } : {})}>
        {view.scopes.length > 1
          ? view.scopes.map((s) => (
              <OptionRow
                key={s.key}
                title={s.label}
                description={s.detail}
                selected={s.key === view.scope?.key}
                onPress={() => {
                  setScopeKey(s.key);
                  setMenu(false);
                }}
              />
            ))
          : null}
        {view.scope?.stopTaskId ? (
          <>
            <HoldToConfirm
              label={`Hold to stop ${view.scope.title}`}
              disabled={!stop.enabled}
              onConfirm={() => {
                const api = store.api();
                if (!api || !view.scope?.stopTaskId) return;
                setStopProblem(undefined);
                api.conversations.stopBackgroundTask(conversationId, view.scope.stopTaskId).then(
                  () => setMenu(false),
                  (e: unknown) => setStopProblem(e instanceof Error ? e.message : 'Your Mac did not stop it.'),
                );
              }}
            />
            <Text variant="meta">Stop is per workflow, as on the Mac: the run stops as a whole, never one agent inside it.</Text>
            {stopProblem ? <Text variant="secondary" tone="warningText">{stopProblem}</Text> : null}
            {!stop.enabled && stop.reason ? <Text variant="meta">{stop.reason}</Text> : null}
          </>
        ) : view.scope?.readOnlyHint ? (
          <Text variant="secondary">{view.scope.readOnlyHint}</Text>
        ) : null}
        <Text variant="meta">
          The monitors follow the agents only while this screen is open, and never in low-data mode. The office view and the browser's
          pages stay on the Mac.
        </Text>
      </Sheet>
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
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  note: { marginTop: 4 },
});
