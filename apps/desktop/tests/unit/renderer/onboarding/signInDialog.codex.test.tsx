// @vitest-environment jsdom
// SignInDialog's Codex variant: no email hint, SSO or pasted code; the browser sign-in by default ("Open sign-in page" on the attempt's
// url), and "Use a code instead", which ends that attempt and starts one with `codexDeviceCode`, showing the code and the ChatGPT setting
// it needs (TF 13.3). A re-login of a Codex account is Codex's variant without being asked. Placeholder data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoginAttemptInfo } from '@shared/ipc';
import { CODEX_DEVICE_CODE_HINT } from '@shared/providers';
import { SignInDialog } from '../../../../src/renderer/src/components/onboarding/SignInDialog';
import { api } from '../../../../src/renderer/src/lib/api';
import { loginStatusText } from '../../../../src/renderer/src/state/setupStore';
import { account, installDomPolyfills, loginEvent, resetStores, tick } from './helpers';

beforeAll(installDomPolyfills);

const DIR = '/Users/alex/.codex-account';
const BROWSER_URL = 'https://auth.openai.com/oauth/authorize?client_id=mock';
const DEVICE_URL = 'https://auth.openai.com/codex/device';
const codexAccount = () => account('acc-codex', 'codex-work', {
  provider: 'codex', configDir: '/Users/alex/.codex-work', appOwned: true, planLabel: 'Pro', identity: { email: 'codex@example.com' },
  flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
});

let begin: ReturnType<typeof vi.spyOn>;
let cancel: ReturnType<typeof vi.spyOn>;
let attempts = 0;

beforeEach(() => {
  attempts = 0;
  resetStores({ accounts: [account('acc-claude', 'claude', { configDir: null }), codexAccount()] });
  begin = vi.spyOn(api.accounts, 'beginLogin').mockImplementation(async () => ({ attemptId: `att-${++attempts}`, state: 'starting', configDir: DIR, provider: 'codex' }));
  cancel = vi.spyOn(api.accounts, 'cancelLogin').mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const step = () => document.querySelector('[data-testid="signin-dialog"]')?.getAttribute('data-step');
const event = async (attemptId: string, attempt: Partial<LoginAttemptInfo> & Pick<LoginAttemptInfo, 'state'>) => {
  await act(async () => {
    loginEvent({ attemptId, configDir: DIR, provider: 'codex', ...attempt });
    await tick();
  });
};
const click = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
    await tick();
  });
};
const start = () => click(screen.getByRole('button', { name: /^Continue/ }));

describe('SignInDialog: Codex', () => {
  it('starts the browser sign-in with provider codex and no email or SSO', async () => {
    render(<SignInDialog open onOpenChange={() => undefined} provider="codex" />);
    expect(screen.getByRole('dialog', { name: 'Connect a Codex account' })).toBeTruthy();
    expect(document.querySelector('[data-testid="signin-dialog"]')!.getAttribute('data-provider')).toBe('codex');
    expect(screen.queryByLabelText('Email')).toBeNull();
    await start();
    expect(begin).toHaveBeenCalledWith({ provider: 'codex', reloginAccountId: undefined });
    expect(step()).toBe('waiting');
  });

  it('offers Open sign-in page on the attempt url, with no device code and no code to paste', async () => {
    const open = vi.spyOn(api.accounts, 'openLoginUrl').mockResolvedValue(undefined);
    render(<SignInDialog open onOpenChange={() => undefined} provider="codex" />);
    await start();
    expect(screen.getByTestId('signin-status').textContent).toContain('Starting Codex sign-in');
    await event('att-1', { state: 'awaiting_browser', url: BROWSER_URL });
    expect(screen.getByTestId('signin-status').textContent).toContain('Waiting for you to finish signing in at OpenAI');
    expect(screen.getByTestId('signin-status').textContent).toContain(BROWSER_URL);
    expect(screen.queryByTestId('codex-device-code')).toBeNull();
    expect(screen.queryByText(/Paste code/)).toBeNull();
    await click(screen.getByRole('button', { name: /Open sign-in page/ }));
    expect(open).toHaveBeenCalledWith('att-1');
  });

  it('"Use a code instead" cancels the browser attempt first, then restarts with codexDeviceCode and shows the code and the hint', async () => {
    render(<SignInDialog open onOpenChange={() => undefined} provider="codex" />);
    await start();
    await event('att-1', { state: 'awaiting_browser', url: BROWSER_URL });
    await click(screen.getByRole('button', { name: 'Use a code instead' }));
    expect(cancel).toHaveBeenCalledWith('att-1');
    expect(cancel.mock.invocationCallOrder[0]!).toBeLessThan(begin.mock.invocationCallOrder[1]!);
    expect(begin).toHaveBeenLastCalledWith({ provider: 'codex', reloginAccountId: undefined, codexDeviceCode: true });
    expect(step()).toBe('waiting');

    await event('att-2', { state: 'awaiting_browser', url: DEVICE_URL, userCode: 'WXYZ-5678' });
    expect(screen.getByLabelText('Device code WXYZ-5678').textContent).toBe('WXYZ-5678');
    expect(screen.getByTestId('codex-device-hint').textContent).toBe(CODEX_DEVICE_CODE_HINT);
    expect(screen.getByTestId('signin-status').textContent).toContain('Waiting for you to confirm the code at OpenAI');
    expect(screen.getByRole('button', { name: /Open verification page/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use a code instead' })).toBeNull();
  });

  it('Retry keeps the device code; Back returns to the browser sign-in', async () => {
    render(<SignInDialog open onOpenChange={() => undefined} provider="codex" />);
    await start();
    await event('att-1', { state: 'awaiting_browser', url: BROWSER_URL });
    await click(screen.getByRole('button', { name: 'Use a code instead' }));
    await event('att-2', { state: 'error' });
    expect(document.body.textContent).toContain('Codex reported an error during sign-in.');
    await click(screen.getByRole('button', { name: /Retry/ }));
    expect(begin).toHaveBeenLastCalledWith({ provider: 'codex', reloginAccountId: undefined, codexDeviceCode: true });
    await event('att-3', { state: 'error' });
    await click(screen.getByRole('button', { name: /Back/ }));
    await start();
    expect(begin).toHaveBeenLastCalledWith({ provider: 'codex', reloginAccountId: undefined });
  });

  it('reconnecting a Codex account is the Codex variant without being asked', async () => {
    render(<SignInDialog open onOpenChange={() => undefined} reloginAccountId="acc-codex" />);
    expect(document.querySelector('[data-testid="signin-dialog"]')!.getAttribute('data-provider')).toBe('codex');
    await start();
    expect(begin).toHaveBeenCalledWith({ provider: 'codex', reloginAccountId: 'acc-codex' });
  });

  it('words each state as Codex', () => {
    expect(loginStatusText(undefined, 'codex')).toBe('Starting Codex sign-in…');
    expect(loginStatusText({ state: 'awaiting_browser', provider: 'codex' })).toBe('Preparing the sign-in page…');
  });
});
