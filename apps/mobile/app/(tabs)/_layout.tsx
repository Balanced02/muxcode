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
//
// On a tablet (the regular window class, src/layout) the same three tabs stand in a rail down the left edge instead
// (src/layout/SideRail.tsx, DESIGN §6.17 "On a tablet"). It is the navigator's own tab bar slot, so nothing else changes: the same
// routes, the same `tabPress`, the same glyphs and the same pill. The window is re-read on every resize, so an iPad dragged into
// Split View beside another app gets the bottom bar back the moment it is phone-narrow.

import { Tabs, type BottomTabBarProps } from 'expo-router/js-tabs';
import Inbox from 'lucide-react-native/icons/inbox';
import PanelTop from 'lucide-react-native/icons/panel-top';
import Settings from 'lucide-react-native/icons/settings';
import { StyleSheet, View } from 'react-native';

import { Glass, Text } from '../../src/components';
import { useDeckCount } from '../../src/inbox/useDeck';
import { SideRail, useWindowClass } from '../../src/layout';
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

/** The rail, in the navigator's tab bar slot. Module scope, so the navigator is not handed a new component on every render. */
const renderRail = (props: BottomTabBarProps) => <SideRail {...props} />;

function TabBar() {
  const theme = useTheme();
  const { regular } = useWindowClass();
  const catalogue = useCatalogue();
  // Only the count: the deck itself is rebuilt by the Inbox screen. The clock is only for a settling card's few seconds.
  const now = useNow(10_000);
  const waiting = useDeckCount(catalogue, now);

  return (
    <Tabs
      {...(regular ? { tabBar: renderRail } : {})}
      screenOptions={{
        headerShown: false,
        // Beside the screens on a tablet, so the screens lay out in a row with it and its height is reported as 0.
        tabBarPosition: regular ? 'left' : 'bottom',
        // The chosen tab is the page's own white; the other two are the same grey the meta lines wear.
        tabBarActiveTintColor: theme.colours.text,
        tabBarInactiveTintColor: theme.colours.text3,
        tabBarLabelStyle: {
          fontFamily: theme.type.tabLabel.fontFamily,
          fontSize: theme.type.tabLabel.fontSize,
        },
        // Transparent, absolute and hairline-bordered: the background is the Glass below, and `position: absolute` is what
        // lets the list scroll underneath it rather than stopping at it. The rail draws its own surface and sits in the row.
        ...(regular
          ? {}
          : {
              tabBarStyle: {
                position: 'absolute',
                backgroundColor: 'transparent',
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: theme.colours.borderSoft,
                elevation: 0,
              },
              tabBarBackground: () => <Glass intensity="regular" style={StyleSheet.absoluteFill} />,
            }),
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
