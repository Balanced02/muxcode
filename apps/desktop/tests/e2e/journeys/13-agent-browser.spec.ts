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
  await expect(chip).toHaveAttribute('aria-label', /Agent browser: Harbor tools, open with 1 tab/, { timeout: 15_000 });
  await shoot(page, w, '02-screenshot');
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
