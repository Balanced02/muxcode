// Journey 13: the agent browser (ARCHITECTURE §5.19, TF 5.14) with the installed Google Chrome, headless (a profile without a window), and a
// local page. A session given the "Harbor tools" profile starts with MuxCode's muxcode-browser server; the fake CLI's `browser` scenario opens
// the page and takes a screenshot through it. The first action on the site asks ("Allow on 127.0.0.1 for this session" also covers the
// screenshot); the screenshot is Chrome's real image, served through muxcode-image://; the chip and Settings › Browser show the profile's Chrome
// open with the session's tab, and Close closes it. Skipped when Chrome isn't installed. The world's HOME is a temp folder, so Chrome starts
// slowly (its Keychain lookups time out) and keeps no sign-ins: that part is covered by tests/integration/browser.
import http from 'node:http';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux, sendMessage, setupAccountsViaApi,
  shoot, waitIdle, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });
test.skip(!existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), 'Google Chrome is not installed');

let w: World;
let s: Launched;
let server: http.Server;
let base = '';
let session: ConversationLite;
let profileId = '';

const PAGE = '<!doctype html><title>Berth desk</title><h1>Berth desk</h1><p>North pontoon: 12 berths free.</p>';

test.beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  w = await createWorld('agent-browser');
  s = await launch(w, { FAKE_CLAUDE_BROWSER_URL: `${base}/` });
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  const profile = await mux<{ id: string }>(s.page, 'browser.createProfile', { name: 'Harbor tools', showWindow: false });
  profileId = profile.id;
  w.fx.setScenario(w.defaultProfile, 'browser');
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Berth desk check' });
  await mux(s.page, 'conversations.setBrowserProfile', session.id, profileId);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

test('the session drives the profile: the first action on the site asks once, and the screenshot is Chrome\'s own', async () => {
  const { page } = s;
  const chip = page.getByTestId('browser-indicator');
  await expect(chip).toContainText('Harbor tools');
  await expect(chip).toHaveAttribute('aria-label', /Agent browser: Harbor tools, connects when the session starts/);

  await sendMessage(page, 'Check the berth desk');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await expect(prompt).toContainText('Allow Claude to use the browser?');
  await expect(prompt).toContainText('Allow Claude to open pages on 127.0.0.1?');
  await shoot(page, w, '01-site-permission');
  await prompt.getByRole('button', { name: 'Allow on 127.0.0.1 for this session' }).click();

  await waitIdle(page, 90_000);
  await expect(page.getByTestId('permission-prompt')).toHaveCount(0);   // the screenshot on the same site did not ask
  const open = page.locator('[data-tool="mcp__muxcode-browser__navigate"]');
  await expect(open).toContainText(`127.0.0.1:${new URL(base).port}`);
  const shot = page.locator('[data-tool="mcp__muxcode-browser__screenshot"]');
  await expect(shot).toContainText('screenshot');
  await shot.locator('button[aria-expanded]').click();
  const img = shot.getByTestId('tool-images').locator('img');
  await expect(img).toHaveAttribute('src', /^muxcode-image:\/\/tool\/[0-9a-f]{64}\.jpg$/);
  await expect.poll(() => img.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth), { timeout: 15_000 }).toBeGreaterThan(100);
  // B9: the chip counts the session's own tab (browser.activity), with or without the browser on screen.
  await expect(chip).toHaveAttribute('aria-label', /Agent browser: Harbor tools, 1 tab open/, { timeout: 15_000 });
  await expect(chip.getByTestId('browser-indicator-tabs')).toHaveText('1');
  await shoot(page, w, '02-screenshot');
});

test('the Browser tab shows the page the agent is on, and stops casting when it is left', async () => {
  const { page } = s;
  // §5.19a: the real Chrome's page, because an embedded Electron view would have none of the profile's sign-ins.
  await gotoHash(page, `#/s/${session.id}/browser`);
  const canvas = page.getByTestId('browser-canvas');
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  // A real frame arrived and painted: the canvas sizes itself to the JPEG, so a non-zero size is the frame.
  type Canvas = { width: number; height: number; getContext(k: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: number[] } } | null };
  await expect
    .poll(() => canvas.evaluate((el) => (el as unknown as Canvas).width), { timeout: 20_000 })
    .toBeGreaterThan(100);
  // Polled, not asserted once: Chrome's first screencast frame of a page it has not painted yet is all black, and on a temp HOME it is
  // slow enough to get there first. What is being waited for is a frame with the page in it.
  await expect
    .poll(() => canvas.evaluate((el) => {
      const c = el as unknown as Canvas;
      const data = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
      return data ? [...data].some((v, i) => i % 4 !== 3 && v !== 0) : false;
    }), { timeout: 20_000 })
    .toBe(true);   // Chrome's own pixels, not a blank canvas
  // The tab strip names the tab and the address bar has its URL.
  const chipTitle = page.getByTestId('browser-tab').getByTestId('browser-tab-chip');
  await expect(chipTitle).toHaveCount(1);
  await expect(chipTitle).toContainText('Berth desk');
  await expect(page.getByTestId('browser-tab').getByTestId('browser-address')).toHaveValue(`${base}/`);
  await shoot(page, w, '03-browser-tab');

  // Leaving the tab unwatches, so nothing is being cast at a panel nobody is looking at.
  await gotoHash(page, `#/s/${session.id}/chat`);
  await expect(page.getByTestId('browser-canvas')).toHaveCount(0);
});

test('the right-panel dock shows the same page beside the chat, and gives way on the Browser tab', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${session.id}/chat`);
  // Collapsed by default: a session without a browser profile would otherwise carry an empty dock.
  const collapsed = page.getByTestId('browser-dock-collapsed');
  await expect(collapsed).toBeVisible();
  await collapsed.click();

  const dock = page.getByTestId('browser-dock');
  await expect(dock).toBeVisible({ timeout: 20_000 });
  type Canvas = { width: number; height: number; getContext(k: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: number[] } } | null };
  const canvas = dock.getByTestId('browser-canvas');
  await expect
    .poll(() => canvas.evaluate((el) => {
      const c = el as unknown as Canvas;
      const data = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
      return data ? [...data].some((v, i) => i % 4 !== 3 && v !== 0) : false;
    }), { timeout: 20_000 })
    .toBe(true);
  await expect(dock.getByTestId('browser-tabs-menu')).toContainText('Berth desk');
  await expect(dock.getByTestId('browser-address')).toHaveValue(`${base}/`);
  // The chat is still there: watching the browser does not cost the conversation its column.
  await expect(page.getByTestId('session-view')).toBeVisible();
  await shoot(page, w, '04-browser-dock');

  // On the Browser tab the dock steps aside rather than casting the same page twice.
  await gotoHash(page, `#/s/${session.id}/browser`);
  await expect(page.getByTestId('browser-dock')).toHaveCount(0);
  await expect(page.getByTestId('browser-dock-collapsed')).toContainText('In the Browser tab');
  // ...and the tab's own view still runs, because the watch is reference counted rather than owned by whichever surface mounted last.
  await expect(page.getByTestId('browser-tab').getByTestId('browser-canvas')).toBeVisible({ timeout: 20_000 });

  await gotoHash(page, `#/s/${session.id}/chat`);
  await expect(page.getByTestId('browser-dock')).toBeVisible({ timeout: 20_000 });
});

test('Settings › Browser lists the profile open with the tab; Close closes its Chrome', async () => {
  const { page } = s;
  await gotoHash(page, '#/settings');
  const list = page.getByTestId('browser-profiles');
  const row = list.getByRole('listitem').filter({ hasText: 'Harbor tools' });
  await expect(row).toContainText('Open · 1 tab');
  await shoot(page, w, '03-settings-profiles');
  await row.getByRole('button', { name: 'Close' }).click();
  await expect(row).toContainText('Not open', { timeout: 15_000 });
});
