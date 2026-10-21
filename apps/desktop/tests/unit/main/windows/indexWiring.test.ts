// index.ts is Electron glue with no unit seam, so these read its source to hold the session-window rules it wires (ARCHITECTURE §5.10),
// as windowState.test.ts does for the window-state file: every event goes to its audience, the startup notices to main only, and an
// open panel is a sheet on the window that asked or the one holding the session, never on whichever window has the focus.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const source = fs.readFileSync(path.join(__dirname, '../../../../src/main/index.ts'), 'utf8');

/** From the line that opens `header` to the first line after it that closes at the same indent. */
function block(header: string): string {
  const start = source.indexOf(header);
  expect(start, header).toBeGreaterThanOrEqual(0);
  const lineStart = source.lastIndexOf('\n', start) + 1;
  const indent = source.slice(lineStart, start).match(/^ */)![0];
  const end = source.indexOf(`\n${indent}}`, start);
  expect(end, header).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('index.ts wires the session windows (§5.10)', () => {
  it('opens the folder picker on the window that asked, and a page’s file chooser on the window holding its session', () => {
    const directory = block('async pickDirectory(owner) {');
    expect(directory).toMatch(/showOpenPanel\(appWindowOf\(owner\), /);
    const files = block('async pickFiles(o) {');
    expect(files).toMatch(/showOpenPanel\(appWindowOf\(windowRegistry\.hostOwner\(o\.conversationId\)\), /);
    for (const picker of [directory, files]) expect(picker).not.toMatch(/focusedAppWindow|mainWindow|dialog\./);
    // The panel itself: a sheet on that window, standing on its own only when there is none; nothing else opens one.
    const panel = block('function showOpenPanel(');
    expect(panel).toMatch(/win \? dialog\.showOpenDialog\(win, options\) : dialog\.showOpenDialog\(options\)/);
    expect(source.match(/dialog\.showOpenDialog\(/g)).toHaveLength(2);
    expect(block('function appWindowOf(')).toMatch(/appWindows\(\)\.includes\(win\)/);
  });

  it('makes every app window through the one factory (the main window and the session windows alike), and hands the windows to the services', () => {
    expect(source).not.toMatch(/new BrowserWindow\(/);
    expect(source.match(/createAppWindow\(/g)).toHaveLength(1);
    expect(block('const windows = createWindowManager({')).toMatch(/createWindow: \(spec, hooks\) => managed\(createAppWindow\(appWindowEnv, /);
    expect(block('const appWindowEnv: AppWindowEnv = {')).toMatch(/neverActivate: NEVER_ACTIVATE,/);
    expect(source).toMatch(/^      windows: windows\.binding,$/m);
  });

  it('a Dock click, a second launch, a notification click and the tray go through the window manager, never to main for its own sake', () => {
    // The Dock: the manager decides (dockClickShowsMain), and macOS's hasVisibleWindows is never read (the overlays make it true).
    expect(source).toMatch(/app\.on\('activate', \(\) => windows\.activate\(\)\);/);
    expect(source.split('\n').filter((line) => !/^\s*(\/\/|\*)/.test(line) && /hasVisibleWindows/.test(line))).toEqual([]);
    expect(block("app.on('second-instance', () => {")).toMatch(/windows\.secondInstance\(\)/);
    // A notification click opens its target through the manager (the session's host), and a turn is quiet only while the window
    // holding its session has the focus.
    expect(source).toMatch(/\(target\) => windows\.openTarget\(target\),/);
    expect(block('focusedHolds: (conversationId) => {')).toMatch(/windowRegistry\.hostOwner\(conversationId\) === ownerOf\(focused\)/);
    // A click with nowhere to go (the Settings "Test" sample) raises the main window, never the first window in the list.
    expect(source).toMatch(/^      focusApp: \(\) => void windows\.showMainWindow\(\),$/m);
    expect(source).toMatch(/showSession: \(conversationId\) => void windows\.focusHost\(conversationId\),/);
    for (const launch of source.match(/launchTarget[^\n]*/g) ?? []) expect(launch).not.toMatch(/showMainWindow/);
    expect(source.match(/windows\.openTarget\(/g)).toHaveLength(3);   // the click, a launch click before and after the main window exists
  });

  it('builds the menu for the focused window’s kind, routes every action through the window manager, and gives the Dock Main Window', () => {
    const menu = block('function installMenu(): void {');
    expect(menu).toMatch(/window: menuKind,/);
    // A gone session's window greys Move Back (the manager knows which session is gone).
    expect(menu).toMatch(/sessionGone: menuGone,/);
    // Session › Interrupt is greyed while the focused window's session runs no turn (§5.8, TF 5.8).
    expect(menu).toMatch(/interruptible: menuInterruptible,/);
    // Session › Open in New Window is on (the page pops its session out), except in the preview mock, which has no windows to open.
    expect(menu).toMatch(/sessionWindows: !previewMock,/);
    expect(menu).toMatch(/send: \(action: MenuAction\) => windows\.runMenuAction\(action, focusedOwner\(\)\),/);
    expect(menu).toMatch(/showMainWindow: \(\) => void windows\.showMainWindow\(\),/);
    expect(menu).toMatch(/moveBack: \(\) => windows\.moveBack\(focusedOwner\(\)\),/);
    // A rebuild keeps Zoom In / Zoom Out greyed at the ends of the ladder.
    expect(menu).toMatch(/greyZoomItems\(/);
    // Rebuilt when the focused window's kind changes, and checked again a turn after a window loses the focus.
    const sync = block('function syncMenuKind(): void {');
    expect(sync).toMatch(/const owner = focusedOwner\(\);\s*const kind = windows\.menuKind\(owner\);\s*const gone = windows\.menuSessionGone\(owner\);\s*const interruptible = windows\.menuInterruptible\(owner\);/);
    expect(sync).toMatch(/if \(kind === menuKind && gone === menuGone && interruptible === menuInterruptible && moveBackTo === menuMoveBackTo\) return;[\s\S]*installMenu\(\)/);
    // …and when the focused session window's session goes or comes back with no change of focus (closeFor, restored).
    expect(block('const windows = createWindowManager({')).toMatch(/menuChanged: \(\) => syncMenuKind\(\),/);
    expect(source).toMatch(/app\.on\('browser-window-focus', \(\) => syncMenuKind\(\)\);/);
    expect(source).toMatch(/app\.on\('browser-window-blur', \(\) => void setImmediate\(syncMenuKind\)\);/);
    // The focused window is never a snapshot or an overlay window (focusedAppWindow), and nothing sends a menu event around the manager.
    expect(block('function focusedOwner(): string | null {')).toMatch(/focusedAppWindow\(\)/);
    expect(source).not.toMatch(/type: 'menu'/);
    expect(source).toMatch(/app\.dock\?\.setMenu\(Menu\.buildFromTemplate\(buildDockMenuTemplate\(\{ showMainWindow: \(\) => void windows\.showMainWindow\(\) \}\)\)\);/);
  });

  it('a quit tells the window manager when it asks and when it is called off', () => {
    const quit = block('const quitSequence = createQuitSequence({');
    expect(quit).toMatch(/onAsk: \(\) => windows\.quitAsked\(\),/);
    expect(quit).toMatch(/onCalledOff: \(\) => windows\.quitCalledOff\(\),/);
  });

  it('a quit asks the session windows first while the main window is open, and hears every window close', () => {
    const quit = block('const quitSequence = createQuitSequence({');
    expect(quit).toMatch(/firstPass: \(\) => \(windows\.main\(\) \? BrowserWindow\.getAllWindows\(\)\.filter\(\(w\) => \{[\s\S]*?const kind = windowRegistry\.roleOf\(ownerOf\(w\)\)\?\.kind;\s*return kind === 'session' \|\| kind === 'project';\s*\}\) : \[\]\),/);
    expect(block("app.on('browser-window-created', (_event, win) => {")).toMatch(/win\.once\('closed', \(\) => quitSequence\.windowClosed\(win\)\);/);
  });

  it('sends every event to its audience, and the startup notices to the main window only', () => {
    const senders = [...source.matchAll(/createEventSender\(([^\n]*)/g)].map((m) => m[1]!);
    expect(senders).toHaveLength(1);
    expect(senders[0]).toMatch(/\(e\) => s\.eventAudience\(e, windowsAudience\)\)/);
    const startups = source.split('\n').filter((line) => /sendStartupNotices\(win, /.test(line));
    expect(startups).toHaveLength(2);
    // When the services start: to the windows whose page has loaded and that hear the startup audience (main only). At each later load
    // of a page: from the manager's mainLoaded, which only the main window's loads call (manager.test.ts).
    const atStart = startups.filter((line) => /if \(windows\.isLoaded\(win\) && hears\(startup, win\.owner\)\) sendStartupNotices\(win, s\);/.test(line));
    const atLoad = startups.filter((line) => /^\s*if \(services\) sendStartupNotices\(win, services\);/.test(line));
    expect([atStart.length, atLoad.length]).toEqual([1, 1]);
    expect(block('mainLoaded: (win) => {')).toContain(atLoad[0]!.trim());
    expect(source).toMatch(/const startup = startupAudience\(\{ main: windowRegistry\.mainOwner\(\) \}\);/);
  });
});
