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
