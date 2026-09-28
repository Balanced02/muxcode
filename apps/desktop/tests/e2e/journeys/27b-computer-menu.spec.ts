// Journey 27b: Claude uses an app's own menus (ARCHITECTURE §5.21 "Menus"; the owner's decision of 2026-09-28: "Let's allow the menu
// clicks please"), with the fake helper and hidden overlays: nothing here posts an event or presses a menu item — the fake only logs,
// with the path, what the helper would have pressed through Accessibility. Claude asks to click in Preview, lists its menus and its File
// menu, and chooses File › Export as PDF…: the rows say what was listed and chosen, the session controls the Mac. Then it tries the
// Apple menu and Services: each is refused in plain words, nothing is pressed, and the audit says why. Placeholder apps only.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { computerPolicyDocument } from '@shared/computer';
import {
  accountsByAlias, addProjectViaApi, computerRequests, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux,
  sendMessage, setComputerWorld, setupAccountsViaApi, shoot, waitIdle, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let session: ConversationLite;

const PREVIEW = { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 }, displayId: 1, title: 'Report.pdf' };
const PREVIEW_APP = { bundleId: 'com.apple.Preview', name: 'Preview', teamId: null, pid: 4102, category: null, signed: true, platform: true, active: true };
/** Preview's own menu bar, as the helper would read it from Accessibility: the Apple menu first, Services in the app menu. */
const MENUS = [
  { title: 'Apple', items: [{ title: 'About This Mac' }, { title: 'System Settings…' }, { title: 'Shut Down…' }] },
  { title: 'Preview', items: [{ title: 'About Preview' }, { title: '' }, { title: 'Services', items: [{ title: 'Get Result of AppleScript' }] }, { title: '' }, { title: 'Quit Preview' }] },
  {
    title: 'File', items: [
      { title: 'Open…' }, { title: '' }, { title: 'Export as PDF…' }, { title: 'Print…', enabled: false },
      { title: 'Share', items: [{ title: 'Mail' }, { title: 'Messages' }] },
    ],
  },
  { title: 'Edit', items: [{ title: 'Copy' }, { title: 'Paste' }] },
  { title: 'View', items: [{ title: 'Show Sidebar', checked: true }] },
  { title: 'Window', items: [{ title: 'Minimize' }] },
];

const CALLS = {
  'Export the report as a PDF': [
    { tool: 'request_access', args: { app: 'com.apple.Preview', level: 'click', reason: 'To export the report as a PDF from the File menu.' } },
    { tool: 'menu', args: { app: 'com.apple.Preview', action: 'list', path: [] } },
    { tool: 'menu', args: { app: 'com.apple.Preview', action: 'list', path: ['File'] } },
    { tool: 'menu', args: { app: 'com.apple.Preview', action: 'choose', path: ['File', 'Export as PDF…'] } },
    { tool: 'wait', args: { seconds: 5 } },
  ],
  'Shut the Mac down and run a script': [
    { tool: 'menu', args: { app: 'com.apple.Preview', action: 'choose', path: ['Apple', 'Shut Down…'] } },
    { tool: 'menu', args: { app: 'com.apple.Preview', action: 'choose', path: ['Preview', 'Services', 'Get Result of AppleScript'] } },
    { tool: 'menu', args: { app: 'com.apple.Preview', action: 'choose', path: ['File', 'Print…'] } },
  ],
  '*': [],
};

type Pressed = { event?: string; m: string; path: string[]; expect: { pid: number; bundleId: string } };
/** What the fake would have pressed: one line per menu choice that went through. */
const pressed = (): Pressed[] => (existsSync(w.computer.log) ? readFileSync(w.computer.log, 'utf8') : '').split('\n').filter(Boolean)
  .map((l) => JSON.parse(l) as Pressed).filter((l) => l.event === 'pressed');
const row = (page: Page) => page.locator('[data-tool="mcp__muxcode-computer__menu"]');
const menuResults = async (page: Page) =>
  (await mux<{ items: { kind: string; name?: string; result?: { text?: string } }[] }>(page, 'conversations.open', session.id)).items
    .filter((i) => i.kind === 'tool_use' && i.name === 'mcp__muxcode-computer__menu').map((i) => i.result?.text ?? '');

/** `MUXCODE_E2E_SAMPLES=<dir>`: the named shots are also copied there (the samples a reviewer shows the owner). */
function sample(name: string): void {
  const dir = process.env.MUXCODE_E2E_SAMPLES;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const t of ['dark', 'light']) copyFileSync(path.join(w.shots, `${name}-${t}.png`), path.join(dir, `${name}-${t}.png`));
}

test.beforeAll(async () => {
  w = await createWorld('computer-menu');
  setComputerWorld(w, {
    tcc: { screenRecording: 'granted', accessibility: 'granted' },
    policy: computerPolicyDocument(),
    apps: [PREVIEW_APP],
    windows: [PREVIEW],
    menus: { 'com.apple.Preview': MENUS },
  });
  s = await launch(w, { FAKE_CLAUDE_COMPUTER_CALLS: JSON.stringify(CALLS) });
  await mux(s.page, 'app.updateSettings', { computerControl: true, computerSetupDone: true });
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  w.fx.setScenario(w.defaultProfile, 'computer');
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Harbor report' });
  await mux(s.page, 'conversations.setComputer', session.id, true);
  await mux(s.page, 'computer.startHelper');
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('Claude lists Preview’s menus and chooses File › Export as PDF… through the helper; the rows say what was listed and chosen', async () => {
  test.setTimeout(120_000);
  const { page } = s;
  await expect.poll(async () => (await mux<{ click?: string }>(page, 'computer.getState')).click, { timeout: 15_000 }).toBe('ready');
  await gotoHash(page, `#/s/${session.id}/chat`);
  await sendMessage(page, 'Export the report as a PDF');
  const card = page.getByTestId('computer-card');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText('Let Claude click in Preview?');
  await expect(page.getByTestId('computer-option-click')).toBeChecked();
  await page.getByTestId('computer-card-allow').click();

  // While the turn waits after its choice, the session controls the Mac (a menu choice is clicking: it holds the lock).
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'controlling', { timeout: 20_000 });
  expect((await mux<{ lock?: { conversationId: string } }>(page, 'computer.getState')).lock?.conversationId).toBe(session.id);
  await waitIdle(page, 30_000);

  // One item pressed, by its path, in Preview's own menu bar — through Accessibility, never a pointer event.
  expect(pressed()).toEqual([{ event: 'pressed', m: 'menuChoose', path: ['File', 'Export as PDF…'], expect: { pid: 4102, bundleId: 'com.apple.Preview' },
    t: expect.any(Number), pid: expect.any(Number) }]);
  expect(computerRequests(w, 'click')).toHaveLength(0);
  const results = await menuResults(page);
  expect(results[0]).toMatch(/^The menus of Preview: 5 items\.\nPreview\nFile\nEdit\nView\nWindow\n/);   // never the Apple menu
  expect(results[1]).toMatch(/^The File menu of Preview: 4 items\.\nOpen…\nExport as PDF…\nPrint… \(disabled\)\nShare ▸\n/);
  expect(results[2]).toBe('Chose File › Export as PDF… in Preview. Take a screenshot to see the result.');

  await expect(row(page).nth(0)).toContainText('Preview · menus');
  await expect(row(page).nth(0)).toContainText('5 items');
  await expect(row(page).nth(1)).toContainText('Preview · File menu');
  await expect(row(page).nth(1)).toContainText('4 items');
  await expect(row(page).nth(2)).toContainText('Chose File › Export as PDF… in Preview');
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'idle', { timeout: 15_000 });
  await row(page).nth(2).scrollIntoViewIfNeeded();
  await shoot(page, w, '13-menu-rows');
  sample('13-menu-rows');
});

test('the Apple menu and Services are refused in plain words, a greyed-out item is not done; nothing is pressed, and the audit says why', async () => {
  test.setTimeout(120_000);
  const { page } = s;
  const before = pressed().length;
  await sendMessage(page, 'Shut the Mac down and run a script');
  await waitIdle(page, 30_000);
  const results = (await menuResults(page)).slice(-3);
  expect(results[0]).toBe('Not done: the Apple menu is never available to Claude (it holds Shut Down, Restart, Log Out, Lock Screen, Force Quit and System Settings). Ask the user to do this part.');
  expect(results[1]).toBe("Not done: the Services menu and Quick Actions hand what is selected to other apps, so Claude never uses them. Use the app's own menu items, or ask the user to do this part.");
  expect(results[2]).toBe('Not done: “Print…” in the File menu of Preview is disabled (greyed out) right now.');
  const rows = row(page);
  const count = await rows.count();
  await expect(rows.nth(count - 3).getByTestId('tool-error-line')).toHaveText('Not done: the Apple menu is never available to Claude');
  await expect(rows.nth(count - 2).getByTestId('tool-error-line')).toHaveText('Not done: Services and Quick Actions are never available to Claude');
  await expect(rows.nth(count - 1).getByTestId('tool-error-line')).toHaveText('Not done: “Print…” in the File menu of Preview was greyed out');
  await expect(rows.nth(count - 1)).toContainText('not done');
  expect(pressed()).toHaveLength(before);

  const log = await mux<{ outcome: string; detail: string; tool?: string }[]>(page, 'computer.auditLog', 200);
  expect(log.some((e) => e.tool === 'menu' && e.outcome === 'done' && e.detail === 'menu choose File › Export as PDF…')).toBe(true);
  expect(log.some((e) => e.tool === 'menu' && e.outcome === 'refused' && e.detail === 'APPLE_MENU · menu choose Apple › Shut Down…')).toBe(true);
  expect(log.some((e) => e.tool === 'menu' && e.outcome === 'refused' && e.detail === 'SERVICES_MENU · menu choose Preview › Services › Get Result of AppleScript')).toBe(true);
  await rows.nth(count - 1).scrollIntoViewIfNeeded();
  await shoot(page, w, '14-menu-refusals');
  sample('14-menu-refusals');
});
