// Journey 18: Mission Control's Inbox (DESIGN §6.8 Inbox) and the Agents tab's views (DESIGN §6.1 "Agents view styles").
// The fake CLI's `permission` scenario asks to Write fake-output.txt; ⌘O opens Mission Control on the Inbox, where the request sits under
// Needs you with how long it has waited (PermissionRequest.createdAt, stamped by MAIN when the can_use_tool request arrives). `a` allows it
// from the inbox once the card has been on screen DECISION_ARM_MS; the session finishes its turn and the decision shows under Cleared
// today. The Board toggle still shows the board. Then the `agents` scenario (a sub-agent + a three-phase workflow) fills the Agents tab:
// Graph (the default) draws the workflow's cards, and the view toggle switches to List. A request the CLI marks default_to_no (TF 5.5;
// the fake's .fake-permission-flags) has no `a`: the row reads `d`, and ↵ ↵ on its row denies rather than allows.
import { expect, test } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, assistantReply, clickMenu, conversation, createSessionViaApi, createWorld, disposeWorld, launch, mux,
  sendMessage, setupAccountsViaApi, shoot, waitIdle, type AccountLite, type ConversationLite, type Launched, type ProjectLite, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

/** inboxModel.DECISION_ARM_MS (350) plus room: a decision key only counts once the card has been on screen that long. */
const ARMED_AFTER_MS = 600;

interface SummaryLite {
  conversation: { id: string };
  status: string;
  live?: { phase: string; pendingPermissions: { requestId: string; toolName: string; createdAt?: number }[] };
}

let w: World;
let s: Launched;
let project: ProjectLite;
let accounts: Record<string, AccountLite>;
let session: ConversationLite;
/** Epoch ms around the moment the request reached MAIN: its createdAt must fall in between. */
let sentAt = 0;
let promptedAt = 0;

async function summaryOf(id: string): Promise<SummaryLite | undefined> {
  const list = await mux<SummaryLite[]>(s.page, 'projects.summaries');
  return list.find((x) => x.conversation.id === id);
}

test.beforeAll(async () => {
  w = await createWorld('mission-inbox');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  project = await addProjectViaApi(s.page, w.repo);
  accounts = await accountsByAlias(s.page);
  w.fx.setScenario(w.defaultProfile, 'permission');
  await createSessionViaApi(s.page, project.id, { accountId: accounts['claude-work']!.id, title: 'Tide tables' });
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Berth report' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('a waiting request: ⌘O opens the Inbox with it under Needs you and how long it has waited', async () => {
  const { page, app } = s;
  sentAt = Date.now();
  await sendMessage(page, 'Write the berth report');
  await expect(page.getByTestId('permission-prompt')).toBeVisible({ timeout: 20_000 });
  promptedAt = Date.now();

  // MAIN stamps the request as it arrives: the inbox's "waiting" and its oldest-first order read this, not a renderer clock.
  const pending = await summaryOf(session.id).then((x) => x?.live?.pendingPermissions ?? []);
  expect(pending).toHaveLength(1);
  expect(pending[0]!.toolName).toBe('Write');
  const createdAt = pending[0]!.createdAt;
  expect(typeof createdAt).toBe('number');
  expect(createdAt!).toBeGreaterThanOrEqual(sentAt);
  expect(createdAt!).toBeLessThanOrEqual(promptedAt);

  await clickMenu(app, 'View', 'Mission Control');
  const mission = page.getByTestId('mission-control');
  await expect(mission).toBeVisible();
  await expect(mission).toHaveAttribute('data-view', 'inbox');
  await expect(page.getByTestId('mission-inbox')).toBeVisible();
  await expect(page.getByTestId('inbox-need-count')).toHaveText('1');
  await expect(page.getByTestId('mission-view-needs')).toHaveText('1');

  const needs = page.getByTestId('inbox-queue').locator('[role="group"][data-section="needs"]');
  const row = needs.locator(`[data-testid="inbox-item"][data-conversation-id="${session.id}"]`);
  await expect(row).toHaveAttribute('data-kind', 'permission');
  await expect(row).toContainText('Berth report');
  await expect(row).toContainText('fake-output.txt');
  // The first thing that needs the owner is selected and holds focus, so the keys act on it without a click.
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toBeFocused();
  await expect(row.getByTestId('inbox-row-keys')).toContainText('a');
  await expect(row.getByTestId('inbox-row-keys')).toContainText('d');
  // The other session is idle, not in Needs you.
  await expect(page.getByTestId('inbox-queue').locator('[data-testid="inbox-item"][data-section="needs"]')).toHaveCount(1);

  const detail = page.getByTestId('inbox-detail');
  await expect(detail).toHaveAttribute('data-conversation-id', session.id);
  await expect(detail.getByTestId('inbox-kicker')).toContainText('Needs you');
  await expect(detail.getByTestId('inbox-action-card')).toHaveAttribute('data-kind', 'permission');
  await expect(detail.getByTestId('inbox-action-card')).toContainText('fake-output.txt');

  // "now" for the first 5 s, then whole seconds counted from createdAt.
  const age = row.getByTestId('inbox-item-age');
  await expect(age).toHaveText(/^(now|\d+s)$/);
  await expect(age).toHaveText(/^\d+s$/, { timeout: 15_000 });
  const shown = Number((await age.textContent())!.replace('s', ''));
  const expected = (Date.now() - createdAt!) / 1000;
  expect(Math.abs(shown - expected)).toBeLessThanOrEqual(2);
  await expect(detail.getByTestId('inbox-waiting')).toHaveText(/^waiting \d+s$/);
  await shoot(page, w, '01-inbox-needs-you');
});

test('`a` allows it from the inbox: the session finishes its turn and the decision moves to Cleared today', async () => {
  const { page } = s;
  const detail = page.getByTestId('inbox-detail');
  await expect(detail.getByTestId('inbox-action-card')).toBeVisible();
  await page.waitForTimeout(ARMED_AFTER_MS);
  await page.keyboard.press('a');

  const cleared = page.getByTestId('inbox-cleared');
  const entry = cleared.getByTestId('inbox-cleared-row');
  await expect(entry).toHaveCount(1, { timeout: 10_000 });
  await expect(entry).toContainText('Allowed');
  await expect(entry).toContainText('Write');
  await expect(entry).toContainText('fake-output.txt');
  await expect(entry).toContainText('Berth report');
  await expect(page.getByTestId('inbox-cleared-count')).toContainText('1 cleared today');
  await expect(page.getByTestId('inbox-need-count')).toHaveText('0');
  await expect(page.getByTestId('mission-view-needs')).toHaveCount(0);

  // Nothing else needs the owner: the selection clears, and the session's row has left Needs you with a "✓ allowed" tag.
  const row = page.getByTestId('inbox-queue').locator(`[data-testid="inbox-item"][data-conversation-id="${session.id}"]`);
  await expect(row).not.toHaveAttribute('data-section', 'needs', { timeout: 20_000 });
  await expect(row.getByTestId('inbox-just-cleared')).toHaveText('allowed');
  await expect(page.getByTestId('inbox-nothing-needs')).toBeVisible();

  // The CLI got the allow: the tool ran, Claude finished the turn, and the session is idle again.
  await expect.poll(async () => {
    const x = await summaryOf(session.id);
    return `${x?.live?.phase}/${x?.live?.pendingPermissions.length}`;
  }, { timeout: 20_000 }).toBe('idle/0');
  // The inbox follows once summaries.changed lands (throttled in MAIN, SUMMARIES_DEBOUNCE_MS): the finished turn leaves Running. The
  // harbor repo has uncommitted changes, so a clean turn reads "Ready to review".
  await expect(row).toHaveAttribute('data-section', 'review', { timeout: 10_000 });
  await expect(row).toHaveAttribute('data-kind', 'review');
  // (The fake CLI's Write only reports success; it never touches the disk.)
  const transcript = (await conversation(page, session.id)).segments[0]!.transcriptPath;
  const records = w.fx.readJsonl(transcript);
  const results = records.filter((r) => r.type === 'user' && Array.isArray(r.message?.content) && r.message.content[0]?.type === 'tool_result');
  expect(results).toHaveLength(1);
  expect(JSON.stringify(results[0].message.content)).toContain('File created successfully at:');
  const replies = records.filter((r) => r.type === 'assistant').map((r) => JSON.stringify(r.message?.content ?? ''));
  expect(replies.some((t) => t.includes('Created fake-output.txt.'))).toBe(true);
  await shoot(page, w, '02-cleared-today');

  // The Cleared today row selects the session again; "Open session" shows the finished turn.
  await entry.click();
  await expect(detail).toHaveAttribute('data-conversation-id', session.id);
  await detail.getByTestId('inbox-open-session').click();
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(page.getByTestId('session-title')).toHaveText('Berth report');
  await expect(assistantReply(page, 'Created fake-output.txt.')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  await expect(page.locator('[data-tool="Write"]').first()).toHaveAttribute('data-status', 'done');
});

test('the Board toggle still shows the board', async () => {
  const { page, app } = s;
  await clickMenu(app, 'View', 'Mission Control');
  const mission = page.getByTestId('mission-control');
  await expect(mission).toHaveAttribute('data-view', 'inbox');
  const views = page.getByRole('radiogroup', { name: 'Mission Control view' });
  await views.getByRole('radio', { name: 'Board' }).click();
  await expect(mission).toHaveAttribute('data-view', 'board');
  await expect(page.getByTestId('mission-board-view')).toBeVisible();
  await expect(page.getByTestId('mission-inbox')).toHaveCount(0);
  await expect(page.getByTestId('mission-column').first()).toBeVisible();
  await expect(page.getByTestId('mission-card').filter({ hasText: 'Berth report' })).toBeVisible();
  await expect(page.getByTestId('mission-card').filter({ hasText: 'Tide tables' })).toBeVisible();
  await shoot(page, w, '03-board');

  // And back: the Inbox keeps today's decision.
  await views.getByRole('radio', { name: /^Inbox/ }).click();
  await expect(mission).toHaveAttribute('data-view', 'inbox');
  await expect(page.getByTestId('inbox-cleared').getByTestId('inbox-cleared-row')).toHaveCount(1);
});

test('a request Claude Code asks to have confirmed deliberately (default_to_no): `a` does nothing, the row reads d, ↵ ↵ denies', async () => {
  const { page } = s;
  const flags = path.join(w.defaultProfile, '.fake-permission-flags');
  writeFileSync(flags, 'default_to_no');
  try {
    await mux(page, 'conversations.send', session.id, 'Write the deliberate report');
    const needs = page.getByTestId('inbox-queue').locator('[role="group"][data-section="needs"]');
    const row = needs.locator(`[data-testid="inbox-item"][data-conversation-id="${session.id}"]`);
    await expect(row).toHaveAttribute('data-kind', 'permission', { timeout: 20_000 });
    await row.click();
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await expect(row.getByTestId('inbox-row-keys')).toHaveText('d');
    const legend = page.getByTestId('inbox-legend');
    await expect(legend).toContainText('deny');
    await expect(legend).not.toContainText('allow');
    const card = page.getByTestId('inbox-detail').getByTestId('inbox-action-card');
    await expect(card.getByRole('button', { name: /Always allow|for this session/ })).toHaveCount(0);
    await expect(card).toContainText('Claude Code asks you to confirm this one deliberately.');
    await page.waitForTimeout(ARMED_AFTER_MS);
    await row.focus();
    await page.keyboard.press('a');
    await page.waitForTimeout(400);
    await expect(row).toHaveAttribute('data-section', 'needs');
    await shoot(page, w, '03b-inbox-deliberate');

    // ↵ on the row goes to the card's primary action — Deny on this card — and a second ↵ presses it.
    await page.keyboard.press('Enter');
    await expect(card.getByTestId('inbox-deny')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('inbox-cleared').getByTestId('inbox-cleared-row').filter({ hasText: 'Denied' })).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(async () => {
      const x = await summaryOf(session.id);
      return `${x?.live?.phase}/${x?.live?.pendingPermissions.length}`;
    }, { timeout: 20_000 }).toBe('idle/0');
  } finally {
    rmSync(flags, { force: true });
  }
});

test('Agents tab: Graph draws the workflow\'s agents, and the view toggle switches to List', async () => {
  const { page } = s;
  w.fx.setScenario(w.workProfile, 'agents');
  await createSessionViaApi(page, project.id, { accountId: accounts['claude-work']!.id, title: 'Verify berths' });
  await sendMessage(page, 'Verify the berth changes');
  await expect(assistantReply(page, 'Started background work')).toBeVisible({ timeout: 20_000 });
  const pill = page.getByTestId('agents-pill');
  await expect(pill).toBeVisible({ timeout: 15_000 });
  await pill.click();

  const tab = page.getByTestId('agents-tab');
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute('data-view', 'graph');
  const graph = page.getByTestId('agents-graph');
  await expect(graph).toBeVisible();
  // The live workflow is the scope on screen: its running agent has a card (the done one may fold into "✓ 1 done").
  await expect(graph.getByTestId('agent-card').filter({ hasText: 'Add the repeat helper' })).toBeVisible();
  expect(await graph.getByTestId('agent-card').count()).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('agents-header')).toContainText('Verify');
  await shoot(page, w, '04-agents-graph');

  const views = page.getByRole('radiogroup', { name: 'Agents view' });
  await views.getByRole('radio', { name: /List/ }).click();
  await expect(tab).toHaveAttribute('data-view', 'list');
  await expect(page.getByTestId('agents-graph')).toHaveCount(0);
  const list = page.getByTestId('agents-list');
  await expect(list).toBeVisible();
  await expect(list.getByTestId('workflow-row')).toHaveCount(1);
  await expect(list.getByTestId('workflow-row')).toContainText('Verify');
  await expect(list.getByTestId('agent-row').filter({ hasText: 'Review the diff' })).toBeVisible();
  await shoot(page, w, '05-agents-list');

  // Back to Graph: the toggle is a two-way switch for this session.
  await views.getByRole('radio', { name: /Graph/ }).click();
  await expect(tab).toHaveAttribute('data-view', 'graph');
  await expect(page.getByTestId('agents-graph')).toBeVisible();
});
