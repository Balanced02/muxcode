// One Codex home, one `codex login` or session start at a time. A separate HomeMutex from Grok's: the grok singleton keys a null
// configDir as `<grok-default>`, so sharing it would serialise the default Grok home with the default Codex home.

import { HomeMutex } from '../grok/homeMutex';

export const CODEX_DEFAULT_HOME_KEY = '<codex-default>';

export function codexHomeKey(configDir: string | null): string {
  return configDir ?? CODEX_DEFAULT_HOME_KEY;
}

/** The app's Codex mutex. Tests that need isolation make their own HomeMutex and key it with codexHomeKey. */
export const codexHomeMutex = new HomeMutex();

/** `withHome` keyed so a null configDir is `<codex-default>`, never Grok's `<grok-default>`. */
export function withCodexHome<T>(configDir: string | null, fn: () => T | Promise<T>): Promise<T> {
  return codexHomeMutex.withHome(codexHomeKey(configDir), fn);
}

export function codexHomeHeld(configDir: string | null): boolean {
  return codexHomeMutex.held(codexHomeKey(configDir));
}
