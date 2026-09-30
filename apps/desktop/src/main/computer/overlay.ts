// The overlay's state in main (docs/ARCHITECTURE.md §5.21, plan §6.1, Direction B "Unmistakable"): one window per display while Claude
// uses the Mac, the Stop pill on one of them, and the menu-bar item. No electron import: the windows, the displays and the tray come in
// through ComputerUiBindings (electronOverlay.ts in the app, a recorder in tests), so every rule below is unit-tested.
//
// Rules:
//   - a model is pushed to every window on change, at most 20 a second, each with its own display;
//   - the windows are created on first use, rebuilt when displays change, shown without ever taking focus (the binding uses
//     showInactive on a non-activating panel) and hidden, not destroyed, when Claude stops;
//   - they are click-through except over the Stop pill: the page reports the pointer entering and leaving the pill, and only the pill's
//     window stops ignoring the mouse while it is over it — ALL of that window then takes clicks (setIgnoreMouseEvents is per window),
//     and the pill opens into its card: so while the pointer is on the pill main holds every action of Claude's (`pointerOnPill`, read
//     by ComputerService's hold as the owner using the Mac), and the helper is told the open card's rect (`stopPillOpenRect`) — a click
//     of Claude's never presses Stop, nor lands on the overlay instead of the app (the review's finding 7). When the pill moves to another
//     display under the pointer (its page drops it, with no "left"), that window goes back to click-through;
//   - the Stop pill (the owner asked for "so much smaller", 2026-09-27: the border is the signal) is small — ✱ and Stop, 32 tall, the
//     esc esc caps only when double Esc works — in the bottom-right corner of the WORK AREA of the latest target's display, else the main
//     display's, 16 pt in from its right and bottom edges, so it never covers the Dock or the menu bar (`stopPillRect`, @shared/computer);
//     main tells the helper its rect and the overlays' window numbers (they are excluded from hit tests, and the helper checks they are
//     hidden from screen capture).

import { stopPillOpenRect, stopPillRect, type ComputerRect, type OverlayDisplay, type OverlayModel, type OverlayView } from '@shared/computer';

export { STOP_PILL } from '@shared/computer';
export const OVERLAY_PUSH_MS = 50;

export interface OverlayWindowHandle {
  /** The CoreGraphics window number (Electron's getMediaSourceId "window:<n>:0"); undefined until the window exists natively. */
  windowNumber(): number | undefined;
  send(view: OverlayView): void;
  /** true: clicks go through to the app below (the default); false: the window takes them (the pointer is over the Stop pill). */
  setClickThrough(through: boolean): void;
  setBounds(r: ComputerRect): void;
  /** On screen without activating MuxCode or taking focus (a hidden E2E run keeps it off screen). */
  showInactive(): void;
  hide(): void;
  destroy(): void;
  /** The webContents id, so main can tell an overlay's IPC from everyone else's. */
  contentsId(): number;
}

export interface TrayMenu { stop: () => void; showSession?: () => void }

export interface ComputerUiBindings {
  displays(): (OverlayDisplay & { primary: boolean })[];
  onDisplaysChanged(cb: () => void): () => void;
  createOverlay(display: OverlayDisplay): OverlayWindowHandle;
  theme(): 'dark' | 'light';
  /** The "✱ Claude" menu-bar item; a click never activates MuxCode ("Show session…" is the explicit exception). */
  showTray(title: string, tooltip: string, menu: TrayMenu): void;
  hideTray(): void;
  showSession(conversationId: string): void;
}

/** What ComputerService decides; the manager places the Stop pill. */
export type OverlayInput = Omit<OverlayModel, 'barDisplayId' | 'stopBar'> & { targetDisplayId?: number };

export const OFF_INPUT: OverlayInput = {
  phase: 'off', sessionTitle: '', accountAlias: '', scope: { click: [], type: [], see: [] }, windows: [], esc: false,
};

/** The Stop pill's rect on a display: its work area's bottom-right corner (never the Dock or the menu bar), narrower without Esc. */
export function stopBarRect(display: OverlayDisplay, esc: boolean): ComputerRect {
  return stopPillRect(display.workArea, esc);
}

export const TRAY_TITLE: Readonly<Record<Exclude<OverlayModel['phase'], 'off'>, string>> = {
  viewing: '👁 Claude', controlling: '✱ Claude', paused: '⏸ Paused', reconnecting: '✱ Claude',
};

export interface OverlayManagerOptions {
  ui: ComputerUiBindings;
  onStop: () => void;
  /** The windows' numbers and the pill's rect changed: main passes them to the helper (setOverlays). */
  onLayout?: (layout: { windowIds: number[]; stopBar: ComputerRect | null }) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
}

export class OverlayManager {
  private readonly o: OverlayManagerOptions;
  private input: OverlayInput = OFF_INPUT;
  private windows = new Map<number, { handle: OverlayWindowHandle; display: OverlayDisplay }>();
  private pushTimer: unknown;
  private lastPush = 0;
  private shown = false;
  /** The display whose window takes clicks because the owner's pointer is on the Stop pill there; undefined while none does. */
  private overBarOn: number | undefined;
  private stopDisplays: (() => void) | undefined;
  private disposed = false;
  private lastLayoutKey = '';

  constructor(o: OverlayManagerOptions) {
    this.o = o;
  }

  /** The model as the windows get it (the latest input with the Stop pill placed). */
  model(): OverlayModel {
    const displays = this.o.ui.displays();
    const target = displays.find((d) => d.id === this.input.targetDisplayId) ?? displays.find((d) => d.primary) ?? displays[0];
    const { targetDisplayId: _t, ...rest } = this.input;
    return { ...rest, barDisplayId: target?.id ?? 0, stopBar: target ? stopBarRect(target, this.input.esc) : { x: 0, y: 0, w: 0, h: 0 } };
  }

  update(input: OverlayInput): void {
    if (this.disposed) return;
    this.input = input;
    this.schedule();
  }

  /** An overlay page's request, already checked to come from one of this manager's windows. */
  request(contentsId: number, req: unknown): void {
    if (!req || typeof req !== 'object') return;
    const r = req as { type?: unknown; overBar?: unknown };
    if (r.type === 'stop') {
      this.o.onStop();
      return;
    }
    if (r.type === 'pointer' && typeof r.overBar === 'boolean') {
      const model = this.model();
      for (const [id, w] of this.windows) {
        if (w.handle.contentsId() !== contentsId) continue;
        // Only the pill's window ever takes clicks, and only while the pointer is over the pill.
        const over = r.overBar && id === model.barDisplayId && this.input.phase !== 'off';
        w.handle.setClickThrough(!over);
        if (over) this.overBarOn = id;
        else if (this.overBarOn === id) this.overBarOn = undefined;
      }
      // The helper follows the pill: the open card's rect while the pointer is on it, the collapsed one again once it left.
      if (this.shown) this.layout(this.helperStopBar(model));
    }
  }

  /**
   * Whether the owner's pointer is on the Stop pill now: its card is open and its display's window takes every click. ComputerService
   * holds Claude's actions meanwhile, as while the owner uses the Mac.
   */
  pointerOnPill(): boolean {
    return this.overBarOn !== undefined && this.input.phase !== 'off';
  }

  /**
   * A new helper process is ready (a relaunch, a crash): it knows neither the overlays' window numbers — without them it counts the
   * overlays as MuxCode's own windows over every point — nor the Stop pill. The layout goes to it again now, while the overlays show,
   * and on their next push otherwise, even though it hasn't changed.
   */
  helperReconnected(): void {
    this.lastLayoutKey = '';
    if (this.shown && !this.disposed) this.layout(this.helperStopBar(this.model()));
  }

  /** Whether a webContents is one of the overlay windows (isOverlaySender's first half). */
  owns(contentsId: number): boolean {
    for (const w of this.windows.values()) if (w.handle.contentsId() === contentsId) return true;
    return false;
  }

  dispose(): void {
    this.disposed = true;
    this.clearPush();
    this.stopDisplays?.();
    this.stopDisplays = undefined;
    for (const w of this.windows.values()) w.handle.destroy();
    this.windows.clear();
    this.o.ui.hideTray();
  }

  // ------------------------------------------------------------------------------------------ pushing

  private schedule(): void {
    if (this.pushTimer !== undefined) return;
    const now = Date.now();
    const wait = Math.max(0, OVERLAY_PUSH_MS - (now - this.lastPush));
    // Turning off is never delayed: the border and the pill go the moment Claude stops.
    if (wait === 0 || this.input.phase === 'off') {
      this.push();
      return;
    }
    this.pushTimer = (this.o.setTimeout ?? setTimeout)(() => {
      this.pushTimer = undefined;
      this.push();
    }, wait);
  }

  private clearPush(): void {
    if (this.pushTimer !== undefined) (this.o.clearTimeout ?? ((t) => clearTimeout(t as NodeJS.Timeout)))(this.pushTimer);
    this.pushTimer = undefined;
  }

  private push(): void {
    this.clearPush();
    this.lastPush = Date.now();
    const model = this.model();
    if (model.phase === 'off') {
      if (this.shown) {
        for (const w of this.windows.values()) {
          w.handle.send({ model, display: w.display, theme: this.o.ui.theme() });
          w.handle.setClickThrough(true);
          w.handle.hide();
        }
        this.shown = false;
        this.overBarOn = undefined;
        this.o.ui.hideTray();
        this.layout(null);
      }
      return;
    }
    this.ensureWindows();
    // The pill moved to another display while the pointer was on it: its page drops it without a "left", so the window that took clicks
    // for it goes back to click-through here (else it would eat the owner's own clicks on that display until Claude stopped).
    if (this.overBarOn !== undefined && this.overBarOn !== model.barDisplayId) {
      this.windows.get(this.overBarOn)?.handle.setClickThrough(true);
      this.overBarOn = undefined;
    }
    const theme = this.o.ui.theme();
    for (const w of this.windows.values()) w.handle.send({ model, display: w.display, theme });
    if (!this.shown) {
      for (const w of this.windows.values()) w.handle.showInactive();
      this.shown = true;
    }
    this.o.ui.showTray(TRAY_TITLE[model.phase], trayTooltip(model), {
      stop: () => this.o.onStop(),
      ...(model.conversationId ? { showSession: () => this.o.ui.showSession(model.conversationId!) } : {}),
    });
    this.layout(this.helperStopBar(model));
  }

  /** The rect the helper refuses as the Stop pill: the open card's while the pointer is on it, else the collapsed pill's. */
  private helperStopBar(model: OverlayModel): ComputerRect {
    return this.overBarOn === model.barDisplayId ? stopPillOpenRect(model.stopBar) : model.stopBar;
  }

  private layout(stopBar: ComputerRect | null): void {
    const windowIds = [...this.windows.values()].map((w) => w.handle.windowNumber()).filter((n): n is number => typeof n === 'number');
    const key = JSON.stringify([windowIds, stopBar]);
    if (key === this.lastLayoutKey) return;
    this.lastLayoutKey = key;
    this.o.onLayout?.({ windowIds, stopBar });
  }

  private ensureWindows(): void {
    if (!this.stopDisplays) {
      this.stopDisplays = this.o.ui.onDisplaysChanged(() => this.rebuild());
    }
    const displays = this.o.ui.displays();
    const ids = new Set(displays.map((d) => d.id));
    for (const [id, w] of this.windows) {
      if (!ids.has(id)) {
        w.handle.destroy();
        this.windows.delete(id);
      }
    }
    for (const d of displays) {
      const display: OverlayDisplay = { id: d.id, bounds: d.bounds, workArea: d.workArea };
      const existing = this.windows.get(d.id);
      if (existing) {
        if (JSON.stringify(existing.display) !== JSON.stringify(display)) {
          existing.display = display;
          existing.handle.setBounds(display.bounds);
        }
        continue;
      }
      const handle = this.o.ui.createOverlay(display);
      handle.setClickThrough(true);
      this.windows.set(d.id, { handle, display });
      if (this.shown) handle.showInactive();
    }
  }

  /** Displays were added, removed or changed: one window per display again, and the pill re-placed. */
  private rebuild(): void {
    if (this.disposed || this.windows.size === 0) return;
    this.ensureWindows();
    if (this.input.phase !== 'off') this.push();
  }
}

function trayTooltip(model: OverlayModel): string {
  const what = model.phase === 'viewing' ? 'can see apps on your Mac' : model.phase === 'paused' ? 'is paused' : 'is using your Mac';
  return `Claude ${what}${model.sessionTitle ? ` · ${model.sessionTitle}` : ''}`;
}
