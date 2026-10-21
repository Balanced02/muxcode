// Journey 22: a test run never takes the owner's focus. An isolated instance (MUXCODE_HOME in an unpackaged build: every E2E launch)
// shows its window without activating MuxCode and never focuses it (ARCHITECTURE §5.10), so whatever the owner is typing in keeps the
// keyboard. From before the launch to after a relaunch, `lsappinfo front` is sampled every 100 ms, and the app under test must never be
// the frontmost app — through the launch, a renderer reload, typing into the page (type-to-focus included), a message and its reply, a
// native menu item fired with no MuxCode window focused (the path that used to focus one), and the quit. Nothing here needs the OS focus:
// Playwright drives the page over CDP and emulates its focus, so the page behaves focused (`document.hasFocus()`, focus events) while
// its window is not (`isFocused()` false). Other apps may come to the front meanwhile (the owner switching apps is not the app's doing);
// the journey logs them and asserts only on the app under test. Placeholder data only (Harbor).
//
// The second case shows computer control's overlay windows for real (MUXCODE_COMPUTER_OVERLAY=show; ARCHITECTURE §5.21): transparent,
// click-through panels over every display with a Stop pill — small, in the bottom-right corner of its display's work area, where main told
// the helper it is. While Claude looks at an app, and through a click on the pill, the app under test is never frontmost and no overlay
// window ever has the focus. The border shows on the screen for a few seconds.
//
// The third case does the same for session windows (§5.10), a second kind of window made by the same factory, driven the owner's ways:
// opened from a row's menu, the title-bar button and ⌘⇧O (the page's own key), raised from the main window's card and the row's menu,
// asked for again, closed natively (the red button's path), moved back with its button and ⌘⇧O, crashed, and — with the main window
// closed — the Dock menu's Main Window and a close of the session window each make a main window again; plus a Dock click and a second
// launch. No MuxCode window is ever focused, and the app under test is never frontmost. Each window shows on the screen for a moment
// (inactive).
import { expect, test, type Page } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, assistantReply, clickDockMenu, clickMenu, closeWindow, composer, computerRequests, crashWindow, createSessionViaApi,
  createWorld, disposeWorld, launch, mainPage, mux, overlayPage, overlayPageWith, relaunch, sendMessage, sessionWindow, setComputerWorld,
  setupAccountsViaApi, sidebarRow, waitIdle, watchFront, windowsOpen, type Launched, type World,
} from '../support/harness';

let w: World | undefined;
let s: Launched | undefined;

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('the app under test is never the frontmost app: launch, reload, typing, a reply, a menu item and a relaunch', async () => {
  test.setTimeout(120_000);
  const front = watchFront(100);
  w = await createWorld('never-in-front');
  s = await launch(w);
  await front.track(s.app);
  const { page } = s;
  await setupAccountsViaApi(page);   // reloads the renderer
  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Berth layout' });

  // Type-to-focus with nothing focused: the page behaves focused (emulated) though its window never had the OS focus.
  await page.evaluate(() => (globalThis as any).document.activeElement?.blur?.());
  await page.keyboard.type('Plan the berths');
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue('Plan the berths');
  await composer(page).fill('');
  await sendMessage(page, 'Plan the berth layout');
  await expect(assistantReply(page, 'Echo: Plan the berth layout')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);

  // A native menu item with no MuxCode window focused — every one in a test run — used to focus the main window to deliver it.
  await clickMenu(s.app, 'View', 'Mission Control');
  await expect(page.getByTestId('mission-view-toggle')).toBeVisible({ timeout: 10_000 });
  expect(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((x) => ({ focused: x.isFocused(), visible: x.isVisible() }))))
    .toEqual([{ focused: false, visible: true }]);
  expect(await page.evaluate(() => (globalThis as any).document.hasFocus())).toBe(true);

  s = await relaunch(w, s);
  await front.track(s.app);
  await expect(s.page.getByTestId('sidebar')).toBeVisible({ timeout: 20_000 });
  await s.app.close();
  s = undefined;

  const seen = await front.stop();
  console.log(`[e2e] frontmost apps while the journey ran: ${seen.fronts.length} (${seen.samples} samples)`);
  expect(seen.samples).toBeGreaterThan(10);   // it sampled throughout (about ten a second)
  expect(seen.appInFront, 'samples in which the app under test was the frontmost app').toBe(0);
});

test('computer control\'s overlays, really shown, never bring MuxCode forward: viewing, and a click on the Stop pill', async () => {
  test.setTimeout(120_000);
  const front = watchFront(100);
  disposeWorld(w);   // the first case's world (afterAll disposes the last one)
  w = await createWorld('never-in-front-overlay');
  setComputerWorld(w, { tcc: { screenRecording: 'granted', accessibility: 'denied' } });
  const calls = { 'Look at the report': [
    { tool: 'request_access', args: { app: 'com.apple.Preview', level: 'see', reason: 'To read the chart.' } },
    { tool: 'screenshot', args: { app: 'com.apple.Preview' } },
    { tool: 'wait', args: { seconds: 10 } },
  ], '*': [] };
  s = await launch(w, { MUXCODE_COMPUTER_OVERLAY: 'show', FAKE_CLAUDE_COMPUTER_CALLS: JSON.stringify(calls) });
  await front.track(s.app);
  const { page, app } = s;
  await mux(page, 'app.updateSettings', { computerControl: true, computerSetupDone: true });
  await setupAccountsViaApi(page);   // reloads the renderer
  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  w.fx.setScenario(w.defaultProfile, 'computer');
  const session = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Harbor report' });
  await mux(page, 'conversations.setComputer', session.id, true);
  await sendMessage(page, 'Look at the report');
  await page.getByTestId('computer-card-allow').click({ timeout: 30_000 });

  const overlay = await overlayPage(app);
  await expect(overlay.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'viewing', { timeout: 15_000 });
  const shown = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .filter((win) => win.webContents.getURL().endsWith('/overlay.html'))
    .map((win) => ({ visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() })));
  expect(shown.length).toBeGreaterThanOrEqual(1);
  for (const win of shown) expect(win).toEqual({ visible: true, focused: false, focusable: false });

  // The Stop pill, really placed (the owner: "so much smaller"): small, in the bottom-right corner of its display's WORK AREA, 16 pt in
  // from its right and bottom edges (never over the Dock or the menu bar), and exactly inside the rect main gave the helper. It is drawn
  // by one overlay window, its display's: the latest picture's display, else the main display (§5.21 `stopPillRect`). The fake's
  // pictures are of its display 1. Where display 1 is the main display the pill never moves, and the window overlayPage took need not
  // draw it all the same: with several displays Playwright lists the overlay windows in the order their pages attached, not the main
  // display's first (most likely §9.48's 30 s wait, on a Mac whose main display is display 1). Where display 1 is another display, the
  // pill moves there at the first picture. So it is measured once the screenshot was taken, in whichever window draws it, when that
  // window draws it where main last told the helper it is.
  await expect.poll(() => computerRequests(w!, 'screenshot').length, { timeout: 15_000 }).toBeGreaterThan(0);
  type Rect = { x: number; y: number; w: number; h: number };
  const works = await app.evaluate(({ screen }) => screen.getAllDisplays().map((d) => d.workArea));
  const lastSent = (): Rect | undefined => computerRequests(w!, 'setOverlays').map((r) => r.p.stopBar as Rect | null).filter((r): r is Rect => !!r).at(-1);
  let pillPage: Page | undefined;
  let pill: Rect | undefined;
  await expect.poll(async () => {
    const drawn: { page: Page; rect: Rect }[] = [];
    for (const p of app.windows().filter((x) => x.url().endsWith('/overlay.html'))) {
      const rect = await p.evaluate(() => {
        const g = globalThis as any;
        const el = g.document.querySelector('[data-testid="overlay-stop"]');
        if (!el) return undefined;
        const b = el.getBoundingClientRect();
        return { x: g.screenX + b.x, y: g.screenY + b.y, w: b.width, h: b.height } as { x: number; y: number; w: number; h: number };
      }).catch(() => undefined);
      if (rect) drawn.push({ page: p, rect });
    }
    if (drawn.length !== 1) return `${drawn.length} overlay windows draw the pill`;
    [{ page: pillPage, rect: pill }] = drawn;
    const sent = lastSent();
    return sent && Math.round(pill!.x + pill!.w) === sent.x + sent.w && Math.round(pill!.y + pill!.h) === sent.y + sent.h
      ? 'placed' : 'not where main last put it';
  }, { timeout: 15_000, message: 'one overlay window draws the pill, where main last told the helper' }).toBe('placed');
  expect(pill!.h).toBe(32);
  expect(pill!.w).toBeLessThanOrEqual(180);
  const wa = works.find((a) => pill!.x >= a.x && pill!.x < a.x + a.width && pill!.y >= a.y && pill!.y < a.y + a.height);
  expect(wa, 'the pill is inside a display’s work area').toBeDefined();
  expect(Math.round(pill!.x + pill!.w)).toBe(wa!.x + wa!.width - 16);
  expect(Math.round(pill!.y + pill!.h)).toBe(wa!.y + wa!.height - 16);
  const sent = lastSent()!;
  expect(sent).toEqual({ x: wa!.x + wa!.width - 16 - sent.w, y: wa!.y + wa!.height - 16 - 32, w: sent.w, h: 32 });
  expect(pill!.x).toBeGreaterThanOrEqual(sent.x - 0.5);   // no wider than the rect the helper keeps Claude's clicks out of
  await page.waitForTimeout(1_000);   // a second of sampling with the overlay on screen

  // The Stop pill, clicked in the page of the overlay window that draws it (the pill's own handler): Claude stops, and still nothing
  // came to the front.
  const stopPage = await overlayPageWith(app, 'overlay-stop');
  expect(stopPage, 'the pill is still in the window it was measured in').toBe(pillPage);
  await stopPage.getByTestId('overlay-stop').evaluate((el) => (el as unknown as { click(): void }).click());
  await expect(stopPage.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'off', { timeout: 15_000 });
  await expect(overlay.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'off');
  await waitIdle(page, 30_000);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((x) => x.isFocused()).length)).toBe(0);
  await app.close();
  s = undefined;

  const seen = await front.stop();
  expect(seen.samples).toBeGreaterThan(10);
  expect(seen.appInFront, 'samples in which the app under test was the frontmost app').toBe(0);
});

test('a session window never brings MuxCode forward: opened, raised, closed, moved back, crashed, and main made again (§5.10)', async () => {
  test.setTimeout(120_000);
  const front = watchFront(100);
  disposeWorld(w);   // the previous case's world (afterAll disposes the last one)
  w = await createWorld('never-in-front-windows');
  s = await launch(w);
  await front.track(s.app);
  const { app } = s;
  let page = s.page;
  await setupAccountsViaApi(page);   // reloads the renderer
  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  const session = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Berth window' });
  const row = sidebarRow(page, 'Berth window');

  /** Every app window: shown, and none may ever have the focus (the overlays stay hidden in a test run). */
  const shown = (key: string) => ({ key, visible: true, focused: false, edited: false });
  const mainOnly = [shown('main')];
  const both = [shown('main'), shown(session.id)];
  /** The session window's page, once its session is on screen. */
  const opened = async (): Promise<Page> => {
    const p = await sessionWindow(app, session.id);
    await expect(p.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual(both);
    return p;
  };

  // Opened from the row's menu, then raised from the main window's card and the popped row's menu (Show window), and asked for again
  // (⌘-click on its row shows the card; window.mux raises it): never a second window.
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Open in New Window/ }).click();
  let out = await opened();
  await page.getByTestId('popped-show-window').click();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Show Window/ }).click();
  await row.click({ modifiers: ['Meta'] });
  await expect(page.getByTestId('popped-placeholder')).toBeVisible();
  expect(await mux(page, 'windows.popOut', session.id)).toEqual({ opened: false, focused: true });
  expect(await mux(page, 'windows.list')).toEqual({ popped: [session.id], handover: [], projects: [] });
  // A Dock click with windows on screen does nothing; a second launch raises the window used last (none was ever focused: main).
  await app.evaluate(({ app: a }) => void a.emit('activate'));
  await app.evaluate(({ app: a }) => void a.emit('second-instance'));
  expect(await windowsOpen(app)).toEqual(both);

  // Closed natively (the red button's path); moved back with its own button; out with ⌘⇧O in the main window and back with ⌘⇧O in its
  // own (the page's key, not the menu's); crashed: each time the session is back in main, which never takes the focus.
  await closeWindow(app, session.id);
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual(mainOnly);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [], handover: [], projects: [] });
  await page.getByTestId('titlebar-pop-out').click();
  out = await opened();
  await out.getByTestId('session-window-move-back').click();
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual(mainOnly);
  await expect(page.getByTestId('session-view')).toBeVisible();
  await page.keyboard.press('Meta+Shift+O');
  out = await opened();
  await out.getByTestId('desktop-tip').getByRole('button', { name: 'Got it' }).click();
  // Moved back on the key's keydown: its keyup finds the page gone.
  await out.keyboard.press('Meta+Shift+O').catch((err: unknown) => {
    if (!/closed/i.test(String(err))) throw err;
  });
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual(mainOnly);
  await page.keyboard.press('Meta+Shift+O');
  await opened();
  await crashWindow(app, session.id);
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual(mainOnly);
  await expect(page.getByText('The window for “Berth window” stopped. The session is back in the main window.')).toBeVisible({ timeout: 15_000 });

  // The main window closed while the session is out: the Dock menu's Main Window makes one (inactive); closed again, closing the session
  // window makes a main window again, at the session, inactive.
  await page.getByTestId('titlebar-pop-out').click();
  out = await opened();
  await closeWindow(app, 'main');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown(session.id)]);
  expect(await mux(out, 'windows.list')).toEqual({ popped: [session.id], handover: [], projects: [] });
  await clickDockMenu(app, 'Main Window');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual(both);
  await closeWindow(app, 'main');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown(session.id)]);
  await closeWindow(app, session.id);
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual(mainOnly);
  page = await mainPage(app);
  await expect(page.getByTestId('session-view')).toBeVisible({ timeout: 20_000 });
  expect(page.url()).toContain(`#/s/${session.id}`);

  await app.close();
  s = undefined;
  const seen = await front.stop();
  console.log(`[e2e] frontmost apps while session windows came and went: ${seen.fronts.length} (${seen.samples} samples)`);
  expect(seen.samples).toBeGreaterThan(10);
  expect(seen.appInFront, 'samples in which the app under test was the frontmost app').toBe(0);
});
