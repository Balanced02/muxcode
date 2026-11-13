// The transcript, on FlashList (docs/REMOTE.md phase 4: "a long transcript scrolls without jank").
//
// Four things do the work, and all four are choices rather than defaults:
//
//   - **`getItemType`.** FlashList recycles a cell only for the same type, so telling a paragraph from a tool card from a diff
//     stops it re-measuring a cell whose layout has nothing in common with the one it is reusing.
//   - **Row identity.** `buildRows` keeps a row object across rebuilds when the items behind it are unchanged, and every row
//     component is `memo`. A streaming flush therefore re-renders one row — the one whose text grew — rather than the list.
//   - **`maintainVisibleContentPosition`.** A reply that grows at the bottom keeps the reader where they were, and follows the
//     tail only when they are already at it. Without it, an owner reading the middle of a long turn is dragged down every
//     125 ms.
//   - **"Jump to latest".** The other half of that bargain: once the list has stopped following the tail, the reader needs a way
//     back to it that is not a flick through a streaming reply. The pill appears only while the tail is off screen, and it is
//     the same `FOLLOW_THRESHOLD` that decides both — so the pill is showing exactly when auto-follow is off.
//
// The rhythm of the column is the design's, and it is one interval: the canvas sets 18 points between every row of the
// transcript — the bubble and the reply under it, the reply and the tool row it ran, the tool row and its diff — and 18 again
// at the top of the list. There is no leading avatar or mark: a user turn is a filled bubble and an assistant turn is bare
// text, and that contrast is what separates them (Rows.tsx), so the air does not have to say it a second time.

import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { useCallback, useRef, useState, type ReactElement } from 'react';
import { Pressable, RefreshControl, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

import ChevronDown from 'lucide-react-native/icons/chevron-down';

import { rowType, type TranscriptRow } from '../../session/rows';
import { useTheme } from '../../theme/ThemeProvider';
import { Text } from '../Text';
import { TranscriptRowView } from './Rows';

export interface TranscriptListProps {
  rows: readonly TranscriptRow[];
  header?: ReactElement;
  /** Space under the last row, so the tab bar or a banner does not sit on the transcript. */
  bottomInset?: number;
  onRefresh?: () => void;
  refreshing?: boolean;
  /**
   * The column's side padding: the card gutter on a phone, and on a wide pane whatever holds the rows to the desktop's readable
   * measure (src/layout `readableGutter`, DESIGN §5 "max text width ~760"). Padding rather than a narrower list, so the list still
   * scrolls from anywhere across the pane.
   */
  gutter?: number;
}

/** How near the bottom the reader must be for a growing reply to keep scrolling itself (points). */
const FOLLOW_THRESHOLD = 120;

/** Between any two rows, and above the first. The canvas's 18 points of air (design.html, the transcript frame's `gap:18px`). */
const ROW_GAP = 18;

export function TranscriptList({ rows, header, bottomInset = 0, onRefresh, refreshing = false, gutter }: TranscriptListProps) {
  const theme = useTheme();
  const listRef = useRef<FlashListRef<TranscriptRow>>(null);
  const [tailOffScreen, setTailOffScreen] = useState(false);
  const renderItem = useCallback(({ item }: { item: TranscriptRow }) => <TranscriptRowView row={item} />, []);
  const keyExtractor = useCallback((item: TranscriptRow) => item.key, []);
  const getItemType = useCallback((item: TranscriptRow) => rowType(item), []);

  // Only ever flips a boolean, so a scroll costs one render per crossing of the threshold rather than one per frame.
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const fromBottom = contentSize.height - layoutMeasurement.height - contentOffset.y;
    setTailOffScreen((was) => {
      const now = fromBottom > FOLLOW_THRESHOLD;
      return now === was ? was : now;
    });
  }, []);

  return (
    <View style={styles.fill}>
      <FlashList
        ref={listRef}
        data={rows as TranscriptRow[]}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        getItemType={getItemType}
        ListHeaderComponent={header}
        ItemSeparatorComponent={Gap}
        contentContainerStyle={{
          paddingHorizontal: gutter ?? theme.layout.cardGutter,
          paddingTop: ROW_GAP,
          paddingBottom: bottomInset + theme.space['3xl'],
        }}
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: FOLLOW_THRESHOLD, startRenderingFromBottom: true }}
        onScroll={onScroll}
        scrollEventThrottle={32}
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

      {tailOffScreen && rows.length > 0 ? (
        <View pointerEvents="box-none" style={styles.pillLayer}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Jump to the latest message"
            onPress={() => listRef.current?.scrollToEnd({ animated: true })}
            style={({ pressed }) => [
              styles.pill,
              {
                backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface3,
                borderColor: theme.colours.borderStrong,
                borderRadius: theme.radii.pill,
              },
            ]}
          >
            {/* 13 points of lucide box is the canvas's 9 × 4.5 chevron; the stroke is its 1.5 scaled up by the same 24/13. */}
            <ChevronDown size={13} color={theme.colours.transcript} strokeWidth={2.7} />
            <Text variant="ui" tone="transcript" style={styles.pillLabel}>
              Jump to latest
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** The air between two rows. One height, so the column keeps the canvas's single interval whatever the rows are. */
function Gap() {
  return <View style={styles.gap} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  gap: { height: ROW_GAP },
  // The canvas's pill label is 12/500 and the scale has no such role (`ui` is 13/500); the size is set here rather than a
  // 12 px medium being invented for one capsule.
  pillLabel: { fontSize: 12 },
  // `box-none` so the layer itself never eats a touch meant for the transcript under it; only the pill is hittable.
  pillLayer: { position: 'absolute', left: 0, right: 0, bottom: 12, alignItems: 'center' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 30,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
