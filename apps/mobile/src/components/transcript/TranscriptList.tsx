// The transcript, on FlashList (docs/REMOTE.md phase 4: "a long transcript scrolls without jank").
//
// Three things do the work, and all three are choices rather than defaults:
//
//   - **`getItemType`.** FlashList recycles a cell only for the same type, so telling a paragraph from a tool card from a diff
//     stops it re-measuring a cell whose layout has nothing in common with the one it is reusing.
//   - **Row identity.** `buildRows` keeps a row object across rebuilds when the items behind it are unchanged, and every row
//     component is `memo`. A streaming flush therefore re-renders one row — the one whose text grew — rather than the list.
//   - **`maintainVisibleContentPosition`.** A reply that grows at the bottom keeps the reader where they were, and follows the
//     tail only when they are already at it. Without it, an owner reading the middle of a long turn is dragged down every
//     125 ms.

import { FlashList } from '@shopify/flash-list';
import { useCallback, type ReactElement } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';

import { rowType, type TranscriptRow } from '../../session/rows';
import { useTheme } from '../../theme/ThemeProvider';
import { TranscriptRowView } from './Rows';

export interface TranscriptListProps {
  rows: readonly TranscriptRow[];
  header?: ReactElement;
  /** Space under the last row, so the tab bar or a banner does not sit on the transcript. */
  bottomInset?: number;
  onRefresh?: () => void;
  refreshing?: boolean;
}

/** How near the bottom the reader must be for a growing reply to keep scrolling itself (points). */
const FOLLOW_THRESHOLD = 120;

export function TranscriptList({ rows, header, bottomInset = 0, onRefresh, refreshing = false }: TranscriptListProps) {
  const theme = useTheme();
  const renderItem = useCallback(({ item }: { item: TranscriptRow }) => <TranscriptRowView row={item} />, []);
  const keyExtractor = useCallback((item: TranscriptRow) => item.key, []);
  const getItemType = useCallback((item: TranscriptRow) => rowType(item), []);

  return (
    <FlashList
      data={rows as TranscriptRow[]}
      renderItem={renderItem}
      keyExtractor={keyExtractor}
      getItemType={getItemType}
      ListHeaderComponent={header}
      ItemSeparatorComponent={Gap}
      contentContainerStyle={{ paddingHorizontal: theme.space['2xl'], paddingTop: theme.space.xl, paddingBottom: bottomInset + theme.space['3xl'] }}
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: FOLLOW_THRESHOLD, startRenderingFromBottom: true }}
      // A transcript is read from the newest end, and 500 pt of pre-render either side is about a screen and a half: enough
      // that a flick does not reach unrendered cells, small enough that a scroll never mounts a screenshot nobody will see.
      drawDistance={500}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        onRefresh
          ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.colours.text3} colors={[theme.colours.primary]} />
          : undefined
      }
    />
  );
}

/** The design's 10 px between parts of a turn; turns themselves are separated by their own leading mark. */
function Gap() {
  return <View style={styles.gap} />;
}

const styles = StyleSheet.create({
  gap: { height: 10 },
});
