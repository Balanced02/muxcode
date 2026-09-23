// Journey 17: app-wide UI scale (DESIGN §7, ARCHITECTURE §5.10). ⌘+/⌘−/⌘0 and Settings › Appearance › Text size all write the one
// AppSettings.uiScale; MAIN turns it into the window's Chromium page-zoom factor. This is the only place that is covered at all —
// menu.ts is a pure template and the handlers never see the scale, so `setZoomFactor` and the traffic-light re-centring are
// invisible to every unit test. The scale is deliberately reset to 1 in afterAll: Chromium stores zoom per origin in the session,
// so leaving it set would follow the app into a relaunch.
//
// Everything here drives the View menu rather than the keys. That is not a shortcut: on macOS the NATIVE menu owns ⌘+/⌘−/⌘0
// (MENU_OWNED_SHORTCUTS), and Playwright's synthetic keyboard delivers to the renderer, which deliberately lets those combos
// pass through untouched. So a synthetic ⌘= proves nothing either way. The key-to-action mapping is covered in
// tests/unit/renderer/foundation/shortcuts.test.ts, and the accelerator strings in tests/unit/main/menu.test.ts; that the macOS
// menu bar routes the physical key to the item is native behaviour, checked by hand.
import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, clickMenu, createSessionViaApi, createWorld, disposeWorld, launch, mux, relaunch,
  setupAccountsViaApi, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;

/** What main actually did to the window, as opposed to what the setting says. */
async function windowScale(app: ElectronApplication): Promise<{ zoom: number; menu: Record<string, boolean> }> {
  return app.evaluate(({ BrowserWindow, Menu }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const menu = Menu.getApplicationMenu();
    const enabled = (id: string) => menu?.getMenuItemById(id)?.enabled ?? false;
    return { zoom: win.webContents.getZoomFactor(), menu: { zoomIn: enabled('zoomIn'), zoomOut: enabled('zoomOut') } };
  });
}

test.beforeAll(async () => {
  w = await createWorld('ui-scale');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Berth schedule' });
});

test.afterAll(async () => {
  // Back to 100 % before the window closes, so the stored per-origin zoom cannot leak into a later run.
  await mux(s.page, 'app.updateSettings', { uiScale: 1 }).catch(() => undefined);
  await s?.app.close();
  disposeWorld(w);
});

test('the window starts at 100 % and Zoom Out is the only end not yet reached', async () => {
  const { zoom, menu } = await windowScale(s.app);
  expect(zoom).toBeCloseTo(1, 3);
  expect(menu).toEqual({ zoomIn: true, zoomOut: true });
});

test('View › Zoom In steps the window, and the setting follows', async () => {
  await clickMenu(s.app, 'View', 'Zoom In');
  await expect.poll(async () => (await windowScale(s.app)).zoom).toBeCloseTo(1.1, 3);
  const settings = await mux<{ uiScale?: number }>(s.page, 'app.updateSettings', {});
  expect(settings.uiScale).toBe(1.1);
});

test('the page really is smaller in CSS pixels, which is what makes icons and borders scale too', async () => {
  const before = await s.page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth);
  await clickMenu(s.app, 'View', 'Zoom In');
  await expect.poll(async () => (await windowScale(s.app)).zoom).toBeCloseTo(1.2, 3);
  // Page zoom, not a font-size sweep: the viewport itself shrinks in CSS px, so every px size in the renderer — icons, borders,
  // radii, --mux-titlebar-height — scales with the text, and the right panel's own width threshold still applies (DESIGN §5).
  await expect.poll(() => s.page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth)).toBeLessThan(before);
});

test('Zoom Out steps back down and Actual Size returns to 100 %', async () => {
  await clickMenu(s.app, 'View', 'Zoom Out');
  await expect.poll(async () => (await windowScale(s.app)).zoom).toBeCloseTo(1.1, 3);
  await clickMenu(s.app, 'View', 'Actual Size');
  await expect.poll(async () => (await windowScale(s.app)).zoom).toBeCloseTo(1, 3);
});

test('spamming it saturates at the ends of the ladder and greys the item that has nowhere to go', async () => {
  for (let i = 0; i < 12; i++) await clickMenu(s.app, 'View', 'Zoom In');
  await expect.poll(async () => (await windowScale(s.app)).zoom).toBeCloseTo(1.5, 3);
  await expect.poll(async () => (await windowScale(s.app)).menu.zoomIn).toBe(false);
  expect((await windowScale(s.app)).menu.zoomOut).toBe(true);

  for (let i = 0; i < 12; i++) await clickMenu(s.app, 'View', 'Zoom Out');
  await expect.poll(async () => (await windowScale(s.app)).zoom).toBeCloseTo(0.9, 3);
  await expect.poll(async () => (await windowScale(s.app)).menu.zoomOut).toBe(false);
  expect((await windowScale(s.app)).menu.zoomIn).toBe(true);
});

test('a hand-edited scale is snapped, and the saved scale survives a relaunch with no flash at 100 %', async () => {
  await mux(s.page, 'app.updateSettings', { uiScale: 3 });     // far past the ceiling
  await expect.poll(async () => (await windowScale(s.app)).zoom).toBeCloseTo(1.5, 3);

  await mux(s.page, 'app.updateSettings', { uiScale: 1.3 });
  s = await relaunch(w, s);
  // createMainWindow applies the saved scale before the page loads, so the very first frame is already at 130 %.
  const { zoom } = await windowScale(s.app);
  expect(zoom).toBeCloseTo(1.3, 3);
});
