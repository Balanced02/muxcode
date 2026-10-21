// Journey 23: a quit always ends, and loses nothing (ARCHITECTURE §5.10). Once every window has closed, Electron and Chromium shut down
// natively, where no JS of ours runs. On a Mac whose every core is busy that shutdown stalled for more than a minute (Chromium waits for
// its background-QoS workers, which get no CPU), long after the windows had gone. The exit watchdog armed on `will-quit` ends the process
// EXIT_GRACE_MS (5 s) later. The stall is made here by blocking the main thread in a `quit` listener, which looks the same from outside:
// no window, no JS, no exit. What was written just before the quit survives the kill: a setting (MuxCode's own store) and a localStorage
// value (Chromium's). A quit that does not stall ends by itself, and no watchdog outlives either.
// A quit the owner calls off — unsaved edits, "Save your changes before closing?", Cancel — stops nothing and arms nothing, whichever way
// it came (app.quit() as ⌘Q and the menu, launchd's SIGTERM, the quit Apple event of the Dock and a logout): the app is still there long
// after the watchdog's time would have run out, a turn that was streaming finishes, the session answers again and the same shell still
// echoes. A session window (§5.10) with nothing unsaved agrees to close as it is asked: when the quit is called off, its session is back
// in the main window with its shell, and nothing else opens. Then the next quit ends in time, opens no window for a Dock click while it stops, and leaves no CLI or shell behind.
// The other way round — a clean main window with a composer draft, a session window's unsaved edits calling the quit off — never closes
// the main window at all: the session windows are asked first, and main only once none is left, so after Cancel main's page is the same,
// with its draft, its route and its shell (the same pid). And a
// window whose renderer never answers (Playwright is attached as a debugger, so Chromium waits for it forever, as it would with DevTools
// open) cannot hold a quit either.
// Placeholder data only (Harbor).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, allowUnload, assistantReply, composer, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux,
  readJsonMaybe, sendMessage, sessionWindow, setupAccountsViaApi, waitIdle, windowsOpen, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched | undefined;

test.beforeAll(async () => {
  w = await createWorld('quit');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
});

test.afterAll(async () => {
  // A failed step can leave unsaved edits, which would call this quit off too: close regardless (session windows included).
  if (s) await allowUnload(s.app).catch(() => undefined);
  await s?.app.close();
  disposeWorld(w);
});

type Storage = { localStorage: { getItem(k: string): string | null; setItem(k: string, v: string): void } };

/** Exit watchdogs (exitWatchdog.ts) running for the app with this pid. */
function watchdogsOf(pid: number): string[] {
  return execFileSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n')
    .filter((line) => line.includes(`muxcode-exit-watchdog ${pid} `));
}

/** What is left of the app's process group (Playwright starts the app as its leader): Chromium's helpers, a watchdog. */
function groupOf(pid: number): string[] {
  return execFileSync('ps', ['-ax', '-o', 'pgid=,pid=,comm='], { encoding: 'utf8' }).split('\n')
    .filter((line) => line.trim().split(/\s+/)[0] === String(pid));
}

/** Those of these pids still running a fake CLI or a shell (the CLI and the ptys run in their own process groups, not the app's). */
function stillRunning(pids: number[]): string[] {
  return pids.flatMap((pid) => {
    try {
      const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim();
      return /fake-claude|zsh/.test(command) ? [`${pid} ${command}`] : [];
    } catch {
      return [];   // gone
    }
  });
}

/** Every fake CLI the app started (FAKE_CLAUDE_LOG: one JSON line per invocation). */
function cliPids(): number[] {
  return readFileSync(w.logFile, 'utf8').split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { pid: number }).pid);
}

/** The dock's visible screen text, rows joined, whitespace removed (as journey 07 reads it). */
async function screenText(dock: Locator): Promise<string> {
  return dock.locator('.xterm-rows').evaluate((el) => {
    const rows = Array.from((el as unknown as { children: ArrayLike<{ textContent: string | null }> }).children);
    return rows.map((r) => r.textContent ?? '').join('').replace(/\s+/g, '');
  });
}

/**
 * The quit Apple event, to this pid only: what the Dock's Quit sends, and what macOS sends every app at logout, restart and shutdown
 * (NSRunningApplication.terminate; a bundle id would reach every Electron.app running, other checkouts' test runs included).
 */
function sendQuitAppleEvent(pid: number): void {
  const js = `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate;`;
  expect(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8' }).trim()).toBe('true');
}

async function typeInto(page: Page, dock: Locator, command: string): Promise<void> {
  await dock.getByTestId('terminal-host').click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

test('a quit whose Electron shutdown stalls still ends within seconds, and what was written just before survives', async () => {
  test.setTimeout(90_000);
  s ??= await launch(w);
  await mux(s.page, 'app.updateSettings', { theme: 'light' });
  await s.page.evaluate(() => (globalThis as unknown as Storage).localStorage.setItem('muxcode.e2e.quit', 'kept'));

  // After `quit` the main thread never comes back: two minutes, well past this test's own timeout.
  await s.app.evaluate(({ app }) => {
    app.once('quit', () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120_000);
    });
  });
  const stalled = s.app.process();
  const started = Date.now();
  await s.app.close();
  const took = Date.now() - started;
  console.log(`[e2e] a stalled quit ended after ${took} ms (${stalled.signalCode ?? `exit ${stalled.exitCode}`})`);
  expect(stalled.signalCode).toBe('SIGKILL');   // the watchdog's doing
  expect(took).toBeLessThan(20_000);            // EXIT_GRACE_MS after the windows closed, plus the quit sequence
  await expect.poll(() => watchdogsOf(stalled.pid!), { timeout: 2_000 }).toEqual([]);
  await expect.poll(() => groupOf(stalled.pid!), { timeout: 2_000 }).toEqual([]);   // no helper left behind as an orphan

  s = await launch(w);
  await expect(s.page.getByTestId('home-view')).toBeVisible({ timeout: 20_000 });
  expect(readJsonMaybe<{ theme: string }>(path.join(w.userData, 'settings.json'))?.theme).toBe('light');
  await expect(s.page.locator('html[data-theme="light"]')).toHaveCount(1);
  expect(await s.page.evaluate(() => (globalThis as unknown as Storage).localStorage.getItem('muxcode.e2e.quit'))).toBe('kept');

  // Nothing stalls this time: the app exits by itself, and its watchdog goes with it without killing anything.
  const normal = s.app.process();
  await s.app.close();
  s = undefined;
  expect(normal.exitCode).toBe(0);
  expect(normal.signalCode).toBeNull();
  await expect.poll(() => watchdogsOf(normal.pid!), { timeout: 2_000 }).toEqual([]);
  await expect.poll(() => groupOf(normal.pid!), { timeout: 2_000 }).toEqual([]);
});

test('a quit called off by unsaved edits stops nothing and arms nothing; the next quit still ends in time and leaves nothing behind', async () => {
  test.setTimeout(120_000);
  s ??= await launch(w);
  const { page, app } = s;
  page.on('dialog', () => undefined);   // the refusal is MuxCode's own dialog; Playwright must not answer a browser one
  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  const session = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Berth notes' });

  // The session's shell, and its pid: the same shell must answer after the quit is called off.
  await gotoHash(page, `#/s/${session.id}/chat`);
  const dock = page.getByTestId('terminal-dock');
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('harbor%');
  await typeInto(page, dock, 'echo shell=$$');
  await expect.poll(async () => /shell=(\d+)/.exec(await screenText(dock))?.[1] ?? '').toMatch(/^\d+$/);
  const shellPid = Number(/shell=(\d+)/.exec(await screenText(dock))![1]);

  // A second session, out in a window of its own with its own shell, and nothing unsaved there.
  const tides = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Tide notes' });
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('harbor%');
  await typeInto(page, dock, 'echo tides=$$');
  await expect.poll(async () => /tides=(\d+)/.exec(await screenText(dock))?.[1] ?? '').toMatch(/^\d+$/);
  const tidesPid = Number(/tides=(\d+)/.exec(await screenText(dock))![1]);
  await page.getByTestId('titlebar-pop-out').click();
  const out = await sessionWindow(app, tides.id);
  await expect(out.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => screenText(out.getByTestId('terminal-dock')), { timeout: 20_000 }).toContain(`tides=${tidesPid}`);

  // An unsaved edit in the Files tab.
  await gotoHash(page, `#/s/${session.id}/files`);
  const row: Locator = page.locator('[data-testid="files-list"] button[data-row="README.md"]');
  await row.click();
  const lines = page.locator('[data-testid="code-editor"] .view-lines');
  await expect(lines).toContainText('Harbor', { timeout: 20_000 });
  await lines.click();
  await page.keyboard.type('draft ');
  const readme = page.locator('[data-testid="editor-tab"][data-path="README.md"]');
  await expect(readme).toHaveAttribute('data-dirty', 'true');

  // A turn streaming while the quit is asked for (the fake CLI's `slow` reply takes about 5 s).
  writeFileSync(path.join(w.defaultProfile, '.fake-scenario'), 'slow\n');
  await gotoHash(page, `#/s/${session.id}/chat`);
  await sendMessage(page, 'Walk me through the berth schedule');
  await expect(page.getByTestId('composer').getByRole('button', { name: 'Stop' })).toBeVisible();

  // Two windows: the session window is asked first and closes as it agrees; then the main window is asked, and refuses.
  const shown = (key: string) => ({ key, visible: true, focused: false, edited: false });
  expect(await windowsOpen(app)).toEqual([{ ...shown('main'), edited: true }, shown(tides.id)]);

  // ⌘Q and the app menu's Quit are app.quit().
  const proc = app.process();
  await app.evaluate(({ app: electronApp }) => electronApp.quit());
  const ask = page.getByRole('dialog', { name: 'Save your changes before closing?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  await new Promise((resolve) => setTimeout(resolve, 7_000));   // EXIT_GRACE_MS and then some (a timer of the test's: the page may be gone)
  expect(proc.signalCode).toBeNull();
  expect(proc.exitCode).toBeNull();
  await expect(ask).toBeVisible();
  expect(watchdogsOf(proc.pid!)).toEqual([]);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  // The clean one closed, this one stays; the session window's session is back here with its shell, and no other window opened.
  expect(await windowsOpen(app)).toEqual([{ ...shown('main'), edited: true }]);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [], handover: [], projects: [] });

  // The other ways in run the same order and are called off the same way: launchd's SIGTERM at shutdown, and the quit Apple event.
  for (const [how, send] of [['SIGTERM', () => process.kill(proc.pid!, 'SIGTERM')], ['the quit Apple event', () => sendQuitAppleEvent(proc.pid!)]] as const) {
    send();
    await expect(ask, how).toBeVisible({ timeout: 15_000 });
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask, how).toHaveCount(0);
    expect(proc.exitCode, how).toBeNull();
  }

  // Nothing was stopped: the turn that was streaming finished, the session answers a new message, and the same shell still echoes.
  await expect(assistantReply(page, /Slow reply to: Walk me through the berth schedule\..*word25/)).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  writeFileSync(path.join(w.defaultProfile, '.fake-scenario'), 'ok\n');
  await sendMessage(page, 'Which berth is free?');
  await expect(assistantReply(page, 'Echo: Which berth is free?')).toBeVisible({ timeout: 20_000 });
  await typeInto(page, dock, 'echo still-$((6*7)) shell=$$');
  await expect.poll(() => screenText(dock)).toContain(`still-42shell=${shellPid}`);
  await gotoHash(page, `#/s/${tides.id}/chat`);
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain(`tides=${tidesPid}`);
  await typeInto(page, dock, 'echo back-$((6*7)) tides=$$');
  await expect.poll(() => screenText(dock)).toContain(`back-42tides=${tidesPid}`);
  expect(watchdogsOf(proc.pid!)).toEqual([]);

  // Saved, the page lets its window close: this quit goes through, within its bound, and no CLI or shell outlives the app.
  await gotoHash(page, `#/s/${session.id}/files`);
  await lines.click();
  await page.keyboard.press('Meta+S');
  await expect(readme).not.toHaveAttribute('data-dirty', 'true');
  const clis = cliPids();
  expect(clis.length).toBeGreaterThan(0);
  expect(stillRunning([shellPid, tidesPid, ...clis]).length).toBeGreaterThan(0);   // the session's CLI and the shells are running now
  // A Dock click while the services stop opens no window (it would show them gone).
  const marks = path.join(w.root, 'stopping-marks.log');
  await app.evaluate(({ app: electronApp, BrowserWindow }, file) => {
    const fs = (process as unknown as { getBuiltinModule(id: 'node:fs'): typeof import('node:fs') }).getBuiltinModule('node:fs');
    electronApp.once('will-quit', () => {
      electronApp.emit('activate');
      fs.appendFileSync(file, `windows while stopping: ${BrowserWindow.getAllWindows().length}\n`);
    });
  }, marks);
  const started = Date.now();
  await app.close();
  const took = Date.now() - started;
  s = undefined;
  expect(readFileSync(marks, 'utf8')).toBe('windows while stopping: 0\n');
  console.log(`[e2e] the quit after a called-off one ended after ${took} ms (exit ${proc.exitCode})`);
  expect(proc.exitCode).toBe(0);
  expect(proc.signalCode).toBeNull();
  expect(took).toBeLessThan(15_000);   // QUIT_TIMEOUT_MS bounds the stop; nothing here should come near it
  await expect.poll(() => stillRunning([shellPid, tidesPid, ...clis]), { timeout: 5_000 }).toEqual([]);
  await expect.poll(() => watchdogsOf(proc.pid!), { timeout: 2_000 }).toEqual([]);
  await expect.poll(() => groupOf(proc.pid!), { timeout: 2_000 }).toEqual([]);
});

test('a quit a session window calls off never closes the main window: its draft, its route and its shell are all still there', async () => {
  test.setTimeout(120_000);
  s ??= await launch(w);
  const { app, page } = s;
  page.on('dialog', () => undefined);
  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  // Session A stays in the main window, with nothing unsaved there: its dock's shell is what must survive.
  const kept = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Quay notes' });
  const dock = page.getByTestId('terminal-dock');
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('harbor%');
  await typeInto(page, dock, 'echo keep=$$');
  await expect.poll(async () => /keep=(\d+)/.exec(await screenText(dock))?.[1] ?? '').toMatch(/^\d+$/);
  const keptPid = Number(/keep=(\d+)/.exec(await screenText(dock))![1]);

  // Session B, out in a window of its own, with an unsaved edit there.
  const dirty = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Crane notes' });
  await page.getByTestId('titlebar-pop-out').click();
  const out = await sessionWindow(app, dirty.id);
  await expect(out.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  const tip = out.getByTestId('desktop-tip');
  if (await tip.isVisible().catch(() => false)) await tip.getByRole('button', { name: 'Got it' }).click();
  await gotoHash(out, `#/s/${dirty.id}/files`);
  await out.locator('[data-testid="files-list"] button[data-row="README.md"]').click();
  const lines = out.locator('[data-testid="code-editor"] .view-lines');
  await expect(lines).toContainText('Harbor', { timeout: 20_000 });
  await lines.click();
  await out.keyboard.type('crane ');
  await expect(out.locator('[data-testid="editor-tab"][data-path="README.md"]')).toHaveAttribute('data-dirty', 'true');

  // A draft in the main window's composer for A, which only the main window's page holds, and main left on A's chat.
  await gotoHash(page, `#/s/${kept.id}/chat`);
  const draft = 'Then walk the quay berths again';
  await composer(page).fill(draft);
  const mainId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .find((x) => !x.isDestroyed() && /\/index\.html(?:[?#]|$)/.test(x.webContents.getURL()) && !/[?&]popout=/.test(x.webContents.getURL()))!.webContents.id);

  // ⌘Q: the session window is asked first, and asks; the main window is never asked, so it never closes. The owner cancels.
  const proc = app.process();
  await app.evaluate(({ app: electronApp }) => electronApp.quit());
  const ask = out.getByRole('dialog', { name: 'Save your changes before closing?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 5; i++) {
    expect((await windowsOpen(app)).map((x) => x.key)).toEqual(['main', dirty.id]);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  expect(page.isClosed()).toBe(false);
  await expect(page.getByRole('dialog', { name: 'Save your changes before closing?' })).toHaveCount(0);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);

  // Called off: the same main window and page (never made again), still on A with its draft, and the same shell.
  expect((await windowsOpen(app)).map((x) => x.key)).toEqual(['main', dirty.id]);
  expect(await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().some((x) => !x.isDestroyed() && x.webContents.id === id), mainId)).toBe(true);
  expect(new URL(page.url()).hash).toBe(`#/s/${kept.id}/chat`);
  await expect(composer(page)).toHaveValue(draft);
  // The owner may not see that window (another desktop, minimised; under NEVER_ACTIVATE no window is the key one): main says where the
  // question was, with Show window, and raises nothing by itself.
  const said = page.getByRole('status').filter({ hasText: '“Crane notes” has unsaved edits in its window' });
  await expect(said).toBeVisible({ timeout: 10_000 });
  await expect(said).toContainText('Save or discard them there, then quit again.');
  await expect(said.getByRole('button', { name: 'Show window' })).toBeVisible();
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain(`keep=${keptPid}`);
  await typeInto(page, dock, 'echo again-$((6*7)) keep=$$');
  await expect.poll(() => screenText(dock)).toContain(`again-42keep=${keptPid}`);
  expect(proc.exitCode).toBeNull();

  // The other ways in ask the session window first too (a prevented before-quit, then the sequence's own close): launchd's SIGTERM and
  // the quit Apple event of the Dock and a logout. Each is called off there, and the main window is never asked.
  for (const [how, send] of [['SIGTERM', () => process.kill(proc.pid!, 'SIGTERM')], ['the quit Apple event', () => sendQuitAppleEvent(proc.pid!)]] as const) {
    send();
    await expect(ask, how).toBeVisible({ timeout: 15_000 });
    expect((await windowsOpen(app)).map((x) => x.key), how).toEqual(['main', dirty.id]);
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask, how).toHaveCount(0);
    await expect(composer(page), how).toHaveValue(draft);
    expect(proc.exitCode, how).toBeNull();
  }

  // Done: every page lets go, and the quit Apple event (a logout's) runs both passes to the end: the session window, then the main
  // window, then everything stops; nothing outlives it.
  await allowUnload(app);
  sendQuitAppleEvent(proc.pid!);
  await expect.poll(() => proc.exitCode, { timeout: 20_000 }).toBe(0);
  s = undefined;
  await expect.poll(() => stillRunning([keptPid]), { timeout: 5_000 }).toEqual([]);
  await expect.poll(() => watchdogsOf(proc.pid!), { timeout: 2_000 }).toEqual([]);
});

test('a window whose renderer never answers cannot hold a quit: it is closed after the answer time and the app exits', async () => {
  test.setTimeout(60_000);
  s ??= await launch(w);
  const { page, app } = s;
  await mux(page, 'app.getInfo');   // the page is up and talking to main
  const proc = app.process();
  // When main starts the quit (Playwright's app.close() first spends a few seconds of its own on a page that no longer answers).
  const marks = path.join(w.root, 'quit-marks.log');
  await app.evaluate(({ app: electronApp }, file) => {
    const fs = (process as unknown as { getBuiltinModule(id: 'node:fs'): typeof import('node:fs') }).getBuiltinModule('node:fs');
    electronApp.once('before-quit', () => fs.appendFileSync(file, `before-quit ${Date.now()}\n`));
  }, marks);
  let exitedAt = 0;
  proc.once('exit', () => {
    exitedAt = Date.now();
  });
  // The renderer's main thread never comes back. Playwright is attached to the page as a debugger, so Chromium waits for its
  // beforeunload answer forever, as it would with DevTools open; without a debugger it gives up after about a second by itself.
  await page.evaluate(() => {
    setTimeout(() => {
      for (;;) { /* hung */ }
    }, 50);
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  await app.close();
  s = undefined;
  const askedAt = Number(/before-quit (\d+)/.exec(readFileSync(marks, 'utf8'))?.[1]);
  const took = exitedAt - askedAt;
  console.log(`[e2e] a quit with a hung renderer ended ${took} ms after it began (${proc.signalCode ?? `exit ${proc.exitCode}`})`);
  expect(took).toBeGreaterThanOrEqual(4_000);   // the window was given its time to answer (QUIT_ANSWER_TIMEOUT_MS, 5 s)…
  expect(took).toBeLessThan(20_000);            // …and not for ever: then the stop (QUIT_TIMEOUT_MS) and Electron's own shutdown
  // An exit of its own, or the exit watchdog's kill if Chromium's shutdown stalls after the hung renderer: bounded either way.
  expect(proc.exitCode === 0 || proc.signalCode === 'SIGKILL').toBe(true);
  await expect.poll(() => watchdogsOf(proc.pid!), { timeout: 2_000 }).toEqual([]);
  await expect.poll(() => groupOf(proc.pid!), { timeout: 2_000 }).toEqual([]);
});
