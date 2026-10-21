// Global keyboard shortcuts (DESIGN §7). One window keydown listener matches the registry below and dispatches to uiStore
// actions. Views can override an action while mounted with registerShortcutHandler (LIFO; return false to fall through),
// e.g. the session view takes over ⌘J to toggle its own terminal dock.
// ↵ / ⇧↵ / esc are view-local (composer, permission card, dialogs), not global.
// In Electron the native application menu owns some accelerators (MENU_OWNED_SHORTCUTS, src/main/menu.ts): the menu sends one `menu`
// event that lib/menuActions.ts runs through runShortcut(), and the keydown registry lets those combos pass so nothing runs twice.

import { useEffect, useRef } from 'react';
import type { SessionTab } from './router';
import { routeProjectId } from './router';
import { DEFAULT_UI_SCALE } from '@shared/zoom';
import { PROVIDER_CAPS } from '@shared/providers';
import { useAppStore } from '../state/appStore';
import { useProjectsStore } from '../state/projectsStore';
import { BACK_ROUTES, selectAnyOverlayOpen, selectRightPanelVisible, useUiStore } from '../state/uiStore';
import { goBack } from './back';
import { sessionProviderNow } from './provider';
import { mostRecentProjectId } from '../components/sidebar/sidebarModel';
import { liveConversationId } from '../state/windowsStore';
import { popOutSession } from './sessionCarry';
import { ownSessionGone, sessionGone } from './sessionGone';
import { moveBackToMain, showMainWindow } from './sessionWindows';
import { projectWindowId, sessionWindowId } from './windowMode';

export type ShortcutId =
  | 'palette' | 'switcher' | 'newSession' | 'newWorkspace' | 'search' | 'terminal' | 'rightPanel' | 'mission' | 'settings' | 'back'
  | 'tabChat' | 'tabFiles' | 'tabGit' | 'tabTasks' | 'tabAgents' | 'tabTerminal' | 'tabBrowser'
  | 'browserDock'
  | 'sessionWindow'
  | 'zoomIn' | 'zoomOut' | 'zoomReset';

export interface KeyCombo {
  /** Lower-case `KeyboardEvent.key` ('k', ',', '1'). */
  key: string;
  /** `KeyboardEvent.code` fallback for non-QWERTY layouts ('KeyK', 'Comma', 'Digit1'). */
  code: string;
  shift?: boolean;
  alt?: boolean;
  /** Extra characters this combo also accepts. ⌘+ is typed as ⌘⇧=, so zoom-in has to answer to both "=" and "+". */
  keys?: readonly string[];
  /** Extra physical codes, for keys that exist twice on the board (the numpad). */
  codes?: readonly string[];
  /** Match whether or not shift is held. Only the zoom combos need it, for exactly the reason above. */
  anyShift?: boolean;
}

export interface ShortcutSpec {
  id: ShortcutId;
  combo: KeyCombo;
  /** Display glyph, e.g. "⌘⇧A". */
  glyph: string;
  label: string;
}

const spec = (id: ShortcutId, key: string, code: string, glyph: string, label: string, shift = false): ShortcutSpec =>
  ({ id, combo: { key, code, shift }, glyph, label });

export const SHORTCUTS: Readonly<Record<ShortcutId, ShortcutSpec>> = {
  palette: spec('palette', 'k', 'KeyK', '⌘K', 'Command palette'),
  switcher: spec('switcher', 'a', 'KeyA', '⌘⇧A', 'Switch account', true),
  newSession: spec('newSession', 'n', 'KeyN', '⌘⇧N', 'New session', true),
  newWorkspace: spec('newWorkspace', 'n', 'KeyN', '⌘N', 'New project'),
  search: spec('search', 'f', 'KeyF', '⌘F', 'Search sessions'),
  terminal: spec('terminal', 'j', 'KeyJ', '⌘J', 'Toggle terminal'),
  browserDock: spec('browserDock', 'j', 'KeyJ', '⌘⇧J', 'Toggle browser panel', true),
  rightPanel: spec('rightPanel', 'c', 'KeyC', '⌘⇧C', 'Toggle right panel', true),
  mission: spec('mission', 'o', 'KeyO', '⌘O', 'Mission Control'),
  settings: spec('settings', ',', 'Comma', '⌘,', 'Settings'),
  back: spec('back', '[', 'BracketLeft', '⌘[', 'Back'),
  tabChat: spec('tabChat', '1', 'Digit1', '⌘1', 'Chat'),
  tabFiles: spec('tabFiles', '2', 'Digit2', '⌘2', 'Files'),
  tabGit: spec('tabGit', '3', 'Digit3', '⌘3', 'Git'),
  tabTasks: spec('tabTasks', '4', 'Digit4', '⌘4', 'Tasks'),
  // Terminal keeps ⌘5 (unchanged muscle memory); the Agents tab, added after Tasks, takes ⌘6.
  tabTerminal: spec('tabTerminal', '5', 'Digit5', '⌘5', 'Terminal'),
  tabAgents: spec('tabAgents', '6', 'Digit6', '⌘6', 'Agents'),
  tabBrowser: spec('tabBrowser', '7', 'Digit7', '⌘7', 'Browser'),
  // Session windows (DESIGN §6.20): in the main window, Open in new window; in a session window, Move back to main window. The page owns
  // the key, not the native menu, so the Files editor keeps ⌘⇧O for Go to Symbol while it has the focus (EDITOR_OWNED_SHORTCUTS; the menu
  // item only shows the glyph).
  sessionWindow: spec('sessionWindow', 'o', 'KeyO', '⌘⇧O', 'Open in new window', true),
  // Zoom cannot use spec(): each combo answers to more than one character and more than one physical key. On a US layout ⌘+ is
  // literally ⌘⇧=, so `anyShift` is what makes both ⌘= and ⌘⇧= mean "zoom in"; the numpad is a second physical key again.
  // Deliberately no layout-guessed codes (QWERTZ 'BracketRight', AZERTY 'Slash'): on US those are ⌘] and ⌘/, which would then
  // false-match. Non-QWERTY layouts are covered by the character path instead.
  zoomIn: { id: 'zoomIn', combo: { key: '=', keys: ['+'], code: 'Equal', codes: ['NumpadAdd'], anyShift: true }, glyph: '⌘+', label: 'Zoom in' },
  zoomOut: { id: 'zoomOut', combo: { key: '-', keys: ['_'], code: 'Minus', codes: ['NumpadSubtract'], anyShift: true }, glyph: '⌘−', label: 'Zoom out' },
  zoomReset: { id: 'zoomReset', combo: { key: '0', code: 'Digit0', codes: ['Numpad0'] }, glyph: '⌘0', label: 'Actual size' },
};

export const TAB_SHORTCUTS: Readonly<Record<SessionTab, ShortcutId>> = {
  chat: 'tabChat', files: 'tabFiles', git: 'tabGit', tasks: 'tabTasks', agents: 'tabAgents', terminal: 'tabTerminal', browser: 'tabBrowser',
};

export function shortcutGlyph(id: ShortcutId): string {
  return SHORTCUTS[id].glyph;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return true;
  const p = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? '';
  return /mac|iphone|ipad/i.test(p) || /Mac OS X/.test(navigator.userAgent);
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/** Characters the registry matches by `key`. Anything else (Cyrillic "л", AZERTY's digit row "&") falls back to the physical `code`. */
const REGISTRY_KEY_RE = /^[a-z0-9,[+=_-]$/;

/**
 * ⌘ on macOS; elsewhere (and in tests) ⌘ or Ctrl. The typed character wins when it is one the registry uses, so on AZERTY / Dvorak the
 * key labelled K is ⌘K (the physical KeyK position typing "t" must not open the palette); non-Latin layouts match by position.
 */
export function comboMatches(e: KeyLike, combo: KeyCombo, mac = isMacPlatform()): boolean {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.metaKey || e.ctrlKey;
  if (!mod || e.altKey !== !!combo.alt) return false;
  if (!combo.anyShift && e.shiftKey !== !!combo.shift) return false;
  const key = (e.key ?? '').toLowerCase();
  if (REGISTRY_KEY_RE.test(key)) return key === combo.key || !!combo.keys?.includes(key);
  return e.code === combo.code || !!combo.codes?.includes(e.code);
}

export function matchShortcut(e: KeyLike, mac = isMacPlatform()): ShortcutId | undefined {
  for (const s of Object.values(SHORTCUTS)) if (comboMatches(e, s.combo, mac)) return s.id;
  return undefined;
}

/** `e` is the keydown, or undefined when the native menu triggered the shortcut. */
type Handler = (e: KeyboardEvent | undefined) => boolean | void;
const overrides = new Map<ShortcutId, Handler[]>();

/** Override a shortcut while mounted. The newest handler runs first; returning `false` falls through to the next one. */
export function registerShortcutHandler(id: ShortcutId, handler: Handler): () => void {
  const list = overrides.get(id) ?? [];
  list.unshift(handler);
  overrides.set(id, list);
  return () => {
    const l = overrides.get(id);
    if (!l) return;
    const i = l.indexOf(handler);
    if (i >= 0) l.splice(i, 1);
    if (l.length === 0) overrides.delete(id);
  };
}

/** React helper for registerShortcutHandler; the latest handler closure is always used. */
export function useShortcut(id: ShortcutId, handler: Handler, enabled = true): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => (enabled ? registerShortcutHandler(id, (e) => ref.current(e)) : undefined), [id, enabled]);
}

/**
 * ⌘⇧O and Session › Open in New Window / Move Back to Main Window (DESIGN §6.20). A session window moves its session back to the main
 * window, which comes forward at it — unless its session is gone (archived or deleted while out): nothing of it goes back, so the key
 * does nothing there (its menu item is greyed; Close window is the way out). The main window opens the session on screen in a window of
 * its own (asking first about unsaved edits, like every way to pop a session out) — only a session it holds: on a popped session's card
 * the key does nothing, as ⌘1–7 do nothing there, so no key pressed in the main window ever raises a window on another desktop.
 */
export function toggleSessionWindow(): void {
  const own = sessionWindowId();
  if (own !== undefined) {
    if (sessionGone(own)) return;
    return void moveBackToMain(own);
  }
  const id = liveConversationId(useUiStore.getState().route);
  if (id !== undefined) void popOutSession(id);
}

/** Default global actions (uiStore). */
export function runDefaultShortcut(id: ShortcutId): void {
  const ui = useUiStore.getState();
  const tab = (t: SessionTab) => ui.setSessionTab(t);
  // A session window has no sidebar to search; New project is the main window's (the native menu hands it over, and so does this). In
  // the window of a session that is gone the account switcher does not open: there is no session to switch (its menu item is greyed).
  if (sessionWindowId() !== undefined) {
    if (id === 'search') return;
    if (id === 'newWorkspace') return void showMainWindow({ action: 'newProject' });
    if (id === 'switcher' && !ui.switcher && ownSessionGone()) return;
  }
  // A project window has its sidebar (⌘F searches it); New project is the main window's (DESIGN §6.21).
  if (projectWindowId() !== undefined && id === 'newWorkspace') return void showMainWindow({ action: 'newProject' });
  switch (id) {
    case 'palette': return ui.togglePalette();
    case 'switcher': return ui.switcher ? ui.closeSwitcher() : ui.openSwitcher();
    case 'newSession': {
      // The route's project, else the selection, else the most recently used project (not simply the first one). A session window's is
      // its own session's project: the new session opens in a window of its own beside it (DESIGN §6.20).
      const p = useProjectsStore.getState();
      const own = sessionWindowId();
      // …and a project window's is its project.
      const ownProject = own !== undefined ? p.summaries.find((s) => s.conversation.id === own)?.conversation.projectId : projectWindowId();
      const projectId = ownProject ?? routeProjectId(ui.route) ?? p.selectedProjectId ?? mostRecentProjectId(p.projects, p.summaries);
      return ui.openNewSession({ projectId });
    }
    case 'newWorkspace': return ui.setNewWorkspaceOpen(true);
    case 'search': return ui.focusSearch();
    case 'terminal':
      // The dock lives in the right panel: on a session with the panel hidden, ⌘J reveals it with the dock open instead of toggling unseen.
      if (ui.route.name === 'session' && ui.route.tab !== 'terminal' && !selectRightPanelVisible(ui)) {
        ui.setTerminalOpen(true);
        return ui.toggleRightPanel();
      }
      return ui.toggleTerminal();
    case 'browserDock':
      // A Grok session has no agent browser, so no dock (DESIGN §6.22): the key does nothing there, rather than flip the dock unseen.
      if (ui.route.name === 'session' && !PROVIDER_CAPS[sessionProviderNow(ui.route.conversationId)].agentBrowser) return;
      // Same reveal rule as ⌘J: on a session with the right panel hidden, open the dock AND the panel rather than toggling unseen.
      if (ui.route.name === 'session' && ui.route.tab !== 'browser' && !selectRightPanelVisible(ui)) {
        ui.setBrowserDockOpen(true);
        return ui.toggleRightPanel();
      }
      return ui.toggleBrowserDock();
    case 'rightPanel': return ui.toggleRightPanel();
    case 'mission': return ui.route.name === 'mission' ? goBack() : ui.navigate({ name: 'mission' });   // R3: ⌘O toggles
    case 'back': return goBack();
    case 'settings': return ui.navigate({ name: 'settings' });
    case 'tabChat': return tab('chat');
    case 'tabFiles': return tab('files');
    case 'tabGit': return tab('git');
    case 'tabTasks': return tab('tasks');
    case 'tabAgents': return tab('agents');
    case 'tabTerminal': return tab('terminal');
    case 'tabBrowser': return tab('browser');
    case 'sessionWindow': return toggleSessionWindow();
    // The store clamps to ZOOM_STEPS, so holding ⌘− simply stops at 90 % instead of reaching a size nothing was designed for.
    case 'zoomIn': return void useAppStore.getState().stepUiScale(1);
    case 'zoomOut': return void useAppStore.getState().stepUiScale(-1);
    case 'zoomReset': return void useAppStore.getState().setUiScale(DEFAULT_UI_SCALE);
  }
}

/** Shortcuts the Files tab's code editor keeps for itself while it has focus (Monaco's find, outdent and Go to Symbol). */
export const EDITOR_OWNED_SHORTCUTS: ReadonlySet<ShortcutId> = new Set<ShortcutId>(['search', 'back', 'sessionWindow']);

/**
 * The in-app browser (§5.19a, DESIGN §6.14, §7). Its section carries BROWSER_SURFACE_ATTR; the hidden textarea that stands in for the
 * page (the page's keyboard focus) carries BROWSER_PAGE_ATTR. Anywhere in the section ⌘[ is the browser's Back, not MuxCode's; inside
 * the page ⌘F and ⌘K are the page's too (a web app's own find and palette). Everything else stays MuxCode's.
 */
export const BROWSER_SURFACE_ATTR = 'data-browser-surface';
export const BROWSER_PAGE_ATTR = 'data-browser-page';
export const SURFACE_OWNED_SHORTCUTS: ReadonlySet<ShortcutId> = new Set<ShortcutId>(['back']);
export const PAGE_OWNED_SHORTCUTS: ReadonlySet<ShortcutId> = new Set<ShortcutId>(['back', 'search', 'palette']);

/** The target is inside an in-app browser (its chrome or its page). */
export function inBrowserSurface(target: EventTarget | null | undefined): boolean {
  return typeof Element !== 'undefined' && target instanceof Element && !!target.closest(`[${BROWSER_SURFACE_ATTR}]`);
}

/** The target is an in-app browser's page (its keyboard sink). */
export function inBrowserPage(target: EventTarget | null | undefined): boolean {
  return typeof Element !== 'undefined' && target instanceof Element && !!target.closest(`[${BROWSER_PAGE_ATTR}]`);
}

/**
 * Shortcuts whose accelerator the native application menu owns (MENU_ACCELERATORS in src/shared/ipc.ts; a test keeps them equal). With
 * the Electron bridge the menu fires them, so handleShortcutEvent lets these combos through (setNativeMenuShortcuts(true)). ⌘⇧O is not
 * one of them: the menu only draws it (MENU_DISPLAY_ONLY), and the page keeps the key (the Files editor's Go to Symbol).
 */
export const MENU_OWNED_SHORTCUTS: ReadonlySet<ShortcutId> = new Set<ShortcutId>([
  'palette', 'switcher', 'newSession', 'newWorkspace', 'terminal', 'rightPanel', 'mission', 'settings',
  'zoomIn', 'zoomOut', 'zoomReset',
]);

/**
 * Shortcuts a held key should keep firing, rather than being swallowed after the first press. Holding ⌘− to shrink the UI is the
 * one combo where repeating is the point; stepZoom clamps at the ends, so it still cannot run away.
 */
const REPEATABLE_SHORTCUTS: ReadonlySet<ShortcutId> = new Set<ShortcutId>(['zoomIn', 'zoomOut']);

let nativeMenuShortcuts = false;

/** bootstrap turns this on when the Electron bridge (and so the native menu) is present. */
export function setNativeMenuShortcuts(on: boolean): void {
  nativeMenuShortcuts = on;
}

export function nativeMenuOwns(id: ShortcutId): boolean {
  return nativeMenuShortcuts && MENU_OWNED_SHORTCUTS.has(id);
}

/**
 * Run a shortcut's action: registered view handlers first (newest first; `false` falls through), then the default uiStore action.
 * While the sign-in dialog is open the default actions pause (returns false; registered handlers still run). `e` is undefined when
 * the native menu triggered it.
 */
export function runShortcut(id: ShortcutId, e?: KeyboardEvent): boolean {
  const ui = useUiStore.getState();
  let handled = false;
  for (const h of [...(overrides.get(id) ?? [])]) {
    let result: boolean | void;
    try {
      result = h(e);
    } catch (err) {
      console.error('[shortcuts] handler failed', id, err);   // a broken view handler falls through to the next one / the default
      continue;
    }
    if (result !== false) {
      handled = true;
      break;
    }
  }
  if (!handled && ui.signIn) return false;
  if (!handled) runDefaultShortcut(id);
  return true;
}

/**
 * Handle one keydown. Returns true when a shortcut ran (the event is then prevented).
 * Every registry shortcut is a ⌘-combo, so they also fire while a text input has focus; plain keys (↵, esc) are never global.
 * While the sign-in dialog is open (an OAuth attempt in flight) the default actions pause and the event passes through, so no
 * other overlay opens over it and the route never changes underneath; registered handlers still run.
 * A combo the native menu owns passes through untouched (the menu runs it); only its key repeats are swallowed, so holding ⌘K does
 * not toggle the palette over and over.
 */
export function handleShortcutEvent(e: KeyboardEvent, mac = isMacPlatform()): boolean {
  if (e.defaultPrevented || e.isComposing) return false;
  const id = matchShortcut(e, mac);
  if (!id) return false;
  // Combos that belong to what has the focus stand down BEFORE the repeat rule, or their key repeats would be swallowed here and
  // never reach the owner (a held ⌘[ in the browser, ⌘F in a page's own find). Inside the code editor its own find (⌘F) and outdent
  // (⌘[) win over Search sessions and Back; in the in-app browser, Back is the browser's, and inside its page ⌘F / ⌘K are the page's.
  if (EDITOR_OWNED_SHORTCUTS.has(id) && e.target instanceof Element && e.target.closest('.monaco-editor')) return false;
  if (SURFACE_OWNED_SHORTCUTS.has(id) && inBrowserSurface(e.target)) return false;
  if (PAGE_OWNED_SHORTCUTS.has(id) && inBrowserPage(e.target)) return false;
  if (e.repeat && !REPEATABLE_SHORTCUTS.has(id)) {
    e.preventDefault();
    return true;
  }
  if (nativeMenuOwns(id)) return false;
  const ui = useUiStore.getState();
  // Tab shortcuts only mean something inside a session; elsewhere let the event through.
  if (id.startsWith('tab') && ui.route.name !== 'session' && ui.route.name !== 'handoff' && !overrides.has(id)) return false;
  if (!runShortcut(id, e)) return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}

/** Text entry of any kind: single-letter keys and Esc-back never fire from inside one. */
export const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], .xterm';
/**
 * Marks a listbox that is part of the page (Mission Control's inbox queue, DESIGN §6.8 Inbox), not a popup: it is always there, so
 * it must not block R3 Esc-back the way an open select or mention list does.
 */
export const INLINE_LISTBOX_ATTR = 'data-inline-listbox';
/** An open overlay that owns the keyboard: a dialog, a menu, an open list (R3 Esc-back and type-to-focus both stand down for one). */
export const OPEN_LAYER_SELECTOR = `[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]:not([${INLINE_LISTBOX_ATTR}])`;

/**
 * R3: Esc on Mission Control, Accounts and Settings returns to the previous route when no overlay, input or menu is focused.
 * Runs in the bubble phase, after Radix layers (which prevent the Esc they use to close themselves). Returns true when handled.
 */
export function handleBackEscape(e: KeyboardEvent, doc: Document = document): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  const ui = useUiStore.getState();
  if (!BACK_ROUTES.has(ui.route.name) || selectAnyOverlayOpen(ui)) return false;
  const active = doc.activeElement;
  if (active instanceof Element && (active.closest(EDITABLE_SELECTOR) || active.closest(OPEN_LAYER_SELECTOR))) return false;
  if (doc.querySelector(OPEN_LAYER_SELECTOR)) return false;
  e.preventDefault();
  goBack();
  return true;
}

/** Install the window keydown listeners (capture phase, so focused inputs don't swallow ⌘K; Esc-back in the bubble phase). */
export function installGlobalShortcuts(target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const onKey = (e: Event) => void handleShortcutEvent(e as KeyboardEvent);
  const onEscape = (e: Event) => void handleBackEscape(e as KeyboardEvent);
  target.addEventListener('keydown', onKey, true);
  target.addEventListener('keydown', onEscape);
  return () => {
    target.removeEventListener('keydown', onKey, true);
    target.removeEventListener('keydown', onEscape);
  };
}
