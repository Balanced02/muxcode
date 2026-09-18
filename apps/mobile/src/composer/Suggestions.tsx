// The "/" and "@" lists, above the composer.
//
// On the Mac these are a popover anchored to the caret. On a phone there is no room above the keyboard for a floating layer, so
// they are a short strip that pushes the input down — capped at five rows, because six is where a list starts to cover the last
// thing the owner read.

import FileCode from 'lucide-react-native/icons/file-code';
import { memo } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { FileEntry, SlashCommandInfo } from '@shared/models';

import { Text } from '../components';
import { useTheme } from '../theme';

/** Five rows of 40 points plus the header: about a third of a phone screen, which is as much as a suggestion list may take. */
const MAX_HEIGHT = 216;

export interface FileSuggestionsProps {
  query: string;
  results: readonly FileEntry[];
  searching: boolean;
  onPick(entry: FileEntry): void;
}

export const FileSuggestions = memo(function FileSuggestions({ query, results, searching, onPick }: FileSuggestionsProps) {
  const theme = useTheme();
  return (
    <Panel title="Files" busy={searching}>
      {results.length === 0 ? (
        <Text variant="secondary" style={styles.empty}>
          {searching ? 'Searching…' : query ? `No files match “${query}”` : 'No files here'}
        </Text>
      ) : (
        results.map((r) => (
          <Pressable
            key={r.path}
            accessibilityRole="button"
            accessibilityLabel={`Mention ${r.path}`}
            onPress={() => onPick(r)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.colours.surfaceHover }]}
          >
            <FileCode size={14} color={theme.colours.text3} />
            <Text variant="ui" numberOfLines={1} style={styles.name}>
              {r.name}
            </Text>
            <Text variant="mono" numberOfLines={1} style={styles.path}>
              {r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : ''}
            </Text>
          </Pressable>
        ))
      )}
    </Panel>
  );
});

export interface CommandSuggestionsProps {
  query: string;
  results: readonly SlashCommandInfo[];
  loading: boolean;
  /** The session has reported its command list at least once. */
  known: boolean;
  onPick(command: SlashCommandInfo): void;
}

export const CommandSuggestions = memo(function CommandSuggestions({ query, results, loading, known, onPick }: CommandSuggestionsProps) {
  const theme = useTheme();
  return (
    <Panel title="Commands" busy={loading}>
      {results.length === 0 ? (
        <Text variant="secondary" style={styles.empty}>
          {loading && !known ? 'Loading commands…' : known ? `No commands match “/${query}”` : 'Commands appear once the session has started'}
        </Text>
      ) : (
        results.map((c) => (
          <Pressable
            key={c.name}
            accessibilityRole="button"
            accessibilityLabel={`Use /${c.name}`}
            onPress={() => onPick(c)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.colours.surfaceHover }]}
          >
            <Text variant="monoStrong" numberOfLines={1}>{`/${c.name}`}</Text>
            {c.argumentHint ? (
              <Text variant="mono" numberOfLines={1} style={styles.hint}>
                {c.argumentHint}
              </Text>
            ) : null}
            {c.description ? (
              <Text variant="meta" numberOfLines={1} style={styles.path}>
                {c.description}
              </Text>
            ) : null}
          </Pressable>
        ))
      )}
    </Panel>
  );
});

function Panel({ title, busy, children }: { title: string; busy: boolean; children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <View style={[styles.panel, { backgroundColor: theme.colours.surface, borderColor: theme.colours.border, borderRadius: theme.radii.control }]}>
      <View style={styles.header}>
        <Text variant="section" style={styles.headerTitle}>
          {title}
        </Text>
        {busy ? <ActivityIndicator size="small" color={theme.colours.text3} /> : null}
      </View>
      {/* `keyboardShouldPersistTaps` is load-bearing: without it the first tap only dismisses the keyboard and the row is
          never picked, which reads as a list that ignores you. */}
      <ScrollView style={styles.scroll} keyboardShouldPersistTaps="always" nestedScrollEnabled>
        {children}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  headerTitle: { flex: 1 },
  scroll: { maxHeight: MAX_HEIGHT },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 12 },
  name: { flexShrink: 1 },
  hint: { flexShrink: 1 },
  path: { flex: 1, minWidth: 0, textAlign: 'right' },
  empty: { paddingHorizontal: 12, paddingBottom: 10 },
});
