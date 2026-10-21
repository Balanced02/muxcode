// @vitest-environment jsdom
// SignInDialog's Grok variant (DESIGN §6.5; grok design D16): no email hint, SSO or pasted code; `grok login --device-auth` started with
// `provider: 'grok'`; the device code large with Copy, the verification page with Copy and Open (the system browser through main), the
// self-opening-browser warning, grok's own output read-only; Grok's words when it fails; Name this account with email · tier and no shell
// alias. A re-login of a Grok account is Grok's variant without being asked. Placeholder data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoginAttemptInfo } from '@shared/ipc';
import { SignInDialog } from '../../../../src/renderer/src/components/onboarding/SignInDialog';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { loginStatusText } from '../../../../src/renderer/src/state/setupStore';
import { account, installDomPolyfills, loginEvent, resetStores, tick } from './helpers';

beforeAll(installDomPolyfills);

const DIR = '/Users/alex/.grok-account';
const URL = 'https://accounts.x.ai/oauth2/device?user_code=ABCD-EF12';
const OUTPUT = `To sign in, open this URL in your browser:\n\n  ${URL}\n\nConfirm this code in your browser:\n\n  ABCD-EF12\n\nWaiting for authorization...`;
const grokAccount = () => account('acc-grok', 'grok-work', {
  provider: 'grok', configDir: '/Users/alex/.grok-work', appOwned: true, planLabel: 'SuperGrok', identity: { email: 'grok@example.com' },
  flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
});

let begin: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetStores({ accounts: [account('acc-claude', 'claude', { configDir: null }), grokAccount()] });
  begin = vi.spyOn(api.accounts, 'beginLogin').mockImplementation(async () => ({ attemptId: 'att-g', state: 'starting', configDir: DIR, provider: 'grok' }));
  vi.spyOn(api.accounts, 'cancelLogin').mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const step = () => document.querySelector('[data-testid="signin-dialog"]')?.getAttribute('data-step');
const event = async (attempt: Partial<LoginAttemptInfo> & Pick<LoginAttemptInfo, 'state'>) => {
  await act(async () => {
    loginEvent({ attemptId: 'att-g', configDir: DIR, provider: 'grok', ...attempt });
    await tick();
  });
};
async function start() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
    await tick();
  });
}

describe('SignInDialog: Grok', () => {
  it('explains a device-code sign-in with no email or SSO, and starts grok login with provider grok', async () => {
    render(<SignInDialog open onOpenChange={() => undefined} provider="grok" />);
    expect(screen.getByRole('dialog', { name: 'Connect a Grok account' })).toBeTruthy();
    expect(document.querySelector('[data-testid="signin-dialog"]')!.getAttribute('data-provider')).toBe('grok');
    expect(screen.queryByLabelText('Email')).toBeNull();
    expect(screen.queryByRole('switch', { name: /single sign-on/i })).toBeNull();
    expect(document.body.textContent).toContain('device-code sign-in');
    await start();
    expect(begin).toHaveBeenCalledWith({ provider: 'grok', reloginAccountId: undefined });
    expect(step()).toBe('waiting');
  });

  it('shows the code, the page and the output; Copy code, Copy link and Open verification page; no code to paste', async () => {
    render(<SignInDialog open onOpenChange={() => undefined} provider="grok" />);
    await start();
    expect(screen.getByTestId('signin-status').textContent).toContain('Starting grok login');
    const open = screen.getByRole('button', { name: /Open verification page/ }) as HTMLButtonElement;
    expect(open.disabled).toBe(true);

    await event({ state: 'awaiting_browser', url: URL, userCode: 'ABCD-EF12', outputTail: OUTPUT });
    expect(screen.getByLabelText('Device code ABCD-EF12').textContent).toBe('ABCD-EF12');
    expect(screen.getByTestId('signin-status').textContent).toContain('Waiting for you to confirm the code at xAI');
    expect(screen.getByTestId('signin-status').textContent).toContain(URL);
    expect(screen.getByTestId('grok-login-output').textContent).toBe(OUTPUT);
    expect(document.body.textContent).toMatch(/grok may also open this page in your default browser by itself/);
    expect(screen.queryByText('Paste code instead')).toBeNull();

    const openUrl = vi.spyOn(api.accounts, 'openLoginUrl').mockResolvedValue(undefined);
    const copy = vi.spyOn(api.app, 'copyText').mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Open verification page/ }));
      fireEvent.click(screen.getByRole('button', { name: /Copy code/ }));
      fireEvent.click(screen.getByRole('button', { name: /Copy link/ }));
      await tick();
    });
    expect(openUrl).toHaveBeenCalledWith('att-g');
    expect(copy.mock.calls).toEqual([['ABCD-EF12'], [URL]]);

    // An event without the code keeps the one already shown.
    await event({ state: 'awaiting_browser', url: URL, outputTail: `${OUTPUT}\n` });
    expect(screen.getByLabelText('Device code ABCD-EF12')).toBeTruthy();
  });

  it('names the new account with email · tier and offers no shell alias', async () => {
    const created = account('acc-grok-new', 'grok-example', {
      provider: 'grok', configDir: DIR, appOwned: true, needsNaming: true, planLabel: 'SuperGrok Heavy', identity: { email: 'grok@example.com' },
    });
    useAccountsStore.setState({ accounts: [...useAccountsStore.getState().accounts, created] });
    const preview = vi.spyOn(api.accounts, 'previewShellAlias');
    render(<SignInDialog open onOpenChange={() => undefined} provider="grok" />);
    await start();
    await event({ state: 'success', accountId: 'acc-grok-new' });
    expect(step()).toBe('naming');
    expect(document.body.textContent).toContain('grok@example.com · SuperGrok Heavy');
    expect(screen.getByRole('button', { name: 'grok-personal' })).toBeTruthy();   // Grok's example chips
    expect((screen.getByRole('button', { name: 'grok-work' }) as HTMLButtonElement).disabled).toBe(true);   // taken
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
    expect(preview).not.toHaveBeenCalled();
    expect(screen.queryByTestId('shell-alias')).toBeNull();
  });

  it("a failure reads grok's error and Grok's words", async () => {
    render(<SignInDialog open onOpenChange={() => undefined} provider="grok" />);
    await start();
    await event({ state: 'error', error: 'grok login exited with code 1: Authorization denied.' });
    expect(step()).toBe('error');
    expect(document.body.textContent).toContain('grok login exited with code 1: Authorization denied.');
    expect(document.body.textContent).toContain('No account was added. Try again, or go back.');
    expect(document.body.textContent).not.toContain('email and SSO');
  });

  it('reconnecting a Grok account is the Grok variant without being asked', async () => {
    render(<SignInDialog open onOpenChange={() => undefined} reloginAccountId="acc-grok" />);
    expect(screen.getByRole('dialog', { name: 'Reconnect grok-work' })).toBeTruthy();
    expect(screen.queryByLabelText('Email')).toBeNull();
    await start();
    expect(begin).toHaveBeenCalledWith({ provider: 'grok', reloginAccountId: 'acc-grok' });
  });

  it('a Claude sign-in is unchanged', async () => {
    render(<SignInDialog open onOpenChange={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'Connect a Claude account' })).toBeTruthy();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(loginStatusText({ state: 'awaiting_browser', url: 'https://claude.com/x' })).toBe('Waiting for you to finish signing in on claude.ai');
    expect(loginStatusText({ state: 'starting' }, 'grok')).toBe('Starting grok login…');
  });
});
