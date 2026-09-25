// Journey 21: a profile with Show window on (DESIGN §6.14, ARCHITECTURE §5.19a "A visible window", TF 5.14). The in-app browser is
// designed for a headless Chrome; with a visible one its dialogs can bring Chrome to the front and only the tab in front shows. The Browser
// tab and the dock say so above the page, × hides it for that session only, "Run hidden" turns Show window off in one click, and Settings ›
// Browser describes each switch with the same trade-off. No Chrome starts in this journey (the notice follows the profile, not a running
// Chrome), so nothing ever opens a window on the screen, and Google Chrome need not be installed. Placeholder data only (Harbor / Tempo).
import { expect, test } from '@playwright/test';
import type { BrowserProfile, BrowserProfileStatus } from '@shared/browser';
import {
  accountsByAlias, addProjectViaApi, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux, setupAccountsViaApi, shoot,
  type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

const NOTICE = 'This profile runs Chrome in a visible window: its dialogs can bring Chrome to the front, and only the tab in front shows here.';

let w: World;
let s: Launched;
let harbor: ConversationLite;
let tempo: ConversationLite;
let profileId = '';

test.beforeAll(async () => {
  w = await createWorld('browser-show-window');
  s = await launch(w);
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  const profile = await mux<{ id: string }>(s.page, 'browser.createProfile', { name: 'Harbor tools', showWindow: true });
  profileId = profile.id;
  harbor = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Berth desk check' });
  tempo = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Tide tables' });
  await mux(s.page, 'conversations.setBrowserProfile', harbor.id, profileId);
  await mux(s.page, 'conversations.setBrowserProfile', tempo.id, profileId);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('1 · the Browser tab and the dock say what a visible Chrome costs, above the page, with Chrome not even open', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${harbor.id}/browser`);
  const tab = page.getByTestId('browser-tab');
  await expect(tab).toContainText('No page open');
  const notice = tab.getByTestId('browser-window-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute('data-mode', 'visible');
  await expect(notice).toContainText(NOTICE);
  await expect(notice.getByRole('button', { name: 'Run hidden' })).toBeVisible();
  // Slim: one line in a full-width Browser tab.
  const box = await notice.boundingBox();
  expect(box!.height).toBeLessThanOrEqual(34);
  await shoot(page, w, '01-notice-tab');

  await gotoHash(page, `#/s/${harbor.id}/chat`);
  await page.getByTestId('browser-dock-collapsed').click();
  const dock = page.getByTestId('browser-dock');
  await expect(dock).toBeVisible();
  await expect(dock.getByTestId('browser-window-notice')).toContainText(NOTICE);
  await shoot(page, w, '02-notice-dock');
});

test('2 · Settings › Browser describes every Show window switch with the same trade-off, in one sentence', async () => {
  const { page } = s;
  await gotoHash(page, '#/settings');
  const hint = page.getByTestId('browser-show-window-hint');
  await hint.scrollIntoViewIfNeeded();
  await expect(hint).toContainText('only its front tab shows in MuxCode');
  await expect(hint).toContainText('shows everything');
  const toggle = page.getByRole('switch', { name: "Show Harbor tools's window" });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(toggle).toHaveAccessibleDescription(/dialogs and new tabs can bring it to the front/);
  await shoot(page, w, '03-settings-show-window');
});

test('3 · × hides it for that session only, the tab and the dock alike', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${harbor.id}/browser`);
  await page.getByTestId('browser-tab').getByTestId('browser-window-notice-dismiss').click();
  await expect(page.getByTestId('browser-window-notice')).toHaveCount(0);
  await gotoHash(page, `#/s/${harbor.id}/chat`);
  await expect(page.getByTestId('browser-dock')).toBeVisible();
  await expect(page.getByTestId('browser-window-notice')).toHaveCount(0);
  // Another session on the same profile still says it.
  await gotoHash(page, `#/s/${tempo.id}/browser`);
  await expect(page.getByTestId('browser-tab').getByTestId('browser-window-notice')).toContainText(NOTICE);
});

test('4 · Run hidden turns Show window off in one click; no Chrome ever started', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${tempo.id}/browser`);
  await page.getByTestId('browser-tab').getByTestId('browser-run-hidden').click();
  await expect(page.getByTestId('browser-window-notice')).toHaveCount(0);
  const profiles = await mux<BrowserProfile[]>(page, 'browser.profiles');
  expect(profiles.find((p) => p.id === profileId)?.showWindow).toBe(false);
  const statuses = await mux<BrowserProfileStatus[]>(page, 'browser.statuses');
  expect(statuses.find((st) => st.profileId === profileId)?.state).toBe('stopped');
  await shoot(page, w, '04-run-hidden');

  await gotoHash(page, '#/settings');
  await expect(page.getByRole('switch', { name: "Show Harbor tools's window" })).toHaveAttribute('aria-checked', 'false');
});
