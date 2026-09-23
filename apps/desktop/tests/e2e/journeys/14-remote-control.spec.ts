// Journey 14: Settings › Remote control (docs/REMOTE.md §4, DESIGN §6.15) against the real `RemoteService` — the master switch binds and
// unbinds the listener, the section shows the address the phone would type, and Pair a device opens the QR and its 90-second window.
//
// Two things are deliberately not asserted as fixed values, because both depend on the machine the suite runs on and neither is a bug:
// the **port** (7845 unless something already has it, then an ephemeral one) and whether this Mac has a private address to be reached at
// at all (a machine with no LAN cannot issue a pairing code, and says so instead of drawing one). The test reads `remote.getState()` and
// holds the UI to whatever main reports.
//
// **It binds a real listening socket.** That is the point — this is the first phase where the owner turns the feature on — but on a Mac
// with the application firewall set to block incoming connections it may raise the system's "accept incoming connections?" prompt for
// Electron the first time it runs. The switch is turned off again at the end, and the app unbinds on quit either way.
import { expect, test } from '@playwright/test';
import { createWorld, disposeWorld, gotoHash, launch, mux, setupAccountsViaApi, shoot, type Launched, type World } from '../support/harness';

test.describe.configure({ mode: 'serial' });

interface RemoteStateLite {
  enabled: boolean;
  host: string;
  port: number;
  addresses: string[];
  phase: 'off' | 'starting' | 'listening' | 'error';
  devices: { id: string; name: string }[];
  lastError?: string;
  pairing?: { attemptId: string; expiresAt: number };
}

let w: World;
let s: Launched;

test.beforeAll(async () => {
  w = await createWorld('remote-control');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  await gotoHash(s.page, '#/settings');
});

test.afterAll(async () => {
  // Never leave a listener bound behind a failed assertion.
  await mux(s.page, 'remote.setEnabled', false).catch(() => undefined);
  await s?.app.close();
  disposeWorld(w);
});

/** Waits for main to settle on a phase that is not `starting`. */
async function settled(): Promise<RemoteStateLite> {
  let state = await mux<RemoteStateLite>(s.page, 'remote.getState');
  for (let i = 0; i < 40 && state.phase === 'starting'; i++) {
    await s.page.waitForTimeout(100);
    state = await mux<RemoteStateLite>(s.page, 'remote.getState');
  }
  return state;
}

test('remote control ships off: nothing is listening and there is nothing to pair with', async () => {
  const { page } = s;
  const section = page.getByTestId('remote-section');
  await expect(section).toContainText('Your phone can control MuxCode over this Wi-Fi network. Nothing leaves your network.');
  await expect(section).toContainText('there is no push notification');
  await expect(page.getByTestId('remote-address')).toContainText('Off. Nothing is listening');
  await expect(page.getByTestId('remote-pair')).toBeDisabled();
  await expect(section).toContainText('No devices yet.');

  const state = await mux<RemoteStateLite>(page, 'remote.getState');
  expect(state.enabled).toBe(false);
  expect(state.phase).toBe('off');
  expect(state.devices).toEqual([]);
  await shoot(page, w, 'remote-off');
});

test('the master switch binds the listener, and the section shows the address a phone would use', async () => {
  const { page } = s;
  await page.getByTestId('remote-switch').getByRole('switch').click();
  const state = await settled();
  expect(state.enabled).toBe(true);

  const address = page.getByTestId('remote-address');
  if (state.phase === 'listening') {
    await expect(address).toContainText(`Listening on ${state.host}:${state.port}`);
    await expect(page.getByTestId('remote-pair')).toBeEnabled();
    expect(state.port).toBeGreaterThan(0);
    await shoot(page, w, 'remote-listening');
  } else {
    // A machine that cannot bind says why rather than spinning (REMOTE.md §9).
    expect(state.phase).toBe('error');
    await expect(address).toContainText(state.lastError ?? 'could not start');
    await expect(address).toContainText('Nothing is listening');
  }
});

test('Pair a device opens a code with a running countdown, and closing it ends the window', async () => {
  const { page } = s;
  const before = await settled();
  test.skip(before.phase !== 'listening', 'the listener did not bind on this machine');

  await page.getByTestId('remote-pair').click();
  const dialog = page.getByTestId('remote-pair-dialog');
  await expect(dialog).toBeVisible();

  if (before.host === '') {
    // No private address: main refuses to issue a code, and the dialog says so instead of drawing an unreachable QR.
    await expect(dialog).toContainText('not on a network a phone could reach it on');
    await page.getByRole('button', { name: 'Close' }).click();
    return;
  }

  await expect(dialog.getByTestId('remote-qr').locator('svg')).toBeVisible();
  // The fallback under the QR is the invite **link**, never a bare address: an address alone cannot pair, and the phone refuses
  // one (REMOTE.md §4.1). It must point at the address this listener says it is on, and carry the key and the psk.
  const link = (await dialog.getByTestId('remote-pair-url').textContent()) ?? '';
  const q = new URLSearchParams(link.slice(link.indexOf('?') + 1));
  expect(link.startsWith('muxcode://pair?')).toBe(true);
  expect(q.get('h')).toBe(before.host);
  expect(Number(q.get('p'))).toBe(before.port);
  expect(q.get('s')).toBeTruthy();
  expect(q.get('k')).toBeTruthy();
  await expect(dialog.getByTestId('remote-copy-link')).toBeVisible();
  await expect(dialog).toContainText("don't pair on a network you don't control");
  // Copying is a second home for the key and the psk, and the note says so rather than leaving the owner to guess.
  await expect(dialog).toContainText('every app on this Mac can read them');
  await expect(dialog).toContainText(/This code works for [01]:\d\d/);
  // The six digits are the phone's to show; this Mac only ever has a field for them, and not before a device has scanned.
  await expect(dialog.getByTestId('remote-sas')).toHaveCount(0);

  const open = await mux<RemoteStateLite>(page, 'remote.getState');
  expect(open.pairing?.attemptId).toBeTruthy();
  expect(open.pairing!.expiresAt - Date.now()).toBeLessThanOrEqual(90_000);

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  // REMOTE.md §4.1: a pairing window exists only while the owner is at the Mac with the dialog open.
  await expect.poll(async () => (await mux<RemoteStateLite>(page, 'remote.getState')).pairing).toBeUndefined();
});

test('turning it off unbinds the socket', async () => {
  const { page } = s;
  await page.getByTestId('remote-switch').getByRole('switch').click();
  await expect(page.getByTestId('remote-address')).toContainText('Off. Nothing is listening');
  const state = await mux<RemoteStateLite>(page, 'remote.getState');
  expect(state.enabled).toBe(false);
  expect(state.phase).toBe('off');
  expect(state.host).toBe('');
  await expect(page.getByTestId('remote-pair')).toBeDisabled();
});
