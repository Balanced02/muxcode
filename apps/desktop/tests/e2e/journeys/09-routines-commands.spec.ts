// Journey 9: the "/" menu lists the Harbor repo's own commands and skills before its session has started (a commands probe, no session
// process), then Routines: create one on the Routines page, Run now opens a new session that answers the instructions, an every-minute
// schedule fires on the clock, pausing is saved, and Delete asks first while the sessions of earlier runs stay.
import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, assistantReply, composer, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux,
  readJsonMaybe, setupAccountsViaApi, shoot, type Launched, type ProjectLite, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

const INSTRUCTIONS = 'Summarise the pull requests opened since yesterday';

let w: World;
let s: Launched;
let project: ProjectLite;

const routineCard = () => s.page.getByTestId('routine').filter({ hasText: 'Morning PR summary' });

async function openRoutines() {
  await s.page.getByTestId('sidebar').getByRole('button', { name: /^Routines/ }).click();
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
  await card.getByRole('button', { name: /History/ }).click();
  await shoot(page, w, '05-routine-history');

  type Saved = { routines: { name: string; enabled: boolean; schedule: unknown; runs: { trigger: string; status: string }[] }[] };
  await expect.poll(() => readJsonMaybe<Saved>(path.join(w.userData, 'routines.json'))?.routines[0]?.enabled, { timeout: 10_000 }).toBe(false);
  const saved = readJsonMaybe<Saved>(path.join(w.userData, 'routines.json'))!.routines[0]!;
  expect(saved).toMatchObject({ name: 'Morning PR summary', schedule: { kind: 'cron', expression: '* * * * *' } });
  expect(saved.runs.map((r) => `${r.trigger}:${r.status}`)).toEqual(['schedule:started', 'manual:started']);
});

test('Delete asks first; the sessions from its runs stay', async () => {
  const { page } = s;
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
});
