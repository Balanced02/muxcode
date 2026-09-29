// Native application menu template (ARCHITECTURE §5.10): structure, owned accelerators, Edit roles, dev-only items.
import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';
import { MENU_ACCELERATORS, MENU_ACTIONS, MENU_ALT_ACCELERATORS, MENU_DISPLAY_ONLY, type MenuAction } from '@shared/ipc';
import { buildAppMenuTemplate, HELP_URL } from '../../../src/main/menu';

type Item = MenuItemConstructorOptions;
const submenu = (item: Item | undefined) => (item?.submenu ?? []) as Item[];

function build(dev = false, sessionWindows?: boolean) {
  const sent: MenuAction[] = [];
  const opened: string[] = [];
  const template = buildAppMenuTemplate({
    appName: 'MuxCode', dev, send: (a) => sent.push(a), openExternal: (u) => opened.push(u), ...(sessionWindows !== undefined ? { sessionWindows } : {}),
  });
  const top = (label: string) => template.find((t) => t.label === label || t.role === label);
  const click = (item: Item) => (item.click as unknown as () => void)();
  return { template, top, sent, opened, click };
}

describe('application menu', () => {
  it('has the macOS menus in order', () => {
    const { template } = build();
    expect(template.map((t) => t.label ?? t.role)).toEqual(['MuxCode', 'File', 'Edit', 'View', 'Session', 'windowMenu', 'help']);
  });

  it('App menu: About, Settings ⌘, (a menu action), Hide, Quit', () => {
    const { top, sent, click } = build();
    const items = submenu(top('MuxCode'));
    expect(items.map((i) => i.role ?? i.label ?? i.type)).toEqual(
      ['about', 'separator', 'Settings…', 'separator', 'services', 'separator', 'hide', 'hideOthers', 'unhide', 'separator', 'quit']);
    const settings = items.find((i) => i.label === 'Settings…')!;
    expect(settings.accelerator).toBe('CmdOrCtrl+,');
    click(settings);
    expect(sent).toEqual(['settings']);
  });

  it('Edit menu uses the standard roles text inputs need', () => {
    const roles = submenu(build().top('Edit')).map((i) => i.role ?? i.type);
    for (const r of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']) expect(roles).toContain(r);
  });

  it('every item that sends an action is a known MenuAction; accelerators come only from MENU_ACCELERATORS', () => {
    const { template, sent, click } = build();
    const all: Item[] = [];
    const walk = (items: Item[]) => items.forEach((i) => { all.push(i); walk(submenu(i)); });
    walk(template);
    const actionItems = all.filter((i) => i.click && !i.role && i.visible !== false && i.label !== 'Claude Code Documentation');
    for (const i of actionItems) click(i);
    expect(new Set(sent)).toEqual(new Set(MENU_ACTIONS));
    expect(sent).toHaveLength(MENU_ACTIONS.length);
    for (const [index, action] of sent.entries()) expect(actionItems[index]!.accelerator).toBe(MENU_ACCELERATORS[action]);
  });

  it('File, View and Session menus', () => {
    const { top } = build();
    expect(submenu(top('File')).filter((i) => i.label).map((i) => [i.label, i.accelerator])).toEqual([
      ['New Session', 'CmdOrCtrl+Shift+N'], ['New Project', 'CmdOrCtrl+N'], ['Add Project…', undefined], ['Close Tab', 'CmdOrCtrl+W'],
      ['Close Window', 'CmdOrCtrl+Shift+W'],
    ]);
    expect(submenu(top('File')).find((i) => i.label === 'Close Window')?.role).toBe('close');
    expect(submenu(top('View')).filter((i) => i.label).map((i) => [i.label, i.accelerator])).toEqual([
      ['Toggle Sidebar', undefined], ['Toggle Right Panel', 'CmdOrCtrl+Shift+C'], ['Toggle Terminal', 'CmdOrCtrl+J'],
      ['Mission Control', 'CmdOrCtrl+O'], ['Command Palette…', 'CmdOrCtrl+K'], ['Toggle Theme', undefined],
      ['Zoom In', 'CmdOrCtrl+Plus'], ['Zoom Out', 'CmdOrCtrl+-'], ['Actual Size', 'CmdOrCtrl+0'],
    ]);
    expect(submenu(top('Session')).filter((i) => i.label).map((i) => [i.label, i.accelerator])).toEqual([
      ['Open in New Window', 'CmdOrCtrl+Shift+O'], ['Switch Account…', 'CmdOrCtrl+Shift+A'], ['Interrupt', undefined], ['Rename…', undefined],
    ]);
  });

  it('⌘⇧O is drawn beside Open in New Window and never registered, so the Files editor keeps Go to Symbol (§5.10)', () => {
    const { template } = build();
    const all: Item[] = [];
    const walk = (items: Item[]) => items.forEach((i) => { all.push(i); walk(submenu(i)); });
    walk(template);
    expect([...MENU_DISPLAY_ONLY]).toEqual(['toggleSessionWindow']);
    const open = all.find((i) => i.id === 'toggleSessionWindow')!;
    expect(open.accelerator).toBe('CmdOrCtrl+Shift+O');
    expect(open.registerAccelerator).toBe(false);
    // Every other accelerator is the menu's own, registered as before.
    expect(all.filter((i) => i.accelerator && i.id !== 'toggleSessionWindow').every((i) => i.registerAccelerator === undefined)).toBe(true);
  });

  it('Open in New Window is greyed until main can open session windows', () => {
    const item = (sessionWindows?: boolean) => submenu(build(false, sessionWindows).top('Session')).find((i) => i.id === 'toggleSessionWindow')!;
    expect(item().enabled).toBe(false);
    expect(item(false).enabled).toBe(false);
    expect(item(true).enabled).toBe(true);
  });

  it('alternate zoom accelerators ride on hidden companion items and send the same action', () => {
    const { template, sent, click } = build();
    const all: Item[] = [];
    const walk = (items: Item[]) => items.forEach((i) => { all.push(i); walk(submenu(i)); });
    walk(template);
    const hidden = all.filter((i) => i.visible === false);
    // ⌘= as well as ⌘+ (Electron's `Plus` is the shifted `=`), and the numpad keys.
    expect(hidden.map((i) => i.accelerator)).toEqual(['CmdOrCtrl+=', 'CmdOrCtrl+numadd', 'CmdOrCtrl+numsub', 'CmdOrCtrl+num0']);
    for (const i of hidden) {
      expect(i.label).toBe('');
      expect(i.acceleratorWorksWhenHidden).toBe(true);
      click(i);
    }
    expect(sent).toEqual(['zoomIn', 'zoomIn', 'zoomOut', 'zoomReset']);
    // Every alternate accelerator is declared, and none of them collides with a real menu accelerator.
    const declared = Object.values(MENU_ALT_ACCELERATORS).flat();
    expect(hidden.map((i) => i.accelerator).sort()).toEqual([...declared].sort());
    expect(declared.some((a) => Object.values(MENU_ACCELERATORS).includes(a))).toBe(false);
  });

  it('Reload and DevTools only in dev; Help opens the documentation', () => {
    expect(submenu(build(false).top('View')).some((i) => i.role === 'reload' || i.role === 'toggleDevTools')).toBe(false);
    const dev = build(true);
    expect(submenu(dev.top('View')).map((i) => i.role).filter(Boolean)).toEqual(['reload', 'forceReload', 'toggleDevTools', 'togglefullscreen']);
    const help = submenu(dev.top('help'))[0]!;
    dev.click(help);
    expect(dev.opened).toEqual([HELP_URL]);
  });
});
