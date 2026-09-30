// Journey 28: session windows (ARCHITECTURE §5.10, DESIGN §6.20) in the running app. This case is plan P7's: the one-time desktop tip,
// and the edited dot across windows. A session window opened from the row's menu says how to give it a desktop of its own, and so does a
// second one opened with ⌘-click before the owner answered; Got it in one takes it from both, and after a relaunch a session window no
// longer says it. Each window's red button shows only its own unsaved Files edits (BrowserWindow.isDocumentEdited), and a page that
// reloads takes its dot with its edits. Every window is shown inactive (NEVER_ACTIVATE), and the app under test is never the frontmost
// app. Placeholder data only (Harbor).
import { expect, test, type Locator, type Page } from '@playwright/test';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, relaunch, setupAccountsViaApi, sidebarRow,
  watchFront, type Launched, type World,
} from '../support/harness';

let w: World | undefined;
let s: Launched | undefined;

test.afterAll(async () => {
  // A failed step can leave unsaved edits, which would keep a window open: let every page go.
  await s?.app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.on('will-prevent-unload', (e) => e.preventDefault());
  }).catch(() => undefined);
  await s?.app.close();
  disposeWorld(w);
});

test('the desktop tip says itself once, in every session window until Got it; each window\'s edited dot is its own, and a reload takes it', async () => {
  test.setTimeout(180_000);
  const front = watchFront(100);
  w = await createWorld('session-windows');
  s = await launch(w);
  await front.track(s.app);
  let page = s.page;
  page.on('dialog', () => undefined);
  await setupAccountsViaApi(page);   // reloads the renderer
  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  const berths = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Berth window' });
  const tides = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Tide window' });
  const quays = await createSessionViaApi(page, project.id, { accountId: accounts.claude!.id, title: 'Quay edits' });

  /** The session window of `id` (never a page-snapshot or overlay window), once its session is on screen. */
  const windowOf = async (id: string): Promise<Page> => {
    const app = s!.app;
    let p: Page | undefined;
    await expect.poll(() => (p = app.windows().find((x) => x.url().includes(`popout=${id}`))) !== undefined, { timeout: 15_000 }).toBe(true);
    await expect(p!.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
    p!.on('dialog', () => undefined);
    return p!;
  };
  /** Each MuxCode window's edited dot, by what it shows: 'main', or the id of the session it holds. */
  const dots = () => s!.app.evaluate(({ BrowserWindow }) => Object.fromEntries(BrowserWindow.getAllWindows()
    .filter((x) => !x.isDestroyed() && !x.webContents.isDestroyed() && x.webContents.getURL().includes('/index.html'))
    .map((x) => [/[?&]popout=([^&#]+)/.exec(x.webContents.getURL())?.[1] ?? 'main', x.isDocumentEdited()])));
  const tip = (p: Page): Locator => p.getByTestId('desktop-tip');
  const focusedInTip = (p: Page) => p.evaluate(() => {
    const doc = (globalThis as unknown as { document: { activeElement: unknown; querySelector(q: string): { contains(n: unknown): boolean } | null } }).document;
    return doc.querySelector('[data-testid="desktop-tip"]')?.contains(doc.activeElement) ?? false;
  });

  // 1. The first session window, from the row's menu: the tip, which takes no focus. The main window never shows it.
  await sidebarRow(page, 'Berth window').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Open in New Window/ }).click();
  const berthsWin = await windowOf(berths.id);
  await expect(tip(berthsWin)).toBeVisible();
  await expect(tip(berthsWin).getByRole('heading', { name: 'Give this window a desktop of its own' })).toBeVisible();
  await expect(tip(berthsWin)).toContainText('open macOS Mission Control (⌃↑) and drag it there, or make it full screen');
  expect(await focusedInTip(berthsWin)).toBe(false);
  await expect(tip(page)).toHaveCount(0);
  // It settles opaque once its fade-in (140 ms) has run, in a window that never had the focus.
  await expect.poll(() => tip(berthsWin).evaluate((el) => {
    const g = globalThis as unknown as { getComputedStyle(e: unknown): { opacity: string } };
    return g.getComputedStyle(el).opacity;
  }), { timeout: 5_000 }).toBe('1');
  await berthsWin.screenshot({ path: path.join(w.shots, '01-desktop-tip.png') });

  // 2. A second one before the owner answered (⌘-click on a row) says it too; Got it in the first takes it from both at once.
  await sidebarRow(page, 'Tide window').click({ modifiers: ['Meta'] });
  const tidesWin = await windowOf(tides.id);
  await expect(tip(tidesWin)).toBeVisible();
  await tip(berthsWin).getByRole('button', { name: 'Got it' }).click();
  await expect(tip(berthsWin)).toHaveCount(0);
  await expect(tip(tidesWin)).toHaveCount(0);

  // 3. After a relaunch every session is in the main window (nothing reopens), and a session window no longer says it.
  s = await relaunch(w, s);
  await front.track(s.app);
  page = s.page;
  page.on('dialog', () => undefined);
  await expect(page.getByTestId('sidebar')).toBeVisible({ timeout: 20_000 });
  expect(s.app.windows().filter((x) => x.url().includes('popout='))).toHaveLength(0);
  await sidebarRow(page, 'Berth window').click({ modifiers: ['Meta'] });
  const again = await windowOf(berths.id);
  await again.waitForTimeout(500);
  await expect(tip(again)).toHaveCount(0);

  // 4. The edited dot is each window's own: unsaved edits in the session window mark it and not the main window…
  expect(await dots()).toEqual({ main: false, [berths.id]: false });
  const editIn = async (p: Page, id: string, line: string) => {
    await gotoHash(p, `#/s/${id}/files`);
    await p.locator('[data-testid="files-list"] button[data-row="src"]').click();
    await p.locator('[data-testid="files-list"] button[data-row="src/berths.ts"]').click();
    await expect(p.locator('[data-testid="code-editor"] .view-lines')).toContainText('export function freeBerths', { timeout: 20_000 });
    await p.locator('[data-testid="code-editor"] .view-lines').click();
    await p.keyboard.press('Meta+ArrowDown');
    await p.keyboard.type(line);
    await expect(p.locator('[data-testid="editor-tab"][data-path="src/berths.ts"]')).toHaveAttribute('data-dirty', 'true');
  };
  await editIn(again, berths.id, "export const WINDOW = 'berths';");
  await expect.poll(dots, { timeout: 10_000 }).toEqual({ main: false, [berths.id]: true });
  // …and the main window's own edits (the same file, in its own editor) mark the main window only.
  await editIn(page, quays.id, "export const WINDOW = 'main';");
  await expect.poll(dots, { timeout: 10_000 }).toEqual({ main: true, [berths.id]: true });
  await again.screenshot({ path: path.join(w.shots, '02-edited-session-window.png') });

  // 5. The session window's page reloads (its unsaved edits go with it: the guard is let through for this one reload): its dot goes, the
  // main window's stays.
  await s.app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().includes(`popout=${id}`))!;
    win.webContents.once('will-prevent-unload', (e) => e.preventDefault());
    win.webContents.reload();
  }, berths.id);
  await expect(again.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await expect.poll(dots, { timeout: 10_000 }).toEqual({ main: true, [berths.id]: false });
  await expect(tip(again)).toHaveCount(0);

  // 6. Saved in the main window: its dot goes too.
  await page.keyboard.press('Meta+S');
  await expect(page.locator('[data-testid="editor-tab"][data-path="src/berths.ts"]')).not.toHaveAttribute('data-dirty', 'true');
  await expect.poll(dots, { timeout: 10_000 }).toEqual({ main: false, [berths.id]: false });

  await s.app.close();
  s = undefined;
  const seen = await front.stop();
  console.log(`[e2e] frontmost apps while session windows came and went: ${seen.fronts.length} (${seen.samples} samples)`);
  expect(seen.samples).toBeGreaterThan(10);
  expect(seen.appInFront, 'samples in which the app under test was the frontmost app').toBe(0);
});
