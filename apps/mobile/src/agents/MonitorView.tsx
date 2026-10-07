// One agent, full screen (docs/REMOTE.md §7; the d2 agents-open sample): its whole monitor — the hunk with its line numbers, a
// command's output tail, a read's path and range (never the file), a search's first matches — its recent calls and the facts about it.
// A Transcript tab reads the agent's own transcript on demand (`conversations.agentTranscript`, one round trip, paged at 300 by the
// Mac's `pageLimit` guard). Everything drawn is src/agents/monitor.ts's model; the Stop beside the state is the screen's (it sends).

import Check from 'lucide-react-native/icons/check';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import CircleX from 'lucide-react-native/icons/circle-x';
import Eye from 'lucide-react-native/icons/eye';
import FilePen from 'lucide-react-native/icons/file-pen';
import GitBranch from 'lucide-react-native/icons/git-branch';
import MessageSquare from 'lucide-react-native/icons/message-square';
import SquareTerminal from 'lucide-react-native/icons/square-terminal';
import FileSearch from 'lucide-react-native/icons/file-search';
import Search from 'lucide-react-native/icons/search';
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ClaudeMark } from '../components/ClaudeMark';
import { Button } from '../components/Button';
import { Text } from '../components/Text';
import { useTheme } from '../theme/ThemeProvider';
import { AgentMark, LiveMark, StatePill } from './Marks';
import type { ActivityRow, DetailRow, LeadPage, MonitorPage, MonitorScreen } from './monitor';
import { DiffRow } from './WallTiles';

export type MonitorTab = 'live' | 'transcript';

export function PageHeader({ context, title, onBack, aside }: { context: string; title: string; onBack(): void; aside?: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={[styles.header, { paddingHorizontal: theme.layout.cardGutter }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back to the wall" onPress={onBack} hitSlop={14} style={styles.back}>
        <ChevronLeft size={30} strokeWidth={1.45} color={theme.colours.text2} style={styles.chevron} />
      </Pressable>
      <View style={styles.headBody}>
        <Text variant="meta" numberOfLines={1}>{context}</Text>
        <Text variant="screenTitle" numberOfLines={1}>{title}</Text>
      </View>
      {aside}
    </View>
  );
}

export function AgentPageView({ page, tab, onTab, onBack, transcript, receiving, stop }: {
  page: MonitorPage;
  tab: MonitorTab;
  onTab(tab: MonitorTab): void;
  onBack(): void;
  /** The Transcript tab's body, owned by the screen (it fetches). */
  transcript: ReactNode;
  /** The phone is receiving this session's live activity (the wall's watch, REMOTE.md §2.4). */
  receiving: boolean;
  /** The Stop at the end of the state row (`page.stop`), owned by the screen (it sends). */
  stop?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={styles.fill}>
      <PageHeader context={page.context} title={page.title} onBack={onBack} aside={<AgentMark monogram={page.monogram} color={page.color} size={32} />} />
      <View style={[styles.pills, { paddingHorizontal: theme.layout.cardGutter }]}>
        <StatePill label={page.pill.label} tone={page.pill.tone} {...(page.pill.dot ? { dot: true } : {})} />
        {page.live && receiving ? <LiveMark /> : null}
        <Text variant="mono" tone="text3" numberOfLines={1} style={styles.metaMono}>{page.meta}</Text>
        {stop}
      </View>
      <View style={{ paddingHorizontal: theme.layout.cardGutter }}>
        <Segments tab={tab} onTab={onTab} canTranscript={!!page.transcript} />
      </View>
      {tab === 'transcript' ? (
        <View style={styles.fill}>{transcript}</View>
      ) : (
        <ScrollView style={styles.fill} contentContainerStyle={[styles.body, { paddingHorizontal: theme.layout.cardGutter }]}>
          <ScreenFrame screen={page.screen} live={page.live && receiving} />
          {page.activity.length > 0 ? (
            <View>
              <View style={styles.sectionHead}>
                <Text variant="section" style={styles.grow}>Activity</Text>
                {page.calls ? <Text variant="mono" tone="text3" style={styles.mono105}>{page.calls}</Text> : null}
              </View>
              {page.activity.map((a) => <ActivityLine key={a.id} row={a} />)}
            </View>
          ) : null}
          {page.details.length > 0 ? <Details rows={page.details} /> : null}
          {page.stopHint ? <Text variant="meta">{page.stopHint}</Text> : null}
          {!receiving ? (
            <Text variant="meta">
              Not live: the phone shows what it last received. The monitors follow the agents only while the Agents screen is open, and never in low-data mode.
            </Text>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

export function LeadPageView({ page, onBack, onAnswer, stop }: {
  page: LeadPage;
  onBack(): void;
  onAnswer(): void;
  /** The workflow's Stop at the end of the state row (`page.stop`), owned by the screen (it sends). */
  stop?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={styles.fill}>
      <PageHeader context={page.context} title={page.title} onBack={onBack} aside={<ClaudeMark size={32} />} />
      <View style={[styles.pills, { paddingHorizontal: theme.layout.cardGutter }]}>
        <StatePill label={page.pill.label} tone={page.pill.tone} {...(page.pill.dot ? { dot: true } : {})} />
        <Text variant="mono" tone="text3" numberOfLines={1} style={styles.metaMono}>{page.meta}</Text>
        {stop}
      </View>
      <ScrollView style={styles.fill} contentContainerStyle={[styles.body, { paddingHorizontal: theme.layout.cardGutter }]}>
        {page.waiting ? (
          <View style={[styles.waiting, { backgroundColor: theme.colours.warningSoft, borderColor: theme.colours.warningBorder, borderRadius: theme.radii.card }]}>
            <Text variant="ui" tone="warningText">Waiting on you</Text>
            <Text variant="mono" tone="text2">{page.waiting}</Text>
            <Button label="Answer in Inbox" variant="primary" size="regular" onPress={onAnswer} />
          </View>
        ) : null}
        {page.summary ? <Text variant="transcript">{page.summary}</Text> : null}
        <Details rows={page.details} />
        {page.stopHint ? <Text variant="meta">{page.stopHint}</Text> : null}
      </ScrollView>
    </View>
  );
}

function Segments({ tab, onTab, canTranscript }: { tab: MonitorTab; onTab(t: MonitorTab): void; canTranscript: boolean }) {
  const theme = useTheme();
  const item = (t: MonitorTab, label: string, Icon: typeof Eye, disabled = false) => {
    const on = tab === t;
    return (
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: on, disabled }}
        disabled={disabled}
        onPress={() => onTab(t)}
        // A 38 pt segment inside the control's 3 pt inset; the slop takes its target to 46.
        hitSlop={4}
        style={[styles.segment, on ? { backgroundColor: theme.colours.surface3 } : null, disabled ? styles.off : null]}
      >
        <Icon size={14} strokeWidth={2} color={on ? theme.colours.text : theme.colours.text3} />
        <Text variant="buttonSmall" tone={on ? 'text' : 'text3'} style={on ? null : { fontFamily: theme.fonts.sans.medium }}>{label}</Text>
      </Pressable>
    );
  };
  return (
    <View accessibilityRole="tablist" style={[styles.segments, { backgroundColor: theme.colours.surface2, borderColor: theme.colours.borderSoft }]}>
      {item('live', 'Live monitor', Eye)}
      {item('transcript', 'Transcript', MessageSquare, !canTranscript)}
    </View>
  );
}

const SCREEN_ICON = { diff: FilePen, bash: SquareTerminal, read: FileSearch, search: Search } as const;

function ScreenFrame({ screen, live }: { screen: MonitorScreen; live: boolean }) {
  const theme = useTheme();
  const Icon = screen.kind === 'text' ? undefined : SCREEN_ICON[screen.kind];
  const head = screen.kind === 'diff' || screen.kind === 'read' ? screen.path : screen.kind === 'bash' ? `$ ${screen.command.split('\n')[0]}` : screen.kind === 'search' ? screen.title : undefined;
  return (
    <View style={[styles.frame, { backgroundColor: theme.colours.terminal, borderColor: theme.colours.borderSoft }]}>
      {head ? (
        <View style={[styles.frameHead, { borderBottomColor: theme.colours.borderSoft }]}>
          {Icon ? <Icon size={14} strokeWidth={2} color={theme.colours.text3} /> : null}
          <Text variant="mono" tone="text" numberOfLines={1} ellipsizeMode="middle" style={styles.grow}>{head}</Text>
          {live ? <LiveMark /> : null}
        </View>
      ) : null}
      <FrameBody screen={screen} />
      {screen.kind === 'diff' ? (
        <View style={[styles.frameFoot, { borderTopColor: theme.colours.borderSoft }]}>
          <Text variant="mono" tone="text3" style={[styles.grow, styles.mono11]}>
            {`${screen.summary} · `}
            <Text variant="mono" tone="successText" style={styles.mono11}>{`+${screen.add}`}</Text>
            {' '}
            <Text variant="mono" tone="errorText" style={styles.mono11}>{`−${screen.del}`}</Text>
            {screen.truncated ? ' · trimmed' : ''}
          </Text>
          {screen.running ? <Text variant="mono" tone="primaryText" style={styles.mono11}>writing…</Text> : null}
        </View>
      ) : screen.kind === 'bash' && screen.status ? (
        <View style={[styles.frameFoot, { borderTopColor: theme.colours.borderSoft }]}>
          <Text variant="mono" tone={screen.status.tone === 'primary' ? 'primaryText' : screen.status.tone === 'error' ? 'errorText' : screen.status.tone === 'success' ? 'successText' : 'text3'} style={styles.mono11}>
            {screen.status.text}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function FrameBody({ screen }: { screen: MonitorScreen }) {
  const theme = useTheme();
  switch (screen.kind) {
    case 'diff':
      return (
        <View style={styles.frameBody}>
          {screen.rows.map((r, i) => (
            <View key={i} style={r.hunkStart ? [styles.hunkGap, { borderTopColor: theme.colours.borderSoft }] : null}>
              <DiffRow row={r} size={11.5} lineHeight={18} gutter={30} />
            </View>
          ))}
        </View>
      );
    case 'bash':
      return (
        <View style={[styles.frameBody, styles.pad]}>
          {screen.description ? <Text variant="meta" style={styles.gap4}>{screen.description}</Text> : null}
          {screen.output.length === 0 ? (
            <Text variant="mono" tone="text3">{screen.running ? 'No output yet.' : 'It printed nothing.'}</Text>
          ) : (
            screen.output.map((line, i) => <Text key={i} variant="mono" tone={screen.stderr ? 'errorText' : 'diffContext'} numberOfLines={1}>{line}</Text>)
          )}
          {screen.outputLines !== undefined && screen.outputLines > screen.output.length ? (
            <Text variant="meta" style={styles.gap4}>{`The last ${screen.output.length} of ${screen.outputLines} lines.`}</Text>
          ) : null}
        </View>
      );
    case 'read':
      return (
        <View style={[styles.frameBody, styles.pad, styles.gap8]}>
          {screen.range ? <Text variant="mono" tone="text2">{screen.range}</Text> : null}
          {screen.bar ? (
            <View style={[styles.readBar, { backgroundColor: theme.colours.surface3 }]}>
              <View style={{ position: 'absolute', left: `${screen.bar.from * 100}%`, width: `${Math.max(2, (screen.bar.to - screen.bar.from) * 100)}%`, top: 0, bottom: 0, borderRadius: 2, backgroundColor: theme.colours.primary }} />
            </View>
          ) : null}
          <Text variant="meta">Reading. The file's contents are not shown here.</Text>
        </View>
      );
    case 'search':
      return (
        <View style={[styles.frameBody, styles.pad]}>
          {screen.lines.map((line, i) => <Text key={i} variant="mono" tone="diffContext" numberOfLines={1}>{line}</Text>)}
          {screen.meta ? <Text variant="meta" style={styles.gap4}>{screen.meta}</Text> : null}
        </View>
      );
    case 'text': {
      const tone = screen.tone === 'warning' ? 'warningText' : screen.tone === 'success' ? 'successText' : screen.tone === 'error' ? 'errorText' : screen.tone === 'muted' ? 'text3' : 'text';
      return (
        <View style={[styles.frameBody, styles.pad, styles.gap4]}>
          <Text variant="ui" tone={tone}>{screen.title}</Text>
          {screen.detail ? <Text variant="secondary">{screen.detail}</Text> : null}
        </View>
      );
    }
  }
}

function ActivityLine({ row }: { row: ActivityRow }) {
  const theme = useTheme();
  return (
    <View style={[styles.activity, { borderBottomColor: theme.colours.borderSoft }]} accessible accessibilityLabel={`${row.tool} ${row.target}, ${row.status}, ${row.age}`}>
      {row.status === 'running' ? (
        <ActivityIndicator size="small" color={theme.colours.primary} style={styles.spinner} />
      ) : row.status === 'ok' ? (
        <Check size={12} strokeWidth={3} color={theme.colours.success} />
      ) : (
        <CircleX size={12} strokeWidth={2.4} color={theme.colours.errorText} />
      )}
      <Text variant="ui" style={styles.tool} numberOfLines={1} ellipsizeMode="tail">{row.tool}</Text>
      <Text variant="mono" style={[styles.grow, styles.mono11]} numberOfLines={1} ellipsizeMode="middle">{row.target}</Text>
      <Text variant="meta" style={styles.age}>{row.age}</Text>
    </View>
  );
}

function Details({ rows }: { rows: readonly DetailRow[] }) {
  const theme = useTheme();
  return (
    <View>
      <View style={styles.sectionHead}>
        <Text variant="section">Details</Text>
      </View>
      {rows.map((r) => (
        <View key={r.label} style={styles.detail}>
          <Text variant="secondary" tone="text3" style={styles.detailLabel}>{r.label}</Text>
          {r.chip ? (
            <View style={[styles.chip, { borderColor: theme.colours.border }]}>
              <GitBranch size={11} strokeWidth={2} color={theme.colours.text3} />
              <Text variant="mono" tone="text3" style={styles.mono105}>{r.value}</Text>
            </View>
          ) : (
            <Text variant="secondary" tone="text" style={styles.grow}>{r.value}</Text>
          )}
        </View>
      ))}
    </View>
  );
}


const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52 },
  back: { justifyContent: 'center', minHeight: 44 },
  chevron: { marginHorizontal: -10.5 },
  headBody: { flex: 1, minWidth: 0, marginLeft: 4 },
  pills: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 28, marginTop: 4 },
  metaMono: { flex: 1, minWidth: 0, fontSize: 10.5 },
  segments: { flexDirection: 'row', gap: 3, padding: 3, marginTop: 10, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, minHeight: 44 },
  segment: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 38, borderRadius: 7 },
  off: { opacity: 0.45 },
  body: { paddingTop: 10, paddingBottom: 96, gap: 16 },
  frame: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  frameHead: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 34, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  frameBody: { paddingVertical: 8 },
  frameFoot: { flexDirection: 'row', alignItems: 'center', height: 32, paddingHorizontal: 12, borderTopWidth: StyleSheet.hairlineWidth },
  hunkGap: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 4, paddingTop: 4 },
  pad: { paddingHorizontal: 12 },
  gap4: { marginTop: 4 },
  gap8: { gap: 8 },
  readBar: { height: 4, borderRadius: 2, overflow: 'hidden' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', height: 22 },
  mono105: { fontSize: 10.5 },
  mono11: { fontSize: 11 },
  activity: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 32, borderBottomWidth: StyleSheet.hairlineWidth },
  spinner: { width: 12, height: 12, transform: [{ scale: 0.6 }] },
  // The desktop's ACTIVITY column (RecentCalls.tsx) at 12 pt: NotebookEdit and ExitPlanMode fit whole; an MCP name ends in "…".
  tool: { width: 80, fontSize: 12 },
  age: { minWidth: 34, textAlign: 'right' },
  detail: { flexDirection: 'row', alignItems: 'center', minHeight: 30 },
  detailLabel: { width: 84 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 22, paddingHorizontal: 8, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth },
  waiting: { gap: 8, padding: 12, borderWidth: StyleSheet.hairlineWidth },
});
