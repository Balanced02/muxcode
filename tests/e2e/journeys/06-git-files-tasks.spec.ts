// Journey 6: the right panel and the Files / Git / Tasks tabs on a real repository. The Changes panel lists the harbor repo's
// uncommitted files with +/− counts, a row opens its diff (and the Git tab), committing shows the new commit's sha in a toast and
// clears the list; the Files tab browses and previews the tree; a TodoWrite turn (fake `todo` scenario) fills the Tasks tab.
import { expect, test } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, assistantReply, createSessionViaApi, createWorld, disposeWorld, git, launch, sendMessage,
  setupAccountsViaApi, shoot, waitIdle, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let session: ConversationLite;

test.beforeAll(async () => {
  w = await createWorld('git-files-tasks');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Availability check' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('the Changes panel lists the uncommitted files with status and +/− counts', async () => {
  const { page } = s;
  const panel = page.getByTestId('changes-panel');
  await expect(panel).toBeVisible();
  const rows = panel.getByTestId('changes-list').locator('button[data-path]');
  await expect(rows).toHaveCount(3, { timeout: 15_000 });
  const row = (p: string) => panel.locator(`button[data-path="${p}"]`);
  await expect(row('README.md')).toContainText('+5');
  await expect(row('README.md')).toContainText('−1');
  await expect(row('README.md')).toContainText('Modified');
  await expect(row('src/schedule.ts')).toContainText('+2');
  await expect(row('src/schedule.ts')).toContainText('−1');
  await expect(row('src/availability.ts')).toContainText('+3');
  await expect(panel.locator('header')).toContainText('3');
  await expect(panel.locator('header')).toContainText('+10');
  // The message starts empty (the session title is only offered), so Commit waits for one.
  await expect(panel.getByTestId('commit-box').getByRole('textbox', { name: 'Commit message' })).toHaveValue('');
  await expect(panel.getByTestId('commit-box').getByRole('button', { name: 'Commit 3 files' })).toBeDisabled();
  // The toolbar's Git tab carries the same count.
  await expect(page.getByRole('tab', { name: /Git/ })).toContainText('3');
  await shoot(page, w, '01-changes');
});

test('a change row opens its diff; "Open in Git tab" shows it in the Git tab', async () => {
  const { page } = s;
  await page.getByTestId('changes-panel').locator('button[data-path="README.md"]').click();
  const drawer = page.getByTestId('diff-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('diff-view')).toContainText('## Development');
  await expect(drawer.getByTestId('diff-view')).toContainText('Berth scheduling for small marinas and harbour masters.');
  await shoot(page, w, '02-diff-drawer');

  await drawer.getByRole('button', { name: 'Open in Git tab' }).click();
  const gitTab = page.getByTestId('git-tab');
  await expect(gitTab).toBeVisible();
  await expect(page.getByRole('tab', { name: /Git/ })).toHaveAttribute('aria-selected', 'true');
  await expect(gitTab.getByTestId('git-diff')).toContainText('## Development');
  // One commit box on screen: the right panel's steps aside for the Git tab's.
  await expect(page.getByTestId('commit-box')).toHaveCount(1);
  await shoot(page, w, '03-git-tab');
  await page.getByRole('tab', { name: /Chat/ }).click();
  await expect(page.getByTestId('diff-drawer')).toHaveCount(0);
});

test('committing shows the sha in a toast and clears the Changes list', async () => {
  const { page } = s;
  const panel = page.getByTestId('changes-panel');
  const box = panel.getByTestId('commit-box');
  const message = box.getByRole('textbox', { name: 'Commit message' });
  await message.fill('Document the development setup');
  await box.getByRole('button', { name: 'Commit 3 files' }).click();

  const toast = page.getByRole('status').filter({ hasText: 'Committed 3 files on main' });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  const sha = git(w, w.repo, ['rev-parse', '--short', 'HEAD']).trim();
  await expect(toast).toContainText(sha);
  await expect(toast).toContainText('Document the development setup');
  await expect(panel.getByTestId('changes-list').locator('button[data-path]')).toHaveCount(0, { timeout: 15_000 });
  await expect(panel).toContainText('No changes');
  await expect(panel).toContainText('Working tree clean on main');
  await shoot(page, w, '04-committed');

  expect(git(w, w.repo, ['log', '-1', '--format=%s']).trim()).toBe('Document the development setup');
  expect(git(w, w.repo, ['status', '--porcelain']).trim()).toBe('');
  expect(git(w, w.repo, ['show', '--name-only', '--format=', 'HEAD']).trim().split('\n').sort()).toEqual(['README.md', 'src/availability.ts', 'src/schedule.ts']);
  // Author is the git identity from the test gitconfig, never the machine's.
  expect(git(w, w.repo, ['log', '-1', '--format=%an <%ae>']).trim()).toBe('Alex <alex@example.com>');
});

test('the Files tab shows the project tree and opens a file in the editor', async () => {
  const { page } = s;
  await page.getByRole('tab', { name: /Files/ }).click();
  const list = page.getByTestId('files-list');
  const tree = list.getByRole('tree', { name: 'Files' });
  await expect(tree).toBeVisible();
  for (const name of ['README.md', 'package.json', 'src']) await expect(tree.locator(`button[data-row="${name}"]`)).toBeVisible();
  await expect(tree.locator('button[data-row=".git"]')).toHaveCount(0);
  const src = tree.locator('button[data-row="src"]');
  await expect(src).toHaveAttribute('aria-expanded', 'false');
  await src.click();
  await expect(src).toHaveAttribute('aria-expanded', 'true');
  const berths = tree.locator('button[data-row="src/berths.ts"]');
  await expect(berths).toBeVisible();
  await berths.click();
  await expect(page.locator('[data-testid="editor-tab"][data-path="src/berths.ts"]')).toBeVisible();
  await expect(page.locator('[data-testid="code-editor"] .view-lines')).toContainText('export function freeBerths', { timeout: 20_000 });
  await expect(page.getByTestId('editor-status')).toContainText('src/berths.ts');
  await shoot(page, w, '05-files-tab');

  // Filtering by name finds files in folders.
  await list.getByRole('textbox', { name: 'Filter files' }).fill('availability');
  await expect(list.getByRole('listbox', { name: 'Matching files' }).locator('[data-row="src/availability.ts"]')).toBeVisible();
});

test('a TodoWrite turn fills the transcript checklist and the Tasks tab', async () => {
  const { page } = s;
  w.fx.setScenario(w.defaultProfile, 'todo');
  await page.getByRole('tab', { name: /Chat/ }).click();
  await sendMessage(page, 'Plan the availability work');
  await expect(assistantReply(page, 'Task list ready: 1 done, 1 in progress, 1 to do.')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  const checklist = page.getByTestId('task-checklist').first();
  await expect(checklist).toBeVisible();
  await expect(checklist).toContainText('Add the availability check');
  const tasksTab = page.getByRole('tab', { name: /Tasks/ });
  await expect(tasksTab).toContainText('2');   // open tasks
  await shoot(page, w, '06-todo-transcript');

  await tasksTab.click();
  const tab = page.getByTestId('tasks-tab');
  await expect(tab).toBeVisible();
  await expect(tab).toContainText('1 of 3 completed');
  // An in-progress task reads as its activeForm, like Claude Code's own list.
  await expect(tab.locator('section[data-group="in_progress"]')).toContainText('Adding the availability check');
  await expect(tab.locator('section[data-group="pending"]')).toContainText('Update the README');
  await expect(tab.locator('section[data-group="completed"]')).toContainText('Read the berth schedule');
  await expect(tab.getByRole('progressbar', { name: 'Tasks completed' })).toHaveAttribute('aria-valuenow', '33');
  await shoot(page, w, '07-tasks-tab');
  // The same list over IPC (conversations.tasks = tasksFromItems).
  const tasks = await page.evaluate((id) => (globalThis as unknown as { mux: { conversations: { tasks(id: string): Promise<{ content: string; status: string }[]> } } }).mux.conversations.tasks(id), session.id);
  expect(tasks.map((t) => [t.content, t.status])).toEqual([
    ['Read the berth schedule', 'completed'], ['Add the availability check', 'in_progress'], ['Update the README', 'pending'],
  ]);
});
