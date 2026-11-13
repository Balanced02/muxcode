// One agent's monitor, full screen, swiping from agent to agent in wall order (docs/REMOTE.md §7; the d2 agents-open sample — the
// Office close-up's ← → without the room). The lead's page says what the run is and what it is waiting on; each agent's page is its
// whole monitor, its recent calls and its details, with its own transcript one tab away.
//
// The same live data as the wall (`useAgents` is reference-counted, so the wall underneath and this screen share one watch), and
// live only while one of them is open.
//
// A standalone agent's page has its Stop beside its state, and the lead's page the workflow's (src/agents/stop.ts). One confirmation
// for the whole pager, holding the task it was opened for, so a swipe under it can never change what it stops.

import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ChatItem } from '@shared/chat';
import { buildAgentsView } from '@shared/agents/viewModel';
import { requestTarget, requestVerb } from '@shared/permissionRequest';

import { leadPage, monitorPage, pagerCaption, type MonitorPage } from '../../../src/agents/monitor';
import { AgentPageView, LeadPageView, PageHeader, type MonitorTab } from '../../../src/agents/MonitorView';
import { isStopping, stillStoppable, stopChipLabel, type StopTarget } from '../../../src/agents/stop';
import { StopChip, StopSheet, useStopControl, useStopTask, type StopTask } from '../../../src/agents/StopControls';
import { leadModelName, wallModel } from '../../../src/agents/wall';
import { Notice, Screen, Text, TranscriptList, TranscriptProvider } from '../../../src/components';
import { deckMemory } from '../../../src/inbox/memory';
import type { ControlState } from '../../../src/session/controls';
import { LiveRemote } from '../../../src/session/live';
import { useAgents, useCatalogue, useConversation, useRemoteStore, useSummary } from '../../../src/session/remote';
import { buildRows } from '../../../src/session/rows';
import { useNow } from '../../../src/session/useNow';
import { useTheme } from '../../../src/theme';

/** The Mac's `pageLimit` guard clamps a remote transcript read to this many items anyway (REMOTE.md §3.3). */
const TRANSCRIPT_LIMIT = 300;

export default function AgentMonitorScreen() {
  return (
    <LiveRemote>
      <AgentPager />
    </LiveRemote>
  );
}

function AgentPager() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const params = useLocalSearchParams<{ id: string; key: string; scope?: string }>();
  const conversationId = typeof params.id === 'string' ? params.id : '';
  const startKey = typeof params.key === 'string' ? params.key : '';
  const scopeKey = typeof params.scope === 'string' ? params.scope : undefined;
  const catalogue = useCatalogue();
  const conv = useConversation(conversationId);
  const summary = useSummary(conversationId);
  const agents = useAgents(conversationId);
  const now = useNow(1_000);
  const stopControl = useStopControl(now);
  const stopper = useStopTask(conversationId);

  const view = useMemo(
    () => buildAgentsView({ tasks: agents.tasks ?? [], ...(agents.activity ? { activity: agents.activity } : {}), now, ...(scopeKey ? { scopeKey } : {}) }),
    [agents.tasks, agents.activity, now, scopeKey],
  );
  const lead = summary && conv.live ? { ...summary, live: conv.live } : summary;
  const wall = wallModel(view, { ...(lead ? { summary: lead } : {}), projects: catalogue.projects, accounts: catalogue.accounts, now });
  const order = useMemo(() => (wall ? wall.tiles.map((t) => ({ key: t.key, name: t.kind === 'lead' ? 'Lead session' : t.name })) : []), [wall]);

  const [current, setCurrent] = useState(startKey);
  const [tabs, setTabs] = useState<Record<string, MonitorTab>>({});
  const list = useRef<FlatList<{ key: string; name: string }>>(null);
  const index = Math.max(0, order.findIndex((p) => p.key === current));

  // An iPad turns and resizes, which a portrait-locked phone never did. A page is the window's width, so when that changes the
  // list is put back on the page that was showing, rather than left at an offset measured in the old width (half of one page,
  // half of the next).
  const laidOutAt = useRef(width);
  useEffect(() => {
    if (laidOutAt.current === width) return;
    laidOutAt.current = width;
    list.current?.scrollToOffset({ offset: index * width, animated: false });
  }, [width, index]);

  const onScrollEnd = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width));
    const page = order[i];
    if (page) setCurrent(page.key);
  }, [order, width]);

  const answer = () => {
    deckMemory.show(conversationId);
    router.navigate('/inbox');
  };

  if (!wall || !view.scope) {
    return (
      <Screen>
        <PageHeader context={summary?.conversation.title ?? 'Agents'} title="Agent" onBack={() => router.back()} />
        <View style={{ padding: theme.layout.gutter }}>
          {agents.loading ? <Notice title="Reading this session's agents…" /> : <Notice title="This agent is not in the session any more" detail="Its run may have ended and been cleared." />}
        </View>
      </Screen>
    );
  }
  const scope = view.scope;
  const request = lead?.live?.pendingPermissions[0];
  const waiting = request ? `${requestVerb(request)} · ${requestTarget(request, lead?.conversation.cwd)}` : undefined;
  const account = catalogue.accounts.find((a) => a.id === (lead?.live?.accountId ?? lead?.accountId));
  const model = leadModelName(lead, account);

  return (
    <Screen>
      <FlatList
        ref={list}
        data={order}
        keyExtractor={(p) => p.key}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        initialScrollIndex={index}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        onMomentumScrollEnd={onScrollEnd}
        renderItem={({ item: p }) => {
          const node = scope.byKey[p.key];
          if (p.key === 'lead' || !node) {
            const page = leadPage(scope, { ...(waiting ? { waiting } : {}), ...(account ? { accountAlias: account.alias } : {}), ...(model ? { model } : {}) });
            return (
              <View style={{ width, flex: 1 }}>
                <LeadPageView
                  page={page}
                  onBack={() => router.back()}
                  onAnswer={answer}
                  stop={<PageStop target={page.stop} stopper={stopper} control={stopControl} now={now} />}
                />
              </View>
            );
          }
          const page = monitorPage(node, scope, now);
          return (
            <View style={{ width, flex: 1 }}>
              <AgentPage
                conversationId={conversationId}
                page={page}
                tab={tabs[p.key] ?? 'live'}
                onTab={(t) => setTabs((all) => ({ ...all, [p.key]: t }))}
                onBack={() => router.back()}
                receiving={agents.live}
                cwd={lead?.conversation.cwd ?? ''}
                stop={<PageStop target={page.stop} stopper={stopper} control={stopControl} now={now} />}
              />
            </View>
          );
        }}
      />
      <View style={[styles.pager, { paddingBottom: insets.bottom + 8, backgroundColor: theme.colours.bg }]} accessibilityElementsHidden>
        <View style={styles.dots}>
          {order.slice(0, 12).map((p, i) => (
            <View key={p.key} style={[styles.dot, i === index ? styles.dotOn : null, { backgroundColor: i === index ? theme.colours.text : theme.colours.text4 }]} />
          ))}
        </View>
        <Text variant="meta" numberOfLines={1}>{pagerCaption(order, order[index]?.key ?? '')}</Text>
      </View>
      <StopSheet stop={stopper} control={stopControl} ended={!!stopper.target && !stillStoppable(agents.tasks, stopper.target.taskId)} />
    </Screen>
  );
}

/** The Stop beside a page's state, for the page's own target (`page.stop`); nothing for a page without one. */
function PageStop({ target, stopper, control, now }: { target: StopTarget | undefined; stopper: StopTask; control: ControlState; now: number }) {
  if (!target) return null;
  return (
    <StopChip
      label={stopChipLabel(target)}
      name={target.name}
      stopping={isStopping(stopper.sentAt[target.taskId], now)}
      control={control}
      onPress={() => stopper.open(target)}
    />
  );
}

function AgentPage({ conversationId, page, tab, onTab, onBack, receiving, cwd, stop }: {
  conversationId: string; page: MonitorPage; tab: MonitorTab; onTab(t: MonitorTab): void; onBack(): void; receiving: boolean; cwd: string;
  stop: ReactNode;
}) {
  return (
    <AgentPageView
      page={page}
      tab={tab}
      onTab={onTab}
      onBack={onBack}
      receiving={receiving}
      stop={stop}
      transcript={tab === 'transcript' && page.transcript ? <AgentTranscript conversationId={conversationId} target={page.transcript} cwd={cwd} /> : null}
    />
  );
}

/** The agent's own transcript: fetched when the tab opens, one round trip, read-only. */
function AgentTranscript({ conversationId, target, cwd }: { conversationId: string; target: NonNullable<MonitorPage['transcript']>; cwd: string }) {
  const theme = useTheme();
  const store = useRemoteStore();
  const catalogue = useCatalogue();
  const [state, setState] = useState<{ items?: ChatItem[]; error?: string }>({});
  useEffect(() => {
    const api = store.api();
    if (!api) {
      setState({ error: 'Not connected to your Mac.' });
      return;
    }
    let live = true;
    api.conversations.agentTranscript(conversationId, { ...target, limit: TRANSCRIPT_LIMIT }).then(
      (items) => live && setState({ items }),
      (e: unknown) => live && setState({ error: e instanceof Error ? e.message : 'Your Mac did not send it.' }),
    );
    return () => {
      live = false;
    };
  }, [store, conversationId, target]);
  const rows = useMemo(() => (state.items ? buildRows(state.items) : []), [state.items]);
  const context = useMemo(() => ({ cwd, userInitial: 'Y', accountAlias: (id: string) => catalogue.accounts.find((a) => a.id === id)?.alias ?? id }), [cwd, catalogue.accounts]);
  if (state.error) return <View style={{ padding: theme.layout.gutter }}><Notice title="No transcript" detail={state.error} /></View>;
  if (!state.items) return <View style={styles.loading}><ActivityIndicator color={theme.colours.text3} /></View>;
  if (rows.length === 0) return <View style={{ padding: theme.layout.gutter }}><Notice title="Nothing written yet" detail="This agent's transcript is empty so far." /></View>;
  return (
    <TranscriptProvider value={context}>
      <TranscriptList rows={rows} bottomInset={96} />
    </TranscriptProvider>
  );
}

const styles = StyleSheet.create({
  pager: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center', gap: 8, paddingTop: 10 },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dotOn: { width: 16 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
