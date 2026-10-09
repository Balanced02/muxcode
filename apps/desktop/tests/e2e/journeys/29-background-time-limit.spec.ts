// Journey 29: the background time limit (DESIGN §6.1 "Background time limit"; ARCHITECTURE §5.2; TF 5.8). The fake CLI's `shells`
// scenario starts a dev server in the background with a 4-minute `timeout` of its own (FAKE_CLAUDE_SHELL_TIMEOUT_MS), so it is within 5
// minutes of its ESTIMATED stop at once, and stops it there 15 s in (FAKE_CLAUDE_BG_LIMIT_MS) the way CLI 2.1.292 does. Then:
//   - the notice above the composer warns ("The dev server stops in about 4 min"), the Bash card links to its task ("In background ›"),
//     and the Agents List row shows its command and the time bar;
//   - at the stop the notice turns neutral, the card's link reads "Stopped ›", and the link opens Agents › List on the row, ringed,
//     with its Restart menu open;
//   - "Run it in a terminal" opens a terminal tab (a real zsh) labelled with the command, the command typed in and NOT run, with the
//     info line saying so and the keyboard focus in it; the notice says it is ready there, and main's summary — the phone's view —
//     leaves the stop out while that terminal lives; closing the tab brings the stopped notice back, and the summary's stop;
//   - main's session summary carries the stop for the phone's Inbox (SessionSummary.backgroundLimit), and Mission Control's Inbox on the
//     Mac shows no time-limit card: the Mac keeps the notice and the List row (the shared model's `timeLimitCards` off);
//   - "Ask Claude to start it again" sends the restart message through the composer's ↵ path: the fake starts the dev server again with a
//     2-hour timeout, and the notice clears.
// Placeholder data only (Harbor, alex@example.com).
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, assistantReply, clickMenu, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux, sendMessage,
  setupAccountsViaApi, shoot, waitIdle, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let session: ConversationLite;

const MESSAGE = 'Start the dev server again: run `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.';

test.beforeAll(async () => {
  w = await createWorld('background-time-limit');
  s = await launch(w, {
    FAKE_CLAUDE_SHELL_STEP_MS: '600000',       // the researcher and the build stay put: only the dev server matters here
    FAKE_CLAUDE_SHELL_TIMEOUT_MS: '240000',    // its own 4-minute timeout: "soon" from the start
    FAKE_CLAUDE_BG_LIMIT_MS: '15000',          // the CLI stops it 15 s in
  });
  // The widest composer column (800 px) with the right panel on screen: the notice's one-line layout at its fullest.
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  w.fx.setScenario(w.defaultProfile, 'shells');
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Wire up the berth booking page' });
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

const notice = (page: Page) => page.getByTestId('limit-notice');
const noticeTitle = (page: Page) => notice(page).locator('[data-banner-title]');
/** The dev server's Bash card (the first: the restart adds a second one). */
const devCard = (page: Page) => page.getByTestId('bash-output').filter({ hasText: '$ npm run dev' }).first();
const devRow = (page: Page) => page.getByTestId('agent-row').filter({ hasText: 'Start the dev server' });
/** The session summary's time limit, as a phone gets it (SessionSummary.backgroundLimit). */
const summaryLimitState = async (page: Page) =>
  (await mux<{ conversation: { id: string }; backgroundLimit?: { state: string } }[]>(page, 'projects.summaries'))
    .find((x) => x.conversation.id === session.id)?.backgroundLimit?.state;

/** Whether text-overflow cuts an element's text: its text is wider than its box, by a fraction of a pixel too. */
const isCut = (l: Locator) => l.evaluate((el) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect().width > el.getBoundingClientRect().width + 0.01 || el.scrollWidth > el.clientWidth;
});

/** The dock's screen, row by row (trailing blanks trimmed), without the empty rows. */
async function screenLines(dock: Locator): Promise<string[]> {
  const rows = await dock.locator('.xterm-rows').evaluate((el) =>
    Array.from((el as unknown as { children: ArrayLike<{ textContent: string | null }> }).children).map((r) => (r.textContent ?? '').replace(/\s+$/, '')));
  return rows.filter((r) => r !== '');
}

test('near its estimated stop: the notice warns above the composer, the Bash card links to its row, and the row shows the time bar', async () => {
  const { page } = s;
  await sendMessage(page, 'start the dev server');
  await expect(assistantReply(page, 'Started the dev server and a researcher for: start the dev server')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('composer').getByTestId('limit-notice')).toBeVisible({ timeout: 10_000 });
  await expect(notice(page)).toHaveAttribute('data-state', 'soon');
  await expect(noticeTitle(page)).toHaveText('The dev server stops in about 4 min');
  await expect(notice(page)).toContainText('npm run dev');
  await expect(notice(page)).toContainText('≈ 4 min limit');
  await expect(notice(page).getByRole('button', { name: 'Move it to a terminal' })).toBeVisible();
  await expect(notice(page).getByRole('button', { name: 'Let it stop' })).toBeVisible();
  // A tighter column, still one line (above 720 px): the detail gives way, never the title — the minutes are what the notice is for.
  await notice(page).evaluate((el) => void ((el as HTMLElement).style.width = '730px'));
  const title = (await noticeTitle(page).boundingBox())!;
  expect((await notice(page).locator('[data-banner-actions]').boundingBox())!.y).toBeLessThan(title.y + title.height);   // beside it
  expect(await isCut(notice(page).locator('[data-banner-detail]'))).toBe(true);
  expect(await isCut(noticeTitle(page))).toBe(false);
  await notice(page).evaluate((el) => void ((el as HTMLElement).style.width = ''));
  expect(await isCut(noticeTitle(page))).toBe(false);
  // The card shows the CLI's launch line and its link to the task.
  await expect(devCard(page)).toContainText('Command running in background with ID:');
  const link = devCard(page).getByTestId('bash-bg-link');
  await expect(link).toHaveText('In background');
  await shoot(page, w, '01-soon');

  await link.click();
  await expect(page.getByTestId('agents-tab')).toHaveAttribute('data-view', 'list');
  const bar = devRow(page).getByTestId('agent-time-limit');
  await expect(bar).toHaveAttribute('data-phase', 'soon');
  await expect(bar).toContainText(/≈ [34] min left/);
  await expect(devRow(page)).toContainText('npm run dev · timeout 4m');
  await expect(devRow(page)).toHaveAttribute('data-ringed', 'true');
  await expect(devRow(page).getByTestId('agent-output-toggle')).toBeFocused();   // the link that had the focus went with the Chat tab
  await expect(devRow(page)).not.toHaveAttribute('data-ringed', 'true', { timeout: 5_000 });
});

test('the CLI stops it at its limit: the notice turns neutral, the card says Stopped, and the row offers Restart', async () => {
  const { page } = s;
  // It leaves Running for Finished (collapsed until opened).
  await expect(page.locator('[data-group="running"]').getByTestId('agent-row').filter({ hasText: 'Start the dev server' })).toHaveCount(0, { timeout: 30_000 });
  const finished = page.getByTestId('agents-finished-toggle');
  if ((await finished.getAttribute('aria-expanded')) !== 'true') await finished.click();
  await expect(devRow(page)).toHaveAttribute('data-status', 'stopped');
  await expect(devRow(page).getByTestId('agent-stop-reason')).toHaveText('Stopped at its background time limit');
  await expect(devRow(page).getByTestId('agent-restart')).toBeVisible();
  await expect(devRow(page).getByTestId('agent-time-limit')).toHaveCount(0);

  await page.getByTestId('session-toolbar').getByRole('tab', { name: /Chat/ }).click();
  await expect(assistantReply(page, 'The dev server was stopped at its background time limit')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  await expect(notice(page)).toHaveAttribute('data-state', 'stopped');
  await expect(noticeTitle(page)).toHaveText('The dev server stopped at its time limit');
  await expect(notice(page).getByRole('button', { name: 'Run it in a terminal' })).toBeVisible();
  await expect(notice(page).getByRole('button', { name: 'Ask Claude to start it again' })).toBeVisible();
  await expect(notice(page).getByRole('button', { name: 'Show in Agents' })).toBeVisible();
  // Its three actions go under the title and the command, both whole, rather than cut them.
  const width = await notice(page).evaluate((el) => el.getBoundingClientRect().width);
  expect(width).toBeGreaterThan(720);
  const titleBox = (await noticeTitle(page).boundingBox())!;
  const actionsBox = (await notice(page).locator('[data-banner-actions]').boundingBox())!;
  expect(actionsBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
  expect(await isCut(noticeTitle(page))).toBe(false);
  expect(await isCut(notice(page).locator('[data-banner-detail]'))).toBe(false);
  await expect(devCard(page).getByTestId('bash-bg-link')).toHaveText('Stopped');
  await shoot(page, w, '02-stopped');
});

test("the summary carries the stop for the phone's Inbox; Mission Control on the Mac shows no time-limit card", async () => {
  const { page, app } = s;
  const summaries = await mux<{ conversation: { id: string }; backgroundLimit?: { state: string; command?: string; name: { title: string } } }[]>(page, 'projects.summaries');
  expect(summaries.find((x) => x.conversation.id === session.id)?.backgroundLimit).toMatchObject({
    state: 'stopped', command: 'npm run dev', name: { title: 'The dev server' },
  });
  await clickMenu(app, 'View', 'Mission Control');
  await expect(page.getByTestId('mission-inbox')).toBeVisible();
  const queue = page.getByTestId('inbox-queue');
  const row = queue.locator(`[data-testid="inbox-item"][data-conversation-id="${session.id}"]`);
  await expect(row).toHaveCount(1);
  await expect(row).not.toHaveAttribute('data-kind', 'timeLimit');
  await expect(row).not.toHaveAttribute('data-section', 'needs');
  await expect(queue.locator('[data-kind="timeLimit"]')).toHaveCount(0);
  await expect(queue).not.toContainText('Time limit');
  await gotoHash(page, `#/s/${session.id}/chat`);
  await expect(notice(page)).toHaveAttribute('data-state', 'stopped');
});

test('Run it in a terminal from the row: a tab labelled with the command, typed in and not run; the notice says it waits there', async () => {
  const { page } = s;
  // The card's "Stopped ›" opens Agents › List on the row, ringed, its Restart menu open on "Run it in a terminal".
  await devCard(page).getByTestId('bash-bg-link').click();
  await expect(devRow(page)).toHaveAttribute('data-ringed', 'true');
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const run = menu.getByRole('menuitem', { name: /Run it in a terminal/ });
  await expect(run).toBeFocused();
  await expect(run).toContainText('npm run dev typed in. Terminals have no time limit.');
  await expect(menu.getByRole('menuitem', { name: /Ask Claude to start it again/ })).toBeVisible();
  await expect(menu).toContainText('Restart on its own runs it in a terminal.');
  await run.click();

  const dock = page.getByTestId('terminal-dock');
  await expect(dock).toBeVisible();
  await expect(dock.getByRole('tab', { name: 'npm run dev' })).toHaveAttribute('aria-selected', 'true');
  await expect(dock.getByTestId('terminal-note')).toHaveText('Typed in for “Start the dev server”. Press ↵ to run it; this terminal has no time limit.');
  // The keyboard is in that terminal, where its ↵ belongs — not back on the Restart menu's chevron once the menu has gone.
  await page.waitForTimeout(600);
  await expect(dock.locator('.xterm-helper-textarea')).toBeFocused();
  // zsh shows the command on its prompt line (PROMPT='%1~ %# ' from the world's ~/.zshrc) and runs nothing: no second prompt, no output.
  await expect.poll(() => screenLines(dock), { timeout: 20_000 }).toEqual(['harbor % npm run dev']);
  await page.waitForTimeout(1_500);
  expect(await screenLines(dock)).toEqual(['harbor % npm run dev']);
  await shoot(page, w, '03-typed-in');

  await page.getByTestId('session-toolbar').getByRole('tab', { name: /Chat/ }).click();
  await expect(notice(page)).toHaveAttribute('data-state', 'in-terminal');
  await expect(noticeTitle(page)).toHaveText('The dev server is ready in a terminal');
  await expect(notice(page)).toContainText('press ↵ there to start it');
  // Main heard of the hand-off with the open (terminal.open limitTaskId): a phone is no longer offered the stop.
  await expect.poll(() => summaryLimitState(page)).toBeUndefined();

  // Closing that tab without running it: the stopped notice comes back with both ways to restart.
  await dock.getByRole('button', { name: 'New terminal' }).click();
  await page.getByRole('menuitem', { name: 'Close npm run dev' }).click();
  await expect(dock.getByRole('tab', { name: 'npm run dev' })).toHaveCount(0);
  await expect(notice(page)).toHaveAttribute('data-state', 'stopped');
  await expect.poll(() => summaryLimitState(page)).toBe('stopped');
});

test('Ask Claude to start it again: the restart message goes with ↵, Claude starts it with a 2-hour timeout, and the notice clears', async () => {
  const { page } = s;
  const ask = notice(page).getByRole('button', { name: 'Ask Claude to start it again' });
  await ask.hover();
  await expect(page.getByRole('tooltip').filter({ hasText: 'Sends Claude this message' }))
    .toContainText(`Sends Claude this message:“${MESSAGE}” It waits in the queue if a turn is running.`);
  await ask.click();
  await expect(page.getByTestId('transcript-scroll').getByText(/^Start the dev server again: run/)).toBeVisible({ timeout: 10_000 });
  await expect(assistantReply(page, 'Started the dev server again.')).toBeVisible({ timeout: 20_000 });
  await expect(notice(page)).toHaveCount(0);
  // The new Bash card links to its own task, and the List shows its own bar: two hours away.
  const newCard = page.getByTestId('bash-output').filter({ hasText: '$ npm run dev' }).nth(1);
  await expect(newCard.getByTestId('bash-bg-link')).toHaveText('In background');
  await newCard.getByTestId('bash-bg-link').click();
  const running = page.getByTestId('agent-row').filter({ hasText: 'timeout 2h' });
  await expect(running).toHaveAttribute('data-status', 'running');
  await expect(running.getByTestId('agent-time-limit')).toHaveAttribute('data-phase', 'counting');
  await expect(running.getByTestId('agent-time-limit')).toContainText(/≈ (2 h|1 h 59 min) left/);
  await shoot(page, w, '04-restarted');
});
