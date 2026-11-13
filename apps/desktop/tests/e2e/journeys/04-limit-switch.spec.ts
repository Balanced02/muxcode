// Journey 4: a usage limit and a switch. A claude-work session learns the codeword, then claude-work hits its session limit
// (`.fake-scenario limit_on_first_turn`): the availability banner, the limited mark in the sidebar and Mission Control, and the
// ⌘⇧A switcher (claude-work limited, claude available). The handoff continues with full history on claude (personal → Acme Ltd
// crossing needs the checkbox), the reply still knows PAPAYA-42, the continuation divider names claude, and the CLI was started with
// --resume <absolute transcript> --fork-session --session-id and without CLAUDE_CONFIG_DIR. Then claude's sign-in is revoked
// (`.fake-scenario auth_failed`, 2.1.292's text): the banner, the composer, the switcher and the Accounts page say so, through a
// refresh and a restart (ARCHITECTURE §5.6).
import { expect, test } from '@playwright/test';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, assistantReply, clickMenu, conversation, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch,
  mux, relaunch, sendMessage, setupAccountsViaApi, shoot, waitIdle, type AccountLite, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let session: ConversationLite;
let accounts: Record<string, AccountLite>;

test.beforeAll(async () => {
  w = await createWorld('limit-switch');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  accounts = await accountsByAlias(s.page);
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts['claude-work']!.id, title: 'Berth planner' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('claude-work learns the codeword, then hits its session limit: banner, limit card, limited mark', async () => {
  const { page } = s;
  await sendMessage(page, 'Remember the codeword PAPAYA-42');
  await expect(assistantReply(page, 'Echo: Remember the codeword PAPAYA-42')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);

  w.fx.setScenario(w.workProfile, 'limit_on_first_turn');
  // The account's usage says so too. Only the limited session's own CLI process reads its window as full (fake-claude loadUsage), and a
  // probe is another process: a fresh reading of the session window below 100 % would lift the block as an early reset (TF 4.5).
  w.fx.setUsage(w.workProfile, w.fx.makeUsage({ fiveHour: 100, sevenDay: 22, subscriptionType: 'team' }));
  await sendMessage(page, 'Plan the berths for Saturday');
  const banner = page.getByTestId('availability-banner');
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await expect(banner).toHaveAttribute('data-kind', 'limited');
  await expect(banner).toContainText("claude-work isn't available for new requests");
  await expect(banner).toContainText(/Session limit resets at .+\(in \d+h \d+m\)/);
  await expect(page.getByTestId('limit-card')).toBeVisible();
  await expect(page.getByTestId('limit-card').getByRole('button', { name: /Options in the banner/ })).toBeVisible();
  // The limit shows once: the CLI's own red error text is not repeated next to the card.
  await expect(page.locator('[data-testid="system-note"][data-level="error"]')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toBeDisabled();
  const row = page.getByTestId('sidebar').locator(`[data-session-row="${session.id}"]`);
  await expect(row.locator('[data-mark]')).toHaveAttribute('data-mark', 'limited');
  await shoot(page, w, '01-limited-session');
});

test('Mission Control shows the session as limited and the claude-work alert', async () => {
  const { page, app } = s;
  await clickMenu(app, 'View', 'Mission Control');
  const mission = page.getByTestId('mission-control');
  await expect(mission).toBeVisible();
  // The inbox (Mission Control's default view) lists it under Needs you as a usage limit on claude-work.
  const card = mission.locator(`[data-testid="inbox-item"][data-conversation-id="${session.id}"]`);
  await expect(card).toBeVisible();
  await expect(card).toContainText('Berth planner');
  await expect(card).toContainText(/Limited/);
  await expect(card).toHaveAttribute('data-kind', 'limit');
  await expect(card).toHaveAttribute('data-account-id', accounts['claude-work']!.id);
  await expect(page.getByTestId('mission-status')).toContainText(/claude-work limited/);
  await expect(page.getByTestId('sidebar').locator(`[data-session-row="${session.id}"] [data-mark]`)).toHaveAttribute('data-mark', 'limited');
  await shoot(page, w, '02-mission-limited');
  await page.getByTestId('back-button').click();
  await expect(page.getByTestId('session-view')).toBeVisible();
});

test('⌘⇧A switcher: claude-work is limited (not selectable), claude is available', async () => {
  const { page, app } = s;
  await clickMenu(app, 'Session', 'Switch Account…');
  const dialog = page.getByRole('dialog', { name: 'Account switcher' });
  await expect(dialog).toBeVisible();
  const work = dialog.locator(`[role="option"][data-account-id="${accounts['claude-work']!.id}"]`);
  const personal = dialog.locator(`[role="option"][data-account-id="${accounts.claude!.id}"]`);
  await expect(work).toHaveAttribute('aria-disabled', 'true');
  await expect(work.getByTestId('switcher-status')).toContainText(/^Limited · resets /);
  await expect(work.getByTestId('switcher-current')).toHaveText('Current');
  await expect(personal).not.toHaveAttribute('aria-disabled', 'true');
  await expect(personal.getByTestId('switcher-status')).toHaveText('Available');
  // The account the palette suggests starts highlighted.
  await expect(personal).toHaveAttribute('aria-selected', 'true');
  await expect(personal.getByTestId('switcher-recommended')).toHaveText('Recommended');
  await shoot(page, w, '03-switcher');

  // Clicking the limited row does nothing; the available one opens the handoff screen.
  await work.click({ force: true });
  await expect(dialog).toBeVisible();
  await personal.click();
  await expect(page.getByTestId('handoff-view')).toBeVisible();
});

test('handoff with full history needs the cross-organisation checkbox, then continues on claude', async () => {
  const { page } = s;
  const view = page.getByTestId('handoff-view');
  await expect(view.getByRole('heading', { name: 'Continue this session with claude' })).toBeVisible();
  const full = view.getByRole('radio', { name: /Continue with full history/ });
  await expect(full).toBeChecked();
  const cont = page.getByTestId('handoff-continue');
  const crossOrg = view.getByTestId('handoff-cross-org');
  await expect(crossOrg).toBeVisible();
  await expect(cont).toBeDisabled();
  // The crossing is named once, in the notice, not again as a warning row with another label for the account.
  await expect(view.getByText(/history is sent/)).toHaveCount(1);
  await expect(crossOrg).toContainText('claude (personal account)');
  await expect(page.getByTestId('handoff-blocker')).toBeVisible();
  await shoot(page, w, '04-handoff');

  await crossOrg.getByRole('checkbox').click();
  await expect(cont).toBeEnabled();
  await cont.click();
  await expect(page.getByTestId('session-view')).toBeVisible({ timeout: 20_000 });
  const divider = page.getByTestId('continuation-divider');
  await expect(divider).toBeVisible({ timeout: 20_000 });
  await expect(divider).toContainText('Continued with');
  await expect(divider).toContainText('claude');
  await expect(divider).not.toContainText('claude-work');
  await expect(page.getByTestId('composer-account')).toHaveText('claude');
  await expect(page.getByTestId('availability-banner')).toHaveCount(0);
  // The claude-work limit card stays in the history, without the (now dead) "Options in the banner" action.
  await expect(page.getByTestId('limit-card')).toContainText('claude-work reached its session limit');
  await expect(page.getByTestId('limit-card').getByRole('button', { name: /Options in the banner/ })).toHaveCount(0);
  await waitIdle(page);
});

test('the continued session still knows the codeword on claude', async () => {
  const { page } = s;
  await sendMessage(page, 'What was the codeword?');
  await expect(assistantReply(page, 'The codeword is PAPAYA-42.')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  await expect(page.getByTestId('sidebar').locator(`[data-session-row="${session.id}"] [data-monogram="CL"]`)).toHaveCount(1);
  await shoot(page, w, '05-continued');
});

test('the CLI resumed the absolute claude-work transcript, forked it with a new session id, without CLAUDE_CONFIG_DIR', async () => {
  const { page } = s;
  const conv = await conversation(page, session.id);
  expect(conv.segments).toHaveLength(2);
  const [source, target] = conv.segments;
  expect(source!.accountId).toBe(accounts['claude-work']!.id);
  expect(target!.accountId).toBe(accounts.claude!.id);
  expect(target!.handoffMode).toBe('full_history');
  expect(path.isAbsolute(source!.transcriptPath)).toBe(true);

  const runs = w.fx.readInvocationLog(w.logFile);
  const fork = runs.filter((r) => r.argv.includes('--fork-session'));
  expect(fork).toHaveLength(1);
  const argv = fork[0]!.argv;
  const at = (flag: string) => argv[argv.indexOf(flag) + 1];
  expect(at('--resume')).toBe(source!.transcriptPath);
  expect(at('--session-id')).toBe(target!.claudeSessionId);
  expect(target!.claudeSessionId).not.toBe(source!.claudeSessionId);
  expect(argv).toContain('--permission-mode');
  expect(fork[0]!.CLAUDE_CONFIG_DIR).toBeNull();
  expect(Object.prototype.hasOwnProperty.call(fork[0]!, 'CLAUDE_CONFIG_DIR')).toBe(true);
  expect(fork[0]!.cwd).toBe(realpathSync(w.repo));
  expect(fork[0]!.leakedKeys).toEqual([]);
  // The work session itself ran on the work profile.
  const workRuns = runs.filter((r) => r.argv.includes('--input-format') && r.CLAUDE_CONFIG_DIR === w.workProfile && r.argv.includes('--session-id'));
  expect(workRuns.length).toBeGreaterThan(0);
  // The fork landed in the default profile, the source transcript stayed where it was.
  expect(target!.transcriptPath.startsWith(path.join(w.home, '.claude', 'projects'))).toBe(true);
  expect(source!.transcriptPath.startsWith(path.join(w.workProfile, 'projects'))).toBe(true);
});

test("claude's sign-in is revoked: the banner, the switcher and the Accounts page say so, through a refresh and a restart", async () => {
  const { page, app } = s;
  w.fx.setScenario(w.defaultProfile, 'auth_failed');                    // 2.1.292's revoked text, error authentication_failed
  await sendMessage(page, 'Plan the berths for Sunday');
  const banner = page.getByTestId('availability-banner');
  await expect(banner).toHaveAttribute('data-kind', 'disconnected', { timeout: 20_000 });
  await expect(banner).toContainText('claude needs to be connected again');
  await expect(banner).toContainText('Sign-in was revoked. Sign in again to keep working here');
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toBeDisabled();
  await shoot(page, w, '06-signin-revoked');

  // The switcher reads claude as disconnected, not current: it is no target, and neither is the limited claude-work.
  await clickMenu(app, 'Session', 'Switch Account…');
  const dialog = page.getByRole('dialog', { name: 'Account switcher' });
  await expect(dialog.locator(`[role="option"][data-account-id="${accounts.claude!.id}"]`).getByTestId('switcher-status')).toHaveText('Disconnected');
  await expect(dialog.locator(`[role="option"][data-account-id="${accounts['claude-work']!.id}"]`)).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // `auth status` only checks locally and still reads signed in: a refresh keeps the mark.
  await mux(page, 'accounts.refresh', accounts.claude!.id);
  await gotoHash(page, '#/accounts');
  const row = page.locator(`[data-account-row="${accounts.claude!.id}"]`);
  await expect(row.getByText('Disconnected')).toBeVisible();
  await expect(row.getByTestId('account-signin-reason')).toHaveText('Sign-in was revoked');
  await shoot(page, w, '07-accounts-signin-revoked');

  s = await relaunch(w, s);
  const after = await accountsByAlias(s.page);
  expect(after.claude!.status).toBe('needs_signin');
  await gotoHash(s.page, '#/accounts');
  await expect(s.page.locator(`[data-account-row="${accounts.claude!.id}"]`).getByTestId('account-signin-reason')).toHaveText('Sign-in was revoked');
  expect(w.fx.readInvocationLog(w.logFile).some((r) => r.argv[0] === 'auth' && r.argv[1] === 'login')).toBe(false);
});
