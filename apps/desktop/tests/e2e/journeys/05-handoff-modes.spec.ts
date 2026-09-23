// Journey 5: the other two handoff modes. "Continue with summary" starts a fresh session on claude-work whose first message is the
// (edited) handoff summary with its PROJECT / OBJECTIVE / DECISIONS / NEXT sections, shown in the transcript as a collapsed
// "Handoff summary" card. "Start clean" then continues on claude with an empty session: no history, and nothing sent at all
// until the owner types.
import { expect, test } from '@playwright/test';
import { existsSync, realpathSync } from 'node:fs';
import {
  accountsByAlias, addProjectViaApi, assistantReply, clickMenu, conversation, createSessionViaApi, createWorld, disposeWorld, launch, mux,
  sendMessage, setupAccountsViaApi, shoot, userTexts, waitIdle, type AccountLite, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

const PREAMBLE = 'Continuing a session from another account. Handoff summary:';
const EDITED_NEXT = 'Confirm the Saturday berth plan with the harbour master.';

let w: World;
let s: Launched;
let session: ConversationLite;
let accounts: Record<string, AccountLite>;

test.beforeAll(async () => {
  w = await createWorld('handoff-modes');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  accounts = await accountsByAlias(s.page);
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Saturday berth plan' });
  await sendMessage(s.page, 'Plan the Saturday berth schedule for the marina');
  await expect(assistantReply(s.page, 'Echo: Plan the Saturday berth schedule for the marina')).toBeVisible({ timeout: 20_000 });
  await waitIdle(s.page);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

async function openHandoff(toAlias: string) {
  const { page, app } = s;
  await clickMenu(app, 'Session', 'Switch Account…');
  const dialog = page.getByRole('dialog', { name: 'Account switcher' });
  await expect(dialog).toBeVisible();
  await dialog.locator(`[role="option"][data-account-id="${accounts[toAlias]!.id}"]`).click();
  const view = page.getByTestId('handoff-view');
  await expect(view.getByRole('heading', { name: `Continue this session with ${toAlias}` })).toBeVisible();
  return view;
}

test('summary mode: the context card shows the sectioned, editable handoff summary', async () => {
  const { page } = s;
  const view = await openHandoff('claude-work');
  await view.getByRole('radio', { name: /Continue with summary/ }).click();
  const card = view.getByRole('region', { name: 'Context being carried forward' });
  await expect(card).toBeVisible();
  for (const label of ['PROJECT', 'OBJECTIVE', 'DECISIONS', 'NEXT']) await expect(card.getByLabel(label, { exact: true })).toBeVisible();
  await expect(card.getByLabel('PROJECT', { exact: true })).toHaveValue(/harbor — Branch main, 3 files modified\./);
  await expect(card.getByLabel('OBJECTIVE', { exact: true })).toHaveValue(/Saturday berth plan/);
  await expect(view.getByTestId('handoff-included-count')).toHaveText('6 of 6 included');
  await card.getByLabel('NEXT', { exact: true }).fill(EDITED_NEXT);
  await shoot(page, w, '01-summary-mode');
});

test('summary mode: continuing sends the summary sections as the first message on claude-work', async () => {
  const { page } = s;
  const view = page.getByTestId('handoff-view');
  const cont = page.getByTestId('handoff-continue');
  await expect(cont).toBeDisabled();   // personal → Acme Ltd needs the acknowledgement
  await view.getByTestId('handoff-cross-org').getByRole('checkbox').click();
  await cont.click();
  await expect(page.getByTestId('session-view')).toBeVisible({ timeout: 20_000 });

  const card = page.getByTestId('handoff-summary');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText('Handoff summary');
  await expect(card).toContainText('Context carried over from the previous account');
  const toggle = card.getByRole('button', { name: /Handoff summary/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(card).not.toContainText('OBJECTIVE');
  await expect(page.getByTestId('continuation-divider').last()).toContainText('claude-work');
  await expect(page.getByTestId('continuation-divider').last()).toContainText('from a summary');
  await waitIdle(page);
  await shoot(page, w, '02-summary-card-collapsed');
  await toggle.click();
  await expect(card).toContainText('PROJECT');
  await expect(card).toContainText(EDITED_NEXT);
  await shoot(page, w, '03-summary-card-open');

  const conv = await conversation(page, session.id);
  expect(conv.segments).toHaveLength(2);
  const seg = conv.segments[1]!;
  expect(seg.accountId).toBe(accounts['claude-work']!.id);
  expect(seg.handoffMode).toBe('summary');
  const [first, ...rest] = userTexts(w, seg.transcriptPath);
  expect(rest).toEqual([]);
  expect(first!.startsWith(PREAMBLE)).toBe(true);
  expect(first).toMatch(/\n\nPROJECT\nharbor — Branch main, 3 files modified\./);
  expect(first).toMatch(/\n\nOBJECTIVE\nSaturday berth plan/);
  expect(first).toContain('\n\nDECISIONS\n');
  expect(first).toContain(`\n\nNEXT\n${EDITED_NEXT}`);
  // The summary session is a new session on the work profile: no resume, no fork.
  const run = w.fx.readInvocationLog(w.logFile).find((r) => r.argv.includes(seg.claudeSessionId));
  expect(run?.CLAUDE_CONFIG_DIR).toBe(w.workProfile);
  expect(run?.argv).not.toContain('--resume');
  expect(run?.argv).not.toContain('--fork-session');
  expect(run?.cwd).toBe(realpathSync(w.repo));
});

test('clean mode: continuing on claude starts an empty session and sends nothing', async () => {
  const { page } = s;
  const view = await openHandoff('claude');
  await view.getByRole('radio', { name: /Start clean/ }).click();
  await expect(view.getByTestId('handoff-compact-context')).toContainText('No conversation context is carried forward');
  const crossOrg = view.getByTestId('handoff-cross-org');
  await expect(crossOrg).toContainText('continues under');
  // Starting clean sends no history: nothing on the screen says it does.
  await expect(view.getByText(/history is sent/)).toHaveCount(0);
  await crossOrg.getByRole('checkbox').click();
  await shoot(page, w, '04-clean-mode');
  await page.getByTestId('handoff-continue').click();
  await expect(page.getByTestId('session-view')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('continuation-divider')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByTestId('continuation-divider').last()).toContainText('clean start');
  await waitIdle(page);
  await expect(page.getByTestId('composer-account')).toHaveText('claude');
  const summaries = await mux<{ conversation: { id: string }; accountId?: string }[]>(page, 'projects.summaries');
  expect(summaries.find((x) => x.conversation.id === session.id)?.accountId).toBe(accounts.claude!.id);
  await expect(page.getByTestId('sidebar').locator(`[data-session-row="${session.id}"] [data-monogram]`)).toHaveAttribute('data-monogram', 'CL');
  await shoot(page, w, '05-clean-continued');

  const conv = await conversation(page, session.id);
  expect(conv.segments).toHaveLength(3);
  const seg = conv.segments[2]!;
  expect(seg.accountId).toBe(accounts.claude!.id);
  expect(seg.handoffMode).toBe('clean');
  // Nothing was sent, so the CLI never wrote a transcript for the new session.
  expect(existsSync(seg.transcriptPath)).toBe(false);
  const run = w.fx.readInvocationLog(w.logFile).find((r) => r.argv.includes(seg.claudeSessionId));
  expect(run?.CLAUDE_CONFIG_DIR).toBeNull();
  expect(run?.argv).not.toContain('--resume');

  // ...and the empty session works: the owner's first message is the only thing in it, with no trace of the old conversation.
  await sendMessage(page, 'Fix the header overlap');
  await expect(assistantReply(page, 'Echo: Fix the header overlap')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  expect(userTexts(w, seg.transcriptPath)).toEqual(['Fix the header overlap']);
  expect(JSON.stringify(w.fx.readJsonl(seg.transcriptPath))).not.toContain('Saturday berth schedule');
});
