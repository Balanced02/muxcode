// Journey 3: permission requests. The fake CLI's `permission` scenario asks to Write fake-output.txt over the stdio permission tool;
// the inline prompt appears above the composer (the sidebar row says "Awaiting you"), "Allow" lets the tool run, "Deny" sends the
// denial back and Claude stops. A request the CLI marks default_to_no (TF 5.5; the fake's .fake-permission-flags) draws Deny first with
// no lasting answer, and ↵ never allows it.
import { expect, test } from '@playwright/test';
import { realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, assistantReply, conversation, createSessionViaApi, createWorld, disposeWorld, launch, sendMessage,
  setupAccountsViaApi, shoot, waitIdle, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let session: ConversationLite;

test.beforeAll(async () => {
  w = await createWorld('permission');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  w.fx.setScenario(w.defaultProfile, 'permission');
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Berth report' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('a Write request shows the inline permission prompt and marks the session as awaiting you', async () => {
  const { page } = s;
  await sendMessage(page, 'Write the berth report');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 20_000 });
  await expect(prompt).toContainText('Claude wants to create fake-output.txt');
  // The blocked path inside the project reads relative, like the tool rows; the absolute path is the tooltip.
  const blocked = path.join(realpathSync(w.repo), 'fake-output.txt');
  await expect(prompt.locator(`[title="${blocked}"]`)).toHaveText('fake-output.txt');
  await expect(prompt.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  // The CLI's suggestion (setMode acceptEdits) only lasts for the session: the button says so.
  await expect(prompt.getByRole('button', { name: 'Allow for this session' })).toBeVisible();
  await expect(prompt.getByRole('button', { name: /^Deny/ })).toBeVisible();
  // The Write diff preview shows the content Claude wants to write.
  await expect(prompt).toContainText('Written for: Write the berth report');

  const row = page.getByTestId('sidebar').locator(`[data-session-row="${session.id}"]`);
  await expect(row.locator('[data-mark]')).toHaveAttribute('data-mark', 'awaiting');
  await shoot(page, w, '01-permission-prompt');

  // The session runs with the stdio permission tool, so the CLI asks MuxCode instead of denying on its own.
  const run = w.fx.readInvocationLog(w.logFile).find((r) => r.argv.includes('--session-id') && r.argv.includes('--input-format'));
  expect(run?.argv.join(' ')).toContain('--permission-prompt-tool stdio');
  expect(run?.CLAUDE_CONFIG_DIR).toBeNull();
});

test('Allow runs the tool once and Claude finishes the turn', async () => {
  const { page } = s;
  const prompt = page.getByTestId('permission-prompt');
  await prompt.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(prompt).toHaveCount(0);
  await expect(assistantReply(page, 'Created fake-output.txt.')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  const write = page.locator('[data-tool="Write"]').first();
  await expect(write).toHaveAttribute('data-status', 'done');
  const row = page.getByTestId('sidebar').locator(`[data-session-row="${session.id}"]`);
  await expect(row.locator('[data-mark]')).not.toHaveAttribute('data-mark', 'awaiting');
  await shoot(page, w, '02-allowed');

  // "Allow once": the CLI got a plain allow (no permission-mode change), so the next Write asks again.
  const transcript = (await conversation(page, session.id)).segments[0]!.transcriptPath;
  const results = w.fx.readJsonl(transcript).filter((r) => r.type === 'user' && Array.isArray(r.message?.content) && r.message.content[0]?.type === 'tool_result');
  expect(results).toHaveLength(1);
  expect(JSON.stringify(results[0].message.content)).toContain('File created successfully at:');
});

test('Deny refuses the tool; Claude acknowledges and the tool row shows it was denied', async () => {
  const { page } = s;
  await sendMessage(page, 'Write the berth report again');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 20_000 });
  await expect(prompt).toContainText('Written for: Write the berth report again');
  await prompt.getByRole('button', { name: /^Deny/ }).click();
  await expect(prompt).toHaveCount(0);
  await expect(assistantReply(page, "Understood, I won't write the file.")).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  await expect(page.locator('[data-tool="Write"][data-status="denied"]')).toHaveCount(1);
  await expect(page.locator('[data-tool="Write"][data-status="done"]')).toHaveCount(1);
  await shoot(page, w, '03-denied');

  const transcript = (await conversation(page, session.id)).segments[0]!.transcriptPath;
  const results = w.fx.readJsonl(transcript).filter((r) => r.type === 'user' && Array.isArray(r.message?.content) && r.message.content[0]?.type === 'tool_result');
  expect(results).toHaveLength(2);
  expect(results[1].message.content[0].is_error).toBe(true);
  expect(JSON.stringify(results[1].message.content)).toContain('The user denied this tool use.');
});

test('keyboard: esc denies a pending request from the composer', async () => {
  const { page } = s;
  await sendMessage(page, 'One more report');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 20_000 });
  await page.getByRole('textbox', { name: 'Message Claude' }).focus();
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(page.locator('[data-tool="Write"][data-status="denied"]')).toHaveCount(2, { timeout: 20_000 });
  await waitIdle(page);
});

test('a request Claude Code asks to have confirmed deliberately (default_to_no): Deny first, ↵ leaves it waiting, esc denies, a click allows', async () => {
  const { page } = s;
  const flags = path.join(w.defaultProfile, '.fake-permission-flags');
  writeFileSync(flags, 'default_to_no');
  try {
    await sendMessage(page, 'Write the deliberate report');
    const prompt = page.getByTestId('permission-prompt');
    await expect(prompt).toBeVisible({ timeout: 20_000 });
    // Only Allow and Deny, Deny first; the CLI's setMode suggestion arrived too, but main keeps none on a suppressed request.
    await expect(prompt.getByRole('button', { name: /^(Allow|Deny)/ })).toHaveText([/^Deny/, /^Allow$/]);
    await expect(prompt.getByRole('button', { name: /Always allow|for this session/ })).toHaveCount(0);
    await expect(prompt.getByRole('button', { name: 'Allow', exact: true })).not.toHaveAttribute('aria-keyshortcuts', /.+/);
    await expect(prompt).toContainText('Claude Code asks you to confirm this one deliberately.');
    await shoot(page, w, '04-deliberate');

    // ↵ in the empty composer approves nothing: the card is still waiting.
    const box = page.getByRole('textbox', { name: 'Message Claude' });
    await box.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await expect(prompt).toBeVisible();
    await expect(box).toHaveValue('');
    await expect(page.locator('[data-tool="Write"][data-status="done"]')).toHaveCount(1);
    // esc still denies.
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    await expect(page.locator('[data-tool="Write"][data-status="denied"]')).toHaveCount(3, { timeout: 20_000 });
    await waitIdle(page);

    // A click on Allow runs it.
    await sendMessage(page, 'Write the deliberate report again');
    await expect(prompt).toBeVisible({ timeout: 20_000 });
    await prompt.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(prompt).toHaveCount(0);
    await expect(page.locator('[data-tool="Write"][data-status="done"]')).toHaveCount(2, { timeout: 20_000 });
    await waitIdle(page);
  } finally {
    rmSync(flags, { force: true });
  }
});
