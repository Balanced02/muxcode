// Journey 25: setting up computer control (ARCHITECTURE §5.21, plan §6.4, §8.3) with the fake helper — no Swift, no signature, no
// permission prompt. Settings › Computer control starts off; "Set up…" opens the three steps: installing the helper (first with a helper
// that turns MuxCode away, so the sentence main sends is shown; then the real start), Screen Recording given to the HELPER (the fake's world
// flips it, and both the card and Settings follow without asking again), "Continue with view only", and a test screenshot of exactly one
// app; Finish turns computer control on. Every step is shot in dark and light. Nothing here can show a system prompt: the fake is a node
// script, and main never asks for Accessibility in this version.
import { expect, test } from '@playwright/test';
import {
  computerRequests, createWorld, disposeWorld, gotoHash, launch, mux, setComputerWorld, setupAccountsViaApi, shoot, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;

test.beforeAll(async () => {
  w = await createWorld('computer-setup');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('Settings › Computer control starts off, with nothing to switch on until it is set up', async () => {
  const { page } = s;
  await gotoHash(page, '#/settings/computer-control');
  const section = page.getByTestId('computer-settings');
  await expect(section).toBeVisible({ timeout: 15_000 });
  const master = page.getByTestId('computer-master-switch').getByRole('switch');
  await expect(master).toHaveAttribute('aria-checked', 'false');
  await expect(master).toBeDisabled();
  await expect(page.getByTestId('computer-setup-button')).toHaveText('Set up…');
  const state = await mux<{ included: boolean; enabled: boolean; setupDone: boolean; helper: { phase: string; fake?: boolean } }>(page, 'computer.getState');
  expect(state).toMatchObject({ included: true, enabled: false, setupDone: false, helper: { phase: 'off', fake: true } });
  // Nothing started the helper yet: the app launches no helper until computer control is used or set up.
  expect(computerRequests(w)).toEqual([]);
  await shoot(page, w, '01-settings-off');
});

test('step 1: a helper that turns MuxCode away is said so in a sentence; then the helper starts', async () => {
  const { page } = s;
  await page.getByTestId('computer-setup-button').click();
  const setup = page.getByTestId('computer-setup');
  await expect(setup).toHaveAttribute('data-step', '1');
  await shoot(page, w, '02-install');

  setComputerWorld(w, { refuse: true });
  await page.getByTestId('computer-setup-install').click();
  await expect(page.getByTestId('computer-setup-error')).toContainText("didn't accept this MuxCode", { timeout: 30_000 });
  await shoot(page, w, '03-install-refused');

  setComputerWorld(w, { refuse: false });
  await page.getByTestId('computer-setup-install').click();
  await expect(page.getByTestId('computer-setup-error')).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await mux<{ helper: { phase: string } }>(page, 'computer.getState')).helper.phase, { timeout: 15_000 }).toBe('ready');
  expect(computerRequests(w).map((r) => r.m)).toEqual(expect.arrayContaining(['hello', 'status']));
});

test('step 2: Screen Recording is asked for the helper; the card follows the grant; Accessibility is not asked for', async () => {
  const { page } = s;
  const setup = page.getByTestId('computer-setup');
  await expect(setup).toHaveAttribute('data-step', '2', { timeout: 10_000 }).catch(async () => {
    // "Helper running · Continue" once the helper is up.
    await page.getByTestId('computer-setup-install').click();
    await expect(setup).toHaveAttribute('data-step', '2');
  });
  const screen = page.getByTestId('computer-perm-screen');
  await expect(screen).not.toHaveAttribute('data-state', 'granted');
  await expect(page.getByTestId('computer-setup-view-only')).toBeDisabled();
  await shoot(page, w, '04-permissions-waiting');

  await page.getByTestId('computer-open-screen-settings').click();
  await expect.poll(() => computerRequests(w, 'requestPermission').map((r) => r.p), { timeout: 10_000 }).toEqual([{ kind: 'screenRecording' }]);
  // The owner switches the helper on in System Settings: here, the fake's world. Main re-reads the helper's status every second.
  setComputerWorld(w, { tcc: { screenRecording: 'granted', accessibility: 'denied' } });
  await expect(screen).toHaveAttribute('data-state', 'granted', { timeout: 15_000 });
  await expect(screen).toContainText('On');
  await expect(page.getByTestId('computer-perm-accessibility')).not.toHaveAttribute('data-state', 'granted');
  // Only Screen Recording was ever asked for, and only once.
  expect(computerRequests(w, 'requestPermission')).toHaveLength(1);
  await shoot(page, w, '05-permissions-granted');
  await page.getByTestId('computer-setup-view-only').click();
  await expect(setup).toHaveAttribute('data-step', '3');
});

test('step 3: a test screenshot of exactly one app, then Finish turns computer control on', async () => {
  const { page } = s;
  const shot = page.getByRole('img', { name: /^Test screenshot of .+, \d+ × \d+ pixels$/ });
  await expect(shot).toHaveAttribute('src', /^data:image\/png;base64,/, { timeout: 15_000 });
  const capture = computerRequests(w, 'screenshot').at(-1)!;
  expect(capture.p).toMatchObject({ crop: 'apps', format: 'png', background: 'clear' });
  expect(capture.p.apps).toHaveLength(1);   // one app, named by bundle id AND signer
  await expect(page.getByTestId('computer-setup')).toContainText(/Only .+ window/);
  await expect(page.getByTestId('computer-setup')).toContainText(/Scaled to \d+ × \d+/);
  await shoot(page, w, '06-test-screenshot');

  await page.getByTestId('computer-setup-finish').click();
  await expect.poll(async () => {
    const settings = (await mux<{ settings: { computerControl?: boolean; computerSetupDone?: boolean } }>(page, 'app.getInfo')).settings;
    return [settings.computerControl, settings.computerSetupDone];
  }, { timeout: 10_000 }).toEqual([true, true]);
  // Back in Settings: on, set up, the helper is the test one, Screen Recording is the helper's, MuxCode holds neither.
  await gotoHash(page, '#/settings/computer-control');
  await expect(page.getByTestId('computer-master-switch').getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('computer-setup-button')).toHaveText('Run setup again');
  await expect(page.getByTestId('computer-status-helper')).toContainText('Test helper');
  await expect(page.getByTestId('computer-status-screen')).toContainText('Granted to the helper');
  await expect(page.getByTestId('computer-status-holds')).toContainText('MuxCode holds neither');
  await shoot(page, w, '07-settings-on');
});
