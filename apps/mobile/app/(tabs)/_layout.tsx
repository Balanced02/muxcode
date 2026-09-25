// The tab bar. Sessions, which is what the app is for; Inbox, which is what needs the owner, one decision at a time; and Settings,
// where the paired Mac lives. Inbox sits between them because that is the order of urgency, not the order they were built in
// (docs/REMOTE.md §7: the Inbox deck grew out of the Approvals list, which survives as its queue sheet).
//
// The bar is the one piece of chrome that earns glass: it floats over a scrolling list of sessions, and on iOS 26 the list
// really does refract under it. `Glass` decides at runtime which of the three renderings that becomes; the transcript below it
// stays on a flat `bg`, because legibility wins.
//
// The canvas draws it at 18 pt icons over a 10.5/500 word, the chosen tab in #F3F3F2 and the rest in #6B6E74 — colour carries
// the selection, never weight — and it hangs a terracotta pill off the Inbox icon with the number of sessions that need the owner.
//
// That number is the deck's own count (`useDeckCount`, src/inbox/deck.ts `buildDeck`), the same one beside the Inbox's title, so
// the badge and the screen can never disagree. It needs the store, which is why the bar is wrapped in `LiveRemote` — the same
// module singleton each screen mounts (src/session/live.tsx), so this adds a subscriber rather than a second connection.

import { Tabs } from 'expo-router/js-tabs';
import Inbox from 'lucide-react-native/icons/inbox';
import PanelTop from 'lucide-react-native/icons/panel-top';
import Settings from 'lucide-react-native/icons/settings';
import { StyleSheet, View } from 'react-native';

import { Glass, Text } from '../../src/components';
import { useDeckCount } from '../../src/inbox/useDeck';
import { LiveRemote } from '../../src/session/live';
import { useCatalogue } from '../../src/session/remote';
import { useNow } from '../../src/session/useNow';
import { useTheme } from '../../src/theme';

/** The canvas's 18 pt glyph. Its 1.4 px stroke is 1.9 in lucide's 24-unit viewBox once it is drawn at 18. */
const ICON_SIZE = 18;
const STROKE = 1.9;

/** Two digits fit the pill; a third would stretch it past the glyph it is sitting on. */
const BADGE_CAP = 99;

export default function TabsLayout() {
  return (
    <LiveRemote>
      <TabBar />
    </LiveRemote>
  );
}

function TabBar() {
  const theme = useTheme();
  const catalogue = useCatalogue();
  // Only the count: the deck itself is rebuilt by the Inbox screen. The clock is only for a settling card's few seconds.
  const now = useNow(10_000);
  const waiting = useDeckCount(catalogue, now);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        // The chosen tab is the page's own white; the other two are the same grey the meta lines wear.
        tabBarActiveTintColor: theme.colours.text,
        tabBarInactiveTintColor: theme.colours.text3,
        tabBarLabelStyle: {
          fontFamily: theme.type.tabLabel.fontFamily,
          fontSize: theme.type.tabLabel.fontSize,
        },
        // Transparent, absolute and hairline-bordered: the background is the Glass below, and `position: absolute` is what
        // lets the list scroll underneath it rather than stopping at it.
        tabBarStyle: {
          position: 'absolute',
          backgroundColor: 'transparent',
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: theme.colours.borderSoft,
          elevation: 0,
        },
        tabBarBackground: () => <Glass intensity="regular" style={StyleSheet.absoluteFill} />,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Sessions',
          tabBarIcon: ({ color }) => <PanelTop color={color} size={ICON_SIZE} strokeWidth={STROKE} />,
        }}
      />
      <Tabs.Screen
        name="inbox"
        options={{
          title: 'Inbox',
          // The count is said out loud here rather than left to a pill a screen reader would read as a bare number.
          tabBarAccessibilityLabel: waiting > 0 ? `Inbox, ${waiting} need you` : 'Inbox',
          tabBarIcon: ({ color }) => (
            <View>
              <Inbox color={color} size={ICON_SIZE} strokeWidth={STROKE} />
              {waiting > 0 ? <WaitingBadge count={waiting} /> : null}
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color }) => <Settings color={color} size={ICON_SIZE} strokeWidth={STROKE} />,
        }}
      />
    </Tabs>
  );
}

/** The terracotta pill on the Inbox glyph: 14 pt tall, a full round, and wider than it is tall once the count is two digits. */
function WaitingBadge({ count }: { count: number }) {
  const theme = useTheme();
  return (
    <View
      // Already announced by the tab's own label, so the pill itself says nothing twice.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.badge, { backgroundColor: theme.colours.primary, borderRadius: theme.radii.pill }]}
    >
      <Text variant="tabBadge">{count > BADGE_CAP ? `${BADGE_CAP}+` : count}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: -4,
    right: -8,
    minWidth: 14,
    height: 14,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
