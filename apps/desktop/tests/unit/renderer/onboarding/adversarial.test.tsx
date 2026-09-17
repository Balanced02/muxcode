// @vitest-environment jsdom
// Adversarial review of the onboarding flow and SignInDialog (RISK CHECKLIST renderer-onboarding): out-of-order and foreign
// login.changed events, late URLs, cancel on close / re-target / unmount, pasted codes, stale shell-alias previews, the
// offerShellAliases setting, focus, wording, long emails and import guards. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoginAttemptInfo, ShellAliasPreview } from '@shared/ipc';
import { OnboardingView } from '../../../../src/renderer/src/components/onboarding/OnboardingView';
import { SignInDialog } from '../../../../src/renderer/src/components/onboarding/SignInDialog';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useSetupStore, useSignInStore } from '../../../../src/renderer/src/state/setupStore';
import { account, candidate, installDomPolyfills, loginEvent, resetStores, scanResult, tick } from './helpers';

beforeAll(installDomPolyfills);

const URL1 = 'https://claude.com/cai/oauth/authorize?code=true&state=att-1';
const NEW_ID = 'acc-new';
const newAccount = (o: Parameters<typeof account>[2] = {}) =>
  account(NEW_ID, 'claude-3', { configDir: '/Users/alex/.claude-3', appOwned: true, origins: [{ kind: 'createdByApp' }], identity: { email: 'side@example.com' }, ...o });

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
  vi.useRealTimers();
});

const step = () => document.querySelector('[data-testid="signin-dialog"]')?.getAttribute('data-step');
const statusText = () => screen.getByTestId('signin-status').textContent ?? '';
const openButton = () => screen.getByRole('button', { name: /Open sign-in page/ }) as HTMLButtonElement;
const event = async (attempt: Partial<LoginAttemptInfo> & Pick<LoginAttemptInfo, 'state'>) => {
  await act(async () => {
    loginEvent({ attemptId: 'att-1', ...attempt });
    await tick();
  });
};

function renderDialog(props: Partial<Parameters<typeof SignInDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const onSuccess = vi.fn();
  const utils = render(<SignInDialog open onOpenChange={onOpenChange} onSuccess={onSuccess} {...props} />);
  return { ...utils, onOpenChange, onSuccess };
}

async function start() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
    await tick();
  });
}

describe('login.changed ordering', () => {
  it('ignores events that would move an attempt backwards, and keeps a known URL', async () => {
    renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    expect(openButton().disabled).toBe(false);

    // a stale `starting` (no url) delivered late must not disable "Open sign-in page" again
    await event({ state: 'starting' });
    expect(statusText()).toMatch(/Waiting for you to finish signing in/);
    expect(openButton().disabled).toBe(false);
    expect(useSignInStore.getState().attempt?.url).toBe(URL1);

    await event({ state: 'verifying' });
    expect(statusText()).toMatch(/Checking the new sign-in/);
    await event({ state: 'awaiting_browser', url: URL1 });
    expect(statusText()).toMatch(/Checking the new sign-in/);

    // a rejected paste (same rank as verifying) still reopens the code field, and the url survives an event without one
    await event({ state: 'awaiting_code', error: 'Invalid code. Please make sure the full code was copied.' });
    expect(useSignInStore.getState().attempt).toMatchObject({ state: 'awaiting_code', url: URL1 });
    expect(screen.getByLabelText('Sign-in code')).toBeTruthy();
  });

  it('ignores events of other attempts, before and after beginLogin resolves', async () => {
    let resolve!: (v: LoginAttemptInfo) => void;
    begin.mockImplementation(() => new Promise<LoginAttemptInfo>((r) => { resolve = r; }));
    renderDialog();
    await start();
    await act(async () => {
      loginEvent({ attemptId: 'att-other', state: 'success', accountId: 'acc-other' });
      loginEvent({ attemptId: 'att-other', state: 'error', error: 'other' });
      resolve({ attemptId: 'att-1', state: 'starting', configDir: '/Users/alex/.claude-3' });
      await tick();
    });
    expect(step()).toBe('waiting');
    expect(useSignInStore.getState().attempt?.attemptId).toBe('att-1');
    await act(async () => {
      loginEvent({ attemptId: 'att-other', state: 'success', accountId: 'acc-other' });
      await tick();
    });
    expect(step()).toBe('waiting');
    expect(useSignInStore.getState().accountId).toBeUndefined();
  });

  it('a direct applyAttempt for another attempt changes nothing, even before the reply', () => {
    useSignInStore.getState().reset();
    useSignInStore.setState({ step: 'waiting', starting: true });
    useSignInStore.getState().applyAttempt({ attemptId: 'att-x', configDir: '/Users/alex/.claude-3', state: 'error', error: 'x' });
    expect(useSignInStore.getState().step).toBe('waiting');
  });

  it('never calls beginLogin twice while a start is pending', async () => {
    let resolve!: (v: LoginAttemptInfo) => void;
    begin.mockImplementation(() => new Promise<LoginAttemptInfo>((r) => { resolve = r; }));
    useSignInStore.getState().reset();
    const first = useSignInStore.getState().begin();
    const second = useSignInStore.getState().begin();
    resolve({ attemptId: 'att-1', state: 'awaiting_browser', configDir: '/Users/alex/.claude-3', url: URL1 });
    await Promise.all([first, second]);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(useSignInStore.getState().attempt?.state).toBe('awaiting_browser');
  });
});

describe('late URL and focus', () => {
  it('waits for the URL, then enables and focuses "Open sign-in page"', async () => {
    renderDialog();
    await start();
    await event({ state: 'awaiting_browser' });
    expect(statusText()).toMatch(/Preparing the sign-in page/);
    expect(openButton().disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Copy link/ }) as HTMLButtonElement).disabled).toBe(true);
    await event({ state: 'awaiting_browser', url: URL1 });
    expect(openButton().disabled).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(openButton()));
  });

  it('does not steal focus from the code field when the URL arrives', async () => {
    renderDialog();
    await start();
    await event({ state: 'awaiting_browser' });
    // the code field is disabled until the attempt runs; open it and focus it once the attempt is known
    fireEvent.click(screen.getByRole('button', { name: 'Paste code instead' }));
    const field = screen.getByLabelText('Sign-in code') as HTMLInputElement;
    field.focus();
    await event({ state: 'awaiting_browser', url: URL1 });
    expect(document.activeElement).toBe(field);
  });

  it('focuses the alias on Name this account, Done on success and Retry on error', async () => {
    useAccountsStore.setState({ accounts: [...useAccountsStore.getState().accounts, newAccount()] });
    vi.spyOn(api.accounts, 'previewShellAlias').mockResolvedValue(null);
    renderDialog();
    await start();
    await event({ state: 'success', accountId: NEW_ID });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Alias')));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(step()).toBe('success');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Done' }));

    cleanup();
    renderDialog();
    await start();
    await event({ state: 'error', error: 'Login failed: Request failed with status code 400' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Retry/ }));
  });
});

describe('cancel', () => {
  it('cancels the running attempt when the dialog is re-targeted to another account while open', async () => {
    const { rerender, onOpenChange } = renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    rerender(<SignInDialog open onOpenChange={onOpenChange} reloginAccountId="acc-work" />);
    await act(async () => {
      await tick();
    });
    expect(cancel).toHaveBeenCalledWith('att-1');
    expect(step()).toBe('intro');
    expect(screen.getByRole('dialog', { name: 'Reconnect claude-work' })).toBeTruthy();
  });

  it('cancels the running attempt when the dialog unmounts while open', async () => {
    const { unmount } = renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    unmount();
    await tick();
    expect(cancel).toHaveBeenCalledWith('att-1');
  });

  it('cancels at most once, and never an attempt that already ended', async () => {
    renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    await act(async () => {
      void useSignInStore.getState().cancel();
      void useSignInStore.getState().cancel();
      await tick();
    });
    expect(cancel).toHaveBeenCalledTimes(1);

    cleanup();
    cancel.mockClear();
    const { rerender, onOpenChange } = renderDialog();
    await start();
    await event({ state: 'error', error: 'Login failed' });
    rerender(<SignInDialog open={false} onOpenChange={onOpenChange} />);
    await tick();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('closing on Escape while waiting cancels without reporting success', async () => {
    const { onOpenChange, onSuccess } = renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await tick();
    expect(cancel).toHaveBeenCalledWith('att-1');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSuccess).not.toHaveBeenCalled();
  });
});

describe('pasted code', () => {
  it('never submits a blank code, and submits the trimmed value once', async () => {
    const submit = vi.spyOn(api.accounts, 'submitLoginCode').mockResolvedValue(undefined);
    renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    fireEvent.click(screen.getByRole('button', { name: 'Paste code instead' }));
    const field = screen.getByLabelText('Sign-in code');
    fireEvent.change(field, { target: { value: '   \t ' } });
    expect((screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.submit(field.closest('form')!);
      await tick();
    });
    expect(submit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Paste the code shown in the browser');

    fireEvent.change(field, { target: { value: '\n code-1#state \n' } });
    await act(async () => {
      fireEvent.submit(field.closest('form')!);
      fireEvent.submit(field.closest('form')!);
      await tick();
    });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith('att-1', 'code-1#state');
  });

  it('does not submit for an attempt that already ended, and shows a rejected submit', async () => {
    const submit = vi.spyOn(api.accounts, 'submitLoginCode').mockRejectedValueOnce(new Error("Error invoking remote method 'accounts:submitLoginCode': Error: This sign-in has already ended"));
    renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    fireEvent.click(screen.getByRole('button', { name: 'Paste code instead' }));
    fireEvent.change(screen.getByLabelText('Sign-in code'), { target: { value: 'abc' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
      await tick();
    });
    expect(document.body.textContent).toContain('This sign-in has already ended');
    useSignInStore.setState({ attempt: { attemptId: 'att-1', configDir: '/Users/alex/.claude-3', state: 'cancelled' } });
    await act(async () => {
      await useSignInStore.getState().submitCode();
    });
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe('Name this account: shell alias only on the explicit checkbox', () => {
  const preview = (aliasName: string, alreadyPresent = false): ShellAliasPreview => ({
    aliasName, alreadyPresent, file: '/Users/alex/.zshrc',
    line: `alias ${aliasName}='CLAUDE_CONFIG_DIR="$HOME/.claude-3" command claude'  # added by MuxCode`,
  });

  async function toNaming(o: { present?: string[] } = {}) {
    useAccountsStore.setState({ accounts: [...useAccountsStore.getState().accounts, newAccount()] });
    const previewSpy = vi.spyOn(api.accounts, 'previewShellAlias').mockImplementation(async (_id, name) => preview(name ?? 'claude-3', (o.present ?? []).includes(name ?? '')));
    const update = vi.spyOn(api.accounts, 'update').mockImplementation(async (id, patch) => ({ ...newAccount(), id, alias: patch.alias ?? 'claude-3' }));
    const install = vi.spyOn(api.accounts, 'installShellAlias').mockImplementation(async () => ({ name: 'claude-x', file: '/Users/alex/.zshrc', line: 41, installedByApp: true }));
    const utils = renderDialog();
    await start();
    await event({ state: 'success', accountId: NEW_ID });
    await waitFor(() => expect((screen.getByLabelText('Alias') as HTMLInputElement).value).toBe('claude-3'));
    return { ...utils, previewSpy, update, install };
  }

  it('never installs from a preview of an older alias (alias changed before the preview caught up)', async () => {
    const { install, update, previewSpy } = await toNaming({ present: ['claude-ops'] });
    const box = await screen.findByRole('checkbox', { name: /Add claude-3 alias/ });
    await waitFor(() => expect((box as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(box);
    expect(box.getAttribute('aria-checked')).toBe('true');
    // type a new alias that is already defined in ~/.zshrc and submit before the debounced preview runs
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'claude-ops' } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText('Alias').closest('form')!);
      await tick();
    });
    expect(update).toHaveBeenCalledWith(NEW_ID, { alias: 'claude-ops' });
    expect(previewSpy).toHaveBeenLastCalledWith(NEW_ID, 'claude-ops');
    expect(install).not.toHaveBeenCalled();
    expect(step()).toBe('success');
  });

  it('installs for the new alias when its fresh preview allows it', async () => {
    const { install, update } = await toNaming();
    const box = await screen.findByRole('checkbox', { name: /Add claude-3 alias/ });
    await waitFor(() => expect((box as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(box);
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'claude-side' } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText('Alias').closest('form')!);
      await tick();
    });
    expect(update).toHaveBeenCalledWith(NEW_ID, { alias: 'claude-side' });
    expect(install).toHaveBeenCalledTimes(1);
    expect(update.mock.invocationCallOrder[0]!).toBeLessThan(install.mock.invocationCallOrder[0]!);
  });

  it('hides the checkbox and never previews or installs when shell aliases are turned off in Settings', async () => {
    const settings = (await api.app.getInfo()).settings;
    useAppStore.setState({ settings: { ...settings, offerShellAliases: false } });
    const { install, previewSpy } = await toNaming();
    await act(async () => {
      await tick(250);
    });
    expect(screen.queryByTestId('shell-alias')).toBeNull();
    expect(previewSpy).not.toHaveBeenCalled();
    useSignInStore.setState({ installAlias: true });   // even a forced flag must not install
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(install).not.toHaveBeenCalled();
  });

  it('starts unchecked, and unchecks itself when the alias turns out to be defined already', async () => {
    const { install } = await toNaming();
    const box = await screen.findByRole('checkbox', { name: /Add claude-3 alias/ });
    expect(box.getAttribute('aria-checked')).toBe('false');
    expect(useSignInStore.getState().installAlias).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(install).not.toHaveBeenCalled();
  });

  it('keeps what the user typed when the account loads after the naming step appeared', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.spyOn(api.accounts, 'list').mockImplementation(async () => {
      await gate;
      return [...useAccountsStore.getState().accounts, newAccount()];
    });
    vi.spyOn(api.accounts, 'previewShellAlias').mockResolvedValue(null);
    renderDialog();
    await start();
    await event({ state: 'success', accountId: NEW_ID });
    expect(step()).toBe('naming');
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'claude-mine' } });
    await act(async () => {
      release();
      await tick();
    });
    expect((screen.getByLabelText('Alias') as HTMLInputElement).value).toBe('claude-mine');
  });
});

describe('wording and layout', () => {
  it('never asks for a password or a token anywhere in the flow', async () => {
    useAccountsStore.setState({ accounts: [...useAccountsStore.getState().accounts, newAccount()] });
    vi.spyOn(api.accounts, 'previewShellAlias').mockResolvedValue(null);
    renderDialog();
    const check = () => {
      expect(document.querySelector('input[type="password"]')).toBeNull();
      for (const el of document.querySelectorAll('input, label, [placeholder]')) {
        const text = `${el.textContent ?? ''} ${el.getAttribute('placeholder') ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
        expect(text).not.toMatch(/password|token|api key/i);
      }
      expect(document.body.textContent ?? '').not.toMatch(/(enter|paste|type) (your )?(password|token|api key)/i);
    };
    check();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    fireEvent.click(screen.getByRole('button', { name: 'Paste code instead' }));
    check();
    await event({ state: 'success', accountId: NEW_ID });
    check();
  });

  it('lets a long email wrap inside the dialog instead of overflowing', async () => {
    const long = `${'a-very-long-local-part-for-an-address'.repeat(3)}@example.com`;
    useAccountsStore.setState({ accounts: [...useAccountsStore.getState().accounts, newAccount({ identity: { email: long } })] });
    vi.spyOn(api.accounts, 'previewShellAlias').mockResolvedValue(null);
    renderDialog();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: long } });
    await start();
    const waitingEmail = within(screen.getByTestId('signin-dialog')).getAllByText(long)[0]!;
    expect(waitingEmail.closest('[class*="overflow-wrap:anywhere"]')).not.toBeNull();
    await event({ state: 'success', accountId: NEW_ID });
    await waitFor(() => expect(within(screen.getByTestId('signin-dialog')).getAllByText(long).length).toBeGreaterThan(0));
    const namingEmail = within(screen.getByTestId('signin-dialog')).getAllByText(long)[0]!;
    expect(namingEmail.closest('[class*="overflow-wrap:anywhere"]')).not.toBeNull();
  });
});

describe('onboarding import guards', () => {
  const WORK = '/Users/alex/.claude-work';
  const OPS = '/Users/alex/.claude-ops';
  const cands = () => [
    candidate('<default>', 'claude', { identity: { email: `${'x'.repeat(80)}@example.com` } }),
    candidate(WORK, 'claude-work'),
    candidate(OPS, 'claude-ops', { status: 'needs_signin' }),
  ];

  beforeEach(() => {
    resetStores();
  });

  it('disables every import action while importing, then shows the error and re-enables them', async () => {
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult(cands()));
    let reject!: (e: Error) => void;
    const imp = vi.spyOn(api.setup, 'importCandidates').mockImplementation(() => new Promise((_, r) => { reject = r; }));
    render(<OnboardingView />);
    await waitFor(() => expect(screen.getByRole('button', { name: /^Continue/ }).hasAttribute('disabled')).toBe(false), { timeout: 3000 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
      await tick();
    });
    const primary = () => screen.getByRole('button', { name: /Use these accounts/ }) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(primary());
      await tick();
    });
    expect(primary().disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Back/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Connect a different account/ }) as HTMLButtonElement).disabled).toBe(true);
    for (const input of screen.getAllByLabelText('Alias')) expect((input as HTMLInputElement).disabled).toBe(true);
    for (const sw of screen.getAllByRole('switch')) expect((sw as HTMLButtonElement).disabled).toBe(true);
    // Enter and a second click do nothing while the first import runs
    fireEvent.keyDown(document.body, { key: 'Enter' });
    await act(async () => {
      await useSetupStore.getState().importSelected();
      expect(await useSetupStore.getState().importOne(OPS)).toBeUndefined();
    });
    expect(imp).toHaveBeenCalledTimes(1);
    await act(async () => {
      reject(new Error("Error invoking remote method 'setup:importCandidates': Error: alias claude-work is taken"));
      await tick();
    });
    expect(screen.getByText("Couldn't import the accounts")).toBeTruthy();
    expect(document.body.textContent).toContain('alias claude-work is taken');
    expect(primary().disabled).toBe(false);
    expect(useSetupStore.getState().step).toBe('import');
  });

  it('truncates a long email on the import card', async () => {
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult(cands()));
    await useSetupStore.getState().startScan();
    useSetupStore.getState().setStep('import');
    render(<OnboardingView />);
    const title = screen.getByText(`${'x'.repeat(80)}@example.com`);
    expect(title.className).toContain('truncate');
  });

  it('does not continue from discovery with Enter while the scan is running', async () => {
    vi.spyOn(api.setup, 'scan').mockImplementation(() => new Promise(() => undefined));
    render(<OnboardingView />);
    fireEvent.keyDown(document.body, { key: 'Enter' });
    await tick();
    expect(useSetupStore.getState().step).toBe('discover');
  });

  it('keeps an untouched Import default in step with a rescan, but keeps what the user changed', async () => {
    const scan = vi.spyOn(api.setup, 'scan').mockResolvedValueOnce(scanResult(cands()));
    await useSetupStore.getState().startScan();
    expect(useSetupStore.getState().drafts[OPS]!.import).toBe(false);
    useSetupStore.getState().setAlias(WORK, 'claude-acme');
    useSetupStore.getState().setImport('<default>', false);
    // the user signed claude-ops in from a terminal and checks again
    scan.mockResolvedValueOnce(scanResult([cands()[0]!, cands()[1]!, candidate(OPS, 'claude-ops')]));
    await useSetupStore.getState().startScan({ force: true });
    const d = useSetupStore.getState().drafts;
    expect(d[OPS]!.import).toBe(true);
    expect(d[WORK]!.alias).toBe('claude-acme');
    expect(d['<default>']!.import).toBe(false);
  });
});

describe('relogin mode', () => {
  it('uses the relogin account when success carries no account id, and never shows Name this account', async () => {
    const preview = vi.spyOn(api.accounts, 'previewShellAlias');
    const update = vi.spyOn(api.accounts, 'update');
    const { onSuccess } = renderDialog({ reloginAccountId: 'acc-work' });
    await start();
    expect(screen.getByRole('dialog', { name: 'Reconnect claude-work' })).toBeTruthy();
    await event({ state: 'awaiting_browser', url: URL1 });
    await event({ state: 'verifying' });
    await event({ state: 'success' });
    expect(step()).toBe('success');
    expect(useSignInStore.getState().accountId).toBe('acc-work');
    expect(screen.queryByLabelText('Alias')).toBeNull();
    expect(preview).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    // closing on the success step reports the reconnected account without cancelling anything
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onSuccess).toHaveBeenCalledWith('acc-work');
    expect(cancel).not.toHaveBeenCalled();
  });

  it('shows a relogin that signed in as someone else as an error, without claiming nothing changed', async () => {
    renderDialog({ reloginAccountId: 'acc-work' });
    await start();
    await event({ state: 'error', error: 'Signed in as other@example.com instead of claude-work@example.com' });
    expect(step()).toBe('error');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Signed in as other@example.com instead of claude-work@example.com');
    expect(alert.textContent).not.toMatch(/No account was (changed|added)/);
    // Back returns to the explanation with the email still prefilled
    fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(step()).toBe('intro');
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('claude-work@example.com');
  });

  it('shows the error of a relogin main refuses (another sign-in runs for that profile) and Retry tries again', async () => {
    begin.mockRejectedValueOnce(new Error("Error invoking remote method 'accounts:beginLogin': Error: A sign-in for claude-work is already running"));
    renderDialog({ reloginAccountId: 'acc-work' });
    await start();
    expect(screen.getByRole('alert').textContent).toContain('A sign-in for claude-work is already running');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
      await tick();
    });
    expect(begin).toHaveBeenCalledTimes(2);
    expect(begin).toHaveBeenLastCalledWith({ emailHint: 'claude-work@example.com', sso: undefined, reloginAccountId: 'acc-work' });
    expect(step()).toBe('waiting');
  });
});

describe('email hint', () => {
  it('blocks an unusable email hint before main is called, and accepts an empty or trimmed one', async () => {
    renderDialog();
    const email = screen.getByLabelText('Email');
    for (const bad of ['alex', 'alex @example.com', '-alex@example.com', 'a@b@example.com']) {
      fireEvent.change(email, { target: { value: bad } });
      await start();
      expect(step()).toBe('intro');
      expect(screen.getByRole('alert').textContent).toBe('Enter a full email address, or leave this empty');
    }
    expect(begin).not.toHaveBeenCalled();
    fireEvent.change(email, { target: { value: '  alex@example.com ' } });
    expect(screen.queryByRole('alert')).toBeNull();
    await start();
    expect(begin).toHaveBeenCalledWith({ emailHint: 'alex@example.com', sso: undefined, reloginAccountId: undefined });
  });
});

describe('import card after signing a profile in', () => {
  it('stops showing "Needs sign-in" once the imported account is connected', async () => {
    const OPS = '/Users/alex/.claude-ops';
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult([candidate('<default>', 'claude'), candidate(OPS, 'claude-ops', { status: 'needs_signin' })]));
    const ops = account('acc-ops', 'claude-ops', { configDir: OPS, status: 'needs_signin' });
    vi.spyOn(api.setup, 'importCandidates').mockResolvedValue([ops]);
    resetStores();
    await useSetupStore.getState().startScan();
    useSetupStore.getState().setStep('import');
    render(<OnboardingView />);
    const card = () => screen.getAllByTestId('import-card').find((c) => c.getAttribute('data-key') === OPS)!;
    await act(async () => {
      fireEvent.click(within(card()).getByRole('button', { name: 'Sign in' }));
      await tick();
    });
    expect(within(card()).getByText('Needs sign-in')).toBeTruthy();
    act(() => {
      useAccountsStore.getState().applyAccounts([{ ...ops, status: 'ready' }]);
    });
    expect(within(card()).queryByText('Needs sign-in')).toBeNull();
    expect(within(card()).getByText('Connected')).toBeTruthy();
    expect(within(card()).queryByRole('button', { name: 'Sign in' })).toBeNull();
  });
});

describe('pasted code while verifying', () => {
  it('does not send another line while the attempt is being verified', async () => {
    const submit = vi.spyOn(api.accounts, 'submitLoginCode').mockResolvedValue(undefined);
    renderDialog();
    await start();
    await event({ state: 'awaiting_browser', url: URL1 });
    fireEvent.click(screen.getByRole('button', { name: 'Paste code instead' }));
    fireEvent.change(screen.getByLabelText('Sign-in code'), { target: { value: 'code-1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
      await tick();
    });
    await event({ state: 'verifying' });
    expect((screen.getByLabelText('Sign-in code') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      await useSignInStore.getState().submitCode();
    });
    expect(submit).toHaveBeenCalledTimes(1);
    // a rejected code re-enables the field for another try
    await event({ state: 'awaiting_code', error: 'Invalid code. Please make sure the full code was copied.' });
    expect((screen.getByLabelText('Sign-in code') as HTMLInputElement).disabled).toBe(false);
  });
});
