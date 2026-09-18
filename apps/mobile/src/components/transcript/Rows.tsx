// One transcript row (DESIGN §6.1). Every row is memoised, because the list is rebuilt on every 125 ms `items` flush of a
// streaming turn and the point of the flat row list is that only the row whose item changed re-renders
// (apps/mobile/src/session/rows.ts).
//
// The gutter is the design's: a 20 px Claude mark opens an assistant turn, a monogram opens a user turn, and everything else
// is indented to line up under them.

import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { formatClock, formatElapsed, plural } from '@shared/format';
import { formatResetTime } from '@shared/usage/format';

import { parseMarkdown } from '../../session/markdown';
import { streamingInterval, type TranscriptRow } from '../../session/rows';
import { useTheme } from '../../theme/ThemeProvider';
import type { Theme } from '../../theme/theme';
import { Card } from '../Card';
import { Text } from '../Text';
import { useTranscriptContext } from './context';
import { Hourglass, NOTE_ICON } from './icons';
import { Markdown } from './Markdown';
import { BashBlock, DiffCard, TaskChecklist, ToolCard, ToolImages } from './ToolRows';

/** The gutter that holds the Claude mark and the user monogram; everything else lines up after it. */
const GUTTER = 24;
const GAP = 10;

export const TranscriptRowView = memo(function TranscriptRowView({ row }: { row: TranscriptRow }) {
  switch (row.kind) {
    case 'earlier':
      return <EarlierRow count={row.earlier.count} messages={row.earlier.messages} />;
    case 'user':
      return <UserRow item={row.item} />;
    case 'text':
      return (
        <Body lead={row.turnStart}>
          <AssistantText text={row.item.text} streaming={row.item.streaming === true} />
        </Body>
      );
    case 'thinking':
      return (
        <Body lead={row.turnStart}>
          <ThinkingRow text={row.item.text} streaming={row.item.streaming === true} />
        </Body>
      );
    case 'tools':
      return (
        <Body lead={row.turnStart}>
          <ToolCard tools={row.tools} nested={row.children} />
        </Body>
      );
    case 'diff':
      return (
        <Body lead={row.turnStart}>
          <DiffCard tool={row.tool} />
        </Body>
      );
    case 'bash':
      return (
        <Body lead={row.turnStart}>
          <BashBlock tool={row.tool} />
        </Body>
      );
    case 'images':
      return (
        <Body lead={row.turnStart}>
          <ToolImages tool={row.tool} />
        </Body>
      );
    case 'tasks':
      return (
        <Body lead={row.turnStart}>
          <TaskChecklist tool={row.tool} />
        </Body>
      );
    case 'note':
      return (
        <Body lead={row.turnStart}>
          <NoteRow level={row.item.level} text={row.item.text} />
        </Body>
      );
    case 'switch':
      return <SwitchRow from={row.item.fromAccountId} to={row.item.toAccountId} />;
    case 'compact':
      return <DividerRow label="Context compacted" />;
    case 'limit':
      return (
        <Body lead={row.turnStart}>
          <LimitRow kind={row.item.block.kind} resetsAt={row.item.block.resetsAt} cliText={row.cliText} />
        </Body>
      );
    case 'turn':
      return <TurnFooter isError={row.item.isError} durationMs={row.item.durationMs} ts={row.item.ts} />;
  }
});

/**
 * One row of a turn: the 24 px gutter, then the body. `lead` draws the Claude mark, and only the first row of a turn has it
 * — so a turn opens with the mark exactly once and every row after it lines up under the same column.
 */
function Body({ lead, children }: { lead?: boolean; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={styles.turn}>
      <View style={styles.gutter}>{lead ? <ClaudeMark theme={theme} /> : null}</View>
      <View style={styles.turnBody}>{children}</View>
    </View>
  );
}

// ---- turns ----------------------------------------------------------------------------------------------------------

const UserRow = memo(function UserRow({ item }: { item: Extract<TranscriptRow, { kind: 'user' }>['item'] }) {
  const theme = useTheme();
  const { userInitial } = useTranscriptContext();
  const images = item.imageCount ?? 0;

  if (item.synthetic) {
    // "Continue from where you left off." — MuxCode's own prompt, not the owner's. It reads as a note, not a message.
    return (
      <Body>
        <Text variant="meta" numberOfLines={2}>
          {item.text}
        </Text>
      </Body>
    );
  }

  return (
    <View style={styles.turn}>
      <View style={[styles.mark, { backgroundColor: theme.colours.surface3, borderRadius: 7 }]}>
        <Text variant="ui" tone="text2" style={styles.markText}>
          {userInitial}
        </Text>
      </View>
      <View style={styles.turnBody}>
        {item.handoffSummary ? (
          <Card fill="toolCard" border="borderSoft" radius={theme.radii.input} style={styles.handoff}>
            <Text variant="ui">Handoff summary</Text>
            <Text variant="meta">{`Context carried over from the previous account · ${plural(item.text.split(/\s+/).filter(Boolean).length, 'word')}`}</Text>
          </Card>
        ) : (
          <Text variant="transcript" tone="text" selectable>
            {item.text}
          </Text>
        )}
        {images > 0 ? <Text variant="meta">{plural(images, 'image')}</Text> : null}
      </View>
    </View>
  );
});

/**
 * `text` while streaming, refreshed at most every `streamingInterval(text.length)` ms.
 *
 * Without it a 40 KB reply re-parses its markdown and re-lays out on every delta, which on a phone is the difference between a
 * reply that scrolls and one that stutters. The final text is always shown: the throttle only ever delays, never drops.
 */
function useStreamingText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text);
  const lastAt = useRef(0);
  useEffect(() => {
    if (!streaming) {
      setShown(text);
      return;
    }
    const wait = lastAt.current + streamingInterval(text.length) - Date.now();
    if (wait <= 0) {
      lastAt.current = Date.now();
      setShown(text);
      return;
    }
    const timer = setTimeout(() => {
      lastAt.current = Date.now();
      setShown(text);
    }, wait);
    return () => clearTimeout(timer);
  }, [text, streaming]);
  return streaming ? shown : text;
}

const AssistantText = memo(function AssistantText({ text, streaming }: { text: string; streaming: boolean }) {
  const shown = useStreamingText(text, streaming);
  const blocks = useMemo(() => parseMarkdown(shown), [shown]);
  return <Markdown blocks={blocks} />;
});

const ThinkingRow = memo(function ThinkingRow({ text, streaming }: { text: string; streaming: boolean }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} style={styles.thinkingRow}>
        <Text variant="secondary" tone="text3">{open ? 'Thinking' : streaming ? 'Thinking…' : 'Thought'}</Text>
      </Pressable>
      {open ? (
        <View style={[styles.thinkingBody, { borderLeftColor: theme.colours.border }]}>
          <Text variant="secondary" tone="text3" selectable>
            {text}
          </Text>
        </View>
      ) : null}
    </View>
  );
});

// ---- notes, dividers, limits -----------------------------------------------------------------------------------------

const NOTE_TONE = { info: 'text3', warn: 'warningText', error: 'errorText' } as const;

const NoteRow = memo(function NoteRow({ level, text }: { level: 'info' | 'warn' | 'error'; text: string }) {
  const theme = useTheme();
  const Icon = NOTE_ICON[level];
  const tone = NOTE_TONE[level];
  return (
    <View style={styles.note}>
      <Icon size={13} color={theme.colours[tone]} style={styles.noteIcon} />
      <Text variant="secondary" tone={tone} style={styles.noteText} selectable>
        {text}
      </Text>
    </View>
  );
});

function DividerRow({ label }: { label: string }) {
  const theme = useTheme();
  return (
    <View style={styles.divider}>
      <View style={[styles.rule, { backgroundColor: theme.colours.borderSoft }]} />
      <Text variant="meta">{label}</Text>
      <View style={[styles.rule, { backgroundColor: theme.colours.borderSoft }]} />
    </View>
  );
}

/** The continuation divider: the session changed account here (ARCHITECTURE segments, DESIGN §6.1). */
const SwitchRow = memo(function SwitchRow({ from, to }: { from: string; to: string }) {
  const { accountAlias } = useTranscriptContext();
  return <DividerRow label={`Continued on ${accountAlias(to)}, from ${accountAlias(from)}`} />;
});

const LIMIT_LABEL: Readonly<Record<string, string>> = {
  five_hour: 'session limit',
  seven_day: 'weekly limit',
  seven_day_opus: 'Opus limit',
  seven_day_sonnet: 'Sonnet limit',
  seven_day_overage_included: 'Fable limit',
};

const LimitRow = memo(function LimitRow({ kind, resetsAt, cliText }: { kind: string; resetsAt: number | null; cliText?: string }) {
  const theme = useTheme();
  const label = LIMIT_LABEL[kind] ?? (kind.startsWith('model:') ? `${kind.slice('model:'.length)} limit` : 'usage limit');
  // The reset is the Mac's epoch ms, shown in this phone's own zone: "3:45 PM" today, "Thu 9:00 PM" later in the week.
  const reset = resetsAt !== null && Number.isFinite(resetsAt) ? formatResetTime(resetsAt, Date.now()) : undefined;
  return (
    <Card fill="warningSoft" border="warningBorder" radius={theme.radii.input} style={styles.limit}>
      <Hourglass size={13} color={theme.colours.warning} />
      <View style={styles.limitBody}>
        <Text variant="ui" tone="warningText">{`Hit the ${label}`}</Text>
        <Text variant="meta">{reset ? `Resets ${reset}. Switch the account on your Mac to carry on now.` : 'Switch the account on your Mac to carry on now.'}</Text>
        {cliText ? (
          <Text variant="meta" tone="text4" numberOfLines={2}>
            {cliText}
          </Text>
        ) : null}
      </View>
    </Card>
  );
});

const TurnFooter = memo(function TurnFooter({ isError, durationMs, ts }: { isError: boolean; durationMs?: number; ts: number }) {
  const text = isError ? 'Stopped with an error' : durationMs !== undefined ? formatElapsed(durationMs) : 'Done';
  return (
    <Body>
      <Text variant="meta" tone={isError ? 'errorText' : 'text4'}>{`${text} · ${formatClock(ts)}`}</Text>
    </Body>
  );
});

function EarlierRow({ count, messages }: { count: number; messages: number }) {
  return (
    <View style={styles.earlier}>
      <Text variant="meta">
        {messages > 0 ? `${plural(messages, 'earlier message')} · not loaded` : `${plural(count, 'earlier item')} · not loaded`}
      </Text>
      <Text variant="meta" tone="text4">Pull down to load them.</Text>
    </View>
  );
}

/** The 20 px primary tile that opens an assistant turn (DESIGN §6.1 Claude mark). */
export function ClaudeMark({ theme }: { theme: Theme }) {
  return (
    <View style={[styles.mark, { backgroundColor: theme.colours.primarySoft, borderRadius: 7 }]}>
      <Text variant="ui" style={{ color: theme.colours.primary }}>
        ✳
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  turn: { flexDirection: 'row', gap: GAP },
  turnBody: { flex: 1, minWidth: 0, gap: 6 },
  mark: { width: GUTTER, height: GUTTER, alignItems: 'center', justifyContent: 'center' },
  markText: { fontSize: 11 },
  gutter: { width: GUTTER },
  handoff: { padding: 10, gap: 3 },
  thinkingRow: { paddingVertical: 2 },
  thinkingBody: { borderLeftWidth: 1, paddingLeft: 10, marginTop: 4, marginLeft: 2 },
  note: { flexDirection: 'row', gap: 8 },
  noteIcon: { marginTop: 2 },
  noteText: { flex: 1, minWidth: 0 },
  divider: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  limit: { flexDirection: 'row', gap: 10, padding: 10 },
  limitBody: { flex: 1, minWidth: 0, gap: 3 },
  earlier: { alignItems: 'center', gap: 2, paddingVertical: 6 },
});
