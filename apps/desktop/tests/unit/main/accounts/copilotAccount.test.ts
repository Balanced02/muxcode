// Copilot accounts stay off every Claude and Grok path: their own file, home, login runner and scan candidate.
// Nothing here spawns copilot or grok, and nothing reads config.json or auth.json.
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountIdentity, AccountOrigin, AppSettings, BinaryInfo, ScanCandidate, ScanResult } from '@shared/models';
import type { LoginAttemptInfo } from '@shared/ipc';
import { accountMonogram } from '@shared/accounts';
import { COPILOT_NO_CODE_TO_PASTE, COPILOT_NO_DEFAULT, COPILOT_SIGN_IN_UNAVAILABLE } from '@shared/providers';
import { AccountService, COPILOT_ACCOUNTS_FILE, COPILOT_NOT_ENABLED, GROK_ACCOUNTS_FILE, type AccountsFile } from '../../../../src/main/accounts/AccountService';
import { LoginRunner } from '../../../../src/main/accounts/LoginRunner';
import { accountKind } from '../../../../src/main/accounts/naming';
import { scanSystem, type ScanDeps } from '../../../../src/main/accounts/scanner';
import type { CopilotLoginRunner } from '../../../../src/main/copilot/CopilotLoginRunner';
import type { KeychainProbe } from '../../../../src/main/claude/keychain';
import { JsonStore } from '../../../../src/main/store/jsonStore';
import { defaultSettings } from '../../../../src/main/settings';
import { FAKE_CLAUDE_BIN, makeTempDir, makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

const USER = 'alex';
const NOW = 1_800_000_000_000;
const FLAGS = { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false };

let h: TempHome;
let userData: string;
let settings: AppSettings;
let service: AccountService;
let runner: LoginRunner;
let copilot: FakeCopilotLogin;
let claudeCalls: string[];
let grokProbes: number;
let ids: number;
let opened: string[];
const stores: JsonStore<AccountsFile>[] = [];
const logins: LoginAttemptInfo[] = [];

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const bin = (p: string, warning?: string): BinaryInfo => ({ path: p, version: p ? '1.0.0' : null, source: 'env', ...(warning ? { warning } : {}) });

class FakeCopilotLogin extends EventEmitter {
  readonly starts: { configDir: string | null }[] = [];
  private readonly attempts = new Map<string, LoginAttemptInfo>();
  private n = 0;
  url = 'https://github.com/login/device';

  start(o: { configDir: string | null }): LoginAttemptInfo {
    this.starts.push({ configDir: o.configDir });
    const info: LoginAttemptInfo = {
      attemptId: `cop-${++this.n}`, configDir: o.configDir ?? path.join(h.home, '.copilot'), state: 'starting', provider: 'copilot',
    };
    this.attempts.set(info.attemptId, info);
    return { ...info };
  }

  get(id: string): LoginAttemptInfo | undefined {
    const a = this.attempts.get(id);
    return a ? { ...a } : undefined;
  }

  cancel(): void { /* the test never starts a process */ }

  async waitForExit(): Promise<void> { /* already finished */ }

  urlToOpen(id: string): string | undefined {
    return this.attempts.has(id) ? this.url : undefined;
  }

  finish(id: string, state: 'success' | 'error'): void {
    const a = this.attempts.get(id);
    if (!a) throw new Error(`no attempt ${id}`);
    a.state = state;
    if (state === 'error') a.error = 'stopped';
    else delete a.error;
    this.emit('changed', { ...a });
  }
}

function acct(o: { id: string; alias: string; configDir: string | null; provider?: 'grok' | 'copilot'; appOwned?: boolean;
  identity?: AccountIdentity; origins?: AccountOrigin[]; signInLost?: boolean; statusDetail?: string }): Account {
  const identity = o.identity ?? {};
  const a: Account = {
    id: o.id, alias: o.alias, color: '#4E9F72', configDir: o.configDir, origins: o.origins ?? [{ kind: 'default' }], appOwned: o.appOwned ?? false,
    identity, kind: accountKind(identity), status: 'ready', flags: { ...FLAGS }, tierWeight: 1, addedAt: NOW - 1000, monogram: accountMonogram(o.alias),
    lastCheckedAt: 1,
  };
  if (o.provider) a.provider = o.provider;
  if (o.statusDetail) a.statusDetail = o.statusDetail;
  if (o.signInLost) a.signInLost = { reason: 'revoked', at: 5 };
  return a;
}

function writeJson(name: string, accounts: unknown[]): void {
  mkdirSync(userData, { recursive: true });
  writeFileSync(path.join(userData, name), `${JSON.stringify({ version: 1, accounts }, null, 2)}\n`);
}

function candidate(o: { provider?: 'grok' | 'copilot'; configDir: string | null; key: string; alias: string }): ScanCandidate {
  return {
    ...(o.provider ? { provider: o.provider } : {}), key: o.key, configDir: o.configDir, origins: [{ kind: o.configDir === null ? 'default' : 'discoveredDir' }],
    exists: true, keychainService: '', identity: {}, proposedAlias: o.alias, kind: 'unknown', status: 'ready', flags: { ...FLAGS },
    sessionCount: 0, warnings: [],
  };
}

function emptyScan(d: ScanDeps, candidates: ScanCandidate[] = []): ScanResult {
  return { candidates, orphanKeychainServices: [], binary: d.binary, scannedAt: NOW, git: { installed: false }, recentRepos: [] };
}

async function make(o: { copilotBinary?: () => BinaryInfo | undefined; grokBinary?: () => BinaryInfo | undefined;
  scan?: typeof scanSystem; withCopilotLogin?: boolean } = {}): Promise<AccountService> {
  const store = new JsonStore<AccountsFile>({ path: path.join(userData, 'accounts.json'), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 60_000 });
  stores.push(store);
  runner = new LoginRunner({ binary: () => FAKE_CLAUDE_BIN, baseEnv: () => ({}), loginDir: path.join(userData, 'login'), cwd: userData });
  copilot = new FakeCopilotLogin();
  const s = new AccountService({
    store, home: h.home, user: USER, probeCwd: path.join(userData, 'probe'),
    binary: () => bin(FAKE_CLAUDE_BIN), baseEnv: () => ({ HOME: h.home, SHELL: '/bin/zsh' }),
    settings: () => settings, keychain, login: runner, openExternal: async (url) => { opened.push(url); },
    updateSettings: async (patch) => { settings = { ...settings, ...patch }; return settings; },
    runAuthStatus: async (x) => { claudeCalls.push(`auth status ${x.configDir}`); return { loggedIn: true, exitCode: 0, email: 'alex@example.com' }; },
    probe: async (x) => { claudeCalls.push(`probe ${x.configDir}`); return { ok: true, durationMs: 1, models: [{ value: 'opus', displayName: 'Opus' }] }; },
    listMcpServers: async () => { claudeCalls.push('mcp'); return [{ name: 'harbor-docs', source: 'user' }]; },
    grokProbe: async () => { grokProbes++; return { provider: 'grok', ok: false, durationMs: 0, signedIn: false }; },
    now: () => NOW, newId: () => `new-${++ids}`,
    ...(o.grokBinary ? { grokBinary: o.grokBinary } : {}),
    ...(o.copilotBinary ? { copilotBinary: o.copilotBinary } : {}),
    ...(o.withCopilotLogin === false ? {} : { copilotLogin: copilot as unknown as CopilotLoginRunner }),
    ...(o.scan ? { scan: o.scan } : {}),
  });
  s.on('login', (info: LoginAttemptInfo) => logins.push({ ...info }));
  await s.load();
  return s;
}

async function until(pred: () => boolean): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > 2000) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(() => {
  h = makeTempHome();
  userData = makeTempDir('muxcode-userdata-');
  mkdirSync(path.join(userData, 'probe'), { recursive: true });
  settings = defaultSettings(h.home, () => false);
  claudeCalls = [];
  grokProbes = 0;
  ids = 0;
  opened = [];
  logins.length = 0;
});

afterEach(async () => {
  await service?.dispose();
  for (const s of stores.splice(0)) s.dispose();
  await runner?.dispose();
  h.cleanup();
});

describe('order and files', () => {
  it('keeps Claude then Grok, and appends Copilot after both', async () => {
    writeJson('accounts.json', [acct({ id: 'acc-1', alias: 'claude', configDir: null }), acct({ id: 'acc-2', alias: 'claude-work', configDir: '/Users/alex/.claude-work' })]);
    writeJson(GROK_ACCOUNTS_FILE, [acct({ id: 'grok-1', alias: 'grok', configDir: null, provider: 'grok' })]);
    writeJson(COPILOT_ACCOUNTS_FILE, [acct({ id: 'cop-1', alias: 'copilot', configDir: null, provider: 'copilot' })]);
    service = await make();
    expect(service.list().map((a) => a.id)).toEqual(['acc-1', 'acc-2', 'grok-1', 'cop-1']);
    expect(service.list().map((a) => a.provider)).toEqual([undefined, undefined, 'grok', 'copilot']);
  });

  it('a Claude-only install does not create copilot-accounts.json', async () => {
    writeJson('accounts.json', [acct({ id: 'acc-1', alias: 'claude', configDir: null })]);
    service = await make();
    await service.flush();
    expect(readdirSync(userData).filter((n) => n.endsWith('.json')).sort()).toEqual(['accounts.json']);
  });
});

describe('homes', () => {
  it('a null Copilot home is ~/.copilot, and a pair that includes Copilot uses the third overlap sentence', async () => {
    const claudeOnCopilot = acct({ id: 'c1', alias: 'claude-work', configDir: path.join(h.home, '.copilot') });
    writeJson('accounts.json', [claudeOnCopilot]);
    const seen: ScanDeps[] = [];
    service = await make({
      scan: async (d) => {
        seen.push(d);
        return emptyScan(d, [candidate({ provider: 'copilot', configDir: null, key: 'copilot:<default>', alias: 'copilot' })]);
      },
    });
    await service.scan();
    await expect(service.importCandidates([{ key: 'copilot:<default>', alias: 'copilot' }])).rejects.toThrow(
      `${path.join(h.home, '.copilot')} is also claude-work's Claude Code home: a Copilot account can't share a Claude Code home's folder`);
    expect(claudeCalls).toEqual([]);
    expect(grokProbes).toBe(0);
    expect(seen).toHaveLength(1);
  });

  it('keeps the Grok and Claude overlap sentences byte for byte', async () => {
    const grokDir = path.join(h.home, '.grok');
    const claudeDir = path.join(h.home, '.claude');
    writeJson('accounts.json', [acct({ id: 'c1', alias: 'claude-work', configDir: grokDir })]);
    writeJson(GROK_ACCOUNTS_FILE, [acct({ id: 'g1', alias: 'grok', configDir: claudeDir, provider: 'grok' })]);
    service = await make({
      grokBinary: () => bin('/usr/bin/grok'),
      scan: async (d) => emptyScan(d, [
        candidate({ provider: 'grok', configDir: null, key: 'grok:<default>', alias: 'grok-home' }),
        candidate({ configDir: null, key: '<default>', alias: 'claude' }),
      ]),
    });
    await service.scan();
    await expect(service.importCandidates([{ key: 'grok:<default>', alias: 'grok-home' }])).rejects.toThrow(
      `${grokDir} is also claude-work's Claude Code folder: a Grok home can't share a Claude account's folder`);
    await expect(service.importCandidates([{ key: '<default>', alias: 'claude' }])).rejects.toThrow(
      `${claudeDir} is also grok's Grok home: a Claude account can't share a Grok home's folder`);
    expect(grokProbes).toBe(0);
    expect(claudeCalls).toEqual([]);
  });
});

describe('scan', () => {
  it('offers ~/.copilot when it is a real directory, without config.json or a session count', async () => {
    mkdirSync(h.path('.copilot'));
    mkdirSync(h.path('.copilot', 'session-state'), { recursive: true });
    const base = { home: h.home, binary: bin(FAKE_CLAUDE_BIN), baseEnv: { HOME: h.home }, keychain, user: USER, probeCwd: h.home, existingAccounts: [] };
    const off = await scanSystem({ ...base, runAuthStatus: async () => { claudeCalls.push('auth'); return { loggedIn: false, exitCode: 1 }; } });
    expect(off.candidates.filter((c) => c.provider === 'copilot')).toEqual([]);
    const on = await scanSystem({ ...base, copilot: true, runAuthStatus: async () => { claudeCalls.push('auth'); return { loggedIn: false, exitCode: 1 }; } });
    const found = on.candidates.filter((c) => c.provider === 'copilot');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      configDir: null, key: 'copilot:<default>', status: 'ready', sessionCount: 0, warnings: [], keychainService: '',
      proposedAlias: 'copilot', flags: FLAGS, kind: 'unknown', origins: [{ kind: 'default' }],
    });
    expect(claudeCalls).toEqual([]);
  });

  it('a symlinked ~/.copilot is not a candidate', async () => {
    const other = h.path('elsewhere');
    mkdirSync(other);
    symlinkSync(other, h.path('.copilot'));
    const on = await scanSystem({
      home: h.home, binary: bin(FAKE_CLAUDE_BIN), baseEnv: { HOME: h.home }, keychain, user: USER, probeCwd: h.home, existingAccounts: [],
      copilot: true, runAuthStatus: async () => ({ loggedIn: false, exitCode: 1 }),
    });
    expect(on.candidates.filter((c) => c.provider === 'copilot')).toEqual([]);
  });

  it('attaches copilotBinary whenever it was resolved, and asks for a candidate only when the path is set', async () => {
    const seen: ScanDeps[] = [];
    const scan = async (d: ScanDeps) => { seen.push(d); return emptyScan(d); };
    service = await make({ copilotBinary: () => bin('/usr/bin/copilot'), scan });
    const withPath = await service.scan();
    expect(seen[0]?.copilot).toBe(true);
    expect(withPath.copilotBinary).toMatchObject({ path: '/usr/bin/copilot' });
    await service.dispose();
    for (const s of stores.splice(0)) s.dispose();

    seen.length = 0;
    service = await make({ copilotBinary: () => bin('', 'No copilot binary was found.'), scan });
    const empty = await service.scan();
    expect(seen[0]?.copilot).toBeUndefined();
    expect(empty.copilotBinary).toMatchObject({ path: '' });
    await service.dispose();
    for (const s of stores.splice(0)) s.dispose();

    seen.length = 0;
    service = await make({ scan });
    const absent = await service.scan();
    expect(seen[0]?.copilot).toBeUndefined();
    expect(absent.copilotBinary).toBeUndefined();
  });
});

describe('login, refresh, removal', () => {
  it('routes a Copilot sign-in to the copilot runner and never to Claude', async () => {
    const start = vi.spyOn(LoginRunner.prototype, 'start');
    const startWith = vi.spyOn(LoginRunner.prototype, 'startWith');
    service = await make({ copilotBinary: () => bin('/usr/bin/copilot') });
    const info = await service.beginLogin({ provider: 'copilot', alias: 'work' });
    expect(copilot.starts).toEqual([{ configDir: info.configDir }]);
    expect(info.configDir.startsWith(`${h.home}/.copilot-`)).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(startWith).not.toHaveBeenCalled();
    copilot.finish(info.attemptId, 'success');
    const created = service.list().find((a) => a.provider === 'copilot');
    expect(created).toMatchObject({
      alias: 'work', provider: 'copilot', appOwned: true, needsNaming: true, identity: {}, status: 'ready', flags: FLAGS, configDir: info.configDir,
    });
    expect(claudeCalls).toEqual([]);
    expect(grokProbes).toBe(0);
    start.mockRestore();
    startWith.mockRestore();
  });

  it('a Copilot re-login is chosen from the account when provider is omitted, and refuses the other two', async () => {
    writeJson(COPILOT_ACCOUNTS_FILE, [acct({
      id: 'cop-1', alias: 'copilot', configDir: path.join(h.home, '.copilot-kept'), provider: 'copilot', appOwned: true,
      identity: { email: 'a@b.example', accountUuid: 'u-1' }, signInLost: true, statusDetail: 'old',
    })]);
    writeJson('accounts.json', [acct({ id: 'acc-1', alias: 'claude', configDir: null })]);
    writeJson(GROK_ACCOUNTS_FILE, [acct({ id: 'grok-1', alias: 'grok', configDir: null, provider: 'grok' })]);
    mkdirSync(path.join(h.home, '.copilot-kept'));
    service = await make({ copilotBinary: () => bin('/usr/bin/copilot') });
    const start = vi.spyOn(runner, 'start');
    const info = await service.beginLogin({ reloginAccountId: 'cop-1' });
    expect(copilot.starts).toEqual([{ configDir: path.join(h.home, '.copilot-kept') }]);
    expect(start).not.toHaveBeenCalled();
    copilot.finish(info.attemptId, 'success');
    expect(service.get('cop-1')).toMatchObject({
      alias: 'copilot', status: 'ready', lastCheckedAt: NOW, identity: { email: 'a@b.example', accountUuid: 'u-1' },
    });
    expect(service.get('cop-1')?.signInLost).toBeUndefined();
    expect(service.get('cop-1')?.statusDetail).toBeUndefined();

    await expect(service.beginLogin({ provider: 'copilot', reloginAccountId: 'acc-1' })).rejects.toThrow('claude is a Claude account, not a Copilot one');
    await expect(service.beginLogin({ provider: 'copilot', reloginAccountId: 'grok-1' })).rejects.toThrow('grok is a Grok account, not a Copilot one');
    await expect(service.beginLogin({ provider: 'grok', reloginAccountId: 'cop-1' })).rejects.toThrow('copilot is a Copilot account, not a Grok one');
    await expect(service.beginLogin({ provider: 'grok', reloginAccountId: 'acc-1' })).rejects.toThrow('claude is a Claude account, not a Grok one');
    await expect(service.beginLogin({ provider: 'gemini' as 'grok' })).rejects.toThrow('Unknown provider "gemini"');
  });

  it('has no code to paste, cannot be the default, and only opens the GitHub device page', async () => {
    service = await make({ copilotBinary: () => bin('/usr/bin/copilot') });
    const info = await service.beginLogin({ provider: 'copilot' });
    await expect(service.submitLoginCode(info.attemptId, 'ABCD')).rejects.toThrow(COPILOT_NO_CODE_TO_PASTE);
    copilot.url = 'https://x.ai/device';
    await expect(service.openLoginUrl(info.attemptId)).rejects.toThrow('Refusing to open a verification page that is not the GitHub device page');
    copilot.url = 'https://github.com/login/device';
    await service.openLoginUrl(info.attemptId);
    expect(opened).toEqual(['https://github.com/login/device']);
    copilot.finish(info.attemptId, 'success');
    const id = service.list().find((a) => a.provider === 'copilot')!.id;
    await expect(service.setDefault(id)).rejects.toThrow(COPILOT_NO_DEFAULT);
    expect(await service.mcpServers(id)).toEqual([]);
    expect(claudeCalls).toEqual([]);
  });

  it('refresh only stamps lastCheckedAt, and a probe result is ignored', async () => {
    writeJson(COPILOT_ACCOUNTS_FILE, [acct({ id: 'cop-1', alias: 'copilot', configDir: null, provider: 'copilot' })]);
    service = await make();
    const view = await service.refresh('cop-1');
    expect(view.lastCheckedAt).toBe(NOW);
    expect(claudeCalls).toEqual([]);
    expect(grokProbes).toBe(0);
    service.applyProbeResult('cop-1', { ok: true, durationMs: 1, models: [{ value: 'opus', displayName: 'Opus' }] });
    expect(service.get('cop-1')?.models).toBeUndefined();
  });

  it('a failed new sign-in keeps the dir when config.json is present and drops it otherwise, without a .lock sibling', async () => {
    service = await make({ copilotBinary: () => bin('/usr/bin/copilot') });
    const held = await service.beginLogin({ provider: 'copilot', alias: 'held' });
    writeFileSync(path.join(held.configDir, 'config.json'), '{}\n');
    writeFileSync(`${held.configDir}.lock`, '');
    copilot.finish(held.attemptId, 'error');
    await until(() => logins.some((i) => i.attemptId === held.attemptId && i.state === 'error'));
    await new Promise((r) => setTimeout(r, 30));
    expect(existsSync(held.configDir)).toBe(true);
    expect(existsSync(`${held.configDir}.lock`)).toBe(true);

    const dropped = await service.beginLogin({ provider: 'copilot', alias: 'dropped' });
    writeFileSync(`${dropped.configDir}.lock`, '');
    copilot.finish(dropped.attemptId, 'error');
    await until(() => !existsSync(dropped.configDir));
    expect(existsSync(`${dropped.configDir}.lock`)).toBe(true);
  });

  it('removes an app-owned home without logout, and refuses an imported one with the Forget sentence', async () => {
    writeJson(COPILOT_ACCOUNTS_FILE, [acct({ id: 'cop-imp', alias: 'imported', configDir: null, provider: 'copilot' })]);
    service = await make({ copilotBinary: () => bin('/usr/bin/copilot') });
    await expect(service.removeAppOwned('cop-imp')).rejects.toThrow(
      "imported was not created by MuxCode, so MuxCode will not log it out or delete it. Use Forget to remove it from the app.");
    const info = await service.beginLogin({ provider: 'copilot', alias: 'mine' });
    copilot.finish(info.attemptId, 'success');
    const owned = service.list().find((a) => a.alias === 'mine')!;
    await service.removeAppOwned(owned.id);
    expect(existsSync(info.configDir)).toBe(false);
    expect(service.get(owned.id)).toBeUndefined();
    expect(claudeCalls).toEqual([]);
  });

  it('refuses a sign-in when no copilot was resolved, and says why when the path is empty', async () => {
    service = await make({ withCopilotLogin: false });
    await expect(service.beginLogin({ provider: 'copilot' })).rejects.toThrow(COPILOT_SIGN_IN_UNAVAILABLE);
    await service.dispose();
    for (const s of stores.splice(0)) s.dispose();
    service = await make({ copilotBinary: () => undefined });
    await expect(service.beginLogin({ provider: 'copilot' })).rejects.toThrow(COPILOT_SIGN_IN_UNAVAILABLE);
    await service.dispose();
    for (const s of stores.splice(0)) s.dispose();
    writeJson(COPILOT_ACCOUNTS_FILE, [acct({ id: 'cop-1', alias: 'copilot', configDir: null, provider: 'copilot' })]);
    service = await make({ withCopilotLogin: false });
    await expect(service.beginLogin({ reloginAccountId: 'cop-1' })).rejects.toThrow(`${COPILOT_NOT_ENABLED}, so MuxCode can't sign copilot in again`);
    await service.dispose();
    for (const s of stores.splice(0)) s.dispose();
    service = await make({ copilotBinary: () => bin('', 'No copilot binary was found.') });
    await expect(service.beginLogin({ provider: 'copilot' })).rejects.toThrow('No copilot binary was found.');
    expect(readdirSync(h.home).filter((n) => n.startsWith('.copilot'))).toEqual([]);
  });

  it('a re-login whose account disappeared reports that, and does not compare principals', async () => {
    const dir = path.join(h.home, '.copilot-kept');
    mkdirSync(dir);
    writeJson(COPILOT_ACCOUNTS_FILE, [acct({
      id: 'cop-1', alias: 'copilot', configDir: dir, provider: 'copilot', appOwned: true, identity: { accountUuid: 'u-1', email: 'a@b.example' },
    })]);
    service = await make({ copilotBinary: () => bin('/usr/bin/copilot') });
    const info = await service.beginLogin({ provider: 'copilot', reloginAccountId: 'cop-1' });
    await service.forget('cop-1');
    copilot.finish(info.attemptId, 'success');
    await until(() => logins.some((i) => i.state === 'error' && i.error === 'The account was removed while signing in'));
  });
});
