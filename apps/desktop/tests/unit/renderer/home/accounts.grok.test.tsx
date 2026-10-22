// @vitest-environment jsdom
// Grok accounts on the Accounts page (DESIGN §2, §6.7; ARCHITECTURE §2e): the Grok pip on the monogram, "email · tier", the Usage column's
// weekly credits with their reset, MCP "—", no plaintext badge, the Grok default-home tooltip, no default star yet, Grok's disconnect
// wording, and Add account as a choice of Claude or Grok only when a grok was resolved (AppInfo.grokBinary). Mock data only.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@shared/models';
import { defaultAccountUnavailable, GROK_NO_DEFAULT } from '@shared/providers';
import { AccountsView } from '../../../../src/renderer/src/components/accounts/AccountsView';
import { HomeRail } from '../../../../src/renderer/src/components/home/HomeRail';
import { credentialsFooterText, disconnectOptions, plaintextCredentialsNote } from '../../../../src/renderer/src/components/accounts/accountsModel';
import { canAddShellAlias } from '../../../../src/renderer/src/components/accounts/ShellAliasDialog';
import { AccountMonogram } from '../../../../src/renderer/src/components/ui/Account';
import { UsageMini } from '../../../../src/renderer/src/components/ui/UsageMini';
import { MOCK_GROK_ACCOUNT_ID } from '../../../../src/renderer/src/mock/data';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { seedStores, stubDom, tick } from './fixtures';

describe('accountsModel for a Grok account', () => {
  it("says Grok's words on Disconnect: an imported home is only forgotten, an app-created one is logged out with grok logout", () => {
    expect(disconnectOptions({ alias: 'grok', appOwned: false, configDir: null, provider: 'grok' }).map((o) => [o.action, o.detail])).toEqual([
      ['forget', 'MuxCode stops using grok. The Grok home stays signed in for grok in your terminal.'],
    ]);
    expect(disconnectOptions({ alias: 'grok-work', appOwned: true, configDir: '/Users/alex/.grok-work', provider: 'grok' })[1]).toEqual({
      action: 'logout_delete', label: 'Log out and delete', destructive: true,
      detail: 'Runs grok logout for grok-work and deletes the Grok home MuxCode created for it, including its local sessions.',
    });
  });

  it('never shows a plaintext-credentials note, offers no shell alias, and the footer says where Grok keeps its sign-in', () => {
    expect(plaintextCredentialsNote({ plaintextCredentials: true, keychainItem: false }, 'grok')).toBeUndefined();
    expect(plaintextCredentialsNote({ plaintextCredentials: true, keychainItem: false })).toBeTruthy();
    expect(canAddShellAlias({ configDir: '/Users/alex/.grok-work', provider: 'grok' })).toBe(false);
    expect(canAddShellAlias({ configDir: '/Users/alex/.claude-work' })).toBe(true);
    const flags = { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true };
    const claudeOnly = credentialsFooterText([{ flags }]);
    expect(claudeOnly).toBe('Credentials are stored in the macOS Keychain by Claude Code. MuxCode never reads or displays tokens.');
    expect(credentialsFooterText([{ flags }, { flags: { ...flags, keychainItem: false }, provider: 'grok' }])).toBe(
      `${claudeOnly} Grok keeps each account's sign-in in its home's auth.json, which MuxCode never opens.`,
    );
  });
});

describe('the Grok pip and the credits mini', () => {
  beforeAll(stubDom);
  afterEach(cleanup);
  const account = (o: Partial<Account> = {}) => ({ id: 'g', alias: 'grok-work', color: '#4E9F72', monogram: 'GW', ...o });

  it('marks a Grok monogram only; a Claude one is unmarked as before', () => {
    const { container, rerender } = render(<AccountMonogram account={account({ provider: 'grok' })} size={28} />);
    const badge = container.querySelector('[data-monogram]')!;
    expect(badge.getAttribute('data-provider')).toBe('grok');
    expect(badge.getAttribute('aria-label')).toBe('grok-work (Grok)');
    const pip = badge.querySelector<HTMLElement>('[data-provider-pip="grok"]')!;
    expect([pip.style.width, pip.textContent]).toEqual(['11px', 'G']);
    rerender(<AccountMonogram account={account({ provider: 'grok' })} size={16} />);
    const small = container.querySelector<HTMLElement>('[data-provider-pip]')!;
    expect([small.style.width, small.textContent]).toEqual(['7px', '']);
    rerender(<AccountMonogram account={account()} size={28} />);
    expect(container.querySelector('[data-monogram]')!.hasAttribute('data-provider')).toBe(false);
    expect(container.querySelector('[data-provider-pip]')).toBeNull();
  });

  it('a Grok snapshot reads "wk" alone, as weekly credits', () => {
    const now = Date.UTC(2026, 9, 21, 12);
    render(<UsageMini now={now} usage={{
      accountId: 'g', probing: false,
      snapshot: { provider: 'grok', accountId: 'g', source: 'probe', observedAt: now, windows: [{ key: 'seven_day', label: 'Weekly credits', usedPct: 23, resetsAt: now + 86_400_000 }] },
    }} />);
    const mini = screen.getByRole('img', { name: 'Weekly credits 23%' });
    expect(mini.textContent).toBe('wk23%');
  });

  it('a Grok account with no snapshot yet reads "wk —", never Claude\'s "5h — · wk —"; a Claude one is as before', () => {
    const { rerender } = render(<UsageMini provider="grok" usage={{ accountId: 'g', probing: false }} bars={false} />);
    expect(screen.getByRole('img', { name: 'Weekly credits —' }).textContent).toBe('wk—');
    rerender(<UsageMini provider="grok" bars={false} />);
    expect(screen.getByRole('img', { name: 'Weekly credits —' }).textContent).toBe('wk—');
    rerender(<UsageMini usage={{ accountId: 'c', probing: false }} bars={false} />);
    expect(screen.getByRole('img', { name: '5-hour usage —, weekly usage —' }).textContent).toBe('5h—·wk—');
  });
});

describe('AccountsView with a Grok account', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/accounts';
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-account-row="${id}"]`)!;

  it('shows the Grok row: pip, email · tier, the credits meter and its reset, MCP —, no plaintext badge, no default star yet', async () => {
    seedStores('grok');
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 8, 16, 12));
    render(<AccountsView />);
    await act(tick);
    const r = row(MOCK_GROK_ACCOUNT_ID);
    expect(r.querySelector('[data-monogram="GP"]')!.getAttribute('data-provider')).toBe('grok');
    expect(r.textContent).toContain('grok@example.com · SuperGrok');
    expect(within(r).getByText('grok-personal').getAttribute('title')).toBe('/Users/alex/.grok-personal');
    expect(within(r).getAllByRole('img', { name: 'Weekly credits 23%' }).length).toBeGreaterThan(0);
    expect(within(r).getByTestId('credits-reset').textContent).toMatch(/^resets /);
    expect(within(r).queryByText('Plaintext credentials')).toBeNull();
    const cells = within(r).getAllByRole('cell');
    expect(cells[3]!.textContent).toBe('—');
    const star = within(r).getByRole('button', { name: 'Set grok-personal as default for new sessions' });
    expect(star.getAttribute('aria-disabled')).toBe('true');
    const setDefault = vi.spyOn(api.accounts, 'setDefault');
    fireEvent.click(star);
    expect(setDefault).not.toHaveBeenCalled();
    expect(defaultAccountUnavailable(useAccountsStore.getState().accounts.find((a) => a.id === MOCK_GROK_ACCOUNT_ID))).toBe(GROK_NO_DEFAULT);
    // The Claude rows are unmarked.
    expect(row('acc-claude').querySelector('[data-monogram]')?.hasAttribute('data-provider')).toBe(false);
  });

  it("the row menu's Set as default is disabled with its reason as a visible description, reachable without a hover (DESIGN §6.7)", async () => {
    seedStores('grok');
    render(<AccountsView />);
    await act(tick);
    const trigger = within(row(MOCK_GROK_ACCOUNT_ID)).getByRole('button', { name: 'More actions for grok-personal' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    await act(tick);
    const item = within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Set as default for new sessions/ });
    expect(item.getAttribute('data-disabled')).not.toBeNull();
    expect(item.hasAttribute('title')).toBe(false);
    const describedBy = item.getAttribute('aria-describedby');
    expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(GROK_NO_DEFAULT);
  });

  it('a Grok row with no snapshot (the meter down, Grok off, before the first probe) shows the credits form in both places', async () => {
    seedStores('grok');
    useUsageStore.setState({ states: { ...useUsageStore.getState().states, [MOCK_GROK_ACCOUNT_ID]: { accountId: MOCK_GROK_ACCOUNT_ID, probing: false } } });
    render(<AccountsView />);
    await act(tick);
    const r = row(MOCK_GROK_ACCOUNT_ID);
    expect(within(r).getAllByRole('img', { name: 'Weekly credits —' })).toHaveLength(2);   // the narrow mini and the Usage column
    expect(within(r).queryByRole('img', { name: /^5-hour usage/ })).toBeNull();
    expect(within(r).queryByTestId('credits-reset')).toBeNull();
  });

  it("names the default Grok home in its tooltip: GROK_HOME unset", async () => {
    seedStores('grok');
    useAccountsStore.setState({
      accounts: useAccountsStore.getState().accounts.map((a) => (a.id === MOCK_GROK_ACCOUNT_ID ? { ...a, configDir: null, identity: {}, planLabel: undefined } : a)),
    });
    render(<AccountsView />);
    await act(tick);
    const r = row(MOCK_GROK_ACCOUNT_ID);
    expect(within(r).getByText('grok-personal').getAttribute('title')).toBe('Default Grok home (GROK_HOME unset)');
    expect(r.textContent).toContain('Default Grok home');
  });

  it('Add account is a plain Claude sign-in without Grok turned on', async () => {
    seedStores('default');
    render(<AccountsView />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Add account' })[0]!);
    expect(useUiStore.getState().signIn).toEqual({});
  });

  it('with a grok resolved it opens a choice: Claude account, Grok account, or an existing Grok home to import', async () => {
    seedStores('grok');
    render(<AccountsView />);
    const open = async () => {
      const trigger = screen.getByTestId('add-account-menu');
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'Enter' });
      await act(tick);
      return screen.findByRole('menu');
    };
    const menu = await open();
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Claude accountSign in on claude.ai in your browser', 'Grok accountConfirm a device code at xAI; MuxCode runs grok login',
      'Import an existing Grok home…Check this Mac for a Grok home grok already signed in to',
    ]);
    fireEvent.click(within(menu).getByRole('menuitem', { name: /^Grok account/ }));
    expect(useUiStore.getState().signIn).toEqual({ provider: 'grok' });
    useUiStore.getState().closeSignIn();
    cleanup();
    render(<AccountsView />);
    // An owner who set MuxCode up before Grok, or signed in to grok in a terminal: setup's scan offers ~/.grok (D15).
    fireEvent.click(within(await open()).getByRole('menuitem', { name: /Import an existing Grok home/ }));
    expect(window.location.hash).toBe('#/onboarding');
  });

  it("Home's account + opens the same choice with a grok resolved, and signs in to Claude directly without one (DESIGN §6.6)", async () => {
    seedStores('grok');
    render(<HomeRail now={Date.now()} />);
    const trigger = screen.getByTestId('home-add-account-menu');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    await act(tick);
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /^Grok account/ }));
    expect(useUiStore.getState().signIn).toEqual({ provider: 'grok' });
    useUiStore.getState().closeSignIn();
    cleanup();
    const info = useAppStore.getState().appInfo!;
    const { grokBinary: _, ...withoutGrok } = info;
    useAppStore.setState({ appInfo: withoutGrok });
    render(<HomeRail now={Date.now()} />);
    expect(screen.queryByTestId('home-add-account-menu')).toBeNull();
    fireEvent.click(within(screen.getByTestId('home-rail')).getAllByRole('button', { name: 'Connect another account' })[0]!);
    expect(useUiStore.getState().signIn).toEqual({});
    useUiStore.getState().closeSignIn();
    useAppStore.setState({ appInfo: info });
  });

  it('the Grok choice is disabled, with why, when no grok was found', async () => {
    seedStores('grok');
    const info = useAppStore.getState().appInfo!;
    useAppStore.setState({ appInfo: { ...info, grokBinary: { path: '', version: null, source: 'system', warning: 'No grok-native was found on the login-shell PATH.' } } });
    render(<AccountsView />);
    const trigger = screen.getByTestId('add-account-menu');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    await act(tick);
    const menu = await screen.findByRole('menu');
    const item = within(menu).getByRole('menuitem', { name: /Grok account/ });
    expect(item.getAttribute('data-disabled')).not.toBeNull();
    expect(item.textContent).toContain('No grok-native was found on the login-shell PATH.');
    expect(within(menu).queryByRole('menuitem', { name: /Import an existing Grok home/ })).toBeNull();   // import runs grok (D15)
    expect(useUsageStore.getState().states[MOCK_GROK_ACCOUNT_ID]).toBeTruthy();
  });
});

