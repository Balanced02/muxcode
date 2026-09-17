// Journey 12: Claude in Chrome (docs/technical-findings.md TF 5.13) on the fake CLI, which wires `claude-in-chrome` for --chrome and plays
// a `chrome` scenario. Settings › Browser turns it on for new sessions; the new session starts with --chrome and its toolbar chip reads
// connected once the process lists its browsers; a browsing turn asks per site ("Allow on example.com for this session" also covers the
// screenshot that follows); the screenshot row opens the image, served through muxcode-image://; turning Chrome off from the toolbar Browser
// chip restarts the session without the flag. The chip's aria-label ends with its Claude in Chrome part ("Agent browser: off. Claude in …").
import { expect, test } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, sendMessage, setupAccountsViaApi, shoot,
  waitIdle, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
const BROWSERS = [{ deviceId: 'chrome-harbor', name: 'Chrome · Harbor', osPlatform: 'macOS', isLocal: true }];

const sessionRuns = () => w.fx.readInvocationLog(w.logFile).filter((r) => r.argv.includes('--input-format'));

test.beforeAll(async () => {
  w = await createWorld('claude-in-chrome');
  s = await launch(w, { FAKE_CLAUDE_CHROME_BROWSERS: JSON.stringify(BROWSERS) });
  await setupAccountsViaApi(s.page);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('Settings turns it on for new sessions; the session starts with --chrome, asks per site and the chip reads connected', async () => {
  const { page } = s;
  await gotoHash(page, '#/settings');
  const toggle = page.getByRole('switch', { name: 'Claude in Chrome for new sessions' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  w.fx.setScenario(w.defaultProfile, 'chrome');
  await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Pricing check' });
  const chip = page.getByTestId('browser-indicator');
  await expect(chip).toHaveAttribute('aria-label', /Claude in Chrome: on, connects when the session starts$/);

  await sendMessage(page, 'Open the pricing page');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 20_000 });
  await expect(prompt).toContainText('Allow Claude to use Chrome?');
  await expect(prompt).toContainText('Allow Claude in Chrome to navigate on example.com?');
  await expect(prompt).toContainText('example.com/pricing');
  await expect(chip).toHaveAttribute('aria-label', /Claude in Chrome: connected$/, { timeout: 15_000 });
  expect(sessionRuns()[0]?.argv).toContain('--chrome');
  await shoot(page, w, '01-site-permission');

  await prompt.getByRole('button', { name: 'Allow on example.com for this session' }).click();
  await waitIdle(page);
  await expect(page.getByTestId('permission-prompt')).toHaveCount(0);
});

test('the screenshot row opens the image, served through muxcode-image://', async () => {
  const { page } = s;
  const shot = page.locator('[data-tool="mcp__claude-in-chrome__computer"]');
  await expect(shot).toContainText('screenshot');
  await shot.locator('button[aria-expanded]').click();
  const img = shot.getByTestId('tool-images').locator('img');
  await expect(img).toHaveAttribute('src', /^muxcode-image:\/\/tool\/[0-9a-f]{64}\.png$/);
  await expect.poll(() => img.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth), { timeout: 10_000 }).toBe(4);
  await shot.getByRole('button', { name: 'Open image' }).click();
  await expect(page.getByTestId('tool-image-dialog').locator('img')).toBeVisible();
  await shoot(page, w, '02-screenshot');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tool-image-dialog')).toHaveCount(0);
});

test('the chip lists the connected browser; turning Chrome off restarts the session without --chrome', async () => {
  const { page } = s;
  const chip = page.getByTestId('browser-indicator');
  await chip.click();
  const popover = page.getByTestId('browser-popover').getByTestId('chrome-section');
  await expect(popover.getByRole('list', { name: 'Connected browsers' })).toContainText('Chrome · Harbor');
  await expect(popover).toContainText('In use');
  await shoot(page, w, '03-chrome-popover');

  await popover.getByRole('switch', { name: 'Claude in Chrome' }).click();
  await expect(chip).toHaveAttribute('aria-label', /Claude in Chrome: off$/, { timeout: 15_000 });
  await expect(page.getByText('Restarting session to turn off Claude in Chrome')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => {
    const runs = sessionRuns();
    return runs.length >= 2 && !runs.at(-1)!.argv.includes('--chrome');
  }, { timeout: 15_000 }).toBe(true);
});
