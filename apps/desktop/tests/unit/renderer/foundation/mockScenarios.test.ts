// Mock scenarios (`?mock=`): each builds consistent placeholder state for the UI agents' visual QA.
import { describe, expect, it } from 'vitest';
import { accountAvailability } from '@shared/accounts';
import { MOCK_SCENARIOS, createMockMux, isMockScenario } from '../../../../src/renderer/src/mock/mockMux';
import { buildInbox } from '@shared/inbox/model';
import { isGrokTranscriptPath } from '@shared/grok/paths';
import { PLAIN_DENY_MESSAGE } from '@shared/permissionRequest';
import { GROK_NO_TERMINAL } from '@shared/providers';
import { MOCK_GROK_CONVERSATION_ID, MOCK_GROK_SESSION_ID } from '../../../../src/renderer/src/mock/data';

const availability = async (mux: ReturnType<typeof createMockMux>) => {
  const [accounts, usage] = await Promise.all([mux.accounts.list(), mux.usage.getAll()]);
  return Object.fromEntries(accounts.map((a) => [a.alias, accountAvailability(a, usage.find((u) => u.accountId === a.id)).kind]));
};

describe('mock scenarios', () => {
  it('lists the scenario names', () => {
    expect(MOCK_SCENARIOS).toEqual(['default', 'limited', 'near-limit', 'disconnected', 'empty', 'onboarding', 'running', 'plan', 'inbox', 'grok', 'release']);
    expect(isMockScenario('grok')).toBe(true);
    expect(isMockScenario('limited')).toBe(true);
    expect(isMockScenario('plan')).toBe(true);
    expect(isMockScenario('nope')).toBe(false);
  });

  it('release: no bundled claude, so the system install runs with no warning (docs/RELEASING.md); default bundles one', async () => {
    const release = await createMockMux({ scenario: 'release' }).app.getInfo();
    expect(release.binary).toMatchObject({ source: 'system', bundled: false, path: release.binary.systemPath });
    expect(release.binary.warning).toBeUndefined();
    expect(release.settings.claudeBinary).toBe('bundled');   // the stored default, which runs the system install here
    expect((await createMockMux().app.getInfo()).binary).toMatchObject({ source: 'bundled', bundled: true });
  });

  it('grok: a Grok account after the Claude ones, weekly credits as seven_day, and a resolved grok (ARCHITECTURE §2e)', async () => {
    const mux = createMockMux({ scenario: 'grok' });
    const accounts = await mux.accounts.list();
    expect(accounts.map((a) => a.alias)).toEqual(['claude', 'claude-work', 'claude-client', 'claude-ops', 'grok-personal']);
    const grok = accounts.at(-1)!;
    expect(grok).toMatchObject({
      provider: 'grok', configDir: '/Users/alex/.grok-personal', appOwned: true, planLabel: 'SuperGrok', status: 'ready',
      identity: { email: 'grok@example.com' }, flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    });
    expect(accounts.slice(0, 4).every((a) => a.provider === undefined)).toBe(true);
    const usage = (await mux.usage.getAll()).find((u) => u.accountId === grok.id)!;
    expect(usage.snapshot).toMatchObject({ provider: 'grok', windows: [{ key: 'seven_day', label: 'Weekly credits', usedPct: 23 }] });
    expect((await availability(mux))['grok-personal']).toBe('available');
    expect((await mux.app.getInfo()).grokBinary).toMatchObject({ version: '1.0.77', source: 'system' });
    expect((await createMockMux().app.getInfo()).grokBinary).toBeUndefined();
  });

  it('grok: a Grok session — its own segment, its model in agentSettings.grok, a Write card and a Grok permission waiting (DESIGN §6.22)', async () => {
    const mux = createMockMux({ scenario: 'grok' });
    const { conversation: c, items, live } = await mux.conversations.open(MOCK_GROK_CONVERSATION_ID);
    expect(c.title).toBe('Reminder copy pass');
    expect(c.segments).toHaveLength(1);
    const seg = c.segments[0]!;
    expect(seg).toMatchObject({ provider: 'grok', claudeSessionId: MOCK_GROK_SESSION_ID, grokCwd: '/Users/alex/Projects/tempo', configDir: '/Users/alex/.grok-personal' });
    // ConversationStore's invariant (§2e): a Grok segment's transcript is a Grok path.
    expect(isGrokTranscriptPath(seg.transcriptPath)).toBe(true);
    expect(c.agentSettings).toEqual({ grok: { model: 'grok-4.7', effort: 'high' } });
    expect(c.model).toBe('opus');   // Claude's, untouched (D20)
    expect(items.filter((i) => i.kind === 'tool_use').map((i) => (i.kind === 'tool_use' ? [i.name, i.status] : []))).toEqual([['Write', 'done'], ['Write', 'running']]);
    expect(live).toMatchObject({
      provider: 'grok', phase: 'requires_action', model: 'grok-4.7', inheritedPermissionMode: { mode: 'acceptEdits', source: 'user' },
    });
    expect(live!.pendingPermissions[0]).toMatchObject({
      toolName: 'Write', denyEndsTurn: true,
      suggestions: [{ type: 'acpOption', optionId: 'allow-edits-session', destination: 'session' }],
    });
    // A Claude scenario has none of it.
    expect((await createMockMux().projects.summaries()).some((x) => x.conversation.id === MOCK_GROK_CONVERSATION_ID)).toBe(false);
    expect((await mux.projects.summaries()).find((x) => x.conversation.id === MOCK_GROK_CONVERSATION_ID)?.live?.provider).toBe('grok');
  });

  it("grok: the mock refuses what main refuses on a Grok session and keeps Grok's choices apart (§2e)", async () => {
    const mux = createMockMux({ scenario: 'grok' });
    const id = MOCK_GROK_CONVERSATION_ID;
    const names = (await mux.conversations.slashCommands(id)).map((x) => x.name);
    expect(names).toEqual(['compact', 'init', 'review']);
    await expect(mux.conversations.setUltracode(id, true)).rejects.toThrow(/Ultracode/);
    await expect(mux.conversations.setChrome(id, true)).rejects.toThrow(/Chrome/);
    await expect(mux.conversations.setPermissionMode(id, 'acceptEdits')).rejects.toThrow('Grok over ACP has no Accept edits mode');
    await expect(mux.conversations.send(id, '/always-approve on')).rejects.toThrow(/^MuxCode doesn't run \/always-approve on Grok sessions/);
    // No Claude resume command and no Claude TUI on a Grok session (D18), as main refuses them.
    await expect(mux.conversations.terminalCommand(id)).rejects.toThrow(GROK_NO_TERMINAL);
    await expect(mux.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow(GROK_NO_TERMINAL);
    // A deny's note goes out as a message: a refused command is refused there too, and the card stays.
    await expect(mux.conversations.respondPermission(id, 'acp-1-0', { behavior: 'deny', message: '/always-approve on' }))
      .rejects.toThrow(/^MuxCode doesn't run \/always-approve on Grok sessions/);
    expect((await mux.conversations.open(id)).live!.pendingPermissions.map((p) => p.requestId)).toEqual(['acp-1-0']);
    await mux.conversations.setModel(id, 'grok-4.5');
    await mux.conversations.setEffort(id, 'low');
    const { conversation } = await mux.conversations.open(id);
    expect(conversation.agentSettings).toEqual({ grok: { model: 'grok-4.5', effort: 'low' } });
    expect(conversation.model).toBe('opus');
    await expect(mux.conversations.setModel(id, 'opus')).rejects.toThrow(/doesn't offer opus/);
  });

  it('grok: a deny ends the turn, and its note goes out as the next message (grok design D26)', async () => {
    const mux = createMockMux({ scenario: 'grok' });
    const id = MOCK_GROK_CONVERSATION_ID;
    await mux.conversations.respondPermission(id, 'acp-1-0', { behavior: 'deny', message: 'Keep the old strings, only fix the typo.' });
    const { items, live } = await mux.conversations.open(id);
    expect(items.find((i) => i.id === 'acp:tool:call-grok-write-1')).toMatchObject({ status: 'denied' });
    expect(items.some((i) => i.kind === 'system_note' && i.text === 'Grok stopped this turn because a tool was denied.')).toBe(true);
    expect(items.some((i) => i.kind === 'user' && i.text === 'Keep the old strings, only fix the typo.')).toBe(true);
    expect(live!.pendingPermissions).toEqual([]);
  });

  it('grok: a plain deny ends the turn and sends nothing next (PLAIN_DENY_MESSAGE is no note)', async () => {
    const mux = createMockMux({ scenario: 'grok' });
    const id = MOCK_GROK_CONVERSATION_ID;
    const before = (await mux.conversations.open(id)).items.filter((i) => i.kind === 'user').length;
    await mux.conversations.respondPermission(id, 'acp-1-0', { behavior: 'deny', message: PLAIN_DENY_MESSAGE });
    const { items, live } = await mux.conversations.open(id);
    expect(items.filter((i) => i.kind === 'user')).toHaveLength(before);
    expect(live!.queuedMessages).toBeUndefined();
  });

  it('default = the design state (claude-work limited on Carer home layout pass)', async () => {
    const mux = createMockMux();
    expect(await availability(mux)).toEqual({ claude: 'available', 'claude-work': 'limited', 'claude-client': 'available', 'claude-ops': 'disconnected' });
    expect((await mux.conversations.open('conv-carer-home')).live.phase).toBe('limited');
  });

  it('limited: claude and claude-work are both limited', async () => {
    const mux = createMockMux({ scenario: 'limited' });
    const a = await availability(mux);
    expect([a.claude, a['claude-work'], a['claude-client']]).toEqual(['limited', 'limited', 'available']);
    expect((await mux.conversations.open('conv-repeat-rules')).live.phase).toBe('limited');
  });

  it('near-limit: nothing is limited, claude-work is near its 5-hour limit, the session is idle without a limit item', async () => {
    const mux = createMockMux({ scenario: 'near-limit' });
    const a = await availability(mux);
    expect([a.claude, a['claude-work']]).toEqual(['near_limit', 'near_limit']);
    const opened = await mux.conversations.open('conv-carer-home');
    expect(opened.live.phase).toBe('idle');
    expect(opened.items.some((i) => i.kind === 'limit')).toBe(false);
  });

  it('disconnected: claude-work needs sign-in and the session is closed with an error', async () => {
    const mux = createMockMux({ scenario: 'disconnected' });
    expect((await availability(mux))['claude-work']).toBe('disconnected');
    const opened = await mux.conversations.open('conv-carer-home');
    expect(opened.live).toMatchObject({ phase: 'closed', lastError: 'claude-work needs to be connected again' });
  });

  it('running: the main session runs a tool with a streaming reply', async () => {
    const mux = createMockMux({ scenario: 'running' });
    const opened = await mux.conversations.open('conv-carer-home');
    expect(opened.live.phase).toBe('running');
    expect(opened.items.at(-1)).toMatchObject({ kind: 'assistant_text', streaming: true });
    expect(opened.items.some((i) => i.kind === 'tool_use' && i.status === 'running')).toBe(true);
    const summary = (await mux.projects.summaries()).find((s) => s.conversation.id === 'conv-carer-home');
    expect(summary).toMatchObject({ status: 'running', activity: { kind: 'tool', text: 'bash npm test -- CarerHome' } });
    expect((await availability(mux))['claude-work']).toBe('available');
  });

  it('inbox: nine sessions in Harbor and Tempo, five needing the owner in urgency order, claude-ops signed in', async () => {
    const mux = createMockMux({ scenario: 'inbox' });
    const summaries = await mux.projects.summaries();
    expect(summaries).toHaveLength(9);
    expect((await mux.projects.list()).map((p) => p.name)).toEqual(['Harbor', 'Tempo']);
    expect(await availability(mux)).toEqual({ claude: 'available', 'claude-work': 'limited', 'claude-ops': 'available' });
    const [accounts, usage] = await Promise.all([mux.accounts.list(), mux.usage.getAll()]);
    const model = buildInbox({
      summaries, liveOverrides: {}, accounts, usage: Object.fromEntries(usage.map((u) => [u.accountId, u])), dismissedErrors: new Set(), now: Date.now(),
    });
    expect(model.sections.map((s) => s.items.map((i) => i.conversationId))).toEqual([
      ['conv-berth-allocator', 'conv-pontoon-form', 'conv-tide-import', 'conv-invoice-export', 'conv-schedule-export'],
      ['conv-onboarding-pass'],
      ['conv-rate-limiter', 'conv-dues-report'],
      ['conv-docs-cleanup'],
    ]);
    expect(model.sections[0]!.items.map((i) => i.kind)).toEqual(['permission', 'permission', 'question', 'limit', 'error']);
    // Real ages: PermissionRequest.createdAt, the limit's observedAt, the failed turn.
    expect(model.sections[0]!.items.map((i) => Math.round((Date.now() - i.since!) / 60_000))).toEqual([6, 3, 1, 12, 25]);
  });

  it('plan: the main session is paused on an ExitPlanMode request offering both setMode answers, with bypass enabled', async () => {
    const mux = createMockMux({ scenario: 'plan' });
    const opened = await mux.conversations.open('conv-carer-home');
    expect(opened.conversation.permissionMode).toBe('plan');
    expect(opened.live.phase).toBe('requires_action');
    expect(opened.live.permissionMode).toBe('plan');
    const req = opened.live.pendingPermissions[0];
    expect(req?.toolName).toBe('ExitPlanMode');
    expect(req?.suggestions).toEqual([
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      { type: 'setMode', mode: 'default', destination: 'session' },
    ]);
    // the plan text Claude wrote is in the transcript (the plan card reads the latest assistant text)
    expect(opened.items.some((i) => i.kind === 'assistant_text' && i.text.includes('the plan'))).toBe(true);
    // bypass is enabled so the whole permission-mode UI is demoable at ?mock=plan
    expect((await mux.app.getInfo()).settings.allowBypassPermissions).toBe(true);
  });

  it('empty: one account, no workspaces, sessions or activity; recent repos remain', async () => {
    const mux = createMockMux({ scenario: 'empty' });
    expect((await mux.accounts.list()).map((a) => a.alias)).toEqual(['claude']);
    expect(await mux.projects.list()).toEqual([]);
    expect(await mux.projects.summaries()).toEqual([]);
    expect(await mux.activity.list()).toEqual([]);
    expect((await mux.projects.recentRepos()).length).toBeGreaterThan(0);
  });

  it('onboarding: nothing imported yet; scan finds profiles and importCandidates adds them', async () => {
    const mux = createMockMux({ scenario: 'onboarding' });
    const info = await mux.app.getInfo();
    expect(info.settings.onboardingComplete).toBe(false);
    expect(await mux.accounts.list()).toEqual([]);
    const scan = await mux.setup.scan();
    expect(scan.candidates.map((c) => [c.key, c.alreadyImportedAccountId])).toEqual([['<default>', undefined], ['/Users/alex/.claude-work', undefined]]);
    const imported = await mux.setup.importCandidates([{ key: '<default>', alias: 'claude' }, { key: '/Users/alex/.claude-work', alias: 'claude-work' }]);
    expect(imported.map((a) => [a.alias, a.monogram])).toEqual([['claude', 'CL'], ['claude-work', 'CW']]);
    expect((await mux.usage.getAll()).length).toBe(2);
    expect((await mux.app.getInfo()).settings.defaultAccountId).toBe(imported[0]!.id);
    await mux.setup.completeOnboarding();
    expect((await mux.app.getInfo()).settings.onboardingComplete).toBe(true);
  });
});
