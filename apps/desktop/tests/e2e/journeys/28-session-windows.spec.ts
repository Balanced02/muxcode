// Journey 28: session windows (ARCHITECTURE §5.10, §6.2; DESIGN §6.20) in the running app, on an isolated instance: every window is shown
// inactive (NEVER_ACTIVATE) and `lsappinfo front` is sampled throughout, as journey 22 does — the app under test is never the frontmost
// app. The owner's decisions hold: clicking a popped session's row shows its card in the main window (never its window), and nothing
// reopens at launch. Placeholder data only (Harbor).
//
//   1. The desktop tip and the edited dot (plan P7): the tip says itself in every session window until Got it, and never after a
//      relaunch; each window's red button shows only its own unsaved Files edits, and a page that reloads takes its dot with its edits.
//   2. Opened from the row's menu: its own window (no sidebar, seven tabs, "<title> · <project>"), the card and the "In its own window" row
//      in the main window. The shell (the same pid), the draft, a chip and the commit message go out and come back through a native close
//      (the red button's path); again through ⌘W (the menu's closeTab in that window); a click on the popped row shows the card and raises
//      nothing. Then the tear-off: a session dragged onto the drop zone opens in its own window.
//   3. One writer: a Claude TUI started in the main window moves with its session and is the same process; the session window's composer
//      is refused ("This session is open in a terminal. Close it first.") and moving back keeps it. A turn sent from a session window
//      streams there and in the main window (its row's mark), never in another session window. Mission Control's Inbox shows "Reply in
//      its window" for it and still allows its permission. A notification click raises its window and leaves the main window's route.
//   4. A session window that goes: unsaved edits keep it open (Cancel); a crash gives the session back with its shell; with the main window
//      closed, the Dock menu's Main Window makes one, and closing the session window makes one at the session with its shell; archiving
//      the session from the main window closes its window and nothing comes back.
//   5. Computer control from a session window (§5.21): Claude's card and the chip are that window's; while Claude waits on the card,
//      the main window's popped card says so and draws no Allow of its own, and Mission Control's Inbox there draws that same card and
//      can answer it (DESIGN §6.20: the first answer wins), so the session window's Allow takes it from the Inbox too. The overlays stay
//      windows of their own, one per display, and main tells the helper only their window numbers, never a session window's (a MuxCode
//      window, which the helper never looks through and never acts on). The chip's Stop in the session window interrupts Claude — the
//      turn ends as an error well before its next scripted wait could, with no closing reply — takes the grant back and is audited as
//      the chip's.
//
// The drag itself is an OS drag Playwright cannot make: the tear-off here is the page's own drag events (dragstart on the row, a drop on
// the zone), which is what the renderer sees of a real one; the drag let go outside the window is the owner's to check (owner checklist
// D6, S1). A two-line paste arriving as one after a move is terminalHandover.test.ts's (the fake TUI draws no bracketed-paste mode); here
// the shell's own bracketed paste (zsh) is checked across a move.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, allowUnload, assistantReply, clickDockMenu, clickMenu, clickNotification, closeWindow, composer,
  computerRequests, crashWindow, createSessionViaApi, createWorld, disposeWorld, dockMenu, gotoHash, hideWindow, launch, mainPage, menuIn, mux,
  notifications, overlayPageWith, relaunch, sendMessage, sessionWindow, setComputerWorld, setupAccountsViaApi, shoot, sidebarRow, waitIdle,
  watchFront, windowsOpen, type Launched, type World,
} from '../support/harness';

let w: World | undefined;
let s: Launched | undefined;

test.afterAll(async () => {
  // A failed step can leave unsaved edits, which would keep a window open: let every page go.
  if (s) await allowUnload(s.app).catch(() => undefined);
  await s?.app.close();
  disposeWorld(w);
});

/**
 * A fresh world and a launch, with the previous case's world gone (afterAll disposes the last one). `o.world` patches the fake helper's
 * world before the launch, `o.env` adds launch switches, and `o.settings` is stored before the harness reloads the page.
 */
async function start(journey: string, front: ReturnType<typeof watchFront>, o: {
  world?: Record<string, unknown>; env?: Record<string, string>; settings?: Record<string, unknown>;
} = {}): Promise<{ page: Page; harbor: string; claude: string }> {
  disposeWorld(w);
  w = await createWorld(journey);
  if (o.world) setComputerWorld(w, o.world);
  s = await launch(w, o.env);
  await front.track(s.app);
  const page = s.page;
  page.on('dialog', () => undefined);
  if (o.settings) await mux(page, 'app.updateSettings', o.settings);
  await setupAccountsViaApi(page);   // reloads the renderer
  const project = await addProjectViaApi(page, w.repo);
  const accounts = await accountsByAlias(page);
  return { page, harbor: project.id, claude: accounts.claude!.id };
}

/** The app quits, and `lsappinfo front` never saw it in front. */
async function finish(front: ReturnType<typeof watchFront>, what: string): Promise<void> {
  await s!.app.close();
  s = undefined;
  const seen = await front.stop();
  console.log(`[e2e] frontmost apps while ${what}: ${seen.fronts.length} (${seen.samples} samples)`);
  expect(seen.samples).toBeGreaterThan(10);
  expect(seen.appInFront, 'samples in which the app under test was the frontmost app').toBe(0);
}

/** A window, as windowsOpen lists it: shown, never focused, no edited dot. */
const shown = (key: string) => ({ key, visible: true, focused: false, edited: false });

/** The terminal's visible screen text, rows joined, whitespace removed (as journey 07 reads it). */
async function screenText(dock: Locator): Promise<string> {
  return dock.locator('.xterm-rows').evaluate((el) => {
    const rows = Array.from((el as unknown as { children: ArrayLike<{ textContent: string | null }> }).children);
    return rows.map((r) => r.textContent ?? '').join('').replace(/\s+/g, '');
  });
}

/** Screen rows as lines, trailing whitespace trimmed. */
async function screenLines(dock: Locator): Promise<string[]> {
  return dock.locator('.xterm-rows').evaluate((el) => {
    const rows = Array.from((el as unknown as { children: ArrayLike<{ textContent: string | null }> }).children);
    return rows.map((r) => (r.textContent ?? '').replace(/\s+$/, ''));
  });
}

/**
 * Pastes `text` into the dock's terminal the way ⌘V does (a paste event on xterm's textarea, never the real clipboard): xterm wraps it in
 * ESC[200~ … ESC[201~ when the program asked for bracketed paste (?2004h), and sends it as typed otherwise.
 */
async function pasteInto(dock: Locator, text: string): Promise<void> {
  await dock.locator('.xterm-helper-textarea').evaluate((el, t) => {
    const g = globalThis as any;
    const data = new g.DataTransfer();
    data.setData('text/plain', t);
    el.dispatchEvent(new g.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

async function typeInto(page: Page, dock: Locator, command: string): Promise<void> {
  await dock.getByTestId('terminal-host').click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

/** Runs `echo <tag>-$((6*7)) shell=$$` in the dock's shell and returns the pid it printed. */
async function shellPid(page: Page, dock: Locator, tag: string): Promise<number> {
  await typeInto(page, dock, `echo ${tag}-$((6*7)) shell=$$`);
  const re = new RegExp(`${tag}-42shell=(\\d+)`);
  await expect.poll(async () => re.exec(await screenText(dock))?.[1] ?? '', { timeout: 15_000 }).toMatch(/^\d+$/);
  return Number(re.exec(await screenText(dock))![1]);
}

/** A 1×1 PNG. */
const PIXEL = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
  0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

/** A PNG with no path on disk dropped on the transcript (journey 19's way): it becomes a chip in the composer. */
async function dropPicture(page: Page): Promise<void> {
  await page.evaluate(([bytes]) => {
    const g = globalThis as any;
    const dt = new g.DataTransfer();
    dt.items.add(new g.File([new Uint8Array(bytes as number[])], 'pixel.png', { type: 'image/png' }));
    const target = g.document.querySelector('[data-testid="transcript-scroll"]');
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new g.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, [PIXEL] as const);
}

/** The Changes panel's commit message box. */
const commitBox = (page: Page): Locator => page.getByTestId('commit-box').getByRole('textbox', { name: 'Commit message' });

test('the desktop tip says itself once, in every session window until Got it; each window\'s edited dot is its own, and a reload takes it', async () => {
  test.setTimeout(180_000);
  const front = watchFront(100);
  const { page: first, harbor, claude } = await start('session-windows', front);
  let page = first;
  const berths = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Berth window' });
  const tides = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Tide window' });
  const quays = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Quay edits' });

  /** The session window of `id`, once its session is on screen. */
  const windowOf = async (id: string): Promise<Page> => {
    const p = await sessionWindow(s!.app, id);
    await expect(p.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
    return p;
  };
  /** Each MuxCode window's edited dot, by what it shows: 'main', or the id of the session it holds. */
  const dots = async () => Object.fromEntries((await windowsOpen(s!.app)).map((x) => [x.key, x.edited]));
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
  await berthsWin.screenshot({ path: path.join(w!.shots, '01-desktop-tip.png') });

  // 2. A second one before the owner answered (⌘-click on a row) says it too; Got it in the first takes it from both at once.
  await sidebarRow(page, 'Tide window').click({ modifiers: ['Meta'] });
  const tidesWin = await windowOf(tides.id);
  await expect(tip(tidesWin)).toBeVisible();
  await tip(berthsWin).getByRole('button', { name: 'Got it' }).click();
  await expect(tip(berthsWin)).toHaveCount(0);
  await expect(tip(tidesWin)).toHaveCount(0);

  // 3. After a relaunch every session is in the main window (nothing reopens), and a session window no longer says it.
  s = await relaunch(w!, s!);
  await front.track(s.app);
  page = s.page;
  page.on('dialog', () => undefined);
  await expect(page.getByTestId('sidebar')).toBeVisible({ timeout: 20_000 });
  expect(await windowsOpen(s.app)).toEqual([shown('main')]);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [], handover: [], projects: [] });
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
  await again.screenshot({ path: path.join(w!.shots, '02-edited-session-window.png') });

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

  await finish(front, 'the tip and the dots came and went');
});

test('opened from the row\'s menu: its own window, the card in the main window; the shell, the draft, a chip and the commit message go out and come back', async () => {
  test.setTimeout(240_000);
  const front = watchFront(100);
  const { page, harbor, claude } = await start('session-windows-open', front);
  const app = s!.app;
  await createSessionViaApi(page, harbor, { accountId: claude, title: 'Tide tables' });
  const berths = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Fix flaky login test' });
  const row = sidebarRow(page, 'Fix flaky login test');

  // The main window holds the session: its dock's shell (and its pid), a draft, a chip and a commit message.
  const dock = page.getByTestId('terminal-dock');
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('harbor%');
  const pid = await shellPid(page, dock, 'harbor-marker');
  await composer(page).fill('Check the berth list first');
  await dropPicture(page);
  await expect(page.getByTestId('composer-chip')).toHaveCount(1, { timeout: 10_000 });
  await commitBox(page).fill('Tidy the berth schedule');

  // 1. Right-click › Open in New Window (the first item, with its line).
  const menuItem = page.getByRole('menuitem', { name: /^Open in New Window/ });
  const openMenu = async () => {
    if (await menuItem.count() === 0) await row.click({ button: 'right' });
    await expect(menuItem).toBeVisible();
  };
  await openMenu();
  await expect(menuItem).toContainText('Chat, files, terminals and browser go with it');
  await shoot(page, w!, '01-row-menu', { ready: openMenu });
  await openMenu();
  await menuItem.click();

  const out = await sessionWindow(app, berths.id);
  await expect(out.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  expect(out.url()).toContain(`popout=${berths.id}`);
  await expect(out).toHaveTitle('Fix flaky login test · harbor');
  await expect(out.getByTestId('sidebar')).toHaveCount(0);
  await expect(out.getByRole('tablist', { name: 'Session views' }).getByRole('tab')).toHaveText(['Chat', 'Files', 'Git', 'Tasks', 'Agents', 'Terminal', 'Browser'].map((t) => new RegExp(`^${t}`)));
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main'), shown(berths.id)]);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [berths.id], handover: [], projects: [] });
  // Everything came with it: the draft, the chip, the commit message, and the same shell with its screen.
  await expect(composer(out)).toHaveValue('Check the berth list first');
  await expect(out.getByTestId('composer-chip')).toHaveText('pixel.png');
  await expect(commitBox(out)).toHaveValue('Tidy the berth schedule');
  const outDock = out.getByTestId('terminal-dock');
  await expect.poll(() => screenText(outDock), { timeout: 20_000 }).toContain(`harbor-marker-42shell=${pid}`);
  // The shell's modes came with its screen: zsh asked for bracketed paste at its prompt, in the main window, and the first thing the new
  // window sends it — two pasted lines — waits in its line editor as one paste. Sent as typed, the first line would run at once.
  await pasteInto(outDock, 'echo paste-one\necho paste-two');
  await expect.poll(() => screenText(outDock)).toContain('echopaste-oneechopaste-two');
  await out.waitForTimeout(500);
  expect(await screenLines(outDock)).not.toContain('paste-one');
  await outDock.getByTestId('terminal-host').click();
  await out.keyboard.press('Enter');
  await expect.poll(() => screenLines(outDock)).toEqual(expect.arrayContaining(['paste-one', 'paste-two']));
  expect(await shellPid(out, outDock, 'out')).toBe(pid);
  // The main window: its card for the session (no second view of it), and the row says where the session is.
  const card = page.getByTestId('popped-placeholder');
  await expect(card).toBeVisible();
  await expect(card).toContainText('“Fix flaky login test” is in its own window');
  await expect(page.getByTestId('session-view')).toHaveCount(0);
  await expect(page.getByTestId('terminal-dock')).toHaveCount(0);
  await expect(row).toHaveAttribute('data-popped', 'true');
  await expect(row.getByTestId('own-window-badge')).toBeVisible();
  await expect(out.getByTestId('desktop-tip')).toBeVisible();
  await out.getByTestId('desktop-tip').getByRole('button', { name: 'Got it' }).click();
  await shoot(out, w!, '02-session-window');
  await shoot(page, w!, '03-main-card');
  await shoot(page, w!, '04-popped-row', { of: page.getByTestId('sidebar') });

  // The owner's decision: a click on the popped row shows its card, and raises nothing. With its window hidden, the row leaves it hidden;
  // the card's [Show window] shows it.
  await sidebarRow(page, 'Tide tables').click();
  await expect(page.getByTestId('session-view')).toBeVisible();
  await hideWindow(app, berths.id);
  await expect.poll(() => windowsOpen(app)).toEqual([shown('main'), { ...shown(berths.id), visible: false }]);
  await row.click();
  await expect(card).toBeVisible();
  await page.waitForTimeout(500);
  expect(await windowsOpen(app)).toEqual([shown('main'), { ...shown(berths.id), visible: false }]);
  await card.getByTestId('popped-show-window').click();
  await expect.poll(() => windowsOpen(app)).toEqual([shown('main'), shown(berths.id)]);

  // 2. More typed in the session window, then closed natively at once (the red button's path): all of it is back in the main window, once,
  // and the same shell answers there. The main window never came forward (the owner stays on the session window's desktop).
  await composer(out).fill('Check the berth list first, then the tide table');
  await closeWindow(app, berths.id);
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main')]);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [], handover: [], projects: [] });
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(composer(page)).toHaveValue('Check the berth list first, then the tide table');
  await expect(page.getByTestId('composer-chip')).toHaveText('pixel.png');
  await expect(commitBox(page)).toHaveValue('Tidy the berth schedule');
  await expect(row).not.toHaveAttribute('data-popped', 'true');
  expect(await shellPid(page, page.getByTestId('terminal-dock'), 'back')).toBe(pid);

  // Again with the title-bar button, closed by ⌘W in that window (the menu's closeTab there, no file open): the same.
  await page.getByTestId('titlebar-pop-out').click();
  const out2 = await sessionWindow(app, berths.id);
  await expect(out2.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => screenText(out2.getByTestId('terminal-dock')), { timeout: 20_000 }).toContain(`back-42shell=${pid}`);
  await menuIn(app, berths.id, 'closeTab');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main')]);
  await expect(composer(page)).toHaveValue('Check the berth list first, then the tide table');
  expect(await shellPid(page, page.getByTestId('terminal-dock'), 'again')).toBe(pid);

  // 3. The tear-off, onto the drop zone (the page's own drag events): the zone covers the content area while the row is dragged, and a
  // drop on it opens the session in a window of its own.
  await page.evaluate((id) => {
    const g = globalThis as any;
    const source = g.document.querySelector(`[data-session-row="${id}"]`);
    const dt = new g.DataTransfer();
    g.__tearOff = { source, dt };
    source.dispatchEvent(new g.DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, berths.id);
  const zone = page.getByTestId('tearoff-drop-zone');
  await expect(zone).toBeVisible();
  await expect(zone).toContainText('Drop here to open in a new window');
  await expect(zone).toContainText('“Fix flaky login test” moves with its chat, files, terminals and browser');
  const over = () => page.evaluate(() => {
    const g = globalThis as any;
    const target = g.document.querySelector('[data-testid="tearoff-drop-zone"]');
    for (const type of ['dragenter', 'dragover']) target.dispatchEvent(new g.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: g.__tearOff.dt }));
  });
  await over();
  await expect(zone).toHaveAttribute('data-over', 'true');
  await shoot(page, w!, '05-tear-off', { ready: over });
  await page.evaluate(() => {
    const g = globalThis as any;
    const { source, dt } = g.__tearOff;
    g.document.querySelector('[data-testid="tearoff-drop-zone"]').dispatchEvent(new g.DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dt.dropEffect = 'move';   // taken: what Chromium reports at dragend after an accepted drop
    source.dispatchEvent(new g.DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  });
  await expect(zone).toHaveCount(0);
  const torn = await sessionWindow(app, berths.id);
  await expect(torn.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main'), shown(berths.id)]);
  await expect(composer(torn)).toHaveValue('Check the berth list first, then the tide table');
  await expect(page.getByTestId('popped-placeholder')).toBeVisible();

  await finish(front, 'a session went out and came back');
});

test('one writer: a Claude TUI moves with its session; a turn streams only where it belongs; the Inbox answers but never replies; a notification raises the window', async () => {
  test.setTimeout(240_000);
  const front = watchFront(100);
  const { page, harbor, claude } = await start('session-windows-writer', front);
  const app = s!.app;
  const tides = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Tide tables' });
  const berths = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Berth layout' });

  /** The fake CLI's interactive (TUI) runs so far: one line per process it started. */
  const tuiRuns = () => readFileSync(w!.logFile, 'utf8').split('\n').filter(Boolean)
    .map((l) => JSON.parse(l) as { argv: string[]; pid: number })
    .filter((l) => !l.argv.includes('--input-format') && !l.argv.includes('-p') && !l.argv.includes('--print') && !l.argv.includes('--version') && l.argv[0] !== 'auth');

  // 1. The Claude TUI, started in the main window's dock (New terminal › Open session in Claude TUI).
  const dock = page.getByTestId('terminal-dock');
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('harbor%');
  await dock.getByRole('button', { name: 'New terminal' }).click();
  await page.getByRole('menuitem', { name: /Open session in Claude TUI/ }).click();
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('(fakeinteractive)');
  await expect.poll(() => tuiRuns().length, { timeout: 10_000 }).toBe(1);
  const tuiPid = tuiRuns()[0]!.pid;
  await expect(dock.getByRole('tab')).toHaveCount(2);   // the shell and the TUI

  // Popped out (⌘-click on its row): the TUI came with it — the same process, its screen, and it answers the session window's keys.
  await sidebarRow(page, 'Berth layout').click({ modifiers: ['Meta'] });
  const out = await sessionWindow(app, berths.id);
  await expect(out.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  const outDock = out.getByTestId('terminal-dock');
  await expect(outDock.getByRole('tab')).toHaveCount(2, { timeout: 20_000 });
  await outDock.getByRole('tab', { name: /claude/ }).click();
  // Its screen as it was (the dock is short: the banner's first line has scrolled into the scrollback), then the resize nudge's redraw.
  await expect.poll(() => screenText(outDock), { timeout: 20_000 }).toContain('resume:none(newsession)');
  await typeInto(out, outDock, 'Which berth is free');
  await expect.poll(() => screenText(outDock), { timeout: 15_000 }).toContain('Echo:Whichberthisfree');
  expect(tuiRuns().map((r) => r.pid)).toEqual([tuiPid]);
  // One writer: the session window's composer is refused while the TUI holds the session.
  await composer(out).fill('Plan the berths');
  await composer(out).press('Enter');
  await expect(out.getByText('This session is open in a terminal. Close it first.')).toBeVisible({ timeout: 15_000 });
  // Moved back (the window's Move back): the same TUI, still the only one, in the main window.
  await out.getByTestId('session-window-move-back').click();
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main')]);
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(dock.getByRole('tab')).toHaveCount(2, { timeout: 20_000 });
  await dock.getByRole('tab', { name: /claude/ }).click();
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('Echo:Whichberthisfree');
  expect(tuiRuns().map((r) => r.pid)).toEqual([tuiPid]);
  // The TUI closed (its tab's ×): the chat is the session's writer again.
  await dock.getByRole('button', { name: /^Close claude/ }).click();
  await expect(dock.getByRole('tab')).toHaveCount(1, { timeout: 15_000 });

  // 2. A turn sent from a session window streams there and reaches the main window (its row's mark), never another session window. Each
  // page counts the session.items it hears for the session, from before the send.
  w!.fx.setScenario(w!.defaultProfile, 'slow');
  await sidebarRow(page, 'Berth layout').click({ modifiers: ['Meta'] });
  const berthsWin = await sessionWindow(app, berths.id);
  await expect(berthsWin.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await sidebarRow(page, 'Tide tables').click({ modifiers: ['Meta'] });
  const tidesWin = await sessionWindow(app, tides.id);
  await expect(tidesWin.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  const count = (p: Page) => p.evaluate((id) => {
    const g = globalThis as any;
    g.__heard = 0;
    g.mux.onEvent((e: { type: string; conversationId?: string }) => {
      if (e.type === 'session.items' && e.conversationId === id) g.__heard++;
    });
  }, berths.id);
  const heard = (p: Page) => p.evaluate(() => (globalThis as any).__heard as number);
  for (const p of [page, berthsWin, tidesWin]) await count(p);
  await sendMessage(berthsWin, 'Walk me through the berth schedule');
  await expect(sidebarRow(page, 'Berth layout').locator('[data-mark]').first()).toHaveAttribute('data-mark', 'running', { timeout: 15_000 });
  await expect(assistantReply(berthsWin, /Slow reply to: Walk me through the berth schedule\..*word25/)).toBeVisible({ timeout: 30_000 });
  await waitIdle(berthsWin);
  await expect(sidebarRow(page, 'Berth layout').locator('[data-mark]').first()).not.toHaveAttribute('data-mark', 'running', { timeout: 15_000 });
  expect(await heard(berthsWin)).toBeGreaterThan(0);
  expect(await heard(page)).toBeGreaterThan(0);
  expect(await heard(tidesWin)).toBe(0);

  // 3. A notification click for the popped session (no MuxCode window is focused, so its finished turn was announced): its window comes
  // back (hidden first, so the raise shows), and the main window's route is left alone.
  await expect.poll(async () => (await notifications(app)).some((n) => n.title.includes('Berth layout')), { timeout: 15_000 }).toBe(true);
  await gotoHash(page, '#/home');
  await expect(page.getByTestId('home-view')).toBeVisible();
  const mainUrl = page.url();
  await hideWindow(app, berths.id);
  await expect.poll(() => windowsOpen(app)).toEqual([shown('main'), { ...shown(berths.id), visible: false }, shown(tides.id)].sort((a, b) => (a.key === 'main' ? -1 : b.key === 'main' ? 1 : a.key.localeCompare(b.key))));
  await clickNotification(app, 'Berth layout');
  await expect.poll(() => windowsOpen(app)).toEqual([shown('main'), shown(berths.id), shown(tides.id)].sort((a, b) => (a.key === 'main' ? -1 : b.key === 'main' ? 1 : a.key.localeCompare(b.key))));
  await page.waitForTimeout(300);
  expect(page.url()).toBe(mainUrl);

  // 4. Mission Control's Inbox, for a session in its own window that asks for a permission: "Reply in its window" instead of a second
  // reply box, and Allow still answers from here (the card goes from the session window too).
  w!.fx.setScenario(w!.defaultProfile, 'permission');
  await sendMessage(berthsWin, 'Write the berth report');
  await expect(berthsWin.getByTestId('permission-prompt')).toBeVisible({ timeout: 20_000 });
  await clickMenu(app, 'View', 'Mission Control');
  await expect(page.getByTestId('mission-inbox')).toBeVisible({ timeout: 10_000 });
  const item = page.getByTestId('inbox-queue').locator(`[data-testid="inbox-item"][data-conversation-id="${berths.id}"]`);
  await expect(item).toHaveAttribute('data-kind', 'permission');
  await expect(item).toHaveAttribute('aria-selected', 'true');
  const detail = page.getByTestId('inbox-detail');
  await expect(detail.getByTestId('inbox-popped-reply')).toContainText('Reply in its window');
  await expect(detail.getByTestId('inbox-popped-reply')).toContainText('Allow and Deny above still work here.');
  await expect(detail.getByTestId('inbox-composer')).toHaveCount(0);
  await shoot(page, w!, '06-inbox-row');
  await page.waitForTimeout(600);   // a decision key counts once the card has been on screen DECISION_ARM_MS
  await page.keyboard.press('a');
  await expect(berthsWin.getByTestId('permission-prompt')).toHaveCount(0, { timeout: 15_000 });
  await waitIdle(berthsWin, 30_000);

  await finish(front, 'one session kept one writer across windows');
});

test('a session window that goes: unsaved edits keep it; a crash, a closed main window and an archive each end where they should', async () => {
  test.setTimeout(240_000);
  const front = watchFront(100);
  const { page: first, harbor, claude } = await start('session-windows-going', front);
  const app = s!.app;
  let page = first;
  const berths = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Berth notes' });
  const dock = page.getByTestId('terminal-dock');
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('harbor%');
  const pid = await shellPid(page, dock, 'first');

  // 1. Unsaved edits in the session window: its native close asks, and Cancel keeps the window and its session.
  await page.getByTestId('titlebar-pop-out').click();
  const out = await sessionWindow(app, berths.id);
  await expect(out.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await out.getByTestId('desktop-tip').getByRole('button', { name: 'Got it' }).click();   // it covers the top left until answered
  await gotoHash(out, `#/s/${berths.id}/files`);
  await out.locator('[data-testid="files-list"] button[data-row="README.md"]').click();
  const lines = out.locator('[data-testid="code-editor"] .view-lines');
  await expect(lines).toContainText('Harbor', { timeout: 20_000 });
  await lines.click();
  await out.keyboard.type('draft ');
  await expect(out.locator('[data-testid="editor-tab"][data-path="README.md"]')).toHaveAttribute('data-dirty', 'true');
  await closeWindow(app, berths.id);
  const ask = out.getByRole('dialog', { name: 'Save your changes before closing?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await windowsOpen(app)).toEqual([shown('main'), { ...shown(berths.id), edited: true }]);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [berths.id], handover: [], projects: [] });
  await lines.click();
  await out.keyboard.press('Meta+S');
  await expect(out.locator('[data-testid="editor-tab"][data-path="README.md"]')).not.toHaveAttribute('data-dirty', 'true');
  await gotoHash(out, `#/s/${berths.id}/chat`);

  // 2. Its renderer crashes: the session is back in the main window with the same shell, and the main window says so.
  await crashWindow(app, berths.id);
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main')]);
  await expect(page.getByText('The window for “Berth notes” stopped. The session is back in the main window.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('session-view')).toBeVisible();
  expect(await shellPid(page, page.getByTestId('terminal-dock'), 'crashed')).toBe(pid);

  // 3. The main window closed while the session is out. The Dock's menu (macOS lists the windows above it) has Main Window, which makes
  // one again; closed again, closing the session window then makes a main window at the session, which takes the shell over.
  expect(await dockMenu(app)).toEqual(['Main Window']);
  await page.getByTestId('titlebar-pop-out').click();
  await expect((await sessionWindow(app, berths.id)).getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await closeWindow(app, 'main');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown(berths.id)]);
  await clickDockMenu(app, 'Main Window');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main'), shown(berths.id)]);
  page = await mainPage(app);
  await expect(page.getByTestId('sidebar')).toBeVisible({ timeout: 20_000 });
  await expect(sidebarRow(page, 'Berth notes')).toHaveAttribute('data-popped', 'true');
  await closeWindow(app, 'main');
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown(berths.id)]);
  await closeWindow(app, berths.id);
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main')]);
  page = await mainPage(app);
  page.on('dialog', () => undefined);
  await expect(page.getByTestId('session-view')).toBeVisible({ timeout: 20_000 });
  expect(page.url()).toContain(`#/s/${berths.id}`);
  expect(await shellPid(page, page.getByTestId('terminal-dock'), 'remade')).toBe(pid);

  // 4. Archived from the main window's row while out: its window closes, and nothing comes back (the row is gone with it).
  await page.getByTestId('titlebar-pop-out').click();
  await expect((await sessionWindow(app, berths.id)).getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await sidebarRow(page, 'Berth notes').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect.poll(() => windowsOpen(app), { timeout: 15_000 }).toEqual([shown('main')]);
  await expect(sidebarRow(page, 'Berth notes')).toHaveCount(0);
  expect(await mux(page, 'windows.list')).toEqual({ popped: [], handover: [], projects: [] });

  await finish(front, 'session windows went every way');
});

test('computer control from a session window: the card and the chip are its own, the overlays stay their own windows, and its chip\'s Stop stops Claude', async () => {
  test.setTimeout(120_000);
  const front = watchFront(100);
  const calls = { 'Look at the report': [
    { tool: 'request_access', args: { app: 'com.apple.Preview', level: 'see', reason: 'To read the chart.' } },
    { tool: 'screenshot', args: { app: 'com.apple.Preview' } },
    // The longest wait there is, three times: Claude looks for up to 30 s. The chip's Stop aborts the wait in flight at once whether or
    // not it interrupts Claude, and nothing refuses a later `wait`, so only an interrupt ends the turn before the next wait's 10 s.
    { tool: 'wait', args: { seconds: 10 } },
    { tool: 'wait', args: { seconds: 10 } },
    { tool: 'wait', args: { seconds: 10 } },
  ], '*': [] };
  const { page, harbor, claude } = await start('session-windows-computer', front, {
    world: { tcc: { screenRecording: 'granted', accessibility: 'denied' } },
    env: { FAKE_CLAUDE_COMPUTER_CALLS: JSON.stringify(calls) },
    settings: { computerControl: true, computerSetupDone: true },
  });
  const app = s!.app;
  w!.fx.setScenario(w!.defaultProfile, 'computer');
  const report = await createSessionViaApi(page, harbor, { accountId: claude, title: 'Harbor report' });
  await mux(page, 'conversations.setComputer', report.id, true);
  const grants = async (p: Page) => (await mux<{ live: { computer?: { grants: unknown[] } } }>(p, 'conversations.open', report.id, { limit: 1 }))
    .live.computer?.grants.length;

  // Out in its own window, Claude asks there: the card and the chip are the session window's. While the card waits, the main window's
  // popped card (at the session's route there) says Claude waits on the owner, in its window, and draws no Allow of its own. Mission
  // Control's Inbox in the main window still draws that same card and can answer it (DESIGN §6.20: Allow and Deny answer from there as
  // ever, the first answer wins), so the session window's Allow takes it from the Inbox too. All looked at before the answer, since an
  // answered request has no card anywhere.
  await page.getByTestId('titlebar-pop-out').click();
  const out = await sessionWindow(app, report.id);
  await expect(out.getByTestId('session-window-move-back')).toBeVisible({ timeout: 20_000 });
  await out.getByTestId('desktop-tip').getByRole('button', { name: 'Got it' }).click();   // it covers the top left until answered
  await expect(page.getByTestId('popped-placeholder')).toBeVisible();
  await sendMessage(out, 'Look at the report');
  await expect(out.getByTestId('computer-card-allow')).toBeVisible({ timeout: 30_000 });
  await expect(out.getByTestId('computer-card-reason')).toHaveText('To read the chart.');
  await expect(page.getByTestId('popped-status')).toContainText('Awaiting you · permission', { timeout: 15_000 });
  await expect(page.getByTestId('popped-hint')).toHaveText('Answer it in its window');
  await expect(page.getByTestId('computer-card-allow')).toHaveCount(0);
  await clickMenu(app, 'View', 'Mission Control');
  await expect(page.getByTestId('mission-inbox')).toBeVisible({ timeout: 10_000 });
  const item = page.getByTestId('inbox-queue').locator(`[data-testid="inbox-item"][data-conversation-id="${report.id}"]`);
  await expect(item).toHaveAttribute('data-kind', 'permission');
  await expect(item).toHaveAttribute('aria-selected', 'true');
  const detail = page.getByTestId('inbox-detail');
  const inboxCard = detail.locator('[data-testid="inbox-action-card"][data-kind="computer"]');   // the computer card, inbox variant
  await expect(inboxCard).toHaveAttribute('data-app', 'com.apple.Preview');
  await expect(inboxCard.getByTestId('computer-card-reason')).toHaveText('To read the chart.');
  await expect(inboxCard.getByTestId('computer-card-allow')).toBeEnabled();
  await expect(detail.getByTestId('inbox-popped-reply')).toContainText('Allow and Deny above still work here.');
  await expect(out.getByTestId('computer-card-allow')).toBeVisible();   // still waiting: nothing above answered it
  await out.getByTestId('computer-card-allow').click();
  await expect(out.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'viewing', { timeout: 15_000 });
  await expect(inboxCard).toHaveCount(0);   // the first answer won: the Inbox's card went with it
  await expect(page.getByTestId('computer-card-allow')).toHaveCount(0);
  await expect(page.getByTestId('inbox-queue').locator(`[data-testid="inbox-item"][data-conversation-id="${report.id}"][data-kind="permission"]`))
    .toHaveCount(0);

  // The overlays are windows of their own, one per display, and draw the pill; no app window draws any of it. Main tells the helper
  // their window numbers only: a session window is MuxCode's, which the helper never looks through (a point under it is refused as
  // MuxCode's own: its owner is the peer's pid, and in the built app its bundle id is app.muxcode) and never acts on.
  const pillPage = await overlayPageWith(app, 'overlay-stop-bar');
  expect(pillPage.url()).toMatch(/\/overlay\.html$/);
  await expect(pillPage.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'viewing');
  await expect(out.getByTestId('overlay-root')).toHaveCount(0);
  await expect(page.getByTestId('overlay-root')).toHaveCount(0);
  const numbers = await app.evaluate(({ BrowserWindow, screen }) => {
    const all = BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed() && !x.webContents.isDestroyed());
    const number = (x: (typeof all)[number]) => Number(/^window:(\d+):/.exec(x.getMediaSourceId())?.[1]);
    return {
      displays: screen.getAllDisplays().length,
      overlays: all.filter((x) => x.webContents.getURL().endsWith('/overlay.html')).map(number).sort((a, b) => a - b),
      app: all.filter((x) => /\/index\.html(?:[?#]|$)/.test(x.webContents.getURL())).map(number),
    };
  });
  expect(numbers.overlays).toHaveLength(numbers.displays);
  expect(numbers.app).toHaveLength(2);
  for (const n of [...numbers.overlays, ...numbers.app]) expect(Number.isInteger(n) && n > 0, `window number ${n}`).toBe(true);
  await expect.poll(() => [...((computerRequests(w!, 'setOverlays').at(-1)?.p.windowIds as number[] | undefined) ?? [])].sort((a, b) => a - b))
    .toEqual(numbers.overlays);
  for (const r of computerRequests(w!, 'setOverlays')) for (const n of numbers.app) expect(r.p.windowIds as number[]).not.toContain(n);

  // Stop from the session window's chip: Claude is interrupted, the grant goes, the overlays go off, and the log says the chip did it.
  // Interrupted is what the turn shows: idle well inside the next scripted wait's 10 s, ended as an error (the CLI's
  // error_during_execution), and without Claude's closing reply, which only a turn that ran all its waits would give.
  await out.getByTestId('computer-chip-stop').click();
  await waitIdle(out, 8_000);
  const ended = await mux<{ items: { kind: string; text?: string; isError?: boolean }[] }>(out, 'conversations.open', report.id, { limit: 50 });
  expect(ended.items.filter((i) => i.kind === 'turn_result').at(-1)?.isError, 'the turn ended interrupted').toBe(true);
  expect(ended.items.some((i) => i.kind === 'assistant_text' && i.text?.includes('Done on the Mac.')), 'Claude\'s closing reply').toBe(false);
  await expect(assistantReply(out, 'Done on the Mac.')).toHaveCount(0);
  await expect(out.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'idle');
  await expect(pillPage.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'off', { timeout: 15_000 });
  await expect.poll(() => grants(out), { timeout: 10_000 }).toBe(0);
  const log = await mux<{ outcome: string; detail: string; conversationId?: string }[]>(out, 'computer.auditLog', 100);
  expect(log.some((e) => e.outcome === 'stopped' && e.detail === 'stopped by chip' && e.conversationId === report.id)).toBe(true);
  expect(await windowsOpen(app)).toEqual([shown('main'), shown(report.id)]);

  await finish(front, 'computer control ran from a session window');
});
