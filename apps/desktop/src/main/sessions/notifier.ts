// The notifications service (docs/ARCHITECTURE.md §5.8b): what MuxCode says out loud when the owner is not watching the window.
//
// Three events reach it — a session needs approval, a turn finished, a usage limit or an error — and it decides *whether* to show
// one, *what it says* and *which sound* it makes, from Settings › Notifications and whether the window holding that session is focused
// (with session windows, §5.10: the session's own window, else the main window). It also
// owns the dock badge: the number of sessions with a card waiting for the owner, plus one bounce when a new one arrives.
//
// No electron import here (SessionManager and its tests load this in plain node): index.ts passes the Electron pieces in, so the
// whole decision layer is unit-testable without an app.

import { randomUUID } from 'node:crypto';
import type { AppSettings, NotificationSettings } from '@shared/models';
import { ASK_USER_QUESTION } from '@shared/askUserQuestion';
import { DEFAULT_DONE_SOUND, DEFAULT_NEEDS_YOU_SOUND, NOTIFICATION_DEFAULTS, resolveSound } from '@shared/notifications';

/**
 * Which family an event belongs to. `approval` and `alert` are "needs you" (they share a sound); `turn` is "done".
 * Background tasks are deliberately absent: a sub-agent finishing is not something the owner is asked to act on (§5.8 §B).
 */
export type NotifyKind = 'approval' | 'turn' | 'alert';

/** One thing worth telling the owner about. The service composes the two lines shown; the caller supplies the facts. */
export interface SessionNotification {
  kind: NotifyKind;
  /** The session to open when the notification is clicked; '' when the event has no session (a routine that never started). */
  conversationId: string;
  /** The project's name, e.g. "Harbor". */
  project?: string;
  /** The session's title, e.g. "Berth desk check". */
  session?: string;
  /** The line under the headline: what is wanted, in a few words. Never empty. */
  body: string;
  /** Replaces the composed "<project> · <session>" headline (a routine names itself, not a session). */
  title?: string;
  /** A routine's notice (§5.17): with no session to open, a click opens Routines › Runs showing this routine's runs. */
  routineId?: string;
}

export type SessionNotifier = (n: SessionNotification) => void;

/** What SessionManager needs of the service. The full NotificationService is a superset. */
export interface SessionNotifications {
  /** Raise one event. The service decides whether it is shown at all. */
  notify(n: SessionNotification): void;
  /** How many permission cards this session has waiting for the owner right now (0 clears it). Drives the badge and the bounce. */
  waiting(conversationId: string, count: number): void;
  /**
   * The session is gone (removed, archived, the app forgot it): it stops counting towards the badge, and its notifications leave
   * Notification Center — clicking one would open a session that is no longer in any list.
   */
  forget(conversationId: string): void;
}

export interface NotificationService extends SessionNotifications {
  /**
   * Settings › Notifications "Test": one sample notification down the real path — the real copy, the real "needs you" sound, the
   * real click behaviour — so the owner hears what they picked. It ignores the `approvals` switch alone: the owner just asked for
   * this one, so a button that silently did nothing would read as broken.
   */
  /** Fires the sample notification. `sound` overrides the saved one, so a picker rings what is being chosen. Throws if the OS refused. */
  test(o?: { sound?: string | null }): void;
  /** Re-reads the settings and brings the dock badge in line (the owner turned the badge off, or back on). */
  refresh(): void;
  /** The number on the dock badge: sessions with at least one card waiting. */
  waitingCount(): number;
  /** Clears the badge and forgets every session (the quit sequence, §5.10). */
  dispose(): void;
}

/** A notification as it is handed to Electron. `sound` is a /System/Library/Sounds name; null means silent. */
export interface ShownNotification {
  kind: NotifyKind;
  conversationId: string;
  title: string;
  body: string;
  sound: string | null;
  /** SessionNotification.routineId: where a click goes when `conversationId` is ''. */
  routineId?: string;
}

/** What clicking a notification puts on screen: its session, or the Routines page's Runs tab (showing that routine's runs). */
export type NotificationTarget = { kind: 'session'; conversationId: string } | { kind: 'routines'; routineId?: string };

/** A native notification as the host holds it: one it showed, or one Notification Center still has from before a restart. */
export interface NativeNotification {
  on(event: 'click' | 'close' | 'failed', cb: () => void): unknown;
}

/** The parts of `electron` the service uses; index.ts passes `{ Notification, BrowserWindow, dock: app.dock }`. */
export interface ElectronNotificationApi {
  Notification: {
    new (o: { title: string; body: string; silent?: boolean; sound?: string; id?: string; groupId?: string }): NativeNotification & { show(): void };
    isSupported(): boolean;
    /** macOS: the notifications still in Notification Center, live again (Electron 44). Empty for an unsigned build. */
    getHistory?(): Promise<(NativeNotification & { readonly id: string })[]>;
    /** macOS: takes every delivered notification of a group (its `groupId`) out of Notification Center. */
    removeGroup?(groupId: string): void;
  };
  BrowserWindow: { getFocusedWindow(): unknown | null; getAllWindows(): { isDestroyed(): boolean; show(): void; focus(): void }[] };
  /** `app.dock`, which exists on macOS only. Without it there is no badge and no bounce, and everything else still works. */
  dock?: { setBadge(text: string): void; bounce(type?: 'critical' | 'informational'): number };
  /**
   * The focused app window holds this session (§5.10 session windows: its own window when it is out, else the main window). Without it,
   * any focused window counts, as before session windows.
   */
  focusedHolds?(conversationId: string): boolean;
  /**
   * A clicked notification with nowhere to go (the Settings "Test" sample): the main window, brought forward (made when closed; under
   * NEVER_ACTIVATE only shown). Never the first of getAllWindows(), which may be a session window on another desktop. Without it, the
   * first open window, as before session windows.
   */
  focusApp?(): void;
}

export interface NotificationServiceOptions {
  /** The current AppSettings; read at every event so a change takes effect without a restart. */
  settings: () => AppSettings;
  /**
   * True while the window that holds `conversationId` has the focus (§5.10: its own window, else the main window); with no session, while
   * any MuxCode window has it. With no session windows open the main window holds every session, so this is "MuxCode is focused".
   */
  focused: (conversationId?: string) => boolean;
  /**
   * Shows one notification; its click focuses the app. `false` means the OS would not show it at all, which is what lets the
   * Settings "Test" button say why nothing happened instead of looking broken.
   */
  show: (n: ShownNotification) => boolean | void;
  /** The dock badge text ('' clears it) and the one-shot bounce. Absent off macOS. */
  badge?: (text: string) => void;
  bounce?: () => void;
  /** Takes a session's notifications out of Notification Center and stops holding them (forget). */
  clear?: (conversationId: string) => void;
}

/** The Electron half of the options: everything the service cannot work out on its own. services.ts supplies `settings`. */
export type NotificationHost = Pick<NotificationServiceOptions, 'focused' | 'show' | 'badge' | 'bounce' | 'clear'>;

// ---- the copy -------------------------------------------------------------------------------------------------------------------
// Every string the owner reads lives here, so the wording is one edit rather than a hunt through SessionManager. The shape is always
// "<project> · <session>" as the headline and one clause under it: where it happened, then what is wanted.

/** The headline when nothing at all is known about where the event happened. */
const FALLBACK_TITLE = 'MuxCode';

/** The CLI's plan-mode tool: its card asks to leave plan mode, not to run something. */
const EXIT_PLAN_MODE = 'ExitPlanMode';

/** A turn ended with nothing waiting. Deliberately not "needs you": the owner is being told, not asked. */
export const TURN_DONE_BODY = 'Claude finished this turn';

/**
 * What a card is asking for, in a few words. A question card says so in its own words; everything else names the tool, because
 * "Bash" or "Edit" is the one word that tells the owner whether this can wait until they are back.
 */
export function approvalBody(p: { toolName: string; displayName?: string }): string {
  if (p.toolName === ASK_USER_QUESTION) return 'Claude has a question';
  if (p.toolName === EXIT_PLAN_MODE) return 'Needs your approval — the plan';
  const label = p.displayName?.trim() || p.toolName.trim() || 'a tool';
  return `Needs your approval — ${label}`;
}

/** A usage limit: which account, which limit, and when it comes back. `resets` is already formatted (shared/usage/format). */
export function limitBody(alias: string, label: string, resets: string | undefined): string {
  return `${alias} reached its ${label} · ${resets ?? 'continue with another account'}`;
}
/** The sample the Settings "Test" button fires: a plausible approval in a placeholder project (CLAUDE.md: placeholders only). */
export const TEST_NOTIFICATION: SessionNotification = {
  kind: 'approval', conversationId: '', project: 'Harbor', session: 'Berth desk check', body: 'Needs your approval — Bash',
};

/** `<project> · <session>`, skipping whichever is unknown; "MuxCode" when neither is. */
export function notificationTitle(n: SessionNotification): string {
  if (n.title) return n.title;
  const parts = [n.project, n.session].filter((p): p is string => !!p && p.trim() !== '');
  return parts.length ? parts.join(' · ') : FALLBACK_TITLE;
}

/** The Settings › Notifications group with every field filled in (an old settings.json has none of them). */
export function notificationSettings(settings: AppSettings): Required<NotificationSettings> {
  const raw = settings.notifications;
  return { ...NOTIFICATION_DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
}

/** Whether this kind is switched on at all. */
export function kindEnabled(kind: NotifyKind, settings: AppSettings): boolean {
  const n = notificationSettings(settings);
  return kind === 'approval' ? n.approvals !== false : kind === 'turn' ? n.turns !== false : n.limits !== false;
}

/**
 * Whether an event is shown, given the settings and the focus. Everything waits for the window to lose focus, except an approval:
 * a card that arrives while the owner is reading somewhere else in the app is easy to miss in a long transcript, and the session
 * is blocked until they answer it.
 */
export function shouldNotify(kind: NotifyKind, settings: AppSettings, focused: boolean): boolean {
  if (!kindEnabled(kind, settings)) return false;
  return kind === 'approval' || !focused;
}

/** The sound for a kind: "needs you" for an approval or an alert, "done" for a finished turn. null means silent. */
export function soundFor(kind: NotifyKind, settings: AppSettings): string | null {
  const n = notificationSettings(settings);
  return kind === 'turn' ? resolveSound(n.doneSound, DEFAULT_DONE_SOUND) : resolveSound(n.needsYouSound, DEFAULT_NEEDS_YOU_SOUND);
}

/**
 * The service. Pure decisions plus the badge bookkeeping; the two side effects (`show`, `badge`/`bounce`) are injected, so a test
 * drives the whole thing with three plain functions.
 */
export function createNotificationService(o: NotificationServiceOptions): NotificationService {
  /** Sessions with at least one card waiting. A Set, not a count: the same session emitting twice must not double the badge. */
  const waitingIds = new Set<string>();
  let shownBadge = '';   // the dock badge starts empty, so a service that never sees a card never touches the dock

  // The badge is driven from SessionManager.emitState, which is on every state change: nothing in here may ever throw into a turn.
  const syncBadge = (arrived: boolean): void => {
    try {
      const on = notificationSettings(o.settings()).badge !== false;
      const text = on && waitingIds.size > 0 ? String(waitingIds.size) : '';
      if (text !== shownBadge) {
        shownBadge = text;
        o.badge?.(text);
      }
      // One bounce per new session that starts waiting, never per card: a burst of cards in one session is one interruption.
      // macOS ignores a bounce while the app is active, so this needs no focus check of its own.
      if (arrived && on) o.bounce?.();
    } catch (err) {
      console.error('[notifications] the dock badge failed', err);
    }
  };

  const fire = (n: SessionNotification, o2: { force?: boolean; sound?: string | null } = {}): void => {
    try {
      const settings = o.settings();
      if (!o2.force && !shouldNotify(n.kind, settings, o.focused(n.conversationId || undefined))) return;
      // `sound` in hand means the owner is choosing one in Settings: ring *that*, not the one saved a moment ago.
      const sound = 'sound' in o2 ? (o2.sound ?? null) : soundFor(n.kind, settings);
      o.show({ kind: n.kind, conversationId: n.conversationId, title: notificationTitle(n), body: n.body, sound, ...(n.routineId ? { routineId: n.routineId } : {}) });
    } catch (err) {
      // A notification is never worth failing a turn for.
      console.error('[notifications] notify failed', err);
    }
  };

  return {
    notify: (n) => fire(n),
    waiting(conversationId, count) {
      if (!conversationId) return;
      const was = waitingIds.has(conversationId);
      const now = count > 0;
      if (was === now) return;
      if (now) waitingIds.add(conversationId);
      else waitingIds.delete(conversationId);
      syncBadge(now);
    },
    forget(conversationId) {
      if (waitingIds.delete(conversationId)) syncBadge(false);
      try {
        if (conversationId) o.clear?.(conversationId);
      } catch (err) {
        console.error('[notifications] clearing a session\'s notifications failed', err);
      }
    },
    test(o2 = {}) {
      // The owner pressed Test, or picked a sound: it has to make a noise or say why. `show` reports what it can, but mind the limit of
      // what it CAN report: `Notification.isSupported()` answers true on any Mac, so this only catches a platform with no notifications
      // at all — not a Mac that has them and is dropping ours. macOS silently discards notifications from an app whose code signature
      // does not verify (and keys permission to the SIGNING identifier, not CFBundleIdentifier), which is why the build signs the
      // bundle: see build/sign.cjs. An unsigned build reaches this line, returns true, and shows nothing.
      const shown = o.show({
        kind: TEST_NOTIFICATION.kind,
        conversationId: TEST_NOTIFICATION.conversationId,
        title: notificationTitle(TEST_NOTIFICATION),
        body: TEST_NOTIFICATION.body,
        sound: 'sound' in o2 ? (o2.sound ?? null) : soundFor(TEST_NOTIFICATION.kind, o.settings()),
      });
      if (shown === false) throw new Error('macOS would not show the notification. Check Notifications for MuxCode in System Settings.');
    },
    refresh: () => syncBadge(false),
    waitingCount: () => waitingIds.size,
    dispose() {
      waitingIds.clear();
      syncBadge(false);
    },
  };
}

// ---- clicks ---------------------------------------------------------------------------------------------------------------------

/** The session a notification is about, else Routines › Runs for a routine's notice; undefined when a click only focuses the app. */
export function notificationTarget(n: Pick<ShownNotification, 'conversationId' | 'routineId'>): NotificationTarget | undefined {
  if (n.conversationId) return { kind: 'session', conversationId: n.conversationId };
  return n.routineId ? { kind: 'routines', routineId: n.routineId } : undefined;
}

const ID_PREFIX = 'muxcode:';

/**
 * A notification's id (macOS: its request identifier) carries what a click opens — `muxcode:session:<conversationId>:<unique>`,
 * `muxcode:routines:<routineId>:<unique>`, `muxcode:app:<unique>` — so one still in Notification Center after a restart, or the one
 * whose click launched the app, can be followed from the id alone. `unique` has no colon: a repeated id would replace the earlier one.
 */
export function notificationId(target: NotificationTarget | undefined, unique: string): string {
  const where = !target ? 'app'
    : target.kind === 'routines' ? (target.routineId ? `routines:${target.routineId}` : 'routines')
      : `session:${target.conversationId}`;
  return `${ID_PREFIX}${where}:${unique}`;
}

/** The inverse of notificationId; undefined for another app's id, a malformed one, or one that only focuses (`app`). */
export function targetFromNotificationId(id: string): NotificationTarget | undefined {
  if (!id.startsWith(ID_PREFIX)) return undefined;
  const rest = id.slice(ID_PREFIX.length);
  const routines = /^routines:(?:(.+):)?[^:]+$/.exec(rest);
  if (routines) return routines[1] ? { kind: 'routines', routineId: routines[1] } : { kind: 'routines' };
  const session = /^session:(.+):[^:]+$/.exec(rest);
  return session ? { kind: 'session', conversationId: session[1]! } : undefined;
}

/** Notification Center's thread for a target: one session's (or one routine's) notifications are grouped, and removed, together. */
export function notificationGroup(target: NotificationTarget): string {
  return target.kind === 'session' ? `session:${target.conversationId}` : target.routineId ? `routine:${target.routineId}` : 'routines';
}

/** macOS's action id for a plain click on a notification (UNNotificationDefaultActionIdentifier). */
const DEFAULT_ACTION = 'com.apple.UNNotificationDefaultActionIdentifier';

/**
 * The target of the notification whose click LAUNCHED the app. Electron hands it over once, as the `launchInfo` of app 'ready' (a
 * NotificationResponse: `identifier`, `actionIdentifier`), not as a click event — nothing is listening yet. undefined for any other
 * launch, another app's notification, or an action other than a plain click.
 */
export function launchNotificationTarget(launchInfo: unknown): NotificationTarget | undefined {
  if (!launchInfo || typeof launchInfo !== 'object') return undefined;
  const { identifier, actionIdentifier } = launchInfo as { identifier?: unknown; actionIdentifier?: unknown };
  if (typeof identifier !== 'string' || (actionIdentifier !== undefined && actionIdentifier !== DEFAULT_ACTION)) return undefined;
  return targetFromNotificationId(identifier);
}

/**
 * The Electron side: shows a native notification and, when one is clicked, calls `onClick` with what it opens (notificationTarget),
 * which raises the window that holds it (§5.10: never an arbitrary first window, which could switch desktops twice). A notification
 * with nowhere to go (the Settings "Test" sample) brings the main window forward (`focusApp`), where the owner pressed Test.
 *
 * Every notification it shows is HELD until it is clicked or fails. Electron forgets a Notification object's `click` once the object
 * is garbage collected — the notification can stay in Notification Center, and clicking it then only brings the app forward. There is
 * no cap and no release on `close`: on macOS `close` is not emitted for a banner that times out or is cleared (it needs a custom-dismiss
 * category these notifications don't have), so the only reliable ends are a click and `forget` (clear), and Electron keeps each native
 * notification until then anyway. `restore()` wires up the ones Notification Center still has from before a restart
 * (Notification.getHistory); it is not called at construction because reading the history asks macOS for notification permission.
 * Passed to createNotificationService as `show` / `badge` / `bounce` / `clear` by index.ts.
 */
export function electronNotificationHost(
  electron: ElectronNotificationApi,
  onClick?: (target: NotificationTarget) => void,
  newId: () => string = randomUUID,
): NotificationHost & { restore(): void; retained(): number } {
  const held = new Map<NativeNotification, NotificationTarget | undefined>();
  const hold = (note: NativeNotification, target: NotificationTarget | undefined): void => {
    held.set(note, target);
    const release = () => void held.delete(note);
    note.on('click', () => {
      release();
      if (target && onClick) {
        onClick(target);
        return;
      }
      if (electron.focusApp) {
        electron.focusApp();
        return;
      }
      const win = electron.BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
      win?.show();
      win?.focus();
    });
    note.on('close', release);
    note.on('failed', release);
  };
  let restored = false;

  return {
    focused: (conversationId) =>
      conversationId !== undefined && electron.focusedHolds ? electron.focusedHolds(conversationId) : !!electron.BrowserWindow.getFocusedWindow(),
    show(n) {
      if (!electron.Notification.isSupported()) return false;
      const target = notificationTarget(n);
      // `silent: true` is the only way to say "no sound at all"; a name goes through as the macOS system sound of that name. The
      // group (macOS: the thread) keeps one session's notifications together in Notification Center.
      const note = new electron.Notification({
        title: n.title, body: n.body, silent: n.sound === null, ...(n.sound ? { sound: n.sound } : {}),
        id: notificationId(target, newId()),
        ...(target ? { groupId: notificationGroup(target) } : {}),
      });
      hold(note, target);
      note.show();
      return true;
    },
    clear(conversationId) {
      for (const [note, target] of held) if (target?.kind === 'session' && target.conversationId === conversationId) held.delete(note);
      electron.Notification.removeGroup?.(notificationGroup({ kind: 'session', conversationId }));
    },
    restore() {
      // A click on a notification left from before a restart (or an update) opens its session too. Unsigned builds get an empty list.
      if (restored || typeof electron.Notification.getHistory !== 'function') return;
      restored = true;
      electron.Notification.getHistory()
        .then((delivered) => {
          for (const note of delivered) {
            const target = targetFromNotificationId(note.id);
            if (target) hold(note, target);
          }
        })
        .catch((err: unknown) => console.error('[notifications] reading Notification Center failed', err));
    },
    badge: (text) => electron.dock?.setBadge(text),
    bounce: () => void electron.dock?.bounce('informational'),
    /** How many notifications are held for their click right now. */
    retained: () => held.size,
  };
}
