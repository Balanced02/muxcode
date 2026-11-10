// @vitest-environment jsdom
// Account switcher (DESIGN §6.2): scope behaviour, which rows can be picked, keyboard, and what picking does per scope.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSwitcher } from '../../../../src/renderer/src/components/switcher/AccountSwitcher';
import { accountInfo, scopeHint } from '../../../../src/renderer/src/components/switcher/switcherInfo';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { bestSwitchTarget, nextSelectable, switcherRows, useSwitcherStore } from '../../../../src/renderer/src/state/switcherStore';
import { GROK_NO_DEFAULT, GROK_SESSIONS_UNAVAILABLE } from '@shared/providers';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { account, flush, installDomPolyfills, limitedUsage, loadMockStores } from './helpers';

const NOW = 1_800_000_000_000;

describe('switcherRows (pure)', () => {
  const accounts = [
    account('a-claude', 'claude'),
    account('a-work', 'claude-work', { identity: { email: 'work@example.com', organizationName: 'Acme Ltd' }, mcpServers: [{ name: 'sentry', source: 'user' }] }),
    account('a-client', 'claude-client'),
    account('a-ops', 'claude-ops', { status: 'needs_signin' }),
  ];
  const usage = { 'a-claude': limitedUsage('a-claude', NOW) };

  it('This session: current, limited and disconnected rows are not selectable; the rest are', () => {
    const rows = switcherRows({ accounts, usage, scope: 'session', currentAccountId: 'a-work', now: NOW });
    expect(rows.map((r) => [r.account.alias, r.selectable])).toEqual([
      ['claude', false],
      ['claude-work', false],
      ['claude-client', true],
      ['claude-ops', false],
    ]);
    expect(rows[0]!.availability.kind).toBe('limited');
    expect(rows[1]!.isCurrent).toBe(true);
    expect(rows[3]!.disabledReason).toBe('claude-ops needs to be connected again');
    expect(rows[2]!.availability.label).toBe('Available');
  });

  it('defaults: limited and disconnected accounts stay selectable, only the account already set is not', () => {
    for (const scope of ['project', 'global'] as const) {
      const rows = switcherRows({ accounts, usage, scope, currentAccountId: 'a-client', now: NOW });
      expect(rows.map((r) => r.selectable)).toEqual([true, true, false, true]);
      expect(rows[2]!.disabledReason).toBe('claude-client is already the default');
    }
  });

  it("This session respects the project's allowed accounts", () => {
    const rows = switcherRows({ accounts, usage: {}, scope: 'session', currentAccountId: 'a-work', allowedAccountIds: ['a-work', 'a-claude'], now: NOW });
    expect(rows.find((r) => r.account.id === 'a-client')).toMatchObject({ selectable: false, disabledReason: "claude-client isn't allowed in this project" });
    expect(rows.find((r) => r.account.id === 'a-claude')?.selectable).toBe(true);
  });

  it('with Grok sessions on, This session may move to or from Grok, marked summary only; a default is still never a Grok account', () => {
    const grok = account('a-grok', 'grok-team', { provider: 'grok' });
    const all = [...accounts, grok];
    const row = (rows: ReturnType<typeof switcherRows>, id: string) => rows.find((r) => r.account.id === id)!;
    const session = switcherRows({ accounts: all, usage: {}, scope: 'session', currentAccountId: 'a-work', grokSessions: true, now: NOW });
    expect(row(session, 'a-grok')).toMatchObject({ selectable: true, summaryOnly: true });
    expect(row(session, 'a-client')).not.toHaveProperty('summaryOnly');   // Claude → Claude keeps every mode
    expect(accountInfo(row(session, 'a-grok'), { scope: 'session' })).toMatchObject({
      title: 'Continue this session on grok-team with a summary', tone: 'neutral',
    });
    expect(accountInfo(row(session, 'a-grok'), { scope: 'session' }).detail).toContain('grok-team runs Grok and can\'t take the whole conversation');
    // A session on the Grok account: every Claude row is summary only, the current one is not.
    const fromGrok = switcherRows({ accounts: all, usage: {}, scope: 'session', currentAccountId: 'a-grok', grokSessions: true, now: NOW });
    expect(fromGrok.filter((r) => r.summaryOnly).map((r) => r.account.id)).toEqual(['a-claude', 'a-work', 'a-client', 'a-ops']);
    expect(row(fromGrok, 'a-grok')).toMatchObject({ isCurrent: true, selectable: false });
    for (const scope of ['project', 'global'] as const) {
      const r = row(switcherRows({ accounts: all, usage: {}, scope, currentAccountId: 'a-work', grokSessions: true, now: NOW }), 'a-grok');
      expect(r, scope).toMatchObject({ selectable: false, disabledReason: GROK_NO_DEFAULT });   // a default is never a Grok account in v1
    }
  });

  it('bestSwitchTarget never prefers another provider over a same-provider account that can take the session; it may suggest one when none can', () => {
    const grok = account('a-grok', 'grok-team', { provider: 'grok' });
    const usage = {
      'a-client': { accountId: 'a-client', probing: false, snapshot: { accountId: 'a-client', observedAt: NOW, source: 'live' as const, windows: [{ key: 'seven_day' as const, label: 'Weekly', usedPct: 80, resetsAt: NOW + 3_600_000 }] } },
      'a-grok': { accountId: 'a-grok', probing: false, snapshot: { accountId: 'a-grok', observedAt: NOW, source: 'live' as const, provider: 'grok' as const, windows: [{ key: 'seven_day' as const, label: 'Weekly credits', usedPct: 1, resetsAt: NOW + 3_600_000 }] } },
    };
    expect(bestSwitchTarget({ accounts: [grok, accounts[2]!], usage, currentAccountId: 'a-work', grokSessions: true, now: NOW })?.id).toBe('a-client');
    expect(bestSwitchTarget({ accounts: [grok, accounts[2]!, accounts[1]!], usage: { ...usage, 'a-client': limitedUsage('a-client', NOW) }, currentAccountId: 'a-work', grokSessions: true, now: NOW })?.id).toBe('a-grok');
    expect(bestSwitchTarget({ accounts: [grok, accounts[1]!], usage, currentAccountId: 'a-work', now: NOW })).toBeUndefined();   // no Grok sessions
  });

  it('a Grok account is selectable in no scope while the Mac runs no Grok sessions (ARCHITECTURE §2e); bestSwitchTarget never suggests one', () => {
    const grok = account('a-grok', 'grok-team', { provider: 'grok' });
    const all = [...accounts, grok];
    for (const scope of ['session', 'project', 'global'] as const) {
      const row = switcherRows({ accounts: all, usage: {}, scope, currentAccountId: 'a-work', now: NOW }).find((r) => r.account.id === 'a-grok')!;
      expect(row, scope).toMatchObject({ selectable: false, disabledReason: scope === 'session' ? GROK_SESSIONS_UNAVAILABLE : GROK_NO_DEFAULT });
    }
    // The footer says the row's own reason, never "Use grok-team for all new sessions" nor the project allowed-accounts advice.
    const info = (scope: 'session' | 'project' | 'global') =>
      accountInfo(switcherRows({ accounts: all, usage: {}, scope, currentAccountId: 'a-work', now: NOW }).find((r) => r.account.id === 'a-grok')!, { scope, projectName: 'Harbor' });
    expect(info('global')).toEqual({ title: GROK_NO_DEFAULT, detail: 'Pick a Claude account for new sessions.', tone: 'warning' });
    expect(info('project')).toEqual({ title: GROK_NO_DEFAULT, detail: 'Pick a Claude account as the default for Harbor.', tone: 'warning' });
    expect(info('session')).toEqual({
      title: GROK_SESSIONS_UNAVAILABLE, detail: 'Install it with npm i -g @xai-official/grok, or pick a grok in Settings › Grok Build.', tone: 'warning',
    });
    // Listed, with all the headroom there is, and still not suggested; nor anything at all for a session on one.
    expect(bestSwitchTarget({ accounts: [grok, accounts[2]!], usage: {}, currentAccountId: 'a-work', now: NOW })?.id).toBe('a-client');
    expect(bestSwitchTarget({ accounts: [grok], usage: {}, currentAccountId: 'a-work', now: NOW })).toBeUndefined();
    expect(bestSwitchTarget({ accounts: all, usage: {}, currentAccountId: 'a-grok', now: NOW })).toBeUndefined();
  });

  it('searches alias, email, organisation and MCP server names', () => {
    const q = (query: string) => switcherRows({ accounts, usage: {}, scope: 'global', query, now: NOW }).map((r) => r.account.alias);
    expect(q('acme')).toEqual(['claude-work']);
    expect(q('cw')).toEqual(['claude-work']);
    expect(q('sentry')).toEqual(['claude-work']);
    expect(q('ops')[0]).toBe('claude-ops');
    expect(q('zzz')).toEqual([]);
  });

  it('nextSelectable skips disabled rows and wraps', () => {
    const sel = [false, false, true, false, true];
    expect(nextSelectable(sel, 0, 1)).toBe(2);
    expect(nextSelectable(sel, 3, 1)).toBe(4);
    expect(nextSelectable(sel, 5, 1)).toBe(2);
    expect(nextSelectable(sel, 1, -1)).toBe(4);
    expect(nextSelectable([false, false], 0, 1)).toBe(-1);
  });

  it('info footer and scope hint copy', () => {
    const rows = switcherRows({ accounts, usage, scope: 'session', currentAccountId: 'a-work', now: NOW });
    expect(accountInfo(rows[2]!, { scope: 'session', projectName: 'Harbor' })).toMatchObject({
      title: 'Use claude-client for this session only',
      detail: expect.stringContaining('Other sessions in Harbor keep the account they already use.'),
    });
    expect(accountInfo(rows[0]!, { scope: 'session' }).tone).toBe('warning');
    expect(accountInfo(rows[1]!, { scope: 'session' }).title).toBe('claude-work already runs this session');
    expect(scopeHint('session', { sessionsInProject: 4, totalSessions: 10 })).toBe('3 other sessions keep their own');
    expect(scopeHint('session', { sessionsInProject: 2, totalSessions: 10 })).toBe('1 other session keeps their own');
    expect(scopeHint('project', { sessionsInProject: 4, totalSessions: 10 })).toBe('4 sessions keep their own');
  });

  describe("a sign-in the CLI dates to end (signInEndsAt, TF 1.6)", () => {
    const HOUR = 3_600_000;
    const DAY = 24 * HOUR;
    const ending = (at: number) => account('a-client', 'claude-client', { signInEndsAt: at });

    it('bestSwitchTarget puts one ending within a day, or ended, after the others; alone it is still the suggestion', () => {
      const other = account('a-claude', 'claude');
      expect(bestSwitchTarget({ accounts: [ending(NOW + 12 * HOUR), other], usage: {}, currentAccountId: 'a-work', now: NOW })?.id).toBe('a-claude');
      expect(bestSwitchTarget({ accounts: [ending(NOW - HOUR), other], usage: {}, currentAccountId: 'a-work', now: NOW })?.id).toBe('a-claude');
      expect(bestSwitchTarget({ accounts: [ending(NOW + 2 * DAY), other], usage: {}, currentAccountId: 'a-work', now: NOW })?.id).toBe('a-client');
      expect(bestSwitchTarget({ accounts: [ending(NOW + HOUR)], usage: {}, currentAccountId: 'a-work', now: NOW })?.id).toBe('a-client');
    });

    it('the footer says it first from 10 days out, in warning; before that nothing changes', () => {
      const row = (at: number, scope: 'session' | 'project' | 'global' = 'session') =>
        switcherRows({ accounts: [ending(at)], usage: {}, scope, currentAccountId: 'a-work', now: NOW })[0]!;
      const soon = accountInfo(row(NOW + 5 * DAY), { scope: 'session', projectName: 'Harbor', now: NOW });
      expect(soon.title).toBe('Use claude-client for this session only');
      expect(soon.tone).toBe('warning');
      expect(soon.detail).toMatch(/^claude-client's sign-in ends [A-Z][a-z]{2} \d{1,2}–[^:]+: reconnect it in Accounts before then\. Repository, branch/);
      expect(accountInfo(row(NOW - HOUR), { scope: 'session', now: NOW }).detail)
        .toMatch(/^claude-client's sign-in probably ended: reconnect it in Accounts first\. /);
      expect(accountInfo(row(NOW + 11 * DAY), { scope: 'session', now: NOW })).toMatchObject({ tone: 'neutral', detail: expect.stringMatching(/^Repository, branch/) });
      const global = accountInfo(row(NOW + 5 * DAY, 'global'), { scope: 'global', now: NOW });
      expect(global.tone).toBe('warning');
      expect(global.detail).toMatch(/Existing sessions keep their account\. claude-client's sign-in ends .+: reconnect it in Accounts before then\.$/);
      expect(accountInfo(row(NOW + 5 * DAY, 'project'), { scope: 'project', projectName: 'Harbor', now: NOW }).tone).toBe('warning');
    });
  });
});

describe('AccountSwitcher (mock backend)', () => {
  let disconnect: () => void;
  beforeAll(async () => {
    installDomPolyfills();
    disconnect = await loadMockStores();
  });
  afterAll(() => disconnect());
  beforeEach(() => {
    window.location.hash = '#/s/conv-carer-home';
    useProjectsStore.getState().select({ conversationId: 'conv-carer-home' });
    useSwitcherStore.setState({ scope: 'session', query: '', renamingAccountId: null, renameRequested: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const renderOpen = (conversationId?: string) => {
    const onOpenChange = vi.fn();
    render(<AccountSwitcher open onOpenChange={onOpenChange} conversationId={conversationId} />);
    return { onOpenChange, input: screen.getByRole('combobox', { name: 'Search accounts' }) };
  };
  const option = (alias: string) => screen.getAllByRole('option').find((o) => o.getAttribute('data-account-id') && within(o).queryByText(alias, { selector: 'span' }))!;

  it('This session: claude-work (current, limited) and claude-ops (disconnected) are disabled; ↵ opens the handoff route', async () => {
    const { onOpenChange, input } = renderOpen('conv-carer-home');
    await flush();
    expect(option('claude-work').getAttribute('aria-disabled')).toBe('true');
    expect(option('claude-ops').getAttribute('aria-disabled')).toBe('true');
    // The recommended account (the palette's suggestion) starts highlighted, not the first row in list order.
    expect(option('claude-client').getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(option('claude-client').id);
    expect(screen.getAllByTestId('switcher-recommended')).toHaveLength(1);
    expect(within(option('claude-client')).getByTestId('switcher-recommended').textContent).toBe('Recommended');
    expect(screen.getByTestId('switcher-scope-hint').textContent).toBe('4 other sessions keep their own');   // incl. the routine's run in Harbor
    expect(screen.getByTestId('switcher-info').textContent).toContain('Use claude-client for this session only');

    // ↑ from claude-client skips the disabled claude-work row to claude; ↓ goes back.
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(option('claude').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('switcher-info').textContent).toContain('Use claude for this session only');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(option('claude-client').getAttribute('aria-selected')).toBe('true');

    // Clicking a disabled row does nothing (it only highlights it for the info footer); ↑ goes back to claude-client.
    fireEvent.click(option('claude-ops'));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('switcher-info').textContent).toContain('claude-ops needs to be connected again');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(option('claude-client').getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await flush();
    expect(window.location.hash).toBe('#/s/conv-carer-home/handoff/acc-claude-client');
  });

  it("a row whose sign-in ends within 10 days says so in warning after its email; a later one says nothing here (DESIGN §6.2)", async () => {
    const { input } = renderOpen('conv-carer-home');
    await flush();
    // The mock's claude ends in 6 days, claude-client in 29 (TF 1.6 dates; the Accounts page shows both).
    const tag = within(option('claude')).getByTestId('switcher-signin-ends');
    expect(tag.textContent).toMatch(/^Sign-in ends [A-Z][a-z]{2} \d{1,2}–/);
    expect(tag.className).toContain('text-warning');
    expect(tag.getAttribute('title')).toMatch(/^Claude Code dates this sign-in to end by /);
    expect(within(option('claude-client')).queryByTestId('switcher-signin-ends')).toBeNull();
    fireEvent.keyDown(input, { key: 'ArrowUp' });                         // claude-client → claude
    expect(option('claude').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('switcher-info').textContent).toMatch(/claude's sign-in ends .+: reconnect it in Accounts before then\./);
  });

  it('with Grok sessions on, a Grok row is a choice carrying the Summary only tag and its tooltip; without them neither (DESIGN §6.2)', async () => {
    const accounts = useAccountsStore.getState().accounts;
    const info = useAppStore.getState().appInfo!;
    useAccountsStore.setState({ accounts: [...accounts, account('acc-grok', 'grok-team', { provider: 'grok' })] });
    try {
      useAppStore.setState({ appInfo: { ...info, grokBinary: { path: '/Users/alex/.local/bin/grok', version: '1.0.77', source: 'system' } } });
      renderOpen('conv-carer-home');
      await flush();
      expect(option('grok-team').getAttribute('aria-disabled')).toBeNull();
      const tag = within(option('grok-team')).getByTestId('switcher-summary-only');
      expect(tag.textContent).toBe('Summary only');
      expect(tag.getAttribute('title')).toBe("This session continues here from a summary or a clean start: the whole conversation can't move to this account");
      expect(screen.getAllByTestId('switcher-summary-only')).toHaveLength(1);   // Claude → Claude keeps every mode
      cleanup();
      useAppStore.setState({ appInfo: info });
      renderOpen('conv-carer-home');
      await flush();
      expect(option('grok-team').getAttribute('aria-disabled')).toBe('true');
      expect(screen.queryAllByTestId('switcher-summary-only')).toEqual([]);
    } finally {
      useAccountsStore.setState({ accounts });
      useAppStore.setState({ appInfo: info });
    }
  });

  it('This session, for a session out in its own window (a popped row\'s Switch account…): the handoff opens in that window', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    useWindowsStore.getState().apply({ popped: ['conv-carer-home'], handover: [] });
    window.location.hash = '#/mission';
    try {
      const { onOpenChange, input } = renderOpen('conv-carer-home');
      await flush();
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onOpenChange).toHaveBeenCalledWith(false);
      await flush();
      // Raised at the handoff route (an explicit act); this window stays where it was, never on the card.
      expect(focus).toHaveBeenCalledWith('conv-carer-home', { hash: '#/s/conv-carer-home/handoff/acc-claude-client' });
      expect(window.location.hash).toBe('#/mission');
    } finally {
      resetWindowsStoreForTests();
    }
  });

  it('the initial highlight is the account the palette suggests (⌘K meta, ⌘⇧A and the banner agree)', async () => {
    const { buildCommands } = await import('../../../../src/renderer/src/components/palette/commands');
    const { useUsageStore } = await import('../../../../src/renderer/src/state/usageStore');
    const summary = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-carer-home');
    const meta = buildCommands({
      route: { name: 'session', conversationId: 'conv-carer-home', tab: 'chat' },
      summary,
      project: useProjectsStore.getState().projects.find((p) => p.id === summary?.conversation.projectId),
      projects: useProjectsStore.getState().projects,
      accounts: useAccountsStore.getState().accounts,
      usage: useUsageStore.getState().states,
      theme: 'dark',
    }).find((c) => c.id === 'switch-account')?.meta;
    expect(meta).toBe('claude-work → claude-client');
    const { onOpenChange, input } = renderOpen('conv-carer-home');
    await flush();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(window.location.hash).toBe('#/s/conv-carer-home/handoff/acc-claude-client');
    // With a query the best match leads instead.
    cleanup();
    const again = renderOpen('conv-carer-home');
    await flush();
    fireEvent.change(again.input, { target: { value: 'claude' } });
    await flush();
    expect(screen.queryAllByTestId('switcher-recommended')).toHaveLength(1);
  });

  it('Project default: limited rows are selectable and ↵ saves projects.update(defaultAccountId)', async () => {
    const update = vi.spyOn(api.projects, 'update');
    const { onOpenChange } = renderOpen('conv-carer-home');
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Project default' }));
    await flush();
    expect(useSwitcherStore.getState().scope).toBe('project');
    // Harbor's default is claude-work: it shows "Default" and is the only row that can't be picked.
    expect(option('claude-work').getAttribute('aria-disabled')).toBe('true');
    expect(within(option('claude-work')).getByTestId('switcher-current').textContent).toBe('Default');
    expect(option('claude-ops').getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(option('claude-ops'));
    await act(async () => {
      await flush(5);
    });
    expect(update).toHaveBeenCalledWith('proj-harbor', { defaultAccountId: 'acc-claude-ops' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(useProjectsStore.getState().projects.find((p) => p.id === 'proj-harbor')?.defaultAccountId).toBe('acc-claude-ops');
    await api.projects.update('proj-harbor', { defaultAccountId: 'acc-claude-work' });
  });

  it('All new sessions: ↵ calls accounts.setDefault and updates the settings', async () => {
    const setDefault = vi.spyOn(api.accounts, 'setDefault');
    const { input } = renderOpen('conv-carer-home');
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'All new sessions' }));
    await flush();
    fireEvent.change(input, { target: { value: 'client' } });
    await flush();
    expect(screen.getAllByRole('option').filter((o) => o.getAttribute('data-account-id')).map((o) => o.getAttribute('data-account-id'))).toEqual(['acc-claude-client']);
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      await flush(5);
    });
    expect(setDefault).toHaveBeenCalledWith('acc-claude-client');
    expect(useAppStore.getState().settings?.defaultAccountId).toBe('acc-claude-client');
  });

  it('without a session, This session is disabled and the scope starts at Project default', async () => {
    useProjectsStore.setState({ selectedProjectId: 'proj-tempo', selectedConversationId: undefined });
    renderOpen(undefined);
    await flush();
    expect(screen.getByRole('radio', { name: 'This session' }).hasAttribute('disabled')).toBe(true);
    expect(useSwitcherStore.getState().scope).toBe('project');
    expect(screen.getByTestId('switcher-info').textContent).toContain('Tempo');
  });

  it('inline rename from the palette request: invalid aliases are rejected, esc cancels without closing', async () => {
    const update = vi.spyOn(useAccountsStore.getState(), 'update');
    useSwitcherStore.getState().requestRename();
    const { onOpenChange } = renderOpen('conv-carer-home');
    await flush();
    const field = screen.getByLabelText('New alias for claude-work') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'Bad Alias' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('lowercase');
    fireEvent.change(field, { target: { value: 'claude' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('already used');
    expect(update).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Escape' });
    await flush();
    expect(useSwitcherStore.getState().renamingAccountId).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('New alias for claude-work')).toBeNull();
  });

  it('Connect another account… opens the sign-in dialog', async () => {
    const { input } = renderOpen('conv-carer-home');
    await flush();
    fireEvent.change(input, { target: { value: 'connect' } });
    await flush();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useUiStore.getState().signIn).not.toBeNull();
    useUiStore.getState().closeSignIn();
  });

  it('with a grok found, Connect a Grok account… opens the Grok sign-in; without one it is not offered', async () => {
    const info = useAppStore.getState().appInfo!;
    useAppStore.setState({ appInfo: { ...info, grokBinary: { path: '/usr/local/bin/grok', version: '1.0.77', source: 'system' } } });
    const { input } = renderOpen('conv-carer-home');
    await flush();
    fireEvent.change(input, { target: { value: 'connect a grok' } });
    await flush();
    expect(screen.getByRole('option', { name: /Connect a Grok account/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useUiStore.getState().signIn).toEqual({ provider: 'grok' });
    useUiStore.getState().closeSignIn();
    cleanup();
    useAppStore.setState({ appInfo: { ...info, grokBinary: { path: '', version: null, source: 'system', warning: 'No grok was found' } } });
    renderOpen('conv-carer-home');
    await flush();
    expect(screen.queryByRole('option', { name: /Connect a Grok account/ })).toBeNull();
    useAppStore.setState({ appInfo: info });
  });
});
