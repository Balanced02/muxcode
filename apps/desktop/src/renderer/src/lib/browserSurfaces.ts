// The in-app browsers on screen (ARCHITECTURE §5.19a, DESIGN §6.14): each Browser tab / dock registers its section here, so the app's
// own backstops can find the one that has the keyboard. ⌘W is both a key the focused browser handles itself (close the viewed tab) and
// the native menu's Close Tab accelerator (lib/menuActions.ts); ⌘C / ⌘X / ⌘V are both keys the page gets and Edit-menu items that
// fire DOM clipboard events on the focused element. Each pair must act once: the key handler notes what it ran, and the backstop
// skips it when it ran within the last half second.

/** What the browser's own keys and buttons do (DESIGN §7: ⌘L / F6, ⌘R, ⌘⇧R, ⌘T, ⌘W, ⌘[ and ⌘]). */
export type BrowserCommand = 'focusAddress' | 'reload' | 'hardReload' | 'newTab' | 'closeTab' | 'back' | 'forward';
/** A command, or a clipboard action, as the dedupe notes it. */
export type BrowserSurfaceAction = BrowserCommand | 'copy' | 'cut' | 'paste';

export interface BrowserSurfaceHandle {
  readonly el: Element;
  run(command: BrowserCommand): void;
  noteRan(action: BrowserSurfaceAction): void;
  /** True when `action` ran through this surface within the last `ms`. */
  ranRecently(action: BrowserSurfaceAction, ms: number): boolean;
}

const surfaces = new Set<BrowserSurfaceHandle>();

/**
 * Registers a browser surface. `run` is read through the returned handle each time, so a component can keep it current (ref-style)
 * without re-registering. Returns the handle and the unregister function (the effect cleanup).
 */
export function registerBrowserSurface(el: Element, run: (command: BrowserCommand) => void): { handle: BrowserSurfaceHandle; unregister(): void } {
  const ran = new Map<BrowserSurfaceAction, number>();
  const handle: BrowserSurfaceHandle = {
    el,
    run,
    noteRan: (action) => void ran.set(action, Date.now()),
    ranRecently: (action, ms) => {
      const at = ran.get(action);
      return at !== undefined && Date.now() - at < ms;
    },
  };
  surfaces.add(handle);
  return { handle, unregister: () => void surfaces.delete(handle) };
}

/** The browser surface holding the keyboard focus (the page, its address bar or a chrome button), if any. */
export function activeBrowserSurface(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): BrowserSurfaceHandle | undefined {
  const active = doc?.activeElement;
  if (!active) return undefined;
  for (const s of surfaces) if (s.el.contains(active)) return s;
  return undefined;
}
