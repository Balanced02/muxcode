// Mock scenarios (`?mock=`): each builds consistent placeholder state for the UI agents' visual QA.
import { describe, expect, it } from 'vitest';
import { accountAvailability } from '@shared/accounts';
import { MOCK_SCENARIOS, createMockMux, isMockScenario } from '../../../../src/renderer/src/mock/mockMux';
import { buildInbox } from '@shared/inbox/model';

const availability = async (mux: ReturnType<typeof createMockMux>) => {
  const [accounts, usage] = await Promise.all([mux.accounts.list(), mux.usage.getAll()]);
  return Object.fromEntries(accounts.map((a) => [a.alias, accountAvailability(a, usage.find((u) => u.accountId === a.id)).kind]));
};

describe('mock scenarios', () => {
  it('lists the scenario names', () => {
    expect(MOCK_SCENARIOS).toEqual(['default', 'limited', 'near-limit', 'disconnected', 'empty', 'onboarding', 'running', 'plan', 'inbox', 'grok']);
    expect(isMockScenario('grok')).toBe(true);
    expect(isMockScenario('limited')).toBe(true);
    expect(isMockScenario('plan')).toBe(true);
    expect(isMockScenario('nope')).toBe(false);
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
    expect((await mux.app.getInfo()).grokBinary).toMatchObject({ version: '1.0.62', source: 'system' });
    expect((await createMockMux().app.getInfo()).grokBinary).toBeUndefined();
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
