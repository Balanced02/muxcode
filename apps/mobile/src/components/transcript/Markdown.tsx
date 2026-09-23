// Assistant text, rendered from the block list `@mobile/session/markdown` produces (DESIGN §6.1).
//
// Headings stay small (the design's rule: a transcript heading is 14/600, not a page title), code spans wear a `surface-2`
// pill, and a fenced block gets the diff card's chrome without the +/− gutter. A code block scrolls sideways rather than
// wrapping, because a wrapped shell command is a different command to read.

import { memo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import type { InlineSpan, MarkdownBlock } from '../../session/markdown';
import { useTheme } from '../../theme/ThemeProvider';
import type { Theme } from '../../theme/theme';
import { Text } from '../Text';

const HEADING_SIZE: Readonly<Record<number, number>> = { 1: 16, 2: 15, 3: 14, 4: 13.5, 5: 13.5, 6: 13.5 };

export const Markdown = memo(function Markdown({ blocks }: { blocks: readonly MarkdownBlock[] }) {
  const theme = useTheme();
  return (
    <View style={styles.stack}>
      {blocks.map((block, i) => (
        <Block key={i} block={block} theme={theme} />
      ))}
    </View>
  );
});

function Block({ block, theme }: { block: MarkdownBlock; theme: Theme }) {
  switch (block.kind) {
    case 'heading':
      return (
        <Text
          variant="transcript"
          tone="text"
          style={{ fontFamily: theme.fonts.sans.semibold, fontSize: HEADING_SIZE[block.level] ?? 13.5, lineHeight: (HEADING_SIZE[block.level] ?? 13.5) * 1.35 }}
        >
          <Spans spans={block.spans} theme={theme} />
        </Text>
      );
    case 'paragraph':
      return (
        <Text variant="transcript">
          <Spans spans={block.spans} theme={theme} />
        </Text>
      );
    case 'bullet':
      return (
        <View style={[styles.bullet, { paddingLeft: block.depth * 14 }]}>
          <Text variant="transcript" tone="text3" style={styles.marker}>
            {block.marker}
          </Text>
          <Text variant="transcript" style={styles.bulletBody}>
            <Spans spans={block.spans} theme={theme} />
          </Text>
        </View>
      );
    case 'quote':
      return (
        <View style={[styles.quote, { borderLeftColor: theme.colours.border }]}>
          <Text variant="transcript" tone="text2">
            <Spans spans={block.spans} theme={theme} />
          </Text>
        </View>
      );
    case 'code':
      return <CodeBlock block={block} theme={theme} />;
    case 'table':
      return <TableBlock block={block} theme={theme} />;
    case 'rule':
      return <View style={[styles.rule, { backgroundColor: theme.colours.borderSoft }]} />;
  }
}

function CodeBlock({ block, theme }: { block: Extract<MarkdownBlock, { kind: 'code' }>; theme: Theme }) {
  return (
    <View style={[styles.code, { backgroundColor: theme.colours.inset, borderColor: theme.colours.borderSoft, borderRadius: theme.radii.input }]}>
      {block.language ? (
        <Text variant="meta" style={styles.language}>
          {block.language}
        </Text>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.codeScroll}>
        <Text variant="mono" selectable>
          {block.text}
        </Text>
      </ScrollView>
    </View>
  );
}

/**
 * A table, laid out as a grid that FITS the screen rather than one that scrolls.
 *
 * This is the opposite choice from the code block above, on purpose. A wrapped shell command is a different command, so code
 * scrolls sideways; a table's meaning is the pairing of a cell with its column heading, and a column pushed off the right edge
 * loses exactly that — you would be scrolling to find out what the number you are looking at means. So the columns share the
 * width and long cells wrap. Assistant tables are typically two to four short columns, which this fits comfortably; a genuinely
 * wide one gets narrow and tall, which is readable, where a horizontally scrolled one would not be.
 */
function TableBlock({ block, theme }: { block: Extract<MarkdownBlock, { kind: 'table' }>; theme: Theme }) {
  return (
    <View style={[styles.table, { borderColor: theme.colours.borderSoft, borderRadius: theme.radii.input }]}>
      <View style={[styles.tableRow, { borderBottomColor: theme.colours.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
        {block.header.map((cell, c) => (
          <View key={c} style={styles.tableCell}>
            <Text
              variant="transcript"
              tone="text"
              style={{ fontFamily: theme.fonts.sans.semibold, textAlign: block.align[c] ?? 'left' }}
            >
              <Spans spans={cell} theme={theme} />
            </Text>
          </View>
        ))}
      </View>
      {block.rows.map((row, r) => (
        <View
          key={r}
          style={[styles.tableRow, r > 0 ? { borderTopColor: theme.colours.borderSoft, borderTopWidth: StyleSheet.hairlineWidth } : null]}
        >
          {row.map((cell, c) => (
            <View key={c} style={styles.tableCell}>
              <Text variant="transcript" style={{ textAlign: block.align[c] ?? 'left' }}>
                <Spans spans={cell} theme={theme} />
              </Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

function Spans({ spans, theme }: { spans: readonly InlineSpan[]; theme: Theme }) {
  return (
    <>
      {spans.map((span, i) => {
        switch (span.kind) {
          case 'code':
            // No pill background: React Native draws a nested Text's background as a rectangle per line box, which on a wrap
            // looks like a highlighter stripe. Mono plus the brighter tone is how the design's code span reads on a phone.
            return (
              <Text key={i} variant="mono" tone="text" style={{ fontFamily: theme.fonts.mono.medium }}>
                {span.text}
              </Text>
            );
          case 'strong':
            return (
              <Text key={i} variant="transcript" tone="text" style={{ fontFamily: theme.fonts.sans.semibold }}>
                {span.text}
              </Text>
            );
          case 'emphasis':
            return (
              <Text key={i} variant="transcript" style={styles.italic}>
                {span.text}
              </Text>
            );
          case 'link':
            // Rendered, never opened: phase 4 may not act on a transcript, and a tap that left the app for a URL Claude chose
            // is exactly the action docs/REMOTE.md §1.4 keeps off a phone.
            return (
              <Text key={i} variant="transcript" style={{ color: theme.colours.blue }}>
                {span.text}
              </Text>
            );
          default:
            return (
              <Text key={i} variant="transcript">
                {span.text}
              </Text>
            );
        }
      })}
    </>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 8 },
  bullet: { flexDirection: 'row', gap: 8 },
  marker: { minWidth: 14 },
  bulletBody: { flex: 1, minWidth: 0 },
  quote: { borderLeftWidth: 2, paddingLeft: 10 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  code: { borderWidth: StyleSheet.hairlineWidth, paddingVertical: 8 },
  language: { paddingHorizontal: 10, paddingBottom: 4 },
  codeScroll: { paddingHorizontal: 10 },
  table: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  tableRow: { flexDirection: 'row' },
  // `minWidth: 0` matters: without it a long unbroken cell makes the row wider than the screen instead of wrapping.
  tableCell: { flex: 1, minWidth: 0, paddingHorizontal: 8, paddingVertical: 6 },
  italic: { fontStyle: 'italic' },
});
