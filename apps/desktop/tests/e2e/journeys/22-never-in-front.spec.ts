// Journey 22: a test run never takes the owner's focus. An isolated instance (MUXCODE_HOME in an unpackaged build: every E2E launch)
// shows its window without activating MuxCode and never focuses it (ARCHITECTURE §5.10), so whatever the owner is typing in keeps the
// keyboard. From before the launch to after a relaunch, `lsappinfo front` is sampled every 100 ms, and the app under test must never be
// the frontmost app — through the launch, a renderer reload, typing into the page (type-to-focus included), a message and its reply, a
// native menu item fired with no MuxCode window focused (the path that used to focus one), and the quit. Nothing here needs the OS focus:
// Playwright drives the page over CDP and emulates its focus, so the page behaves focused (`document.hasFocus()`, focus events) while
// its window is not (`isFocused()` false). Other apps may come to the front meanwhile (the owner switching apps is not the app's doing);
// the journey logs them and asserts only on the app under test. Placeholder data only (Harbor).
import { expect, test } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, assistantReply, clickMenu, composer, createSessionViaApi, createWorld, disposeWorld, launch, relaunch,
  sendMessage, setupAccountsViaApi, waitIdle, watchFront, type Launched, type World,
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
