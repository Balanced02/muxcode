// Desktop notification when a session hits a usage limit while the app window is not focused (docs/ARCHITECTURE.md §5.8 limit handling).
// No electron import here (tests load SessionManager in plain node): index.ts passes the electron module in.

export interface SessionNotification {
  conversationId: string;
  title: string;                 // "claude-work reached its session limit"
  body: string;                  // "Carer home layout pass · resets in 1h 12m · 3:45 PM"
}

export type SessionNotifier = (n: SessionNotification) => void;

/** The parts of `electron` the notifier uses. */
export interface ElectronNotificationApi {
  Notification: { new (o: { title: string; body: string; silent?: boolean }): { show(): void; on(event: 'click', cb: () => void): unknown }; isSupported(): boolean };
  BrowserWindow: { getFocusedWindow(): unknown | null; getAllWindows(): { isDestroyed(): boolean; show(): void; focus(): void }[] };
}

/**
 * A notifier that shows a native notification only when no MuxCode window is focused. Clicking it focuses the first window and
 * calls `onClick` (e.g. to navigate to the session).
 */
export function createElectronNotifier(electron: ElectronNotificationApi, onClick?: (conversationId: string) => void): SessionNotifier {
  return (n) => {
    try {
      if (electron.BrowserWindow.getFocusedWindow()) return;
      if (!electron.Notification.isSupported()) return;
      const note = new electron.Notification({ title: n.title, body: n.body });
      note.on('click', () => {
        const win = electron.BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
        win?.show();
        win?.focus();
        onClick?.(n.conversationId);
      });
      note.show();
    } catch (err) {
      console.error('[SessionManager] notification failed', err);
    }
  };
}
