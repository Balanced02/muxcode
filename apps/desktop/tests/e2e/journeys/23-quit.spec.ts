// Journey 23: a quit always ends, and loses nothing (ARCHITECTURE §5.10). Once every window has closed, Electron and Chromium shut down
// natively, where no JS of ours runs. On a Mac whose every core is busy that shutdown stalled for more than a minute (Chromium waits for
// its background-QoS workers, which get no CPU), long after the windows had gone. The exit watchdog armed on `will-quit` ends the process
// EXIT_GRACE_MS (5 s) later. The stall is made here by blocking the main thread in a `quit` listener, which looks the same from outside:
// no window, no JS, no exit. What was written just before the quit survives the kill: a setting (MuxCode's own store) and a localStorage
// value (Chromium's). A quit that does not stall ends by itself, and no watchdog outlives either. And a quit the owner calls off — unsaved
// edits, "Save your changes before closing?" — arms nothing: the app is still there long after the watchdog's time would have run out.
// Placeholder data only (Harbor).
import { expect, test, type Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux, readJsonMaybe, setupAccountsViaApi,
  type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched | undefined;

test.beforeAll(async () => {
  w = await createWorld('quit');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

type Storage = { localStorage: { getItem(k: string): string | null; setItem(k: string, v: string): void } };

/** Exit watchdogs (exitWatchdog.ts) running for the app with this pid. */
function watchdogsOf(pid: number): string[] {
  return execFileSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n')
    .filter((line) => line.includes(`muxcode-exit-watchdog ${pid} `));
}

/** What is left of the app's process group (Playwright starts the app as its leader): Chromium's helpers, a watchdog. */
function groupOf(pid: number): string[] {
  return execFileSync('ps', ['-ax', '-o', 'pgid=,pid=,comm='], { encoding: 'utf8' }).split('\n')
    .filter((line) => line.trim().split(/\s+/)[0] === String(pid));
}

test('a quit whose Electron shutdown stalls still ends within seconds, and what was written just before survives', async () => {
  test.setTimeout(90_000);
  s ??= await launch(w);
  await mux(s.page, 'app.updateSettings', { theme: 'light' });
  await s.page.evaluate(() => (globalThis as unknown as Storage).localStorage.setItem('muxcode.e2e.quit', 'kept'));

  // After `quit` the main thread never comes back: two minutes, well past this test's own timeout.
  await s.app.evaluate(({ app }) => {
    app.once('quit', () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120_000);
    });
  });
  const stalled = s.app.process();
  const started = Date.now();
  await s.app.close();
  const took = Date.now() - started;
  console.log(`[e2e] a stalled quit ended after ${took} ms (${stalled.signalCode ?? `exit ${stalled.exitCode}`})`);
  expect(stalled.signalCode).toBe('SIGKILL');   // the watchdog's doing
  expect(took).toBeLessThan(20_000);            // EXIT_GRACE_MS after the windows closed, plus the quit sequence
  await expect.poll(() => watchdogsOf(stalled.pid!), { timeout: 2_000 }).toEqual([]);
  await expect.poll(() => groupOf(stalled.pid!), { timeout: 2_000 }).toEqual([]);   // no helper left behind as an orphan

  s = await launch(w);
  await expect(s.page.getByTestId('home-view')).toBeVisible({ timeout: 20_000 });
  expect(readJsonMaybe<{ theme: string }>(path.join(w.userData, 'settings.json'))?.theme).toBe('light');
  await expect(s.page.locator('html[data-theme="light"]')).toHaveCount(1);
  expect(await s.page.evaluate(() => (globalThis as unknown as Storage).localStorage.getItem('muxcode.e2e.quit'))).toBe('kept');

  // Nothing stalls this time: the app exits by itself, and its watchdog goes with it without killing anything.
  const normal = s.app.process();
  await s.app.close();
  s = undefined;
  expect(normal.exitCode).toBe(0);
  expect(normal.signalCode).toBeNull();
  await expect.poll(() => watchdogsOf(normal.pid!), { timeout: 2_000 }).toEqual([]);
  await expect.poll(() => groupOf(normal.pid!), { timeout: 2_000 }).toEqual([]);
});

test('a quit called off by unsaved edits arms no watchdog: the app is still there well after its time would have run out', async () => {
  s ??= await launch(w);
  const { page, app } = s;
  page.on('dialog', () => undefined);   // the refusal is MuxCode's own dialog; Playwright must not answer a browser one
  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  const session = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Berth notes' });
  await gotoHash(page, `#/s/${session.id}/files`);
  const row: Locator = page.locator('[data-testid="files-list"] button[data-row="README.md"]');
  await row.click();
  const lines = page.locator('[data-testid="code-editor"] .view-lines');
  await expect(lines).toContainText('Harbor', { timeout: 20_000 });
  await lines.click();
  await page.keyboard.type('draft ');
  await expect(page.locator('[data-testid="editor-tab"][data-path="README.md"]')).toHaveAttribute('data-dirty', 'true');

  const proc = app.process();
  await app.evaluate(({ app: electronApp }) => electronApp.quit());
  const ask = page.getByRole('dialog', { name: 'Save your changes before closing?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  await new Promise((resolve) => setTimeout(resolve, 7_000));   // EXIT_GRACE_MS and then some (a timer of the test's: the page may be gone)
  expect(proc.signalCode).toBeNull();
  expect(proc.exitCode).toBeNull();
  await expect(ask).toBeVisible();
  expect(watchdogsOf(proc.pid!)).toEqual([]);
  await ask.getByTestId('unsaved-discard').click();   // afterAll quits the app once the window has gone
});
