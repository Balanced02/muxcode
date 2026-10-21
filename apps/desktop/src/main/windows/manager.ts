// MuxCode's windows (docs/ARCHITECTURE.md §5.10 session windows, DESIGN §6.20): the main window and a window per session taken out of
// it. index.ts makes the BrowserWindows (windows/appWindow.ts) and hands them over here; this module decides everything else — which
// window holds which session, when a session window opens and what goes with it, when one gives its session back, which window an event
// meant for one window goes to — so all of it is unit-tested against fake windows (tests/unit/main/windows/manager.test.ts).
//
// Pop out (windows.popOut), synchronously and in this order: the carry is held; the window is made and starts loading; the registry names
// it the session's host (from here on a terminal.open that resolves lands with it, §5.10 Parking); the session's terminals are parked for
// it; its frame is saved; every window hears windows.changed. The new window takes its carry and terminals over at boot (they are pulled).
// A window that has not loaded LOAD_WATCHDOG_MS later, or whose first load fails, is destroyed and its session goes back.
//
// A session window's page going: a reload keeps the window and its session (its terminals are parked, and it takes them back at boot);
// the window being destroyed gives the session back to the main window: its terminals are parked first, synchronously, then the registry
// drops it and every window hears windows.changed. The main window takes over what waits for it. How the owner hears of it depends on
// why the window went:
//   closed        quietly: main never comes forward (you stay on your desktop), unless it was "Move back to main window" (dock with
//                 `show`), which brings main forward at the session, or a [Move back here] (dock without it) whose window asked about
//                 unsaved edits and was answered Save All or Don't Save, which does the same; with no main window open, one is made here
//                 showing the session;
//   crashed       the window is destroyed, and main says so ("The window for “X” stopped…"), made (inactive) if it was closed;
//   given up      its page never loaded: main says "Couldn’t open “X” in its own window.";
//   gone          its session was archived or deleted (closeFor): nothing goes back and main is left alone. A window that stays open
//                 for its unsaved edits is never closed again by a Move back (moveBack, windows.dock): Close Window is the way out.
// A crashed main window's page is reloaded after MAIN_RELOAD_DELAY_MS, at most MAIN_RELOADS_MAX times in MAIN_RELOAD_WINDOW_MS; one that
// keeps crashing is closed (a Dock click makes a new one). Its fresh page takes over whatever waits for it, like any page at boot.
//
// A quit asks the session windows first, and the main window only once none of them is left (quitSequence.ts, its first pass): a session
// window whose page calls the quit off never finds the main window closed, so main keeps its page — drafts, route, open files — and its
// desktop. A session window it closes gives its session back without a word and makes no main window: if the quit goes on, its parked
// terminals are killed with the rest. The main window it closes parks its terminals too (not closed: another window's page may still
// call the quit off, and nothing stops until it no longer can). If a page refuses and the quit
// is called off (quitCalledOff), what the quit closed is put back: the sessions it took out of their windows are in the main window, and
// a main window closed while it asked opens again without the focus (showing the last of those sessions), taking its own terminals back
// at boot — which only the owner's own close can cause now (the quit asks main last, when no other window is left to refuse), as can a
// main window closed before the quit, made for the sessions that came back.
// A session window that refuses when it is not the key window (the quit was asked for elsewhere: its question may be on another desktop,
// or minimised) has the main window say so (window.quitRefused), raising nothing. Nothing reopens at the next launch (the owner's decision):
// a quit only saves each window's frame, where that session's window opens next time. A window the quit asked may still close after the
// quit was called off (it agreed later than the refusal): it is put back the same way, never with the focus.
//
// Raising a window can switch desktops, so only an act of the owner does it (focusHost: a notification click, the tray's "Show
// session…", "Show window", Move back). A Dock click makes or shows the main window only when no MuxCode window is on screen at all
// (activate), and a second launch raises the window the owner used last (secondInstance): neither pulls anyone to another desktop for
// nothing.
//
// The native menu knows which window it is in (menuRoute): an action goes to the focused window, except the app's own pages and dialogs
// (Settings, New Project, Add Project…, Mission Control), which a session window hands to the main window, brought forward. In a session
// window Toggle Sidebar does nothing (it has no sidebar) and Open in New Window is Move Back to Main Window, which main does by itself.
//
// Project windows (DESIGN §6.21) are the same machinery for a whole project: popOutProject holds the carries of its sessions that have
// any, makes the window, names it the project's host (from here on every session of the project that is not out in a window of its own
// is that window's: registry.hostOwner), parks those sessions' terminals, saves its frame and lets every window hear windows.changed.
// Its page going gives the project back to the main window the same ways a session window's does (closed quietly, Move back with `show`,
// crashed, given up, removed while out, a quit), its terminals parked first; a session window of one of its sessions that closes gives
// its session back to the project's window while that is open (homeFor), never to the main window behind it. A reload keeps the window
// and its project: its terminals are parked and the carries it stashed are released (carry.ts release) for its fresh page to take back.
// The native menu treats a project window as main for everything but the app's own pages (which go to main) and Window › Move Back to
// Main Window, which docks the project.

import type { MenuAction, MuxEvent } from '@shared/ipc';
import type { WindowsList } from '@shared/sessionWindows';
import { projectRouteHash, routeSessionId, sessionRouteHash } from '@shared/sessionWindows';
import type { PageGoneReason } from '../pageLifecycle';
import type { QuitPhase } from '../quitSequence';
import type { WindowsBinding } from '../services';
import {
  DEFAULT_PROJECT_WINDOW_SIZE, MIN_PROJECT_WINDOW_SIZE, type MainWindowFrame, type ProjectWindowRecord, type Rect, type SessionWindowRecord, type Size,
} from '../windowState';
import { APP_TITLE, type AppWindowHooks, type ShowMode } from './appWindow';
import { createCarryStore } from './carry';
import { pointerOutside, sessionWindowBounds, type Point } from './geometry';
import { createWindowRegistry, type WindowRegistry, type WindowRole } from './registry';

/** What a stash or a move answers when main's carry store has no room (every carry waiting holds something: carry.ts). */
export const TOO_MANY_CARRIES = 'Too many carries are waiting between windows';
/** A session (or project) window that has not loaded this long after it was made is given up: what it held goes back to the main window. */
export const LOAD_WATCHDOG_MS = 15_000;
/** A session window's frame is saved this long after it last moved or was resized (as the main window's is, on every change). */
export const RECORD_SAVE_DEBOUNCE_MS = 500;
/** A crashed main window's page is reloaded this long after the crash… */
export const MAIN_RELOAD_DELAY_MS = 500;
/** …at most this many times within MAIN_RELOAD_WINDOW_MS; a main window that crashes more often is closed instead. */
export const MAIN_RELOADS_MAX = 3;
export const MAIN_RELOAD_WINDOW_MS = 60_000;
/** keepDesktopOnClose: the other windows may take the focus again this long after a session window has closed. */
export const CLOSE_REFOCUS_DELAY_MS = 150;
/**
 * windows.dock answers once the window has gone or its page refused; a page that does neither this long after (a hung renderer, which
 * Chromium closes by itself about a second in) is answered as closing.
 */
export const DOCK_ANSWER_TIMEOUT_MS = 10_000;

/** What a clicked notification opens (sessions/notifier.ts NotificationTarget). */
export type OpenTarget = { kind: 'session'; conversationId: string } | { kind: 'routines'; routineId?: string };

/**
 * A Dock click (app 'activate'): the main window is made when it does not exist, and shown when no MuxCode window is on screen (visible
 * and not minimised). Otherwise nothing: the windows the owner has are where they left them, maybe on another desktop, and a Dock click
 * must not pull them there. macOS's own `hasVisibleWindows` is not asked: computer control's overlays (§5.21) are visible panels on
 * every desktop, which would make it true with no MuxCode window open. `windows` are the app's own (never an overlay or a snapshot).
 */
export function dockClickShowsMain(mainOpen: boolean, windows: readonly Pick<ManagedWindow, 'isVisible' | 'isMinimized'>[]): boolean {
  return !mainOpen || !windows.some((w) => w.isVisible() && !w.isMinimized());
}

/**
 * The actions a session window hands to the main window (plan §4.7): the app's own pages and dialogs, which only the main window shows.
 * The main window comes forward for them (an act of the owner: macOS may switch to its desktop).
 */
export const MAIN_WINDOW_ACTIONS: ReadonlySet<MenuAction> = new Set<MenuAction>(['settings', 'newProject', 'addProject', 'missionControl']);
/** Mission Control's route: where a session window's Mission Control (⌘O, View › Mission Control) takes the main window. */
export const MISSION_CONTROL_HASH = '#/mission';

/**
 * Where a native menu action goes, from the kind of window that has the focus (null: none of MuxCode's windows has it, which is always
 * so for an isolated instance under NEVER_ACTIVATE):
 *   focused   the focused window's page runs it;
 *   main      the main window's page runs it, the main window brought forward (made when it was closed);
 *   moveBack  the focused session window's session goes back to the main window (Open in New Window reads Move Back there);
 *   none      nothing (Toggle Sidebar in a session window, which has none; the item is greyed).
 * A project window runs everything itself (it has a sidebar, and its Open in New Window pops the session on its screen out) except the
 * app's own pages and dialogs.
 */
export function menuRoute(action: MenuAction, focused: WindowRole['kind'] | null): 'focused' | 'main' | 'moveBack' | 'none' {
  if (focused === null) return 'main';
  if (focused === 'main') return 'focused';
  if (MAIN_WINDOW_ACTIONS.has(action)) return 'main';
  if (focused === 'project') return 'focused';
  if (action === 'toggleSidebar') return 'none';
  if (action === 'toggleSessionWindow') return 'moveBack';
  return 'focused';
}

/** The part of a BrowserWindow the manager uses (index.ts adapts Electron's). `owner` is String(webContents.id), HandlerScope's key. */
export interface ManagedWindow {
  readonly owner: string;
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  /** It is the key window (never, under NEVER_ACTIVATE). */
  isFocused(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  show(): void;
  showInactive(): void;
  focus(): void;
  restore(): void;
  close(): void;
  destroy(): void;
  getBounds(): Rect;
  getNormalBounds(): Rect;
  setDocumentEdited(edited: boolean): void;
  /** webContents.reload(): a crashed page comes back. */
  reload(): void;
  /** Whether macOS may make it the key window (keepDesktopOnClose). */
  setFocusable(focusable: boolean): void;
  /** One MuxEvent to its page (the manager only calls it once the page has loaded). */
  send(e: MuxEvent): void;
}

/** What the manager asks index.ts to make. index.ts adds the main window's saved frame. */
export type WindowSpec =
  | { kind: 'main'; show: ShowMode }
  | { kind: 'session'; conversationId: string; hash: string; bounds: Partial<Rect> & Size; maximized: boolean; title: string; show: ShowMode }
  | { kind: 'project'; projectId: string; hash: string; bounds: Partial<Rect> & Size; maximized: boolean; title: string; show: ShowMode };

/** The services' part (services.ts). */
export interface ManagerServices {
  releaseOwner(owner: string, o?: { parkTerminals?: boolean }): Promise<void>;
  parkTerminals(conversationId: string): string[];
  windowsList(): WindowsList;
}

export interface WindowManagerDeps {
  createWindow(spec: WindowSpec, hooks: AppWindowHooks): ManagedWindow;
  /** NEVER_ACTIVATE (index.ts): an isolated instance never activates MuxCode, and never focuses a window. */
  neverActivate: boolean;
  quitPhase(): QuitPhase;
  /** The services once they exist (undefined before, and on the preview mock). */
  services(): ManagerServices | undefined;
  /** A session's title and its project's name (a session window's title is "<session> · <project>"); undefined for an unknown id. */
  describe(conversationId: string): { title: string; project?: string } | undefined;
  /** A project's name (a project window's title); undefined for an unknown id. */
  describeProject?(projectId: string): { name: string } | undefined;
  /** The project a session belongs to (undefined for an unknown id): its project's window, while out, holds it (registry.hostOwner). */
  projectOf?(conversationId: string): string | undefined;
  /** The project's sessions that are not archived: what goes with it to its window. */
  sessionsOf?(projectId: string): string[];
  /** The pointer, in DIP (screen.getCursorScreenPoint). */
  cursor(): Point;
  /** Every display's work area, in DIP. */
  workAreas(): Rect[];
  /** window-state.json: each kind of window writes only its own part (windowState.ts). */
  records: {
    session(conversationId: string): SessionWindowRecord | undefined;
    lastSize(): Size | undefined;
    saveSession(record: SessionWindowRecord): void;
    saveMain(frame: MainWindowFrame): void;
    project?(projectId: string): ProjectWindowRecord | undefined;
    lastProjectSize?(): Size | undefined;
    saveProject?(record: ProjectWindowRecord): void;
  };
  /** The main window's page finished loading (the startup notices go to it). */
  mainLoaded?(win: ManagedWindow): void;
  /**
   * What the native menu shows for a window changed without a change of focus: a session window's session went (closeFor, its page kept
   * the window open) or was restored. index.ts rebuilds the menu (menuSessionGone greys Move Back).
   */
  menuChanged?(): void;
  /**
   * While a session window closes, no other MuxCode window may become the key window (setFocusable(false), put back
   * CLOSE_REFOCUS_DELAY_MS after it has gone, at once if its page refused to close). Off unless asked for: it stops AppKit making another
   * MuxCode window key, which with "When switching to an application, switch to a Space with open windows" can move the owner to that
   * window's desktop, but it also leaves no MuxCode window focused after a close on the same desktop. Whether it is needed is the owner's
   * to see at the Mac (the P0 spike, owner-checklist S11); index.ts turns it on with MUXCODE_KEEP_DESKTOP_ON_CLOSE=1 in a build from the
   * checkout.
   */
  keepDesktopOnClose?: boolean;
  now?(): number;
  timers?: { set(fn: () => void, ms: number): unknown; clear(timer: unknown): void };
  log?(message: string, err?: unknown): void;
}

export interface WindowManager {
  readonly registry: WindowRegistry;
  /** ElectronBindings.windows. */
  readonly binding: WindowsBinding;
  /** The main window; null while it is closed. */
  main(): ManagedWindow | null;
  /**
   * Every window the manager made that is still open: the main window first, then the project windows and then the session windows, each
   * in the order they opened.
   */
  windows(): ManagedWindow[];
  windowOf(owner: string): ManagedWindow | undefined;
  /** The main window at launch (shown as the owner launched the app). */
  createMain(): ManagedWindow;
  /**
   * Shows the main window, re-created after it was closed (macOS keeps the app running), and brings it forward: an act of the owner. None
   * once a quit is past asking: every window has closed and the services are stopping.
   */
  showMainWindow(): ManagedWindow | undefined;
  /** One event to a window, held until its page has loaded (a window made a moment ago is empty). */
  deliver(win: ManagedWindow, e: MuxEvent): void;
  /** The window's page has loaded (and not gone since). */
  isLoaded(win: ManagedWindow): boolean;
  /**
   * An explicit act of the owner: raises the window that holds the session (its own, else its project's, else the main window, re-created
   * when closed) and shows it at `hash` (a route of that session). False when no window could show it (a quit is past asking).
   */
  focusHost(conversationId: string, hash?: string): boolean;
  /**
   * An explicit act of the owner: raises the project's window at `hash` (a route of the project); a project that is not out, the main
   * window at its page. False when no window could show it.
   */
  focusProject(projectId: string, hash?: string): boolean;
  /** Before a quit asks the windows: every window's frame, each kind into its own part of window-state.json. */
  saveFrames(): void;
  /** A quit is asking the windows (quitSequence onAsk): their frames are saved, and what it closes from now on can be put back. */
  quitAsked(): void;
  /**
   * The quit was called off (quitSequence onCalledOff): the sessions whose windows it closed are in the main window already, and a main
   * window closed while it asked (by the owner's hand, during the first pass) or before it (with sessions come back) opens again without
   * the focus, showing the last of them. Nothing else moves, and nothing takes the focus.
   */
  quitCalledOff(): void;
  /** A clicked notification (or the tray's "Show session…"): its session's window, raised; a routine's: Routines › Runs in main. */
  openTarget(target: OpenTarget): void;
  /** A Dock click (dockClickShowsMain). */
  activate(): void;
  /** A second launch of MuxCode: the window the owner used last is raised, else the main window (made when closed). */
  secondInstance(): void;
  /** The kind of window the native menu is for: the focused window's (`focusedOwner`, an app window's owner key), else main. */
  menuKind(focusedOwner: string | null): WindowRole['kind'];
  /**
   * The focused window is a session window whose session is gone (archived or deleted while out, closeFor, and its page kept it open):
   * the menu greys Move Back to Main Window, and moveBack does nothing — nothing of it goes back (DESIGN §6.20 "Gone").
   */
  menuSessionGone(focusedOwner: string | null): boolean;
  /**
   * Where the focused session window's Move Back goes: 'project' while its session's project is out in a window of its own (the session
   * goes back there), else 'main'. The menu names it so.
   */
  menuMoveBackTo(focusedOwner: string | null): 'main' | 'project';
  /**
   * The focused window's on-screen session (the main window's when none has the focus) has a turn running (setInterruptible): Session ›
   * Interrupt is enabled. With nothing running it is greyed — there is nothing for it to stop (§5.8, TF 5.8).
   */
  menuInterruptible(focusedOwner: string | null): boolean;
  /** A native menu action, routed by menuRoute from the focused window (`focusedOwner`); held for a page that has not loaded. */
  runMenuAction(action: MenuAction, focusedOwner: string | null): void;
  /**
   * Window › Move Back to Main Window: the focused window's session goes back, and main comes forward at it (a project window: its
   * project goes back). A no-op for main, and for a session or project that is gone.
   */
  moveBack(focusedOwner: string | null): void;
}

export function createWindowManager(deps: WindowManagerDeps): WindowManager {
  const registry = createWindowRegistry({ projectOf: (conversationId) => deps.projectOf?.(conversationId) });
  // A carry that holds something is never dropped to make room (carry.ts): a stash is its window's only copy, a hand-over a closed one's.
  const carries = createCarryStore();
  const now = deps.now ?? (() => Date.now());
  const timers = deps.timers ?? {
    set: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clear: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
  };
  const log = deps.log ?? ((message: string, err?: unknown) => console.error(message, err));

  let mainWin: ManagedWindow | null = null;
  /** Session windows by owner, in the order they opened. */
  const sessionWins = new Map<string, ManagedWindow>();
  /** Project windows by owner, in the order they opened. */
  const projectWins = new Map<string, ManagedWindow>();
  /** Owners whose page has loaded (events can be sent). */
  const loaded = new Set<string>();
  /** Events for a window whose page has not loaded yet. */
  const pending = new Map<string, MuxEvent[]>();
  /** A session window's load watchdog, until its first load. */
  const watchdogs = new Map<string, unknown>();
  /** A session window's debounced frame save. */
  const recordSaves = new Map<string, unknown>();
  /** Session windows whose page has loaded once (a later failed load is a reload's, not the window failing to open). */
  const everLoaded = new Set<string>();
  /** Why a session window went, when it did not simply close: given up (its load failed or timed out), or its renderer crashed. */
  const endings = new Map<string, 'failed' | 'crashed'>();
  /** Sessions whose window is closing for "Move back to main window": main comes forward at them. */
  const showOnClose = new Set<string>();
  /** Sessions archived or deleted while out (closeFor): their window goes, and nothing comes back; until restored (unarchived) meanwhile. */
  const gone = new Set<string>();
  /** Projects whose window is closing for "Move back to main window": main comes forward at the route kept here. */
  const showOnCloseProject = new Map<string, string | undefined>();
  /** Projects removed while out (closeForProject): their window goes, and nothing comes back. */
  const goneProjects = new Set<string>();
  /** When the main window's page was last reloaded after a crash (the newest last). */
  const mainReloads: number[] = [];
  /** Windows whose close button shows the edited dot (setEdited), by owner. */
  const edited = new Set<string>();
  /** Windows whose on-screen session has a turn running (setInterruptible), by owner: Session › Interrupt is enabled for them. */
  const interruptible = new Set<string>();
  /** What each windows.dock waiting on a session window will hear: it went ({}), or its page refused ({ refused: true }). By owner. */
  const dockAnswers = new Map<string, ((answer: { refused?: true }) => void)[]>();
  const answerDocks = (owner: string, answer: { refused?: true }): void => {
    const waiting = dockAnswers.get(owner) ?? [];
    dockAnswers.delete(owner);
    for (const resolve of waiting) resolve(answer);
  };
  /** keepDesktopOnClose: the windows kept from taking the focus while a session window closes, by the closing window. */
  const heldFocus = new Map<string, ManagedWindow[]>();
  /** Windows a quit asked to close (their `close` came while it was asking): whenever they go, it was the quit that closed them. */
  const closedByQuit = new Set<string>();
  /** Sessions whose window closed while a quit was asking, in order: back in main if the quit is called off. */
  let returnedInAsk: string[] = [];
  /** The main window closed while a quit was asking. */
  let mainClosedInAsk = false;
  /** Project windows that closed while a quit was asking: their sessions are back in main if the quit is called off. */
  let projectsReturnedInAsk = 0;

  const alive = (w: ManagedWindow | null | undefined): w is ManagedWindow => !!w && !w.isDestroyed();

  /**
   * The edited dot is its page's (setEdited). A page that goes — reloaded, crashed, navigated, an error page — takes its unsaved edits
   * with it, and the page that comes next starts with none and says nothing until it has some (the renderer's followEditedDot), so the
   * dot it left would stay on a window with nothing unsaved: it is cleared here, for either kind of window.
   */
  const pageLeft = (win: ManagedWindow, reason: PageGoneReason): void => {
    if (interruptible.delete(win.owner)) deps.menuChanged?.();   // the page that comes next says again when its session runs
    if (!edited.delete(win.owner) || reason === 'destroyed' || !alive(win)) return;
    win.setDocumentEdited(false);
  };

  // ---- events to one window, and windows.changed to all of them ----

  const deliver = (win: ManagedWindow, e: MuxEvent): void => {
    if (!alive(win)) return;
    if (loaded.has(win.owner)) win.send(e);
    else pending.set(win.owner, [...(pending.get(win.owner) ?? []), e]);
  };
  const flush = (win: ManagedWindow): void => {
    const queued = pending.get(win.owner) ?? [];
    pending.delete(win.owner);
    for (const e of queued) if (alive(win)) win.send(e);
  };

  const list = (): WindowsList => ({
    popped: registry.popped(), handover: carries.waiting((id) => registry.hostOwner(id)), projects: registry.projects(),
  });
  const waiting = (conversationId: string): boolean => list().handover.includes(conversationId);
  let announcing = false;
  /**
   * windows.changed once per turn, with the whole list (the services add the parked terminals'), to every window. A page that has not
   * loaded (a reload, a crashed main window's fresh page, a new window) gets it once it has, the latest list only: a renderer pulls
   * windows.list() while its script runs, before did-finish-load, so a change between that reply and the load would otherwise never
   * reach it, and it would keep a session popped that is back (its card, and a carry it never takes over).
   */
  const announce = (): void => {
    if (announcing) return;
    announcing = true;
    queueMicrotask(() => {
      announcing = false;
      const e: MuxEvent = { type: 'windows.changed', ...(deps.services()?.windowsList() ?? list()) };
      for (const win of windows()) {
        if (loaded.has(win.owner)) win.send(e);
        else pending.set(win.owner, [...(pending.get(win.owner) ?? []).filter((q) => q.type !== 'windows.changed'), e]);
      }
    });
  };
  registry.onChange(announce);

  const windows = (): ManagedWindow[] => [
    ...(alive(mainWin) ? [mainWin] : []), ...[...projectWins.values()].filter(alive), ...[...sessionWins.values()].filter(alive),
  ];
  const windowOf = (owner: string): ManagedWindow | undefined => {
    if (alive(mainWin) && mainWin.owner === owner) return mainWin;
    const w = sessionWins.get(owner) ?? projectWins.get(owner);
    return alive(w) ? w : undefined;
  };
  /** The project's window, while it is out. */
  const projectWindow = (projectId: string): ManagedWindow | undefined => {
    const owner = registry.projectHostOf(projectId);
    const w = owner !== undefined ? projectWins.get(owner) : undefined;
    return alive(w) ? w : undefined;
  };
  /** The window of the session's project, while that project is out. */
  const projectWindowOfSession = (conversationId: string): ManagedWindow | undefined => {
    const owner = registry.projectWindowOf(conversationId);
    const w = owner !== undefined ? projectWins.get(owner) : undefined;
    return alive(w) ? w : undefined;
  };
  /** The project's own page, where its window (or the main window) shows it when no session of it is named. */
  const projectPage = (projectId: string): string => `#/w/${encodeURIComponent(projectId)}`;
  /** A route of the project: one of its sessions that its window holds (none out in a window of its own), else its page. */
  const projectRoute = (projectId: string, hash: unknown): string =>
    projectRouteHash(projectId, hash, (id) => deps.projectOf?.(id) === projectId && registry.hostOf(id) === undefined);

  // ---- frames ----

  const frameOf = (win: ManagedWindow): MainWindowFrame => {
    const maximized = win.isMaximized();
    const fullScreen = win.isFullScreen();
    return { bounds: maximized || fullScreen ? win.getNormalBounds() : win.getBounds(), maximized, fullScreen };
  };
  const saveMain = (win: ManagedWindow): void => {
    if (alive(win)) deps.records.saveMain(frameOf(win));
  };
  const saveSession = (win: ManagedWindow, conversationId: string, maximized?: boolean): void => {
    const saved = recordSaves.get(win.owner);
    if (saved !== undefined) timers.clear(saved);
    recordSaves.delete(win.owner);
    if (!alive(win)) return;
    const frame = frameOf(win);
    deps.records.saveSession({ conversationId, bounds: frame.bounds, ...((maximized ?? frame.maximized) ? { maximized: true as const } : {}), at: now() });
  };
  const saveProject = (win: ManagedWindow, projectId: string, maximized?: boolean): void => {
    const saved = recordSaves.get(win.owner);
    if (saved !== undefined) timers.clear(saved);
    recordSaves.delete(win.owner);
    if (!alive(win)) return;
    const frame = frameOf(win);
    deps.records.saveProject?.({ projectId, bounds: frame.bounds, ...((maximized ?? frame.maximized) ? { maximized: true as const } : {}), at: now() });
  };
  /** A session or project window's frame, into its own record (the main window's is saved on every change, saveMain). */
  const saveRecord = (win: ManagedWindow): void => {
    const role = registry.roleOf(win.owner);
    if (role?.kind === 'session') saveSession(win, role.conversationId);
    else if (role?.kind === 'project') saveProject(win, role.projectId);
  };
  const saveRecordSoon = (win: ManagedWindow): void => {
    const saved = recordSaves.get(win.owner);
    if (saved !== undefined) timers.clear(saved);
    recordSaves.set(win.owner, timers.set(() => {
      recordSaves.delete(win.owner);
      saveRecord(win);
    }, RECORD_SAVE_DEBOUNCE_MS));
  };

  // ---- the main window ----

  const makeMain = (show: ShowMode): ManagedWindow => {
    let win!: ManagedWindow;
    const owner = () => win.owner;
    /** A quit asked this window to close and its page has not refused (whatever order Electron's `closed` and `destroyed` come in). */
    let askedByQuit = false;
    const hooks: AppWindowHooks = {
      loaded: () => {
        loaded.add(owner());
        deps.mainLoaded?.(win);
        flush(win);
      },
      pageGone: (reason: PageGoneReason) => {
        loaded.delete(owner());
        pageLeft(win, reason);
        // Main's own terminals close with its page, as they always have; a session's parked terminals are not main's. Except for a
        // page that goes while a quit asks, or that the quit closed: a quit may still be called off by another window's page, and
        // nothing stops until it no longer can (§5.10 the quit sequence), so they are parked. Called off, the main window made again
        // takes them over at boot, as it does everything it hosts; a quit that goes on kills them with the rest (dispose).
        const park = deps.quitPhase() === 'asking' || askedByQuit;
        void deps.services()?.releaseOwner(owner(), park ? { parkTerminals: true } : undefined);
        if (reason === 'crash') mainCrashed(win);
      },
      destroyed: () => void pending.delete(owner()),
      closing: () => {
        saveMain(win);
        if (deps.quitPhase() === 'asking') {
          closedByQuit.add(owner());
          askedByQuit = true;
        }
      },
      closed: () => {
        const current = mainWin === win;
        if (current) mainWin = null;
        registry.remove(owner());   // a no-op once a newer main window has taken its place
        if (!closedByQuit.delete(owner()) || !current) return;
        // The quit closed it: while it asks, a call-off makes it again; once called off (it agreed after the refusal), now.
        if (deps.quitPhase() === 'asking') mainClosedInAsk = true;
        else if (deps.quitPhase() === 'idle') makeMain('inactive');
      },
      refused: () => {
        closedByQuit.delete(owner());
        askedByQuit = false;   // it stays: a later close is the owner's own
      },
      focused: () => registry.noteFocus(owner()),
      frameChanged: () => saveMain(win),
    };
    win = deps.createWindow({ kind: 'main', show }, hooks);
    mainWin = win;
    registry.setMain(win.owner);
    return win;
  };

  /**
   * The main window's renderer died. A dead page would stay on screen and never flush an event queued for it, so it is reloaded (the
   * fresh page takes over what waits for it at boot), at most MAIN_RELOADS_MAX times a minute; after that the window is closed.
   */
  const mainCrashed = (win: ManagedWindow): void => {
    if (deps.quitPhase() !== 'idle' || mainWin !== win || !alive(win)) return;
    const t = now();
    while (mainReloads.length > 0 && t - mainReloads[0]! >= MAIN_RELOAD_WINDOW_MS) mainReloads.shift();
    if (mainReloads.length >= MAIN_RELOADS_MAX) {
      log('[muxcode] the main window keeps crashing: it is closed (a Dock click opens a new one)');
      win.destroy();
      return;
    }
    mainReloads.push(t);
    timers.set(() => {
      if (!alive(win) || mainWin !== win) return;
      win.reload();
      deliver(win, { type: 'notice', level: 'warn', message: 'The main window stopped and was reloaded.' });
    }, MAIN_RELOAD_DELAY_MS);
  };

  const showMainWindow = (): ManagedWindow | undefined => {
    if (!alive(mainWin)) {
      if (deps.quitPhase() === 'stopping' || deps.quitPhase() === 'exiting') return undefined;
      return makeMain('active');
    }
    raise(mainWin);
    return mainWin;
  };

  /** Brings a window forward; under NEVER_ACTIVATE only shows it, inactive. */
  const raise = (win: ManagedWindow): void => {
    if (deps.neverActivate) {
      // A test run never takes the keyboard (§5.10): shown, never focused.
      if (!win.isVisible()) win.showInactive();
      return;
    }
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  };

  // ---- session windows ----

  /** The main window, made (and showing the session) when it was closed: a session that comes back must have somewhere to be. */
  const mainFor = (conversationId: string, show: ShowMode): ManagedWindow | undefined => {
    if (alive(mainWin)) return mainWin;
    if (deps.quitPhase() !== 'idle') return undefined;
    const main = makeMain(show);
    deliver(main, { type: 'session.open', conversationId });
    return main;
  };
  /**
   * Where a session that leaves its own window lands: its project's window while that is out (it is already open, and nothing comes
   * forward), else the main window (mainFor).
   */
  const homeFor = (conversationId: string, show: ShowMode): ManagedWindow | undefined => projectWindowOfSession(conversationId) ?? mainFor(conversationId, show);

  /**
   * A session goes back to the main window: its window was destroyed (closed, crashed, given up). Runs once per window, whatever the
   * order of Electron's events.
   */
  const returnSession = (win: ManagedWindow): void => {
    const owner = win.owner;
    // First, and synchronously: the terminals wait parked for the session's next window (§5.10 Parking), before anything else moves.
    void deps.services()?.releaseOwner(owner, { parkTerminals: true });
    const role = registry.roleOf(owner);
    if (role?.kind === 'session') saveSession(win, role.conversationId);   // a crashed window is still there to read; a closed one saved at close
    const watchdog = watchdogs.get(owner);
    if (watchdog !== undefined) timers.clear(watchdog);
    watchdogs.delete(owner);
    const save = recordSaves.get(owner);
    if (save !== undefined) timers.clear(save);
    recordSaves.delete(owner);
    loaded.delete(owner);
    sessionWins.delete(owner);
    everLoaded.delete(owner);
    const ending = endings.get(owner);
    endings.delete(owner);
    const byQuit = closedByQuit.delete(owner);
    answerDocks(owner, {});
    if (heldFocus.has(owner)) timers.set(() => giveBackFocus(owner), CLOSE_REFOCUS_DELAY_MS);
    registry.remove(owner);   // windows.changed: the main window takes over what waits
    if (role?.kind !== 'session') return;
    const id = role.conversationId;
    const show = showOnClose.delete(id);
    if (gone.delete(id)) {
      // Archived or deleted: nothing comes back, and main is left alone. Nor does a carry it stashed on its way out (a Save All in its
      // unsaved-edits question changes it): dropped before the registry's windows.changed is read, so no window ever lists it.
      carries.drop(id);
      return;
    }
    if (deps.quitPhase() === 'asking') {
      returnedInAsk.push(id);   // a call-off puts it in the main window (quitCalledOff); a quit that goes on kills its terminals
      return;
    }
    if (deps.quitPhase() !== 'idle') return;
    // Asked by a quit that was called off before it went: back quietly, and a main window made for it never takes the focus.
    if (byQuit) {
      homeFor(id, 'inactive');
      return;
    }
    if (ending === 'failed' || ending === 'crashed') {
      const projectHome = projectWindowOfSession(id);
      const home = homeFor(id, 'inactive');
      const where = projectHome ? `${projectNameOf(deps.projectOf?.(id))}’s window` : 'the main window';
      if (home) {
        deliver(home, ending === 'failed'
          ? { type: 'notice', level: 'error', message: `Couldn’t open “${titleOf(id)}” in its own window.` }
          : { type: 'notice', level: 'warn', message: `The window for “${titleOf(id)}” stopped. The session is back in ${where}.` });
      }
      return;
    }
    // Closed: quietly, unless the owner asked to move it back (then its home comes forward at it); with no main window, one is made here.
    // A session whose project is out goes back to that window, already open.
    if (show) focusHost(id);
    else homeFor(id, 'active');
  };

  /** A project's name in a notice or a window title: its name, else "the project". */
  const projectNameOf = (projectId: string | undefined): string =>
    (projectId !== undefined ? deps.describeProject?.(projectId)?.name.trim() : undefined) || 'the project';
  /** A project window's title: the project's name (the Window menu, the Dock, macOS Mission Control). */
  const projectTitle = (projectId: string): string => deps.describeProject?.(projectId)?.name.trim() || APP_TITLE;

  /** The main window, made (at the project's page) when it was closed: a project that comes back must have somewhere to be. */
  const mainForProject = (projectId: string, show: ShowMode): ManagedWindow | undefined => {
    if (alive(mainWin)) return mainWin;
    if (deps.quitPhase() !== 'idle') return undefined;
    const main = makeMain(show);
    deliver(main, { type: 'window.navigate', hash: projectPage(projectId) });
    return main;
  };

  /**
   * Where the main window comes forward when the project's window closes for Move back without a route of its own (Window › Move Back to
   * Main Window): the session that window had on screen, read from its carry (only the session on screen carries its route), else the
   * project's page.
   */
  const shownRouteOf = (projectId: string, from: string): string => {
    for (const id of carries.ids()) {
      if (carries.from(id) !== from || deps.projectOf?.(id) !== projectId) continue;
      const hash = carries.peek(id)?.hash;
      if (hash !== undefined && routeSessionId(hash) === id) return sessionRouteHash(id, hash);
    }
    return projectPage(projectId);
  };

  /**
   * A project goes back to the main window: its window was destroyed (closed, crashed, given up). Runs once per window, whatever the order
   * of Electron's events. Its sessions are main's again (but any out in a window of its own), and main takes over their terminals and
   * the carries the window stashed, which wait for whichever window holds each session now.
   */
  const returnProject = (win: ManagedWindow): void => {
    const owner = win.owner;
    // First, and synchronously: its terminals wait parked for the windows that hold their sessions next (§5.10 Parking).
    void deps.services()?.releaseOwner(owner, { parkTerminals: true });
    const role = registry.roleOf(owner);
    if (role?.kind === 'project') saveProject(win, role.projectId);
    const watchdog = watchdogs.get(owner);
    if (watchdog !== undefined) timers.clear(watchdog);
    watchdogs.delete(owner);
    const save = recordSaves.get(owner);
    if (save !== undefined) timers.clear(save);
    recordSaves.delete(owner);
    loaded.delete(owner);
    projectWins.delete(owner);
    everLoaded.delete(owner);
    const ending = endings.get(owner);
    endings.delete(owner);
    const byQuit = closedByQuit.delete(owner);
    answerDocks(owner, {});
    if (heldFocus.has(owner)) timers.set(() => giveBackFocus(owner), CLOSE_REFOCUS_DELAY_MS);
    if (role?.kind !== 'project') {
      registry.remove(owner);
      return;
    }
    const id = role.projectId;
    const asked = showOnCloseProject.has(id);
    const shown = asked ? showOnCloseProject.get(id) ?? shownRouteOf(id, owner) : undefined;
    showOnCloseProject.delete(id);
    if (goneProjects.delete(id)) {
      // Removed: nothing comes back, and main is left alone; nor do the carries it stashed (dropped before windows.changed is read).
      for (const c of carries.ids()) if (carries.from(c) === owner) carries.drop(c);
      registry.remove(owner);
      deps.menuChanged?.();
      return;
    }
    registry.remove(owner);   // windows.changed: the main window takes over what waits
    // A session window of this project that keeps the focus now moves back to main: its menu says so (menuMoveBackTo).
    deps.menuChanged?.();
    if (deps.quitPhase() === 'asking') {
      projectsReturnedInAsk++;   // a call-off puts its sessions in the main window (quitCalledOff); a quit that goes on kills its terminals
      return;
    }
    if (deps.quitPhase() !== 'idle') return;
    if (byQuit) {
      mainForProject(id, 'inactive');
      return;
    }
    if (ending === 'failed' || ending === 'crashed') {
      const main = mainForProject(id, 'inactive');
      if (main) {
        const name = projectNameOf(id);
        deliver(main, ending === 'failed'
          ? { type: 'notice', level: 'error', message: `Couldn’t open “${name}” in its own window.` }
          : { type: 'notice', level: 'warn', message: `The window for “${name}” stopped. Its sessions are back in the main window.` });
      }
      return;
    }
    // Closed: quietly, unless the owner asked to move it back (then main comes forward at what it showed); with no main window, one is
    // made here.
    if (shown !== undefined) {
      const main = showMainWindow();
      if (main) deliver(main, { type: 'window.navigate', hash: shown });
    } else {
      mainForProject(id, 'active');
    }
  };

  /** The session's name in a notice: its title, else "the session". */
  const titleOf = (conversationId: string): string => deps.describe(conversationId)?.title.trim() || 'the session';
  /** A session window's title: "<session> · <project>" (the Window menu, the Dock, macOS Mission Control). */
  const windowTitle = (conversationId: string): string => {
    const d = deps.describe(conversationId);
    const title = d?.title.trim();
    if (!title) return APP_TITLE;
    return d?.project ? `${title} · ${d.project}` : title;
  };

  /** keepDesktopOnClose: while `closing` closes, the other windows cannot become the key window (see WindowManagerDeps). */
  const holdFocus = (closing: ManagedWindow): void => {
    if (!deps.keepDesktopOnClose || deps.quitPhase() !== 'idle' || heldFocus.has(closing.owner)) return;
    const others = windows().filter((w) => w !== closing);
    for (const w of others) w.setFocusable(false);
    heldFocus.set(closing.owner, others);
  };
  const giveBackFocus = (closing: string): void => {
    const others = heldFocus.get(closing);
    heldFocus.delete(closing);
    for (const w of others ?? []) if (alive(w)) w.setFocusable(true);
  };

  /** Gives up a session or project window that did not load: it is destroyed, and what it held goes back with a notice. */
  const giveUp = (win: ManagedWindow): void => {
    if ((!sessionWins.has(win.owner) && !projectWins.has(win.owner)) || !alive(win)) return;
    endings.set(win.owner, 'failed');
    win.destroy();
  };

  const makeSession = (conversationId: string, spec: Omit<Extract<WindowSpec, { kind: 'session' }>, 'kind' | 'conversationId'>): ManagedWindow => {
    let win!: ManagedWindow;
    const owner = () => win.owner;
    let returned = false;
    const hooks: AppWindowHooks = {
      loaded: () => {
        const watchdog = watchdogs.get(owner());
        if (watchdog !== undefined) timers.clear(watchdog);
        watchdogs.delete(owner());
        everLoaded.add(owner());
        loaded.add(owner());
        flush(win);
      },
      pageGone: (reason: PageGoneReason) => {
        loaded.delete(owner());
        pageLeft(win, reason);
        if (reason === 'destroyed') {
          if (!returned) {
            returned = true;
            returnSession(win);
          }
          return;
        }
        if (reason === 'crash') {
          // Its renderer died: the session goes back now, and the dead window goes.
          if (!returned) {
            returned = true;
            if (!endings.has(owner())) endings.set(owner(), 'crashed');
            returnSession(win);
          }
          if (alive(win)) win.destroy();
          return;
        }
        if (reason === 'failLoad' && !everLoaded.has(owner())) {
          giveUp(win);   // its first load failed: the session never left
          return;
        }
        // A reload or a navigation: the window keeps its session, and takes its terminals back at boot.
        void deps.services()?.releaseOwner(owner(), { parkTerminals: true });
      },
      destroyed: () => void pending.delete(owner()),
      closing: () => {
        saveRecord(win);
        if (deps.quitPhase() === 'asking') closedByQuit.add(owner());
        holdFocus(win);
      },
      closed: () => {},
      refused: () => {
        // Its page kept it open (unsaved edits) and asks the owner. A "Move back" waits for the answer: Save All or Don't Save closes the
        // window and main comes forward at the session; Cancel calls it off (keepOpen). An archived session's window stays gone.
        const askedByQuit = closedByQuit.delete(owner());   // it stays: a later close is the owner's own
        giveBackFocus(owner());
        // A quit it called off (its question is in this window, whatever the quit's phase by now: the refusal ended it). Unless the owner
        // is in this window (⌘Q pressed here), the question may be on another desktop or in a minimised window while the quit visibly did
        // nothing: the main window says so, with Show window (nothing is raised by itself, §5.10 A quit).
        const asked = registry.roleOf(owner());
        if (askedByQuit && asked?.kind === 'session' && !win.isFocused() && alive(mainWin)) {
          deliver(mainWin, { type: 'window.quitRefused', conversationId: asked.conversationId });
        }
        // So does the main window's [Move back here] (a dock without `show`) once its window asks: the owner answers there, maybe on
        // another desktop after the notice's Show window, and Save All or Don't Save finishes the move back they asked for with main
        // forward at the session, where it now is. A red-button close that asks (no dock waiting) stays quiet.
        const role = registry.roleOf(owner());
        if (role?.kind === 'session' && dockAnswers.has(owner())) showOnClose.add(role.conversationId);
        answerDocks(owner(), { refused: true });   // the window that asked says where the question is (the main window's card)
      },
      focused: () => registry.noteFocus(owner()),
      frameChanged: () => saveRecordSoon(win),
    };
    win = deps.createWindow({ kind: 'session', conversationId, ...spec }, hooks);
    return win;
  };

  const makeProject = (projectId: string, spec: Omit<Extract<WindowSpec, { kind: 'project' }>, 'kind' | 'projectId'>): ManagedWindow => {
    let win!: ManagedWindow;
    const owner = () => win.owner;
    let returned = false;
    const hooks: AppWindowHooks = {
      loaded: () => {
        const watchdog = watchdogs.get(owner());
        if (watchdog !== undefined) timers.clear(watchdog);
        watchdogs.delete(owner());
        everLoaded.add(owner());
        loaded.add(owner());
        flush(win);
      },
      pageGone: (reason: PageGoneReason) => {
        loaded.delete(owner());
        pageLeft(win, reason);
        if (reason === 'destroyed') {
          if (!returned) {
            returned = true;
            returnProject(win);
          }
          return;
        }
        if (reason === 'crash') {
          // Its renderer died: the project goes back now, and the dead window goes.
          if (!returned) {
            returned = true;
            if (!endings.has(owner())) endings.set(owner(), 'crashed');
            returnProject(win);
          }
          if (alive(win)) win.destroy();
          return;
        }
        if (reason === 'failLoad' && !everLoaded.has(owner())) {
          giveUp(win);   // its first load failed: the project never left
          return;
        }
        // A reload or a navigation: the window keeps its project. Its terminals wait parked, and the carries it stashed wait too: its
        // fresh page takes both back at boot like any hand-over (it cannot know which of its sessions stashed one).
        void deps.services()?.releaseOwner(owner(), { parkTerminals: true });
        if (carries.release(owner()).length > 0) announce();
      },
      destroyed: () => void pending.delete(owner()),
      closing: () => {
        saveRecord(win);
        if (deps.quitPhase() === 'asking') closedByQuit.add(owner());
        holdFocus(win);
      },
      closed: () => {},
      refused: () => {
        // Its page kept it open (unsaved edits) and asks the owner, as a session window's does (see makeSession's).
        const askedByQuit = closedByQuit.delete(owner());
        giveBackFocus(owner());
        const role = registry.roleOf(owner());
        if (askedByQuit && role?.kind === 'project' && !win.isFocused() && alive(mainWin)) {
          deliver(mainWin, { type: 'window.quitRefused', projectId: role.projectId });
        }
        // A [Move back here] it kept waiting finishes, once answered there, with main forward at what that window had on screen.
        if (role?.kind === 'project' && dockAnswers.has(owner()) && !showOnCloseProject.has(role.projectId)) {
          showOnCloseProject.set(role.projectId, undefined);
        }
        answerDocks(owner(), { refused: true });
      },
      focused: () => registry.noteFocus(owner()),
      frameChanged: () => saveRecordSoon(win),
    };
    win = deps.createWindow({ kind: 'project', projectId, ...spec }, hooks);
    return win;
  };

  const popOut: WindowsBinding['popOut'] = async (caller, conversationId, o) => {
    if (deps.quitPhase() !== 'idle') throw new Error('MuxCode is quitting');
    if (registry.hostOf(conversationId) !== undefined) {
      focusHost(conversationId, o.hash);
      return { opened: false, focused: true };
    }
    const from = windowOf(caller);
    // A drag let go where nothing took it: only when the pointer really is outside the window it started in (never another window's
    // bounds: it may be on another desktop, or minimised, §5.10 Placement).
    if (o.outside && (!from || !pointerOutside(deps.cursor(), from.getBounds()))) return { opened: false };
    // Beside the window that asked when that is a session's (a new session) or a project's window (one of its sessions), else main.
    const cascade = o.near === 'self' || (from && registry.roleOf(from.owner)?.kind === 'project') ? from : alive(mainWin) ? mainWin : from;
    const placement = sessionWindowBounds({
      record: deps.records.session(conversationId), lastSize: deps.records.lastSize(), workAreas: deps.workAreas(),
      ...(o.at === 'cursor' ? { at: 'cursor' as const, cursor: deps.cursor() } : {}),
      ...(cascade ? { from: cascade.getBounds() } : {}),
    });
    // No room for what it carries (every carry waiting holds something): it does not open, so its window keeps it all (§5.10).
    if (o.carry && !carries.set(conversationId, o.carry)) throw new Error(TOO_MANY_CARRIES);
    let win: ManagedWindow;
    try {
      win = makeSession(conversationId, {
        hash: sessionRouteHash(conversationId, o.hash), bounds: placement.bounds, maximized: placement.maximized,
        title: windowTitle(conversationId), show: 'active',
      });
    } catch (err) {
      if (o.carry) carries.drop(conversationId);
      throw err;
    }
    sessionWins.set(win.owner, win);
    // From here on the session's host is the new window: a terminal.open that resolves later lands with it (§5.10 Parking).
    registry.addSession(win.owner, conversationId);
    deps.services()?.parkTerminals(conversationId);
    saveSession(win, conversationId, placement.maximized);
    watchdogs.set(win.owner, timers.set(() => {
      watchdogs.delete(win.owner);
      if (!everLoaded.has(win.owner)) giveUp(win);
    }, LOAD_WATCHDOG_MS));
    return { opened: true };
  };

  const popOutProject: WindowsBinding['popOutProject'] = async (caller, projectId, o) => {
    if (deps.quitPhase() !== 'idle') throw new Error('MuxCode is quitting');
    if (registry.projectHostOf(projectId) !== undefined) {
      focusProject(projectId, o.hash);
      return { opened: false, focused: true };
    }
    const from = windowOf(caller);
    if (o.outside && (!from || !pointerOutside(deps.cursor(), from.getBounds()))) return { opened: false };
    const cascade = alive(mainWin) ? mainWin : from;
    const placement = sessionWindowBounds({
      record: deps.records.project?.(projectId), lastSize: deps.records.lastProjectSize?.(), workAreas: deps.workAreas(),
      min: MIN_PROJECT_WINDOW_SIZE, fallback: DEFAULT_PROJECT_WINDOW_SIZE,
      ...(o.at === 'cursor' ? { at: 'cursor' as const, cursor: deps.cursor() } : {}),
      ...(cascade ? { from: cascade.getBounds() } : {}),
    });
    // What goes: the project's sessions, but none out in a window of its own (that window keeps it), and only their own carries.
    const going = new Set((deps.sessionsOf?.(projectId) ?? []).filter((id) => registry.hostOf(id) === undefined));
    const held: string[] = [];
    for (const [id, carry] of Object.entries(o.carries ?? {})) {
      if (!going.has(id)) continue;
      if (!carries.set(id, carry)) {
        // No room for one of them: the project does not move, and the main window keeps everything it sent.
        for (const h of held) carries.drop(h);
        throw new Error(TOO_MANY_CARRIES);
      }
      held.push(id);
    }
    let win: ManagedWindow;
    try {
      win = makeProject(projectId, {
        hash: projectRoute(projectId, o.hash), bounds: placement.bounds, maximized: placement.maximized, title: projectTitle(projectId), show: 'active',
      });
    } catch (err) {
      for (const id of held) carries.drop(id);
      throw err;
    }
    projectWins.set(win.owner, win);
    // From here on its sessions' host is the new window: a terminal.open that resolves later lands with it (§5.10 Parking).
    registry.addProject(win.owner, projectId);
    deps.menuChanged?.();   // a session window of this project now moves back to it (menuMoveBackTo)
    for (const id of going) deps.services()?.parkTerminals(id);
    saveProject(win, projectId, placement.maximized);
    watchdogs.set(win.owner, timers.set(() => {
      watchdogs.delete(win.owner);
      if (!everLoaded.has(win.owner)) giveUp(win);
    }, LOAD_WATCHDOG_MS));
    return { opened: true };
  };

  const focusHost = (conversationId: string, hash?: string): boolean => {
    const host = registry.hostOf(conversationId);
    const own = host !== undefined ? sessionWins.get(host) : undefined;
    if (alive(own)) {
      raise(own);
      if (hash !== undefined) deliver(own, { type: 'window.navigate', hash: sessionRouteHash(conversationId, hash) });
      return true;
    }
    const project = projectWindowOfSession(conversationId);
    if (project) {
      raise(project);
      const route = hash === undefined ? undefined : sessionRouteHash(conversationId, hash);
      deliver(project, route === undefined || route === sessionRouteHash(conversationId)
        ? { type: 'session.open', conversationId }
        : { type: 'window.navigate', hash: route });
      return true;
    }
    const main = showMainWindow();
    if (!main) return false;
    const route = hash === undefined ? undefined : sessionRouteHash(conversationId, hash);
    deliver(main, route === undefined || route === sessionRouteHash(conversationId)
      ? { type: 'session.open', conversationId }
      : { type: 'window.navigate', hash: route });
    return true;
  };

  const focusProject = (projectId: string, hash?: string): boolean => {
    const win = projectWindow(projectId);
    if (win) {
      raise(win);
      if (hash !== undefined) deliver(win, { type: 'window.navigate', hash: projectRoute(projectId, hash) });
      return true;
    }
    const main = showMainWindow();
    if (!main) return false;
    deliver(main, { type: 'window.navigate', hash: hash === undefined ? projectPage(projectId) : projectRoute(projectId, hash) });
    return true;
  };

  /** The answer windows.dock (or dockProject) waits for from `owner`'s window: it went, or its page refused, or it timed out. */
  const dockAnswer = (owner: string): Promise<{ refused?: true }> => new Promise<{ refused?: true }>((resolve) => {
    const timer = timers.set(() => answerDocks(owner, {}), DOCK_ANSWER_TIMEOUT_MS);
    dockAnswers.set(owner, [...(dockAnswers.get(owner) ?? []), (a) => {
      timers.clear(timer);
      resolve(a);
    }]);
  });

  const binding: WindowsBinding = {
    popOut,
    async dock(conversationId, o) {
      // Nothing of a session that is gone goes back (closeFor; DESIGN §6.20 "Gone"), as moveBack says: its window is not closed again,
      // its page does not ask again, and the answer promises nothing (the main window's card for it offers no Move back either).
      if (gone.has(conversationId)) return {};
      const host = registry.hostOf(conversationId);
      const win = host !== undefined ? sessionWins.get(host) : undefined;
      if (!alive(win)) return {};
      if (o.show) showOnClose.add(conversationId);
      const answer = dockAnswer(win.owner);
      win.close();   // the same guarded path as the red button: the page may still refuse (unsaved edits)
      return answer;
    },
    popOutProject,
    async dockProject(projectId, o) {
      // Nothing of a project removed while out goes back (closeForProject); its window is not closed again.
      if (goneProjects.has(projectId)) return {};
      const win = projectWindow(projectId);
      if (!win) return {};
      if (o.show) showOnCloseProject.set(projectId, o.hash !== undefined ? projectRoute(projectId, o.hash) : showOnCloseProject.get(projectId));
      const answer = dockAnswer(win.owner);
      win.close();   // guarded, like the red button: its page may still refuse (unsaved edits)
      return answer;
    },
    async focusProject(projectId, o) {
      return focusProject(projectId, o.hash);
    },
    closeForProject(projectId) {
      // Removed from MuxCode (from any window or a phone): its window closes without giving anything back. Its page may refuse (unsaved
      // edits): then the window stays, and says the project is gone.
      const win = projectWindow(projectId);
      if (!win) return;
      goneProjects.add(projectId);
      win.close();
      if (alive(win)) deps.menuChanged?.();
    },
    closeFor(conversationId) {
      // Archived or deleted (from any window or a phone): its carry goes, and its window closes without giving anything back. Its page
      // may still refuse (unsaved edits): then the window stays, and says the session is gone.
      const listed = waiting(conversationId);
      carries.drop(conversationId);
      if (listed) announce();
      const host = registry.hostOf(conversationId);
      const win = host !== undefined ? sessionWins.get(host) : undefined;
      if (!alive(win)) return;
      gone.add(conversationId);
      win.close();
      // Still open (its page asks about unsaved edits): its menu no longer offers Move Back.
      if (alive(win)) deps.menuChanged?.();
    },
    restored(conversationId) {
      // Unarchived while a window of it stayed open (its page refused closeFor's close): it is an ordinary session window again.
      if (gone.delete(conversationId)) deps.menuChanged?.();
    },
    async focus(conversationId, o) {
      return focusHost(conversationId, o.hash);
    },
    async showMain(o) {
      const main = showMainWindow();
      if (!main) return;
      if (o.hash !== undefined) deliver(main, { type: 'window.navigate', hash: o.hash });
      if (o.action !== undefined) deliver(main, { type: 'menu', action: o.action });
    },
    list,
    stash(conversationId, carry) {
      // Only the session's host stashes (the handler checked it): its carry is its own until its page goes, and waits for nobody. A
      // session archived or deleted while out (closeFor) keeps none: its window, still open for its unsaved edits, gives nothing back.
      if (gone.has(conversationId)) return;
      const before = waiting(conversationId);
      const stashed = carries.set(conversationId, carry, registry.hostOwner(conversationId) ?? undefined);
      if (waiting(conversationId) !== before) announce();
      // Refused for room (every other carry is a window's own): the window hears it, and stashes again with its next change.
      if (!stashed) throw new Error(TOO_MANY_CARRIES);
    },
    takeCarry(conversationId) {
      const before = waiting(conversationId);
      const carry = carries.take(conversationId);
      if (before) announce();
      return carry;
    },
    keepOpen(owner) {
      // Cancel in the window's unsaved-edits question: nothing closes, and a Move back that asked is called off (a later close is quiet).
      const role = registry.roleOf(owner);
      if (role?.kind === 'session') showOnClose.delete(role.conversationId);
      else if (role?.kind === 'project') showOnCloseProject.delete(role.projectId);
    },
    setEdited(owner, on) {
      const win = windowOf(owner);
      if (!win) return;
      win.setDocumentEdited(on);
      if (on) edited.add(owner);
      else edited.delete(owner);
    },
    setInterruptible(owner, on) {
      if (!windowOf(owner) || interruptible.has(owner) === on) return;
      if (on) interruptible.add(owner);
      else interruptible.delete(owner);
      deps.menuChanged?.();
    },
    hostOwner: (conversationId) => registry.hostOwner(conversationId),
  };

  const openTarget = (target: OpenTarget): void => {
    if (target.kind === 'session') {
      focusHost(target.conversationId);
      return;
    }
    const main = showMainWindow();
    if (main) deliver(main, { type: 'routines.open', ...(target.routineId ? { routineId: target.routineId } : {}) });
  };

  const roleOfFocused = (focusedOwner: string | null): { win: ManagedWindow; role: WindowRole } | undefined => {
    const win = focusedOwner !== null ? windowOf(focusedOwner) : undefined;
    const role = win ? registry.roleOf(win.owner) : undefined;
    return win && role ? { win, role } : undefined;
  };
  const moveBack = (focusedOwner: string | null): void => {
    const role = roleOfFocused(focusedOwner)?.role;
    if (role?.kind === 'project') {
      // The project goes back, and main comes forward at what that window had on screen. Not one that was removed (its item is greyed).
      if (!goneProjects.has(role.projectId)) void binding.dockProject(role.projectId, { show: true });
      return;
    }
    // Nothing of a session that is gone goes back (its menu item is greyed): Close Window is the way out.
    if (role?.kind !== 'session' || gone.has(role.conversationId)) return;
    // The same guarded close as the red button (its page may still refuse), then main comes forward at the session.
    void binding.dock(role.conversationId, { show: true });
  };

  const saveFrames = (): void => {
    try {
      if (alive(mainWin)) saveMain(mainWin);
      for (const win of [...projectWins.values(), ...sessionWins.values()]) saveRecord(win);
    } catch (err) {
      log('[muxcode] saving the window frames failed', err);
    }
  };

  return {
    registry,
    binding,
    openTarget,
    menuKind: (focusedOwner) => roleOfFocused(focusedOwner)?.role.kind ?? 'main',
    menuSessionGone(focusedOwner) {
      const role = roleOfFocused(focusedOwner)?.role;
      return (role?.kind === 'session' && gone.has(role.conversationId)) || (role?.kind === 'project' && goneProjects.has(role.projectId));
    },
    menuMoveBackTo(focusedOwner) {
      const role = roleOfFocused(focusedOwner)?.role;
      return role?.kind === 'session' && projectWindowOfSession(role.conversationId) ? 'project' : 'main';
    },
    menuInterruptible(focusedOwner) {
      const win = roleOfFocused(focusedOwner)?.win ?? (alive(mainWin) ? mainWin : undefined);
      return !!win && interruptible.has(win.owner);
    },
    moveBack,
    runMenuAction(action, focusedOwner) {
      const focused = roleOfFocused(focusedOwner);
      switch (menuRoute(action, focused?.role.kind ?? null)) {
        case 'none':
          return;
        case 'moveBack':
          moveBack(focusedOwner);
          return;
        case 'focused':
          if (focused) {
            deliver(focused.win, { type: 'menu', action });
            return;
          }
          break;
        case 'main':
          break;
      }
      // None once a quit is past asking (showMainWindow).
      const main = showMainWindow();
      if (!main) return;
      // Mission Control asked for in a session or project window opens it in main: its destination, never main's own ⌘O, which toggles
      // (R3) and would take main off Mission Control when it is there already. The palette's "MuxCode Mission Control" does the same.
      if (focused && focused.role.kind !== 'main' && action === 'missionControl') deliver(main, { type: 'window.navigate', hash: MISSION_CONTROL_HASH });
      else deliver(main, { type: 'menu', action });
    },
    activate() {
      if (dockClickShowsMain(alive(mainWin), windows())) showMainWindow();
    },
    secondInstance() {
      const last = registry.lastFocused();
      const win = last !== null ? windowOf(last) : undefined;
      if (win) raise(win);
      else showMainWindow();
    },
    main: () => (alive(mainWin) ? mainWin : null),
    windows,
    windowOf,
    createMain: () => makeMain('active'),
    showMainWindow,
    deliver,
    isLoaded: (win) => alive(win) && loaded.has(win.owner),
    focusHost,
    focusProject,
    quitAsked() {
      returnedInAsk = [];
      mainClosedInAsk = false;
      projectsReturnedInAsk = 0;
      saveFrames();
    },
    quitCalledOff() {
      const returned = returnedInAsk;
      const mainClosed = mainClosedInAsk;
      const projectsBack = projectsReturnedInAsk;
      returnedInAsk = [];
      mainClosedInAsk = false;
      projectsReturnedInAsk = 0;
      // The sessions and projects that came back went to the registry's main already (windows.changed), or to a project window still open;
      // only a main window closed while the quit asked (the owner's own close, during the first pass), or one they need, is missing. Made
      // inactive: never raised for a call-off.
      const toMain = returned.filter((id) => registry.hostOf(id) === undefined && registry.projectWindowOf(id) === undefined);
      if (alive(mainWin) || (!mainClosed && toMain.length === 0 && projectsBack === 0)) return;
      const main = makeMain('inactive');
      const last = toMain.at(-1);
      if (last !== undefined) deliver(main, { type: 'session.open', conversationId: last });
    },
    saveFrames,
  };
}
