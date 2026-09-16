// Onboarding store: alias validation, import defaults, draft errors, labels and the setup actions (DESIGN §6.5, ARCHITECTURE §2b).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import {
  accountsOutsideScan, candidateMeta, candidateStatus, canImport, defaultImport, draftErrors, importDefaults, loginStatusText,
  middleEllipsis, originLabel, stepForLogin, tildify, useSetupStore, validateAlias,
} from '../../../../src/renderer/src/state/setupStore';
import { account, candidate, resetStores, scanResult } from './helpers';

beforeEach(() => resetStores());
afterEach(() => vi.restoreAllMocks());

describe('validateAlias (ALIAS_RE + uniqueness)', () => {
  it('accepts the design aliases', () => {
    for (const a of ['claude', 'claude-work', 'claude-personal', 'claude-client', 'x', '2nd', 'a'.repeat(32)]) expect(validateAlias(a)).toBeUndefined();
  });

  it('explains each kind of invalid alias', () => {
    expect(validateAlias('')).toBe('Enter an alias');
    expect(validateAlias('a'.repeat(33))).toBe('Use at most 32 characters');
    expect(validateAlias('Claude-Work')).toBe('Use lowercase letters');
    expect(validateAlias('-claude')).toBe('Start with a letter or a number');
    expect(validateAlias('claude work')).toBe('Use lowercase letters, numbers and dashes only');
    expect(validateAlias('claude_work')).toBe('Use lowercase letters, numbers and dashes only');
    expect(validateAlias('claudé')).toBe('Use lowercase letters, numbers and dashes only');
  });

  it('rejects an alias another account already uses (exact match only)', () => {
    expect(validateAlias('claude-work', ['claude', 'claude-work'])).toBe('claude-work is already used by another account');
    expect(validateAlias('claude-work-2', ['claude', 'claude-work'])).toBeUndefined();
    expect(validateAlias('claude', new Set(['claude']))).toMatch(/already used/);
  });
});

describe('import defaults (B eXacd generalised)', () => {
  const ready = candidate('<default>', 'claude');
  const work = candidate('/Users/alex/.claude-work', 'claude-work', { origins: [{ kind: 'shellAlias', aliasName: 'claude-work', file: '/Users/alex/.zshrc', line: 6 }] });

  it('turns Import on for working profiles and off for duplicates, sign-in, API key overrides and errors', () => {
    expect(defaultImport(ready)).toBe(true);
    expect(defaultImport(candidate('/Users/alex/.claude-client', 'claude-client', { status: 'plaintext_credentials' }))).toBe(true);
    expect(defaultImport(candidate('/Users/alex/.claude-ops', 'claude-ops', { status: 'needs_signin' }))).toBe(false);
    expect(defaultImport(candidate('/Users/alex/.claude-dup', 'claude-dup', { status: 'duplicate', duplicateOfKey: '<default>' }))).toBe(false);
    // a duplicate that is also overridden keeps its own status but is still a duplicate
    expect(defaultImport(candidate('/Users/alex/.claude-dup2', 'claude-dup2', { status: 'subscription_overridden', duplicateOfKey: '<default>' }))).toBe(false);
    expect(defaultImport(candidate('/Users/alex/.config/claude-api', 'claude-api', { status: 'subscription_overridden' }))).toBe(false);
    expect(defaultImport(candidate('/Users/alex/.claude', 'claude-home', { status: 'error' }))).toBe(false);
    expect(defaultImport(candidate('/Users/alex/.claude-gone', 'claude-gone', { exists: false }))).toBe(false);
  });

  it('keeps an already imported profile selected, and only error candidates cannot be imported at all', () => {
    expect(defaultImport(candidate('<default>', 'claude', { alreadyImportedAccountId: 'acc-claude', status: 'needs_signin' }))).toBe(true);
    expect(canImport(candidate('/Users/alex/.claude-ops', 'claude-ops', { status: 'needs_signin' }))).toBe(true);
    expect(canImport(candidate('/Users/alex/.claude', 'claude-home', { status: 'error' }))).toBe(false);
  });

  it('prefills every alias with the proposal', () => {
    const drafts = importDefaults(scanResult([ready, work, candidate('/Users/alex/.claude-ops', 'claude-ops', { status: 'needs_signin' })]));
    expect(Object.values(drafts)).toEqual([
      { key: '<default>', alias: 'claude', import: true },
      { key: '/Users/alex/.claude-work', alias: 'claude-work', import: true },
      { key: '/Users/alex/.claude-ops', alias: 'claude-ops', import: false },
    ]);
  });
});

describe('draftErrors', () => {
  const cands = [candidate('<default>', 'claude'), candidate('/Users/alex/.claude-work', 'claude-work'), candidate('/Users/alex/.claude-ops', 'claude-ops', { status: 'needs_signin' })];

  it('flags duplicate aliases among the selected drafts only', () => {
    const drafts = {
      '<default>': { key: '<default>', alias: 'claude', import: true },
      '/Users/alex/.claude-work': { key: '/Users/alex/.claude-work', alias: 'claude', import: true },
      '/Users/alex/.claude-ops': { key: '/Users/alex/.claude-ops', alias: 'claude', import: false },
    };
    const errors = draftErrors(drafts, cands, []);
    expect(Object.keys(errors).sort()).toEqual(['/Users/alex/.claude-work', '<default>']);
    drafts['/Users/alex/.claude-work'].import = false;
    expect(draftErrors(drafts, cands, [])).toEqual({});
  });

  it('checks the syntax of selected aliases', () => {
    const drafts = importDefaults(scanResult(cands));
    drafts['<default>']!.alias = 'My Claude';
    expect(draftErrors(drafts, cands, [])).toEqual({ '<default>': 'Use lowercase letters, numbers and dashes only' });
  });

  it('counts accounts that stay as they are, but not the ones a selected draft re-imports', () => {
    const drafts = importDefaults(scanResult(cands));
    const signedInMeanwhile = account('acc-new', 'claude-work', { configDir: '/Users/alex/.claude-3' });
    expect(draftErrors(drafts, cands, [signedInMeanwhile])).toEqual({ '/Users/alex/.claude-work': 'claude-work is already used by another account' });
    // the default profile is already imported as "claude": importing it again under the same alias is fine
    const imported = account('acc-claude', 'claude', { configDir: null });
    expect(draftErrors(drafts, cands, [imported])).toEqual({});
    // …but when that draft is switched off, its account keeps "claude", so another draft can't take it
    drafts['<default>']!.import = false;
    drafts['/Users/alex/.claude-work']!.alias = 'claude';
    expect(draftErrors(drafts, cands, [imported])).toEqual({ '/Users/alex/.claude-work': 'claude is already used by another account' });
  });
});

describe('labels', () => {
  it('describes where a profile came from', () => {
    expect(originLabel(candidate('<default>', 'claude'), '/Users/alex')).toBe('Default profile · ~/.claude');
    expect(originLabel(candidate('/Users/alex/.claude-work', 'claude-work', { origins: [{ kind: 'shellAlias', aliasName: 'claude-work', file: '/Users/alex/.zshrc', line: 6 }] }), '/Users/alex'))
      .toBe('alias claude-work in ~/.zshrc');
    expect(originLabel(candidate('/Users/alex/.claude-ops', 'claude-ops'), '/Users/alex')).toBe('~/.claude-ops · found on disk');
    expect(originLabel(candidate('/Volumes/Data/claude-x', 'claude-x'), '/Users/alex')).toBe('/Volumes/Data/claude-x · found on disk');
  });

  it('maps statuses to badges', () => {
    const base = candidate('<default>', 'claude');
    const all = [base];
    expect(candidateStatus(base, all)).toEqual({ label: 'Connected', tone: 'success', found: true });
    expect(candidateStatus({ ...base, status: 'needs_signin' }, all).label).toBe('Needs sign-in');
    expect(candidateStatus({ ...base, status: 'plaintext_credentials' }, all).label).toBe('Plaintext credentials');
    expect(candidateStatus({ ...base, status: 'subscription_overridden' }, all).label).toBe('API key override');
    expect(candidateStatus({ ...base, status: 'error' }, all).tone).toBe('error');
    const dup = candidate('/Users/alex/.config/claude-work', 'claude-work-2', { status: 'duplicate', duplicateOfKey: '<default>' });
    expect(candidateStatus(dup, [base, dup]).label).toBe('Duplicate of claude');
    expect(candidateStatus(dup, [base, dup], () => 'claude-home').label).toBe('Duplicate of claude-home');
    expect(candidateMeta({ planLabel: 'Max 20x', sessionCount: 212 })).toBe('Max 20x · 212 sessions');
    expect(candidateMeta({ sessionCount: 1 })).toBe('1 session');
  });

  it('shortens paths for display only', () => {
    expect(tildify('/Users/alex/.claude-work', '/Users/alex/')).toBe('~/.claude-work');
    expect(tildify('/Volumes/alex2/x', '/Volumes/alex')).toBe('/Volumes/alex2/x');   // a prefix of another name is not home
    expect(tildify('/Users/alex', '/Users/alex')).toBe('~');
    const long = middleEllipsis('/Applications/MuxCode.app/Contents/Resources/app.asar.unpacked/node_modules/claude', 30);
    expect(long).toHaveLength(30);
    expect(long.startsWith('/Applications')).toBe(true);
    expect(long.endsWith('/claude')).toBe(true);
  });

  it('lists accounts that are not part of the scan', () => {
    const cands = [candidate('<default>', 'claude'), candidate('/Users/alex/.claude-work', 'claude-work', { alreadyImportedAccountId: 'acc-w' })];
    const accounts = [account('acc-c', 'claude', { configDir: null }), account('acc-w', 'claude-work', { configDir: '/Users/alex/.claude-work' }), account('acc-n', 'claude-3')];
    expect(accountsOutsideScan(accounts, cands).map((a) => a.id)).toEqual(['acc-n']);
  });

  it('maps login states to dialog steps and status lines', () => {
    expect(stepForLogin('starting', false)).toBe('waiting');
    expect(stepForLogin('awaiting_code', false)).toBe('waiting');
    expect(stepForLogin('success', false)).toBe('naming');
    expect(stepForLogin('success', true)).toBe('success');
    expect(stepForLogin('error', true)).toBe('error');
    expect(stepForLogin('cancelled', false)).toBe('error');
    expect(loginStatusText({ state: 'awaiting_browser', url: 'https://claude.com/cai/oauth/authorize' })).toMatch(/claude\.ai/);
    expect(loginStatusText({ state: 'awaiting_browser' })).toMatch(/Preparing/);
    expect(loginStatusText(undefined)).toMatch(/Starting/);
  });
});

describe('useSetupStore', () => {
  const cands = [
    candidate('<default>', 'claude'),
    candidate('/Users/alex/.claude-work', 'claude-work'),
    candidate('/Users/alex/.claude-ops', 'claude-ops', { status: 'needs_signin' }),
    candidate('/Users/alex/.claude', 'claude-home', { status: 'error' }),
  ];

  it('scans once, fills the drafts and keeps edits across a rescan', async () => {
    const scan = vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult(cands));
    await useSetupStore.getState().startScan();
    await useSetupStore.getState().startScan();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(useSetupStore.getState().scanStatus).toBe('ready');
    useSetupStore.getState().setAlias('<default>', 'claude-personal');
    await useSetupStore.getState().startScan({ force: true });
    expect(scan).toHaveBeenCalledTimes(2);
    expect(useSetupStore.getState().drafts['<default>']).toEqual({ key: '<default>', alias: 'claude-personal', import: true });
  });

  it('reports a failed scan', async () => {
    vi.spyOn(api.setup, 'scan').mockRejectedValue(new Error("Error invoking remote method 'setup:scan': Error: keychain unavailable"));
    await useSetupStore.getState().startScan();
    expect(useSetupStore.getState()).toMatchObject({ scanStatus: 'error', scanError: 'keychain unavailable' });
  });

  it('never switches Import on for an error candidate', async () => {
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult(cands));
    await useSetupStore.getState().startScan();
    useSetupStore.getState().setImport('/Users/alex/.claude', true);
    expect(useSetupStore.getState().drafts['/Users/alex/.claude']!.import).toBe(false);
    useSetupStore.getState().setImport('/Users/alex/.claude-ops', true);
    expect(useSetupStore.getState().drafts['/Users/alex/.claude-ops']!.import).toBe(true);
  });

  it('imports only the selected candidates with their aliases, then moves to the connect step', async () => {
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult(cands));
    const all = [account('acc-c', 'claude-personal', { configDir: null }), account('acc-w', 'claude-work', { configDir: '/Users/alex/.claude-work' })];
    const imp = vi.spyOn(api.setup, 'importCandidates').mockResolvedValue(all);
    await useSetupStore.getState().startScan();
    useSetupStore.getState().continueFromDiscovery();
    expect(useSetupStore.getState().step).toBe('import');
    useSetupStore.getState().setAlias('<default>', 'claude-personal');
    expect(await useSetupStore.getState().importSelected()).toBe(true);
    expect(imp).toHaveBeenCalledWith([{ key: '<default>', alias: 'claude-personal' }, { key: '/Users/alex/.claude-work', alias: 'claude-work' }]);
    expect(useSetupStore.getState().step).toBe('connect');
    expect(useAccountsStore.getState().accounts.map((a) => a.alias)).toEqual(['claude-personal', 'claude-work']);
  });

  it('does not import while an alias is invalid, and skips the call when nothing is selected', async () => {
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult(cands));
    const imp = vi.spyOn(api.setup, 'importCandidates').mockResolvedValue([]);
    await useSetupStore.getState().startScan();
    useSetupStore.getState().setStep('import');
    useSetupStore.getState().setAlias('/Users/alex/.claude-work', 'claude');
    expect(await useSetupStore.getState().importSelected()).toBe(false);
    expect(useSetupStore.getState().step).toBe('import');
    useSetupStore.getState().setImport('<default>', false);
    useSetupStore.getState().setImport('/Users/alex/.claude-work', false);
    expect(await useSetupStore.getState().importSelected()).toBe(false);
    expect(imp).not.toHaveBeenCalled();
    expect(useSetupStore.getState().step).toBe('connect');
  });

  it('keeps the step and shows the error when the import fails', async () => {
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult(cands));
    vi.spyOn(api.setup, 'importCandidates').mockRejectedValue(new Error('alias claude-work is taken'));
    await useSetupStore.getState().startScan();
    useSetupStore.getState().setStep('import');
    expect(await useSetupStore.getState().importSelected()).toBe(false);
    expect(useSetupStore.getState()).toMatchObject({ step: 'import', importing: false, importError: 'alias claude-work is taken' });
  });

  it('goes straight to connect when the scan found nothing', async () => {
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult([]));
    await useSetupStore.getState().startScan();
    useSetupStore.getState().continueFromDiscovery();
    expect(useSetupStore.getState().step).toBe('connect');
  });

  it('imports one signed-out candidate on its own for a relogin', async () => {
    vi.spyOn(api.setup, 'scan').mockResolvedValue(scanResult(cands));
    const ops = account('acc-ops', 'claude-ops', { configDir: '/Users/alex/.claude-ops', status: 'needs_signin' });
    const imp = vi.spyOn(api.setup, 'importCandidates').mockResolvedValue([ops]);
    await useSetupStore.getState().startScan();
    expect(await useSetupStore.getState().importOne('/Users/alex/.claude-ops')).toBe('acc-ops');
    expect(imp).toHaveBeenCalledWith([{ key: '/Users/alex/.claude-ops', alias: 'claude-ops' }]);
    expect(useSetupStore.getState().drafts['/Users/alex/.claude-ops']!.import).toBe(true);
    expect(await useSetupStore.getState().importOne('/Users/alex/.claude')).toBeUndefined();
  });

  it('finishes onboarding and marks the settings complete', async () => {
    const complete = vi.spyOn(api.setup, 'completeOnboarding').mockResolvedValue(undefined);
    const settings = (await api.app.getInfo()).settings;
    useAppStore.setState({ settings: { ...settings, onboardingComplete: false } });
    expect(await useSetupStore.getState().finish()).toBe(true);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().settings?.onboardingComplete).toBe(true);
  });

  it('keeps onboarding open when completing fails', async () => {
    vi.spyOn(api.setup, 'completeOnboarding').mockRejectedValue(new Error('settings.json is read-only'));
    expect(await useSetupStore.getState().finish()).toBe(false);
    expect(useSetupStore.getState().finishError).toBe('settings.json is read-only');
  });
});

describe('useSetupStore: running setup again', () => {
  it('marks a finished flow so the next visit can start over', async () => {
    vi.spyOn(api.setup, 'completeOnboarding').mockResolvedValue(undefined);
    useSetupStore.getState().setStep('connect');
    expect(await useSetupStore.getState().finish()).toBe(true);
    expect(useSetupStore.getState().completed).toBe(true);
    useSetupStore.getState().reset();
    expect(useSetupStore.getState()).toMatchObject({ step: 'discover', scanStatus: 'idle', completed: false });
  });
});
