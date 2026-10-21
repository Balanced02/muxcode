// One factory for every kind of MuxCode window (docs/ARCHITECTURE.md §5.10 session and project windows): the main window, a session's own
// window and a project's own window. Everything that makes a window safe is here once, so a session or project window can never miss a
// piece the main window has:
//   - the sandboxed preload, context isolation, no node integration, no spellcheck;
//   - the hidden-inset title bar with the traffic lights centred on it, and the background of the theme (no flash before paint);
//   - the UI scale applied before the page loads, and again at every committed navigation (uiScale.ts holdUiScale);
//   - links open outside (the page never opens a window of its own), and the page never navigates away from the app;
//   - a page that refuses to close hands its refusal to the quit sequence (quitSequence.ts pageRefused);
//   - the page lifecycle (pageLifecycle.ts): what the window holds is released when its page really goes;
//   - NEVER_ACTIVATE: an isolated instance run from the checkout (E2E) shows every window inactive and never activates MuxCode.
// A session or project window never has a `parent` (a child window follows its parent's desktop), is never visible on all workspaces, and
// never gets a `tabbingIdentifier` (macOS "Prefer tabs" would merge it back into the main window), so each window can live on a desktop of
// its own.
// Type-only electron import: tests hand in a fake BrowserWindow constructor.

import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import type { PageGoneReason } from '../pageLifecycle';
import { trackPageLifecycle } from '../pageLifecycle';
import { trafficLightPosition } from '../uiScale';
import { MIN_PROJECT_WINDOW_SIZE, MIN_SESSION_WINDOW_SIZE, MIN_WINDOW_SIZE, type Rect, type Size } from '../windowState';

/** The main window's title, and the page's own `<title>`: a session window keeps its session's name instead, a project window its project's. */
export const APP_TITLE = 'MuxCode';

/** How a new window comes on screen: `active` takes the keyboard (an act of the owner), `inactive` leaves the focus where it is. */
export type ShowMode = 'active' | 'inactive';

export type AppWindowSpec =
  | { kind: 'main'; bounds: Partial<Rect> & Size; maximized?: boolean; show: ShowMode }
  | { kind: 'session'; conversationId: string; hash: string; bounds: Partial<Rect> & Size; maximized?: boolean; title: string; show: ShowMode }
  | { kind: 'project'; projectId: string; hash: string; bounds: Partial<Rect> & Size; maximized?: boolean; title: string; show: ShowMode };

/** What the window tells whoever made it (windows/manager.ts). */
export interface AppWindowHooks {
  /** Its page finished loading. */
  loaded(): void;
  /** Its page went (pageLifecycle.ts), and why. May run more than once. */
  pageGone(reason: PageGoneReason): void;
  /** Its webContents was destroyed (after pageGone('destroyed')). */
  destroyed(): void;
  /** BrowserWindow 'close': the window is about to close (before the page's beforeunload). */
  closing(): void;
  /** BrowserWindow 'closed'. */
  closed(): void;
  /** Its page refused to close (unsaved edits), and the refusal stands. */
  refused(): void;
  /** It took the focus. */
  focused(): void;
  /** It moved, was resized, zoomed or went in or out of full screen. */
  frameChanged(): void;
}

/** The Electron pieces and app settings the factory needs (index.ts passes Electron's; tests a fake). */
export interface AppWindowEnv {
  BrowserWindow: new (options: BrowserWindowConstructorOptions) => BrowserWindow;
  preload: string;
  /** out/renderer/index.html. */
  rendererIndex: string;
  /** The dev server's URL (unpackaged `npm run dev`); undefined loads rendererIndex. */
  devUrl?: string;
  /** MUXCODE_PREVIEW_MOCK: the main window loads the mock (`?mock=<scenario>`). */
  previewMock?: string;
  /** An isolated instance run from the checkout (E2E): never activate MuxCode (§5.10). */
  neverActivate: boolean;
  /** The theme's `bg` token (DESIGN §2), painted before the page. */
  background(): string;
  /** uiScale.holdUiScale with the current scale. */
  holdUiScale(win: BrowserWindow): void;
  /** A link the page opened: to the default browser, scheme-checked (http, https, mailto). */
  openLink(url: string): void;
  /** quitSequence.pageRefused. */
  pageRefused(event: { preventDefault(): void; readonly defaultPrevented?: boolean }): void;
}

const FRAME_EVENTS = ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const;

/**
 * The page's query: `popout=<id>` names a session window, `project=<id>` a project window (the renderer reads it once at boot); `mock`
 * carries the preview mock.
 */
export function pageSearch(spec: Pick<AppWindowSpec, 'kind'> & { conversationId?: string; projectId?: string }, previewMock?: string): string {
  const params = new URLSearchParams();
  if (spec.kind === 'session' && spec.conversationId) params.set('popout', spec.conversationId);
  if (spec.kind === 'project' && spec.projectId) params.set('project', spec.projectId);
  if (previewMock) params.set('mock', previewMock);
  return params.toString();
}

const MIN_SIZE = { main: MIN_WINDOW_SIZE, session: MIN_SESSION_WINDOW_SIZE, project: MIN_PROJECT_WINDOW_SIZE } as const;

export function createAppWindow(env: AppWindowEnv, spec: AppWindowSpec, hooks: AppWindowHooks): BrowserWindow {
  const min = MIN_SIZE[spec.kind];
  const win = new env.BrowserWindow({
    title: spec.kind === 'main' ? APP_TITLE : spec.title,
    ...spec.bounds,
    minWidth: min.width,
    minHeight: min.height,
    show: false,
    titleBarStyle: 'hiddenInset',
    // Native buttons are ~14 px tall: y = (40 px title bar - 14) / 2 centres them on the title-bar controls (DESIGN §0 R1).
    // holdUiScale() below re-centres them whenever the zoomed title bar changes height (uiScale.ts).
    trafficLightPosition: trafficLightPosition(1),
    backgroundColor: env.background(),
    webPreferences: { preload: env.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });

  // The saved scale now, and again when the page commits: Chromium drops a zoom set before the first navigation (uiScale.ts).
  env.holdUiScale(win);

  win.once('ready-to-show', () => {
    if (spec.maximized) win.maximize();
    // show() activates the app on macOS (the window takes the keyboard); showInactive() puts it on screen and leaves the focus alone.
    if (env.neverActivate || spec.show === 'inactive') win.showInactive();
    else win.show();
  });

  for (const event of FRAME_EVENTS) win.on(event as 'resize', () => hooks.frameChanged());
  win.on('close', () => hooks.closing());
  win.on('closed', () => hooks.closed());
  win.on('focus', () => hooks.focused());
  // A session window keeps its session's name in the Window menu, the Dock and macOS Mission Control (a project window its project's):
  // the page's static <title> never replaces it (the page sets a real one of its own, which is let through).
  if (spec.kind !== 'main') {
    win.on('page-title-updated', (event, title) => {
      if (title === APP_TITLE) event.preventDefault();
    });
  }

  const contents = win.webContents;
  // Links open in the default browser (http/https/mailto only); the window itself never navigates away from the app.
  contents.setWindowOpenHandler(({ url }) => {
    env.openLink(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (url !== contents.getURL()) event.preventDefault();
  });
  // The page refused to close (unsaved edits): during a quit, that calls the quit off (quitSequence.ts). Read after every listener has
  // run, as the quit sequence reads it: a refusal something overrode is no refusal.
  contents.on('will-prevent-unload', (event) => {
    env.pageRefused(event);
    queueMicrotask(() => {
      if (!event.defaultPrevented) hooks.refused();
    });
  });
  // Per-window resources (git watch refs, terminals) are released when the page really goes away (§5.10, pageLifecycle.ts).
  trackPageLifecycle(contents, { onPageGone: (reason) => hooks.pageGone(reason), onLoaded: () => hooks.loaded(), onDestroyed: () => hooks.destroyed() });

  const search = pageSearch(
    spec.kind === 'session' ? { kind: 'session', conversationId: spec.conversationId }
      : spec.kind === 'project' ? { kind: 'project', projectId: spec.projectId } : spec,
    env.previewMock,
  );
  const hash = spec.kind === 'main' ? '' : spec.hash;
  if (env.devUrl) {
    const url = new URL(env.devUrl);
    url.search = search;
    url.hash = hash;
    void win.loadURL(url.toString());
  } else {
    void win.loadFile(env.rendererIndex, { ...(search ? { search } : {}), ...(hash ? { hash } : {}) });
  }
  return win;
}
