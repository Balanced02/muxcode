// The top of the Inbox deck (docs/REMOTE.md §7; the d2 sample): the title with its count and the queue button, the strip, and where
// the card on screen sits. After a decision a confirmation takes the title's place for a moment — "Allowed · Carer home layout
// pass", and the Mac has it — while the next card slides in underneath, the way the desktop advances.

import Check from 'lucide-react-native/icons/check';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import List from 'lucide-react-native/icons/list';
import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '../components/Text';
import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { StripSegment } from './deck';

export interface DeckHeaderProps {
  /** Sessions that need the owner: the pill beside the title, and the tab's badge. */
  count: number;
  strip: { segments: StripSegment[] } | { proportional: { clearedPct: number } };
  position?: { lead: string; rest: string };
  cleared: number;
  confirmation?: { verb: string; title: string; note: string };
  /**
   * The list button that opens the queue sheet. Absent on a tablet, where the queue stands beside the card (QueuePanel) and a
   * button for a list already on screen would be a second way to the same place.
   */
  onOpenQueue?(): void;
  /** The connection's own line when it is not connected; the deck is what the phone last saw. */
  status?: string;
}

export function DeckHeader({ count, strip, position, cleared, confirmation, onOpenQueue, status }: DeckHeaderProps) {
  const theme = useTheme();
  return (
    <View style={[styles.header, { paddingHorizontal: theme.layout.listGutter }]}>
      {confirmation ? (
        <View
          accessibilityLiveRegion="polite"
          accessibilityLabel={`${confirmation.verb}, ${confirmation.title}. ${confirmation.note}.`}
          style={[
            styles.confirm,
            { backgroundColor: theme.colours.successSoft, borderColor: alpha(theme.colours.success, 30), borderRadius: theme.radii.modal },
          ]}
        >
          <CircleCheck size={16} strokeWidth={2} color={theme.colours.successText} />
          <Text variant="secondary" numberOfLines={1} style={styles.grow}>
            <Text variant="secondary" tone="text" style={{ fontFamily: theme.fonts.sans.medium }}>{confirmation.verb}</Text>
            {` · ${confirmation.title}`}
          </Text>
          <Text variant="meta" numberOfLines={1}>{confirmation.note}</Text>
        </View>
      ) : (
        <View style={styles.titleRow}>
          <Text variant="pageTitle" accessibilityRole="header">Inbox</Text>
          {count > 0 ? (
            <View
              style={[styles.pill, { backgroundColor: alpha(theme.colours.primary, 18), borderColor: alpha(theme.colours.primary, 45), borderRadius: theme.radii.pill }]}
            >
              <Text variant="badge" tone="primaryText" accessibilityLabel={`${count} need you`}>{count}</Text>
            </View>
          ) : null}
          <View style={styles.grow} />
          {onOpenQueue ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Everything in the deck"
              onPress={onOpenQueue}
              style={styles.queueButton}
            >
              <List size={20} strokeWidth={2} color={theme.colours.text2} />
            </Pressable>
          ) : null}
        </View>
      )}

      <Strip strip={strip} />

      <View style={styles.line}>
        <Text variant="meta" numberOfLines={1} style={styles.grow}>
          {status ? (
            status
          ) : position ? (
            <>
              <Text variant="meta" tone="text2" style={{ fontFamily: theme.fonts.sans.medium }}>{position.lead}</Text>
              {` · ${position.rest}`}
            </>
          ) : (
            'Nothing waiting'
          )}
        </Text>
        {cleared > 0 ? (
          <View style={styles.cleared}>
            <Check size={11} strokeWidth={3} color={theme.colours.success} />
            <Text variant="meta">{`${cleared} cleared today`}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** One segment per decision and per need, 4 pt tall and 3 apart: cleared green, the one on screen amber, the rest amber outlines. */
function Strip({ strip }: { strip: DeckHeaderProps['strip'] }) {
  const theme = useTheme();
  if ('proportional' in strip) {
    return (
      <View
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(strip.proportional.clearedPct) }}
        style={[styles.bar, { backgroundColor: alpha(theme.colours.warning, 25) }]}
      >
        <View style={{ width: `${strip.proportional.clearedPct}%`, backgroundColor: theme.colours.success, borderRadius: 2 }} />
      </View>
    );
  }
  if (strip.segments.length === 0) return <View style={styles.stripEmpty} />;
  const cleared = strip.segments.filter((s) => s === 'cleared').length;
  return (
    <View
      style={styles.strip}
      accessibilityRole="progressbar"
      accessibilityLabel={`${cleared} of ${strip.segments.length} cleared`}
      accessibilityValue={{ min: 0, max: strip.segments.length, now: cleared }}
    >
      {strip.segments.map((s, i) => (
        <View
          key={i}
          style={[
            styles.segment,
            s === 'cleared'
              ? { backgroundColor: theme.colours.success }
              : s === 'current'
                ? { backgroundColor: theme.colours.warning }
                : { borderWidth: 1, borderColor: alpha(theme.colours.warning, 40) },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingTop: 6, paddingBottom: 10 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 44 },
  grow: { flex: 1, minWidth: 0 },
  pill: { minWidth: 20, height: 20, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  queueButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  confirm: { flexDirection: 'row', alignItems: 'center', gap: 9, height: 44, paddingLeft: 12, paddingRight: 14, borderWidth: StyleSheet.hairlineWidth },
  strip: { flexDirection: 'row', gap: 3, marginTop: 6 },
  stripEmpty: { height: 4, marginTop: 6 },
  segment: { flex: 1, height: 4, borderRadius: 2 },
  bar: { height: 4, borderRadius: 2, marginTop: 6, flexDirection: 'row', overflow: 'hidden' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, minHeight: 15 },
  cleared: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
