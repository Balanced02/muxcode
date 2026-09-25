// Journey 8: navigation (DESIGN §0 R1–R3). ⌘K runs "Mission Control"; Mission Control keeps the sidebar and offers "Back to <session>";
// ⌘O, Esc and ⌘[ return to the previous session; Accounts and Settings go back too. The sidebar and the right panel resize by dragging
// and keep their widths after a relaunch; the theme toggle switches light/dark and persists.
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, clickMenu, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, readJsonMaybe, relaunch,
  setupAccountsViaApi, shoot, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let session: ConversationLite;

test.beforeAll(async () => {
  w = await createWorld('navigation');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  await createSessionViaApi(s.page, project.id, { accountId: accounts['claude-work']!.id, title: 'Tide tables' });
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Berth schedule' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

async function expectOnSession(page: Page) {
  for (const view of ['mission-control', 'accounts-view', 'settings-view']) await expect(page.getByTestId(view)).toHaveCount(0);
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(page.getByTestId('session-title')).toHaveText('Berth schedule');
  await expect.poll(() => page.url()).toContain(`#/s/${session.id}`);
}

async function openMission(page: Page) {
  await page.getByTestId('sidebar').getByRole('button', { name: /^Mission Control/ }).click();
  await expect(page.getByTestId('mission-control')).toBeVisible();
  // Keys go to the page, not to the footer row that was clicked: the queue's count is plain text (the old spot now lands in the
  // inbox's detail pane or its reply box).
  await page.getByTestId('inbox-need-count').click();
}

test('⌘K palette runs "Mission Control"; the board keeps the sidebar and offers Back to the session', async () => {
  const { page, app } = s;
  await gotoHash(page, `#/s/${session.id}/chat`);
  await expectOnSession(page);
  await clickMenu(app, 'View', 'Command Palette…');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await expect(palette.getByTestId('palette-context')).toContainText('Berth schedule');
  await palette.getByRole('combobox', { name: 'Search commands' }).fill('mission');
  await expect(palette.getByRole('option').first()).toHaveAttribute('data-command-id', 'mission-control');
  await shoot(page, w, '01-palette');
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
  const mission = page.getByTestId('mission-control');
  await expect(mission).toBeVisible();
  await expect(page.getByTestId('shell-sidebar')).toBeVisible();
  await expect(page.getByTestId('sidebar').getByRole('button', { name: /^Mission Control/ })).toHaveAttribute('aria-current', /page|true/);
  await expect(page.getByTestId('back-button')).toHaveText('Back to Berth schedule');
  await expect(mission.getByTestId('inbox-item')).toHaveCount(2);
  await expect(page.getByTestId('titlebar-center')).toHaveText('Mission control·2 sessions · 1 project');
  await shoot(page, w, '02-mission-control');
});

test('⌘O from Mission Control returns to the previous session', async () => {
  const { page, app } = s;
  // Still on Mission Control from the palette: ⌘O goes back.
  await expect(page.getByTestId('mission-control')).toBeVisible();
  await clickMenu(app, 'View', 'Mission Control');
  await expectOnSession(page);
  // ⌘O toggles: open, then back again.
  await clickMenu(app, 'View', 'Mission Control');
  await expect(page.getByTestId('mission-control')).toBeVisible();
  await clickMenu(app, 'View', 'Mission Control');
  await expectOnSession(page);
});

test('Esc and ⌘[ go back from Mission Control; the Back button does too', async () => {
  const { page } = s;
  await openMission(page);
  await page.keyboard.press('Escape');
  await expectOnSession(page);

  await openMission(page);
  await page.keyboard.press('Meta+BracketLeft');
  await expectOnSession(page);

  await openMission(page);
  await page.getByTestId('back-button').click();
  await expectOnSession(page);
});

test('Accounts and Settings: Back returns to the session (button, Esc)', async () => {
  const { page } = s;
  await page.getByTestId('sidebar').getByRole('button', { name: /^Accounts/ }).click();
  await expect(page.getByTestId('accounts-view')).toBeVisible();
  await expect(page.getByTestId('back-button')).toHaveText('Back to Berth schedule');
  await shoot(page, w, '03-accounts');
  await page.getByTestId('back-button').click();
  await expectOnSession(page);

  await page.getByTestId('sidebar').getByRole('button', { name: /^Settings/ }).click();
  await expect(page.getByTestId('settings-view')).toBeVisible();
  await expect(page.getByTestId('back-button')).toHaveText('Back to Berth schedule');
  await page.getByTestId('settings-view').click({ position: { x: 900, y: 20 } });
  await page.keyboard.press('Escape');
  await expectOnSession(page);

  // Settings → Accounts → Back → Settings → Back → session: the stack unwinds in order.
  await page.getByTestId('sidebar').getByRole('button', { name: /^Settings/ }).click();
  await page.getByTestId('sidebar').getByRole('button', { name: /^Accounts/ }).click();
  await expect(page.getByTestId('back-button')).toHaveText('Back to Settings');
  await page.getByTestId('back-button').click();
  await expect(page.getByTestId('settings-view')).toBeVisible();
  await page.getByTestId('back-button').click();
  await expectOnSession(page);
});

async function dragHandle(page: Page, handle: Locator, dx: number) {
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
}

const valueOf = async (handle: Locator) => Number(await handle.getAttribute('aria-valuenow'));

test('the sidebar and the right panel resize by dragging and keep their widths after a relaunch', async () => {
  const { page } = s;
  await expectOnSession(page);
  const sidebarHandle = page.getByRole('separator', { name: 'Resize sidebar' });
  const rightHandle = page.getByRole('separator', { name: 'Resize right panel' });
  const sidebarBefore = await valueOf(sidebarHandle);
  const rightBefore = await valueOf(rightHandle);
  expect(sidebarBefore).toBe(248);
  expect(rightBefore).toBe(360);

  await dragHandle(page, sidebarHandle, 72);
  await expect.poll(() => valueOf(sidebarHandle)).toBe(320);
  await dragHandle(page, rightHandle, -60);
  await expect.poll(() => valueOf(rightHandle)).toBe(420);
  expect(Math.round((await page.getByTestId('shell-sidebar').boundingBox())!.width)).toBe(320);
  expect(Math.round((await page.getByTestId('shell-right').boundingBox())!.width)).toBe(420);
  await shoot(page, w, '04-resized');

  s = await relaunch(w, s);
  const page2 = s.page;
  await expect(page2.getByTestId('shell-sidebar')).toBeVisible({ timeout: 20_000 });
  await gotoHash(page2, `#/s/${session.id}/chat`);
  await expect(page2.getByTestId('session-title')).toHaveText('Berth schedule', { timeout: 20_000 });
  await expect.poll(() => valueOf(page2.getByRole('separator', { name: 'Resize sidebar' }))).toBe(320);
  await expect.poll(() => valueOf(page2.getByRole('separator', { name: 'Resize right panel' }))).toBe(420);
  expect(Math.round((await page2.getByTestId('shell-sidebar').boundingBox())!.width)).toBe(320);
  expect(Math.round((await page2.getByTestId('shell-right').boundingBox())!.width)).toBe(420);
});

test('the theme toggle switches light/dark and the choice survives a relaunch', async () => {
  const { page, app } = s;
  const themeOf = (p: Page) => p.evaluate(() => (globalThis as unknown as { document: { documentElement: { dataset: { theme?: string } } } }).document.documentElement.dataset.theme);
  const start = await themeOf(page);
  const flipped = start === 'dark' ? 'light' : 'dark';

  await clickMenu(app, 'View', 'Command Palette…');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox', { name: 'Search commands' }).fill('toggle theme');
  await palette.locator('[data-command-id="toggle-theme"]').click();
  await expect(page.locator(`html[data-theme="${flipped}"]`)).toHaveCount(1);
  await expect.poll(() => readJsonMaybe<{ theme: string }>(path.join(w.userData, 'settings.json'))?.theme).toBe(flipped);
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(w.shots, `05-theme-toggled-${flipped}.png`) });

  // The native menu item toggles back and forth through the same path.
  await clickMenu(app, 'View', 'Toggle Theme');
  await expect(page.locator(`html[data-theme="${start}"]`)).toHaveCount(1);
  await clickMenu(app, 'View', 'Toggle Theme');
  await expect(page.locator(`html[data-theme="${flipped}"]`)).toHaveCount(1);
  await expect.poll(() => readJsonMaybe<{ theme: string }>(path.join(w.userData, 'settings.json'))?.theme).toBe(flipped);

  s = await relaunch(w, s);
  await expect(s.page.getByTestId('shell-sidebar')).toBeVisible({ timeout: 20_000 });
  await expect(s.page.locator(`html[data-theme="${flipped}"]`)).toHaveCount(1);
  // Settings shows the persisted choice.
  await s.page.getByTestId('sidebar').getByRole('button', { name: /^Settings/ }).click();
  await expect(s.page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: flipped === 'light' ? 'Light' : 'Dark' })).toHaveAttribute('aria-checked', 'true');
  await shoot(s.page, w, '06-settings-after-relaunch');
});
