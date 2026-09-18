// The tab bar. Sessions, which is what the app is for; Approvals, which is what a notification opens; and Settings, where the
// paired Mac lives. Approvals sits between them because that is the order of urgency, not the order they were built in
// (docs/REMOTE.md §7: "the Approvals inbox — every `pendingPermissions` from every live session in one list").
//
// The bar is the one piece of chrome that earns glass: it floats over a scrolling list of sessions, and on iOS 26 the list
// really does refract under it. `Glass` decides at runtime which of the three renderings that becomes; the transcript below it
// stays on a flat `bg`, because legibility wins.
//
// The canvas draws it at 18 pt icons over a 10.5/500 word, the chosen tab in #F3F3F2 and the rest in #6B6E74 — colour carries
// the selection, never weight — and it hangs a terracotta pill off the Approvals icon with the number of requests waiting.
//
// That number is `approvalInbox()`, the same function the inbox screen lists from, so the badge and the screen can never
// disagree: both are derived from `LiveSessionState.pendingPermissions` and neither remembers anything. It needs the store,
// which is why the bar is wrapped in `LiveRemote` — the same module singleton each screen mounts (src/session/live.tsx), so
// this adds a subscriber rather than a second connection.

import { Tabs } from 'expo-router/js-tabs';
import MessageSquare from 'lucide-react-native/icons/message-square';
import PanelTop from 'lucide-react-native/icons/panel-top';
import Settings from 'lucide-react-native/icons/settings';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { approvalInbox } from '../../src/approvals/inbox';
import { Glass, Text } from '../../src/components';
import { LiveRemote } from '../../src/session/live';
import { useCatalogue } from '../../src/session/remote';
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
  const { summaries, projects } = useCatalogue();
  // Only the count: the entries themselves are rebuilt by the inbox screen, and a bar that re-rendered on every field of every
  // request would re-render on every frame of a running session.
  const waiting = useMemo(() => approvalInbox(summaries, projects).length, [summaries, projects]);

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
        name="approvals"
        options={{
          title: 'Approvals',
          // The count is said out loud here rather than left to a pill a screen reader would read as a bare number.
          tabBarAccessibilityLabel: waiting > 0 ? `Approvals, ${waiting} waiting` : 'Approvals',
          tabBarIcon: ({ color }) => (
            <View>
              <MessageSquare color={color} size={ICON_SIZE} strokeWidth={STROKE} />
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

/** The terracotta pill on the Approvals glyph: 14 pt tall, a full round, and wider than it is tall once the count is two digits. */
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
