// Journey 2: add the Harbor project through the folder picker, start sessions on claude-work (without and with a git worktree),
// send "Remember the codeword PAPAYA-42" and watch the reply stream in, check the sidebar row (under Harbor, CW badge, auto title),
// rename it by double-click and see the title survive a renderer reload.
import { expect, test } from '@playwright/test';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  addProjectViaApi, assistantReply, composer, conversation, createWorld, disposeWorld, git, launch, mux, readJsonMaybe, sendMessage,
  setPickDirectory, setupAccountsViaApi, shoot, sidebarRow, waitIdle, type ConversationLite, type Launched, type ProjectLite, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let project: ProjectLite;
let mainSession: ConversationLite;

test.beforeAll(async () => {
  w = await createWorld('project-session');
  // A visible streaming pace (one text delta per word).
  s = await launch(w, { FAKE_CLAUDE_DELAY_MS: '60' });
  await setupAccountsViaApi(s.page);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('Add project… adds Harbor from the folder picker and opens its overview', async () => {
  const { page, app } = s;
  await setPickDirectory(app, w.repo);
  await page.getByTestId('sidebar').getByRole('button', { name: 'Add project…' }).click();
  await expect(page.getByTestId('workspace-view')).toBeVisible();
  const projects = await mux<ProjectLite[]>(page, 'projects.list');
  expect(projects).toHaveLength(1);
  project = projects[0]!;
  expect(project.path).toBe(realpathSync(w.repo));
  expect(project.name.toLowerCase()).toBe('harbor');
  await expect(page.getByTestId('sidebar').locator(`section[data-project-group="${project.id}"]`)).toBeVisible();
  await expect(page.getByTestId('workspace-view')).toContainText('main');
  await shoot(page, w, '01-project-overview');
});

async function openNewSession(o: { account: string; name?: string; worktree?: boolean }) {
  const { page } = s;
  await page.getByTestId('sidebar').locator('button[data-new-session-anchor="top"]').click();
  const popover = page.getByTestId('new-session-popover');
  await expect(popover).toBeVisible();
  await expect(popover).toContainText(/in harbor/i);
  if (o.name) await popover.getByLabel('Session name').fill(o.name);
  if (o.worktree) {
    const box = popover.getByRole('checkbox');
    await expect(box).toBeEnabled({ timeout: 10_000 });
    await box.click();
    await expect(box).toBeChecked();
  }
  await popover.getByRole('combobox', { name: 'Account for this session' }).click();
  await page.getByRole('option', { name: new RegExp(`^${o.account}\\b`) }).click();
  await expect(popover.getByRole('combobox', { name: 'Account for this session' })).toContainText(o.account);
  return popover;
}

test('New session on claude-work (no worktree) opens the session with claude-work as its account', async () => {
  const { page } = s;
  const popover = await openNewSession({ account: 'claude-work' });
  await shoot(page, w, '02-new-session-popover');
  await popover.getByRole('button', { name: /^Create session/ }).click();
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(page.getByTestId('composer-account')).toHaveText('claude-work');
  await expect(composer(page)).toBeEnabled();
  const id = /#\/s\/([^/?]+)/.exec(page.url())?.[1];
  expect(id).toBeTruthy();
  mainSession = await conversation(page, id!);
  expect(mainSession.cwd).toBe(project.path);
  expect(mainSession.worktree).toBeUndefined();
});

test('sending "Remember the codeword PAPAYA-42" streams the reply in', async () => {
  const { page } = s;
  const prompt = 'Remember the codeword PAPAYA-42';
  const reply = `Echo: ${prompt}`;
  // Record every text the assistant turn shows while it streams.
  await page.evaluate(() => {
    const g = globalThis as any;
    g.__seen = [] as string[];
    g.__obs?.disconnect();
    g.__obs = new g.MutationObserver(() => {
      for (const el of g.document.querySelectorAll('[data-testid="assistant-turn"]')) {
        const t = String(el.textContent ?? '');
        if (t && g.__seen[g.__seen.length - 1] !== t) g.__seen.push(t);
      }
    });
    g.__obs.observe(g.document.body, { subtree: true, childList: true, characterData: true });
  });
  await sendMessage(page, prompt);
  // The user turn shows at once, the session runs (Stop shows beside the send button), then the reply completes.
  await expect(page.getByLabel('You').filter({ hasText: prompt })).toBeVisible();
  await expect(page.getByTestId('composer').getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(assistantReply(page, reply)).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  const seen = await page.evaluate(() => { const g = globalThis as any; g.__obs.disconnect(); return g.__seen as string[]; });
  const partial = seen.filter((t) => t.includes('Echo:') && !t.includes(reply));
  expect(partial.length, `streamed texts: ${JSON.stringify(seen)}`).toBeGreaterThan(0);
  // The model pill names the plan default from claude-work's CLI model list (the session's initialize carries it even when the
  // account's first usage probe was skipped because the session was already running).
  await expect(page.getByTestId('session-model')).toHaveText('Default');
  await shoot(page, w, '03-session-reply');

  // The CLI ran on the work profile, in the project, over stream-json with partial messages and an explicit permission mode.
  const runs = w.fx.readInvocationLog(w.logFile).filter((r) => r.argv.includes('--input-format') && r.argv.includes('--session-id'));
  const run = runs.find((r) => r.cwd === project.path);
  expect(run, JSON.stringify(runs.map((r) => r.argv))).toBeDefined();
  expect(run!.CLAUDE_CONFIG_DIR).toBe(w.workProfile);
  expect(run!.argv).toEqual(expect.arrayContaining(['--include-partial-messages', '--permission-mode']));
  expect(run!.leakedKeys).toEqual([]);
});

test('the sidebar lists the session under Harbor with the CW badge and the auto title', async () => {
  const { page } = s;
  const group = page.getByTestId('sidebar').locator(`section[data-project-group="${project.id}"]`);
  const row = group.locator('[data-session-row]').filter({ hasText: 'Remember the codeword PAPAYA-42' });
  await expect(row).toHaveCount(1);
  await expect(row.locator('[data-monogram="CW"]')).toHaveCount(1);
  await expect(row).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('session-title')).toHaveText('Remember the codeword PAPAYA-42');
  await expect(page.getByTestId('titlebar-session')).toContainText('Remember the codeword PAPAYA-42');
});

test('the model menu shows Sonnet 5.5 on the `sonnet` row; picking it runs claude-sonnet-5-5 while the pill keeps the row\'s name; a stored opus[1m] is the Opus row', async () => {
  const { page } = s;
  // CLI 2.1.284 lists Sonnet 5.5 as the content of the existing `sonnet` row (TF 5.6), so its version is in the description.
  await page.getByTestId('session-model').click();
  const popover = page.getByTestId('model-effort-popover');
  await expect(popover).toBeVisible();
  const sonnet = popover.getByRole('radio', { name: /^Sonnet Sonnet 5\.5\b/ });   // the `sonnet` row, not the seat's Sonnet 5 or Sonnet 4.6
  await expect(sonnet).toContainText('Sonnet 5.5 · Efficient for routine tasks');
  await sonnet.click();
  await expect(sonnet).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('session-model')).toHaveText(/^Sonnet/);
  await sendMessage(page, 'Which model answers now?');
  await expect(assistantReply(page, 'Echo: Which model answers now?')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  // system/init names the id the alias runs (the pill's tooltip); the pill and the stored choice keep the alias.
  await expect(page.getByTestId('session-model')).toHaveAttribute('title', 'Running claude-sonnet-5-5');
  await expect(page.getByTestId('session-model')).toHaveText(/^Sonnet/);
  expect((await mux<{ conversation: { model?: string } }>(page, 'conversations.open', mainSession.id)).conversation.model).toBe('sonnet');

  // A conversation stored as opus[1m] — the value CLI 2.1.283 renamed `opus` (TF 5.6), which this lineup no longer lists — is named and
  // checked as the Opus row, never as the raw id, and a click on that checked row keeps the stored string.
  await mux(page, 'conversations.setModel', mainSession.id, 'opus[1m]');
  await expect(page.getByTestId('session-model')).toHaveText(/^Opus/);
  await page.getByTestId('session-model').click();
  const opus = popover.getByRole('radio', { name: /^Opus Opus 5\.5\b/ });   // the `opus` row, not the seat's Opus 5 or Opus 4.8
  await expect(opus).toHaveAttribute('aria-checked', 'true');
  await opus.click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('session-model')).toHaveText(/^Opus/);
  expect((await mux<{ conversation: { model?: string } }>(page, 'conversations.open', mainSession.id)).conversation.model).toBe('opus[1m]');
});

test('a second session with a git worktree runs in its own worktree on session/<slug>', async () => {
  const { page } = s;
  const popover = await openNewSession({ account: 'claude-work', name: 'Berth availability', worktree: true });
  await expect(popover.getByRole('textbox', { name: 'Worktree branch' })).toHaveValue('session/berth-availability');
  await popover.getByRole('button', { name: /^Create session/ }).click();
  await expect(page.getByTestId('session-title')).toHaveText('Berth availability', { timeout: 20_000 });
  const id = /#\/s\/([^/?]+)/.exec(page.url())?.[1];
  const conv = await conversation(page, id!);
  expect(conv.worktree?.branch).toBe('session/berth-availability');
  expect(conv.cwd).toBe(conv.worktree!.path);
  expect(existsSync(path.join(conv.cwd, 'README.md'))).toBe(true);
  expect(git(w, w.repo, ['worktree', 'list'])).toContain(conv.cwd);

  await sendMessage(page, 'List the free berths');
  await expect(assistantReply(page, 'Echo: List the free berths')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  const run = w.fx.readInvocationLog(w.logFile).find((r) => r.argv.includes('--session-id') && r.cwd === realpathSync(conv.cwd));
  expect(run?.CLAUDE_CONFIG_DIR).toBe(w.workProfile);

  // Idle worktree sessions show the branch mark; both sessions sit under Harbor.
  const row = sidebarRow(page, 'Berth availability');
  await expect(row.locator('[data-mark]')).toHaveAttribute('data-mark', 'worktree', { timeout: 15_000 });
  await expect(page.getByTestId('sidebar').locator(`section[data-project-group="${project.id}"] [data-session-row]`)).toHaveCount(2);
  await shoot(page, w, '04-worktree-session');
});

test('double-click renames the session; the title survives a reload', async () => {
  const { page } = s;
  await page.getByTestId('sidebar').locator(`[data-session-row="${mainSession.id}"]`).click();
  await expect(page.getByTestId('session-title')).toHaveText('Remember the codeword PAPAYA-42');
  await page.getByTestId('sidebar').locator(`[data-session-row="${mainSession.id}"]`).dblclick();
  const input = page.getByTestId('sidebar').getByRole('textbox', { name: 'Session title' });
  await expect(input).toBeFocused();
  await input.fill('Codeword handoff test');
  await input.press('Enter');
  const row = page.getByTestId('sidebar').locator(`[data-session-row="${mainSession.id}"]`);
  await expect(row.locator('[data-session-title]')).toHaveText('Codeword handoff test');
  await expect(page.getByTestId('session-title')).toHaveText('Codeword handoff test');
  await shoot(page, w, '05-renamed');

  await expect.poll(() => readJsonMaybe<{ conversations: { id: string; title: string; titleSource?: string }[] }>(path.join(w.userData, 'conversations.json'))
    ?.conversations.find((c) => c.id === mainSession.id)?.title).toBe('Codeword handoff test');

  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByTestId('session-title')).toHaveText('Codeword handoff test', { timeout: 20_000 });
  await expect(page.getByTestId('sidebar').locator(`[data-session-row="${mainSession.id}"] [data-session-title]`)).toHaveText('Codeword handoff test');
  // The transcript is still there after the reload.
  await expect(assistantReply(page, 'Echo: Remember the codeword PAPAYA-42')).toBeVisible();
});

test('/clear starts a fresh context in the same session: the seam appears, the history stays, the row does not move', async () => {
  const { page } = s;
  await page.getByTestId('sidebar').locator(`[data-session-row="${mainSession.id}"]`).click();
  await expect(assistantReply(page, 'Echo: Remember the codeword PAPAYA-42')).toBeVisible();
  const rowsBefore = await page.getByTestId('sidebar').locator('[data-session-row]').count();

  // Typed and sent, which is the guaranteed route: the "/" menu only exists once the session has reported its commands.
  await sendMessage(page, '/clear');

  // The seam, worded for what happened — not "Continued with claude-work", which is the account it was already on.
  const seam = page.getByTestId('cleared-divider');
  await expect(seam).toBeVisible({ timeout: 20_000 });
  await expect(seam).toContainText('Context cleared');
  await expect(seam).not.toContainText('Continued with');

  // Everything above it stays: a clear is not a deletion.
  await expect(assistantReply(page, 'Echo: Remember the codeword PAPAYA-42')).toBeVisible();
  // ...and it is the same session, in the same row, with the title it was given.
  await expect(page.getByTestId('session-title')).toHaveText('Codeword handoff test');
  expect(await page.getByTestId('sidebar').locator('[data-session-row]').count()).toBe(rowsBefore);

  // The record followed the CLI, which is the whole reason /clear used to be refused: one conversation, two segments, one account.
  const conv = await mux<{ conversation: { segments: { accountId: string; cleared?: boolean; handoffMode?: string }[] } }>(
    page, 'conversations.open', mainSession.id,
  );
  const segments = conv.conversation.segments;
  expect(segments.length).toBeGreaterThanOrEqual(2);
  expect(segments.at(-1)).toMatchObject({ cleared: true, handoffMode: 'clean' });
  expect(segments.at(-1)!.accountId).toBe(segments.at(-2)!.accountId);
  await shoot(page, w, '06-context-cleared');

  // A clear is a prefix: what follows it is the next message, carried into the fresh context rather than swallowed by the command.
  await sendMessage(page, '/clear Say READY');
  await expect(assistantReply(page, 'Echo: Say READY')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cleared-divider')).toHaveCount(2);   // two clears, two seams
  await expect(composer(page)).toHaveValue('');
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  // Both seams come back from disk, worded as clears — `switchItem` carries `cleared` on the reload path too, or a restart would
  // turn them into "Continued with claude-work", the account the session never left.
  await expect(page.getByTestId('cleared-divider')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByTestId('cleared-divider').first()).toContainText('Context cleared');
  await expect(assistantReply(page, 'Echo: Remember the codeword PAPAYA-42')).toBeVisible();
});
