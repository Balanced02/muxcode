// Notification sounds and the Settings › Notifications defaults (docs/ARCHITECTURE.md §5.8b). Pure TS: the main process's
// notification service picks the sound, and the renderer's two sound pickers list the same names.

import type { NotificationSettings } from './models';

/**
 * The macOS system sounds in /System/Library/Sounds, by name. Electron's `Notification({ sound })` takes exactly this name on macOS,
 * so the app never reads or bundles an audio file of its own. Listed the way the picker shows them: alphabetical.
 */
export const SYSTEM_SOUNDS = [
  'Basso', 'Blow', 'Bottle', 'Frog', 'Funk', 'Glass', 'Hero', 'Morse', 'Ping', 'Pop', 'Purr', 'Sosumi', 'Submarine', 'Tink',
] as const;

export type SystemSound = (typeof SYSTEM_SOUNDS)[number];

/** "Needs you": an approval, a usage limit, an error. Glass is short and high, and is not one of the alarming ones. */
export const DEFAULT_NEEDS_YOU_SOUND: SystemSound = 'Glass';
/** "Done": a turn finished. Tink is quieter than Glass, so a finished turn never sounds more urgent than a card waiting. */
export const DEFAULT_DONE_SOUND: SystemSound = 'Tink';

const SOUND_SET: ReadonlySet<string> = new Set<string>(SYSTEM_SOUNDS);

export function isSystemSound(v: unknown): v is SystemSound {
  return typeof v === 'string' && SOUND_SET.has(v);
}

/** Every Settings › Notifications field with its default: all three events on, the badge on, both sounds at their default. */
export const NOTIFICATION_DEFAULTS: Required<NotificationSettings> = {
  approvals: true,
  turns: true,
  limits: true,
  badge: true,
  needsYouSound: DEFAULT_NEEDS_YOU_SOUND,
  doneSound: DEFAULT_DONE_SOUND,
};

/**
 * The sound to play for a stored value: `null` (the owner silenced it) stays silent, a known name is used, and anything else —
 * a hand-edited settings.json, a sound Apple dropped from a later macOS — falls back to `fallback` rather than going quiet, because
 * a silent "needs you" is the one failure the owner would not notice.
 */
export function resolveSound(value: string | null | undefined, fallback: SystemSound): SystemSound | null {
  if (value === null) return null;
  if (value === undefined) return fallback;
  return isSystemSound(value) ? value : fallback;
}
