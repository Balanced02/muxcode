// UI scale (AppSettings.uiScale, ⌘+/⌘−/⌘0; docs/ARCHITECTURE.md §5.10). Main owns it: the renderer only writes the setting, main turns it
// into the window's page-zoom factor, so one value drives the shortcut, the menu, Settings and a paired phone alike. Pure: takes anything
// with the part of Electron's BrowserWindow it uses, no electron import (index.ts hands it the real windows).
//
// Electron 44, verified (journey 17): a zoom factor set on a new window before its page loads does not survive the page's first
// navigation — Chromium applies the origin's own zoom when the document commits —, so the window starts at 100 % whatever was set. The
// scale is therefore applied again at every committed main-frame navigation (`did-navigate`: the first load and a reload), with the
// setting as it is then.

/** Native traffic-light height in DIP. Page zoom scales the page, never the window's own native chrome, so this stays fixed. */
export const TRAFFIC_LIGHT_HEIGHT = 14;
/** Their inset from the window's left edge at 100 % (DESIGN §0 R1); it scales with the bar so the gap stays proportional. */
export const TRAFFIC_LIGHT_INSET = 14;
/** globals.css --mux-titlebar-height, in CSS px — so the bar paints TITLEBAR_HEIGHT * scale DIP tall once zoomed. */
export const TITLEBAR_HEIGHT = 40;

/** The part of Electron's BrowserWindow the scale touches. */
export interface ScaledWindow {
  isDestroyed(): boolean;
  webContents: {
    setZoomFactor(factor: number): void;
    on(event: 'did-navigate', listener: (...args: any[]) => void): unknown;
  };
  setWindowButtonPosition(position: { x: number; y: number } | null): void;
}

/** The traffic lights' position for a scale: centred on the zoomed title bar (DESIGN §0 R1 fixes them to a 40 px bar at 100 %). */
export function trafficLightPosition(scale: number): { x: number; y: number } {
  return { x: Math.round(TRAFFIC_LIGHT_INSET * scale), y: Math.round((TITLEBAR_HEIGHT * scale - TRAFFIC_LIGHT_HEIGHT) / 2) };
}

/** Sets the window's page zoom, and on macOS re-centres the native traffic lights on the zoomed title bar. */
export function applyUiScale(win: ScaledWindow, scale: number, platform: NodeJS.Platform = process.platform): void {
  if (win.isDestroyed()) return;
  win.webContents.setZoomFactor(scale);
  // The title bar is part of the page and grows with the zoom; the traffic lights are native and do not, so re-centre them on it.
  // setTrafficLightPosition is gone in Electron 44; setWindowButtonPosition replaces it.
  if (platform === 'darwin') win.setWindowButtonPosition(trafficLightPosition(scale));
}

/**
 * Applies the scale now, and again at every committed navigation of the window's page (the first load included: see the header), with
 * `scaleNow()` read then — the saved setting before the services exist, theirs after.
 */
export function holdUiScale(win: ScaledWindow, scaleNow: () => number, platform: NodeJS.Platform = process.platform): void {
  applyUiScale(win, scaleNow(), platform);
  win.webContents.on('did-navigate', () => applyUiScale(win, scaleNow(), platform));
}
