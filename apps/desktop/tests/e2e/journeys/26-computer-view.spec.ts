// Journey 26: Claude looks at an app on the Mac (ARCHITECTURE §5.21, plan §8.3), view only, with the fake helper and hidden overlays.
// Turning computer control on for a running session restarts it with its note; the fake CLI's `computer` scenario asks for Preview: MuxCode's
// own card (Claude asked See), Allow viewing, the screenshot rows, the chip going waiting → viewing → idle, the overlay window's DOM in the
// viewing state with the window's outline, its window options (content-protected, unfocusable, on every Space), the helper's Esc watch on
// only while Claude looks. A never-listed app is refused with no card. A second session on the OTHER account in bypass mode is granted with
// no card, and both sessions look at once (viewing holds no lock). Stop from the chip ends the turn, takes the grants back and is audited;
// Settings shows the test helper and the log.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, computerRequests, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mainDisplayOverlayPage, mux, overlayPageWith,
  sendMessage, setComputerWorld, setupAccountsViaApi, shoot, waitIdle, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let sessionA: ConversationLite;
let projectId = '';

const CALLS = {
  'Look at the report': [
    { tool: 'list_apps' },
    { tool: 'request_access', args: { app: 'com.apple.Preview', level: 'see', reason: 'To read the chart in the report you have open.' } },
    { tool: 'screenshot', args: { app: 'com.apple.Preview' } },
    { tool: 'wait', args: { seconds: 4 } },
  ],
  'Get the password': [{ tool: 'request_access', args: { app: 'com.1password.1password', level: 'see', reason: 'To copy the harbour portal password.' } }],
  'Keep looking': [{ tool: 'screenshot', args: {} }, { tool: 'wait', args: { seconds: 8 } }],
  '*': [],
};

interface LiveComputer { phase: string; grants: { app: { bundleId: string }; level: string; by: string }[]; holdsLock: boolean; connected: boolean }
const liveComputer = async (page: Page, id: string) =>
  (await mux<{ live: { computer?: LiveComputer } }>(page, 'conversations.open', id, { limit: 1 })).live.computer;

test.beforeAll(async () => {
  w = await createWorld('computer-view');
  setComputerWorld(w, {
    tcc: { screenRecording: 'granted', accessibility: 'denied' },
    apps: [
      { bundleId: 'com.apple.Preview', name: 'Preview', teamId: null, pid: 4102, category: null, signed: true, platform: true, active: true },
      { bundleId: 'com.apple.Notes', name: 'Notes', teamId: null, pid: 4103, category: null, signed: true, platform: true },
      { bundleId: 'com.1password.1password', name: '1Password', teamId: 'ABCDE12345', pid: 4104, category: null, signed: true, platform: false },
    ],
    windows: [
      { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 }, displayId: 1, title: 'Report.pdf' },
      { id: 202, bundleId: 'com.apple.Notes', frame: { x: 700, y: 200, w: 600, h: 500 }, displayId: 1, title: 'Groceries' },
    ],
  });
  s = await launch(w, { FAKE_CLAUDE_COMPUTER_CALLS: JSON.stringify(CALLS) });
  // Set up already (journey 25 covers the setup): stored before the harness reloads the page, so the renderer reads them.
  await mux(s.page, 'app.updateSettings', { computerControl: true, computerSetupDone: true, allowBypassPermissions: true, bypassConfirmed: true });
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  projectId = project.id;
  const accounts = await accountsByAlias(s.page);
  w.fx.setScenario(w.defaultProfile, 'computer');
  w.fx.setScenario(w.workProfile, 'computer');
  sessionA = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Harbor report' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('turning computer control on for a running session restarts it with its note', async () => {
  const { page } = s;
  await sendMessage(page, 'Hello');
  await waitIdle(page, 30_000);
  const chip = page.getByTestId('computer-chip');
  await expect(chip).toHaveAttribute('data-phase', 'off');
  await chip.click();
  await page.getByTestId('computer-session-switch').getByRole('switch').click();
  await expect(page.getByText('Restarting session to connect computer control')).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press('Escape');
  await expect(chip).toHaveAttribute('data-phase', 'idle', { timeout: 20_000 });
  await expect.poll(async () => (await liveComputer(page, sessionA.id))?.connected, { timeout: 20_000 }).toBe(true);
});

test('the card asks in MuxCode\'s own words; Allow viewing; the overlay and the chip while Claude looks; nothing after', async () => {
  const { page, app } = s;
  await sendMessage(page, 'Look at the report');
  const card = page.getByTestId('permission-prompt');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText('Let Claude see Preview?');
  await expect(page.getByTestId('computer-card-reason')).toHaveText('To read the chart in the report you have open.');
  await expect(page.getByTestId('computer-row-see').getByTestId('computer-card-asked')).toBeVisible();
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'waiting');
  await shoot(page, w, '01-card');
  await page.getByTestId('computer-card-allow').click();

  // While the turn waits, Claude is viewing: the chip, the overlay window's page, the helper's Esc watch.
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'viewing', { timeout: 15_000 });
  // The outline is drawn only by the overlay window of the display Preview's window is on (its frame is at 120,90: the main display).
  const overlay = await mainDisplayOverlayPage(app);
  const root = overlay.getByTestId('overlay-root');
  await expect(root).toHaveAttribute('data-phase', 'viewing');
  await expect(overlay.getByTestId('overlay-outline')).toHaveCount(1);
  await expect(overlay.getByTestId('overlay-outline').first()).toHaveAttribute('data-level', 'see');
  // The pill is drawn by its display's window only: the latest picture's display, else the main display (§5.21 `stopPillRect`).
  await expect((await overlayPageWith(app, 'overlay-stop-bar')).getByTestId('overlay-stop-bar')).toBeVisible();
  await expect.poll(() => computerRequests(w, 'keyWatch').map((r) => r.p.escape)).toContain(true);
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .filter((win) => win.webContents.getURL().endsWith('/overlay.html'))
    .map((win) => ({ protected: win.isContentProtected(), focusable: win.isFocusable(), visible: win.isVisible(), onTop: win.isAlwaysOnTop(), spaces: win.isVisibleOnAllWorkspaces() })));
  expect(windows.length).toBeGreaterThanOrEqual(1);
  for (const win of windows) expect(win).toEqual({ protected: true, focusable: false, visible: false, onTop: true, spaces: true });
  // The overlays have a session of their own, so the main window's UI scale never zooms them (the re-review: Chromium keeps page zoom
  // per host within a session, and in dev the overlay page shares the main window's host).
  await mux(page, 'app.updateSettings', { uiScale: 1.2 });
  const zooms = await app.evaluate(({ BrowserWindow, session }) => BrowserWindow.getAllWindows()
    .filter((win) => /\/(overlay|index)\.html/.test(win.webContents.getURL()))
    .map((win) => ({ overlay: win.webContents.getURL().includes('/overlay.html'), own: win.webContents.session !== session.defaultSession, zoom: win.webContents.getZoomFactor() })));
  await mux(page, 'app.updateSettings', { uiScale: 1 });
  expect(zooms.filter((z) => z.overlay).length).toBe(windows.length);
  expect(zooms.filter((z) => !z.overlay)).toEqual([{ overlay: false, own: false, zoom: 1.2 }]);
  for (const z of zooms.filter((x) => x.overlay)) expect(z).toEqual({ overlay: true, own: true, zoom: 1 });
  await shoot(page, w, '02-viewing');

  await waitIdle(page, 30_000);
  const shot = page.locator('[data-tool="mcp__muxcode-computer__screenshot"]');
  await expect(shot).toHaveAttribute('data-status', 'done');
  await expect(shot).toContainText('Preview · screenshot');
  await expect(page.locator('[data-tool="mcp__muxcode-computer__request_access"]')).toContainText('access Preview · see');
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'idle', { timeout: 15_000 });
  await expect(root).toHaveAttribute('data-phase', 'off', { timeout: 15_000 });
  await expect.poll(() => computerRequests(w, 'keyWatch').map((r) => r.p.escape).at(-1)).toBe(false);
  const live = await liveComputer(page, sessionA.id);
  expect(live).toMatchObject({ phase: 'idle', holdsLock: false, grants: [{ app: { bundleId: 'com.apple.Preview' }, level: 'see', by: 'owner' }] });
  expect(computerRequests(w, 'screenshot').at(-1)!.p).toMatchObject({ apps: [{ bundleId: 'com.apple.Preview', teamId: null, platform: true }] });
  await shoot(page, w, '03-after');
});

test('a never-listed app is refused, and no card is shown for it', async () => {
  const { page } = s;
  const shotsBefore = computerRequests(w, 'screenshot').length;
  await sendMessage(page, 'Get the password');
  await waitIdle(page, 30_000);
  await expect(page.getByTestId('permission-prompt')).toHaveCount(0);
  const opened = await mux<{ items: { kind: string; name?: string; result?: { text?: string } }[] }>(page, 'conversations.open', sessionA.id);
  const refused = opened.items.filter((i) => i.kind === 'tool_use' && i.name === 'mcp__muxcode-computer__request_access').at(-1);
  expect(refused?.result?.text).toBe("1Password is never available to Claude (password manager or keychain). Don't try to work around this; ask the user to do this part.");
  expect(computerRequests(w, 'screenshot')).toHaveLength(shotsBefore);
});

test('another account\'s session in bypass mode is granted with no card, and two sessions look at once (no lock)', async () => {
  const { page } = s;
  const accounts = await accountsByAlias(page);
  const work = accounts['claude-work'] ?? Object.values(accounts).find((a) => a.configDir !== null)!;
  const sessionB = await mux<ConversationLite>(page, 'conversations.create', projectId, { accountId: work.id, permissionMode: 'bypassPermissions', title: 'Tempo check' });
  await mux(page, 'conversations.setComputer', sessionB.id, true);
  await mux(page, 'conversations.send', sessionB.id, 'Look at the report');
  await expect.poll(async () => (await liveComputer(page, sessionB.id))?.grants.map((g) => g.by), { timeout: 30_000 }).toEqual(['bypass']);
  await expect(page.getByTestId('permission-prompt')).toHaveCount(0);

  // Both look at once: each takes a screenshot of what it may see and waits.
  await mux(page, 'conversations.send', sessionA.id, 'Keep looking');
  await expect.poll(async () => (await liveComputer(page, sessionB.id))?.phase, { timeout: 30_000 }).toBe('idle');
  await mux(page, 'conversations.send', sessionB.id, 'Keep looking');
  await expect.poll(async () => [(await liveComputer(page, sessionA.id))?.phase, (await liveComputer(page, sessionB.id))?.phase], { timeout: 30_000 })
    .toEqual(['viewing', 'viewing']);
  expect((await mux<{ lock?: unknown }>(page, 'computer.getState')).lock).toBeUndefined();
  await mux(page, 'computer.stop', sessionB.id);
});

test('Stop from the chip ends the turn, takes the grants back and is audited; Settings shows the test helper and the log', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${sessionA.id}/chat`);
  await expect.poll(async () => (await liveComputer(page, sessionA.id))?.phase, { timeout: 30_000 }).not.toBe('viewing');
  await waitIdle(page, 30_000);
  await sendMessage(page, 'Keep looking');
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'viewing', { timeout: 15_000 });
  const helperStops = computerRequests(w, 'stop').length;
  await page.getByTestId('computer-chip-stop').click();
  await waitIdle(page, 30_000);
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'idle');
  await expect.poll(async () => (await liveComputer(page, sessionA.id))?.grants.length, { timeout: 10_000 }).toBe(0);
  const log = await mux<{ outcome: string; detail: string; conversationId?: string }[]>(page, 'computer.auditLog', 100);
  expect(log.some((e) => e.outcome === 'stopped' && e.detail === 'stopped by chip' && e.conversationId === sessionA.id)).toBe(true);
  // A viewing session has nothing at the helper: its Stop sends no helper-wide `stop`, which would cut short another session's action
  // (the review's finding 11); main takes back what it has itself.
  expect(computerRequests(w, 'stop')).toHaveLength(helperStops);
  await shoot(page, w, '04-stopped');

  await gotoHash(page, '#/settings/computer-control');
  await expect(page.getByTestId('computer-status-helper')).toContainText('Test helper');
  await expect(page.getByTestId('computer-audit-row').first()).toBeVisible({ timeout: 10_000 });
  await shoot(page, w, '05-settings');
});
