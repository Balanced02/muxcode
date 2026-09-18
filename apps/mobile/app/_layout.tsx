// The root of the app: fonts, theme, safe areas, gestures, and the navigator.
//
// The splash screen is held until Geist is in, so no frame is ever drawn in the system face and then reflowed — the design's
// sizes are drawn for Geist's metrics, and a swap is visible on a 13 px row.

// `expo-router/stack`, not `expo-router`: SDK 57 moved the navigators onto their own entry points and the root export no
// longer carries Stack.
import { Stack } from 'expo-router/stack';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { UnlockGate } from '../src/auth/UnlockGate';
import { ThemeProvider, useMuxFonts, useTheme } from '../src/theme';

// Not awaited: it returns a promise that rejects when the splash has already gone (a fast refresh, a second mount), and that
// rejection is not an error worth surfacing.
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const { ready } = useMuxFonts();

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <Chrome />
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/** Inside the provider, so the status bar and the navigator's own background follow the resolved theme. */
function Chrome() {
  const theme = useTheme();
  return (
    <>
      {/* The bar's glyphs, not its background: the canvas behind it is the screen's own `bg`. */}
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          // Every screen draws its own header. React Navigation's is a different type scale and a different chrome colour, and
          // two headers that nearly match is worse than one that is ours.
          headerShown: false,
          contentStyle: { backgroundColor: theme.colours.bg },
        }}
      />
      {/* Over the navigator, not inside it: a paired phone's key goes back behind the device lock after five minutes off screen
          (src/remote/machine.ts `relock`), and that can land on any screen. It draws nothing at all until it does. */}
      <UnlockGate />
    </>
  );
}
