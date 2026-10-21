// Native application menu template (ARCHITECTURE §5.10): structure, owned accelerators, Edit roles, dev-only items.
import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';
import { MENU_ACCELERATORS, MENU_ACTIONS, MENU_ALT_ACCELERATORS, MENU_DISPLAY_ONLY, type MenuAction } from '@shared/ipc';
import { buildAppMenuTemplate, buildDockMenuTemplate, HELP_URL, type MenuWindowKind } from '../../../src/main/menu';

type Item = MenuItemConstructorOptions;
const submenu = (item: Item | undefined) => (item?.submenu ?? []) as Item[];

function build(dev = false, sessionWindows?: boolean, window?: MenuWindowKind, sessionGone?: boolean, interruptible?: boolean, moveBackTo?: 'main' | 'project') {
  const sent: MenuAction[] = [];
  const opened: string[] = [];
  const asked: string[] = [];   // Window › Main Window and Move Back, which main does itself
  const template = buildAppMenuTemplate({
    appName: 'MuxCode', dev, send: (a) => sent.push(a), openExternal: (u) => opened.push(u), ...(sessionWindows !== undefined ? { sessionWindows } : {}),
    ...(window ? { window } : {}), ...(sessionGone !== undefined ? { sessionGone } : {}), ...(interruptible !== undefined ? { interruptible } : {}),
    ...(moveBackTo ? { moveBackTo } : {}),
    showMainWindow: () => asked.push('mainWindow'), moveBack: () => asked.push('moveBack'),
  });
  const top = (label: string) => template.find((t) => t.label === label || t.role === label);
  const click = (item: Item) => (item.click as unknown as () => void)();
  const all: Item[] = [];
  const walk = (items: Item[]) => items.forEach((i) => { all.push(i); walk(submenu(i)); });
  walk(template);
  return { template, top, sent, opened, asked, click, all };
}

describe('application menu', () => {
  it('has the macOS menus in order', () => {
    const { template } = build();
    expect(template.map((t) => t.label ?? t.role)).toEqual(['MuxCode', 'File', 'Edit', 'View', 'Session', 'window', 'help']);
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
    const actionItems = all.filter((i) => i.click && !i.role && i.visible !== false && i.label !== 'Claude Code Documentation' && !String(i.id).startsWith('window:'));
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

  it('in a session window: Move Back to Main Window instead of Open in New Window, and no sidebar to toggle (§5.10)', () => {
    for (const sessionWindows of [undefined, false, true]) {
      const { top, sent, click, all } = build(false, sessionWindows, 'session');
      const first = submenu(top('Session'))[0]!;
      expect([first.id, first.label, first.accelerator, first.registerAccelerator, first.enabled]).toEqual(
        ['toggleSessionWindow', 'Move Back to Main Window', 'CmdOrCtrl+Shift+O', false, undefined]);   // main can always move one back
      click(first);
      expect(sent).toEqual(['toggleSessionWindow']);   // the manager routes it to the move back (menuRoute)
      expect(all.find((i) => i.id === 'toggleSidebar')?.enabled).toBe(false);
    }
    // The main window's menu keeps Open in New Window and a sidebar to toggle.
    const main = build(false, true, 'main');
    expect(submenu(main.top('Session'))[0]!.label).toBe('Open in New Window');
    expect(main.all.find((i) => i.id === 'toggleSidebar')?.enabled).toBe(true);
    expect(build(false, true).all.find((i) => i.id === 'toggleSidebar')?.enabled).toBe(true);   // main is the default
  });

  it('the Window menu is macOS’s (role window): Minimize, Zoom, Main Window, Move Back in a session window, Bring All to Front', () => {
    const main = build();
    const items = submenu(main.top('window'));
    expect(items.map((i) => i.role ?? i.id ?? i.type)).toEqual(['minimize', 'zoom', 'separator', 'window:main', 'separator', 'front']);
    main.click(items.find((i) => i.id === 'window:main')!);
    expect(main.asked).toEqual(['mainWindow']);
    expect(main.sent).toEqual([]);

    const session = build(false, false, 'session');
    const inSession = submenu(session.top('window'));
    expect(inSession.map((i) => i.role ?? i.id ?? i.type)).toEqual(
      ['minimize', 'zoom', 'separator', 'window:main', 'window:moveBack', 'separator', 'front']);
    const back = inSession.find((i) => i.id === 'window:moveBack')!;
    expect([back.label, back.accelerator, back.registerAccelerator]).toEqual(['Move Back to Main Window', 'CmdOrCtrl+Shift+O', false]);
    session.click(back);
    session.click(inSession.find((i) => i.id === 'window:main')!);
    expect(session.asked).toEqual(['moveBack', 'mainWindow']);
  });

  it("a gone session's window greys both Move Back items (nothing of it goes back); Main Window and Close Window still work", () => {
    const gone = build(false, true, 'session', true);
    const first = submenu(gone.top('Session'))[0]!;
    expect([first.id, first.label, first.enabled]).toEqual(['toggleSessionWindow', 'Move Back to Main Window', false]);
    const items = submenu(gone.top('window'));
    expect(items.find((i) => i.id === 'window:moveBack')?.enabled).toBe(false);
    expect(items.find((i) => i.id === 'window:main')?.enabled).toBeUndefined();
    expect(submenu(gone.top('File')).find((i) => i.role === 'close')?.enabled).toBeUndefined();
    // Nor is there a session to switch, interrupt or rename; Close Tab stays (it closes the window there, asking about its edits).
    const sessionItems = (b: ReturnType<typeof build>) =>
      ['switchAccount', 'interruptSession', 'renameSession'].map((id) => b.all.find((i) => i.id === id)?.enabled);
    expect(sessionItems(gone)).toEqual([false, false, false]);
    expect(gone.all.find((i) => i.id === 'closeTab')?.enabled).toBeUndefined();
    // Not gone (or gone: false), all of them are enabled; the main window's never grey.
    for (const flag of [undefined, false]) {
      const out = build(false, true, 'session', flag);
      expect(submenu(out.top('Session'))[0]!.enabled).toBeUndefined();
      expect(submenu(out.top('window')).find((i) => i.id === 'window:moveBack')?.enabled).toBeUndefined();
      expect(sessionItems(out)).toEqual([undefined, undefined, undefined]);
    }
    expect(sessionItems(build(false, true, 'main', true))).toEqual([undefined, undefined, undefined]);
  });

  it('Session › Interrupt is greyed while the focused window\'s session runs no turn (nothing to stop, §5.8), in either kind of window', () => {
    const interrupt = (o: ReturnType<typeof build>) => submenu(o.top('Session')).find((i) => i.label === 'Interrupt')!;
    expect(interrupt(build(false, true, 'main', undefined, false)).enabled).toBe(false);
    expect(interrupt(build(false, true, 'session', false, false)).enabled).toBe(false);
    expect(interrupt(build(false, true, 'main', undefined, true)).enabled).toBeUndefined();
    expect(interrupt(build(false, true, 'session', false, true)).enabled).toBeUndefined();
    expect(interrupt(build(false, true, 'session', true, true)).enabled).toBe(false);   // a gone session's window acts on nothing
    expect(interrupt(build()).enabled).toBeUndefined();   // not said: enabled, as before
  });

  it('the Dock menu: Main Window (macOS lists the windows above it)', () => {
    const asked: string[] = [];
    const dock = buildDockMenuTemplate({ showMainWindow: () => asked.push('mainWindow') });
    expect(dock.map((i) => [i.id, i.label])).toEqual([['dock:main', 'Main Window']]);
    (dock[0]!.click as unknown as () => void)();
    expect(asked).toEqual(['mainWindow']);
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

describe('application menu in a project window (DESIGN §6.21)', () => {
  it('is the main window’s menu, with Window › Move Back to Main Window for the project, greyed once it was removed', () => {
    const m = build(false, true, 'project');
    const sidebar = m.all.find((i) => i.id === 'toggleSidebar');
    expect(sidebar?.enabled).not.toBe(false);
    const first = submenu(m.top('Session'))[0];
    expect(first).toMatchObject({ label: 'Open in New Window', enabled: true });
    const back = submenu(m.top('window')).find((i) => i.id === 'window:moveBack');
    expect(back).toMatchObject({ label: 'Move Back to Main Window' });
    expect(back?.accelerator).toBeUndefined();
    m.click(back!);
    expect(m.asked).toEqual(['moveBack']);
    const gone = build(false, true, 'project', true);
    expect(submenu(gone.top('window')).find((i) => i.id === 'window:moveBack')?.enabled).toBe(false);
    expect(gone.all.find((i) => i.id === 'renameSession')?.enabled).toBe(false);
  });

  it('names a session window’s Move Back for the project window it goes back to', () => {
    const m = build(false, true, 'session', false, true, 'project');
    expect(submenu(m.top('Session'))[0]).toMatchObject({ label: 'Move Back to Project Window' });
    expect(submenu(m.top('window')).find((i) => i.id === 'window:moveBack')).toMatchObject({ label: 'Move Back to Project Window' });
  });
});
