// @vitest-environment jsdom
// Accounts page (DESIGN §6.7): an account whose Name this account step was interrupted (Account.needsNaming) gets a "Name <alias>"
// banner that opens the sign-in dialog at that step; every row offers Rename alias, and "Add shell alias…" (preview line + confirm)
// when the profile has no shell alias and is not the default profile. Placeholder data only (mock/data.ts).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellAliasPreview } from '@shared/ipc';
import { AccountsView } from '../../../../src/renderer/src/components/accounts/AccountsView';
import { canAddShellAlias } from '../../../../src/renderer/src/components/accounts/ShellAliasDialog';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { seedStores, stubDom, tick } from './fixtures';

beforeAll(stubDom);
beforeEach(() => {
  window.location.hash = '#/accounts';
  seedStores();
  vi.spyOn(api.accounts, 'mcpServers').mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const idOf = (alias: string) => useAccountsStore.getState().accounts.find((a) => a.alias === alias)!.id;
const accountRow = (alias: string) => document.querySelector<HTMLElement>(`[data-account-row="${idOf(alias)}"]`)!;
const markUnnamed = (alias: string) =>
  useAccountsStore.setState({ accounts: useAccountsStore.getState().accounts.map((a) => (a.alias === alias ? { ...a, needsNaming: true } : a)) });

async function openMoreMenu(alias: string) {
  const trigger = within(accountRow(alias)).getByRole('button', { name: `More actions for ${alias}` });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  await act(tick);
  return screen.findByRole('menu');
}

describe('Accounts: unnamed accounts', () => {
  it('shows no banner when every account is named', () => {
    render(<AccountsView />);
    expect(screen.queryByText(/hasn't been named yet/)).toBeNull();
  });

  it('offers "Name <alias>", which opens the sign-in dialog at Name this account for that account', () => {
    markUnnamed('claude-client');
    render(<AccountsView />);
    const banner = screen.getByText("claude-client hasn't been named yet").closest<HTMLElement>('[role="status"]')!;
    expect(banner.textContent).toContain('the naming step closed before you chose an alias');
    fireEvent.click(within(banner).getByRole('button', { name: 'Name claude-client' }));
    expect(useUiStore.getState().signIn).toEqual({ namingAccountId: idOf('claude-client') });
    // the table is unchanged: header + 4 accounts
    expect(screen.getAllByRole('row')).toHaveLength(5);
  });
});

describe('Accounts: row menu', () => {
  it('canAddShellAlias: not for the default profile or a profile that already has an alias', () => {
    expect(canAddShellAlias({ configDir: null })).toBe(false);
    expect(canAddShellAlias({ configDir: '/Users/alex/.claude-work', shellAlias: { name: 'claude-work', file: '/Users/alex/.zshrc', line: 6, installedByApp: false } })).toBe(false);
    expect(canAddShellAlias({ configDir: '/Users/alex/.claude-ops' })).toBe(true);
  });

  it('every row offers Rename alias; only a non-default profile without an alias offers Add shell alias…', async () => {
    render(<AccountsView />);
    for (const [alias, offered] of [['claude', false], ['claude-work', false], ['claude-client', false], ['claude-ops', true]] as const) {
      const menu = await openMoreMenu(alias);
      expect(within(menu).getByRole('menuitem', { name: 'Rename alias' })).toBeTruthy();
      expect(!!within(menu).queryByRole('menuitem', { name: 'Add shell alias…' })).toBe(offered);
      fireEvent.keyDown(menu, { key: 'Escape' });
      await act(tick);
    }
  });

  it('Add shell alias… previews the exact line and installs it only after the confirmation', async () => {
    const line = `alias claude-ops='CLAUDE_CONFIG_DIR="$HOME/.claude-ops" command claude'  # added by MuxCode`;
    const previewSpy = vi.spyOn(api.accounts, 'previewShellAlias').mockResolvedValue({ aliasName: 'claude-ops', line, file: '/Users/alex/.zshrc', alreadyPresent: false });
    const install = vi.spyOn(api.accounts, 'installShellAlias').mockResolvedValue({ name: 'claude-ops', file: '/Users/alex/.zshrc', line: 41, installedByApp: true });
    render(<AccountsView />);
    const menu = await openMoreMenu('claude-ops');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Add shell alias…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a shell alias for claude-ops?' });
    expect(previewSpy).toHaveBeenCalledWith(idOf('claude-ops'));
    await waitFor(() => expect(within(dialog).getByLabelText('Line added to your shell file').textContent).toBe(line));
    expect(dialog.textContent).toContain('~/.zshrc');
    expect(install).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Add alias' }));
      await tick();
    });
    expect(install).toHaveBeenCalledWith(idOf('claude-ops'));
    expect(useAccountsStore.getState().accounts.find((a) => a.alias === 'claude-ops')?.shellAlias).toEqual({ name: 'claude-ops', file: '/Users/alex/.zshrc', line: 41, installedByApp: true });
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({ level: 'success', message: 'Added claude-ops to ~/.zshrc' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // the menu no longer offers it
    const again = await openMoreMenu('claude-ops');
    expect(within(again).queryByRole('menuitem', { name: 'Add shell alias…' })).toBeNull();
  });

  it('an alias that is already defined cannot be added again; Cancel changes nothing', async () => {
    const preview: ShellAliasPreview = { aliasName: 'claude-ops', line: "alias claude-ops='…'", file: '/Users/alex/.zshrc', alreadyPresent: true };
    vi.spyOn(api.accounts, 'previewShellAlias').mockResolvedValue(preview);
    const install = vi.spyOn(api.accounts, 'installShellAlias');
    render(<AccountsView />);
    fireEvent.click(within(await openMoreMenu('claude-ops')).getByRole('menuitem', { name: 'Add shell alias…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a shell alias for claude-ops?' });
    await waitFor(() => expect(dialog.textContent).toContain('claude-ops is already defined in ~/.zshrc'));
    expect((within(dialog).getByRole('button', { name: 'Add alias' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(install).not.toHaveBeenCalled();
  });
});
