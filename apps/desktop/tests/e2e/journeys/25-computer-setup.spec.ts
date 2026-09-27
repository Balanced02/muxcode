// Journey 25: setting up computer control (ARCHITECTURE §5.21, plan §6.4, §8.3) with the fake helper — no Swift, no signature, no
// permission prompt. The helper is INSTALLED, as the release helper is: MuxCode carries it as a payload and setup puts it in
// ~/Applications, an app of its own — a helper nested in MuxCode.app raised its prompt as "MuxCode" (TF 5.17). Here the payload is the
// fake's (a real zip; its signature is the test double's) and ~/Applications is the world's temp HOME (MUXCODE_HOME), never the owner's.
// Settings › Computer control starts off, saying where the helper will live; "Set up…" opens the three steps: installing the helper
// (first with something else squatting its path, which is refused and left alone; then with a helper that turns MuxCode away, so the
// sentence main sends is shown; then the real install and start), Screen Recording given to the HELPER (the fake's world flips it, and
// both the card and Settings follow without asking again) — which is setup done: main records it at once, with computer control still
// off (the owner, 2026-09-27: the test screenshot is optional) — then the optional test screenshot of exactly one app; Finish turns
// computer control on. Last, Settings' Remove the helper: its permissions are cleared (tccutil RECORDED by main — every service,
// for the helper's own id — never run), it goes to the (stubbed) Trash, and computer control is off and not set up. Every step is shot in dark
// and light. Nothing here can show a system prompt: the fake is a node script, and main never asks for Accessibility in this version.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  computerEvents, computerRequests, createWorld, disposeWorld, gotoHash, launch, makeComputerPayload, mux, setComputerWorld, setupAccountsViaApi,
  shoot, writeFakeApp, type Launched, type World,
} from '../support/harness';

const WHERE = '~/Applications/MuxCode Computer Helper.app';
const fakeCode = (bundle: string) => JSON.parse(readFileSync(path.join(bundle, 'Contents', 'fake-code.json'), 'utf8')) as Record<string, unknown>;

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;

test.beforeAll(async () => {
  w = await createWorld('computer-setup');
  await makeComputerPayload(w);
  s = await launch(w, { MUXCODE_COMPUTER_PAYLOAD: w.computer.payload });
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
  const state = await mux<{ included: boolean; enabled: boolean; setupDone: boolean; helper: { phase: string; fake?: boolean; location?: string; install?: string } }>(page, 'computer.getState');
  expect(state).toMatchObject({ included: true, enabled: false, setupDone: false, helper: { phase: 'off', fake: true, location: WHERE, install: 'missing' } });
  // Where the helper will live, and nothing there yet — not even ~/Applications.
  await expect(page.getByTestId('computer-helper-path')).toHaveText(WHERE);
  await expect(page.getByTestId('computer-helper-location')).toHaveAttribute('data-install', 'missing');
  await expect(page.getByTestId('computer-remove-helper')).toHaveCount(0);
  expect(existsSync(path.dirname(w.computer.installed))).toBe(false);
  // Nothing started the helper yet: the app launches no helper until computer control is used or set up.
  expect(computerRequests(w)).toEqual([]);
  await shoot(page, w, '01-settings-off');
});

test('step 1: something else at the helper’s path is refused and left alone; nothing is launched', async () => {
  const { page } = s;
  await page.getByTestId('computer-setup-button').click();
  const setup = page.getByTestId('computer-setup');
  await expect(setup).toHaveAttribute('data-step', '1');
  await expect(page.getByTestId('computer-setup-location')).toContainText(`Installs to ${WHERE}`);
  await expect(page.getByTestId('computer-setup-install')).toHaveText('Install the helper');
  await shoot(page, w, '02-install');

  // Another developer's app already sits at ~/Applications/MuxCode Computer Helper.app.
  await writeFakeApp(w.computer.installed, { team: 'ZZZZZ99999', version: '9.9.9' });
  await page.getByTestId('computer-setup-install').click();
  await expect(page.getByTestId('computer-setup-error')).toContainText("isn't MuxCode's helper", { timeout: 30_000 });
  await expect(page.getByTestId('computer-setup-error')).toContainText(WHERE);
  expect(fakeCode(w.computer.installed)).toMatchObject({ team: 'ZZZZZ99999', version: '9.9.9' });
  expect(computerRequests(w)).toEqual([]);
  await shoot(page, w, '03-install-foreign');
});

test('step 1: installed from the payload; a helper that turns MuxCode away is said so in a sentence; then it starts', async () => {
  const { page } = s;
  // The owner moves the other app away themselves, as the sentence asked.
  rmSync(w.computer.installed, { recursive: true, force: true });
  setComputerWorld(w, { refuse: true });
  await page.getByTestId('computer-setup-install').click();
  await expect(page.getByTestId('computer-setup-error')).toContainText("didn't accept this MuxCode", { timeout: 30_000 });
  // Installed — the refusal was the helper's, after the install — as MuxCode's own helper, from its payload.
  expect(fakeCode(w.computer.installed)).toMatchObject({ identifier: 'app.muxcode.computer', team: 'ABCDE12345', version: '0.1.0' });
  await expect(page.getByTestId('computer-setup-location')).toContainText(`Installed at ${WHERE}`);
  await shoot(page, w, '04-install-refused');

  setComputerWorld(w, { refuse: false });
  await page.getByTestId('computer-setup-install').click();
  await expect(page.getByTestId('computer-setup-error')).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await mux<{ helper: { phase: string } }>(page, 'computer.getState')).helper.phase, { timeout: 15_000 }).toBe('ready');
  expect(computerRequests(w).map((r) => r.m)).toEqual(expect.arrayContaining(['hello', 'status']));
  // No temporary folder is left beside it.
  expect(readdirSync(path.dirname(w.computer.installed))).toEqual(['MuxCode Computer Helper.app']);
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
  await expect(page.getByTestId('computer-setup-test')).toBeDisabled();
  await expect(page.getByTestId('computer-setup-finish')).toBeDisabled();
  // Not set up yet: the helper runs, but it doesn't hold Screen Recording.
  expect((await mux<{ settings: { computerSetupDone?: boolean } }>(page, 'app.getInfo')).settings.computerSetupDone).not.toBe(true);
  await shoot(page, w, '05-permissions-waiting');

  await page.getByTestId('computer-open-screen-settings').click();
  await expect.poll(() => computerRequests(w, 'requestPermission').map((r) => r.p), { timeout: 10_000 }).toEqual([{ kind: 'screenRecording' }]);
  // The owner switches the helper on in System Settings: here, the fake's world. Main re-reads the helper's status every second.
  setComputerWorld(w, { tcc: { screenRecording: 'granted', accessibility: 'denied' } });
  await expect(screen).toHaveAttribute('data-state', 'granted', { timeout: 15_000 });
  await expect(screen).toContainText('On');
  await expect(page.getByTestId('computer-perm-accessibility')).not.toHaveAttribute('data-state', 'granted');
  // Only Screen Recording was ever asked for, and only once.
  expect(computerRequests(w, 'requestPermission')).toHaveLength(1);
  // That is setup done: main recorded it the moment it read the grant — computer control itself stays off until Finish — and audited it.
  await expect.poll(async () => {
    const settings = (await mux<{ settings: { computerControl?: boolean; computerSetupDone?: boolean } }>(page, 'app.getInfo')).settings;
    return [settings.computerSetupDone, settings.computerControl === true];
  }, { timeout: 10_000 }).toEqual([true, false]);
  expect((await mux<{ setupDone: boolean }>(page, 'computer.getState')).setupDone).toBe(true);
  const log = await mux<{ outcome: string; detail: string }[]>(page, 'computer.auditLog', 20);
  expect(log.some((e) => e.outcome === 'done' && e.detail === 'set up: the helper holds Screen Recording')).toBe(true);
  await expect(page.getByTestId('computer-setup-done-note')).toContainText('a test screenshot is optional');
  await expect(page.getByTestId('computer-setup-finish')).toBeEnabled();
  await shoot(page, w, '06-permissions-granted');
  // The test screenshot is optional, still offered.
  await page.getByTestId('computer-setup-test').click();
  await expect(setup).toHaveAttribute('data-step', '3');
});

test('step 3 (optional): a test screenshot of exactly one app, then Finish turns computer control on', async () => {
  const { page } = s;
  const shot = page.getByRole('img', { name: /^Test screenshot of .+, \d+ × \d+ pixels$/ });
  await expect(shot).toHaveAttribute('src', /^data:image\/png;base64,/, { timeout: 15_000 });
  const capture = computerRequests(w, 'screenshot').at(-1)!;
  expect(capture.p).toMatchObject({ crop: 'apps', format: 'png', background: 'clear' });
  expect(capture.p.apps).toHaveLength(1);   // one app, named by bundle id AND signer
  await expect(page.getByTestId('computer-setup')).toContainText(/Only .+ window/);
  await expect(page.getByTestId('computer-setup')).toContainText(/Scaled to \d+ × \d+/);
  await shoot(page, w, '07-test-screenshot');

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
  await expect(page.getByTestId('computer-helper-path')).toHaveText(WHERE);
  await expect(page.getByTestId('computer-helper-location')).toHaveAttribute('data-install', 'current');
  await shoot(page, w, '08-settings-on');
});

test('Settings › Remove the helper: quit, its own permissions cleared, to the Trash, and computer control off', async () => {
  const { page, app } = s;
  await page.getByTestId('computer-remove-helper').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Remove MuxCode Computer Helper?');
  await expect(dialog).toContainText(`moves ${WHERE} to the Trash`);
  await shoot(page, w, '09-remove-confirm');
  await page.getByTestId('computer-remove-helper-confirm').click();

  await expect(page.getByTestId('computer-helper-removed')).toContainText('select MuxCode Computer Helper, then click −', { timeout: 15_000 });
  await expect(page.getByTestId('computer-helper-location')).toHaveAttribute('data-install', 'missing');
  expect(existsSync(w.computer.installed)).toBe(false);
  // The Trash (stubbed: it deletes inside the world) got exactly the helper.
  const trashed = await app.evaluate(() => (globalThis as unknown as { __e2e: { trashed: string[] } }).__e2e.trashed);
  expect(trashed).toEqual([w.computer.installed]);
  // The helper was told to quit, and tccutil was asked — recorded, never run — for the helper's own id only, every service.
  expect(computerRequests(w, 'quit').length).toBeGreaterThanOrEqual(1);
  expect(computerEvents(w, 'tccutil').map((e) => e.args)).toEqual([['reset', 'All', 'app.muxcode.computer']]);
  // Computer control is off and not set up, in main and on screen.
  await expect.poll(async () => {
    const settings = (await mux<{ settings: { computerControl?: boolean; computerSetupDone?: boolean } }>(page, 'app.getInfo')).settings;
    return [settings.computerControl, settings.computerSetupDone];
  }, { timeout: 10_000 }).toEqual([false, false]);
  await expect(page.getByTestId('computer-master-switch').getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('computer-setup-button')).toHaveText('Set up…');
  await shoot(page, w, '10-removed');
});
