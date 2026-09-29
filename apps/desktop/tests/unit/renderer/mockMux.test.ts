// Renderer-side test: typechecked by tsconfig.web.json (DOM lib), run by vitest in the node environment.
import { describe, expect, it } from 'vitest';
import type { Account } from '@shared/models';
import type { MuxEvent } from '@shared/ipc';
import { accountAvailability, accountMonogram } from '@shared/accounts';
import { MOCK_ROUTINE_CONVERSATION_ID, createMockMux } from '../../../src/renderer/src/mock/mockMux';

describe('mock MuxApi', () => {
  it('serves the design placeholder accounts, workspaces and sessions', async () => {
    const mux = createMockMux();
    const accounts: Account[] = await mux.accounts.list();
    expect(accounts.map((a) => a.alias)).toEqual(['claude', 'claude-work', 'claude-client', 'claude-ops']);
    expect(accounts.map((a) => a.monogram)).toEqual(['CL', 'CW', 'CC', 'CO']);
    for (const a of accounts) expect(a.monogram).toBe(accountMonogram(a.alias));
    expect(accounts.map((a) => a.identity.email)).toEqual(['alex@example.com', 'work@example.com', 'client@example.com', 'ops@example.com']);
    expect(accounts[0]!.configDir).toBeNull();
    expect(accounts[1]!.configDir).toBe('/Users/alex/.claude-work');
    expect(accounts[1]!.identity.organizationName).toBe('Acme Ltd');
    expect(accounts[3]!.status).toBe('needs_signin');

    const usage = await mux.usage.getAll();
    const pct = (id: string, key: string) => usage.find((u) => u.accountId === id)?.snapshot?.windows.find((w) => w.key === key)?.usedPct;
    expect(pct(accounts[0]!.id, 'five_hour')).toBe(12);
    expect(pct(accounts[0]!.id, 'seven_day')).toBe(40);
    expect(usage.find((u) => u.accountId === accounts[1]!.id)?.block?.kind).toBe('five_hour');

    const projects = await mux.projects.list();
    expect(projects.map((p) => p.name)).toEqual(['Harbor', 'Tempo', 'Lumen Studio', 'Nimbus API']);
    expect(projects[0]!.path).toBe('/Users/alex/Projects/harbor');

    const summaries = await mux.projects.summaries();
    expect(summaries.map((s) => s.conversation.title)).toContain('Carer home layout pass');
    expect(new Set(summaries.map((s) => s.status))).toEqual(new Set(['running', 'awaiting', 'review', 'idle']));

    const { conversations } = await mux.projects.sessions(projects[0]!.id);
    expect(conversations.map((c) => c.title)).toEqual([
      'Carer home layout pass', 'Routine editor work', 'Availability sync fix', 'Onboarding copy pass', expect.stringMatching(/^Morning PR summary · /),
    ]);
    expect(conversations.at(-1)?.routineId).toBe('routine-pr-summary');   // the sample routine's run: on the Runs tab, not under Harbor
    const carer = conversations[0]!;
    const opened = await mux.conversations.open(carer.id);
    expect(opened.items.some((i) => i.kind === 'account_switch')).toBe(true);
    expect(opened.live.phase).toBe('limited');
    expect((await mux.conversations.tasks(carer.id)).map((t) => t.status)).toEqual(['completed', 'completed', 'in_progress', 'pending']);

    const status = await mux.git.status(carer.cwd);
    expect(status.files).toHaveLength(9);
    expect([status.additions, status.deletions]).toEqual([126, 14]);

    const scan = await mux.setup.scan();
    expect(scan.candidates.map((c) => c.key)).toEqual(['<default>', '/Users/alex/.claude-work']);
    expect(scan.git.installed).toBe(true);
    expect(scan.recentRepos.length).toBeGreaterThan(0);
  });

  it('previews a handoff and continues with a summary', async () => {
    const mux = createMockMux();
    const events: MuxEvent[] = [];
    mux.onEvent((e) => events.push(e));
    const preview = await mux.conversations.handoffPreview('conv-carer-home', 'acc-claude');
    expect(preview.mcpBefore).toEqual(['linear', 'github', 'sentry']);
    expect(preview.mcpAfter).toEqual(['linear', 'github']);
    expect(preview.recommendedMode).toBe('full_history');
    expect(preview.package.items.map((i) => i.key)).toEqual(['objective', 'conversation', 'files', 'working_tree', 'decisions', 'tasks']);

    expect(preview.crossesOrgBoundary).toBe(true);           // claude-work (Acme Ltd) -> claude (personal)
    await expect(mux.conversations.continueOn('conv-carer-home', 'acc-claude', { mode: 'summary', package: preview.package }))
      .rejects.toThrow(/acknowledgeCrossOrg/);
    expect((await mux.conversations.open('conv-carer-home')).conversation.segments).toHaveLength(2);   // nothing changed

    await mux.conversations.continueOn('conv-carer-home', 'acc-claude', { mode: 'summary', package: preview.package, acknowledgeCrossOrg: true });
    const opened = await mux.conversations.open('conv-carer-home');
    expect(opened.conversation.segments.at(-1)?.handoffMode).toBe('summary');
    expect(opened.items.at(-1)).toMatchObject({ kind: 'user', handoffSummary: true });
    expect(opened.live.accountId).toBe('acc-claude');
    expect(events.some((e) => e.type === 'activity.added' && e.entry.kind === 'account_switched')).toBe(true);
  });

  it('rejects continueOn like SessionManager: disconnected target, project policy, unacknowledged org crossing', async () => {
    const mux = createMockMux();
    await expect(mux.conversations.continueOn('conv-carer-home', 'acc-claude-ops', { mode: 'full_history', acknowledgeCrossOrg: true }))
      .rejects.toThrow(/connected again/);
    await mux.projects.update('proj-harbor', { allowedAccountIds: ['acc-claude-work'] });
    await expect(mux.conversations.continueOn('conv-carer-home', 'acc-claude', { mode: 'clean', acknowledgeCrossOrg: true }))
      .rejects.toThrow(/not allowed/);
    await mux.projects.update('proj-harbor', { allowedAccountIds: undefined });
    await mux.app.updateSettings({ confirmCrossOrgSwitch: false });
    await mux.conversations.continueOn('conv-carer-home', 'acc-claude', { mode: 'clean' });
    const opened = await mux.conversations.open('conv-carer-home');
    expect(opened.conversation.segments.at(-1)).toMatchObject({ accountId: 'acc-claude', handoffMode: 'clean' });
    expect(opened.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'account_switch', handoffMode: 'clean', toAccountId: 'acc-claude' }),
    ]));
    // like SessionManager, a clean continuation without a message sends nothing: the new segment starts empty
    const segment = opened.conversation.segments.at(-1)!;
    expect(opened.items.filter((i) => i.kind === 'user' && i.segmentIndex === segment.index)).toHaveLength(0);
  });

  it('tells every page about a settings change, as main does (settings.changed, ARCHITECTURE §5.10)', async () => {
    const mux = createMockMux();
    const events: MuxEvent[] = [];
    mux.onEvent((e) => events.push(e));
    const light = await mux.app.updateSettings({ theme: 'light' });
    const withDefault = await mux.accounts.setDefault('acc-claude-work');
    expect(events.filter((e) => e.type === 'settings.changed')).toEqual([
      { type: 'settings.changed', settings: light }, { type: 'settings.changed', settings: withDefault },
    ]);
    expect(withDefault).toMatchObject({ theme: 'light', defaultAccountId: 'acc-claude-work' });
  });

  it('creates a session in a worktree and previews a shell alias', async () => {
    const mux = createMockMux();
    const c = await mux.conversations.create('proj-harbor', { accountId: 'acc-claude', title: 'Availability calendar sync', worktree: { branch: 'session/availability-calendar' } });
    expect(c.worktree).toMatchObject({ branch: 'session/availability-calendar', baseBranch: 'feature/carer-home', createdByApp: true });
    expect(c.cwd).toBe('/Users/alex/.muxcode/worktrees/harbor/session-availability-calendar');
    expect(c.initialAccountId).toBe('acc-claude');

    expect(await mux.accounts.previewShellAlias('acc-claude')).toBeNull();
    const alias = await mux.accounts.previewShellAlias('acc-claude-client', 'claude-studio');
    expect(alias?.line).toBe(`alias claude-studio='CLAUDE_CONFIG_DIR="$HOME/.claude-client" command claude'  # added by MuxCode`);
  });

  it('pages history like SessionManager (open limit, loadEarlier) and previews a worktree removal like main', async () => {
    const mux = createMockMux();
    const all = (await mux.conversations.open('conv-routine-editor')).items;
    expect(all.length).toBeGreaterThan(6);
    const first = await mux.conversations.open('conv-routine-editor', { limit: 4 });
    expect(first.earlier!.count + first.items.length).toBe(all.length);
    const pages = [first.items];
    let earlier = first.earlier;
    while (earlier) {
      const page = await mux.conversations.loadEarlier('conv-routine-editor', pages[0]![0]!.id, 4);
      pages.unshift(page.items);
      earlier = page.earlier;
    }
    expect(pages.flat()).toEqual(all);
    await expect(mux.conversations.loadEarlier('conv-routine-editor', 'nope')).rejects.toThrow(/changed/);

    const preview = await mux.git.previewRemoveWorktree('conv-availability');
    expect(preview).toMatchObject({ branch: 'session/availability-sync', ignoredFiles: ['.env.local', 'dist/', 'node_modules/'], ignoredTruncated: false });
    await expect(mux.git.removeWorktree('conv-availability')).rejects.toThrow(/ignored/);
    await expect(mux.git.removeWorktree('conv-availability', { force: true })).rejects.toThrow(/lists you reviewed/);
    await expect(mux.git.removeWorktree('conv-availability', { force: true, expected: { changedFiles: [], ignoredFiles: ['dist/'] } }))
      .rejects.toThrow(/changed since you reviewed it/);
    await mux.git.removeWorktree('conv-availability', { force: true, expected: preview });
    await expect(mux.git.previewRemoveWorktree('conv-availability')).rejects.toThrow(/created by MuxCode/);
  });

  it('keeps its placeholder data consistent with the contract helpers', async () => {
    const mux = createMockMux();
    const [accounts, usage, repos, summaries] = await Promise.all([mux.accounts.list(), mux.usage.getAll(), mux.projects.recentRepos(), mux.projects.summaries()]);
    const availability = accounts.map((a) => accountAvailability(a, usage.find((u) => u.accountId === a.id)).kind);
    expect(availability).toEqual(['available', 'limited', 'available', 'disconnected']);
    for (const r of repos) expect(r.name).toBe(r.path.split('/').at(-1));            // RecentRepo.name = dir basename (§5.13)
    for (const a of accounts) expect(a.identity.email ?? '').toMatch(/@example\.com$/);
    const json = JSON.stringify({ accounts, repos, summaries });
    expect(json).not.toMatch(/\/Users\/(?!alex\b)[A-Za-z]/);                         // only the placeholder home
    for (const s of summaries) {
      if (s.live?.pendingPermissions.length) expect(s.status).toBe('awaiting');     // awaiting wins over running (§3)
      if (s.status === 'review') expect(s.live?.phase).toBe('idle');
    }
  });

  it("routines: the sample routine's started run opens its own tagged session; Run now tags the session it starts", async () => {
    const mux = createMockMux();
    const [routine] = await mux.routines.list();
    const started = routine!.runs.find((r) => r.status === 'started')!;
    expect(started.conversationId).toBe(MOCK_ROUTINE_CONVERSATION_ID);
    const summaries = await mux.projects.summaries();
    const own = summaries.find((s) => s.conversation.id === MOCK_ROUTINE_CONVERSATION_ID)!;
    expect(own.conversation).toMatchObject({ routineId: 'routine-pr-summary', projectId: 'proj-harbor' });
    expect(own.conversation.title).toMatch(/^Morning PR summary · [A-Z][a-z]{2} \d{1,2}$/);
    expect(own.status).toBe('idle');
    expect(summaries.filter((s) => s.conversation.routineId)).toHaveLength(1);   // no other session is a routine's

    const events: MuxEvent[] = [];
    mux.onEvent((e) => events.push(e));
    const run = await mux.routines.runNow(routine!.id);
    expect(run).toMatchObject({ status: 'started', trigger: 'manual' });
    const { conversation } = await mux.conversations.open(run.conversationId!);
    expect(conversation.routineId).toBe(routine!.id);
    expect(conversation.title).toMatch(/^Morning PR summary · /);
    expect(events.some((e) => e.type === 'conversation.updated' && e.conversation.id === run.conversationId && e.conversation.routineId === routine!.id)).toBe(true);
    // Scenarios without Harbor have no sample routine (its project would be missing).
    expect(await createMockMux({ scenario: 'empty' }).routines.list()).toEqual([]);
  });

  it('completes a login after the configured delay', async () => {
    const mux = createMockMux({ loginDelayMs: 30 });
    const states: string[] = [];
    const done = new Promise<void>((resolve) => {
      mux.onEvent((e) => {
        if (e.type !== 'login.changed') return;
        states.push(e.attempt.state);
        if (e.attempt.state === 'success') resolve();
      });
    });
    const attempt = await mux.accounts.beginLogin({ alias: 'claude-side', emailHint: 'side@example.com' });
    expect(attempt.configDir).toBe('/Users/alex/.claude-side');
    await done;
    expect(states.at(-1)).toBe('success');
    const added = (await mux.accounts.list()).find((a) => a.alias === 'claude-side');
    expect(added?.monogram).toBe('CS');
  });
});
