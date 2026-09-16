// Journey 7: the terminal dock. Opening a session starts a login shell (node-pty, zsh -l with the temp HOME) in the project folder,
// with the session account's env: `echo $CLAUDE_CONFIG_DIR` prints ~/.claude-work for a claude-work session and nothing for the
// default account. The dock resizes by dragging its divider (persisted), and ⌘J (View › Toggle Terminal) hides and shows it while
// the shell keeps running.
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { realpathSync } from 'node:fs';
import {
  accountsByAlias, addProjectViaApi, clickMenu, createWorld, disposeWorld, gotoHash, launch, mux, setupAccountsViaApi, shoot,
  type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let workSession: ConversationLite;
let defaultSession: ConversationLite;

test.beforeAll(async () => {
  w = await createWorld('terminal');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  workSession = await mux<ConversationLite>(s.page, 'conversations.create', project.id, { accountId: accounts['claude-work']!.id, title: 'Work shell' });
  defaultSession = await mux<ConversationLite>(s.page, 'conversations.create', project.id, { accountId: accounts.claude!.id, title: 'Personal shell' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

/** The dock's visible screen text, rows joined without separators and whitespace removed (long paths wrap across rows). */
async function screenText(dock: Locator): Promise<string> {
  return dock.locator('.xterm-rows').evaluate((el) => {
    const rows = Array.from((el as unknown as { children: ArrayLike<{ textContent: string | null }> }).children);
    return rows.map((r) => r.textContent ?? '').join('').replace(/\s+/g, '');
  });
}

/** Screen rows as lines (trailing whitespace trimmed). */
async function screenLines(dock: Locator): Promise<string[]> {
  return dock.locator('.xterm-rows').evaluate((el) => {
    const rows = Array.from((el as unknown as { children: ArrayLike<{ textContent: string | null }> }).children);
    return rows.map((r) => (r.textContent ?? '').replace(/\s+$/, ''));
  });
}

async function openSessionDock(page: Page, c: ConversationLite): Promise<Locator> {
  await gotoHash(page, `#/s/${c.id}/chat`);
  await expect(page.getByTestId('session-title')).toHaveText(c.title);
  const dock = page.getByTestId('terminal-dock');
  await expect(dock).toBeVisible();
  // The login shell's prompt (PROMPT='%1~ %# ' from the temp ~/.zshrc) names the project folder.
  await expect.poll(() => screenText(dock), { timeout: 20_000 }).toContain('harbor%');
  return dock;
}

async function typeInto(page: Page, dock: Locator, command: string): Promise<void> {
  await dock.getByTestId('terminal-host').click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

test('a claude-work session: the dock shell runs in the project with CLAUDE_CONFIG_DIR set to ~/.claude-work', async () => {
  const { page } = s;
  const dock = await openSessionDock(page, workSession);
  await expect(dock).toContainText('zsh');
  await typeInto(page, dock, 'pwd');
  await expect.poll(() => screenText(dock)).toContain(realpathSync(w.repo));
  await typeInto(page, dock, 'echo $CLAUDE_CONFIG_DIR');
  await expect.poll(() => screenText(dock)).toContain(`echo$CLAUDE_CONFIG_DIR${w.workProfile}harbor%`);
  await shoot(page, w, '01-work-shell');
});

test('a default-account session: the same command prints nothing (CLAUDE_CONFIG_DIR is unset)', async () => {
  const { page } = s;
  const dock = await openSessionDock(page, defaultSession);
  await typeInto(page, dock, 'echo $CLAUDE_CONFIG_DIR');
  await expect.poll(() => screenLines(dock)).toEqual(expect.arrayContaining(['harbor % echo $CLAUDE_CONFIG_DIR']));
  await typeInto(page, dock, 'echo "[${CLAUDE_CONFIG_DIR-unset}]"');
  await expect.poll(() => screenText(dock)).toContain('[unset]harbor%');
  const lines = (await screenLines(dock)).filter((l) => l !== '');
  const at = lines.indexOf('harbor % echo $CLAUDE_CONFIG_DIR');
  expect(at).toBeGreaterThanOrEqual(0);
  // The echo printed an empty line: the next non-empty row is the next prompt.
  expect(lines[at + 1]).toMatch(/^harbor % echo "\[\$\{CLAUDE_CONFIG_DIR-unset\}\]"/);
  expect(await screenText(dock)).not.toContain('.claude-work');
  // The shell identifies as a MuxCode terminal of this session, not as the SDK.
  await typeInto(page, dock, 'echo "id=$MUXCODE_SESSION_ID ep=[${CLAUDE_CODE_ENTRYPOINT-none}]"');
  await expect.poll(() => screenText(dock)).toContain(`id=${defaultSession.id}ep=[none]`);
  await shoot(page, w, '02-default-shell');
});

test('dragging the divider resizes the dock; the height persists', async () => {
  const { page } = s;
  const handle = page.getByRole('separator', { name: 'Resize terminal' });
  await expect(handle).toBeVisible();
  const before = Number(await handle.getAttribute('aria-valuenow'));
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 60, { steps: 4 });
  await page.mouse.move(x, y - 120, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Number(await handle.getAttribute('aria-valuenow'))).toBe(before + 120);
  const dockHeight = (await page.getByTestId('terminal-dock').boundingBox())!.height;
  expect(dockHeight).toBeGreaterThan(before + 100);
  expect(await page.evaluate(() => (globalThis as unknown as { localStorage: { getItem(k: string): string | null } }).localStorage.getItem('muxcode.pane.terminalDock'))).toBe(String(before + 120));
  await shoot(page, w, '03-dock-resized');
});

test('⌘J (View › Toggle Terminal) hides the dock and brings it back with the shell still running', async () => {
  const { page, app } = s;
  const dock = page.getByTestId('terminal-dock');
  await clickMenu(app, 'View', 'Toggle Terminal');
  await expect(dock).toHaveCount(0);
  await expect(page.getByTestId('terminal-dock-collapsed')).toBeVisible();
  await shoot(page, w, '04-dock-hidden');
  await clickMenu(app, 'View', 'Toggle Terminal');
  await expect(page.getByTestId('terminal-dock')).toBeVisible();
  // Same pty: the earlier output is still on screen and the shell still answers.
  await expect.poll(() => screenText(page.getByTestId('terminal-dock'))).toContain('[unset]');
  await typeInto(page, page.getByTestId('terminal-dock'), 'echo toggled-$((6*7))');
  await expect.poll(() => screenText(page.getByTestId('terminal-dock'))).toContain('toggled-42');
});
