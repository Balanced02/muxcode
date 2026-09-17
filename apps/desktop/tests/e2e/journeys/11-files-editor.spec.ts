// Journey 11: the Files tab as an editor. Open src/berths.ts in Monaco, type, ⌘S saves to disk (and the Changes panel shows the change),
// ⌘Z undoes through the app menu's Edit roles, a change on disk reloads an untouched tab, an edit that meets a change on disk gets the banner,
// ⌘F opens the editor's own find; New File typed in place, F2 rename and Move to Trash act on disk; ⌘W closes the tab (asking first when it
// has unsaved edits); closing the window with unsaved edits asks.
import { expect, test, type Locator } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, clickMenu, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, setupAccountsViaApi, shoot,
  type ConversationLite, type Launched, type ProjectLite, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let project: ProjectLite;
let session: ConversationLite;

const berths = () => path.join(w.repo, 'src', 'berths.ts');
const tab = (p: string): Locator => s.page.locator(`[data-testid="editor-tab"][data-path="${p}"]`);
const row = (p: string): Locator => s.page.locator(`[data-testid="files-list"] button[data-row="${p}"]`);
const lines = (): Locator => s.page.locator('[data-testid="code-editor"] .view-lines');

async function editorText(): Promise<string> {
  return s.page.evaluate(() => {
    // Runs in the renderer; globalThis is window there (the node tsconfig has no DOM lib). Monaco renders spaces as no-break spaces.
    type El = { textContent: string | null; querySelectorAll(selector: string): Iterable<El> };
    const doc = (globalThis as unknown as { document: { querySelector(selector: string): El | null } }).document;
    const view = doc.querySelector('[data-testid="code-editor"] .view-lines');
    return [...(view?.querySelectorAll('.view-line') ?? [])].map((l) => (l.textContent ?? '').replace(/\u00a0/g, ' ')).join('\n');
  });
}

test.beforeAll(async () => {
  w = await createWorld('files-editor');
  s = await launch(w);
  // With unsaved edits the window refuses to unload (UnsavedChangesGuard shows MuxCode's own dialog); Electron shows no browser dialog,
  // so Playwright must not try to dismiss one.
  s.page.on('dialog', () => undefined);
  await setupAccountsViaApi(s.page);
  project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts['claude']!.id, title: 'Berth edits' });
});

test.afterAll(async () => {
  // A failed step can leave unsaved edits, which would keep the window open: close it regardless.
  await s?.app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.on('will-prevent-unload', (e) => e.preventDefault());
  }).catch(() => undefined);
  await s?.app.close();
  disposeWorld(w);
});

test('a file opens in the editor; typing marks it unsaved; ⌘S saves to disk and the Changes panel shows it', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${session.id}/files`);
  await row('src').click();
  await row('src/berths.ts').click();
  await expect(tab('src/berths.ts')).toBeVisible();
  await expect(lines()).toContainText('export function freeBerths', { timeout: 20_000 });
  await expect(page.getByTestId('editor-status')).toContainText('TypeScript');

  await page.locator('[data-testid="code-editor"] .view-lines').click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type("export const DOCK = 'A';");
  await expect(tab('src/berths.ts')).toHaveAttribute('data-dirty', 'true');
  await expect(page.getByTestId('editor-status')).toContainText('Unsaved');
  await shoot(page, w, '01-editing');
  await page.keyboard.press('Meta+S');
  await expect(tab('src/berths.ts')).not.toHaveAttribute('data-dirty', 'true');
  expect(readFileSync(berths(), 'utf8')).toContain("export const DOCK = 'A';");
  await expect(page.getByTestId('right-panel').getByText('berths.ts')).toBeVisible({ timeout: 15_000 });

  // Monaco handles ⌘Z before the Edit menu's undo role; typing undoes a word or so at a time.
  for (let i = 0; i < 12 && (await editorText()).includes('DOCK'); i++) await page.keyboard.press('Meta+Z');
  await expect.poll(editorText).not.toContain('DOCK');
  await expect(tab('src/berths.ts')).toHaveAttribute('data-dirty', 'true');
  await page.keyboard.press('Meta+S');
  await expect(tab('src/berths.ts')).not.toHaveAttribute('data-dirty', 'true');
  expect(readFileSync(berths(), 'utf8')).not.toContain('DOCK');

  await page.keyboard.press('Meta+F');                                           // the editor's own find, not Search sessions
  await expect(page.locator('[data-testid="code-editor"] .find-widget.visible')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('a change on disk reloads an untouched tab; an edited one gets the banner and can take the disk version', async () => {
  const { page } = s;
  writeFileSync(berths(), "export const edited = 'by Claude';\n");
  await expect.poll(editorText, { timeout: 15_000 }).toContain("export const edited = 'by Claude';");
  await expect(tab('src/berths.ts')).not.toHaveAttribute('data-dirty', 'true');

  await lines().click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type('// mine');
  await expect(tab('src/berths.ts')).toHaveAttribute('data-dirty', 'true');
  writeFileSync(berths(), "export const edited = 'again';\n");
  const banner = page.getByTestId('editor-conflict');
  await expect(banner).toContainText('Changed on disk while you were editing.', { timeout: 15_000 });
  await shoot(page, w, '02-conflict');
  await banner.getByRole('button', { name: 'Use the version on disk' }).click();
  await expect.poll(editorText).toContain("export const edited = 'again';");
  await expect(banner).toHaveCount(0);
  await expect(tab('src/berths.ts')).not.toHaveAttribute('data-dirty', 'true');
});

test('New File is typed in place and saved; F2 renames it; Move to Trash removes it; the tabs follow', async () => {
  const { page } = s;
  await page.getByRole('button', { name: 'New file' }).click();
  const name = page.getByRole('textbox', { name: 'New file name' });
  await name.fill('docs/notes.md');                                             // into the selected file's folder, src
  await name.press('Enter');
  await expect(tab('src/docs/notes.md')).toBeVisible();
  expect(existsSync(path.join(w.repo, 'src', 'docs', 'notes.md'))).toBe(true);
  await lines().click();
  await page.keyboard.type('# Notes');
  await page.keyboard.press('Meta+S');
  await expect(tab('src/docs/notes.md')).not.toHaveAttribute('data-dirty', 'true');
  expect(readFileSync(path.join(w.repo, 'src', 'docs', 'notes.md'), 'utf8')).toBe('# Notes');

  await row('src/docs/notes.md').focus();
  await page.keyboard.press('F2');
  const rename = page.getByRole('textbox', { name: 'Rename notes.md' });
  await rename.fill('guide.md');
  await rename.press('Enter');
  await expect(tab('src/docs/guide.md')).toBeVisible();
  expect(existsSync(path.join(w.repo, 'src', 'docs', 'guide.md'))).toBe(true);
  expect(existsSync(path.join(w.repo, 'src', 'docs', 'notes.md'))).toBe(false);

  await row('src/docs/guide.md').click({ button: 'right' });
  await shoot(page, w, '03-context-menu');
  await page.getByRole('menuitem', { name: /Move to Trash/ }).click();
  await page.getByRole('dialog', { name: 'Move “guide.md” to the Trash?' }).getByRole('button', { name: 'Move to Trash' }).click();
  await expect(tab('src/docs/guide.md')).toHaveCount(0);
  await expect.poll(() => existsSync(path.join(w.repo, 'src', 'docs', 'guide.md'))).toBe(false);
});

test('⌘W closes the tab (asking first with unsaved edits); closing the window with unsaved edits asks too', async () => {
  const { page } = s;
  await row('README.md').click();
  await expect(tab('README.md')).toBeVisible();
  await lines().click();
  await clickMenu(s.app, 'File', 'Close Tab');                                  // ⌘W
  await expect(tab('README.md')).toHaveCount(0);
  await expect(page.getByTestId('files-list')).toBeVisible();                   // the window is still there

  await row('README.md').click();
  await lines().click();
  await page.keyboard.type('scratch ');
  await expect(tab('README.md')).toHaveAttribute('data-dirty', 'true');
  void page.evaluate(() => (globalThis as unknown as { close(): void }).close());
  const ask = page.getByRole('dialog', { name: 'Save your changes before closing?' });
  await expect(ask).toBeVisible();
  await expect(ask.getByTestId('unsaved-files')).toContainText('README.md');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);

  await lines().click();
  await clickMenu(s.app, 'File', 'Close Tab');
  const save = page.getByRole('dialog', { name: 'Save changes to “README.md”?' });
  await expect(save).toBeVisible();
  await save.getByRole('button', { name: "Don't Save" }).click();
  await expect(tab('README.md')).toHaveCount(0);
  expect(readFileSync(path.join(w.repo, 'README.md'), 'utf8')).not.toContain('scratch');
});
