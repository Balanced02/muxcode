// Native macOS application menu (docs/ARCHITECTURE.md §5.10). Pure template builder (type-only electron import), so it is testable
// in plain node. Items that mirror a renderer shortcut send one `menu` MuxEvent (src/renderer/src/lib/menuActions.ts maps it to the
// same handler); the renderer's keydown registry skips the combos listed in MENU_ACCELERATORS (src/shared/ipc.ts), so a shortcut never
// runs twice.
// The Edit menu uses Electron roles: text inputs need them for undo/redo/cut/copy/paste/select all on macOS.

import type { MenuItemConstructorOptions } from 'electron';
import { MENU_ACCELERATORS, MENU_ALT_ACCELERATORS, type MenuAction } from '@shared/ipc';

export { MENU_ACCELERATORS, MENU_ALT_ACCELERATORS };

export const HELP_URL = 'https://docs.claude.com/en/docs/claude-code/overview';

export interface AppMenuOptions {
  appName: string;
  /** Unpackaged build: adds Reload, Force Reload and Toggle Developer Tools. */
  dev: boolean;
  send(action: MenuAction): void;
  openExternal(url: string): void;
}

export function buildAppMenuTemplate(o: AppMenuOptions): MenuItemConstructorOptions[] {
  const item = (label: string, action: MenuAction): MenuItemConstructorOptions => {
    const accelerator = MENU_ACCELERATORS[action];
    // `id` lets index.ts grey Zoom In / Zoom Out out at the ends of the ladder.
    return { id: action, label, ...(accelerator ? { accelerator } : {}), click: () => o.send(action) };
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
        item('Toggle Sidebar', 'toggleSidebar'),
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
        item('Switch Account…', 'switchAccount'),
        sep,
        item('Interrupt', 'interruptSession'),
        item('Rename…', 'renameSession'),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: 'Claude Code Documentation', click: () => o.openExternal(HELP_URL) }],
    },
  ];
}
