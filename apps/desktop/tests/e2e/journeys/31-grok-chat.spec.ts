// Journey 31: native Grok chat (ARCHITECTURE §2e, §5.8 "Grok sessions", §5.16 "Across providers"; DESIGN §6.1, §6.3, §6.7; grok design
// §12 E2E) on the fake Grok CLI (§7b), in an isolated instance that is never the frontmost app (`lsappinfo front` is sampled throughout,
// as journeys 22 and 28 do).
//
//   1. A Grok account seeded in grok-accounts.json (the default Grok home, `configDir: null`, signed in with a placeholder auth.json) shows
//      the Grok pip on its monogram and its weekly credits ("Weekly credits 12%", the fake's billing) on Accounts; accounts.json never
//      holds it (D7).
//   2. New session on it from the popover; a message streams Grok's reply in under the Grok mark. grok ran exactly `agent --no-leader stdio`
//      in the project, nothing leaked, and `session/new` carried MuxCode's own UUIDv7 and Ask (`yoloMode:false`, `autoMode:false`).
//   3. A Write card ("Allow Grok to use …", Deny ends Grok's turn): Allow is allow-once, the file is written and the diff card shows.
//   4. A second Write: a note typed in the composer turns the line into "Ends this turn — your note is sent next"; Deny answers
//      reject-once, the turn ends ("Grok stopped this turn because a tool was denied."), and the note is the very next session/prompt
//      (D26).
//   5. Stop: a turn that streams until cancelled ends on session/cancel, "Interrupted by user".
//   6. Quit and relaunch: the history renders from the home's updates.jsonl; the next send resumes the session — session/resume with the
//      segment's exact cwd string (TF 10.4) — and never opens a new one.
//   7. Switch Account… to claude: Full history is listed, disabled, with its reason; Continue waits for the provider acknowledgement;
//      Continue with summary starts a Claude session whose first user record is the handoff summary (D17).
//   8. The owner's main path back: claude hits its session limit; the banner's Switch account lists the Grok account with its Summary
//      only tag; the handoff waits for the provider acknowledgement (xAI), and Grok's first session/prompt is the handoff summary.
//
// Placeholder data only (ARCHITECTURE §0 rule 9): alex@example.com, project Harbor, a zero-run placeholder account id.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, assistantReply, clickMenu, composer, conversation, createWorld, DEFAULT_EMAIL, disposeWorld, gotoHash,
  launch, readJson, relaunch, sendMessage, shoot, userTexts, waitIdle, watchFront, type AccountLite, type ConversationLite, type Launched,
  type ProjectLite, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

/** The seeded Grok account's id: a placeholder (a zero run, §0 rule 9). */
const GROK_ID = '00000000-0000-4000-8000-000000000031';
const PREAMBLE = 'Continuing a session from another account. Handoff summary:';
const NOTE = 'Put the berth report in notes.txt instead';
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let w: World;
let s: Launched | undefined;
let front: ReturnType<typeof watchFront>;
let project: ProjectLite;
let accounts: Record<string, AccountLite>;
let session: ConversationLite;

/** A Grok account as grok-accounts.json holds it (§2e, §5.6): the default home, signed in, the 1.0.77 lineup its last check listed. */
function seededGrokAccount(): Record<string, unknown> {
  const efforts = ['low', 'medium', 'high', 'xhigh'];
  return {
    id: GROK_ID, alias: 'grok', color: '#4E9F72', configDir: null, origins: [{ kind: 'default' }], appOwned: false,
    identity: { email: DEFAULT_EMAIL }, kind: 'personal', status: 'ready', planLabel: 'SuperGrok', provider: 'grok',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    tierWeight: 1, addedAt: Date.UTC(2026, 9, 1), monogram: 'GR',
    models: [
      { value: 'grok-4.7', displayName: 'Grok 4.7', supportsEffort: true, supportedEffortLevels: efforts, isDefault: true },
      { value: 'grok-4.6', displayName: 'Grok 4.6', supportsEffort: true, supportedEffortLevels: efforts },
    ],
  };
}

/** Everything MuxCode wrote to a grok's stdin so far (the probes' and the sessions'), oldest first. */
const wire = (): any[] => w.fx.readGrokWire(w.grokWire);
const requests = (method: string, lines = wire()): any[] => lines.filter((m) => m.method === method);
const promptText = (m: any): string => (m.params.prompt as { text?: string }[]).map((b) => b.text ?? '').join('\n');
const scenario = (name: Parameters<World['fx']['setGrokScenario']>[1]) => w.fx.setGrokScenario(w.grokHome, name);

/**
 * First-launch setup through the real services, as setupAccountsViaApi, but importing only the Claude candidates: the Grok home's scan
 * candidate is the seeded account itself (already imported), which stays as grok-accounts.json gave it.
 */
async function setupClaudeAccounts(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const api = (globalThis as unknown as { mux: any }).mux;
    const scan = await api.setup.scan();
    const claude = scan.candidates.filter((c: { provider?: string }) => c.provider !== 'grok');
    await api.setup.importCandidates(claude.map((c: { key: string; proposedAlias: string }) => ({ key: c.key, alias: c.proposedAlias })));
    await api.setup.completeOnboarding();
  });
  await gotoHash(page, '#/home', { reload: true });
  await expect(page.getByTestId('home-view')).toBeVisible({ timeout: 20_000 });
}

test.beforeAll(async () => {
  w = await createWorld('grok-chat');
  w.fx.addGrokHome(w.home, null);   // <home>/.grok, signed in: a placeholder auth.json ("{}"), never a credential
  writeFileSync(path.join(w.userData, 'grok-accounts.json'), `${JSON.stringify({ version: 1, accounts: [seededGrokAccount()] }, null, 2)}\n`);
  front = watchFront();
  // A visible streaming pace for the `long` scenario (a chunk every 60 ms).
  s = await launch(w, { FAKE_GROK_DELAY_MS: '60' });
  await front.track(s.app);
  s.page.on('dialog', () => undefined);
  await setupClaudeAccounts(s.page);
  project = await addProjectViaApi(s.page, w.repo);
  accounts = await accountsByAlias(s.page);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('the seeded Grok account shows the Grok pip and its weekly credits on Accounts', async () => {
  const page = s!.page;
  expect(accounts.grok).toMatchObject({ id: GROK_ID, provider: 'grok', configDir: null });
  await gotoHash(page, '#/accounts');
  const row = page.locator(`[data-account-row="${GROK_ID}"]`);
  await expect(row).toBeVisible();
  await expect(row.locator('[data-provider="grok"] [data-provider-pip="grok"]')).toHaveCount(1);
  await expect(row).toContainText(`${DEFAULT_EMAIL} · SuperGrok`);
  // The usage monitor's probe of the home (initialize, the auth calls, _x.ai/billing, then EOF; D29): its weekly period is the seven_day
  // window, labelled as credits (D9). Claude's rows keep their 5-hour and weekly pair.
  await expect(row.locator('[data-usage="credits"]').filter({ visible: true })).toHaveAttribute('aria-label', 'Weekly credits 12%', { timeout: 20_000 });
  await expect(row.getByTestId('credits-reset')).toBeVisible();
  await expect(page.locator(`[data-account-row="${accounts.claude!.id}"] [data-provider-pip]`)).toHaveCount(0);
  await shoot(page, w, '01-accounts');

  // The probe ran grok as a session would (D29, D30) and never opened a session.
  expect(requests('_x.ai/billing').length).toBeGreaterThan(0);
  expect(requests('session/new')).toEqual([]);
  // A Grok account is never in accounts.json, which an older build rewrites from the fields it knows (D7).
  const claudeFile = readJson<{ accounts: { id: string; provider?: string }[] }>(path.join(w.userData, 'accounts.json'));
  expect(claudeFile.accounts.map((a) => a.id)).not.toContain(GROK_ID);
  expect(claudeFile.accounts.every((a) => a.provider === undefined)).toBe(true);
  const grokFile = readJson<{ accounts: { id: string }[] }>(path.join(w.userData, 'grok-accounts.json'));
  expect(grokFile.accounts.map((a) => a.id)).toEqual([GROK_ID]);
});

test('New session on the Grok account: a message streams Grok\'s reply in, under the Grok mark', async () => {
  const page = s!.page;
  await gotoHash(page, '#/home');
  await page.getByTestId('sidebar').locator('button[data-new-session-anchor="top"]').click();
  const popover = page.getByTestId('new-session-popover');
  await expect(popover).toBeVisible();
  await popover.getByLabel('Session name').fill('Berth report');
  await popover.getByRole('combobox', { name: 'Account for this session' }).click();
  await page.getByRole('option', { name: /^grok\b/ }).click();
  await expect(popover.getByRole('combobox', { name: 'Account for this session' })).toContainText('grok');
  await popover.getByRole('button', { name: /^Create session/ }).click();
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(page.getByTestId('composer-account')).toHaveText('grok');
  const id = /#\/s\/([^/?]+)/.exec(page.url())?.[1];
  expect(id).toBeTruthy();
  session = await conversation(page, id!);
  expect(session.cwd).toBe(project.path);

  scenario('long');
  const prompt = 'Draft the Saturday berth report';
  const reply = `A longer answer to: ${prompt}. It arrives in eight chunks, one after another, as a stream would.`;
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
  await sendMessage(page, prompt, 'Grok');
  await expect(page.getByLabel('You').filter({ hasText: prompt })).toBeVisible();
  const turn = assistantReply(page, reply);
  await expect(turn).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  const seen = await page.evaluate(() => { const g = globalThis as any; g.__obs.disconnect(); return g.__seen as string[]; });
  const partial = seen.filter((t) => t.includes('A longer answer') && !t.includes(reply));
  expect(partial.length, `streamed texts: ${JSON.stringify(seen)}`).toBeGreaterThan(0);
  // Grok wrote this turn: its mark and its name, never Claude's.
  await expect(turn).toHaveAttribute('data-provider', 'grok');
  await expect(turn.locator('[data-provider-mark="grok"]')).toHaveCount(1);
  await shoot(page, w, '02-grok-reply');

  // grok ran in the project as the agent and nothing else (D30), on the default home, with nothing leaked (§0 rule 3, D22, D23).
  const runs = w.fx.readGrokLog(w.grokLog).filter((l) => l.event === 'start' && l.argv?.[0] === 'agent' && l.cwd === project.path);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ argv: ['agent', '--no-leader', 'stdio'], grokHome: null, leakedKeys: [], autoUpdaterOff: true, compatOff: true });
  // MuxCode's own UUIDv7 (D19), the exact cwd and Ask (D10, D11); the segment is a Grok one on that id and cwd (D8).
  const [open] = requests('session/new');
  expect(open.params).toEqual({ cwd: project.path, mcpServers: [], _meta: { sessionId: expect.stringMatching(UUID_V7), yoloMode: false, autoMode: false } });
  expect(requests('session/prompt').map(promptText)).toEqual([prompt]);
  session = await conversation(page, session.id);
  expect(session.segments).toHaveLength(1);
  expect(session.segments[0]).toMatchObject({ accountId: GROK_ID, provider: 'grok', claudeSessionId: open.params._meta.sessionId, grokCwd: project.path });
  // No claude ran for it: the only stream-json claudes are the Claude accounts' usage probes, in MuxCode's probe folder.
  expect(w.fx.readInvocationLog(w.logFile).filter((r) => r.argv.includes('--session-id') || r.argv.includes('--resume') || r.cwd === project.path)).toEqual([]);
});

test('a Write card: Allow is allow-once, the file is written and the diff card shows', async () => {
  const page = s!.page;
  scenario('write');
  await sendMessage(page, 'Write the berth probe', 'Grok');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 20_000 });
  await expect(prompt).toContainText('Allow Grok to use');
  await expect(prompt).toContainText('probe.txt');
  await expect(prompt.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  // Only Grok's session-scoped always-option is offered (D27); Deny ends Grok's whole turn, and the card says so (D26).
  await expect(prompt.getByRole('button', { name: 'Allow for this session' })).toBeVisible();
  await expect(prompt.getByRole('button', { name: /^Deny/ })).toBeVisible();
  await expect(prompt.getByTestId('permission-deny-ends-turn')).toHaveText(
    "Deny ends Grok's turn. Type a note below first to tell Grok what to do instead; it is sent as your next message.",
  );
  await expect(page.getByTestId('sidebar').locator(`[data-session-row="${session.id}"] [data-mark]`)).toHaveAttribute('data-mark', 'awaiting');
  await shoot(page, w, '03-write-card');

  await prompt.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(prompt).toHaveCount(0);
  const turn = assistantReply(page, 'Wrote probe.txt.');
  await expect(turn).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  await expect(page.locator('[data-tool="Write"][data-status="done"]')).toHaveCount(1);
  const diff = turn.getByTestId('diff-view');
  await expect(diff).toBeVisible();
  await expect(diff).toContainText('probe.txt');
  await expect(diff).toContainText('hi');
  await shoot(page, w, '04-diff-card');

  expect(readFileSync(path.join(project.path, 'probe.txt'), 'utf8')).toBe('hi');
  // Grok's first request of the process has id 0 (TF 10.5); the answer is allow-once, nothing lasting.
  expect(w.fx.readGrokOutcomes(w.grokHome).map((o) => [o.requestId, o.response.result.outcome.optionId])).toEqual([[0, 'allow-once']]);
});

test('a second Write: Deny with a note ends the turn, and the note goes out next', async () => {
  const page = s!.page;
  await sendMessage(page, 'Write the berth probe again', 'Grok');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 20_000 });
  scenario('ok');   // what the note's own turn does
  const box = composer(page, 'Grok');
  await box.fill(NOTE);
  await expect(prompt.getByTestId('permission-deny-ends-turn')).toHaveText('Ends this turn — your note is sent next');
  await shoot(page, w, '05-deny-with-note');

  await prompt.getByRole('button', { name: /^Deny/ }).click();
  await expect(prompt).toHaveCount(0);
  await expect(box).toHaveValue('');   // the draft was the note: it goes once, as the next message
  await expect(page.getByTestId('system-note').filter({ hasText: 'Grok stopped this turn because a tool was denied.' })).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByLabel('You').filter({ hasText: NOTE })).toBeVisible({ timeout: 20_000 });
  await expect(assistantReply(page, `Echo: ${NOTE}`)).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  await expect(page.locator('[data-tool="Write"][data-status="denied"]')).toHaveCount(1);
  await expect(page.locator('[data-tool="Write"][data-status="done"]')).toHaveCount(1);
  await shoot(page, w, '06-denied');

  // reject-once (ACP's answer has no room for a note), then the note as the very next prompt MuxCode wrote (D26).
  expect(w.fx.readGrokOutcomes(w.grokHome).map((o) => o.response.result.outcome.optionId)).toEqual(['allow-once', 'reject-once']);
  const lines = wire();
  const rejected = lines.findIndex((m) => !('method' in m) && m.result?.outcome?.optionId === 'reject-once');
  expect(rejected).toBeGreaterThan(0);
  const next = lines.slice(rejected + 1).find((m) => m.method === 'session/prompt');
  expect(next && promptText(next)).toBe(NOTE);
  expect(requests('session/prompt').map(promptText)).toEqual(['Draft the Saturday berth report', 'Write the berth probe', 'Write the berth probe again', NOTE]);
});

test('Stop ends a streaming turn on session/cancel', async () => {
  const page = s!.page;
  scenario('slow');
  await sendMessage(page, 'Keep listing free berths', 'Grok');
  const turn = assistantReply(page, 'word2');
  await expect(turn).toBeVisible({ timeout: 20_000 });
  const stop = page.getByTestId('composer').getByRole('button', { name: 'Stop' });
  await stop.click();
  await waitIdle(page);
  await expect(page.getByTestId('system-note').filter({ hasText: 'Interrupted by user' })).toHaveCount(1, { timeout: 20_000 });
  await shoot(page, w, '07-stopped');
  expect(requests('session/cancel')).toHaveLength(1);
  // The turn really stopped: the stream goes no further.
  const shown = (await turn.textContent()) ?? '';
  await page.waitForTimeout(600);
  expect((await turn.textContent()) ?? '').toBe(shown);
  expect(shown).not.toContain('word399');
  scenario('ok');
});

test('quit and relaunch: the history renders from the home, and the next send resumes the session in its exact cwd', async () => {
  test.setTimeout(120_000);
  const before = wire().length;
  s = await relaunch(w, s!);
  await front.track(s.app);
  const page = s.page;
  page.on('dialog', () => undefined);
  await gotoHash(page, `#/s/${session.id}/chat`);
  await expect(page.getByTestId('session-view')).toBeVisible({ timeout: 20_000 });
  // Read from <home>/.grok/sessions/<cwd>/<id>/updates.jsonl (§5 history): every turn, the cards' outcomes and the stop.
  await expect(assistantReply(page, 'It arrives in eight chunks')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel('You').filter({ hasText: 'Draft the Saturday berth report' })).toBeVisible();
  await expect(assistantReply(page, 'Wrote probe.txt.')).toBeVisible();
  await expect(page.locator('[data-tool="Write"][data-status="done"]')).toHaveCount(1);
  await expect(page.locator('[data-tool="Write"][data-status="denied"]')).toHaveCount(1);
  await expect(assistantReply(page, `Echo: ${NOTE}`)).toBeVisible();
  await expect(assistantReply(page, 'word2')).toBeVisible();
  await expect(page.getByTestId('composer-account')).toHaveText('grok');
  await shoot(page, w, '08-history-after-relaunch');
  // Nothing was resumed just to show it (D13: only a send opens the session again).
  expect(requests('session/resume', wire().slice(before))).toEqual([]);

  await sendMessage(page, 'Which berths are free on Sunday?', 'Grok');
  await expect(assistantReply(page, 'Echo: Which berths are free on Sunday?')).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);
  const since = wire().slice(before);
  const seg = session.segments[0]!;
  expect(requests('session/resume', since).map((m) => m.params)).toEqual([
    { sessionId: seg.claudeSessionId, cwd: seg.grokCwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } },
  ]);
  expect(seg.grokCwd).toBe(project.path);
  expect(requests('session/new', since)).toEqual([]);
  expect(requests('session/prompt', since).map(promptText)).toEqual(['Which berths are free on Sunday?']);
  expect((await conversation(page, session.id)).segments).toHaveLength(1);
});

test('the handoff to claude: Full history is disabled with its reason, and a summary continues on Claude', async () => {
  const page = s!.page;
  await clickMenu(s!.app, 'Session', 'Switch Account…');
  const dialog = page.getByRole('dialog', { name: 'Account switcher' });
  await expect(dialog).toBeVisible();
  await dialog.locator(`[role="option"][data-account-id="${accounts.claude!.id}"]`).click();
  const view = page.getByTestId('handoff-view');
  await expect(view.getByRole('heading', { name: 'Continue this session with claude' })).toBeVisible({ timeout: 20_000 });
  // Claude can't read a Grok conversation: the mode stays listed, disabled, with why (§2e handoffModes, DESIGN §6.3).
  const full = view.getByRole('radio', { name: /Continue with full history/ });
  await expect(full).toBeDisabled();
  await expect(full).toHaveAttribute('data-unavailable', '');
  await expect(full).toContainText("claude is a Claude account and can't read a Grok conversation. Continue with a summary or start clean.");
  await view.getByRole('radio', { name: /Continue with summary/ }).click();
  await expect(view.getByRole('radio', { name: /Continue with summary/ })).toBeChecked();
  const card = view.getByRole('region', { name: 'Context being carried forward' });
  await expect(card.getByLabel('PROJECT', { exact: true })).toHaveValue(/harbor/);
  // The provider change is always acknowledged (grok design R6): Continue waits for it.
  const cont = page.getByTestId('handoff-continue');
  await expect(cont).toBeDisabled();
  const ack = view.getByTestId('handoff-cross-org');
  await expect(ack).toContainText('Anthropic');
  await shoot(page, w, '09-handoff');
  await ack.getByRole('checkbox').click();
  await expect(cont).toBeEnabled();
  await cont.click();

  await expect(page.getByTestId('session-view')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('handoff-summary')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('continuation-divider').last()).toContainText('claude');
  await expect(page.getByTestId('continuation-divider').last()).toContainText('from a summary');
  await expect(page.getByTestId('composer-account')).toHaveText('claude');
  await expect(composer(page)).toBeEnabled({ timeout: 20_000 });
  await waitIdle(page);
  await shoot(page, w, '10-continued-on-claude');

  const conv = await conversation(page, session.id);
  expect(conv.segments).toHaveLength(2);
  const seg = conv.segments[1]!;
  expect(seg).toMatchObject({ accountId: accounts.claude!.id, handoffMode: 'summary' });
  expect(seg.provider).toBeUndefined();
  // fake-claude's first user record is the summary; nothing of Grok's session was resumed or forked on Claude's side.
  const [first, ...rest] = userTexts(w, seg.transcriptPath);
  expect(rest).toEqual([]);
  expect(first!.startsWith(PREAMBLE)).toBe(true);
  expect(first).toMatch(/\n\nPROJECT\nharbor/);
  expect(first).toContain('\n\nOBJECTIVE\n');
  const run = w.fx.readInvocationLog(w.logFile).find((r) => r.argv.includes(seg.claudeSessionId));
  expect(run?.CLAUDE_CONFIG_DIR).toBeNull();
  expect(run?.argv).not.toContain('--resume');
  expect(run?.argv).not.toContain('--fork-session');
  expect(run?.cwd).toBe(project.path);
});

test('a limited Claude session continues on Grok: the banner, the Summary only row, the acknowledgement, the summary as Grok\'s first prompt', async () => {
  const page = s!.page;
  const before = wire().length;
  // claude (the default profile) hits its session limit on the next turn (journey 4's scenario).
  w.fx.setScenario(w.defaultProfile, 'limit_on_first_turn');
  await sendMessage(page, 'Plan the berths for Sunday');
  const banner = page.getByTestId('availability-banner');
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await expect(banner).toHaveAttribute('data-kind', 'limited');
  w.fx.setScenario(w.defaultProfile, null);
  await banner.getByRole('button', { name: 'Switch account' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Account switcher' });
  await expect(dialog).toBeVisible();
  const grokRow = dialog.locator(`[role="option"][data-account-id="${GROK_ID}"]`);
  await expect(grokRow).not.toHaveAttribute('aria-disabled', 'true');
  await expect(grokRow.getByTestId('switcher-summary-only')).toHaveText('Summary only');
  await shoot(page, w, '11-switcher-summary-only');
  await grokRow.click();

  const view = page.getByTestId('handoff-view');
  await expect(view.getByRole('heading', { name: 'Continue this session with grok' })).toBeVisible({ timeout: 20_000 });
  await expect(view.getByRole('radio', { name: /Continue with full history/ })).toBeDisabled();
  await expect(view.getByRole('radio', { name: /Continue with summary/ })).toBeChecked();
  const cont = page.getByTestId('handoff-continue');
  await expect(cont).toBeDisabled();   // the provider change is always acknowledged (R6)
  const ack = view.getByTestId('handoff-cross-org');
  await expect(ack).toContainText('xAI');
  await ack.getByRole('checkbox').click();
  await expect(cont).toBeEnabled();
  await cont.click();

  await expect(page.getByTestId('session-view')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('composer-account')).toHaveText('grok', { timeout: 20_000 });
  await expect(page.getByTestId('continuation-divider').last()).toContainText('grok');
  await waitIdle(page);
  await shoot(page, w, '12-continued-on-grok');

  const conv = await conversation(page, session.id);
  expect(conv.segments).toHaveLength(3);
  expect(conv.segments[2]).toMatchObject({ accountId: GROK_ID, provider: 'grok', handoffMode: 'summary', grokCwd: project.path });
  // A new Grok session (never a resume of the first), whose first prompt is the handoff summary (D17).
  const since = wire().slice(before);
  const [open] = requests('session/new', since);
  expect(open.params._meta).toMatchObject({ sessionId: conv.segments[2]!.claudeSessionId, yoloMode: false, autoMode: false });
  expect(requests('session/resume', since)).toEqual([]);
  const [first] = requests('session/prompt', since);
  expect(promptText(first).startsWith(PREAMBLE)).toBe(true);
  expect(promptText(first)).toMatch(/\n\nPROJECT\nharbor/);
});

test('no grok rule was broken, and the app was never the frontmost app', async () => {
  // fake-grok logs every exit 3 (a real home), 64 (not emulated) and 97 (a rule MuxCode must never break) it took.
  expect(w.fx.readGrokLog(w.grokLog).filter((l) => l.exit !== undefined)).toEqual([]);
  await s!.app.close();
  s = undefined;
  const seen = await front.stop();
  console.log(`[e2e] frontmost apps while the Grok journey ran: ${seen.fronts.length} (${seen.samples} samples)`);
  expect(seen.samples).toBeGreaterThan(10);
  expect(seen.appInFront, 'samples in which the app under test was the frontmost app').toBe(0);
});
