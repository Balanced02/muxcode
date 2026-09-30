// Journey 9: the "/" menu lists the Harbor repo's own commands and skills before its session has started (a commands probe, no session
// process), then Routines: create one on the Routines page, Run now opens a new session that answers the instructions, that session is
// listed on the Runs tab rather than under Harbor (and Back returns there), an every-minute schedule fires on the clock, pausing is saved,
// Delete asks first while the sessions of earlier runs stay, a new routine can add a folder that is not a project yet, and a run's
// session is archived from its Runs row's menu (the sidebar row's, since the sidebar doesn't list it) and restored back onto the Runs tab.
import { expect, test } from '@playwright/test';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, assistantReply, composer, createSessionViaApi, createWorld, disposeWorld, git, gotoHash, launch, mux,
  readJsonMaybe, setPickDirectory, setupAccountsViaApi, shoot, sidebarRow, type Launched, type ProjectLite, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

const INSTRUCTIONS = 'Summarise the pull requests opened since yesterday';

let w: World;
let s: Launched;
let project: ProjectLite;

// RoutineService titles a run's session "<routine> · <date>".
const RUN_TITLE = /^Morning PR summary · /;

const routineCard = () => s.page.getByTestId('routine').filter({ hasText: 'Morning PR summary' });
const routinesRow = () => s.page.getByTestId('sidebar').getByRole('button', { name: /^Routines/ });

async function openRoutines() {
  await routinesRow().click();
  await expect(s.page.getByTestId('routines-view')).toBeVisible();
}

test.beforeAll(async () => {
  w = await createWorld('routines-commands');
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(w.repo, rel)), { recursive: true });
    writeFileSync(path.join(w.repo, rel), text);
  };
  write('.claude/commands/berth-report.md', '---\ndescription: Summarise berth availability for a week\nargument-hint: <week>\n---\nSummarise berth availability for $ARGUMENTS\n');
  write('.claude/commands/fe/build.md', '# Build the front end\n\nRun the build.\n');
  write('.claude/skills/deploy/SKILL.md', '---\nname: ship-it\ndescription: Deploy the app\n---\nDeploy it.\n');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  project = await addProjectViaApi(s.page, w.repo);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('the "/" menu lists the project\'s commands and skills before the session has run', async () => {
  const { page } = s;
  const accounts = await accountsByAlias(page);
  const conv = await createSessionViaApi(page, project.id, { accountId: accounts['claude-work']!.id, title: 'Berth planning' });
  await gotoHash(page, `#/s/${conv.id}`);
  await expect(page.getByTestId('session-view')).toBeVisible();
  await composer(page).fill('/');
  const menu = page.getByTestId('slash-popover');
  await expect(menu.getByRole('option').filter({ hasText: '/berth-report' })).toContainText('Summarise berth availability for a week (project)');
  await expect(menu.getByRole('option').filter({ hasText: '/berth-report' })).toContainText('<week>');
  await expect(menu.getByRole('option').filter({ hasText: '/ship-it' })).toContainText('Deploy the app (project)');
  await expect(menu.getByRole('option').filter({ hasText: '/compact' })).toBeVisible();
  // The probe's list carries CLI 2.1.284's `focus` built-in (TF 5.6); the menu never offers it — MuxCode shows the whole turn, so the
  // model must not be told the owner sees only its final message. "/fo" still matches /berth-report's description ("for a week").
  await composer(page).fill('/fo');
  await expect(menu.getByRole('option').filter({ hasText: '/berth-report' })).toBeVisible();
  await expect(menu.getByRole('option').filter({ hasText: '/focus' })).toHaveCount(0);
  await composer(page).fill('/fe');
  await expect(menu.getByRole('option').first()).toContainText('/fe:build');
  await expect(menu.getByRole('option').first()).toContainText('Build the front end (project)');
  await shoot(page, w, '01-project-commands');

  // Only probes ran: no session process (sessions always pass --permission-mode), and the commands probe added the repo with hooks off.
  const log = w.fx.readInvocationLog(w.logFile);
  expect(log.filter((l) => l.argv.includes('--permission-mode'))).toEqual([]);
  const probe = log.find((l) => l.argv.includes('--add-dir'));
  expect(probe?.argv).toContain('{"disableAllHooks":true}');
  expect(probe?.argv[probe.argv.indexOf('--add-dir') + 1]).toBe(project.path);
  expect(probe?.cwd).toBe(path.join(w.userData, 'probe'));
  await composer(page).press('Escape');
  await composer(page).fill('');
});

test('Routines: a new routine from the page; the dialog previews the schedule and refuses a bad cron', async () => {
  const { page } = s;
  await openRoutines();
  await expect(page.getByText('No routines yet')).toBeVisible();
  await page.getByTestId('routine-new').click();
  const dialog = page.getByRole('dialog', { name: 'New routine' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('routine-save')).toBeDisabled();
  await dialog.getByLabel('Name').fill('Morning PR summary');
  await dialog.getByLabel('Instructions').fill(INSTRUCTIONS);
  await dialog.getByRole('combobox', { name: 'Account' }).click();
  await page.getByRole('option', { name: 'claude-work' }).click();
  await expect(dialog.getByTestId('routine-schedule-preview')).toContainText('Weekdays at 9:00 AM · next run');
  await dialog.getByRole('radio', { name: 'Cron' }).click();
  await dialog.getByLabel('Cron expression').fill('0 9 * * MON');
  await expect(dialog.getByRole('alert')).toHaveText('“MON” isn\'t valid in the day of week field');
  await expect(dialog.getByTestId('routine-save')).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Weekdays' }).click();
  await expect(dialog.getByTestId('routine-save')).toBeEnabled();
  await shoot(page, w, '02-new-routine');
  await dialog.getByTestId('routine-save').click();
  await expect(dialog).toBeHidden();

  const card = routineCard();
  await expect(card).toContainText('Weekdays at 9:00 AM');
  await expect(card).toContainText(`${project.name} · claude-work`);
  await expect(card.getByTestId('routine-next')).toContainText('Next run');
  await expect(page.getByTestId('sidebar').getByRole('button', { name: /^Routines/ })).toContainText('1');
});

test('Run now starts a new session on the routine\'s account that answers the instructions', async () => {
  const { page } = s;
  const card = routineCard();
  await card.getByRole('button', { name: 'Run now' }).click();
  await expect(card.getByTestId('routine-run')).toContainText(/Started.*Run now/);
  await shoot(page, w, '03-routine-ran');
  await card.getByRole('button', { name: 'Open session' }).click();
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(assistantReply(page, `Echo: ${INSTRUCTIONS}`)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('composer-account')).toHaveText('claude-work');
  await shoot(page, w, '04-routine-session');
});

test("the run's session is on the Routines page's Runs tab, not under Harbor; Back returns to the Runs tab", async () => {
  const { page } = s;
  await openRoutines();
  await page.getByTestId('routines-tab-runs').click();
  await expect(page).toHaveURL(/#\/routines\/runs(\?|$)/);
  await expect(page.getByTestId('routines-tab-runs')).toHaveAttribute('aria-selected', 'true');
  const row = page.getByTestId('routine-runs').getByTestId('routine-run-row').filter({ hasText: RUN_TITLE });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`Morning PR summary · ${project.name} · claude-work · Run now`);
  await expect(row).toContainText('Idle');

  // Listed there only: Harbor's group keeps the session the owner started, not the routine's run (search can't find it either).
  const harbor = page.getByTestId('sidebar').locator(`section[data-project-group="${project.id}"]`);
  await expect(harbor).toContainText('Berth planning');
  await expect(sidebarRow(page, RUN_TITLE)).toHaveCount(0);
  await shoot(page, w, '05-routine-runs');

  await row.click();
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(assistantReply(page, `Echo: ${INSTRUCTIONS}`)).toBeVisible();
  // The session is not in a project group, so the sidebar's Routines row is the one selected.
  await expect(routinesRow()).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Meta+BracketLeft');
  await expect(page.getByTestId('routine-runs')).toBeVisible();
  await expect(page).toHaveURL(/#\/routines\/runs(\?|$)/);
});

test('an every-minute schedule fires on the clock; pausing stops it and is saved', async () => {
  test.setTimeout(200_000);
  const { page } = s;
  await openRoutines();
  const card = routineCard();
  await card.getByRole('button', { name: 'More actions for Morning PR summary' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit routine' });
  await dialog.getByRole('radio', { name: 'Cron' }).click();
  await dialog.getByLabel('Cron expression').fill('* * * * *');
  await expect(dialog.getByTestId('routine-schedule-preview')).toContainText('Every minute · next run');
  await dialog.getByTestId('routine-save').click();
  await expect(dialog).toBeHidden();

  // The next minute boundary, noticed by the 30 s check: a scheduled run.
  await expect(card.getByTestId('routine-run')).toContainText(/Started.*Scheduled/, { timeout: 150_000 });
  await card.getByRole('switch', { name: 'Pause Morning PR summary' }).click();
  await expect(card.getByTestId('routine-next')).toHaveText('Paused');
  // "All runs (N)": the Runs tab, filtered to this routine.
  await card.getByRole('button', { name: /^All runs \(\d+\)$/ }).click();
  const runs = page.getByTestId('routine-runs');
  await expect(runs).toBeVisible();
  await expect(runs.getByRole('combobox', { name: 'Show runs of' })).toContainText('Morning PR summary');
  await expect(runs.getByTestId('routine-run-row').filter({ hasText: RUN_TITLE })).toHaveCount(2);
  await shoot(page, w, '06-routine-runs-filtered');

  type Saved = { routines: { name: string; enabled: boolean; schedule: unknown; runs: { trigger: string; status: string }[] }[] };
  await expect.poll(() => readJsonMaybe<Saved>(path.join(w.userData, 'routines.json'))?.routines[0]?.enabled, { timeout: 10_000 }).toBe(false);
  const saved = readJsonMaybe<Saved>(path.join(w.userData, 'routines.json'))!.routines[0]!;
  expect(saved).toMatchObject({ name: 'Morning PR summary', schedule: { kind: 'cron', expression: '* * * * *' } });
  expect(saved.runs.map((r) => `${r.trigger}:${r.status}`)).toEqual(['schedule:started', 'manual:started']);
});

test('Delete asks first; the sessions from its runs stay', async () => {
  const { page } = s;
  await page.getByTestId('routines-tab-routines').click();
  const card = routineCard();
  await card.getByRole('button', { name: 'More actions for Morning PR summary' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete “Morning PR summary”?' });
  await expect(confirm).toContainText("It won't run again. Sessions from earlier runs stay.");
  await confirm.getByRole('button', { name: 'Delete routine' }).click();
  await expect(page.getByText('No routines yet')).toBeVisible();
  expect(await mux<unknown[]>(page, 'routines.list')).toEqual([]);
  const { conversations } = await mux<{ conversations: { title: string }[] }>(page, 'projects.sessions', project.id);
  expect(conversations.filter((c) => c.title.startsWith('Morning PR summary · '))).toHaveLength(2);
  // They stay on the Runs tab, as a deleted routine's runs (not back under Harbor).
  await page.getByTestId('routines-tab-runs').click();
  const rows = page.getByTestId('routine-runs').getByTestId('routine-run-row').filter({ hasText: RUN_TITLE });
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) await expect(row).toContainText('Deleted routine · ');
  await expect(sidebarRow(page, RUN_TITLE)).toHaveCount(0);
});

test('New routine can add a folder that is not a project yet: "Choose a folder…" adds it only on Create', async () => {
  const { page, app } = s;
  // A second scratch repository, not in MuxCode.
  const tempo = path.join(w.home, 'Projects', 'tempo');
  mkdirSync(tempo, { recursive: true });
  writeFileSync(path.join(tempo, 'README.md'), '# Tempo\n\nRehearsal scheduling for small ensembles.\n');
  git(w, tempo, ['init', '-q', '-b', 'main']);
  git(w, tempo, ['add', '-A']);
  git(w, tempo, ['commit', '-q', '-m', 'Initial commit'], { GIT_AUTHOR_DATE: '2026-09-12T10:00:00Z', GIT_COMMITTER_DATE: '2026-09-12T10:00:00Z' });

  await page.getByTestId('routines-tab-routines').click();
  await page.getByTestId('routine-new').click();
  const dialog = page.getByRole('dialog', { name: 'New routine' });
  await dialog.getByLabel('Name').fill('Rehearsal plan');
  await dialog.getByLabel('Instructions').fill("Draft next week's rehearsal plan");
  await dialog.getByRole('combobox', { name: 'Account' }).click();
  await page.getByRole('option', { name: 'claude-work' }).click();
  const projectSelect = dialog.getByRole('combobox', { name: 'Project' });
  await expect(projectSelect).toContainText(project.name);

  // A cancelled picker leaves the selection alone.
  await setPickDirectory(app, null);
  await projectSelect.click();
  await page.getByRole('option', { name: 'Choose a folder…' }).click();
  await expect(projectSelect).toContainText(project.name);
  await expect(dialog.getByTestId('routine-new-project')).toHaveCount(0);

  // A picked folder waits in the form: the trigger names it, a line says when it will be added, and nothing is added yet.
  await setPickDirectory(app, tempo);
  await projectSelect.click();
  await page.getByRole('option', { name: 'Choose a folder…' }).click();
  await expect(projectSelect).toContainText('tempo');
  await expect(dialog.getByTestId('routine-new-project')).toHaveText('“tempo” will be added to MuxCode when you create the routine.');
  expect((await mux<ProjectLite[]>(page, 'projects.list')).map((p) => p.id)).toEqual([project.id]);
  await shoot(page, w, '07-new-routine-folder');

  await dialog.getByTestId('routine-save').click();
  await expect(dialog).toBeHidden();
  const added = (await mux<ProjectLite[]>(page, 'projects.list')).find((p) => p.path === realpathSync(tempo));
  expect(added).toBeTruthy();
  await expect(page.getByTestId('sidebar').locator(`section[data-project-group="${added!.id}"]`)).toBeVisible();
  const card = page.getByTestId('routine').filter({ hasText: 'Rehearsal plan' });
  await expect(card).toContainText(`${added!.name} · claude-work`);
  const saved = await mux<{ name: string; projectId: string }[]>(page, 'routines.list');
  expect(saved.map((r) => [r.name, r.projectId])).toEqual([['Rehearsal plan', added!.id]]);
});

test("a run's session is archived from its Runs row's menu, and Restore puts it back on the Runs tab", async () => {
  const { page } = s;
  await page.getByTestId('routines-tab-runs').click();
  await expect(page).toHaveURL(/#\/routines\/runs(\?|$)/);
  const rows = page.getByTestId('routine-runs').getByTestId('routine-run-row').filter({ hasText: RUN_TITLE });
  await expect(rows).toHaveCount(2);
  const row = rows.first();
  const more = row.getByRole('button', { name: /^More actions for Morning PR summary · / });
  const title = (await more.getAttribute('aria-label'))!.replace(/^More actions for /, '');
  const menu = page.getByRole('menu', { name: 'Session actions' });

  // Right-click opens the sidebar row's menu, with the sidebar row's actions.
  await row.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toContainText([
    'Rename', 'Switch account…', 'Open in terminal', 'Copy resume command', 'Archive', 'Delete session and transcripts…',
  ]);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // The ⋯ shows on hover and opens the same menu; Archive keeps the page on the Runs tab, and the deleted routine's row goes.
  await row.hover();
  await more.click();
  await expect(menu).toBeVisible();
  await shoot(page, w, '08-routine-run-menu');
  await menu.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Archived “${title}”` })).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(/#\/routines\/runs(\?|$)/);
  type ArchivedLite = { conversation: { id: string; title: string; routineId?: string } };
  const archived = (await mux<ArchivedLite[]>(page, 'storage.archived')).find((a) => a.conversation.title === title);
  expect(archived?.conversation.routineId).toBeTruthy();

  // Settings › Storage restores it, and the notice names the list it is back in.
  await gotoHash(page, '#/settings');
  const archivedRow = page.getByTestId(`archived-row-${archived!.conversation.id}`);
  await expect(archivedRow).toBeVisible({ timeout: 15_000 });
  await archivedRow.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('status').filter({ hasText: "It's back on Routines › Runs. Nothing was started." })).toBeVisible();
  await openRoutines();
  await page.getByTestId('routines-tab-runs').click();
  await expect(rows).toHaveCount(2);
  await expect(sidebarRow(page, RUN_TITLE)).toHaveCount(0);
});
