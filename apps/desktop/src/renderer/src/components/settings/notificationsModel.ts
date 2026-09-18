// Settings › Notifications (DESIGN §6.16): the stored settings resolved for the section, and the one call into main behind the
// sample notification and the sound previews.
//
// Nothing here decides whether anything notifies — main owns that (CLAUDE.md: the renderer only edits settings). These helpers
// resolve a missing or unknown value exactly the way `main/sessions/notifier.ts` does, so the picker never shows a sound main
// would not play.

import type { AppSettings, NotificationSettings } from '@shared/models';
import { DEFAULT_DONE_SOUND, DEFAULT_NEEDS_YOU_SOUND, NOTIFICATION_DEFAULTS, resolveSound } from '@shared/notifications';
import { api } from '../../lib/api';

/** Radix Select cannot use '' as a value, and silence has to be one of the options, so `null` travels as this sentinel. */
export const SILENT = '__silent__';

/** The six fields with nothing left to guess: what the section renders, and what main falls back to. */
export type NotificationPrefs = Required<NotificationSettings>;

const flag = (v: boolean | undefined, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

/**
 * `null` is silence and is kept; an unknown name — a hand-edited settings.json, a sound a later macOS dropped — falls back to the
 * default rather than to silence, because a mute "needs you" is the one failure nobody notices.
 */
export function notificationPrefs(settings: AppSettings): NotificationPrefs {
  const n = settings.notifications ?? {};
  return {
    approvals: flag(n.approvals, NOTIFICATION_DEFAULTS.approvals),
    turns: flag(n.turns, NOTIFICATION_DEFAULTS.turns),
    limits: flag(n.limits, NOTIFICATION_DEFAULTS.limits),
    badge: flag(n.badge, NOTIFICATION_DEFAULTS.badge),
    needsYouSound: resolveSound(n.needsYouSound, DEFAULT_NEEDS_YOU_SOUND),
    doneSound: resolveSound(n.doneSound, DEFAULT_DONE_SOUND),
  };
}

/** One sample notification through the real path: main's own copy, sound, dock badge and click-to-open. */
export async function sendTestNotification(): Promise<void> {
  await api.app.testNotification();
}

/**
 * Plays one system sound on its own — no banner, no badge — so a sound can be chosen by ear.
 *
 * It goes through main because the renderer cannot play it: index.html's CSP is `default-src 'self'`, which blocks an `<audio>`
 * pointed at `file:///System/Library/Sounds`, and in a plain browser (`npm run dev:web`) there is no such file at all.
 */
export async function playSoundPreview(sound: string): Promise<void> {
  await api.app.testNotification({ sound });
}
