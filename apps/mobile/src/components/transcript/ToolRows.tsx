// The tool summary card, the diff card, the Bash output block and the task checklist (DESIGN §4, §6.1).
//
// Every word in these rows comes from `@shared/transcript/tools` — `toolVerb`, `toolTarget`, `toolMeta`, `bashOutput`,
// `toolErrorLine` — which is the renderer's own wording (docs/REMOTE.md §7). Nothing here decides what a tool *is*; it decides
// only how the row looks on a 390 pt screen.

import { memo, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { ChatItem } from '@shared/chat';
import { parseUnifiedPatch, type DiffRow } from '@shared/diff';
import type { TaskItem } from '@shared/models';
import { tasksFromItems } from '@shared/transcript/tasks';
import {
  AGENT_TOOLS,
  EDIT_TOOLS,
  bashOutput,
  editHunks,
  hunksToPatch,
  toolErrorLine,
  toolMeta,
  toolTarget,
  toolVerb,
  type ToolItem,
} from '@shared/transcript/tools';

import { useTheme } from '../../theme/ThemeProvider';
import type { Theme } from '../../theme/theme';
import { Card } from '../Card';
import { Text } from '../Text';
import { BlobImage } from './BlobImage';
import { useTranscriptContext } from './context';
import { Ban, Check, CircleX, toolIcon } from './icons';

/** Diff and output blocks collapse past this many lines, with a tap to show the rest (DESIGN §6.1). */
const DIFF_PREVIEW_LINES = 12;
const BASH_PREVIEW_LINES = 12;

// ---- the tool summary card ------------------------------------------------------------------------------------------

export interface ToolCardProps {
  tools: readonly ToolItem[];
  /** Subagent items under `tools[i]`, aligned by index (apps/mobile/src/session/rows.ts). */
  nested: readonly (readonly ChatItem[])[];
}

export const ToolCard = memo(function ToolCard({ tools, nested }: ToolCardProps) {
  const theme = useTheme();
  return (
    <Card fill="toolCard" border="borderSoft" radius={theme.radii.input} style={styles.card}>
      {tools.map((tool, i) => (
        <ToolRow key={tool.id} tool={tool} nested={nested[i] ?? EMPTY} depth={0} />
      ))}
    </Card>
  );
});

const EMPTY: readonly ChatItem[] = Object.freeze([]);

function ToolRow({ tool, nested, depth }: { tool: ToolItem; nested: readonly ChatItem[]; depth: number }) {
  const theme = useTheme();
  const { cwd } = useTranscriptContext();
  const nestedTools = useMemo(() => nested.filter((c): c is ToolItem => c.kind === 'tool_use'), [nested]);
  const meta = toolMeta(tool, { childCount: nestedTools.length });
  const target = toolTarget(tool, cwd);
  const errorLine = toolErrorLine(tool);
  const expandable = nestedTools.length > 0;
  // A subagent opens while it runs, so its progress is visible; everything else starts closed, as on the Mac.
  const [open, setOpen] = useState(AGENT_TOOLS.has(tool.name) && tool.status === 'running');

  const row = (
    <View style={[styles.row, { paddingLeft: depth * 12 }]}>
      <StatusIcon tool={tool} theme={theme} />
      <Text variant="ui" style={[styles.verb, { fontSize: 11.5, color: theme.colours.text2 }]} numberOfLines={1}>
        {toolVerb(tool)}
      </Text>
      <Text variant="mono" tone="text3" style={styles.target} numberOfLines={1} ellipsizeMode="middle">
        {target}
      </Text>
      <ToolMetaText tool={tool} meta={meta} theme={theme} />
    </View>
  );

  return (
    <View>
      {expandable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${toolVerb(tool)} ${target}`}
          onPress={() => setOpen((v) => !v)}
          android_ripple={{ color: theme.colours.surface2 }}
        >
          {row}
        </Pressable>
      ) : (
        row
      )}
      {errorLine ? (
        <Text variant="meta" tone={tool.status === 'denied' ? 'warningText' : 'errorText'} style={[styles.errorLine, { paddingLeft: depth * 12 }]} numberOfLines={2}>
          {errorLine}
        </Text>
      ) : null}
      {open && nestedTools.length > 0
        ? nestedTools.map((child) => <ToolRow key={child.id} tool={child} nested={EMPTY} depth={depth + 1} />)
        : null}
    </View>
  );
}

function StatusIcon({ tool, theme }: { tool: ToolItem; theme: Theme }) {
  if (tool.status === 'running') {
    return <View style={[styles.spinner, { borderColor: theme.colours.text4, borderTopColor: theme.colours.primary }]} accessibilityLabel="Running" />;
  }
  if (tool.status === 'error') return <CircleX size={12} strokeWidth={2.2} color={theme.colours.error} />;
  if (tool.status === 'denied') return <Ban size={12} strokeWidth={2.2} color={theme.colours.warning} />;
  if (EDIT_TOOLS.has(tool.name)) return <Check size={12} strokeWidth={2.4} color={theme.colours.success} />;
  const Icon = toolIcon(tool.name);
  return <Icon size={12} strokeWidth={2} color={theme.colours.text3} />;
}

function ToolMetaText({ tool, meta, theme }: { tool: ToolItem; meta: ReturnType<typeof toolMeta>; theme: Theme }) {
  if (meta.additions !== undefined) {
    return (
      <View style={styles.stats}>
        {meta.additions > 0 || !meta.deletions ? (
          <Text variant="mono" style={{ color: theme.colours.success, fontSize: 10.5 }}>{`+${meta.additions}`}</Text>
        ) : null}
        {meta.deletions ? <Text variant="mono" style={{ color: theme.colours.error, fontSize: 10.5 }}>{`−${meta.deletions}`}</Text> : null}
      </View>
    );
  }
  if (meta.text === undefined) return null;
  const tone = tool.status === 'error' ? theme.colours.error : tool.status === 'denied' ? theme.colours.warning : theme.colours.text4;
  return (
    <Text variant="mono" style={[styles.meta, { color: tone }]} numberOfLines={1}>
      {meta.text}
    </Text>
  );
}

// ---- the diff card --------------------------------------------------------------------------------------------------

export const DiffCard = memo(function DiffCard({ tool }: { tool: ToolItem }) {
  const theme = useTheme();
  const { cwd } = useTranscriptContext();
  const [open, setOpen] = useState(false);
  // The CLI's own `structuredPatch` when the result carries one, which is the common case; otherwise the dependency-free
  // whole-block fallback, because the npm `diff` package is a renderer dependency packages/shared may not have. A structured
  // result the Mac trimmed for the wire (docs/REMOTE.md §2.4 step 4) is exactly when the fallback shows.
  const parsed = useMemo(() => parseUnifiedPatch(hunksToPatch(editHunks(tool))), [tool]);
  const rows = open ? parsed.rows : parsed.rows.slice(0, DIFF_PREVIEW_LINES);
  const hidden = parsed.rows.length - rows.length;

  return (
    <Card fill="terminal" border="borderSoft" radius={theme.radii.input}>
      <View style={[styles.diffHeader, { borderBottomColor: theme.colours.borderSoft }]}>
        <Text variant="mono" tone="text2" style={styles.diffPath} numberOfLines={1} ellipsizeMode="middle">
          {toolTarget(tool, cwd)}
        </Text>
        <Text variant="mono" style={{ color: theme.colours.success, fontSize: 10.5 }}>{`+${parsed.additions}`}</Text>
        <Text variant="mono" style={{ color: theme.colours.error, fontSize: 10.5 }}>{`−${parsed.deletions}`}</Text>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.diffScroll}>
        <View>
          {rows.map((row, i) => (
            <DiffLine key={i} row={row} theme={theme} />
          ))}
        </View>
      </ScrollView>
      {hidden > 0 ? (
        <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={[styles.more, { borderTopColor: theme.colours.borderSoft }]}>
          <Text variant="meta" tone="text2">{`Show ${hidden} more ${hidden === 1 ? 'line' : 'lines'}`}</Text>
        </Pressable>
      ) : null}
    </Card>
  );
});

function DiffLine({ row, theme }: { row: DiffRow; theme: Theme }) {
  const background =
    row.kind === 'add' ? theme.colours.diffAdd : row.kind === 'del' ? theme.colours.diffDel : 'transparent';
  const colour =
    row.kind === 'add' ? theme.colours.diffAddText
    : row.kind === 'del' ? theme.colours.diffDelText
    : row.kind === 'hunk' ? theme.colours.text4
    : theme.colours.diffContext;
  const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : row.kind === 'context' ? ' ' : '';
  return (
    <View style={[styles.diffRow, { backgroundColor: background }]}>
      <Text variant="mono" style={{ color: colour, fontSize: 10.5 }}>
        {`${sign}${row.text}`}
      </Text>
    </View>
  );
}

// ---- Bash output ----------------------------------------------------------------------------------------------------

export const BashBlock = memo(function BashBlock({ tool }: { tool: ToolItem }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const output = bashOutput(tool);
  const lines = useMemo(() => output.text.split('\n'), [output.text]);
  const shown = open ? lines : lines.slice(0, BASH_PREVIEW_LINES);
  const hidden = lines.length - shown.length;
  return (
    <Card fill="terminal" border="borderSoft" radius={theme.radii.input}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.bashScroll}>
        <Text variant="mono" tone={output.stderr ? 'errorText' : 'text2'} selectable style={{ fontSize: 10.5 }}>
          {shown.join('\n')}
        </Text>
      </ScrollView>
      {hidden > 0 ? (
        <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={[styles.more, { borderTopColor: theme.colours.borderSoft }]}>
          <Text variant="meta" tone="text2">{`Show ${hidden} more ${hidden === 1 ? 'line' : 'lines'}`}</Text>
        </Pressable>
      ) : null}
    </Card>
  );
});

// ---- screenshots ----------------------------------------------------------------------------------------------------

export const ToolImages = memo(function ToolImages({ tool }: { tool: ToolItem }) {
  const images = tool.result?.images ?? [];
  return (
    <View style={styles.images}>
      {images.map((image, i) => (
        <BlobImage
          key={`${image.src}:${i}`}
          src={image.src}
          mediaType={image.mediaType}
          label={`${toolVerb(tool)} screenshot ${i + 1} of ${images.length}`}
        />
      ))}
    </View>
  );
});

// ---- the task checklist ---------------------------------------------------------------------------------------------

const TASK_MARK: Readonly<Record<TaskItem['status'], string>> = { pending: '○', in_progress: '◐', completed: '●' };

export const TaskChecklist = memo(function TaskChecklist({ tool }: { tool: ToolItem }) {
  const theme = useTheme();
  const tasks = useMemo(() => tasksFromItems([tool]), [tool]);
  if (tasks.length === 0) return null;
  const done = tasks.filter((t) => t.status === 'completed').length;
  return (
    <Card fill="toolCard" border="borderSoft" radius={theme.radii.input} style={styles.card}>
      <View style={styles.row}>
        <Text variant="ui" style={{ fontSize: 11.5, color: theme.colours.text2 }}>
          Tasks
        </Text>
        <Text variant="mono" tone="text4" style={styles.meta}>{`${done}/${tasks.length}`}</Text>
      </View>
      {tasks.map((task) => (
        <View key={task.id} style={styles.task}>
          <Text
            variant="mono"
            style={{ color: task.status === 'completed' ? theme.colours.success : task.status === 'in_progress' ? theme.colours.primary : theme.colours.text4 }}
          >
            {TASK_MARK[task.status]}
          </Text>
          <Text
            variant="secondary"
            tone={task.status === 'completed' ? 'text3' : 'text2'}
            style={[styles.taskText, task.status === 'completed' && styles.struck]}
          >
            {task.status === 'in_progress' ? (task.activeForm ?? task.content) : task.content}
          </Text>
        </View>
      ))}
    </Card>
  );
});

const styles = StyleSheet.create({
  card: { paddingVertical: 6, paddingHorizontal: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 22 },
  verb: { flexShrink: 0 },
  target: { flex: 1, minWidth: 0 },
  meta: { flexShrink: 0, fontSize: 10.5, marginLeft: 'auto' },
  stats: { flexDirection: 'row', gap: 6, flexShrink: 0 },
  errorLine: { paddingLeft: 20, paddingBottom: 4 },
  spinner: { width: 11, height: 11, borderRadius: 6, borderWidth: 1.5 },
  diffHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  diffPath: { flex: 1, minWidth: 0 },
  diffScroll: { paddingVertical: 4, minWidth: '100%' },
  diffRow: { paddingHorizontal: 10, minWidth: '100%' },
  bashScroll: { padding: 10 },
  more: { paddingVertical: 8, alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth },
  images: { gap: 8 },
  task: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  taskText: { flex: 1, minWidth: 0 },
  struck: { textDecorationLine: 'line-through' },
});
