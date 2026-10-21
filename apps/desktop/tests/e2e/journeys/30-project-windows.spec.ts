// Journey 30: project windows (ARCHITECTURE §5.10, §6.2; DESIGN §6.21) in the running app, on an isolated instance: every window is shown
// inactive (NEVER_ACTIVATE) and `lsappinfo front` is sampled throughout, as journeys 22 and 28 do — the app under test is never the
// frontmost app. Placeholder data only (Harbor and Tempo).
//
//   1. Opened from its group's menu: a window of its own that is MuxCode scoped to Harbor (its group alone in the sidebar, its page, its
//      Move back), with its sessions' drafts and the same shell; the main window keeps Harbor's group and rows with "Own window" on its
//      header, and a row shows the project's card. A session popped out of the project window and closed natively goes back to the
//      project window, never the main window. The project window closed natively gives everything back to the main window — the draft,
//      the same shell — and the main window never comes forward.
//   2. The tear-off, onto the drop zone (the page's own drag events): the group's header dragged onto the zone opens the project in a
//      window of its own; its Move back gives it back with the main window at what it showed.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, allowUnload, closeWindow, composer, createSessionViaApi, createWorld, disposeWorld, git, launch, mux,
  projectWindow, sessionWindow, setupAccountsViaApi, shoot, sidebarRow, watchFront, windowsOpen, type Launched, type World,
} from '../support/harness';

let w: World | undefined;
let s: Launched | undefined;

test.afterAll(async () => {
  if (s) await allowUnload(s.app).catch(() => undefined);
  await s?.app.close();
  disposeWorld(w);
});

/** A second repository beside Harbor, so the scoping shows (ignored by everything but this journey). */
function tempoRepo(world: World): string {
  const repo = path.join(world.home, 'Projects', 'tempo');
  mkdirSync(repo, { recursive: true });
  git(world, repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, 'README.md'), '# Tempo\n\nWeekly planning.\n');
  git(world, repo, ['add', '-A']);
  git(world, repo, ['commit', '-q', '-m', 'Initial commit'], { GIT_AUTHOR_DATE: '2026-09-10T10:00:00Z', GIT_COMMITTER_DATE: '2026-09-10T10:00:00Z' });
  return repo;
}

async function start(journey: string, front: ReturnType<typeof watchFront>): Promise<{ page: Page; harbor: string; tempo: string; claude: string }> {
  disposeWorld(w);
  w = await createWorld(journey);
  const tempoDir = tempoRepo(w);
  s = await launch(w);
  await front.track(s.app);
  const page = s.page;
  page.on('dialog', () => undefined);
  await setupAccountsViaApi(page);
  const harbor = await addProjectViaApi(page, w.repo);
  const tempo = await addProjectViaApi(page, tempoDir);
  const accounts = await accountsByAlias(page);
  return { page, harbor: harbor.id, tempo: tempo.id, claude: accounts.claude!.id };
}

async function finish(front: ReturnType<typeof watchFront>, what: string): Promise<void> {
  await s!.app.close();
  s = undefined;
  const seen = await front.stop();
  console.log(`[e2e] frontmost apps while ${what}: ${seen.fronts.length} (${seen.samples} samples)`);
  expect(seen.samples).toBeGreaterThan(10);
  expect(seen.appInFront, 'samples in which the app under test was the frontmost app').toBe(0);
}

const shown = (key: string) => ({ key, visible: true, focused: false, edited: false });

async function screenText(dock: Locator): Promise<string> {
  return dock.locator('.xterm-rows').evaluate((el) => {
    const rows = Array.from((el as unknown as { children: ArrayLike<{ textContent: string | null }> }).children);
    return rows.map((r) => r.textContent ?? '').join('').replace(/\s+/g, '');
  });
}

async function shellPid(page: Page, dock: Locator, tag: string): Promise<number> {
  await dock.getByTestId('terminal-host').click();
  await page.keyboard.type(`echo ${tag}-$((6*7)) shell=$$`);
  await page.keyboard.press('Enter');
  const re = new RegExp(`${tag}-42shell=(\\d+)`);
  await expect.poll(async () => re.exec(await screenText(dock))?.[1] ?? '', { timeout: 15_000 }).toMatch(/^\d+$/);
  return Number(re.exec(await screenText(dock))![1]);
}

const group = (page: Page, projectId: string): Locator => page.locator(`[data-project-group="${projectId}"]`);
const groupHeader = (page: Page, projectId: string): Locator => group(page, projectId).locator('[data-sidebar-item="group"]');

test('opened from its group\'s menu: MuxCode scoped to the project, its sessions with it; a session out of it goes back to it; a close gives it all back', async () => {
  test.setTimeout(240_000);
  const front = watchFront(100);
  const { page, harbor, tempo, claude } = await start('project-windows', front);
  const app = s!.app;
  const tides = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Tide tables' });
  const berths = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Fix flaky login test' });
  await createSessionViaApi(page, tempo, { accountId: claude, title: 'Weekly repeat rules' });

  // The main window holds Harbor's session: its dock's shell (and its pid) and a draft.
  await sidebarRow(page, 'Fix flaky login test').click();
  const dock = page.getByTestId('terminal-dock');
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('harbor%');
  const pid = await shellPid(page, dock, 'harbor-marker');
  await composer(page).fill('Check the berth list first');

  // 1. Right-click Harbor's header › Open in New Window (the first item, with its line).
  const menuItem = page.getByRole('menuitem', { name: /^Open in New Window/ });
  await groupHeader(page, harbor).click({ button: 'right' });
  await expect(menuItem).toContainText('Its sessions go with it: chats, files, terminals and browsers');
  await shoot(page, w!, '01-group-menu', { ready: async () => {
    if (await menuItem.count() === 0) await groupHeader(page, harbor).click({ button: 'right' });
    await expect(menuItem).toBeVisible();
  } });
  if (await menuItem.count() === 0) await groupHeader(page, harbor).click({ button: 'right' });
  await menuItem.click();

  const pw = await projectWindow(app, harbor);
  await expect(pw.getByTestId('project-window-move-back')).toBeVisible({ timeout: 20_000 });
  expect(pw.url()).toContain(`project=${harbor}`);
  await expect(pw).toHaveTitle('harbor');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main'), shown(`project:${harbor}`)]);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [], handover: [], projects: [harbor] });
  // MuxCode scoped to Harbor: its group alone, no Add project; on the session it was on, with its draft and the same shell.
  await expect(group(pw, harbor)).toBeVisible();
  await expect(group(pw, tempo)).toHaveCount(0);
  await expect(pw.locator('[data-sidebar-item="add"]')).toHaveCount(0);
  await expect(composer(pw)).toHaveValue('Check the berth list first');
  const pwDock = pw.getByTestId('terminal-dock');
  await expect.poll(() => screenText(pwDock), { timeout: 20_000 }).toContain(`harbor-marker-42shell=${pid}`);
  expect(await shellPid(pw, pwDock, 'out')).toBe(pid);
  await pw.getByTestId('desktop-tip').getByRole('button', { name: 'Got it' }).click();
  await shoot(pw, w!, '02-project-window');

  // The main window: Harbor's group stays, with its rows and "Own window" on its header; a row shows the project's card, never the session.
  await expect(group(page, harbor)).toHaveAttribute('data-out', 'true');
  await expect(groupHeader(page, harbor).getByTestId('own-window-badge')).toHaveText('Own window');
  await expect(group(page, tempo)).not.toHaveAttribute('data-out', 'true');
  await sidebarRow(page, 'Tide tables').click();
  const card = page.getByTestId('project-out-placeholder');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-conversation-id', tides.id);
  await expect(card).toContainText('“Tide tables” is in harbor’s window');
  await expect(page.getByTestId('session-view')).toHaveCount(0);
  await shoot(page, w!, '03-main-while-out');
  // Tempo is still the main window's.
  await sidebarRow(page, 'Weekly repeat rules').click();
  await expect(page.getByTestId('session-view')).toBeVisible();

  // 2. A session popped out of the project window (⌘-click its row there), closed natively: back in the project window, never main.
  await sidebarRow(pw, 'Tide tables').click({ modifiers: ['Meta'] });
  const own = await sessionWindow(app, tides.id);
  await expect(own.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await expect(own.getByTestId('session-window-move-back')).toHaveAttribute('aria-label', 'Move back to project window');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main'), shown(tides.id), shown(`project:${harbor}`)]);
  await composer(own).fill('Half a tide note');
  await closeWindow(app, tides.id);
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main'), shown(`project:${harbor}`)]);
  await sidebarRow(pw, 'Tide tables').click();
  await expect(pw).toHaveURL(new RegExp(`#/s/${tides.id}$`));
  await expect(composer(pw)).toHaveValue('Half a tide note');
  await expect(sidebarRow(page, 'Tide tables')).not.toHaveAttribute('data-popped', 'true');

  // 3. The project window closed natively (the red button's path): everything back in the main window — the drafts, the same shell —
  // and the main window never came forward.
  await sidebarRow(pw, 'Fix flaky login test').click();
  await expect(pw).toHaveURL(new RegExp(`#/s/${berths.id}$`));
  await expect(composer(pw)).toHaveValue('Check the berth list first');
  await composer(pw).fill('Check the berth list first, then the tides');
  // A window stashes what it carries at most every 200 ms (the row's click just stashed its route), and a native close loses at most
  // that last fifth of a second (DESIGN §6.20, the same for every kind of window): past it, the close gives everything back.
  await pw.waitForTimeout(400);
  await closeWindow(app, `project:${harbor}`);
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main')]);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [], handover: [], projects: [] });
  await expect(group(page, harbor)).not.toHaveAttribute('data-out', 'true');
  await sidebarRow(page, 'Fix flaky login test').click();
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(composer(page)).toHaveValue('Check the berth list first, then the tides');
  expect(await shellPid(page, page.getByTestId('terminal-dock'), 'back')).toBe(pid);
  await sidebarRow(page, 'Tide tables').click();
  await expect(composer(page)).toHaveValue('Half a tide note');

  await finish(front, 'a project went out and came back');
});

test('the tear-off: a group header dragged onto the drop zone opens the project in its own window; Move back gives it back', async () => {
  test.setTimeout(180_000);
  const front = watchFront(100);
  const { page, harbor, claude } = await start('project-windows-tear-off', front);
  const app = s!.app;
  const berths = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Fix flaky login test' });
  await sidebarRow(page, 'Fix flaky login test').click();
  await expect(page.getByTestId('session-view')).toBeVisible();

  await page.evaluate((id) => {
    const g = globalThis as any;
    const source = g.document.querySelector(`[data-project-group="${id}"] [data-sidebar-item="group"]`);
    const dt = new g.DataTransfer();
    g.__tearOff = { source, dt };
    source.dispatchEvent(new g.DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, harbor);
  const zone = page.getByTestId('tearoff-drop-zone');
  await expect(zone).toBeVisible();
  await expect(zone).toContainText('“harbor” moves with its sessions: their chats, files, terminals and browsers');
  await expect(page.getByTestId('tearoff-hint')).toBeVisible();
  const over = () => page.evaluate(() => {
    const g = globalThis as any;
    const target = g.document.querySelector('[data-testid="tearoff-drop-zone"]');
    for (const type of ['dragenter', 'dragover']) target.dispatchEvent(new g.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: g.__tearOff.dt }));
  });
  await over();
  await expect(zone).toHaveAttribute('data-over', 'true');
  await shoot(page, w!, '04-project-tear-off', { ready: over });
  await page.evaluate(() => {
    const g = globalThis as any;
    const { source, dt } = g.__tearOff;
    g.document.querySelector('[data-testid="tearoff-drop-zone"]').dispatchEvent(new g.DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dt.dropEffect = 'move';
    source.dispatchEvent(new g.DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  });
  await expect(zone).toHaveCount(0);
  const pw = await projectWindow(app, harbor);
  await expect(pw.getByTestId('project-window-move-back')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main'), shown(`project:${harbor}`)]);
  await expect(pw.getByTestId('session-view')).toBeVisible();
  await expect(page.getByTestId('project-out-placeholder')).toBeVisible();

  // Move back: the window closes the guarded way and main comes forward (shown, never focused under NEVER_ACTIVATE) at what it showed.
  await pw.getByTestId('project-window-move-back').click();
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main')]);
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#/s/${berths.id}`));

  await finish(front, 'a project was torn off and moved back');
});
