// Journey 15: the owner pairs a phone (docs/REMOTE.md §4, ARCHITECTURE §4c/§5.20, DESIGN §6.15) — phase 3's "done when", end to end
// against the built app and a real listening socket.
//
// The device is `apps/desktop/tools/remote-probe.ts`, the headless phone, run as a child process exactly as the owner would run it
// (`npm run probe -w apps/desktop -- pair "<url>"`). It is not a stand-in: it is the same client the mobile app's contract is written
// against, and it drives the same handshake, so what this journey proves is that the Mac's UI and a real device agree.
//
// The shape of the thing being tested is unusual and worth stating:
//   - **The six digits exist on the phone only.** The Mac renders a *field*, never the digits, because a Mac that could show them
//     would turn this into compare-and-tap (§4.2). So the comparison here is: the digits the probe printed are typed at the Mac, and
//     the device appears. The test also asserts the digits are nowhere in the Mac's own state or dialog.
//   - **The QR is the only place the invite appears in the UI**, so the URL is read off the component that draws it (see
//     `pairingUrlFromQr`) rather than by decoding an image — a second QR implementation would be a second thing to be wrong.
//   - **The waits are real.** Nothing here fakes a clock: the app's 90-second pairing window is the system clock's 90 seconds, which
//     is why the last test is slow and says so. The fast version of the same rules, on an injected clock, is
//     tests/integration/remote/pairing.test.ts.
//
// **It binds a real listening socket**, which is the point — but on a Mac whose firewall blocks incoming connections it may raise the
// system's "accept incoming connections?" prompt for Electron the first time it runs. The switch is turned off at the end, and the app
// unbinds on quit either way.
import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  ROOT, accountsByAlias, addProjectViaApi, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux, scrubbedEnv,
  setupAccountsViaApi, shoot, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

/** The subset of `RemoteState` this journey reads (the e2e tsconfig cannot import `@shared/models`). */
interface RemoteStateLite {
  enabled: boolean;
  host: string;
  port: number;
  phase: 'off' | 'starting' | 'listening' | 'error';
  devices: { id: string; name: string; connected: boolean; caps: Record<string, boolean>; capsUntil?: number }[];
  lastError?: string;
  pairing?: { attemptId: string; expiresAt: number };
}
interface ActivityLite { kind: string; text: string }

/** What the probe prints when it has finished the pairing handshake: the digits the owner types at the Mac. */
const DIGITS = /Type these six digits on your Mac:\s+(\d{3}) (\d{3})/;
/** The device name the probe introduces itself with (`ProbeDevice` defaults), and what the Mac therefore calls it. */
const PHONE = 'Remote probe';
const CAP_TTL_HOURS = 8;

let w: World;
let s: Launched;
let conversationId: string;
/** The phone this journey pairs, kept connected until it is revoked. */
let pairedPhone!: Phone;
const phones: Phone[] = [];

test.beforeAll(async () => {
  w = await createWorld('remote-pairing');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  // A project with one session, because a phone that syncs and finds nothing to watch disconnects itself — and this journey needs
  // the probe to stay connected until the owner revokes it.
  const accounts = await accountsByAlias(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const conversation = await createSessionViaApi(s.page, project.id, { accountId: accounts['claude']!.id, title: 'Berth planning' });
  conversationId = conversation.id;
  await gotoHash(s.page, '#/settings');
  await expect(s.page.getByTestId('remote-section')).toBeVisible();
});

test.afterAll(async () => {
  for (const phone of phones) phone.stop();
  // Never leave a listener bound behind a failed assertion.
  await mux(s.page, 'remote.setEnabled', false).catch(() => undefined);
  await s?.app.close();
  disposeWorld(w);
});

// ---- the headless phone ---------------------------------------------------------------------------------------------------------

interface Phone {
  child: ChildProcess;
  /** Everything it has written so far, stdout and stderr together. */
  out(): string;
  exited: Promise<number | null>;
  stop(): void;
}

/**
 * Starts `tools/remote-probe.ts` in its own process, the way the owner runs it. Its state file (the phone's own key, and the Mac's
 * pinned one) goes in the world's temp dir, so nothing is written outside it.
 */
function startProbe(name: string, args: string[]): Phone {
  const child = spawn(
    process.execPath,
    ['--import', './tools/ts-aliases.mjs', 'tools/remote-probe.ts', ...args, '--state', path.join(w.root, `probe-${name}.json`)],
    { cwd: ROOT, env: { ...scrubbedEnv(), HOME: w.home }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let buffer = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8');
    stream?.on('data', (chunk: string) => {
      buffer += chunk;
    });
  }
  const phone: Phone = {
    child,
    out: () => buffer,
    exited: new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code))),
    stop: () => {
      if (child.exitCode === null) child.kill('SIGTERM');
    },
  };
  phones.push(phone);
  return phone;
}

/** Waits for a line the probe prints, and returns what it matched. Polled, never slept on. */
async function printed(phone: Phone, re: RegExp, timeout = 30_000): Promise<RegExpExecArray> {
  await expect
    .poll(() => phone.out(), { timeout, message: `the probe never printed ${String(re)}` })
    .toMatch(re);
  return re.exec(phone.out())!;
}

/** The probe's exit code, once it has one. Bounded, so a probe that hangs fails with that sentence rather than the test's timeout. */
async function exited(phone: Phone, timeout = 30_000): Promise<number | null> {
  await expect
    .poll(() => phone.child.exitCode !== null || phone.child.signalCode !== null, { timeout, message: `the probe never exited:\n${phone.out()}` })
    .toBe(true);
  return phone.exited;
}

// ---- the Mac --------------------------------------------------------------------------------------------------------------------

async function remoteState(): Promise<RemoteStateLite> {
  return mux<RemoteStateLite>(s.page, 'remote.getState');
}

/** Waits for main to settle on a phase that is not `starting`. */
async function settled(): Promise<RemoteStateLite> {
  await expect.poll(async () => (await remoteState()).phase, { timeout: 20_000 }).not.toBe('starting');
  return remoteState();
}

/** The remote entries of the activity feed, without the id and timestamp the log stamps on each one. */
async function deviceKinds(): Promise<ActivityLite[]> {
  const feed = await mux<ActivityLite[]>(s.page, 'activity.list');
  return feed.filter((e) => e.kind.startsWith('device_')).map(({ kind, text }) => ({ kind, text }));
}

/**
 * The pairing URL the QR encodes.
 *
 * `qrcode.react` draws the invite as path geometry, so the only readable copy of what a camera would see is the prop the component
 * was rendered with — this reads that prop off React's fiber for the `<svg>`, which is the invite the renderer actually received
 * (`RemotePairingInvite.url`, with the live address of §2.2 applied). If React's internals ever move, this returns '' and the test
 * says so rather than quietly pairing with something else.
 */
async function pairingUrlFromQr(page: Page): Promise<string> {
  const url = await page.evaluate(() => {
    const g = globalThis as unknown as { document: { querySelector(sel: string): Record<string, unknown> | null } };
    const svg = g.document.querySelector('[data-testid="remote-qr"] svg');
    if (!svg) return '';
    type Fiber = { memoizedProps?: { value?: unknown }; return?: Fiber };
    const key = Object.keys(svg).find((k) => k.startsWith('__reactFiber$'));
    let fiber = key ? (svg[key] as Fiber | undefined) : undefined;
    for (let depth = 0; fiber && depth < 12; depth++) {
      const value = fiber.memoizedProps?.value;
      if (typeof value === 'string' && value.startsWith('muxcode://pair')) return value;
      fiber = fiber.return;
    }
    return '';
  });
  expect(url, 'the QR must carry the pairing invite').toMatch(/^muxcode:\/\/pair\?/);
  return url;
}

/** The Pair a device dialog itself. Its buttons live in the dialog's footer, outside `remote-pair-dialog`. */
function pairDialog(page: Page) {
  return page.getByRole('dialog', { name: 'Pair a device' });
}

/** Opens the Pair a device dialog and returns the invite it is showing. */
async function showACode(from: 'button' | 'again'): Promise<{ url: string; attemptId: string }> {
  const { page } = s;
  if (from === 'button') await page.getByTestId('remote-pair').click();
  else await pairDialog(page).getByRole('button', { name: 'Show a new code' }).click();
  await expect(page.getByTestId('remote-pair-dialog')).toBeVisible();
  await expect(page.getByTestId('remote-qr').locator('svg')).toBeVisible();
  const url = await pairingUrlFromQr(page);
  // The copyable fallback and the QR are one string, so the owner can never paste a link the camera would not have read.
  expect((await page.getByTestId('remote-pair-url').textContent())?.trim()).toBe(url);
  const state = await remoteState();
  expect(state.pairing?.attemptId).toBeTruthy();
  return { url, attemptId: state.pairing!.attemptId };
}

// ---- the journey ----------------------------------------------------------------------------------------------------------------

test('the listener goes on, and Pair a device shows a code with the address a phone would use', async () => {
  const { page } = s;
  await expect(page.getByTestId('remote-address')).toContainText('Off. Nothing is listening');
  await expect(page.getByTestId('remote-pair')).toBeDisabled();

  await page.getByTestId('remote-switch').getByRole('switch').click();
  const listening = await settled();
  test.skip(listening.phase !== 'listening', `the listener did not bind on this machine: ${listening.lastError ?? listening.phase}`);
  await expect(page.getByTestId('remote-address')).toContainText(`Listening on ${listening.host}:${listening.port}`);
  await shoot(page, w, '01-listening');

  const { url } = await showACode('button');
  // The code points at the address the Mac says it is listening on, and carries a key and a psk — never a private key (§4.1).
  const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
  expect(q.get('h')).toBe(listening.host);
  expect(Number(q.get('p'))).toBe(listening.port);
  expect(q.get('s')).toBeTruthy();
  expect(q.get('k')).toBeTruthy();
  const open = await remoteState();
  expect(open.pairing!.expiresAt - Date.now()).toBeLessThanOrEqual(90_000);
  await shoot(page, w, '02-pairing-code');

  // Close it again: §4.1 only allows a window while the owner is standing at the Mac with this dialog open.
  await pairDialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('remote-pair-dialog')).toHaveCount(0);
  await expect.poll(async () => (await remoteState()).pairing).toBeUndefined();
});

test('a device scans the code, and the six digits it shows are the ones that pair it', async () => {
  const { page } = s;
  const { url } = await showACode('button');

  pairedPhone = startProbe('pair', ['pair', url, '--session', conversationId]);
  const [, first, second] = await printed(pairedPhone, DIGITS);
  const digits = `${first}${second}`;

  // Step 2: the Mac says who is asking — the name, the platform and the address it connected from — and asks for six digits.
  const dialog = page.getByTestId('remote-pair-dialog');
  await expect(dialog.getByTestId('remote-sas')).toBeVisible();
  await expect(dialog).toContainText(PHONE);
  await expect(dialog).toContainText('iOS');
  await expect(dialog).toContainText('connected from');
  await shoot(page, w, '03-who-is-asking');

  // §4.2: the digits are the phone's to show. They are not on this screen and not in anything the Mac sent the renderer.
  expect(await dialog.innerText()).not.toContain(digits);
  expect(JSON.stringify(await remoteState())).not.toContain(digits);
  // Nothing is enrolled while the socket is parked, however long the owner takes.
  expect((await remoteState()).devices).toEqual([]);

  await dialog.getByTestId('remote-sas').fill(digits);
  await pairDialog(page).getByTestId('remote-confirm').click();
  await expect(dialog).toHaveCount(0);

  const row = page.getByTestId('remote-device').filter({ hasText: PHONE });
  await expect(row).toBeVisible();
  await expect(row).toContainText('Connected');
  // The other half of the same moment: the phone is let through and gets its `welcome`.
  await printed(pairedPhone, /· welcome from MuxCode /);

  const paired = await remoteState();
  expect(paired.devices).toHaveLength(1);
  expect(paired.devices[0]!.name).toBe(PHONE);
  // Pairing grants reading and prompting, and nothing else (§4.1).
  expect(paired.devices[0]!.caps).toEqual({ write: false, shell: false, bypass: false, rules: false });
  expect(paired.devices[0]!.capsUntil).toBeUndefined();
  expect(paired.pairing).toBeUndefined();

  expect(await deviceKinds()).toEqual([{ kind: 'device_paired', text: `Paired ${PHONE} for remote control` }]);
  await shoot(page, w, '04-paired');
});

test('allowing Terminals arms it with a countdown, and the feed records what was allowed', async () => {
  const { page } = s;
  const row = page.getByTestId('remote-device').filter({ hasText: PHONE });

  await row.getByTestId('remote-cap-shell').getByRole('switch').click();
  // §3.4's gate is this confirmation: it names the device, says what the bit unlocks, and does not pretend the phone's own
  // biometrics are the control.
  const allow = page.getByRole('dialog', { name: `Allow “Terminals” on ${PHONE}?` });
  await expect(allow).toContainText(`It turns itself off ${CAP_TTL_HOURS} hours from now`);
  await expect(allow).toContainText('a shell on this Mac');
  await allow.getByRole('button', { name: 'Allow it' }).click();

  await expect(row.getByTestId('remote-cap-shell').getByRole('switch')).toHaveAttribute('data-state', 'checked');
  await expect(row).toContainText(/Turns off in \d+h/);

  const armed = (await remoteState()).devices[0]!;
  expect(armed.caps).toEqual({ write: false, shell: true, bypass: false, rules: false });
  expect(armed.capsUntil! - Date.now()).toBeGreaterThan((CAP_TTL_HOURS - 1) * 3_600_000);
  expect(armed.capsUntil! - Date.now()).toBeLessThanOrEqual(CAP_TTL_HOURS * 3_600_000);

  expect((await deviceKinds())[0]).toEqual({ kind: 'device_allowed', text: `Allowed “Terminals” on ${PHONE} for ${CAP_TTL_HOURS} hours` });
  await shoot(page, w, '05-terminals-allowed');
});

test('revoking closes the phone’s socket, and the phone is told why', async () => {
  const { page } = s;
  const row = page.getByTestId('remote-device').filter({ hasText: PHONE });

  await row.getByTestId('remote-revoke').click();
  const confirm = page.getByRole('dialog', { name: `Revoke ${PHONE}?` });
  await expect(confirm).toContainText('There is nothing to wait out');
  await confirm.getByRole('button', { name: 'Revoke device' }).click();

  await expect(page.getByTestId('remote-section')).toContainText('No devices yet.');
  expect((await remoteState()).devices).toEqual([]);

  // §4.3: the socket closes now, and with 4403 — the one `bye` a phone must be able to tell apart, because it wipes its store on it.
  await printed(pairedPhone, /the Mac said goodbye: revoked/);
  await printed(pairedPhone, /closed\s+4403/);
  expect(await exited(pairedPhone)).toBe(0);

  expect(await deviceKinds()).toEqual([
    { kind: 'device_revoked', text: `Revoked remote access for ${PHONE}` },
    { kind: 'device_allowed', text: `Allowed “Terminals” on ${PHONE} for ${CAP_TTL_HOURS} hours` },
    { kind: 'device_paired', text: `Paired ${PHONE} for remote control` },
  ]);

  // The whole point of the entries: days later, on the home screen, the owner can still see what that phone was allowed.
  await gotoHash(page, '#/home');
  const rail = page.getByTestId('home-rail');
  await expect(rail).toContainText(`Paired ${PHONE} for remote control`);
  await expect(rail).toContainText(`Allowed “Terminals” on ${PHONE} for ${CAP_TTL_HOURS} hours`);
  await expect(rail).toContainText(`Revoked remote access for ${PHONE}`);
  await shoot(page, w, '06-activity');

  await gotoHash(page, '#/settings');
  await expect(page.getByTestId('remote-section')).toBeVisible();
});

test('digits that do not match end the attempt, and the same code cannot be used twice', async () => {
  const { page } = s;
  const { url } = await showACode('button');

  const phone = startProbe('mismatch', ['pair', url, '--session', conversationId]);
  const [, first, second] = await printed(phone, DIGITS);
  const digits = `${first}${second}`;

  const dialog = page.getByTestId('remote-pair-dialog');
  await expect(dialog.getByTestId('remote-sas')).toBeVisible();
  const wrong = digits === '000000' ? '111111' : '000000';
  await dialog.getByTestId('remote-sas').fill(wrong);
  await pairDialog(page).getByTestId('remote-confirm').click();

  // §4.2's ending: nothing is paired, the code is spent, and the copy says what it means rather than "try again".
  await expect(dialog).toContainText('Those six digits did not match the ones on the device');
  await expect(dialog).toContainText('something else on this network scanned the code');
  expect((await remoteState()).devices).toEqual([]);
  await expect.poll(async () => (await remoteState()).pairing).toBeUndefined();
  await shoot(page, w, '07-digits-did-not-match');

  // The device that scanned is dropped with it, and told nothing.
  expect(await exited(phone)).not.toBe(0);

  // Single use: the same code, scanned again by anything, is no longer a pairing path at all.
  const again = startProbe('reuse', ['pair', url, '--session', conversationId]);
  expect(await exited(again)).not.toBe(0);
  expect(again.out()).not.toMatch(DIGITS);
});

test('a code nobody scans expires, and the dialog says so', async () => {
  // The 90 seconds are the system clock's: nothing in the app can be asked to hurry, and the renderer applies the expiry on its own
  // clock because no event announces it (§4.1). The same rules on an injected clock: tests/integration/remote/pairing.test.ts.
  test.setTimeout(180_000);
  const { page } = s;
  const { url, attemptId } = await showACode('again');
  const dialog = page.getByTestId('remote-pair-dialog');
  await expect(dialog).toContainText(/This code works for [01]:\d\d/);

  // Main lets the window run out on its own; the UI counts it down and ends without being told.
  await expect
    .poll(async () => (await remoteState()).pairing?.attemptId, { timeout: 150_000, intervals: [1_000] })
    .not.toBe(attemptId);
  await expect(dialog).toContainText('That pairing code expired');
  await expect(dialog).toContainText('A code lasts 90 seconds and can be used once');
  await shoot(page, w, '08-code-expired');

  // And it really is gone: a device scanning it now finds no pairing path (§4.1).
  const late = startProbe('expired', ['pair', url, '--session', conversationId]);
  expect(await exited(late)).not.toBe(0);
  expect(late.out()).not.toMatch(DIGITS);

  await pairDialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByTestId('remote-switch').getByRole('switch').click();
  await expect(page.getByTestId('remote-address')).toContainText('Off. Nothing is listening');
});
