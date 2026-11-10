// @vitest-environment jsdom
// Accounts page (DESIGN §6.7): disconnect wording differs for imported vs app-created profiles (an imported profile is never logged
// out, ARCHITECTURE §0 rule 4), typed confirmation for "Log out and delete", the default star, inline alias rename and header counts.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AppSettings } from '@shared/models';
import { AccountsView } from '../../../../src/renderer/src/components/accounts/AccountsView';
import {
  accountsHeaderLine, aliasError, credentialsFooterText, disconnectOptions, plaintextCredentialsNote,
} from '../../../../src/renderer/src/components/accounts/accountsModel';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { seedStores, stubDom, tick } from './fixtures';

describe('accountsModel', () => {
  it('imported profiles only offer "Remove from MuxCode"', () => {
    for (const origin of [{ appOwned: false, configDir: null }, { appOwned: false, configDir: '/Users/alex/.claude-work' }]) {
      const options = disconnectOptions({ alias: 'claude-work', ...origin });
      expect(options.map((o) => o.label)).toEqual(['Remove from MuxCode']);
      expect(options[0]!.action).toBe('forget');
      expect(options[0]!.detail).toContain('stays signed in');
    }
  });

  it('app-created profiles also offer "Log out and delete"', () => {
    const options = disconnectOptions({ alias: 'claude-client', appOwned: true, configDir: '/Users/alex/.claude-client' });
    expect(options.map((o) => [o.label, o.action, o.destructive])).toEqual([
      ['Remove from MuxCode', 'forget', false],
      ['Log out and delete', 'logout_delete', true],
    ]);
  });

  it('validates aliases', () => {
    const accounts = [{ id: 'a', alias: 'claude' }, { id: 'b', alias: 'claude-work' }];
    expect(aliasError('claude-client', 'b', accounts)).toBeUndefined();
    expect(aliasError('claude-work', 'b', accounts)).toBeUndefined();   // unchanged
    expect(aliasError('claude', 'b', accounts)).toBe('claude is already used');
    expect(aliasError('Claude Work', 'b', accounts)).toContain('lowercase');
    expect(aliasError('', 'b', accounts)).toBe('Enter an alias');
  });

  it('counts connected accounts and the ones needing attention', () => {
    const ctx = seedStores();
    const usage = Object.fromEntries(ctx.data.usage.map((u) => [u.accountId, u]));
    expect(accountsHeaderLine(ctx.data.accounts, usage)).toBe('3 connected · 1 needs attention');
    expect(accountsHeaderLine(ctx.data.accounts.slice(0, 2), usage)).toBe('2 connected');
    expect(accountsHeaderLine([], usage)).toBe('No accounts connected');
  });
});

describe('AccountsView', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/accounts';
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const accountRow = (alias: string) => document.querySelector<HTMLElement>(`[data-account-row="${useAccountsStore.getState().accounts.find((a) => a.alias === alias)!.id}"]`)!;

  async function openDisconnectMenu(alias: string) {
    const trigger = within(accountRow(alias)).getByRole('button', { name: `Disconnect ${alias}` });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    await act(tick);
    return screen.findByRole('menu');
  }

  it('renders the table with header counts, status, MCP chips and counts', () => {
    render(<AccountsView />);
    expect(screen.getByText('3 connected · 1 needs attention')).toBeTruthy();
    const rows = screen.getAllByRole('row');
    expect(rows).toHaveLength(5);   // header + 4 accounts
    const work = accountRow('claude-work');
    expect(within(work).getByText(/^Limited · resets/)).toBeTruthy();
    expect(within(work).getAllByText('linear').length).toBeGreaterThan(0);
    expect(within(accountRow('claude-ops')).getByText('Disconnected')).toBeTruthy();
    expect(screen.getByText(/MuxCode never reads or displays tokens/)).toBeTruthy();
  });

  it('a lost sign-in keeps the Disconnected badge and says which beneath it; ↻ Reconnect signs that account in again (§5.6)', () => {
    const ops = useAccountsStore.getState().accounts.find((a) => a.alias === 'claude-ops')!;
    useAccountsStore.setState({
      accounts: useAccountsStore.getState().accounts.map((a) => (a.id === ops.id
        ? { ...a, status: 'needs_signin' as const, statusDetail: 'Sign-in was revoked', signInLost: { reason: 'revoked' as const, at: Date.now() } } : a)),
    });
    render(<AccountsView />);
    const row = accountRow('claude-ops');
    expect(within(row).getByText('Disconnected')).toBeTruthy();
    expect(within(row).getByTestId('account-signin-reason').textContent).toBe('Sign-in was revoked');
    expect(within(accountRow('claude-work')).queryByTestId('account-signin-reason')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Reconnect claude-ops' }));
    expect(useUiStore.getState().signIn).toEqual({ reloginAccountId: ops.id });
  });

  it("says when the sign-in ends under the badge: amber from 10 days out, its tooltip the CLI's instant; never on a disconnected row (§5.6)", () => {
    const DAY = 86_400_000;
    const ends: Record<string, number | undefined> = { claude: undefined, 'claude-work': Date.now() + 5 * DAY, 'claude-client': Date.now() + 25 * DAY, 'claude-ops': Date.now() + 5 * DAY };
    useAccountsStore.setState({
      accounts: useAccountsStore.getState().accounts.map((a) => {
        const { signInEndsAt: _drop, ...rest } = a;
        return ends[a.alias] === undefined ? rest : { ...rest, signInEndsAt: ends[a.alias] };
      }),
    });
    render(<AccountsView />);
    const line = (alias: string) => within(accountRow(alias)).queryByTestId('account-signin-ends');
    expect(line('claude-work')?.textContent).toMatch(/^Sign-in ends [A-Z][a-z]{2} \d{1,2}–/);
    expect(line('claude-work')?.className).toContain('text-warning');
    expect(line('claude-work')?.getAttribute('title')).toMatch(/^Claude Code dates this sign-in to end by .+; it can end up to 3 days sooner\. Reconnect before then to sign in again\.$/);
    expect(line('claude-client')?.textContent).toMatch(/^Sign-in ends /);
    expect(line('claude-client')?.className).toContain('text-text-3');
    expect(line('claude')).toBeNull();                                  // no date known: nothing said
    expect(line('claude-ops')).toBeNull();                              // Disconnected says it all
  });

  it('asks for every account\'s cwd-less MCP server list, which is what fills Account.mcpServers for the MCP column', async () => {
    const mcp = vi.spyOn(api.accounts, 'mcpServers').mockResolvedValue([]);
    render(<AccountsView />);
    await act(tick);
    const ids = useAccountsStore.getState().accounts.map((a) => a.id);
    expect(mcp.mock.calls.map(([id]) => id).sort()).toEqual([...ids].sort());
    expect(mcp.mock.calls.every((c) => c[1] === undefined)).toBe(true);
  });

  it('imported account: disconnect only removes it from MuxCode and never logs out', async () => {
    const forget = vi.spyOn(api.accounts, 'forget').mockResolvedValue();
    const removeAppOwned = vi.spyOn(api.accounts, 'removeAppOwned');
    render(<AccountsView />);
    const menu = await openDisconnectMenu('claude-work');
    const items = within(menu).getAllByRole('menuitem').map((el) => el.textContent);
    expect(items).toHaveLength(1);
    expect(items[0]).toContain('Remove from MuxCode');
    expect(within(menu).queryByText('Log out and delete')).toBeNull();

    fireEvent.click(within(menu).getByRole('menuitem'));
    await act(tick);
    const dialog = await screen.findByRole('dialog', { name: 'Remove claude-work from MuxCode?' });
    expect(dialog.textContent).toContain("never logs out or changes profiles it didn't create");
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove from MuxCode' }));
    await act(tick);
    expect(forget).toHaveBeenCalledWith('acc-claude-work');
    expect(removeAppOwned).not.toHaveBeenCalled();
    expect(useAccountsStore.getState().accounts.map((a) => a.alias)).not.toContain('claude-work');
  });

  it('app-created account: "Log out and delete" needs the alias typed', async () => {
    const removeAppOwned = vi.spyOn(api.accounts, 'removeAppOwned').mockResolvedValue();
    const forget = vi.spyOn(api.accounts, 'forget');
    render(<AccountsView />);
    const menu = await openDisconnectMenu('claude-client');
    expect(within(menu).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      expect.stringContaining('Remove from MuxCode'),
      expect.stringContaining('Log out and delete'),
    ]);
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Log out and delete/ }));
    await act(tick);
    const dialog = await screen.findByRole('dialog', { name: 'Log out and delete claude-client?' });
    expect(dialog.textContent).toContain('~/.claude-client');
    const confirm = within(dialog).getByRole('button', { name: 'Log out and delete' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    const input = within(dialog).getByRole('textbox', { name: 'Type claude-client to confirm' });
    fireEvent.change(input, { target: { value: 'claude-clien' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'claude-client' } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await act(tick);
    expect(removeAppOwned).toHaveBeenCalledWith('acc-claude-client');
    expect(forget).not.toHaveBeenCalled();
  });

  it('the star sets and clears the default account for new sessions', async () => {
    const setDefault = vi.spyOn(api.accounts, 'setDefault').mockImplementation(async (id) => {
      return { ...(useAppStore.getState().settings as AppSettings), defaultAccountId: id ?? undefined };
    });
    render(<AccountsView />);
    const star = (alias: string) => within(accountRow(alias)).getByRole('button', { pressed: alias === currentDefault() ? true : false, name: new RegExp(alias) });
    const currentDefault = () => useAccountsStore.getState().accounts.find((a: Account) => a.id === useAppStore.getState().settings?.defaultAccountId)?.alias;

    expect(within(accountRow('claude')).getByRole('button', { name: 'claude is the default for new sessions' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(accountRow('claude')).getByRole('img', { name: 'Default for new sessions' })).toBeTruthy();

    fireEvent.click(within(accountRow('claude-work')).getByRole('button', { name: 'Set claude-work as default for new sessions' }));
    await act(tick);
    expect(setDefault).toHaveBeenCalledWith('acc-claude-work');
    expect(useAppStore.getState().settings?.defaultAccountId).toBe('acc-claude-work');
    expect(star('claude-work').getAttribute('aria-pressed')).toBe('true');
    expect(within(accountRow('claude')).getByRole('button', { name: 'Set claude as default for new sessions' }).getAttribute('aria-pressed')).toBe('false');
    expect(within(accountRow('claude')).queryByRole('img', { name: 'Default for new sessions' })).toBeNull();

    fireEvent.click(within(accountRow('claude-work')).getByRole('button', { name: 'claude-work is the default for new sessions' }));
    await act(tick);
    expect(setDefault).toHaveBeenLastCalledWith(null);
  });

  it('renames an alias inline (Enter saves, invalid aliases are refused)', async () => {
    const update = vi.spyOn(api.accounts, 'update').mockImplementation(async (id, patch) => {
      return { ...useAccountsStore.getState().accounts.find((a) => a.id === id)!, alias: patch.alias!, monogram: 'CP' };
    });
    render(<AccountsView />);
    fireEvent.click(within(accountRow('claude-client')).getByRole('button', { name: 'Rename claude-client' }));
    const input = screen.getByRole('textbox', { name: 'New alias for claude-client' });
    fireEvent.change(input, { target: { value: 'claude' } });
    expect(screen.getByRole('alert').textContent).toBe('claude is already used');
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(tick);
    expect(update).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'claude-personal' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(tick);
    expect(update).toHaveBeenCalledWith('acc-claude-client', { alias: 'claude-personal' });
    expect(screen.queryByRole('textbox', { name: /New alias/ })).toBeNull();
    expect(screen.getByText('claude-personal')).toBeTruthy();
  });

  it('a profile with plaintext credentials gets a badge, and the footer no longer claims Keychain storage', () => {
    const flags = { plaintextCredentials: true, apiKeyOverride: false, policyLimits: false, keychainItem: false };
    expect(plaintextCredentialsNote(flags)).toMatch(/stored in plaintext \(\.credentials\.json\)/);
    expect(plaintextCredentialsNote({ ...flags, keychainItem: true })).toMatch(/stale plaintext/);
    expect(plaintextCredentialsNote({ ...flags, plaintextCredentials: false })).toBeUndefined();
    expect(credentialsFooterText([{ flags: { ...flags, keychainItem: true } }])).toMatch(/^Credentials are stored in the macOS Keychain/);

    const accounts = useAccountsStore.getState().accounts.map((a) =>
      a.alias === 'claude-client' ? { ...a, status: 'plaintext_credentials' as const, flags: { ...a.flags, ...flags } } : a);
    useAccountsStore.setState({ accounts });
    render(<AccountsView />);
    const badge = within(accountRow('claude-client')).getByText('Plaintext credentials');
    expect(badge.closest('[title]')?.getAttribute('title')).toContain('sign in again to move them to the Keychain');
    expect(within(accountRow('claude')).queryByText('Plaintext credentials')).toBeNull();
    const footer = screen.getByTestId('accounts-credentials-note');
    expect(footer.textContent).not.toMatch(/Credentials are stored in the macOS Keychain/);
    expect(footer.textContent).toContain('plaintext .credentials.json');
    expect(footer.textContent).toContain('MuxCode never reads or displays tokens.');
  });

  it('shows the "No additional accounts" state with a single account', () => {
    seedStores('empty');
    useUsageStore.setState({ states: {} });
    render(<AccountsView />);
    expect(screen.getByText(/Connect another authorised Claude account/)).toBeTruthy();
  });
});
