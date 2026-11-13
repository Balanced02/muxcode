// The tab bar, on a tablet: a rail down the left edge (DESIGN §6.17 "On a tablet").
//
// A bottom bar three tabs wide across a 1,000-point screen is a phone's chrome stretched, and it takes the bottom edge from the
// one thing that wants it, the composer. So in the regular window class the same three tabs stand in a column on the left, the
// way the desktop keeps its places in a sidebar: the glyph over its word, the chosen one on `chrome-selected` in the page's own
// text colour and the rest in `text-3` — colour carries the selection, never weight, exactly as on the bar.
//
// It is the navigator's own tab bar slot (`tabBar`), not a second navigator, so a tab press is the same event either way (a
// screen that listens for `tabPress` hears it from both), the routes are the same three, and each tab's glyph — the Inbox's
// count pill included — is drawn by the `tabBarIcon` its screen already declares. The rail sits beside the screens rather than
// over them, so it is a solid `chrome` surface: glass is for chrome that content scrolls under (src/components/Glass.tsx).

import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '../components/Text';
import { useTheme } from '../theme/ThemeProvider';
import { RAIL_WIDTH } from './windowClass';

/** The glyph each tab's `tabBarIcon` is asked for. The bar's own size: the rail is the same three marks, stood upright. */
const ICON_SIZE = 18;

export function SideRail({ state, descriptors, navigation, insets }: BottomTabBarProps) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.rail,
        {
          // The rail owns the screen's left edge, so it takes the left inset; the top and bottom ones keep its first and last
          // item off the status bar and the home indicator.
          width: RAIL_WIDTH + insets.left,
          paddingLeft: insets.left,
          paddingTop: insets.top + theme.space.lg,
          paddingBottom: insets.bottom + theme.space.lg,
          backgroundColor: theme.colours.chrome,
          borderRightColor: theme.colours.borderSoft,
        },
      ]}
    >
      {state.routes.map((route, index) => {
        const descriptor = descriptors[route.key];
        if (!descriptor) return null;
        const { options } = descriptor;
        const focused = state.index === index;
        const colour = focused ? theme.colours.text : theme.colours.text3;
        const label = typeof options.title === 'string' ? options.title : route.name;
        // React Navigation's own tab press: announce it, let a listener veto it, and only then move.
        const onPress = () => {
          const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
          if (!focused && !event.defaultPrevented) navigation.navigate(route.name, route.params);
        };
        const onLongPress = () => navigation.emit({ type: 'tabLongPress', target: route.key });
        return (
          <Pressable
            key={route.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
            onPress={onPress}
            onLongPress={onLongPress}
            style={({ pressed }) => [
              styles.item,
              {
                borderRadius: theme.radii.control,
                backgroundColor: focused ? theme.colours.chromeSelected : pressed ? theme.colours.chromeHover : 'transparent',
              },
            ]}
          >
            {options.tabBarIcon?.({ focused, color: colour, size: ICON_SIZE })}
            <Text variant="tabLabel" numberOfLines={1} style={{ color: colour }}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  rail: { alignItems: 'center', gap: 4, borderRightWidth: StyleSheet.hairlineWidth },
  item: { width: RAIL_WIDTH - 16, height: 56, alignItems: 'center', justifyContent: 'center', gap: 5 },
});
