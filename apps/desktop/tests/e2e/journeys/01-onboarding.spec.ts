// Journey 1: first launch. The scan finds both profiles (aliases claude / claude-work, git identity, the Harbor project), they are
// imported, a third account is added through the OAuth sign-in dialog (fake `auth login` completes on a timer) and named
// claude-client WITHOUT installing a shell alias, and Finish setup lands on Home.
import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_EMAIL, WORK_EMAIL, createWorld, disposeWorld, launch, readJsonMaybe, shoot, stubbedCalls, type AccountLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;

test.beforeAll(async () => {
  w = await createWorld('onboarding');
  s = await launch(w, { FAKE_LOGIN_AUTO_COMPLETE_MS: '1200', FAKE_LOGIN_EMAIL: 'client@example.com', FAKE_LOGIN_ORG_TYPE: 'claude_pro' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('discovery lists Claude Code, both accounts (claude, claude-work), the git identity and the Harbor project', async () => {
  const { page } = s;
  const onboarding = page.getByTestId('onboarding');
  await expect(onboarding).toContainText("Let's set up MuxCode");
  await expect(onboarding).toContainText(DEFAULT_EMAIL, { timeout: 20_000 });
  await expect(onboarding).toContainText(WORK_EMAIL);
  await expect(onboarding).toContainText('Default profile · ~/.claude');
  await expect(onboarding).toContainText('alias claude-work in ~/.zshrc');
  await expect(onboarding).toContainText('Alex · alex@example.com');
  await expect(onboarding).toContainText('1 in ~/Projects');
  await expect(onboarding).toContainText('v2.1.322');

  // Every check shows its badge once the reveal finished; Continue unlocks then.
  const continueButton = page.getByRole('button', { name: /^Continue/ });
  await expect(continueButton).toBeEnabled({ timeout: 10_000 });

  // The proposed aliases are listed in the advanced details (one section per profile).
  await page.getByRole('button', { name: 'Show advanced details' }).click();
  const advanced = page.locator('#onboarding-advanced');
  await expect(advanced.locator('h3', { hasText: /^claude$/ })).toHaveCount(1);
  await expect(advanced.locator('h3', { hasText: /^claude-work$/ })).toHaveCount(1);
  await expect(advanced).toContainText(path.join(w.home, '.claude-work'));
  await expect(advanced).toContainText('CLAUDE_CONFIG_DIR unset (~/.claude)');
  await shoot(page, w, '01-discovery');
  await page.getByRole('button', { name: 'Hide advanced details' }).click();
  await continueButton.click();
});

test('import step prefills the aliases claude and claude-work; importing writes both accounts', async () => {
  const { page } = s;
  await expect(page.getByText('2 accounts detected')).toBeVisible();
  const cards = page.getByTestId('import-card');
  await expect(cards).toHaveCount(2);
  const aliasOf = (email: string) => cards.filter({ hasText: email }).getByRole('textbox', { name: 'Alias' });
  await expect(aliasOf(DEFAULT_EMAIL)).toHaveValue('claude');
  await expect(aliasOf(WORK_EMAIL)).toHaveValue('claude-work');
  await expect(cards.filter({ hasText: WORK_EMAIL })).toContainText('alias claude-work in ~/.zshrc');
  await shoot(page, w, '02-import');

  await page.getByRole('button', { name: /^Use these accounts/ }).click();
  await expect(page.getByRole('heading', { name: 'Connect your Claude accounts' })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => readJsonMaybe<{ accounts: AccountLite[] }>(path.join(w.userData, 'accounts.json'))?.accounts
    .map((a) => [a.alias, a.configDir]).sort()).toEqual([['claude', null], ['claude-work', w.workProfile]]);
  await expect(page.getByTestId('connect-row')).toHaveCount(2);
});

test('Connect another account: sign-in dialog, Name this account claude-client, no shell alias installed', async () => {
  const { page, app } = s;
  const zshrcBefore = readFileSync(path.join(w.home, '.zshrc'), 'utf8');
  await page.getByRole('button', { name: 'Connect another account' }).click();
  const dialog = page.getByTestId('signin-dialog');
  await expect(dialog).toHaveAttribute('data-step', 'intro');
  await shoot(page, w, '03-signin-intro');
  await dialog.getByRole('button', { name: /^Continue/ }).click();

  // Waiting for the browser: the sign-in link arrives, the fake CLI completes the OAuth callback on its own.
  await expect(dialog).toHaveAttribute('data-step', /waiting|naming/);
  await expect(dialog).toHaveAttribute('data-step', 'naming', { timeout: 20_000 });
  const alias = dialog.getByRole('textbox', { name: 'Alias' });
  await expect(alias).not.toHaveValue('');
  await dialog.getByRole('group', { name: 'Examples' }).getByRole('button', { name: 'claude-client', exact: true }).click();
  await expect(alias).toHaveValue('claude-client');

  // The shell alias offer is shown but stays off; its preview line names the new alias.
  const shellAlias = dialog.getByTestId('shell-alias');
  await expect(shellAlias).toBeVisible();
  const checkbox = shellAlias.getByRole('checkbox');
  await expect(checkbox).not.toBeChecked();
  await expect(shellAlias.getByLabel('Line added to your shell file')).toContainText("alias claude-client='CLAUDE_CONFIG_DIR=");
  await shoot(page, w, '04-signin-naming');

  await dialog.getByRole('button', { name: 'Add account' }).click();
  await expect(dialog.getByTestId('signin-success')).toContainText('claude-client is connected');
  await expect(dialog.getByTestId('signin-success')).toContainText('client@example.com');
  await expect(dialog.getByTestId('signin-success')).not.toContainText('Open a new terminal');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('signin-dialog')).toHaveCount(0);

  const rows = page.getByTestId('connect-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'claude-client' })).toContainText('client@example.com');
  await shoot(page, w, '05-connect');

  // No alias line was appended, no browser was opened, and the new profile lives in a dir MuxCode created.
  expect(readFileSync(path.join(w.home, '.zshrc'), 'utf8')).toBe(zshrcBefore);
  expect((await stubbedCalls(app)).opened).toEqual([]);
  const clientOf = () => readJsonMaybe<{ accounts: (AccountLite & { shellAlias?: unknown })[] }>(path.join(w.userData, 'accounts.json'))
    ?.accounts.find((a) => a.alias === 'claude-client');
  await expect.poll(clientOf).toBeDefined();
  const client = clientOf();
  expect(client!.configDir).toMatch(new RegExp(`^${w.home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.claude-`));
  expect(existsSync(path.join(client!.configDir!, '.claude.json'))).toBe(true);
  expect(client!.shellAlias ?? null).toBeNull();

  // The login ran through the recipe: `auth login` with the new CLAUDE_CONFIG_DIR, no leaked CLAUDE*/ANTHROPIC_* keys.
  const runs = w.fx.readInvocationLog(w.logFile);
  const login = runs.filter((r) => r.argv[0] === 'auth' && r.argv[1] === 'login');
  expect(login).toHaveLength(1);
  expect(login[0]!.CLAUDE_CONFIG_DIR).toBe(client!.configDir);
  expect(runs.every((r) => r.leakedKeys.length === 0 && r.hasHome)).toBe(true);
});

test('Finish setup routes Home with the three accounts', async () => {
  const { page } = s;
  await page.getByRole('button', { name: /^Finish setup/ }).click();
  await expect(page.getByTestId('onboarding')).toHaveCount(0);
  await expect(page.getByTestId('home-view')).toBeVisible();
  const rail = page.getByTestId('home-rail');
  await expect(rail.getByTestId('account-row')).toHaveCount(3);
  for (const alias of ['claude', 'claude-work', 'claude-client']) await expect(rail).toContainText(alias);
  // Recent activity names the new account by the alias it was given in Name this account, not the proposal from before.
  await expect(rail).toContainText('Connected claude-client');
  await expect(rail).not.toContainText('claude-example');
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect.poll(() => readJsonMaybe<{ onboardingComplete: boolean }>(path.join(w.userData, 'settings.json'))?.onboardingComplete).toBe(true);
  await shoot(page, w, '06-home');
});
