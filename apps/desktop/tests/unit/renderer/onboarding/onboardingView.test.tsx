// @vitest-environment jsdom
// OnboardingView (DESIGN §6.5): scanning skeleton → checklist → import cards (defaults, alias validation) → connect → finish.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScanResult } from '@shared/models';
import { OnboardingView } from '../../../../src/renderer/src/components/onboarding/OnboardingView';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useSetupStore } from '../../../../src/renderer/src/state/setupStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { account, candidate, installDomPolyfills, resetStores, scanResult, tick } from './helpers';

beforeAll(installDomPolyfills);

const WORK = '/Users/alex/.claude-work';
const OPS = '/Users/alex/.claude-ops';
const DUP = '/Users/alex/.config/claude-work';
const scan = () => scanResult([
  candidate('<default>', 'claude', { planLabel: 'Max 20x', sessionCount: 212, identity: { email: 'alex@example.com' } }),
  candidate(WORK, 'claude-work', {
    origins: [{ kind: 'shellAlias', aliasName: 'claude-work', file: '/Users/alex/.zshrc', line: 6 }], identity: { email: 'work@example.com' },
    warnings: ['Organization policy limits present (policy-limits.json)'],
  }),
  candidate(OPS, 'claude-ops', { status: 'needs_signin', identity: { email: 'ops@example.com' } }),
  candidate(DUP, 'claude-work-2', { status: 'duplicate', duplicateOfKey: WORK, identity: { email: 'work@example.com' }, warnings: ['Same Claude account as claude-work'] }),
], { orphanKeychainServices: ['Claude Code-credentials-6dad957d'] });

beforeEach(() => {
  resetStores();
  window.location.hash = '#/onboarding';
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderScanned(result: ScanResult = scan()) {
  vi.spyOn(api.setup, 'scan').mockResolvedValue(result);
  render(<OnboardingView />);
  await waitFor(() => expect(screen.getByRole('button', { name: /^Continue/ }).hasAttribute('disabled')).toBe(false), { timeout: 3000 });
}

const cards = () => screen.getAllByTestId('import-card');
const card = (key: string) => cards().find((c) => c.getAttribute('data-key') === key)!;
const importSwitch = (key: string) => within(card(key)).getByRole('switch');
const aliasInput = (key: string) => within(card(key)).getByLabelText('Alias') as HTMLInputElement;

describe('OnboardingView: discovery', () => {
  it('shows skeleton rows while scanning, then one checked row per finding', async () => {
    let resolve!: (r: ScanResult) => void;
    vi.spyOn(api.setup, 'scan').mockImplementation(() => new Promise((r) => { resolve = r; }));
    render(<OnboardingView />);
    expect(screen.getByRole('heading', { name: "Let's set up MuxCode" })).toBeTruthy();
    expect(screen.getAllByRole('status', { name: 'Checking' })).toHaveLength(4);
    expect((screen.getByRole('button', { name: /^Continue/ }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      resolve(scan());
      await tick();
    });
    const text = () => document.body.textContent ?? '';
    await waitFor(() => expect(screen.queryAllByRole('status', { name: 'Checking' })).toHaveLength(0), { timeout: 3000 });
    expect(text()).toContain('Claude Code');
    expect(text()).toContain('v2.1.273');
    expect(text()).toContain('alex@example.com');
    expect(text()).toContain('alias claude-work in /Users/alex/.zshrc');
    expect(text()).toContain('Needs sign-in');
    expect(text()).toContain('Duplicate of claude-work');
    expect(text()).toContain('Alex Example · alex@example.com');
    expect(text()).toContain('1 in /Users/alex/Projects');
    expect(text()).toContain('Credentials stay in the macOS Keychain, managed by Claude Code');
  });

  it('expands the advanced details with config paths, keychain items and warnings', async () => {
    await renderScanned();
    const toggle = screen.getByRole('button', { name: 'Show advanced details' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    const details = document.getElementById('onboarding-advanced')!;
    expect(details.textContent).toContain('CLAUDE_CONFIG_DIR unset (~/.claude)');
    expect(details.textContent).toContain(WORK);
    expect(details.textContent).toContain('Claude Code-credentials-6dad957d');
    expect(details.textContent).toContain('Organization policy limits present (policy-limits.json)');
    expect(details.textContent).toContain('Same Claude account as claude-work');
    expect(screen.getByRole('button', { name: 'Hide advanced details' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('lists the Grok homes found once a grok is, and only the CLI row without one (MUXCODE_EXPERIMENTAL_GROK=1)', async () => {
    const grok = (key: string, configDir: string | null) => candidate(key, configDir ? 'grok-work' : 'grok', {
      provider: 'grok', configDir, origins: [configDir ? { kind: 'discoveredDir' } : { kind: 'default' }], keychainService: '', identity: {},
      kind: 'unknown', sessionCount: 3,
    });
    const found = scanResult([...scan().candidates, grok('grok:<default>', null), grok('grok:/Users/alex/grok-work', '/Users/alex/grok-work')], {
      grokBinary: { path: '/Users/alex/.local/bin/grok', version: '1.0.62', source: 'system' },
    });
    await renderScanned(found);
    const text = () => document.body.textContent ?? '';
    expect(text()).toContain('Grok Build CLI');
    expect(text()).toContain('Default Grok home · ~/.grok · checked when imported');
    expect(text()).toContain('/Users/alex/grok-work · Grok home · checked when imported');
    cleanup();

    resetStores();
    await renderScanned(scanResult(scan().candidates, { grokBinary: { path: '', version: null, source: 'system', warning: 'No grok-native was found' } }));
    expect(text()).toContain('Not found. Install it with npm i -g @xai-official/grok to add Grok accounts.');
    expect(text()).not.toContain('checked when imported');
    expect(text()).not.toContain('No signed-in Grok home found.');
  });

  it('shows the scan error with Try again', async () => {
    const spy = vi.spyOn(api.setup, 'scan').mockRejectedValueOnce(new Error('Claude Code did not answer')).mockResolvedValueOnce(scan());
    render(<OnboardingView />);
    await screen.findByText("Couldn't check this machine");
    expect(document.body.textContent).toContain('Claude Code did not answer');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await tick();
    });
    expect(spy).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.body.textContent).toContain('work@example.com'));
  });
});

describe('OnboardingView: import', () => {
  async function toImport() {
    await renderScanned();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
      await tick();
    });
    expect(useSetupStore.getState().step).toBe('import');
  }

  it('prefills aliases and switches Import off for the signed-out profile and the duplicate', async () => {
    await toImport();
    expect(screen.getByRole('heading', { name: 'We found existing Claude accounts' })).toBeTruthy();
    expect(cards()).toHaveLength(4);
    expect(aliasInput('<default>').value).toBe('claude');
    expect(aliasInput(WORK).value).toBe('claude-work');
    expect(importSwitch('<default>').getAttribute('aria-checked')).toBe('true');
    expect(importSwitch(WORK).getAttribute('aria-checked')).toBe('true');
    expect(importSwitch(OPS).getAttribute('aria-checked')).toBe('false');
    expect(importSwitch(DUP).getAttribute('aria-checked')).toBe('false');
    expect(aliasInput(OPS).disabled).toBe(true);
    expect(within(card(OPS)).getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(within(card(DUP)).getByText('Duplicate of claude-work')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Use these accounts/ })).toBeTruthy();
  });

  it('blocks importing while aliases collide or are invalid', async () => {
    await toImport();
    fireEvent.click(importSwitch(DUP));
    fireEvent.change(aliasInput(DUP), { target: { value: 'claude-work' } });
    expect(within(card(DUP)).getByRole('alert').textContent).toBe('claude-work is already used by another account');
    expect(within(card(WORK)).getByRole('alert').textContent).toBe('claude-work is already used by another account');
    expect((screen.getByRole('button', { name: /Use these accounts/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(aliasInput(DUP), { target: { value: 'Work Copy' } });
    expect(within(card(DUP)).getByRole('alert').textContent).toBe('Use lowercase letters, numbers and dashes only');
    fireEvent.click(importSwitch(DUP));
    expect(within(card(DUP)).queryByRole('alert')).toBeNull();
    expect((screen.getByRole('button', { name: /Use these accounts/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('imports the selection and lists the accounts on the connect step, then finishes to #/home', async () => {
    await toImport();
    fireEvent.change(aliasInput('<default>'), { target: { value: 'claude-personal' } });
    const imported = [
      account('acc-c', 'claude-personal', { configDir: null, identity: { email: 'alex@example.com' }, mcpServers: [{ name: 'linear', source: 'user' }, { name: 'github', source: 'user' }] }),
      account('acc-w', 'claude-work', { configDir: WORK, identity: { email: 'work@example.com' } }),
    ];
    const imp = vi.spyOn(api.setup, 'importCandidates').mockResolvedValue(imported);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Use these accounts/ }));
      await tick();
    });
    expect(imp).toHaveBeenCalledWith([{ key: '<default>', alias: 'claude-personal' }, { key: WORK, alias: 'claude-work' }]);
    expect(screen.getByRole('heading', { name: 'Connect your Claude accounts' })).toBeTruthy();
    const rows = screen.getAllByTestId('connect-row');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('claude-personal'),
      expect.stringContaining('claude-work'),
    ]);
    expect(rows[0]!.textContent).toContain('2 MCP · linear, github');
    expect(rows[0]!.textContent).toContain('Connected');

    fireEvent.click(screen.getByRole('button', { name: 'Connect another account' }));
    expect(useUiStore.getState().signIn).toEqual({});
    useUiStore.setState({ signIn: null });

    const settings = (await api.app.getInfo()).settings;
    useAppStore.setState({ settings: { ...settings, onboardingComplete: false } });
    const complete = vi.spyOn(api.setup, 'completeOnboarding').mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Finish setup/ }));
      await tick();
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().settings?.onboardingComplete).toBe(true);
    expect(window.location.hash).toBe('#/home');

    // Visiting #/onboarding again after finishing starts over with a fresh scan.
    cleanup();
    const rescan = vi.spyOn(api.setup, 'scan').mockClear();
    render(<OnboardingView />);
    expect(screen.getByRole('heading', { name: "Let's set up MuxCode" })).toBeTruthy();
    await waitFor(() => expect(rescan).toHaveBeenCalledTimes(1));
  });

  it('signs a signed-out profile in by importing it and opening the relogin dialog', async () => {
    await toImport();
    const ops = account('acc-ops', 'claude-ops', { configDir: OPS, status: 'needs_signin' });
    vi.spyOn(api.setup, 'importCandidates').mockResolvedValue([ops]);
    await act(async () => {
      fireEvent.click(within(card(OPS)).getByRole('button', { name: 'Sign in' }));
      await tick();
    });
    expect(useUiStore.getState().signIn).toEqual({ reloginAccountId: 'acc-ops' });
    expect(importSwitch(OPS).getAttribute('aria-checked')).toBe('true');
  });

  it('shows accounts connected during onboarding as connected cards', async () => {
    await toImport();
    act(() => {
      useAccountsStore.getState().applyAccounts([account('acc-new', 'claude-3', { configDir: '/Users/alex/.claude-3', identity: { email: 'side@example.com' } })]);
    });
    const extra = screen.getByTestId('import-connected');
    expect(extra.textContent).toContain('side@example.com');
    expect(extra.textContent).toContain('claude-3');
  });
});

describe('OnboardingView: connect', () => {
  it('offers the empty state when no account is connected, and Reconnect for a disconnected one', async () => {
    await renderScanned(scanResult([]));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
      await tick();
    });
    expect(screen.getByTestId('connect-empty').textContent).toContain('Connect a Claude account');
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
    expect(useUiStore.getState().signIn).toEqual({});
    act(() => {
      useUiStore.setState({ signIn: null });
      useAccountsStore.getState().applyAccounts([account('acc-work', 'claude-work', { status: 'needs_signin' })]);
    });
    const row = screen.getByTestId('connect-row');
    expect(row.textContent).toContain('Disconnected');
    fireEvent.click(within(row).getByRole('button', { name: 'Reconnect' }));
    expect(useUiStore.getState().signIn).toEqual({ reloginAccountId: 'acc-work' });
  });
});
