// When a window's page (its renderer document) really goes away, so its per-window resources (terminals, git watch refs) can be
// released (docs/ARCHITECTURE.md §5.10). Pure: takes anything with Electron's webContents event API, no electron import.
//
// Electron 44, verified: `did-start-navigation` also fires for a navigation that `will-navigate` then cancels (a file dropped onto the
// page, `location.href = …`), and it fires BEFORE `will-navigate`, while the page stays loaded. Only a committed cross-document
// navigation replaces the document: `did-navigate` (also a reload), or an error page (`did-fail-load` for the main frame, not ERR_ABORTED).

/** net::ERR_ABORTED: a navigation that was cancelled (a newer navigation, a download) never replaced the page. */
export const ERR_ABORTED = -3;

/** The part of Electron's WebContents this module listens to. */
export interface PageEvents {
  on(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
}

export interface PageLifecycleHandlers {
  /** The document this window showed is gone (navigated away, reloaded, error page, renderer crash, destroyed). May run more than once. */
  onPageGone(): void;
  /** A document finished loading (menu actions and startup notices can be delivered). */
  onLoaded(): void;
  /** The webContents was destroyed (after onPageGone). */
  onDestroyed?(): void;
}

export function trackPageLifecycle(contents: PageEvents, h: PageLifecycleHandlers): void {
  contents.on('did-navigate', () => h.onPageGone());
  contents.on('did-fail-load', (_event: unknown, errorCode: number, _description: string, _url: string, isMainFrame: boolean) => {
    if (isMainFrame && errorCode !== ERR_ABORTED) h.onPageGone();
  });
  contents.on('render-process-gone', () => h.onPageGone());
  contents.once('destroyed', () => {
    h.onPageGone();
    h.onDestroyed?.();
  });
  contents.on('did-finish-load', () => h.onLoaded());
}
