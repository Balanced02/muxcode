// The Agents wall's pieces (docs/REMOTE.md §7; the d2 agents sample): the phase strip, and a tile per agent — its mark and state, a
// mini monitor of what it is doing now, and one honest line under it. Everything drawn is src/agents/wall.ts's model; these only
// lay it out. Two across, lead first, then the agents in phase order; a queued agent is a ghost, never an empty screen. A tile that
// can be stopped (`tile.stop`) asks to on a long press, or through VoiceOver's Stop action: no control is drawn on it, because a
// wall of red Stops would be what the owner reads instead of the monitors.

import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ClaudeMark } from '../components/ClaudeMark';
import { Text } from '../components/Text';
import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { ColourTokens } from '../theme/tokens';
import { AgentMark, StatePill, TONE } from './Marks';
import { stopChipLabel, type StopTarget } from './stop';
import type { DiffLineView, MiniScreen, PhaseCell, WallTile } from './wall';

const TEXT_TONE: Readonly<Record<string, keyof ColourTokens>> = {
  warning: 'warningText', success: 'successText', error: 'errorText', muted: 'text3', primary: 'primaryText',
};

export function PhaseStrip({ phases }: { phases: readonly PhaseCell[] }) {
  const theme = useTheme();
  if (phases.length === 0) return null;
  const cells = phases.map((p, i) => (
    <View key={p.key} style={styles.phaseWrap}>
      {i > 0 ? <ChevronRight size={12} strokeWidth={2} color={theme.colours.text4} /> : null}
      <View
        accessible
        accessibilityLabel={`Phase ${p.number ?? i + 1}, ${p.title}: ${p.progress}`}
        style={[styles.phase, { backgroundColor: theme.colours.surface, borderColor: theme.colours.borderSoft }, phases.length > 3 ? styles.phaseFixed : styles.phaseFlex]}
      >
        <View style={styles.phaseHead}>
          {p.number ? <Text variant="mono" tone="text4" style={styles.mono10}>{p.number}</Text> : null}
          <Text variant="section" tone="text2" numberOfLines={1} style={styles.shrink}>{p.title}</Text>
        </View>
        <View style={styles.members}>
          {p.members.slice(0, 5).map((m) => <AgentMark key={m.key} monogram={m.monogram} color={m.color} size={18} ghost={m.ghost} />)}
          {p.members.length > 5 ? <Text variant="meta">{`+${p.members.length - 5}`}</Text> : null}
        </View>
        <View style={styles.bars}>
          {p.bars.map((tone, j) => (
            <View
              key={j}
              style={[styles.bar, { backgroundColor: tone === 'queued' ? theme.colours.surface3 : theme.colours[barColour(tone)] }]}
            />
          ))}
        </View>
        <Text variant="meta" numberOfLines={1} style={styles.progress}>{p.progress}</Text>
      </View>
    </View>
  ));
  // Three phases fit side by side; more scroll sideways rather than shrink into unreadable cells.
  return phases.length > 3 ? (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>{cells}</ScrollView>
  ) : (
    <View style={styles.strip}>{cells}</View>
  );
}

function barColour(tone: string): keyof ColourTokens {
  switch (tone) {
    case 'success': return 'success';
    case 'error': return 'error';
    case 'warning': return 'warning';
    case 'muted': return 'text4';
    default: return 'primary';
  }
}

export interface TileProps {
  tile: WallTile;
  width: number;
  onOpen(key: string): void;
  onAnswer(): void;
  /** Opens the confirmation for `tile.stop` (src/agents/StopControls.tsx). Without it the tile offers no Stop. */
  onStop?(target: StopTarget): void;
}

export function Tile({ tile, width, onOpen, onAnswer, onStop }: TileProps) {
  const theme = useTheme();
  const stop = onStop && tile.stop ? tile.stop : undefined;
  const lead = tile.kind === 'lead';
  const ghost = tile.kind === 'agent' && tile.ghost;
  const border = lead && tile.needsYou
    ? { borderColor: theme.colours.warningBorder, borderWidth: StyleSheet.hairlineWidth }
    : tile.kind === 'agent' && tile.live
      ? { borderColor: alpha(theme.colours.primary, 45), borderWidth: 1 }
      : ghost && tile.kind === 'agent'
        ? { borderColor: alpha(tile.color, 55), borderWidth: 1, borderStyle: 'dashed' as const }
        : { borderColor: theme.colours.borderSoft, borderWidth: StyleSheet.hairlineWidth };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tile.accessibilityLabel}
      accessibilityHint={stop ? 'Opens its monitor full screen. A long press asks to stop it.' : 'Opens its monitor full screen'}
      onPress={() => onOpen(tile.key)}
      {...(stop
        ? {
            onLongPress: () => onStop?.(stop),
            // A custom action, so VoiceOver's double tap still opens the monitor and the Stop sits in its Actions rotor.
            accessibilityActions: [{ name: 'stop', label: stopChipLabel(stop) }],
            onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
              if (e.nativeEvent.actionName === 'stop') onStop?.(stop);
            },
          }
        : {})}
      style={({ pressed }) => [
        styles.tile,
        { width, backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface, opacity: ghost ? 0.62 : 1 },
        border,
      ]}
    >
      <View style={styles.tileHead}>
        {tile.kind === 'lead' ? <ClaudeMark size={20} /> : <AgentMark monogram={tile.monogram} color={tile.color} size={20} ghost={tile.ghost} done={tile.done} />}
        <View style={styles.grow} />
        <StatePill label={tile.pill.label} tone={tile.pill.tone} {...(tile.pill.dot ? { dot: true } : {})} />
      </View>
      <Text variant="sessionTitle" numberOfLines={2} style={styles.tileTitle}>{tile.kind === 'lead' ? 'Lead session' : tile.name}</Text>
      <View style={[styles.inset, { backgroundColor: theme.colours.terminal }]}>
        <Screen screen={tile.screen} color={tile.kind === 'agent' ? tile.color : theme.colours.primary} />
      </View>
      {tile.activity.link ? (
        // A 13 pt line in the tile's rhythm, its target widened to 45 pt by the slop (the rest of the tile opens the monitor).
        <Pressable accessibilityRole="link" onPress={onAnswer} hitSlop={{ top: 16, bottom: 16, left: 8, right: 8 }} style={styles.link}>
          <Text variant="buttonSmall" tone="primaryText" style={styles.linkText}>{`${tile.activity.text} ›`}</Text>
        </Pressable>
      ) : (
        <Text variant="mono" tone="text3" numberOfLines={1} style={styles.activity}>
          {tile.activity.text}
          {tile.activity.stats ? (
            <>
              {' '}
              <Text variant="mono" tone="successText" style={styles.activity}>{`+${tile.activity.stats.add}`}</Text>
              {' '}
              <Text variant="mono" tone="errorText" style={styles.activity}>{`−${tile.activity.stats.del}`}</Text>
            </>
          ) : null}
        </Text>
      )}
      <Text variant="mono" tone="text4" numberOfLines={1} style={styles.foot}>{tile.foot}</Text>
    </Pressable>
  );
}

/** A mini monitor: 68 pt of what the agent is doing, in 9.5 pt mono. */
function Screen({ screen, color }: { screen: MiniScreen; color: string }) {
  const theme = useTheme();
  switch (screen.kind) {
    case 'diff':
      return <View style={styles.diffWrap}>{screen.rows.map((r, i) => <DiffRow key={i} row={r} size={9.5} lineHeight={13} gutter={18} />)}</View>;
    case 'lines':
      return (
        <View>
          {screen.lines.map((line, i) => (
            <Text key={i} variant="mono" tone={i === 0 ? 'text' : 'diffContext'} numberOfLines={1} ellipsizeMode="clip" style={styles.mini}>{line}</Text>
          ))}
          {screen.footer ? <Text variant="mono" tone={TEXT_TONE[screen.footerTone ?? 'muted'] ?? 'text3'} numberOfLines={1} style={styles.mini}>{screen.footer}</Text> : null}
        </View>
      );
    case 'read':
      return (
        <View style={styles.read}>
          <Text variant="mono" tone="text" numberOfLines={1} ellipsizeMode="middle" style={styles.mini}>{screen.path}</Text>
          {screen.range ? <Text variant="mono" tone="text3" numberOfLines={1} style={styles.mini}>{screen.range}</Text> : null}
          {screen.bar ? (
            <View style={[styles.readBar, { backgroundColor: theme.colours.surface3 }]}>
              <View style={{ position: 'absolute', left: `${screen.bar.from * 100}%`, width: `${Math.max(2, (screen.bar.to - screen.bar.from) * 100)}%`, top: 0, bottom: 0, borderRadius: 2, backgroundColor: color }} />
            </View>
          ) : null}
        </View>
      );
    case 'center':
      return (
        <View style={styles.center}>
          <Text variant="meta" tone="text2" style={{ fontFamily: theme.fonts.sans.medium, fontSize: 10 }}>{screen.title}</Text>
          {screen.detail ? <Text variant="mono" tone="text3" style={styles.mini}>{screen.detail}</Text> : null}
        </View>
      );
    case 'text':
      return (
        <View style={styles.textScreen}>
          <Text variant="meta" tone={screen.tone ? (TEXT_TONE[screen.tone] ?? 'text') : 'text'} numberOfLines={2} style={{ fontFamily: theme.fonts.sans.semibold, fontSize: 10, lineHeight: 13 }}>
            {screen.title}
          </Text>
          {screen.detail ? (
            <Text variant={screen.detail.includes('\n') ? 'mono' : 'meta'} tone="text2" numberOfLines={3} style={styles.mini}>{screen.detail}</Text>
          ) : null}
        </View>
      );
  }
}

/** One numbered diff line: the gutter, the sign, and the text on the add or delete wash. Shared by the tile and the monitor. */
export function DiffRow({ row, size, lineHeight, gutter }: { row: DiffLineView; size: number; lineHeight: number; gutter: number }) {
  const theme = useTheme();
  const bg = row.sign === '+' ? theme.colours.diffAdd : row.sign === '-' ? theme.colours.diffDel : 'transparent';
  const fg: keyof ColourTokens = row.sign === '+' ? 'diffAddText' : row.sign === '-' ? 'diffDelText' : 'diffContext';
  const font = { fontFamily: theme.fonts.mono.regular, fontSize: size, lineHeight };
  return (
    <View style={[styles.diffRow, { backgroundColor: bg }]}>
      <Text style={[font, { width: gutter, textAlign: 'right', paddingRight: 6, color: theme.colours.diffGutter }]}>{row.no ?? ''}</Text>
      <Text style={[font, { width: Math.round(size) + 2, color: theme.colours[fg] }]}>{row.sign === ' ' ? '' : row.sign === '-' ? '−' : '+'}</Text>
      <Text style={[font, styles.grow, { color: theme.colours[fg] }]} numberOfLines={1} ellipsizeMode="clip">{row.text}</Text>
    </View>
  );
}

export { TONE };

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  strip: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  phaseWrap: { flexDirection: 'row', alignItems: 'center', gap: 2, flexGrow: 1, flexShrink: 1, flexBasis: 0 },
  phase: { gap: 5, paddingVertical: 8, paddingHorizontal: 9, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth },
  phaseFlex: { flex: 1, minWidth: 0 },
  phaseFixed: { width: 118 },
  phaseHead: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  mono10: { fontSize: 10 },
  members: { flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 18 },
  bars: { flexDirection: 'row', gap: 2 },
  bar: { flex: 1, height: 2, borderRadius: 1 },
  progress: { fontSize: 10.5 },
  tile: { borderRadius: 11, paddingTop: 9, paddingHorizontal: 9, paddingBottom: 8, gap: 6, overflow: 'hidden' },
  tileHead: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 20 },
  tileTitle: { fontSize: 12, lineHeight: 15, height: 30 },
  inset: { height: 68, borderRadius: 7, paddingVertical: 6, paddingHorizontal: 7, overflow: 'hidden' },
  diffWrap: { marginHorizontal: -7, marginTop: -2 },
  diffRow: { flexDirection: 'row' },
  mini: { fontSize: 9.5, lineHeight: 13 },
  read: { gap: 5 },
  readBar: { height: 4, borderRadius: 2, overflow: 'hidden' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  textScreen: { gap: 3 },
  activity: { fontSize: 10, lineHeight: 13 },
  foot: { fontSize: 10, lineHeight: 12 },
  link: { minHeight: 13, justifyContent: 'center' },
  linkText: { fontSize: 12 },
});
