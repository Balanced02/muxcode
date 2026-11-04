// UI state: the current route, which overlays are open, panel visibility and sizes. App mounts the overlays from here;
// lib/shortcuts.ts dispatches the global shortcuts (DESIGN §7) to these actions.

import { create } from 'zustand';
import {
  formatRoute,
  navigate as navigateHash,
  readLocation,
  routeConversationId,
  sameRoute,
  type NavigateOptions,
  type ParsedLocation,
  type Route,
  type RouteQuery,
  type SessionTab,
} from '../lib/router';
import { api, errorMessage } from '../lib/api';
import { isProjectWindow, isSessionWindow, projectWindowId, sessionWindowId } from '../lib/windowMode';
import { useAgentsViewStore } from './agentsViewStore';
import { useAppStore } from './appStore';
import { useProjectsStore } from './projectsStore';
import { hostsHere, liveConversationId } from './windowsStore';

/** DESIGN §5: the right panel hides automatically below this window width (the main window). */
export const RIGHT_PANEL_AUTO_HIDE_WIDTH = 1180;
/**
 * A session window has no sidebar, so its right panel hides below 1180 less the default sidebar (248) and its handle (1): the main column
 * keeps the same room either way (DESIGN §0 R2, §6.20).
 */
export const SESSION_RIGHT_PANEL_AUTO_HIDE_WIDTH = 931;
/** This window's auto-hide width. */
export function rightPanelAutoHideWidth(): number {
  return isSessionWindow() ? SESSION_RIGHT_PANEL_AUTO_HIDE_WIDTH : RIGHT_PANEL_AUTO_HIDE_WIDTH;
}
/**
 * A session window's right panel open or closed, kept for session windows alone: toggling it there never changes the main window's
 * (AppSettings.rightPanelOpen), and every session window shares it.
 */
export const SESSION_RIGHT_PANEL_OPEN_KEY = 'muxcode.popout.rightPanelOpen';
/** The project windows' own right panel state (DESIGN §6.21), as SESSION_RIGHT_PANEL_OPEN_KEY is the session windows'. */
export const PROJECT_RIGHT_PANEL_OPEN_KEY = 'muxcode.project.rightPanelOpen';
/** This window's own right panel key; undefined in the main window, whose preference is AppSettings.rightPanelOpen. */
function rightPanelOpenKey(): string | undefined {
  if (isSessionWindow()) return SESSION_RIGHT_PANEL_OPEN_KEY;
  if (isProjectWindow()) return PROJECT_RIGHT_PANEL_OPEN_KEY;
  return undefined;
}

/**
 * The right panel preference this window starts with: the main window's setting, or the session (or project) windows' own once one has
 * set it.
 */
export function initialRightPanelOpen(settingsOpen: boolean): boolean {
  const key = rightPanelOpenKey();
  if (key === undefined) return settingsOpen;
  try {
    const raw = window.localStorage.getItem(key);
    return raw === 'true' ? true : raw === 'false' ? false : settingsOpen;
  } catch {
    return settingsOpen;
  }
}

/**
 * DESIGN §0 R2 pane limits (px). `collapseBelow`: dragging the edge below this hides the pane. `max` may be a percentage of the
 * split container. Used by AppShell (sidebar, right panel) and the SplitPane recipes in ARCHITECTURE §6.1.
 */
export const PANE_SIZES = {
  sidebar: { min: 200, max: 420, default: 248, collapseBelow: 160 },
  rightPanel: { min: 280, max: 640, default: 360, collapseBelow: 220 },
  terminalDock: { min: 120, max: '75%', default: 336 },
  browserDock: { min: 180, max: '75%', default: 300 },   // 180: the in-app browser's header, toolbar and a usable page (§6.14)
  listPreview: { min: 220, max: 520, default: 300 },
} as const;
/** R2: the main column is never narrower than this; the right panel hides first, then the sidebar. */
export const MAIN_MIN_WIDTH = 520;
export const TERMINAL_MIN_HEIGHT = PANE_SIZES.terminalDock.min;
export const TERMINAL_DEFAULT_HEIGHT = PANE_SIZES.terminalDock.default;

/**
 * localStorage key of a persisted pane size (SplitPane `storageKey`). Per window kind (DESIGN §0 R2): session windows share
 * `muxcode.pane.popout.<key>` and project windows `muxcode.pane.project.<key>`, so resizing a pane in one never moves the main window's.
 */
export const paneStorageKey = (key: string) =>
  (isSessionWindow() ? `muxcode.pane.popout.${key}` : isProjectWindow() ? `muxcode.pane.project.${key}` : `muxcode.pane.${key}`);

/** A persisted pane size, or `fallback` when storage is unavailable, empty or out of range. */
export function readPaneSize(key: string, fallback: number, min = 0, max = Infinity): number {
  try {
    const raw = window.localStorage.getItem(paneStorageKey(key));
    if (raw === null || raw.trim() === '') return fallback;
    const v = Number(raw);
    return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  } catch {
    return fallback;
  }
}

export function writePaneSize(key: string, size: number): void {
  try {
    window.localStorage.setItem(paneStorageKey(key), String(Math.round(size)));
  } catch {
    /* storage unavailable: the size lasts for this run only */
  }
}

/** DESIGN §0 R3: the back stack keeps the last 20 routes. */
export const BACK_STACK_MAX = 20;
/** Full-page views with a Back button, where Esc goes back (R3). */
export const BACK_ROUTES: ReadonlySet<Route['name']> = new Set(['mission', 'accounts', 'routines', 'settings', 'computerSetup']);

/** Routes the back stack never records or returns to (R3: never back into onboarding). */
const notRecorded = (r: Route) => r.name === 'onboarding' || r.name === 'notFound';

/** The conversation of the newest session/handoff route in a back stack. */
function newestSessionId(stack: readonly Route[]): string | undefined {
  for (let i = stack.length - 1; i >= 0; i--) {
    const id = routeConversationId(stack[i]!);
    if (id) return id;
  }
  return undefined;
}

const backFields = (backStack: Route[]) => ({ backStack, canGoBack: backStack.length > 0, previousSessionId: newestSessionId(backStack) });

/** Set by back(): the formatted route it navigates to, so the resulting location change pops instead of pushing. */
let pendingBack: string | undefined;

/**
 * A session window shows its own session (its tabs and its handoff route) and nothing else (DESIGN §6.20). Anything else it is asked to
 * show — Settings, Mission Control, another session, an account page — is the main window's to show: `showMain` hands the route over,
 * and main comes forward (an act of the owner). Onboarding, the gallery and a route that does not exist are not handed over.
 */
export function sessionWindowAllows(route: Route, own: string): boolean {
  return (route.name === 'session' || route.name === 'handoff') && route.conversationId === own;
}

/**
 * A project window shows its project and nothing else (DESIGN §6.21): its page, and its sessions' tabs and handoff routes (one out in a
 * window of its own shows its card there). Anything else is the main window's to show. A session the list does not know yet (one just
 * created here) is let through: it is this window's own, since only this window opens one here.
 */
export function projectWindowAllows(route: Route, own: string, projectOf: (conversationId: string) => string | undefined): boolean {
  if (route.name === 'workspace') return route.projectId === own;
  if (route.name !== 'session' && route.name !== 'handoff') return false;
  const of = projectOf(route.conversationId);
  return of === undefined || of === own;
}

/** Whether this window may show `route`: the main window anything, a session or project window only its own (the others hand it over). */
export function windowAllows(route: Route): boolean {
  const own = sessionWindowId();
  if (own !== undefined) return sessionWindowAllows(route, own);
  const project = projectWindowId();
  if (project !== undefined) {
    return projectWindowAllows(route, project, (id) => useProjectsStore.getState().summaries.find((s) => s.conversation.id === id)?.conversation.projectId);
  }
  return true;
}

function handToMain(route: Route): void {
  if (route.name === 'onboarding' || route.name === 'gallery' || route.name === 'notFound') return;
  api.windows.showMain({ hash: formatRoute(route) }).catch((err: unknown) => console.warn('[windows] showMain failed', errorMessage(err)));
}

/** Where Back ends when nothing on the stack is usable: home, in a session window its own chat, in a project window its project's page. */
function backFallback(): Route {
  const own = sessionWindowId();
  if (own !== undefined) return { name: 'session', conversationId: own, tab: 'chat' };
  const project = projectWindowId();
  return project !== undefined ? { name: 'workspace', projectId: project } : { name: 'home' };
}

/** A session being dragged out of this window (DESIGN §6.20 tear-off, lib/tearOff.ts). */
export interface SessionDrag { conversationId: string }
/** A project being dragged out of the main window by its sidebar group (DESIGN §6.21, lib/tearOff.ts). */
export interface ProjectDrag { projectId: string }

export interface SwitcherOverlay { conversationId?: string }
/** `reloginAccountId`: reconnect that account. `namingAccountId`: open straight at Name this account for a connected, unnamed account. */
/** The sign-in dialog's target; `provider: 'grok' | 'copilot'` opens that device-code variant, `'codex'` its browser one (DESIGN §6.5). */
export interface SignInOverlay { reloginAccountId?: string; namingAccountId?: string; provider?: 'grok' | 'copilot' | 'codex' }
export interface NewSessionOverlay { projectId?: string }
/**
 * showAgentsTask(): the Agents tab's List of `conversationId` brings one task's row into view, once per `seq` — Finished opened for an
 * ended task, the row scrolled to and ringed for AGENTS_FOCUS_RING_MS — and with `openRestart`, opens its Restart menu (DESIGN §6.1).
 */
export interface AgentsFocusRequest { conversationId: string; taskId: string; openRestart: boolean; seq: number }
/** How long a row reached by showAgentsTask keeps its ring. */
export const AGENTS_FOCUS_RING_MS = 1_600;

export interface UiState {
  route: Route;
  query: RouteQuery;
  /** R3 back stack: previous routes, oldest first (at most BACK_STACK_MAX; tab changes inside one session or on the Routines page are not recorded). */
  backStack: Route[];
  canGoBack: boolean;
  /** Conversation of the newest session route in the back stack (the Back button's "Back to <title>"). */
  previousSessionId?: string;

  paletteOpen: boolean;
  /** Account switcher (⌘⇧A); null when closed. */
  switcher: SwitcherOverlay | null;
  /** OAuth sign-in dialog; null when closed. */
  signIn: SignInOverlay | null;
  /** New session popover (⌘⇧N); null when closed. */
  newSession: NewSessionOverlay | null;
  newWorkspaceOpen: boolean;

  sidebarOpen: boolean;
  /** Preferred sidebar width (R2; persisted). AppShell may render it narrower so the main column keeps MAIN_MIN_WIDTH. */
  sidebarWidth: number;
  /** Preferred right panel width (R2; persisted). */
  rightPanelWidth: number;
  /** User preference (AppSettings.rightPanelOpen). Use selectRightPanelVisible for what to render. */
  rightPanelOpen: boolean;
  /** Set when ⌘⇧C reveals the panel below the auto-hide width; cleared when it is closed or the window widens. */
  rightPanelForced: boolean;
  windowWidth: number;
  terminalOpen: boolean;
  /** Preferred terminal dock height (R2; persisted). The dock's SplitPane caps it at 75 % of the right panel. */
  terminalHeight: number;
  /** §5.19a: the browser mirror's dock in the right panel. Off by default — a session without a browser profile would show an empty one. */
  browserDockOpen: boolean;
  browserDockHeight: number;
  /** Incremented by ⌘F; the sidebar search input focuses itself when it changes. */
  searchFocusRequest: number;
  /** Incremented by focusCommitMessage(); the focusable CommitBox (Git tab) focuses its message field when it changes. */
  commitFocusRequest: number;
  /** focusComposer(): the composer of `conversationId` focuses its message field once for each `seq` (also when it mounts later). */
  composerFocusRequest: { conversationId: string; seq: number } | null;
  /** Session › Rename… (native menu): the session header of this conversation starts editing its title when `seq` changes. */
  renameRequest: { conversationId: string; seq: number } | null;
  /** requestBypassConfirm(): the composer's ModeChip of `conversationId` runs its "Switch to Bypass?" confirm, so the palette's
   *  bypass commands go through the same first-switch confirmation as ⇧Tab. */
  bypassConfirmRequest: { conversationId: string; seq: number } | null;
  /** showAgentsTask(): the row the Agents List of that session brings into view next (AgentsFocusRequest). */
  agentsFocusRequest: AgentsFocusRequest | null;
  /**
   * A session row (or the title-bar pop-out button) is being dragged out of this window, from just after dragstart to dragend: the
   * drop zone over the content area, the sidebar's hint and its frozen order show while it is set (lib/tearOff.ts).
   */
  sessionDrag: SessionDrag | null;
  /** The session whose ghost card is rendered (off-screen) for the drag image: set synchronously at dragstart, cleared at dragend. */
  sessionDragGhost: string | null;
  /** A project's sidebar group is being dragged out of this (the main) window: as `sessionDrag` (DESIGN §6.21). */
  projectDrag: ProjectDrag | null;
  /** The project whose ghost card is rendered for the drag image, as `sessionDragGhost`. */
  projectDragGhost: string | null;

  setLocation(loc: ParsedLocation): void;
  navigate(route: Route, o?: NavigateOptions): void;
  /**
   * R3: return to the previous route (skipping entries equal to the current route or rejected by `usable`, e.g. a removed session);
   * home when the stack has nothing usable.
   */
  back(usable?: (route: Route) => boolean): void;
  /** ⌘1…7: switch the tab of the current session route (no-op elsewhere, and on a session another window holds). */
  setSessionTab(tab: SessionTab): void;

  setPaletteOpen(open: boolean): void;
  togglePalette(): void;
  openSwitcher(o?: SwitcherOverlay): void;
  closeSwitcher(): void;
  openSignIn(o?: SignInOverlay): void;
  closeSignIn(): void;
  openNewSession(o?: NewSessionOverlay): void;
  closeNewSession(): void;
  setNewWorkspaceOpen(open: boolean): void;
  closeAllOverlays(): void;

  setSidebarOpen(open: boolean): void;
  toggleSidebar(): void;
  /** Clamped to PANE_SIZES.sidebar; `persist` false while a drag is in progress (SplitPane onSizeChange `done`). */
  setSidebarWidth(width: number, persist?: boolean): void;
  setRightPanelWidth(width: number, persist?: boolean): void;
  setRightPanelOpen(open: boolean): void;
  toggleRightPanel(): void;
  setWindowWidth(width: number): void;
  setTerminalOpen(open: boolean): void;
  toggleTerminal(): void;
  setTerminalHeight(height: number, persist?: boolean): void;
  setBrowserDockOpen(open: boolean): void;
  toggleBrowserDock(): void;
  setBrowserDockHeight(height: number, persist?: boolean): void;
  focusSearch(): void;
  /** Palette "Commit changes": ask the Git tab's commit box to focus its message (after the route change renders it). */
  focusCommitMessage(): void;
  /** After creating a session: its composer takes the focus once it renders (⌘⇧N → name → ⌘↵ → type the first prompt). */
  focusComposer(conversationId: string): void;
  /** Ask the session header of `conversationId` to start renaming (menu Session › Rename…). */
  requestRename(conversationId: string): void;
  /** Ask the composer's ModeChip of `conversationId` to run its Bypass confirmation (palette bypass → the same confirm as ⇧Tab). */
  requestBypassConfirm(conversationId: string): void;
  /**
   * Opens the session's Agents tab on List (a link always forces List: Graph and Office draw no shells) and brings one task's row into
   * view, opening its Restart menu with `openRestart` (the Bash card's link, the time-limit notice's Show in Agents; DESIGN §6.1).
   */
  showAgentsTask(conversationId: string, taskId: string, o?: { openRestart?: boolean }): void;
  setSessionDrag(drag: SessionDrag | null): void;
  setSessionDragGhost(conversationId: string | null): void;
  setProjectDrag(drag: ProjectDrag | null): void;
  setProjectDragGhost(projectId: string | null): void;
}

const clampTo = (v: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, Number.isFinite(v) ? v : min)));
const hasWindow = typeof window !== 'undefined';

/** Palette, switcher, New session and New workspace replace each other (one at a time); sign-in is handled separately. */
const NO_SWAPPABLE_OVERLAY = { paletteOpen: false, switcher: null, newSession: null, newWorkspaceOpen: false } as const;

const initialLocation = (): ParsedLocation =>
  typeof window === 'undefined' ? { route: { name: 'home' }, query: {} } : readLocation();

export const useUiStore = create<UiState>()((set, get) => {
  const loc = initialLocation();
  return {
    route: loc.route,
    query: loc.query,
    ...backFields([]),
    paletteOpen: false,
    switcher: null,
    signIn: null,
    newSession: null,
    newWorkspaceOpen: false,
    sidebarOpen: true,
    sidebarWidth: hasWindow ? readPaneSize('sidebar', PANE_SIZES.sidebar.default, PANE_SIZES.sidebar.min, PANE_SIZES.sidebar.max) : PANE_SIZES.sidebar.default,
    rightPanelWidth: hasWindow
      ? readPaneSize('rightPanel', PANE_SIZES.rightPanel.default, PANE_SIZES.rightPanel.min, PANE_SIZES.rightPanel.max)
      : PANE_SIZES.rightPanel.default,
    rightPanelOpen: true,
    rightPanelForced: false,
    windowWidth: typeof window === 'undefined' ? 1440 : window.innerWidth,
    terminalOpen: true,
    terminalHeight: hasWindow ? readPaneSize('terminalDock', TERMINAL_DEFAULT_HEIGHT, TERMINAL_MIN_HEIGHT) : TERMINAL_DEFAULT_HEIGHT,
    browserDockOpen: false,
    browserDockHeight: hasWindow
      ? readPaneSize('browserDock', PANE_SIZES.browserDock.default, PANE_SIZES.browserDock.min)
      : PANE_SIZES.browserDock.default,
    searchFocusRequest: 0,
    commitFocusRequest: 0,
    composerFocusRequest: null,
    renameRequest: null,
    bypassConfirmRequest: null,
    agentsFocusRequest: null,
    sessionDrag: null,
    sessionDragGhost: null,
    projectDrag: null,
    projectDragGhost: null,

    setLocation({ route, query }) {
      const prev = get().route;
      if (!windowAllows(route)) {
        // Backstop: a hash no navigate() wrote (a stray link, history, a project window's home). The main window shows it; this window
        // stays on its session or project. A project window's own empty hash is its page, never handed over.
        if (!(isProjectWindow() && route.name === 'home')) handToMain(route);
        pendingBack = undefined;
        navigateHash(windowAllows(prev) && prev.name !== 'home' ? prev : backFallback(), { replace: true });
        return;
      }
      const target = formatRoute(route);
      if (pendingBack !== undefined && pendingBack === target) {
        pendingBack = undefined;
        set({ route, query });   // back() already popped the stack
        return;
      }
      pendingBack = undefined;
      let stack = get().backStack;
      // A tab change inside one session, or between the Routines page's two tabs, is not a place to go back to.
      const sameSession = prev.name === 'session' && route.name === 'session' && prev.conversationId === route.conversationId;
      const sameRoutines = prev.name === 'routines' && route.name === 'routines';
      if (!sameRoute(prev, route) && !sameSession && !sameRoutines && !notRecorded(prev)) stack = [...stack, prev].slice(-BACK_STACK_MAX);
      set({ route, query, ...backFields(stack) });
    },
    navigate(route, o) {
      if (!windowAllows(route)) {
        // A project window's "home" is its own page; everything else not its own is the main window's.
        if (isProjectWindow() && route.name === 'home') navigateHash(backFallback(), o);
        else handToMain(route);
        return;
      }
      navigateHash(route, o);
    },
    back(usable) {
      const current = get().route;
      const stack = [...get().backStack];
      let target: Route | undefined;
      while (stack.length && !target) {
        const r = stack.pop()!;
        // In a session window Back never leaves the session, in a project window never the project: only its own routes are places to go
        // back to.
        if (!windowAllows(r)) continue;
        if (!notRecorded(r) && !sameRoute(r, current) && (!usable || usable(r))) target = r;
      }
      set(backFields(stack));
      const next = target ?? backFallback();
      if (sameRoute(next, current)) return;
      pendingBack = formatRoute(next);
      navigateHash(next);
    },
    setSessionTab(tab) {
      const r = get().route;
      // ⌘1–7 on a popped session's card in the main window do nothing: that session's tabs are in its own window (DESIGN §6.20).
      if ((r.name === 'session' || r.name === 'handoff') && !hostsHere(r.conversationId)) return;
      if (r.name === 'session' && r.tab !== tab) navigateHash({ ...r, tab });
      else if (r.name === 'handoff') navigateHash({ name: 'session', conversationId: r.conversationId, tab });
    },

    setPaletteOpen(paletteOpen) {
      set(paletteOpen ? { ...NO_SWAPPABLE_OVERLAY, paletteOpen } : { paletteOpen });
    },
    togglePalette() {
      get().setPaletteOpen(!get().paletteOpen);
    },
    openSwitcher(o = {}) {
      // Its default is the session on screen only when this window holds it: never a popped session's card in the main window.
      set({ ...NO_SWAPPABLE_OVERLAY, switcher: { conversationId: o.conversationId ?? liveConversationId(get().route) } });
    },
    closeSwitcher() {
      set({ switcher: null });
    },
    openSignIn(o = {}) {
      // Sign-in can be started from New workspace; that dialog stays underneath. The popover-style overlays close.
      set({ signIn: { ...o }, paletteOpen: false, switcher: null, newSession: null });
    },
    closeSignIn() {
      set({ signIn: null });
    },
    openNewSession(o = {}) {
      set({ ...NO_SWAPPABLE_OVERLAY, newSession: { ...o } });
    },
    closeNewSession() {
      set({ newSession: null });
    },
    setNewWorkspaceOpen(newWorkspaceOpen) {
      if (newWorkspaceOpen && (isSessionWindow() || isProjectWindow())) {
        // New project is the main window's (a session or project window has no such dialog, DESIGN §6.20): it opens there, brought forward.
        api.windows.showMain({ action: 'newProject' }).catch((err: unknown) => console.warn('[windows] showMain failed', errorMessage(err)));
        return;
      }
      set(newWorkspaceOpen ? { ...NO_SWAPPABLE_OVERLAY, newWorkspaceOpen } : { newWorkspaceOpen });
    },
    closeAllOverlays() {
      set({ paletteOpen: false, switcher: null, signIn: null, newSession: null, newWorkspaceOpen: false });
    },

    setSidebarOpen(sidebarOpen) {
      set({ sidebarOpen });
    },
    toggleSidebar() {
      set({ sidebarOpen: !get().sidebarOpen });
    },
    setSidebarWidth(width, persist = true) {
      const sidebarWidth = clampTo(width, PANE_SIZES.sidebar.min, PANE_SIZES.sidebar.max);
      if (sidebarWidth !== get().sidebarWidth) set({ sidebarWidth });
      if (persist) writePaneSize('sidebar', sidebarWidth);
    },
    setRightPanelWidth(width, persist = true) {
      const rightPanelWidth = clampTo(width, PANE_SIZES.rightPanel.min, PANE_SIZES.rightPanel.max);
      if (rightPanelWidth !== get().rightPanelWidth) set({ rightPanelWidth });
      if (persist) writePaneSize('rightPanel', rightPanelWidth);
    },
    setRightPanelOpen(rightPanelOpen) {
      // Hiding also drops a ⌘⇧C reveal below the auto-hide width, so a later open follows the width rule again.
      set(rightPanelOpen ? { rightPanelOpen } : { rightPanelOpen, rightPanelForced: false });
      const key = rightPanelOpenKey();
      if (key !== undefined) {
        // Session and project windows keep their own (SESSION_RIGHT_PANEL_OPEN_KEY, PROJECT_RIGHT_PANEL_OPEN_KEY): the main window's
        // setting is not theirs to change.
        try {
          window.localStorage.setItem(key, String(rightPanelOpen));
        } catch {
          /* storage unavailable: it lasts for this window */
        }
        return;
      }
      const settings = useAppStore.getState().settings;
      if (settings && settings.rightPanelOpen !== rightPanelOpen) void useAppStore.getState().updateSettings({ rightPanelOpen });
    },
    toggleRightPanel() {
      // Below the auto-hide width the panel is hidden regardless; toggling reveals it (and remembers the preference).
      const visible = selectRightPanelVisible(get());
      set({ rightPanelForced: !visible && get().windowWidth < rightPanelAutoHideWidth() });
      get().setRightPanelOpen(!visible);
    },
    setWindowWidth(windowWidth) {
      if (windowWidth === get().windowWidth) return;
      set(windowWidth >= rightPanelAutoHideWidth() ? { windowWidth, rightPanelForced: false } : { windowWidth });
    },
    setTerminalOpen(terminalOpen) {
      set({ terminalOpen });
    },
    toggleTerminal() {
      set({ terminalOpen: !get().terminalOpen });
    },
    setTerminalHeight(height, persist = true) {
      // No fixed maximum: the dock's SplitPane caps the rendered height at 75 % of the panel.
      const terminalHeight = clampTo(height, TERMINAL_MIN_HEIGHT, Number.MAX_SAFE_INTEGER);
      if (terminalHeight !== get().terminalHeight) set({ terminalHeight });
      if (persist) writePaneSize('terminalDock', terminalHeight);
    },
    setBrowserDockOpen(browserDockOpen) {
      set({ browserDockOpen });
    },
    toggleBrowserDock() {
      set({ browserDockOpen: !get().browserDockOpen });
    },
    setBrowserDockHeight(height, persist = true) {
      const browserDockHeight = clampTo(height, PANE_SIZES.browserDock.min, Number.MAX_SAFE_INTEGER);
      if (browserDockHeight !== get().browserDockHeight) set({ browserDockHeight });
      if (persist) writePaneSize('browserDock', browserDockHeight);
    },
    focusSearch() {
      set({ sidebarOpen: true, searchFocusRequest: get().searchFocusRequest + 1 });
    },
    focusCommitMessage() {
      set({ commitFocusRequest: get().commitFocusRequest + 1 });
    },
    focusComposer(conversationId) {
      set({ composerFocusRequest: { conversationId, seq: (get().composerFocusRequest?.seq ?? 0) + 1 } });
    },
    requestRename(conversationId) {
      set({ renameRequest: { conversationId, seq: (get().renameRequest?.seq ?? 0) + 1 } });
    },
    requestBypassConfirm(conversationId) {
      set({ bypassConfirmRequest: { conversationId, seq: (get().bypassConfirmRequest?.seq ?? 0) + 1 } });
    },
    showAgentsTask(conversationId, taskId, o = {}) {
      useAgentsViewStore.getState().setView(conversationId, 'list');
      set({ agentsFocusRequest: { conversationId, taskId, openRestart: o.openRestart === true, seq: (get().agentsFocusRequest?.seq ?? 0) + 1 } });
      get().navigate({ name: 'session', conversationId, tab: 'agents' });
    },
    setSessionDrag(sessionDrag) {
      if (sessionDrag?.conversationId !== get().sessionDrag?.conversationId) set({ sessionDrag });
    },
    setProjectDrag(projectDrag) {
      if (projectDrag?.projectId !== get().projectDrag?.projectId) set({ projectDrag });
    },
    setProjectDragGhost(projectDragGhost) {
      if (projectDragGhost !== get().projectDragGhost) set({ projectDragGhost });
    },
    setSessionDragGhost(sessionDragGhost) {
      if (sessionDragGhost !== get().sessionDragGhost) set({ sessionDragGhost });
    },
  };
});

/**
 * Whether the right panel should render: the preference, hidden automatically below the window's auto-hide width (1180, a session
 * window's 931) unless the user explicitly revealed it there (⌘⇧C).
 */
export function selectRightPanelVisible(s: Pick<UiState, 'rightPanelOpen' | 'rightPanelForced' | 'windowWidth'>): boolean {
  if (!s.rightPanelOpen) return false;
  return s.windowWidth >= rightPanelAutoHideWidth() || s.rightPanelForced;
}

/** True when any overlay from this store is open (palette, switcher, sign-in, New session, New workspace). */
export function selectAnyOverlayOpen(s: UiState): boolean {
  return s.paletteOpen || !!s.switcher || !!s.signIn || !!s.newSession || s.newWorkspaceOpen;
}
