// The Electron half of the overlay (docs/ARCHITECTURE.md §5.21, plan §6.1): the transparent, click-through panel windows (one per
// display), the displays, the theme and the "✱ Claude" menu-bar item, behind ComputerUiBindings so overlay.ts stays testable.
//
// Every window is a non-activating `panel`, `focusable: false`, shown only with showInactive(): it never takes the keyboard or brings
// MuxCode forward (noFocusTheft.test.ts scans this folder for anything else). It floats at the screen-saver level on every Space and
// over full-screen apps, stays out of Mission Control, and is content-protected (hidden from other apps' screen capture; the model's
// pictures never include MuxCode at all, because the helper's filter only ever includes the apps a session may see).
//
// MUXCODE_COMPUTER_OVERLAY=hidden (unpackaged builds only, the E2E harness) keeps the windows off screen with their pages still
// painting, so journeys read their DOM without covering the owner's screen.
//
// The pages are drawn at 100 % whatever the UI scale: the windows have a session of their own (OVERLAY_PARTITION). Chromium keeps page
// zoom per host within a session (Electron's same-origin zoom policy), and in dev the overlay page comes from the main window's own host,
// so the main window's zoom (uiScale.ts) zoomed the overlays too — the Stop pill and the outlines, placed in CSS px at global points,
// were pushed towards the bottom-right and off screen at 110 % and above, and drawn about 10 % towards the top-left at 90 %, away from
// the rect the helper refuses (the re-review of the review's fixes; TF 5.17 "The overlay's zoom", measured at a raw zoom factor of
// 1.25; the app's own scale moves in ZOOM_STEPS, 90 % to 150 % in tens). A packaged build's file:// pages were never shared (Chromium keys them by the
// whole address), but the partition holds for both.

import path from 'node:path';
import type { BrowserWindow as BrowserWindowT, Menu as MenuT, NativeImage, Tray as TrayT } from 'electron';
import { OVERLAY_MODEL_CHANNEL, type ComputerRect, type OverlayDisplay, type OverlayView } from '@shared/computer';
import type { ComputerUiBindings, OverlayWindowHandle, TrayMenu } from './overlay';

type ElectronBits = {
  BrowserWindow: typeof BrowserWindowT;
  Tray: typeof TrayT;
  Menu: typeof MenuT;
  nativeImage: { createEmpty(): NativeImage };
  nativeTheme: { shouldUseDarkColors: boolean };
  screen: {
    getAllDisplays(): { id: number; bounds: { x: number; y: number; width: number; height: number }; workArea: { x: number; y: number; width: number; height: number } }[];
    getPrimaryDisplay(): { id: number };
    on(event: 'display-added' | 'display-removed' | 'display-metrics-changed', cb: () => void): unknown;
    off(event: 'display-added' | 'display-removed' | 'display-metrics-changed', cb: () => void): unknown;
  };
};

export interface ElectronOverlayOptions {
  electron: ElectronBits;
  /** out/preload/overlay.js */
  preload: string;
  /** The dev server's origin, else undefined (the built page is file:// out/renderer/overlay.html). */
  devUrl?: string;
  rendererDir: string;
  /** Keep the windows off screen (E2E). */
  hidden: boolean;
  /** "Show session…" in the menu-bar item: the one place computer control brings MuxCode forward, because the owner asked. */
  showSession: (conversationId: string) => void;
  log?: (line: string) => void;
}

const rect = (r: { x: number; y: number; width: number; height: number }): ComputerRect => ({ x: r.x, y: r.y, w: r.width, h: r.height });

/** The page an overlay window loads. */
export function overlayUrl(o: Pick<ElectronOverlayOptions, 'devUrl' | 'rendererDir'>): string {
  if (o.devUrl) return new URL('/overlay.html', o.devUrl).toString();
  return `file://${path.join(o.rendererDir, 'overlay.html')}`;
}

/** Whether a URL is the overlay page this app loads (isOverlaySender's second half). */
export function isOverlayUrl(url: string, o: Pick<ElectronOverlayOptions, 'devUrl' | 'rendererDir'>): boolean {
  try {
    const u = new URL(url);
    if (o.devUrl) return u.origin === new URL(o.devUrl).origin && u.pathname === '/overlay.html';
    return u.protocol === 'file:' && path.normalize(decodeURIComponent(u.pathname)) === path.normalize(path.join(o.rendererDir, 'overlay.html'));
  } catch {
    return false;
  }
}

/** The CoreGraphics window number in Electron's media source id ("window:<n>:0"). */
export function windowNumberOf(mediaSourceId: string): number | undefined {
  const m = /^window:(\d+):/.exec(mediaSourceId);
  return m ? Number(m[1]) : undefined;
}

/**
 * The overlay windows' own session: in memory (no `persist:`), shared with no other window, so no page zoom set elsewhere reaches them
 * (see the header). Its permission requests are all refused (createOverlay): a new session starts with Electron's defaults.
 */
export const OVERLAY_PARTITION = 'muxcode-overlay';

/** The BrowserWindow options every overlay is created with (overlay.test.ts pins them). */
export function overlayWindowOptions(preload: string, bounds: ComputerRect): Electron.BrowserWindowConstructorOptions {
  return {
    type: 'panel', transparent: true, frame: false, hasShadow: false, roundedCorners: false, focusable: false, skipTaskbar: true,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false, paintWhenInitiallyHidden: true,
    enableLargerThanScreen: true, acceptFirstMouse: true, backgroundColor: '#00000000',
    x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h,
    webPreferences: {
      preload, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false,
      partition: OVERLAY_PARTITION,
    },
  };
}

export function createElectronOverlay(o: ElectronOverlayOptions): ComputerUiBindings {
  const { BrowserWindow, Tray, Menu, nativeImage, nativeTheme, screen } = o.electron;
  let tray: TrayT | undefined;

  return {
    displays() {
      const primary = screen.getPrimaryDisplay().id;
      return screen.getAllDisplays().map((d) => ({ id: d.id, bounds: rect(d.bounds), workArea: rect(d.workArea), primary: d.id === primary }));
    },
    onDisplaysChanged(cb) {
      const events = ['display-added', 'display-removed', 'display-metrics-changed'] as const;
      for (const e of events) screen.on(e, cb);
      return () => {
        for (const e of events) screen.off(e, cb);
      };
    },
    theme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
    createOverlay(display: OverlayDisplay): OverlayWindowHandle {
      const win = new BrowserWindow(overlayWindowOptions(o.preload, display.bounds));
      // Its own session (OVERLAY_PARTITION) grants what a page asks for unless told otherwise: the overlay page asks for nothing.
      win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      win.webContents.session.setPermissionCheckHandler(() => false);
      win.setBounds({ x: display.bounds.x, y: display.bounds.y, width: display.bounds.w, height: display.bounds.h });
      win.setAlwaysOnTop(true, 'screen-saver', 1);
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      win.setHiddenInMissionControl(true);
      win.setContentProtection(true);
      win.setIgnoreMouseEvents(true, { forward: true });
      // The page never navigates and never opens anything.
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      let loaded = false;
      let pending: OverlayView | undefined;
      win.webContents.once('did-finish-load', () => {
        loaded = true;
        if (pending && !win.isDestroyed()) win.webContents.send(OVERLAY_MODEL_CHANNEL, pending);
        pending = undefined;
      });
      void win.loadURL(overlayUrl(o)).catch((e: unknown) => o.log?.(`[computer] overlay page did not load: ${e instanceof Error ? e.message : String(e)}`));
      const contentsId = win.webContents.id;
      return {
        windowNumber: () => (win.isDestroyed() ? undefined : windowNumberOf(win.getMediaSourceId())),
        send(view) {
          if (win.isDestroyed()) return;
          if (loaded) win.webContents.send(OVERLAY_MODEL_CHANNEL, view);
          else pending = view;
        },
        setClickThrough(through) {
          if (!win.isDestroyed()) win.setIgnoreMouseEvents(through, { forward: true });
        },
        setBounds(r) {
          if (!win.isDestroyed()) win.setBounds({ x: r.x, y: r.y, width: r.w, height: r.h });
        },
        showInactive() {
          if (!win.isDestroyed() && !o.hidden) win.showInactive();
        },
        hide() {
          if (!win.isDestroyed()) win.hide();
        },
        destroy() {
          if (!win.isDestroyed()) win.destroy();
        },
        contentsId: () => contentsId,
      };
    },
    showTray(title: string, tooltip: string, menu: TrayMenu) {
      // A text-only item: no image to render, and macOS draws the title in the menu bar itself.
      tray ??= new Tray(nativeImage.createEmpty());
      tray.setTitle(title);
      tray.setToolTip(tooltip);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Stop Claude', click: () => menu.stop() },
        ...(menu.showSession ? [{ type: 'separator' as const }, { label: 'Show session…', click: () => menu.showSession?.() }] : []),
      ]));
    },
    hideTray() {
      tray?.destroy();
      tray = undefined;
    },
    showSession: (conversationId) => o.showSession(conversationId),
  };
}
