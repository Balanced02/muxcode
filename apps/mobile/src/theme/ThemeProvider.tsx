// The theme in context, resolved from the owner's preference and the system scheme.
//
// Settings › Appearance on the desktop offers System / Light / Dark (DESIGN §2), so the phone takes the same three and resolves
// them the same way — dark when the system has no preference, because the design is dark-first.

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

import { themeFor, type Theme } from './theme';

export type ThemePreference = 'system' | 'dark' | 'light';

/** Dark, not the system's default of light, is what an unconfigured app shows. */
const ThemeContext = createContext<Theme>(themeFor(null));

export interface ThemeProviderProps {
  children: ReactNode;
  /** Phase 4 has no Appearance setting yet, so this is 'system' everywhere; phase 5's settings store will pass it in. */
  preference?: ThemePreference;
}

export function ThemeProvider({ children, preference = 'system' }: ThemeProviderProps) {
  const system = useColorScheme();
  const theme = useMemo(
    () => themeFor(preference === 'system' ? system : preference),
    [preference, system],
  );
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

/** The active theme. Every colour, radius, type role and duration a screen uses comes from here. */
export function useTheme(): Theme {
  return useContext(ThemeContext);
}
