// Native macOS application menu (docs/ARCHITECTURE.md §5.10). Pure template builder (type-only electron import), so it is testable
// in plain node. Items that mirror a renderer shortcut send one `menu` MuxEvent (src/renderer/src/lib/menuActions.ts maps it to the
// same handler); the renderer's keydown registry skips the combos listed in MENU_ACCELERATORS (src/shared/ipc.ts), so a shortcut never
// runs twice. The accelerators MENU_DISPLAY_ONLY lists are shown and not registered: the page owns those keys.
// The Edit menu uses Electron roles: text inputs need them for undo/redo/cut/copy/paste/select all on macOS.
//
// With session windows (§5.10) the menu is built for the kind of window that has the focus (index.ts rebuilds it when that kind changes):
// in a session window Session's first item reads Move Back to Main Window, Toggle Sidebar is greyed (there is no sidebar), and the
// Window menu adds Move Back to Main Window. In the window of a session that is gone (archived or deleted while it was out, kept open
// for its unsaved edits) both Move Back items are greyed — nothing of it goes back (DESIGN §6.20 "Gone") — and so are the Session menu's
// Switch Account…, Interrupt and Rename…: there is no session there to act on, and Close Window is the way out. Where each action goes is windows/manager.ts menuRoute. The Dock's menu is buildDockMenuTemplate: macOS lists the windows by title
// above it. A session window whose project is out in a window of its own goes back there, and its Move Back items say so ("Move Back to
// Project Window"). A project window (DESIGN §6.21) has the main window's menu — its sidebar, its Open in New Window — and the Window menu
// adds Move Back to Main Window, which gives the whole project back (greyed once the project was removed while out).

import type { MenuItemConstructorOptions } from 'electron';
import { MENU_ACCELERATORS, MENU_ALT_ACCELERATORS, MENU_DISPLAY_ONLY, type MenuAction } from '@shared/ipc';

export { MENU_ACCELERATORS, MENU_ALT_ACCELERATORS, MENU_DISPLAY_ONLY };

export const HELP_URL = 'https://docs.claude.com/en/docs/claude-code/overview';

/** The kind of window the menu is built for: the focused one's, the main window's when no MuxCode window has the focus. */
export type MenuWindowKind = 'main' | 'session' | 'project';

export interface AppMenuOptions {
  appName: string;
  /** Unpackaged build: adds Reload, Force Reload and Toggle Developer Tools. */
  dev: boolean;
  send(action: MenuAction): void;
  openExternal(url: string): void;
  /**
   * Session › Open in New Window can be used: the main window's page can hand its session over. Without it the item is greyed in the main
   * window (in a session window the item is Move Back to Main Window, which main does by itself).
   */
  sessionWindows?: boolean;
  /** The focused window's kind (default: main). */
  window?: MenuWindowKind;
  /**
   * A session window only: its session is gone (archived or deleted while out, windows/manager.ts closeFor). Move Back is greyed, and so
   * are the session's own items (Switch Account…, Interrupt, Rename…).
   */
  sessionGone?: boolean;
  /**
   * Session › Interrupt can stop something: the session on the focused window's screen has a turn running (windows.setInterruptible).
   * false greys it; absent leaves it enabled.
   */
  interruptible?: boolean;
  /** A session window only: where its Move Back goes (default main): 'project' while its project is out in a window of its own. */
  moveBackTo?: 'main' | 'project';
  /** Window › Main Window: the main window, brought forward (made when it was closed). */
  showMainWindow(): void;
  /** Window › Move Back to Main Window (a session window only): its session goes back to the main window, which comes forward at it. */
  moveBack(): void;
}

export function buildAppMenuTemplate(o: AppMenuOptions): MenuItemConstructorOptions[] {
  const inSession = o.window === 'session';
  const inProject = o.window === 'project';
  const canMoveBack = inSession && o.sessionGone !== true;
  const moveBackLabel = o.moveBackTo === 'project' ? 'Move Back to Project Window' : 'Move Back to Main Window';
  /** The Session menu's items for the session on screen: none acts in the window of a session (or project) that is gone. */
  const sessionItem = (label: string, action: MenuAction): MenuItemConstructorOptions =>
    ({ ...item(label, action), ...((inSession || inProject) && o.sessionGone === true ? { enabled: false } : {}) });
  const item = (label: string, action: MenuAction): MenuItemConstructorOptions => {
    const accelerator = MENU_ACCELERATORS[action];
    // `id` lets index.ts grey Zoom In / Zoom Out out at the ends of the ladder. A display-only accelerator is drawn beside the label and
    // never registered, so the key reaches the page (⌘⇧O stays Go to Symbol in the Files editor).
    return {
      id: action, label, ...(accelerator ? { accelerator } : {}), ...(MENU_DISPLAY_ONLY.has(action) ? { registerAccelerator: false } : {}),
      click: () => o.send(action),
    };
  };
  // A second accelerator for the same action needs a second item, and it must not appear in the menu (MENU_ALT_ACCELERATORS).
  const altItems = (action: MenuAction): MenuItemConstructorOptions[] =>
    (MENU_ALT_ACCELERATORS[action] ?? []).map((accelerator, i) => ({
      id: `${action}:alt${i}`, label: '', accelerator, visible: false, acceleratorWorksWhenHidden: true, click: () => o.send(action),
    }));
  const sep: MenuItemConstructorOptions = { type: 'separator' };

  return [
    {
      label: o.appName,
      submenu: [
        { role: 'about', label: `About ${o.appName}` },
        sep,
        item('Settings…', 'settings'),
        sep,
        { role: 'services' },
        sep,
        { role: 'hide', label: `Hide ${o.appName}` },
        { role: 'hideOthers' },
        { role: 'unhide' },
        sep,
        { role: 'quit', label: `Quit ${o.appName}` },
      ],
    },
    {
      label: 'File',
      submenu: [
        item('New Session', 'newSession'),
        item('New Project', 'newProject'),
        item('Add Project…', 'addProject'),
        sep,
        // ⌘W closes the Files tab's open file (or the window when none is open, lib/menuActions); ⌘⇧W always closes the window.
        item('Close Tab', 'closeTab'),
        { role: 'close', label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        sep,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { ...item('Toggle Sidebar', 'toggleSidebar'), enabled: !inSession },   // a session window has no sidebar
        item('Toggle Right Panel', 'toggleRightPanel'),
        item('Toggle Terminal', 'toggleTerminal'),
        sep,
        item('Mission Control', 'missionControl'),
        item('Command Palette…', 'commandPalette'),
        sep,
        item('Toggle Theme', 'toggleTheme'),
        sep,
        item('Zoom In', 'zoomIn'),
        item('Zoom Out', 'zoomOut'),
        item('Actual Size', 'zoomReset'),
        ...altItems('zoomIn'),
        ...altItems('zoomOut'),
        ...altItems('zoomReset'),
        ...(o.dev ? [sep, { role: 'reload' } as const, { role: 'forceReload' } as const, { role: 'toggleDevTools' } as const] : []),
        sep,
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Session',
      submenu: [
        inSession
          ? { ...item(moveBackLabel, 'toggleSessionWindow'), ...(canMoveBack ? {} : { enabled: false }) }
          : { ...item('Open in New Window', 'toggleSessionWindow'), enabled: o.sessionWindows === true && !(inProject && o.sessionGone === true) },
        sep,
        sessionItem('Switch Account…', 'switchAccount'),
        sep,
        { ...sessionItem('Interrupt', 'interruptSession'), ...(o.interruptible === false ? { enabled: false } : {}) },
        sessionItem('Rename…', 'renameSession'),
      ],
    },
    {
      // role 'window' makes it macOS's Window menu: macOS adds its own window items and lists every MuxCode window by title below.
      role: 'window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        sep,
        { id: 'window:main', label: 'Main Window', click: () => o.showMainWindow() },
        ...(inSession
          ? [{
              id: 'window:moveBack', label: moveBackLabel, accelerator: MENU_ACCELERATORS.toggleSessionWindow,
              registerAccelerator: false, ...(canMoveBack ? {} : { enabled: false }), click: () => o.moveBack(),
            } satisfies MenuItemConstructorOptions]
          : []),
        // A project window's own: the project goes back (⌘⇧O stays the session's there, so no accelerator).
        ...(inProject
          ? [{
              id: 'window:moveBack', label: 'Move Back to Main Window', ...(o.sessionGone === true ? { enabled: false } : {}), click: () => o.moveBack(),
            } satisfies MenuItemConstructorOptions]
          : []),
        sep,
        { role: 'front' },
      ],
    },
    {
      role: 'help',
      submenu: [{ label: 'Claude Code Documentation', click: () => o.openExternal(HELP_URL) }],
    },
  ];
}

/** The Dock icon's menu (right-click): macOS lists the windows by title above it, then this. */
export function buildDockMenuTemplate(o: Pick<AppMenuOptions, 'showMainWindow'>): MenuItemConstructorOptions[] {
  return [{ id: 'dock:main', label: 'Main Window', click: () => o.showMainWindow() }];
}
