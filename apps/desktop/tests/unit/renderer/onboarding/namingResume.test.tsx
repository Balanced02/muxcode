// @vitest-environment jsdom
// Name this account must wait for the user (DESIGN §6.5, B GFAXV): once a sign-in succeeds, no background event (accounts, usage,
// summaries, activity, late login.changed) and no timer closes or resets the step. A renderer reload resumes onboarding where it was
// (sessionStorage) and reopens Name this account for an account main still marks `needsNaming`. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountUsageState, SessionSummary } from '@shared/models';
import type { ShellAliasPreview } from '@shared/ipc';
import { OnboardingView } from '../../../../src/renderer/src/components/onboarding/OnboardingView';
import { SignInDialog } from '../../../../src/renderer/src/components/onboarding/SignInDialog';
import { api } from '../../../../src/renderer/src/lib/api';
import { connectStoreEvents } from '../../../../src/renderer/src/lib/bootstrap';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { ONBOARDING_STORAGE_KEY, useSetupStore, useSignInStore } from '../../../../src/renderer/src/state/setupStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { account, candidate, installDomPolyfills, loginEvent, resetStores, scanResult, tick } from './helpers';

beforeAll(installDomPolyfills);

const NEW_ID = 'acc-new';
const WORK = '/Users/alex/.claude-work';
const existing = () => [account('acc-claude', 'claude', { configDir: null, identity: { email: 'alex@example.com' } })];
const newAccount = (o: Partial<Account> = {}) =>
  account(NEW_ID, 'claude-2', { configDir: '/Users/alex/.claude-2', appOwned: true, origins: [{ kind: 'createdByApp' }], identity: { email: 'side@example.com' }, ...o });
const preview = (aliasName: string): ShellAliasPreview => ({
  aliasName, alreadyPresent: false, file: '/Users/alex/.zshrc', line: `alias ${aliasName}='CLAUDE_CONFIG_DIR="$HOME/.claude-2" command claude'  # added by MuxCode`,
});
const scan = () => scanResult([
  candidate('<default>', 'claude', { alreadyImportedAccountId: 'acc-claude', identity: { email: 'alex@example.com' } }),
  candidate(WORK, 'claude-work', { identity: { email: 'work@example.com' } }),
]);

type SignInDialogType = typeof SignInDialog;
interface HarnessDeps {
  OnboardingView: ComponentType;
  SignInDialog: SignInDialogType;
  useUiStore: typeof useUiStore;
}

/** App's wiring (App.tsx Overlays): the onboarding route plus the one SignInDialog driven by uiStore.signIn. */
function makeHarness(d: HarnessDeps) {
  return function Harness() {
    const signIn = d.useUiStore((s) => s.signIn);
    const closeSignIn = d.useUiStore((s) => s.closeSignIn);
    return (
      <>
        <d.OnboardingView />
        <d.SignInDialog
          open={!!signIn}
          onOpenChange={(o) => !o && closeSignIn()}
          reloginAccountId={signIn?.reloginAccountId}
          namingAccountId={signIn?.namingAccountId}
          onSuccess={() => closeSignIn()}
        />
      </>
    );
  };
}
const Harness = makeHarness({ OnboardingView, SignInDialog, useUiStore });

let disconnect: () => void;
beforeEach(() => {
  resetStores({ accounts: existing() });
  window.location.hash = '#/onboarding';
  disconnect = connectStoreEvents();
  vi.spyOn(api.setup, 'scan').mockResolvedValue(scan());
  vi.spyOn(api.accounts, 'beginLogin').mockResolvedValue({ attemptId: 'att-1', state: 'starting', configDir: '/Users/alex/.claude-2' });
  vi.spyOn(api.accounts, 'cancelLogin').mockResolvedValue(undefined);
  vi.spyOn(api.accounts, 'previewShellAlias').mockImplementation(async (_id, name) => preview(name ?? 'claude-2'));
});
afterEach(() => {
  disconnect();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const dialogStep = () => document.querySelector('[data-testid="signin-dialog"]')?.getAttribute('data-step');
const aliasValue = () => (screen.getByLabelText('Alias') as HTMLInputElement).value;

/** Onboarding at "Connect your Claude accounts", then Connect another account → sign-in → success (account created). */
async function signInToNaming() {
  useSetupStore.setState({ step: 'connect', scan: scan(), scanStatus: 'ready', scanRevealed: true });
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect another account' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
    await tick();
  });
  expect(dialogStep()).toBe('waiting');
  await act(async () => {
    loginEvent({ attemptId: 'att-1', state: 'awaiting_browser', url: 'https://claude.com/cai/oauth/authorize?state=att-1' });
    loginEvent({ attemptId: 'att-1', state: 'verifying' });
    // main: accounts.changed (the new, unnamed account) goes out before login.changed success (AccountService.completeLogin)
    emitLocalMuxEvent({ type: 'accounts.changed', accounts: [...existing(), newAccount({ needsNaming: true })] });
    loginEvent({ attemptId: 'att-1', state: 'success', accountId: NEW_ID });
    await tick();
  });
  expect(dialogStep()).toBe('naming');
  await waitFor(() => expect(aliasValue()).toBe('claude-2'));
}

describe('Name this account waits for the user', () => {
  it('stays through accounts/usage/summaries/activity events, late login events and 60 s of timers', async () => {
    await signInToNaming();
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'claude-client' } });

    vi.useFakeTimers();
    const usage: AccountUsageState[] = [{ accountId: NEW_ID, probing: true }];
    const summaries: SessionSummary[] = [];
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        emitLocalMuxEvent({ type: 'accounts.changed', accounts: [...existing(), newAccount({ needsNaming: true, lastCheckedAt: i, models: [{ value: 'default' }] })] });
        emitLocalMuxEvent({ type: 'usage.changed', states: [...usage, { accountId: 'acc-claude', probing: false }] });
        emitLocalMuxEvent({ type: 'summaries.changed', summaries });
        emitLocalMuxEvent({ type: 'activity.added', entry: { id: `act-${i}`, ts: i, kind: 'account_connected', text: 'Connected claude-2', accountId: NEW_ID } });
        emitLocalMuxEvent({ type: 'projects.changed', projects: [] });
        loginEvent({ attemptId: 'att-1', state: i % 2 ? 'success' : 'verifying', accountId: NEW_ID });
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(dialogStep()).toBe('naming');
    }
    expect(screen.getByRole('dialog', { name: 'Name this account' })).toBeTruthy();
    expect(aliasValue()).toBe('claude-client');
    expect(useUiStore.getState().signIn).not.toBeNull();
    expect(useSetupStore.getState().step).toBe('connect');
    expect(useSignInStore.getState().accountId).toBe(NEW_ID);
    expect(api.accounts.cancelLogin).not.toHaveBeenCalled();
  });

  it('Skip keeps the proposed alias through accounts.confirmNaming, closes, and is not asked again', async () => {
    const confirm = vi.spyOn(api.accounts, 'confirmNaming').mockResolvedValue(newAccount());
    const update = vi.spyOn(api.accounts, 'update');
    await signInToNaming();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
      await tick();
    });
    expect(confirm).toHaveBeenCalledWith(NEW_ID);
    expect(update).not.toHaveBeenCalled();
    expect(useUiStore.getState().signIn).toBeNull();
    expect(useAccountsStore.getState().accounts.find((a) => a.id === NEW_ID)?.needsNaming).toBeUndefined();
    await act(() => tick(20));
    expect(useUiStore.getState().signIn).toBeNull();
    expect(screen.getByRole('heading', { name: 'Connect your Claude accounts' })).toBeTruthy();
  });

  it('Add account with the proposed alias unchanged confirms the naming instead of renaming', async () => {
    const confirm = vi.spyOn(api.accounts, 'confirmNaming').mockResolvedValue(newAccount());
    const update = vi.spyOn(api.accounts, 'update');
    await signInToNaming();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(confirm).toHaveBeenCalledWith(NEW_ID);
    expect(update).not.toHaveBeenCalled();
    expect(dialogStep()).toBe('success');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await act(() => tick(20));
    expect(useUiStore.getState().signIn).toBeNull();
  });
});

describe('Name this account for an account connected earlier (namingAccountId)', () => {
  it('opens straight at the name step with the email, the proposed alias and the shell alias preview', async () => {
    useAccountsStore.setState({ accounts: [...existing(), newAccount({ needsNaming: true })] });
    const update = vi.spyOn(api.accounts, 'update').mockImplementation(async (id, patch) => newAccount({ id, alias: patch.alias }));
    const onSuccess = vi.fn();
    render(<SignInDialog open onOpenChange={() => undefined} namingAccountId={NEW_ID} onSuccess={onSuccess} />);
    expect(dialogStep()).toBe('naming');
    expect(screen.getByRole('dialog', { name: 'Name this account' })).toBeTruthy();
    await waitFor(() => expect(aliasValue()).toBe('claude-2'));
    expect(document.body.textContent).toContain('side@example.com');
    const box = await screen.findByRole('checkbox', { name: /Add claude-2 alias to \/Users\/alex\/\.zshrc/ });
    expect(screen.getByLabelText('Line added to your shell file').textContent).toContain("alias claude-2='CLAUDE_CONFIG_DIR");
    expect(box.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'claude-client' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(update).toHaveBeenCalledWith(NEW_ID, { alias: 'claude-client' });
    expect(dialogStep()).toBe('success');
    expect(api.accounts.beginLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onSuccess).toHaveBeenCalledWith(NEW_ID);
  });

  it('onboarding reopens it once for an unnamed account, never over another open sign-in', async () => {
    const confirm = vi.spyOn(api.accounts, 'confirmNaming').mockRejectedValue(new Error('main is busy'));
    useUiStore.setState({ signIn: {} });
    useSetupStore.setState({ step: 'connect', scan: scan(), scanStatus: 'ready', scanRevealed: true });
    render(<Harness />);
    act(() => emitLocalMuxEvent({ type: 'accounts.changed', accounts: [...existing(), newAccount({ needsNaming: true })] }));
    expect(dialogStep()).toBe('intro');   // the user's own Add account dialog stays as it is
    act(() => useUiStore.getState().closeSignIn());
    await waitFor(() => expect(dialogStep()).toBe('naming'));
    expect(useUiStore.getState().signIn).toEqual({ namingAccountId: NEW_ID });
    // Esc skips; even when main fails to record it, the step is not forced open again in this page load
    fireEvent.keyDown(screen.getByLabelText('Alias'), { key: 'Escape' });
    await act(() => tick(20));
    expect(confirm).toHaveBeenCalledWith(NEW_ID);
    expect(useUiStore.getState().signIn).toBeNull();
    act(() => emitLocalMuxEvent({ type: 'accounts.changed', accounts: [...existing(), newAccount({ needsNaming: true })] }));
    await act(() => tick(20));
    expect(useUiStore.getState().signIn).toBeNull();
  });
});

// ---- reload --------------------------------------------------------------------------------------------------------

/** A renderer reload: fresh module instances (stores, mock backend, views); jsdom's sessionStorage survives like the browser's. */
async function reloadRenderer() {
  disconnect();
  cleanup();
  vi.resetModules();
  const [view, dialog, setup, accounts, ui, apiMod, bootstrap] = await Promise.all([
    import('../../../../src/renderer/src/components/onboarding/OnboardingView'),
    import('../../../../src/renderer/src/components/onboarding/SignInDialog'),
    import('../../../../src/renderer/src/state/setupStore'),
    import('../../../../src/renderer/src/state/accountsStore'),
    import('../../../../src/renderer/src/state/uiStore'),
    import('../../../../src/renderer/src/lib/api'),
    import('../../../../src/renderer/src/lib/bootstrap'),
  ]);
  disconnect = bootstrap.connectStoreEvents();
  const scanSpy = vi.spyOn(apiMod.api.setup, 'scan').mockResolvedValue(scan());
  vi.spyOn(apiMod.api.accounts, 'previewShellAlias').mockImplementation(async (_id, name) => preview(name ?? 'claude-2'));
  const Fresh = makeHarness({ OnboardingView: view.OnboardingView, SignInDialog: dialog.SignInDialog, useUiStore: ui.useUiStore });
  return { Harness: Fresh, setup, accounts, ui, api: apiMod.api, scanSpy };
}

describe('a renderer reload resumes onboarding', () => {
  it('at the import step with the edited aliases, without scanning again', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByRole('button', { name: /^Continue/ }).hasAttribute('disabled')).toBe(false), { timeout: 3000 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
      await tick();
    });
    const workCard = () => screen.getAllByTestId('import-card').find((c) => c.getAttribute('data-key') === WORK)!;
    fireEvent.change(within(workCard()).getByLabelText('Alias'), { target: { value: 'claude-acme' } });
    expect(window.sessionStorage.getItem(ONBOARDING_STORAGE_KEY)).toContain('claude-acme');

    const r = await reloadRenderer();
    expect(r.setup.useSetupStore.getState()).toMatchObject({ step: 'import', scanStatus: 'ready', scanRevealed: true });
    render(<r.Harness />);
    expect(screen.getByRole('heading', { name: 'We found existing Claude accounts' })).toBeTruthy();
    expect((within(workCard()).getByLabelText('Alias') as HTMLInputElement).value).toBe('claude-acme');
    await act(() => tick(20));
    expect(r.scanSpy).not.toHaveBeenCalled();
    // Back to the check: the checkmarks are shown at once (no second progressive reveal)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: "Let's set up MuxCode" })).toBeTruthy();
    expect(screen.queryAllByRole('status', { name: 'Checking' })).toHaveLength(0);
    expect((screen.getByRole('button', { name: /^Continue/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('at the check step without re-running the progressive reveal', async () => {
    render(<Harness />);
    await waitFor(() => expect(useSetupStore.getState().scanRevealed).toBe(true), { timeout: 3000 });
    const r = await reloadRenderer();
    render(<r.Harness />);
    expect(screen.getByRole('heading', { name: "Let's set up MuxCode" })).toBeTruthy();
    expect(screen.queryAllByRole('status', { name: 'Checking' })).toHaveLength(0);
    expect((screen.getByRole('button', { name: /^Continue/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(r.scanSpy).not.toHaveBeenCalled();
  });

  it('at Name this account for the account the sign-in created (the reported bug)', async () => {
    await signInToNaming();
    const r = await reloadRenderer();
    // bootstrap's loadInitialData: main still lists the account as unnamed
    vi.spyOn(r.api.accounts, 'list').mockResolvedValue([...existing(), newAccount({ needsNaming: true })]);
    const update = vi.spyOn(r.api.accounts, 'update').mockImplementation(async (id, patch) => newAccount({ id, alias: patch.alias }));
    render(<r.Harness />);
    expect(screen.getByRole('heading', { name: 'Connect your Claude accounts' })).toBeTruthy();
    expect(r.setup.useSetupStore.getState().step).toBe('connect');
    await act(async () => {
      await r.accounts.useAccountsStore.getState().load();
    });
    await waitFor(() => expect(dialogStep()).toBe('naming'));
    expect(screen.getByRole('dialog', { name: 'Name this account' })).toBeTruthy();
    await waitFor(() => expect(aliasValue()).toBe('claude-2'));
    expect(document.body.textContent).toContain('side@example.com');
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'claude-client' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
      await tick();
    });
    expect(update).toHaveBeenCalledWith(NEW_ID, { alias: 'claude-client' });
    expect(dialogStep()).toBe('success');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await act(() => tick(20));
    expect(r.ui.useUiStore.getState().signIn).toBeNull();
    expect(screen.getByRole('heading', { name: 'Connect your Claude accounts' })).toBeTruthy();
  });

  it('finishing setup clears the saved progress', async () => {
    useSetupStore.setState({ step: 'connect', scan: scan(), scanStatus: 'ready', scanRevealed: true });
    expect(window.sessionStorage.getItem(ONBOARDING_STORAGE_KEY)).not.toBeNull();
    vi.spyOn(api.setup, 'completeOnboarding').mockResolvedValue(undefined);
    await act(async () => {
      await useSetupStore.getState().finish();
    });
    expect(window.sessionStorage.getItem(ONBOARDING_STORAGE_KEY)).toBeNull();
    const r = await reloadRenderer();
    expect(r.setup.useSetupStore.getState()).toMatchObject({ step: 'discover', scanStatus: 'idle', scan: undefined });
  });
});
