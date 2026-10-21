// MuxCode main process bootstrap (docs/ARCHITECTURE.md §1, §5.10): single instance, the windows (the main window and the session windows,
// made by windows/appWindow.ts and kept by windows/manager.ts; frames persisted), the application menu, the service graph
// (src/main/services.ts) behind IPC, and the quit sequence.

// FIRST, before any other module of main runs: a packaged MuxCode started with a switch or variable that would run someone else's code
// in it exits here, and a clean one ignores SIGUSR1 (launchGuard.ts, §5.21 "The Electron fuses", TF 5.17 F8–F9). Keep it the first import.
import './launchGate';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, safeStorage, screen,
  session, shell, systemPreferences, Tray, webContents, type IpcMainInvokeEvent, type OpenDialogOptions, type OpenDialogReturnValue,
} from 'electron';
import { OVERLAY_REQUEST_CHANNEL } from '@shared/computer';
import { EVENT_CHANNEL, IPC_CHANNELS, splitChannel, type MenuAction, type MuxEvent, type MuxHandlers } from '@shared/ipc';
import { DEFAULT_UI_SCALE, MAX_UI_SCALE, MIN_UI_SCALE, nearestZoomStep } from '@shared/zoom';
import { chromeLikeUserAgent, createOffscreenCapturer } from './agents/offscreenCapturer';
import { snapshotTestOverride, type PageCapturer } from './agents/PageSnapshots';
import { snapshotResponse } from './agents/snapshotProtocol';
import { createJsonFileKeychain } from './claude/keychain';
import { createElectronOverlay, isOverlayUrl } from './computer/electronOverlay';
import { ownFusesReader } from './computer/fuses';
import { selectHelper } from './computer/helperPaths';
import { armExitWatchdog } from './exitWatchdog';
import { assertExternalUrl } from './ipc/handlers';
import { createEventSender, registerIpc } from './ipc/register';
import { buildAppMenuTemplate, buildDockMenuTemplate, type MenuWindowKind } from './menu';
import { homeDir, userDataDir } from './paths';
import { createQuitSequence } from './quitSequence';
import { createServices, type Services, type WindowsAudience } from './services';
import { electronNotificationHost, launchNotificationTarget, type NotificationTarget } from './sessions/notifier';
import { TOOL_IMAGE_SCHEME } from './sessions/toolImages';
import { JsonStore } from './store/jsonStore';
import { applyUiScale, holdUiScale } from './uiScale';
import {
  lastProjectWindowSize, lastSessionWindowSize, migrateWindowState, projectWindowRecord, restoreBounds, sessionWindowRecord, withMainFrame,
  withProjectRecord, withSessionRecord, type WindowStateFile,
} from './windowState';
import { createAppWindow, type AppWindowEnv, type AppWindowSpec, type ShowMode } from './windows/appWindow';
import { hears, startupAudience } from './windows/audience';
import { createWindowManager, type ManagedWindow } from './windows/manager';

app.setName('MuxCode');

// Tool-result images (screenshots) load from muxcode-image://tool/<file> (sessions/toolImages.ts), and page snapshots from
// muxcode-image://snapshot/<id>.jpg (agents/snapshotProtocol.ts, §5.8f). Privileges must be registered before the app is ready; the
// handler is installed in whenReady. corsEnabled: the Office draws page snapshots into a WebGL texture, which needs a CORS-mode load
// the app's origin is allowed to read (plain <img> loads of tool images are no-cors and unaffected).
protocol.registerSchemesAsPrivileged([{ scheme: TOOL_IMAGE_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } }]);

// Tests (and anyone who wants an isolated instance) point Electron's own userData at a temp dir.
// Must happen before requestSingleInstanceLock(), which is scoped to the userData dir.
if (process.env.MUXCODE_USER_DATA) {
  app.setPath('userData', process.env.MUXCODE_USER_DATA);
}

const DEV = !app.isPackaged;
/**
 * An isolated instance run from the checkout (MUXCODE_HOME in an unpackaged build: what the E2E harness launches) shows its windows
 * without activating MuxCode, and never focuses one: a test run must not take the keyboard from the app the owner is typing in. Nothing
 * there needs the OS focus — Playwright drives the page over CDP and emulates its focus (`Emulation.setFocusEmulationEnabled`, so
 * `document.hasFocus()`, focus events and `:focus` work as in a focused window). A normal launch shows and focuses as it always has.
 */
const NEVER_ACTIVATE = DEV && !!process.env.MUXCODE_HOME;
// Dev-only preview: MUXCODE_PREVIEW_MOCK=<scenario> runs the UI on the in-memory mock (src/renderer/src/mock) and builds no services.
const previewMock = DEV ? process.env.MUXCODE_PREVIEW_MOCK || undefined : undefined;
const devUrl = DEV ? process.env.ELECTRON_RENDERER_URL || undefined : undefined;
const rendererIndex = path.join(__dirname, '../renderer/index.html');
// §5.8f: the E2E journey serves its pages on 127.0.0.1. Only unpackaged, only with MUXCODE_E2E=1 (or NODE_ENV=test), and loopback only.
const snapshotAllowLocal = snapshotTestOverride(process.env, app.isPackaged);
if (snapshotAllowLocal) console.warn('[muxcode] page snapshots may load loopback pages (MUXCODE_SNAPSHOT_ALLOW_LOCAL, tests only)');
/**
 * MuxCode's own Electron fuses (§5.21, Settings' "Electron fuses" cell), read from the framework on disk: a packaged build starts the read
 * now, while that is still the framework this process was started from (an update copied over a running MuxCode would otherwise be read
 * for it); dev and E2E read on first use (fuses.ts ownFusesReader).
 */
const ownFuses = ownFusesReader(process.execPath, app.isPackaged);
/** The off-screen page capturer (§5.8f), created in whenReady; none on the preview mock. */
let pageCapturer: PageCapturer | undefined;

// DESIGN §2 `bg` tokens (globals.css --mux-bg), so the window never flashes a different colour before the renderer paints.
const DARK_BG = '#16181C';
const LIGHT_BG = '#FAFAF9';
/** The quit sequence gets this long before the app exits anyway (a hung CLI or git must not keep MuxCode open). */
const QUIT_TIMEOUT_MS = 10_000;
/**
 * A quit gives its windows this long to close or refuse (quitSequence.ts). Chromium closes a window whose renderer does not answer
 * after about a second by itself, except while a debugger is attached; Electron then calls the window unresponsive after 5 s, so do we.
 */
const QUIT_ANSWER_TIMEOUT_MS = 5_000;
/** Once every window has closed, Electron's own shutdown gets this long before the exit watchdog ends the process (exitWatchdog.ts). */
const EXIT_GRACE_MS = 5_000;

/** The notification whose click launched the app, until the main window exists (app 'ready' launchInfo, §5.8b). */
let launchTarget: NotificationTarget | undefined;
let services: Services | undefined;
/** Set in whenReady: resolves with the services (undefined on the preview mock); rejects with a startup failure. */
let servicesReady: Promise<Services | undefined> | undefined;
let windowState: JsonStore<WindowStateFile> | undefined;

/**
 * Quit sequence (§5.10, quitSequence.ts): the windows are asked first — each page's beforeunload, where unsaved edits call the quit off —
 * and only once every window has closed does anything stop: the services (bounded by QUIT_TIMEOUT_MS), then the final will-quit flushes
 * the DOM storage and arms the exit watchdog. A quit called off stops nothing and arms nothing. The session windows are asked one pass
 * ahead of the main window, so one that calls the quit off never finds the main window closed.
 */
const quitSequence = createQuitSequence({
  quit: () => app.quit(),
  windows: () => BrowserWindow.getAllWindows(),   // all of them, snapshot windows too: a window that never answers is destroyed
  // While the main window is open, the session and project windows answer first: the main window keeps its page (drafts, route,
  // terminals) and its desktop unless none of them can call the quit off any more. With no main window there is nothing to keep: all at once.
  firstPass: () => (windows.main() ? BrowserWindow.getAllWindows().filter((w) => {
    if (w.isDestroyed()) return false;
    const kind = windowRegistry.roleOf(ownerOf(w))?.kind;
    return kind === 'session' || kind === 'project';
  }) : []),
  // Every app window's frame, each kind into its own part of the file (never the off-screen page-snapshot windows, §5.8f), and from now
  // on what the quit closes is noted.
  onAsk: () => windows.quitAsked(),
  // A page said no: what the quit closed is put back (the sessions in the main window, a main window it closed made again inactive).
  onCalledOff: () => windows.quitCalledOff(),
  async stop() {
    const s = services ?? (servicesReady ? await Promise.race([servicesReady.catch(() => undefined), delay(QUIT_TIMEOUT_MS / 2)]) : undefined);
    await Promise.allSettled([s?.dispose(), windowState?.flush()]);
  },
  // Every window has closed and everything has stopped. What MuxCode keeps is on disk already; the renderer's localStorage is written now
  // too, rather than somewhere inside Electron's own shutdown. That shutdown can stall for over a minute on a Mac whose every core is busy,
  // with no JS of ours left to notice: the exit watchdog ends the process if it is still here EXIT_GRACE_MS from now (exitWatchdog.ts).
  onExit: () => {
    try {
      session.defaultSession.flushStorageData();
    } catch {
      /* no session: nothing to write */
    }
    armExitWatchdog(EXIT_GRACE_MS);
  },
  answerTimeoutMs: QUIT_ANSWER_TIMEOUT_MS,
  stopTimeoutMs: QUIT_TIMEOUT_MS,
  log: (message, err) => console.error(message, err),
});

/**
 * How a window is made (windows/appWindow.ts): one factory for the main window and the session windows, so a session window has every
 * piece of the main window's hardening, NEVER_ACTIVATE included.
 */
const appWindowEnv: AppWindowEnv = {
  BrowserWindow,
  preload: path.join(__dirname, '../preload/index.js'),
  rendererIndex,
  ...(devUrl ? { devUrl } : {}),
  ...(previewMock ? { previewMock } : {}),
  neverActivate: NEVER_ACTIVATE,
  background: windowBackground,
  // The saved scale now, and again when the page commits: Chromium drops a zoom set before the first navigation (uiScale.ts), and the
  // services may have started — with the setting then — in between.
  holdUiScale: (win) => holdUiScale(win, currentUiScale),
  openLink(url) {
    try {
      void shell.openExternal(assertExternalUrl(url));
    } catch {
      /* refused scheme */
    }
  },
  // The page refused to close (unsaved edits): during a quit, that calls the quit off (quitSequence.ts).
  pageRefused: (event) => quitSequence.pageRefused(event),
};

/** A BrowserWindow as the window manager sees it. */
function managed(win: BrowserWindow): ManagedWindow {
  const owner = String(win.webContents.id);
  return {
    owner,
    isDestroyed: () => win.isDestroyed(),
    isVisible: () => win.isVisible(),
    isMinimized: () => win.isMinimized(),
    isFocused: () => win.isFocused(),
    isMaximized: () => win.isMaximized(),
    isFullScreen: () => win.isFullScreen(),
    show: () => win.show(),
    showInactive: () => win.showInactive(),
    focus: () => win.focus(),
    restore: () => win.restore(),
    close: () => win.close(),
    destroy: () => win.destroy(),
    getBounds: () => win.getBounds(),
    getNormalBounds: () => win.getNormalBounds(),
    setDocumentEdited: (edited) => win.setDocumentEdited(edited),
    reload: () => win.webContents.reload(),
    setFocusable: (focusable) => win.setFocusable(focusable),
    send: (e) => sendEvent(win, e),
  };
}

/** The main window's frame as it was saved: its bounds while a display still shows its title bar (else only its size), and zoomed. */
function mainWindowSpec(show: ShowMode): AppWindowSpec {
  const saved = windowState?.get();
  const bounds = restoreBounds(saved?.bounds, screen.getAllDisplays().map((d) => d.workArea));
  return { kind: 'main', bounds, ...(saved?.maximized ? { maximized: true } : {}), show };
}

/**
 * The windows (windows/manager.ts, §5.10 session windows): the main window and each session's own window, which window holds which
 * session, where a new one opens, and what happens when one closes, crashes or fails to load.
 */
const windows = createWindowManager({
  createWindow: (spec, hooks) => managed(createAppWindow(appWindowEnv, spec.kind === 'main' ? mainWindowSpec(spec.show) : spec, hooks)),
  neverActivate: NEVER_ACTIVATE,
  quitPhase: () => quitSequence.phase(),
  services: () => services,
  describe(conversationId) {
    const c = services?.store.getConversation(conversationId);
    if (!c) return undefined;
    const project = services?.store.getProject(c.projectId)?.name;
    return { title: c.title, ...(project ? { project } : {}) };
  },
  // Project windows (§5.10): a project's name, a session's project, and the sessions that go with it.
  describeProject(projectId) {
    const p = services?.store.getProject(projectId);
    return p ? { name: p.name } : undefined;
  },
  projectOf: (conversationId) => services?.store.getConversation(conversationId)?.projectId,
  sessionsOf: (projectId) => (services?.store.getProject(projectId) ? services.store.listConversations(projectId).map((c) => c.id) : []),
  cursor: () => screen.getCursorScreenPoint(),
  workAreas: () => screen.getAllDisplays().map((d) => d.workArea),
  // Each kind of window writes only its own part of window-state.json (windowState.ts).
  records: {
    session: (conversationId) => (windowState ? sessionWindowRecord(windowState.get(), conversationId) : undefined),
    lastSize: () => (windowState ? lastSessionWindowSize(windowState.get()) : undefined),
    saveSession: (record) => windowState?.update((file) => withSessionRecord(file, record)),
    saveMain: (frame) => windowState?.update((file) => withMainFrame(file, frame)),
    project: (projectId) => (windowState ? projectWindowRecord(windowState.get(), projectId) : undefined),
    lastProjectSize: () => (windowState ? lastProjectWindowSize(windowState.get()) : undefined),
    saveProject: (record) => windowState?.update((file) => withProjectRecord(file, record)),
  },
  mainLoaded: (win) => {
    if (services) sendStartupNotices(win, services);   // the main window only (startupAudience), at every load of its page
  },
  // A session window's session went (or came back) while the window stayed: its menu's Move Back greys (or comes back).
  menuChanged: () => syncMenuKind(),
  // The owner's spike (owner-checklist S11): no other MuxCode window may become key while a session window closes. Off unless asked for
  // in a build from the checkout.
  keepDesktopOnClose: DEV && process.env.MUXCODE_KEEP_DESKTOP_ON_CLOSE === '1',
});
/**
 * Which window hosts which session (windows/registry.ts, §5.10 session windows). The events' audience asks it who is main and which window
 * a session is out in.
 */
const windowRegistry = windows.registry;

/** Renderer permissions (Electron session permission handlers) the app grants: everything else is denied. */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write']);

function isAllowedPermission(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission);
}

/**
 * The app's own windows: every BrowserWindow but the off-screen page-snapshot ones (§5.8f), which Electron counts too. Everything that
 * enumerates windows — events, UI scale, theme, window state, notification clicks — goes through this.
 */
function appWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && !pageCapturer?.owns(w.webContents) && !isOverlayWindow(w));
}

/** A computer-control overlay window (§5.21): never an app window — no events, zoom, theme, window state or notification target. */
function isOverlayWindow(w: BrowserWindow): boolean {
  return !!services?.computer.ownsOverlay(w.webContents.id);
}

/** The focused app window (a snapshot window is never focusable, but is never taken for one either). */
function focusedAppWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  return focused && !focused.isDestroyed() && !pageCapturer?.owns(focused.webContents) && !isOverlayWindow(focused) ? focused : null;
}

/** The focused app window's owner key; null when none of MuxCode's windows has the focus (always, under NEVER_ACTIVATE). */
function focusedOwner(): string | null {
  const win = focusedAppWindow();
  return win ? ownerOf(win) : null;
}

/** A window's owner key: its webContents id, as HandlerScope and the window registry name it. */
function ownerOf(win: BrowserWindow): string {
  return String(win.webContents.id);
}

/** The app window an owner key names; null for a phone's (`remote:…`), a window that has gone, an overlay or a snapshot window. */
function appWindowOf(owner: string | null): BrowserWindow | null {
  if (owner === null || !/^\d+$/.test(owner)) return null;
  const contents = webContents.fromId(Number(owner));
  const win = contents && !contents.isDestroyed() ? BrowserWindow.fromWebContents(contents) : null;
  return win && appWindows().includes(win) ? win : null;
}

/**
 * An open panel as a sheet on `win` (§5.10: the window that asked, or the one holding the session), never on whichever window has the
 * focus, which with session windows may be on another desktop. With no such window (it closed meanwhile) it stands on its own.
 */
function showOpenPanel(win: BrowserWindow | null, options: OpenDialogOptions): Promise<OpenDialogReturnValue> {
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
}

/**
 * §5.10 Who hears what: what index.ts knows about its windows (who is main, who has the focus, which window a session is out in). The
 * services add what the scopes know (Services.eventAudience). Getters: the focus is read only for an event that asks for it.
 */
const windowsAudience: WindowsAudience = {
  get main() {
    return windowRegistry.mainOwner();
  },
  get focused() {
    return focusedOwner();
  },
  sessionWindowOf: (conversationId) => windowRegistry.hostOf(conversationId),
  projectWindowOf: (conversationId) => windowRegistry.projectWindowOf(conversationId),
};

/**
 * The page's origin as a CORS request from the app sends it (§5.8f snapshot images): the dev server's origin, or for the built app's
 * file:// page 'null' (an opaque origin) — 'file://' is accepted too.
 */
function isAppOrigin(origin: string): boolean {
  if (devUrl) {
    try {
      return origin === new URL(devUrl).origin;
    } catch {
      return false;
    }
  }
  return origin === 'null' || origin === 'file://';
}

function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? DARK_BG : LIGHT_BG;
}

/** Apply a scale to every window and grey out the menu item that has nowhere left to go. */
function applyUiScaleEverywhere(raw: number | undefined): void {
  // Always snap before applying: setZoomFactor takes whatever it is given, so an unsnapped value would leave the window and
  // AppSettings disagreeing about what the scale is.
  const scale = nearestZoomStep(raw ?? DEFAULT_UI_SCALE);
  for (const win of appWindows()) applyUiScale(win, scale);
  greyZoomItems(scale);
}

/** Zoom In / Zoom Out greyed at the ends of the ladder, on the application menu as it is now (installMenu rebuilds it). */
function greyZoomItems(scale: number): void {
  const menu = Menu.getApplicationMenu();
  const zoomIn = menu?.getMenuItemById('zoomIn');
  if (zoomIn) zoomIn.enabled = scale < MAX_UI_SCALE;
  const zoomOut = menu?.getMenuItemById('zoomOut');
  if (zoomOut) zoomOut.enabled = scale > MIN_UI_SCALE;
}

/**
 * The saved scale, read straight off disk before the window exists. `startServices()` probes the CLI binary before it resolves, so
 * waiting for it would paint the first frame at 100 % and then visibly jump on every launch. windowState is loaded here for the
 * same reason. Any failure just means the default; startServices applies the real value a moment later either way.
 */
function savedUiScale(): number {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'settings.json'), 'utf8'));
    return nearestZoomStep(raw && typeof raw === 'object' ? (raw as { uiScale?: unknown }).uiScale : undefined);
  } catch {
    return DEFAULT_UI_SCALE;
  }
}

/** The scale a window should show now: the services' setting once they exist, else the one saved on disk (uiScale.ts holdUiScale). */
function currentUiScale(): number {
  return services ? nearestZoomStep(services.settings().uiScale) : savedUiScale();
}

/** The renderer page this app loads (dev server origin, or out/renderer/index.html); anything else is not trusted. */
function isAppUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (devUrl) return u.origin === new URL(devUrl).origin;
    return u.protocol === 'file:' && path.normalize(fileURLToPath(u)) === path.normalize(rendererIndex);
  } catch {
    return false;
  }
}

/** IPC only from the main frame of one of our windows showing the app page (§5.10). */
function isTrustedSender(e: IpcMainInvokeEvent): boolean {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || win.isDestroyed()) return false;
  const frame = e.senderFrame;
  const main = e.sender.mainFrame;
  if (!frame || frame.processId !== main.processId || frame.routingId !== main.routingId) return false;
  return isAppUrl(frame.url);
}

/**
 * The overlay's own IPC (§5.21): only from the main frame of one of computer control's overlay windows, showing the overlay page. The
 * app's windows cannot reach it, and the overlay cannot reach the app's channels (isTrustedSender refuses its URL).
 */
function isOverlaySender(e: IpcMainInvokeEvent): boolean {
  if (!services?.computer.ownsOverlay(e.sender.id)) return false;
  const frame = e.senderFrame;
  const main = e.sender.mainFrame;
  if (!frame || frame.processId !== main.processId || frame.routingId !== main.routingId) return false;
  return isOverlayUrl(frame.url, { devUrl, rendererDir: path.dirname(rendererIndex) });
}

/** Handlers for a sender. Until the services exist, calls wait for them (a startup failure rejects with its message). */
function resolveHandlers(e: IpcMainInvokeEvent): MuxHandlers {
  const owner = String(e.sender.id);
  return services ? services.handlersFor(owner) : waitingHandlers(owner);
}

function waitingHandlers(owner: string): MuxHandlers {
  const api: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {};
  for (const channel of IPC_CHANNELS) {
    const { group, method } = splitChannel(channel);
    (api[group] ??= {})[method] = async (...args: unknown[]) => {
      const s = await servicesReady;
      if (!s) throw new Error('MuxCode services are not running (preview mock)');
      const target = s.handlersFor(owner)[group] as unknown as Record<string, (...a: unknown[]) => unknown>;
      return target[method]!.apply(target, args);
    };
  }
  return api as unknown as MuxHandlers;
}

async function startServices(): Promise<Services> {
  const home = homeDir();
  // An isolated instance (MUXCODE_HOME, e.g. E2E) must not run the real user's rc files, and a test keychain replaces the login
  // keychain there (unpackaged builds only): ARCHITECTURE §0 rule 8.
  const isolated = !!process.env.MUXCODE_HOME;
  const keychainFile = DEV ? process.env.MUXCODE_KEYCHAIN_FILE || undefined : undefined;
  const pickOptions: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] };
  // Notifications (§5.8b). Only the Electron pieces are passed in — Notification, the focused window, and the dock badge and bounce
  // (macOS only: `app.dock` is undefined elsewhere) — so the decisions themselves stay free of electron and unit-testable.
  // The window list it sees is the app's own (appWindows): a page-snapshot window is neither a focused app nor one to show. A turn or an
  // alert stays quiet while the window holding its session is focused (§5.10: its own window, else main), and a click raises that window.
  const notificationHost = electronNotificationHost(
    {
      Notification, BrowserWindow: { getAllWindows: appWindows, getFocusedWindow: focusedAppWindow }, dock: app.dock,
      focusedHolds: (conversationId) => {
        const focused = focusedAppWindow();
        return !!focused && windowRegistry.hostOwner(conversationId) === ownerOf(focused);
      },
      // The Settings "Test" sample, which goes nowhere: the main window, where Settings is (never whichever window comes first).
      focusApp: () => void windows.showMainWindow(),
    },
    (target) => windows.openTarget(target),
  );
  const s = await createServices({
    home,
    userData: userDataDir(),
    electron: {
      appVersion: app.getVersion(),
      platform: process.platform,
      openExternal: (url) => shell.openExternal(url),
      async pickDirectory(owner) {
        const r = await showOpenPanel(appWindowOf(owner), pickOptions);
        return r.canceled ? null : r.filePaths[0] ?? null;
      },
      revealPath: (p) => shell.showItemInFolder(p),
      copyText: (text) => clipboard.writeText(text),
      trashItem: (p) => shell.trashItem(p),
      // The in-app browser (§5.19a): the page's clipboard is the Mac's, its file chooser MuxCode's own panel, and the headless Chrome
      // renders at the display's scale so frames are 1:1 on a Retina panel (TF 5.14).
      // Electron 44's clipboard is the W3C-shaped async API (readText / read / write of ClipboardItems): no readHTML, no sync write.
      async readClipboard() {
        const text = await clipboard.readText().catch(() => '');
        let html = '';
        try {
          const item = (await clipboard.read()).find((i) => i.types.includes('text/html'));
          const blob = item ? await item.getType('text/html') : undefined;
          if (blob instanceof Blob) html = await blob.text();
        } catch {
          // no HTML on the clipboard: text only
        }
        return { text, html };
      },
      writeClipboard: (c) => clipboard.write([new ClipboardItem(c.html ? { 'text/plain': c.text, 'text/html': c.html } : { 'text/plain': c.text })]),
      async pickFiles(o) {
        const options: OpenDialogOptions = { properties: o.multiple ? ['openFile', 'multiSelections'] : ['openFile'] };
        const r = await showOpenPanel(appWindowOf(windowRegistry.hostOwner(o.conversationId)), options);
        return r.canceled || r.filePaths.length === 0 ? null : r.filePaths;
      },
      displayScale: () => Math.min(2, Math.max(1, Math.round(Math.max(1, ...screen.getAllDisplays().map((d) => d.scaleFactor))))),
      // Remote control's only secrets on disk: the Mac's static private key and the device registry (docs/REMOTE.md §4.4). This is
      // safeStorage, backed by the login keychain, protecting MuxCode's *own* blob — it never reads a Claude keychain item, and
      // CLAUDE.md's attribute-only rule is untouched. Losing the blob forces every device to re-pair, which the UI says out loud.
      encryptSecret(plain: string): string {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('This Mac cannot store remote-control keys securely yet.');
        return safeStorage.encryptString(plain).toString('base64');
      },
      decryptSecret(cipher: string): string {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('This Mac cannot read its stored remote-control keys.');
        return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
      },
      // Session windows (§5.10): the BrowserWindows, where they open, which one holds a session, and the carries between them.
      windows: windows.binding,
    },
    ...(isolated ? { baseEnv: { ...process.env } } : {}),
    ...(keychainFile ? { keychain: createJsonFileKeychain(keychainFile) } : {}),
    notificationHost,
    ...(pageCapturer ? { pageCapturer, snapshotAllowLocal } : {}),
    // Computer control (§5.21): which helper (a packaged build: the one inside this app, whatever the environment says), the overlay
    // windows and the menu-bar item, and MuxCode's OWN grants, read without ever prompting — both must stay false.
    computer: {
      selection: () => selectHelper({ isPackaged: app.isPackaged, execPath: process.execPath, devRoot: path.resolve(__dirname, '../..'), home, env: process.env }),
      ui: createElectronOverlay({
        electron: { BrowserWindow, Tray, Menu, nativeImage, nativeTheme, screen },
        preload: path.join(__dirname, '../preload/overlay.js'),
        ...(devUrl ? { devUrl } : {}),
        rendererDir: path.dirname(rendererIndex),
        hidden: DEV && process.env.MUXCODE_COMPUTER_OVERLAY === 'hidden',
        // The tray's "Show session…": the window that holds it, raised (an act of the owner), never a second view of it in main.
        showSession: (conversationId) => void windows.focusHost(conversationId),
        log: (line) => console.warn(line),
      }),
      muxcodeHolds: () => ({
        screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
        accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      }),
      // The fuses of the binary this is: closed in a packaged build (build/fuses.cjs), open in the stock dev and E2E Electron. A packaged
      // MuxCode clicks only while they read closed (§5.21, owner decision 3's belt and braces beside the release helper's own check).
      ownFuses,
      packaged: app.isPackaged,
    },
    // Native UI (menus, dialogs, the traffic lights and the window background) follows the app theme setting.
    onSettingsChanged: (settings) => {
      nativeTheme.themeSource = settings.theme;
      applyUiScaleEverywhere(settings.uiScale);
    },
  });
  nativeTheme.themeSource = s.settings().theme;
  applyUiScaleEverywhere(s.settings().uiScale);
  services = s;
  // Each event to the windows that need it (§5.10 Who hears what): a terminal's bytes to the window holding it, a session's transcript to
  // main and its own window, frames and agent activity to their watchers, a notice to the window it is about.
  s.onEvent(createEventSender(() => appWindows().map((w) => ({ owner: ownerOf(w), contents: w.webContents })), (e) => s.eventAudience(e, windowsAudience)));
  // The startup notices (the binary, git) go to the main window only, never again to each session window.
  const startup = startupAudience({ main: windowRegistry.mainOwner() });
  for (const win of windows.windows()) {
    if (windows.isLoaded(win) && hears(startup, win.owner)) sendStartupNotices(win, s);
  }
  // Notifications Notification Center still shows from before this launch open their sessions too. Only once onboarding is done:
  // reading them is what first asks macOS for notification permission, which must not interrupt setup (§5.8b).
  if (s.settings().onboardingComplete) notificationHost.restore();
  s.start();
  return s;
}

function sendStartupNotices(win: Pick<ManagedWindow, 'send'>, s: Services): void {
  for (const n of s.startupNotices()) win.send(n);
}

function sendEvent(win: BrowserWindow, e: MuxEvent): void {
  if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(EVENT_CHANNEL, e);
}

/** The kind of window the application menu was built for (§5.10): the focused window's, main's when none has the focus. */
let menuKind: MenuWindowKind = 'main';
/** The menu was built for a session window whose session is gone (Move Back greyed, windows.menuSessionGone). */
let menuGone = false;
/** The menu was built with Session › Interrupt enabled: the focused window's session has a turn running (windows.menuInterruptible). */
let menuInterruptible = false;
/** Where the focused session window's Move Back goes (windows.menuMoveBackTo): its project's window while that is out, else main. */
let menuMoveBackTo: 'main' | 'project' = 'main';

/**
 * The application menu, for the focused window's kind. Each action is routed by the window manager (menuRoute): to the focused window,
 * the app's own pages to the main window, and in a session window Open in New Window is Move Back to Main Window. The focused window is
 * read when the item is chosen, never an off-screen snapshot window (§5.8f).
 */
function installMenu(): void {
  const template = buildAppMenuTemplate({
    appName: 'MuxCode',
    dev: DEV,
    window: menuKind,
    sessionGone: menuGone,
    interruptible: menuInterruptible,
    moveBackTo: menuMoveBackTo,
    // Session › Open in New Window: the main window's page pops its session out (DESIGN §6.20). The preview mock has no windows to open.
    sessionWindows: !previewMock,
    send: (action: MenuAction) => windows.runMenuAction(action, focusedOwner()),
    showMainWindow: () => void windows.showMainWindow(),
    moveBack: () => windows.moveBack(focusedOwner()),
    openExternal: (url) => void shell.openExternal(url),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  greyZoomItems(nearestZoomStep(currentUiScale()));
}

/**
 * Rebuilds the application menu when the focused window's kind changes: a menu item's label cannot change once it is built, and the
 * Session item reads Open in New Window in the main window and Move Back to Main Window in a session window — greyed in the window of a
 * session that is gone — and Interrupt is greyed while the focused window's session runs no turn (the manager says when either changes
 * without a change of focus: menuChanged).
 */
function syncMenuKind(): void {
  const owner = focusedOwner();
  const kind = windows.menuKind(owner);
  const gone = windows.menuSessionGone(owner);
  const interruptible = windows.menuInterruptible(owner);
  const moveBackTo = windows.menuMoveBackTo(owner);
  if (kind === menuKind && gone === menuGone && interruptible === menuInterruptible && moveBackTo === menuMoveBackTo) return;
  menuKind = kind;
  menuGone = gone;
  menuInterruptible = interruptible;
  menuMoveBackTo = moveBackTo;
  installMenu();
}

nativeTheme.on('updated', () => {
  for (const w of appWindows()) w.setBackgroundColor(windowBackground());
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // A second launch raises the window the owner used last (else the main window, made when closed): never main for its own sake (§5.10).
  app.on('second-instance', () => {
    if (app.isReady()) windows.secondInstance();
  });

  // A click on one of MuxCode's notifications that LAUNCHED the app: Electron hands it over only here, as 'ready's launchInfo, not as a
  // click (§5.8b). Delivered once the main window exists — whichever of this and the whenReady callback runs first.
  app.once('ready', (_event, launchInfo) => {
    const target = launchNotificationTarget(launchInfo);
    if (!target) return;
    if (windows.main()) windows.openTarget(target);
    else launchTarget = target;
  });

  app.whenReady().then(async () => {
    // A quit that got past asking before the app was ready (a SIGTERM at launch) has already stopped: start nothing behind it.
    if (quitSequence.committed()) return;
    app.setAboutPanelOptions({ applicationName: 'MuxCode', applicationVersion: app.getVersion() });
    // Electron grants renderer permission requests by default. The app needs none (clipboard and notifications go through main), except
    // the sanitized clipboard write the preview mock uses (no more than app.copyText already allows).
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(isAllowedPermission(permission)));
    session.defaultSession.setPermissionCheckHandler((_contents, permission) => isAllowedPermission(permission));
    protocol.handle(TOOL_IMAGE_SCHEME, async (request) => {
      const s = services ?? await servicesReady?.catch(() => undefined);
      // §5.8f page snapshots, from memory, CORS-readable by the app's own origin only.
      const snapshots = s?.pageSnapshots;
      const snap = snapshotResponse(request.url, request.headers.get('origin'), snapshots ? { image: (id) => snapshots.image(id) } : undefined, isAppOrigin);
      if (snap) return snap;
      const file = s ? await s.toolImages.fileFor(request.url) : undefined;
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response('Not found', { status: 404 });
    });
    // §5.8f: the locked-down off-screen browser for page snapshots (its session is created on the first capture).
    if (!previewMock) {
      pageCapturer = createOffscreenCapturer({ BrowserWindow, session, app }, { userAgent: chromeLikeUserAgent(app.userAgentFallback) });
    }
    windowState = new JsonStore<WindowStateFile>({
      path: path.join(userDataDir(), 'window-state.json'), defaults: () => ({ version: 1 }), migrate: migrateWindowState,
    });
    await windowState.load().catch(() => undefined);
    installMenu();
    // The menu follows the window with the focus; with none (the last one closed, or another app came forward) it is main's again. A
    // switch between two windows blurs one and focuses the other: the check waits a turn, so it sees where the focus went.
    app.on('browser-window-focus', () => syncMenuKind());
    app.on('browser-window-blur', () => void setImmediate(syncMenuKind));
    // The Dock icon's menu: macOS lists every MuxCode window by title, then Main Window (made when it was closed). Invisible until the
    // icon is right-clicked, so unlike the badge and the bounce an isolated instance (E2E) needs no stub for it.
    app.dock?.setMenu(Menu.buildFromTemplate(buildDockMenuTemplate({ showMainWindow: () => void windows.showMainWindow() })));

    if (previewMock) {
      servicesReady = Promise.resolve(undefined);
    } else {
      servicesReady = startServices();
      servicesReady.catch((err: unknown) => console.error('[muxcode] starting services failed', err));
      registerIpc(ipcMain, resolveHandlers, { isTrustedSender });
      ipcMain.handle(OVERLAY_REQUEST_CHANNEL, (e, request: unknown) => {
        if (!isOverlaySender(e)) throw new Error('Refused');
        services?.computer.overlayRequest(e.sender.id, request);
      });
    }

    windows.createMain();
    if (launchTarget) {
      windows.openTarget(launchTarget);
      launchTarget = undefined;
    }

    powerMonitor.on('resume', () => {
      services?.usage.syncAccounts();
      void services?.routines.check();   // §5.17: a slot missed while asleep runs once now
      void services?.remote.resume();    // REMOTE.md §5.1: the listener is bound again if remote access is still on
    });
    // A sleeping Mac means no remote control (REMOTE.md §9). Every phone is told `bye{reason:'sleep'}` so it can say "Your Mac is
    // asleep" with a last-connected time, rather than showing a spinner that means nothing.
    powerMonitor.on('suspend', () => {
      void services?.remote.suspend();
    });
    // Clicking the Dock icon: the main window when it does not exist or no MuxCode window is on screen, else nothing, so a click never
    // pulls the owner to a window on another desktop. macOS's own hasVisibleWindows is not read: computer control's overlays make it
    // true on every desktop (windows/manager.ts dockClickShowsMain).
    app.on('activate', () => windows.activate());
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Quit sequence (§5.10, quitSequence.ts). before-quit: the windows are about to be asked (a page with unsaved edits calls the quit off
  // before will-quit). The first will-quit: every window has closed, so nothing can call it off any more; it is held while the services
  // stop, and app.quit() runs the final pass, whose will-quit flushes the DOM storage and arms the exit watchdog.
  app.on('before-quit', (event) => quitSequence.beforeQuit(event));
  app.on('will-quit', (event) => quitSequence.willQuit(event));
  // The session windows' pass goes on as each closes (whatever closed it).
  app.on('browser-window-created', (_event, win) => {
    win.once('closed', () => quitSequence.windowClosed(win));
  });
}

function delay(ms: number): Promise<undefined> {
  return new Promise((resolve) => setTimeout(() => resolve(undefined), ms));
}
