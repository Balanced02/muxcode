// @vitest-environment jsdom
// SignInDialog (DESIGN §6.5, B ry65w / GFAXV): steps driven by login.changed, relogin, cancel, retry, and the shell alias checkbox.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoginAttemptInfo, ShellAliasPreview } from '@shared/ipc';
import { SignInDialog } from '../../../../src/renderer/src/components/onboarding/SignInDialog';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useSignInStore } from '../../../../src/renderer/src/state/setupStore';
import { account, installDomPolyfills, loginEvent, resetStores, tick } from './helpers';

beforeAll(installDomPolyfills);

const NEW_ID = 'acc-new';
const newAccount = () => account(NEW_ID, 'claude-3', { configDir: '/Users/alex/.claude-3', appOwned: true, origins: [{ kind: 'createdByApp' }], planLabel: 'Pro', identity: { email: 'side@example.com' } });

let begin: ReturnType<typeof vi.spyOn>;
let cancel: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetStores({ accounts: [account('acc-claude', 'claude', { configDir: null }), account('acc-work', 'claude-work', { configDir: '/Users/alex/.claude-work', status: 'needs_signin' })] });
  begin = vi.spyOn(api.accounts, 'beginLogin').mockImplementation(async (o) => ({
    attemptId: 'att-1', state: 'starting', configDir: o.reloginAccountId ? '/Users/alex/.claude-work' : '/Users/alex/.claude-3',
  }));
  cancel = vi.spyOn(api.accounts, 'cancelLogin').mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderDialog(props: Partial<Parameters<typeof SignInDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const onSuccess = vi.fn();
  const utils = render(<SignInDialog open onOpenChange={onOpenChange} onSuccess={onSuccess} {...props} />);
  return { ...utils, onOpenChange, onSuccess };
}

const step = () => document.querySelector('[data-testid="signin-dialog"]')?.getAttribute('data-step');
const statusText = () => screen.getByTestId('signin-status').textContent ?? '';
const event = async (attempt: Partial<LoginAttemptInfo> & Pick<LoginAttemptInfo, 'state'>) => {
  await act(async () => {
    loginEvent({ attemptId: 'att-1', ...attempt });
    await tick();
  });
};

async function start(email?: string) {
  if (email) fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
    await tick();
  });
}

describe('SignInDialog: new account', () => {
  it('explains the flow first, with an optional email hint, SSO switch and the privacy note', async () => {
    renderDialog();
    expect(step()).toBe('intro');
    expect(screen.getByRole('dialog', { name: 'Connect a Claude account' })).toBeTruthy();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.getByRole('switch', { name: /single sign-on/i })).toBeTruthy();
    expect(document.body.textContent).toContain(
      "Sign-in happens on claude.ai in your browser through Anthropic's own flow. MuxCode never sees your password or tokens.",
    );
    fireEvent.click(screen.getByRole('switch', { name: /single sign-on/i }));
    await start('side@example.com');
    expect(begin).toHaveBeenCalledWith({ emailHint: 'side@example.com', sso: true, reloginAccountId: undefined });
    expect(step()).toBe('waiting');
  });

  it('walks waiting → naming from login.changed events', async () => {
    useAccountsStore.setState({ accounts: [...useAccountsStore.getState().accounts, newAccount()] });
    vi.spyOn(api.accounts, 'previewShellAlias').mockResolvedValue(null);
    renderDialog();
    await start();
    expect(statusText()).toMatch(/Starting Claude Code sign-in/);
    const open = screen.getByRole('button', { name: /Open sign-in page/ }) as HTMLButtonElement;
    expect(open.disabled).toBe(true);

    await event({ state: 'awaiting_browser', url: 'https://claude.com/cai/oauth/authorize?code=true&state=att-1' });
    expect(statusText()).toMatch(/Waiting for you to finish signing in on claude\.ai/);
    expect((screen.getByRole('button', { name: /Open sign-in page/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(document.body.textContent).toMatch(/private window or another browser profile/);

    const openUrl = vi.spyOn(api.accounts, 'openLoginUrl').mockResolvedValue(undefined);
    const copy = vi.spyOn(api.app, 'copyText').mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Open sign-in page/ }));
      fireEvent.click(screen.getByRole('button', { name: /Copy link/ }));
      await tick();
    });
    expect(openUrl).toHaveBeenCalledWith('att-1');
    expect(copy).toHaveBeenCalledWith('https://claude.com/cai/oauth/authorize?code=true&state=att-1');
    expect(screen.getByRole('button', { name: /Copied/ })).toBeTruthy();

    // A rejected paste keeps waiting, opens the code field and shows the CLI's message.
    await event({ state: 'awaiting_code', url: 'https://claude.com/cai/oauth/authorize?code=true&state=att-1', error: 'Invalid code. Please make sure the full code was copied.' });
    expect(step()).toBe('waiting');
    expect(screen.getByLabelText('Sign-in code')).toBeTruthy();
    expect(document.body.textContent).toContain('Invalid code. Please make sure the full code was copied.');

    await event({ state: 'verifying' });
    expect(statusText()).toMatch(/Checking the new sign-in/);

    // events for another attempt change nothing
    await act(async () => {
      loginEvent({ attemptId: 'att-other', state: 'error', error: 'nope' });
      await tick();
    });
    expect(step()).toBe('waiting');

    await event({ state: 'success', accountId: NEW_ID });
    expect(step()).toBe('naming');
    expect(screen.getByRole('dialog', { name: 'Name this account' })).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Alias') as HTMLInputElement).value).toBe('claude-3'));
    expect(document.body.textContent).toContain('side@example.com');
    // late duplicates don't move the flow back, and closing now never cancels the finished sign-in
    await event({ state: 'verifying' });
    expect(step()).toBe('naming');
    await act(async () => {
      await useSignInStore.getState().cancel();
    });
    expect(cancel).not.toHaveBeenCalled();
  });

  it('applies a login.changed that arrives before beginLogin resolves', async () => {
    let resolve!: (v: LoginAttemptInfo) => void;
    begin.mockImplementation(() => new Promise<LoginAttemptInfo>((r) => { resolve = r; }));
    renderDialog();
    await start();
    await act(async () => {
      loginEvent({ attemptId: 'att-1', state: 'awaiting_browser', url: 'https://claude.com/cai/oauth/authorize?state=att-1' });
      resolve({ attemptId: 'att-1', state: 'starting', configDir: '/Users/alex/.claude-3' });
      await tick();
    });
    expect(statusText()).toMatch(/Waiting for you/);
  });

  it('submits a pasted code', async () => {
    const submit = vi.spyOn(api.accounts, 'submitLoginCode').mockResolvedValue(undefined);
    renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: 'https://claude.com/cai/oauth/authorize?state=att-1' });
    fireEvent.click(screen.getByRole('button', { name: 'Paste code instead' }));
    fireEvent.change(screen.getByLabelText('Sign-in code'), { target: { value: '  abc123#xyz  ' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
      await tick();
    });
    expect(submit).toHaveBeenCalledWith('att-1', 'abc123#xyz');
  });

  it('shows the error with Retry, which starts a new attempt', async () => {
    renderDialog();
    await start();
    await event({ state: 'error', error: 'Login failed: Request failed with status code 400' });
    expect(step()).toBe('error');
    expect(screen.getByRole('alert').textContent).toContain('Login failed: Request failed with status code 400');
    begin.mockResolvedValueOnce({ attemptId: 'att-2', state: 'awaiting_browser', configDir: '/Users/alex/.claude-3', url: 'https://claude.com/cai/oauth/authorize?state=att-2' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
      await tick();
    });
    expect(begin).toHaveBeenCalledTimes(2);
    expect(step()).toBe('waiting');
    expect(statusText()).toMatch(/Waiting for you/);
    // the old attempt's events are ignored now
    await event({ state: 'error', error: 'stale' });
    expect(step()).toBe('waiting');
  });

  it('turns a rejected beginLogin into the error step', async () => {
    begin.mockRejectedValueOnce(new Error("Error invoking remote method 'accounts:beginLogin': Error: alias claude-3 is taken"));
    renderDialog();
    await start();
    expect(step()).toBe('error');
    expect(screen.getByRole('alert').textContent).toContain('alias claude-3 is taken');
  });

  it('cancels a running attempt when closed, without calling onSuccess', async () => {
    const { onOpenChange, onSuccess, rerender } = renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: 'https://claude.com/cai/oauth/authorize?state=att-1' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await tick();
    });
    expect(cancel).toHaveBeenCalledWith('att-1');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSuccess).not.toHaveBeenCalled();
    rerender(<SignInDialog open={false} onOpenChange={onOpenChange} onSuccess={onSuccess} />);   // the parent closes it
    await act(async () => {
      await tick();
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    // our own cancellation is not reported as an error
    await event({ state: 'cancelled' });
    expect(useSignInStore.getState().step).toBe('waiting');
    expect(useSignInStore.getState().attempt?.state).toBe('cancelled');
    // reopening starts fresh
    rerender(<SignInDialog open onOpenChange={onOpenChange} onSuccess={onSuccess} />);
    expect(step()).toBe('intro');
  });

  it('reports a cancellation it did not ask for', async () => {
    renderDialog();
    await start();
    await event({ state: 'cancelled' });
    expect(step()).toBe('error');
    expect(cancel).not.toHaveBeenCalled();
  });

  it('cancels an attempt whose beginLogin resolves after the dialog closed', async () => {
    let resolve!: (v: LoginAttemptInfo) => void;
    begin.mockImplementation(() => new Promise<LoginAttemptInfo>((r) => { resolve = r; }));
    const { rerender, onOpenChange } = renderDialog();
    await start();
    rerender(<SignInDialog open={false} onOpenChange={onOpenChange} />);
    await act(async () => {
      resolve({ attemptId: 'att-late', state: 'awaiting_browser', configDir: '/Users/alex/.claude-3' });
      await tick();
    });
    expect(cancel).toHaveBeenCalledWith('att-late');
  });
});

describe('SignInDialog: relogin', () => {
  it('prefills the email, skips naming, and reports success with the account id on Done', async () => {
    const { onSuccess, onOpenChange } = renderDialog({ reloginAccountId: 'acc-work' });
    expect(screen.getByRole('dialog', { name: 'Reconnect claude-work' })).toBeTruthy();
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('claude-work@example.com');
    await start();
    expect(begin).toHaveBeenCalledWith({ emailHint: 'claude-work@example.com', sso: undefined, reloginAccountId: 'acc-work' });
    await event({ state: 'awaiting_browser', url: 'https://claude.com/cai/oauth/authorize?state=att-1' });
    await event({ state: 'success', accountId: 'acc-work' });
    expect(step()).toBe('success');
    expect(screen.getByTestId('signin-success').textContent).toMatch(/claude-work is reconnected/);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onSuccess).toHaveBeenCalledWith('acc-work');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe('SignInDialog: Name this account + shell alias', () => {
  const preview = (aliasName: string, alreadyPresent = false): ShellAliasPreview => ({
    aliasName, alreadyPresent, file: '/Users/alex/.zshrc',
    line: `alias ${aliasName}='CLAUDE_CONFIG_DIR="$HOME/.claude-3" command claude'  # added by MuxCode`,
  });

  async function toNaming(o: { alreadyPresent?: boolean } = {}) {
    useAccountsStore.setState({ accounts: [...useAccountsStore.getState().accounts, newAccount()] });
    const previewSpy = vi.spyOn(api.accounts, 'previewShellAlias').mockImplementation(async (_id, name) => preview(name ?? 'claude-3', o.alreadyPresent));
    const update = vi.spyOn(api.accounts, 'update').mockImplementation(async (id, patch) => ({ ...newAccount(), id, alias: patch.alias ?? 'claude-3' }));
    const install = vi.spyOn(api.accounts, 'installShellAlias').mockImplementation(async () => ({ name: 'claude-client', file: '/Users/alex/.zshrc', line: 41, installedByApp: true }));
    const utils = renderDialog();
    await start();
    await event({ state: 'success', accountId: NEW_ID });
    await waitFor(() => expect((screen.getByLabelText('Alias') as HTMLInputElement).value).toBe('claude-3'));
    return { ...utils, previewSpy, update, install };
  }

  it('offers the example chips, validates the alias and disables taken examples', async () => {
    await toNaming();
    const chip = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
    expect(chip('claude').disabled).toBe(true);       // taken by the default profile
    expect(chip('claude-client').disabled).toBe(false);
    fireEvent.click(chip('claude-client'));
    expect((screen.getByLabelText('Alias') as HTMLInputElement).value).toBe('claude-client');
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'claude-work' } });
    expect(document.body.textContent).toContain('claude-work is already used by another account');
    expect((screen.getByRole('button', { name: 'Add account' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'Claude Client' } });
    expect(document.body.textContent).toContain('Use lowercase letters, numbers and dashes only');
  });

  it('shows the mono preview for the typed alias and does not install it when unchecked', async () => {
    const { update, install, previewSpy, onSuccess } = await toNaming();
    fireEvent.click(screen.getByRole('button', { name: 'claude-client' }));
    await waitFor(() => expect(previewSpy).toHaveBeenLastCalledWith(NEW_ID, 'claude-client'));
    await waitFor(() => expect(screen.getByLabelText('Line added to your shell file').textContent).toContain("alias claude-client='CLAUDE_CONFIG_DIR"));
    const box = screen.getByRole('checkbox', { name: /Add claude-client alias to \/Users\/alex\/\.zshrc/ });
    expect(box.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(update).toHaveBeenCalledWith(NEW_ID, { alias: 'claude-client' });
    expect(install).not.toHaveBeenCalled();
    expect(step()).toBe('success');
    expect(useAccountsStore.getState().accounts.find((a) => a.id === NEW_ID)?.alias).toBe('claude-client');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onSuccess).toHaveBeenCalledWith(NEW_ID);
  });

  it('installs the alias after saving the name when the checkbox is checked', async () => {
    const { update, install } = await toNaming();
    fireEvent.click(screen.getByRole('button', { name: 'claude-client' }));
    const box = await screen.findByRole('checkbox', { name: /Add claude-client alias/ });
    await waitFor(() => expect((box as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(box);
    expect(box.getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledWith(NEW_ID);
    expect(update.mock.invocationCallOrder[0]!).toBeLessThan(install.mock.invocationCallOrder[0]!);
    expect(screen.getByTestId('signin-success').textContent).toMatch(/Added claude-client to \/Users\/alex\/\.zshrc/);
  });

  it('keeps an unchanged alias without an update call, and never installs an alias that is already defined', async () => {
    const { update, install } = await toNaming({ alreadyPresent: true });
    await waitFor(() => expect(screen.getByTestId('shell-alias').textContent).toMatch(/already defined/));
    expect(screen.queryByRole('checkbox')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(update).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(step()).toBe('success');
  });

  it('stays on the naming step with the error when saving fails', async () => {
    const { update, install } = await toNaming();
    update.mockRejectedValueOnce(new Error('alias claude-client is taken'));
    fireEvent.click(screen.getByRole('button', { name: 'claude-client' }));
    const box = await screen.findByRole('checkbox', { name: /Add claude-client alias/ });
    await waitFor(() => expect((box as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(box);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(step()).toBe('naming');
    expect(document.body.textContent).toContain('alias claude-client is taken');
    expect(install).not.toHaveBeenCalled();
  });

  it('closing on the naming step keeps the connected account and reports it', async () => {
    const { onSuccess, onOpenChange } = await toNaming();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onSuccess).toHaveBeenCalledWith(NEW_ID);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(cancel).not.toHaveBeenCalled();
  });
});
