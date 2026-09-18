// The tab bar. Sessions, which is what the app is for; Approvals, which is what a notification opens; and Settings, where the
// paired Mac lives. Approvals sits between them because that is the order of urgency, not the order they were built in
// (docs/REMOTE.md §7: "the Approvals inbox — every `pendingPermissions` from every live session in one list").
//
// The bar is the one piece of chrome that earns glass: it floats over a scrolling list of sessions, and on iOS 26 the list
// really does refract under it. `Glass` decides at runtime which of the three renderings that becomes; the transcript below it
// stays on a flat `bg`, because legibility wins.

import { Tabs } from 'expo-router/js-tabs';
import MessagesSquare from 'lucide-react-native/icons/messages-square';
import Settings from 'lucide-react-native/icons/settings';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import { StyleSheet } from 'react-native';

import { Glass } from '../../src/components';
import { useTheme } from '../../src/theme';

const ICON_SIZE = 22;

export default function TabsLayout() {
  const theme = useTheme();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.colours.primary,
        tabBarInactiveTintColor: theme.colours.text3,
        tabBarLabelStyle: {
          fontFamily: theme.fonts.sans.medium,
          fontSize: 10.5,
        },
        // Transparent, absolute and hairline-bordered: the background is the Glass below, and `position: absolute` is what
        // lets the list scroll underneath it rather than stopping at it.
        tabBarStyle: {
          position: 'absolute',
          backgroundColor: 'transparent',
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: theme.colours.border,
          elevation: 0,
        },
        tabBarBackground: () => <Glass intensity="regular" style={StyleSheet.absoluteFill} />,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Sessions',
          tabBarIcon: ({ color }) => <MessagesSquare color={color} size={ICON_SIZE} strokeWidth={1.75} />,
        }}
      />
      <Tabs.Screen
        name="approvals"
        options={{
          title: 'Approvals',
          tabBarIcon: ({ color }) => <ShieldCheck color={color} size={ICON_SIZE} strokeWidth={1.75} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color }) => <Settings color={color} size={ICON_SIZE} strokeWidth={1.75} />,
        }}
      />
    </Tabs>
  );
}
