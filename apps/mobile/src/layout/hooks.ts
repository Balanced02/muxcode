// The React half of the tablet layout (DESIGN §6.17 "On a tablet"): the live window's class, the inset a tab's screen owes the
// bottom edge, the split's selection, and the one way every screen opens a session.

import { useBottomTabBarHeight } from 'expo-router/js-tabs';
import { useRouter } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';

import { selectSession, splitSelection } from './selection';
import { windowClass, type WindowClass } from './windowClass';

export interface WindowSize {
  kind: WindowClass;
  /** The tablet layout: a rail, side-by-side panes, centred sheets. */
  regular: boolean;
  width: number;
  height: number;
}

/** The app window's class, re-read on every rotation, Split View change and Stage Manager resize. */
export function useWindowClass(): WindowSize {
  const { width, height } = useWindowDimensions();
  return useMemo(() => {
    const kind = windowClass(width);
    return { kind, regular: kind === 'regular', width, height };
  }, [width, height]);
}

/**
 * The space a tab's screen leaves under its last row. On a phone that is the floating glass bar, home indicator included; on a
 * tablet the bar is a rail beside the screen (React Navigation reports a height of 0 for it), so the home indicator is the screen's
 * own to clear. Only for screens inside the tab navigator: `useBottomTabBarHeight` throws anywhere else.
 */
export function useTabBarInset(): number {
  const bar = useBottomTabBarHeight();
  const insets = useSafeAreaInsets();
  return bar > 0 ? bar : insets.bottom;
}

/** The session open in the tablet's split, or undefined. */
export function useSelectedSession(): string | undefined {
  return useStore(splitSelection, (s) => s.selected);
}

/**
 * Open a session from anywhere: pushed over the list on a phone, as it always was; on a tablet, chosen in the Sessions split and
 * brought to the front, so the Inbox's "Open session" lands beside the list rather than on a full-screen copy of the same pane.
 */
export function useOpenSession(): (conversationId: string) => void {
  const router = useRouter();
  const { regular } = useWindowClass();
  return useCallback(
    (conversationId: string) => {
      if (regular) {
        selectSession(conversationId);
        router.navigate('/');
        return;
      }
      router.push(`/session/${conversationId}`);
    },
    [regular, router],
  );
}
