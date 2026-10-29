// One Copilot home, one `copilot login` or session start at a time. A separate HomeMutex from Grok's: the grok singleton keys a null
// configDir as `<grok-default>`, so sharing it would serialise the default Grok home with the default Copilot home.

import { HomeMutex } from '../grok/homeMutex';

export const COPILOT_DEFAULT_HOME_KEY = '<copilot-default>';

export function copilotHomeKey(configDir: string | null): string {
  return configDir ?? COPILOT_DEFAULT_HOME_KEY;
}

/** The app's Copilot mutex. Tests that need isolation make their own HomeMutex and key it with copilotHomeKey. */
export const copilotHomeMutex = new HomeMutex();

/** `withHome` keyed so a null configDir is `<copilot-default>`, never Grok's `<grok-default>`. */
export function withCopilotHome<T>(configDir: string | null, fn: () => T | Promise<T>): Promise<T> {
  return copilotHomeMutex.withHome(copilotHomeKey(configDir), fn);
}

export function copilotHomeHeld(configDir: string | null): boolean {
  return copilotHomeMutex.held(copilotHomeKey(configDir));
}
