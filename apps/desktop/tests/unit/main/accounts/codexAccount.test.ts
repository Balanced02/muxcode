// Codex accounts stay off every Claude, Grok and Copilot path: their own file, home, login runner and scan candidate. Unlike Copilot a home
// is probed, through an injected fake here, so nothing spawns codex and nothing opens auth.json.
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountIdentity, AccountOrigin, AppSettings, BinaryInfo, ScanCandidate, ScanResult, UsageSnapshot } from '@shared/models';
import type { LoginAttemptInfo } from '@shared/ipc';
import { accountMonogram } from '@shared/accounts';
import { CODEX_DEFAULT_CANDIDATE_KEY, CODEX_NO_CODE_TO_PASTE, CODEX_NO_DEFAULT, CODEX_SIGN_IN_UNAVAILABLE } from '@shared/providers';
import { AccountService, CODEX_ACCOUNTS_FILE, CODEX_NOT_ENABLED, COPILOT_ACCOUNTS_FILE, GROK_ACCOUNTS_FILE, type AccountsFile } from '../../../../src/main/accounts/AccountService';
import { LoginRunner } from '../../../../src/main/accounts/LoginRunner';
import { accountKind, codexSlugForDir, proposeCodexAlias } from '../../../../src/main/accounts/naming';
import { CODEX_CANDIDATE_WARNING, CODEX_SHARED_HOME_WARNING, scanSystem, type ScanDeps } from '../../../../src/main/accounts/scanner';
import type { CodexLoginRunner } from '../../../../src/main/codex/CodexLoginRunner';
import { codexHomeKey, codexHomeMutex } from '../../../../src/main/codex/homeMutex';
import type { CodexProbeResult } from '../../../../src/main/codex/probe';
import type { KeychainProbe } from '../../../../src/main/claude/keychain';
import { JsonStore } from '../../../../src/main/store/jsonStore';
import { defaultSettings, migrateSettings } from '../../../../src/main/settings';
import { FAKE_CLAUDE_BIN, makeTempDir, makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

const USER = 'alex';
const NOW = 1_800_000_000_000;
const FLAGS = { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false };
const SIGN_IN_URL = 'https://auth.openai.com/codex/device';
const SIGNED_IN: CodexProbeResult = {
  ok: true, signedIn: true, identity: { email: 'alex@example.com', subscriptionType: 'pro' },
  models: [{ value: 'gpt-fake', displayName: 'GPT Fake', isDefault: true }],
};
const SNAPSHOT: UsageSnapshot = { provider: 'codex', accountId: '', windows: [], observedAt: NOW, source: 'probe' };

let h: TempHome;
let userData: string;
let settings: AppSettings;
let service: AccountService;
let runner: LoginRunner;
let codex: FakeCodexLogin;
let claudeCalls: string[];
let grokProbes: number;
let ids: number;
let opened: string[];
let probes: { binary: string; configDir: string | null; accountId?: string }[];
let probeResult: CodexProbeResult | (() => Promise<CodexProbeResult>);
let usage: { accountId: string; snapshot?: UsageSnapshot }[];
const stores: JsonStore<AccountsFile>[] = [];
const logins: LoginAttemptInfo[] = [];

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const bin = (p: string, warning?: string): BinaryInfo => ({ path: p, version: p ? '0.166.0' : null, source: 'env', ...(warning ? { warning } : {}) });
const codexBin = () => bin('/usr/bin/codex');

class FakeCodexLogin extends EventEmitter {
  readonly starts: { configDir: string | null; deviceCode?: boolean }[] = [];
  private readonly attempts = new Map<string, LoginAttemptInfo>();
  private n = 0;
  url = SIGN_IN_URL;

  start(o: { configDir: string | null; deviceCode?: boolean }): LoginAttemptInfo {
    this.starts.push({ ...o });
    const info: LoginAttemptInfo = {
      attemptId: `cdx-${++this.n}`, configDir: o.configDir ?? path.join(h.home, '.codex'), state: 'starting', provider: 'codex',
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

function acct(o: { id: string; alias: string; configDir: string | null; provider?: 'grok' | 'copilot' | 'codex'; appOwned?: boolean;
  identity?: AccountIdentity; origins?: AccountOrigin[]; signInLost?: boolean }): Account {
  const identity = o.identity ?? {};
  const a: Account = {
    id: o.id, alias: o.alias, color: '#4E9F72', configDir: o.configDir, origins: o.origins ?? [{ kind: 'default' }], appOwned: o.appOwned ?? false,
    identity, kind: accountKind(identity), status: 'ready', flags: { ...FLAGS }, tierWeight: 1, addedAt: NOW - 1000, monogram: accountMonogram(o.alias),
    lastCheckedAt: 1,
  };
  if (o.provider) a.provider = o.provider;
  if (o.signInLost) a.signInLost = { reason: 'revoked', at: 5 };
  return a;
}

function writeJson(name: string, accounts: unknown[]): void {
  mkdirSync(userData, { recursive: true });
  writeFileSync(path.join(userData, name), `${JSON.stringify({ version: 1, accounts }, null, 2)}\n`);
}

function candidate(o: { configDir: string | null; key: string; alias: string }): ScanCandidate {
  return {
    provider: 'codex', key: o.key, configDir: o.configDir, origins: [{ kind: o.configDir === null ? 'default' : 'discoveredDir' }],
    exists: true, keychainService: '', identity: {}, proposedAlias: o.alias, kind: 'unknown', status: 'ready', flags: { ...FLAGS },
    sessionCount: 0, warnings: [],
  };
}

function emptyScan(d: ScanDeps, candidates: ScanCandidate[] = []): ScanResult {
  return { candidates, orphanKeychainServices: [], binary: d.binary, scannedAt: NOW, git: { installed: false }, recentRepos: [] };
}

async function make(o: { codexBinary?: () => BinaryInfo | undefined; scan?: typeof scanSystem; withLogin?: boolean; busy?: boolean; noProbe?: boolean } = {}): Promise<AccountService> {
  const store = new JsonStore<AccountsFile>({ path: path.join(userData, 'accounts.json'), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 60_000 });
  stores.push(store);
  runner = new LoginRunner({ binary: () => FAKE_CLAUDE_BIN, baseEnv: () => ({}), loginDir: path.join(userData, 'login'), cwd: userData });
  codex = new FakeCodexLogin();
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
    ...(o.noProbe ? {} : {
      codexProbe: async (p: { binary: string; configDir: string | null; accountId?: string }) => {
        probes.push(p);
        return typeof probeResult === 'function' ? probeResult() : probeResult;
      },
    }),
    onCodexProbe: (accountId, r) => usage.push({ accountId, snapshot: r.snapshot }),
    ...(o.busy ? { homeBusy: () => true } : {}),
    ...(o.codexBinary ? { codexBinary: o.codexBinary } : {}),
    ...(o.withLogin === false ? {} : { codexLogin: codex as unknown as CodexLoginRunner }),
    ...(o.scan ? { scan: o.scan } : {}),
  });
  s.on('login', (info: LoginAttemptInfo) => logins.push({ ...info }));
  await s.load();
  return s;
}

async function restart(): Promise<void> {
  await service.dispose();
  for (const s of stores.splice(0)) s.dispose();
}

async function until(pred: () => boolean): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > 2000) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Signs a new account in and waits for it to land. */
async function signIn(alias?: string): Promise<{ info: LoginAttemptInfo; account: Account }> {
  const info = await service.beginLogin({ provider: 'codex', ...(alias ? { alias } : {}) });
  codex.finish(info.attemptId, 'success');
  await until(() => logins.some((i) => i.attemptId === info.attemptId && i.state === 'success' && !!i.accountId));
  const id = logins.find((i) => i.attemptId === info.attemptId && i.accountId)!.accountId!;
  return { info, account: service.get(id)! };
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
  probes = [];
  probeResult = SIGNED_IN;
  usage = [];
  logins.length = 0;
});

afterEach(async () => {
  await service?.dispose();
  for (const s of stores.splice(0)) s.dispose();
  await runner?.dispose();
  h.cleanup();
});

describe('order and files', () => {
  it('sorts Claude, Grok, Copilot, Codex', async () => {
    writeJson('accounts.json', [acct({ id: 'acc-1', alias: 'claude', configDir: null })]);
    writeJson(GROK_ACCOUNTS_FILE, [acct({ id: 'grok-1', alias: 'grok', configDir: null, provider: 'grok' })]);
    writeJson(COPILOT_ACCOUNTS_FILE, [acct({ id: 'cop-1', alias: 'copilot', configDir: null, provider: 'copilot' })]);
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex' })]);
    service = await make({ codexBinary: codexBin });
    expect(service.list().map((a) => a.id)).toEqual(['acc-1', 'grok-1', 'cop-1', 'cdx-1']);
    expect(service.findByConfigDir(null, 'codex')?.id).toBe('cdx-1');
    const { account } = await signIn('codex-new');
    expect(service.list().at(-1)?.id).toBe(account.id);
  });

  it('a Claude-only install does not create codex-accounts.json', async () => {
    writeJson('accounts.json', [acct({ id: 'acc-1', alias: 'claude', configDir: null })]);
    service = await make();
    await service.flush();
    expect(readdirSync(userData).filter((n) => n.endsWith('.json')).sort()).toEqual(['accounts.json']);
  });

  it('moves a hand-edited accounts.json entry to codex-accounts.json, and tags what the file holds', async () => {
    writeJson('accounts.json', [acct({ id: 'acc-1', alias: 'claude', configDir: null }), acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex' })]);
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-2', alias: 'codex-two', configDir: '/Users/alex/.codex-two' })]);
    service = await make();
    await service.flush();
    expect(service.list().map((a) => [a.id, a.provider])).toEqual([['acc-1', undefined], ['cdx-2', 'codex'], ['cdx-1', 'codex']]);
    const read = (name: string) => (JSON.parse(readFileSync(path.join(userData, name), 'utf8')) as AccountsFile).accounts.map((a) => a.id);
    expect(read('accounts.json')).toEqual(['acc-1']);
    expect(read(CODEX_ACCOUNTS_FILE)).toEqual(['cdx-2', 'cdx-1']);
  });
});

describe('scan', () => {
  const base = () => ({
    home: h.home, binary: bin(FAKE_CLAUDE_BIN), baseEnv: { HOME: h.home } as Record<string, string>, keychain, user: USER, probeCwd: h.home, existingAccounts: [] as Account[],
    runAuthStatus: async () => { claudeCalls.push('auth'); return { loggedIn: false, exitCode: 1 }; },
  });

  it('offers ~/.codex only with a codex found, with no auth.json needed and no session count', async () => {
    mkdirSync(h.path('.codex', 'sessions', '2026'), { recursive: true });
    expect((await scanSystem(base())).candidates.filter((c) => c.provider === 'codex')).toEqual([]);
    const found = (await scanSystem({ ...base(), codex: true })).candidates.filter((c) => c.provider === 'codex');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      configDir: null, key: CODEX_DEFAULT_CANDIDATE_KEY, status: 'ready', sessionCount: 0, keychainService: '', proposedAlias: 'codex', flags: FLAGS,
      kind: 'unknown', origins: [{ kind: 'default' }], warnings: [CODEX_CANDIDATE_WARNING, CODEX_SHARED_HOME_WARNING],
    });
    expect(claudeCalls).toEqual([]);
  });

  it('a symlinked ~/.codex is not a candidate', async () => {
    const other = h.path('elsewhere');
    mkdirSync(other);
    symlinkSync(other, h.path('.codex'));
    expect((await scanSystem({ ...base(), codex: true })).candidates.filter((c) => c.provider === 'codex')).toEqual([]);
  });

  it('offers an exported CODEX_HOME of its own, and not one in another provider\'s folder', async () => {
    mkdirSync(h.path('.codex'));
    const own = h.path('.codex-own');
    mkdirSync(own);
    const d = { ...base(), codex: true, baseEnv: { HOME: h.home, CODEX_HOME: own } };
    const found = (await scanSystem(d)).candidates.filter((c) => c.provider === 'codex');
    expect(found.map((c) => c.key)).toEqual([CODEX_DEFAULT_CANDIDATE_KEY, `codex:${own}`]);
    expect(found.map((c) => c.warnings.length)).toEqual([1, 2]);

    const taken = await scanSystem({ ...d, existingAccounts: [acct({ id: 'c1', alias: 'claude-own', configDir: own })] });
    expect(taken.candidates.filter((c) => c.provider === 'codex').map((c) => c.key)).toEqual([CODEX_DEFAULT_CANDIDATE_KEY]);
  });

  it('a default Codex account is ~/.codex to the Copilot scan, not ~/.claude', async () => {
    const inside = h.path('.codex', 'copilot');
    mkdirSync(inside, { recursive: true });
    const existingAccounts = [acct({ id: 'x1', alias: 'codex', configDir: null, provider: 'codex' })];
    const r = await scanSystem({ ...base(), copilot: true, existingAccounts, baseEnv: { HOME: h.home, COPILOT_HOME: inside } });
    expect(r.candidates.filter((c) => c.provider === 'copilot')).toEqual([]);
  });

  it('attaches codexBinary whenever it was resolved, and asks for a candidate only when the path is set', async () => {
    const seen: ScanDeps[] = [];
    const scan = async (d: ScanDeps) => { seen.push(d); return emptyScan(d); };
    service = await make({ codexBinary: codexBin, scan });
    expect((await service.scan()).codexBinary).toMatchObject({ path: '/usr/bin/codex' });
    expect(seen[0]?.codex).toBe(true);
    await restart();
    seen.length = 0;
    service = await make({ codexBinary: () => bin('', 'No codex binary was found.'), scan });
    expect((await service.scan()).codexBinary).toMatchObject({ path: '' });
    expect(seen[0]?.codex).toBeUndefined();
    await restart();
    seen.length = 0;
    service = await make({ scan });
    expect((await service.scan()).codexBinary).toBeUndefined();
    expect(seen[0]?.codex).toBeUndefined();
  });
});

describe('import', () => {
  const importDefault = async () => {
    service = await make({ codexBinary: codexBin, scan: async (d) => emptyScan(d, [candidate({ configDir: null, key: CODEX_DEFAULT_CANDIDATE_KEY, alias: 'codex' })]) });
    await service.scan();
    await service.importCandidates([{ key: CODEX_DEFAULT_CANDIDATE_KEY, alias: 'codex' }]);
    return service.list().find((a) => a.provider === 'codex')!;
  };

  it('probes the home and takes what it found, never as app-owned', async () => {
    probeResult = { ...SIGNED_IN, snapshot: SNAPSHOT };
    const a = await importDefault();
    expect(probes).toEqual([{ binary: '/usr/bin/codex', configDir: null }]);
    expect(a).toMatchObject({
      provider: 'codex', appOwned: false, status: 'ready', flags: FLAGS, identity: { email: 'alex@example.com', subscriptionType: 'pro' },
      planLabel: 'Pro', kind: 'personal', modelsCliVersion: '0.166.0', lastCheckedAt: NOW,
    });
    expect(a.models?.map((m) => m.value)).toEqual(['gpt-fake']);
    expect(usage).toEqual([{ accountId: a.id, snapshot: { ...SNAPSHOT, accountId: a.id } }]);
    expect(claudeCalls).toEqual([]);
    expect(grokProbes).toBe(0);
  });

  it('a signed-out home is imported as needing a sign-in', async () => {
    probeResult = { ok: true, signedIn: false };
    expect(await importDefault()).toMatchObject({ status: 'needs_signin', statusDetail: 'Not signed in to Codex' });
    expect(usage).toEqual([]);
  });

  it('a probe that could not tell reads error with why, not signed out', async () => {
    probeResult = { ok: false, signedIn: false, error: 'codex timed out' };
    expect(await importDefault()).toMatchObject({ status: 'error', statusDetail: 'codex timed out' });
  });

  it('refuses with no codex to run, and a null home that overlaps a Claude account', async () => {
    const cand = candidate({ configDir: null, key: CODEX_DEFAULT_CANDIDATE_KEY, alias: 'codex' });
    service = await make({ codexBinary: () => undefined, scan: async (d) => emptyScan(d, [cand]) });
    await service.scan();
    await expect(service.importCandidates([{ key: cand.key, alias: 'codex' }])).rejects.toThrow(`${CODEX_NOT_ENABLED}, so MuxCode can't import a Codex account`);
    await restart();
    writeJson('accounts.json', [acct({ id: 'c1', alias: 'claude-work', configDir: path.join(h.home, '.codex') })]);
    service = await make({ codexBinary: codexBin, scan: async (d) => emptyScan(d, [cand]) });
    await service.scan();
    await expect(service.importCandidates([{ key: cand.key, alias: 'codex' }])).rejects.toThrow(
      `${path.join(h.home, '.codex')} is also claude-work's Claude Code home: a Codex account can't share a Claude Code home's folder`);
    expect(probes).toEqual([]);
  });
});

describe('login', () => {
  it('routes a Codex sign-in to the codex runner, by browser unless a device code is asked for', async () => {
    const start = vi.spyOn(LoginRunner.prototype, 'start');
    service = await make({ codexBinary: codexBin });
    probeResult = { ...SIGNED_IN, snapshot: SNAPSHOT };
    const { info, account } = await signIn('work');
    expect(codex.starts).toEqual([{ configDir: info.configDir, deviceCode: false }]);
    expect(info.configDir.startsWith(`${h.home}/.codex-`)).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(probes).toEqual([{ binary: '/usr/bin/codex', configDir: info.configDir }]);
    expect(account).toMatchObject({
      alias: 'work', provider: 'codex', appOwned: true, needsNaming: true, status: 'ready', flags: FLAGS, configDir: info.configDir, origins: [{ kind: 'createdByApp' }],
    });
    expect(usage).toEqual([{ accountId: account.id, snapshot: { ...SNAPSHOT, accountId: account.id } }]);
    expect(claudeCalls).toEqual([]);
    expect(grokProbes).toBe(0);
    start.mockRestore();

    const device = await service.beginLogin({ provider: 'codex', codexDeviceCode: true });
    expect(codex.starts.at(-1)).toEqual({ configDir: device.configDir, deviceCode: true });
  });

  it('proposes a codex alias from the identity when none was given', async () => {
    service = await make({ codexBinary: codexBin });
    probeResult = { ok: true, signedIn: true, identity: { email: 'alex@acme.example', subscriptionType: 'team', organizationName: 'Acme Ltd' } };
    const { account } = await signIn();
    expect(account).toMatchObject({ alias: 'codex-acme', planLabel: 'Team', kind: 'organization' });
  });

  it('a plan Claude has no word for reads as it is named', async () => {
    service = await make({ codexBinary: codexBin });
    probeResult = { ok: true, signedIn: true, identity: { email: 'alex@example.com', subscriptionType: 'plus' } };
    expect((await signIn('work')).account.planLabel).toBe('Plus');
  });

  it('a sign-in the probe cannot find fails, and no account is made', async () => {
    service = await make({ codexBinary: codexBin });
    probeResult = { ok: true, signedIn: false };
    const info = await service.beginLogin({ provider: 'codex', alias: 'work' });
    writeFileSync(path.join(info.configDir, 'auth.json'), 'bait');
    codex.finish(info.attemptId, 'success');
    await until(() => logins.some((i) => i.attemptId === info.attemptId && i.state === 'error'));
    expect(logins.at(-1)?.error).toContain('codex reports no sign-in');
    expect(service.list()).toEqual([]);
  });

  it('runs its probe under the home\'s mutex', async () => {
    service = await make({ codexBinary: codexBin });
    const info = await service.beginLogin({ provider: 'codex', alias: 'work' });
    let held = false;
    probeResult = async () => { held = codexHomeMutex.held(codexHomeKey(info.configDir)); return SIGNED_IN; };
    codex.finish(info.attemptId, 'success');
    await until(() => logins.some((i) => i.attemptId === info.attemptId && i.state === 'success'));
    expect(held).toBe(true);
  });

  it('a re-login is chosen from the account, keeps the home, and clears a lost sign-in', async () => {
    const dir = path.join(h.home, '.codex-kept');
    mkdirSync(dir);
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-1', alias: 'codex', configDir: dir, provider: 'codex', appOwned: true, identity: { email: 'ALEX@example.com' }, signInLost: true })]);
    service = await make({ codexBinary: codexBin });
    const info = await service.beginLogin({ reloginAccountId: 'cdx-1', codexDeviceCode: true });
    expect(codex.starts).toEqual([{ configDir: dir, deviceCode: true }]);
    codex.finish(info.attemptId, 'success');
    await until(() => logins.some((i) => i.attemptId === info.attemptId && i.state === 'success'));
    expect(probes).toEqual([{ binary: '/usr/bin/codex', configDir: dir, accountId: 'cdx-1' }]);
    expect(service.get('cdx-1')).toMatchObject({ status: 'ready', appOwned: true, identity: { email: 'alex@example.com' } });
    expect(service.get('cdx-1')?.signInLost).toBeUndefined();
  });

  it('a re-login as someone else fails and says so', async () => {
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex', identity: { email: 'sam@example.com' }, signInLost: true })]);
    service = await make({ codexBinary: codexBin });
    const info = await service.beginLogin({ reloginAccountId: 'cdx-1' });
    codex.finish(info.attemptId, 'success');
    await until(() => logins.some((i) => i.attemptId === info.attemptId && i.state === 'error'));
    expect(logins.at(-1)?.error).toContain('different OpenAI account (alex@example.com) instead of sam@example.com');
    const stored = service.get('cdx-1')!;
    expect(stored.status).toBe('error');
    expect(stored.signInLost).toBeDefined();
    expect(stored.identity.email).toBe('sam@example.com');
  });

  it('a re-login whose probe named no one fails and leaves the account as it was', async () => {
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex', identity: { email: 'sam@example.com' }, signInLost: true })]);
    service = await make({ codexBinary: codexBin });
    probeResult = { ok: false, signedIn: true, error: 'codex died' };
    const info = await service.beginLogin({ reloginAccountId: 'cdx-1' });
    codex.finish(info.attemptId, 'success');
    await until(() => logins.some((i) => i.attemptId === info.attemptId && i.state === 'error'));
    expect(logins.at(-1)?.error).toContain('codex could not be checked: codex died');
    expect(service.get('cdx-1')?.signInLost).toBeDefined();
  });

  it('a re-login waits for the home\'s sessions', async () => {
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex' })]);
    service = await make({ codexBinary: codexBin, busy: true });
    await expect(service.beginLogin({ reloginAccountId: 'cdx-1' })).rejects.toThrow('A Codex session is running on codex');
    expect(codex.starts).toEqual([]);
  });

  it('refuses to cross providers in either direction', async () => {
    writeJson('accounts.json', [acct({ id: 'acc-1', alias: 'claude', configDir: null })]);
    writeJson(GROK_ACCOUNTS_FILE, [acct({ id: 'grok-1', alias: 'grok', configDir: null, provider: 'grok' })]);
    writeJson(COPILOT_ACCOUNTS_FILE, [acct({ id: 'cop-1', alias: 'copilot', configDir: null, provider: 'copilot' })]);
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex' })]);
    service = await make({ codexBinary: codexBin });
    await expect(service.beginLogin({ provider: 'codex', reloginAccountId: 'acc-1' })).rejects.toThrow('claude is a Claude account, not a Codex one');
    await expect(service.beginLogin({ provider: 'codex', reloginAccountId: 'grok-1' })).rejects.toThrow('grok is a Grok account, not a Codex one');
    await expect(service.beginLogin({ provider: 'codex', reloginAccountId: 'cop-1' })).rejects.toThrow('copilot is a Copilot account, not a Codex one');
    await expect(service.beginLogin({ provider: 'grok', reloginAccountId: 'cdx-1' })).rejects.toThrow('codex is a Codex account, not a Grok one');
    await expect(service.beginLogin({ provider: 'copilot', reloginAccountId: 'cdx-1' })).rejects.toThrow('codex is a Codex account, not a Copilot one');
  });

  it('has no code to paste, cannot be the default, lists no MCP servers and only opens OpenAI\'s page', async () => {
    service = await make({ codexBinary: codexBin });
    const info = await service.beginLogin({ provider: 'codex' });
    await expect(service.submitLoginCode(info.attemptId, 'ABCD')).rejects.toThrow(CODEX_NO_CODE_TO_PASTE);
    codex.url = 'https://x.ai/device';
    await expect(service.openLoginUrl(info.attemptId)).rejects.toThrow("Refusing to open a sign-in page that is not OpenAI's");
    codex.url = SIGN_IN_URL;
    await service.openLoginUrl(info.attemptId);
    expect(opened).toEqual([SIGN_IN_URL]);
    codex.finish(info.attemptId, 'success');
    await until(() => service.list().some((a) => a.provider === 'codex'));
    const id = service.list().find((a) => a.provider === 'codex')!.id;
    await expect(service.setDefault(id)).rejects.toThrow(CODEX_NO_DEFAULT);
    await expect(service.installShellAlias(id)).rejects.toThrow('is a Codex account');
    expect(await service.mcpServers(id)).toEqual([]);
    expect(claudeCalls).toEqual([]);
  });

  it('a failed new sign-in keeps the dir when auth.json is present and drops it otherwise, without a .lock sibling', async () => {
    service = await make({ codexBinary: codexBin });
    const held = await service.beginLogin({ provider: 'codex', alias: 'held' });
    writeFileSync(path.join(held.configDir, 'auth.json'), 'bait');
    writeFileSync(`${held.configDir}.lock`, '');
    codex.finish(held.attemptId, 'error');
    await until(() => logins.some((i) => i.attemptId === held.attemptId && i.state === 'error'));
    await new Promise((r) => setTimeout(r, 30));
    expect(existsSync(held.configDir)).toBe(true);

    const dropped = await service.beginLogin({ provider: 'codex', alias: 'dropped' });
    writeFileSync(`${dropped.configDir}.lock`, '');
    codex.finish(dropped.attemptId, 'error');
    await until(() => !existsSync(dropped.configDir));
    expect(existsSync(`${dropped.configDir}.lock`)).toBe(true);
  });

  it('refuses a sign-in when no codex was resolved, and says why when the path is empty', async () => {
    service = await make({ withLogin: false });
    await expect(service.beginLogin({ provider: 'codex' })).rejects.toThrow(CODEX_SIGN_IN_UNAVAILABLE);
    await restart();
    service = await make({ codexBinary: () => undefined });
    await expect(service.beginLogin({ provider: 'codex' })).rejects.toThrow(CODEX_SIGN_IN_UNAVAILABLE);
    await restart();
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex' })]);
    service = await make({ withLogin: false });
    await expect(service.beginLogin({ reloginAccountId: 'cdx-1' })).rejects.toThrow(`${CODEX_NOT_ENABLED}, so MuxCode can't sign codex in again`);
    await restart();
    service = await make({ codexBinary: () => bin('', 'No codex binary was found.') });
    await expect(service.beginLogin({ provider: 'codex' })).rejects.toThrow('No codex binary was found.');
    expect(readdirSync(h.home).filter((n) => n.startsWith('.codex'))).toEqual([]);
  });
});

describe('refresh', () => {
  const seed = (identity: AccountIdentity = { email: 'alex@example.com' }) =>
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex', identity })]);

  it('probes the home, updates it and hands the usage on', async () => {
    seed();
    service = await make({ codexBinary: codexBin });
    probeResult = { ...SIGNED_IN, snapshot: { ...SNAPSHOT, accountId: 'cdx-1' } };
    const a = await service.refresh('cdx-1');
    expect(probes).toEqual([{ binary: '/usr/bin/codex', configDir: null, accountId: 'cdx-1' }]);
    expect(a).toMatchObject({ status: 'ready', planLabel: 'Pro', lastCheckedAt: NOW });
    expect(usage.map((u) => u.accountId)).toEqual(['cdx-1']);
    expect(claudeCalls).toEqual([]);
  });

  it('a lost sign-in reads needs_signin and keeps who it was', async () => {
    seed();
    service = await make({ codexBinary: codexBin });
    probeResult = { ok: true, signedIn: false };
    expect(await service.refresh('cdx-1')).toMatchObject({ status: 'needs_signin', statusDetail: 'Not signed in to Codex', identity: { email: 'alex@example.com' } });
  });

  it('a probe that could not tell reads error, and never signed out', async () => {
    seed();
    service = await make({ codexBinary: codexBin });
    probeResult = async () => { throw new Error('spawn failed'); };
    expect(await service.refresh('cdx-1')).toMatchObject({ status: 'error', statusDetail: 'spawn failed' });
  });

  it('calls out a home now signed in to someone else', async () => {
    seed({ email: 'sam@example.com' });
    service = await make({ codexBinary: codexBin });
    expect((await service.refresh('cdx-1')).statusDetail).toBe('The home is now signed in to a different OpenAI account (alex@example.com)');
  });

  it('does not probe beside a live engine, and refuses with no codex or no probe', async () => {
    seed();
    service = await make({ codexBinary: codexBin, busy: true });
    expect(await service.refresh('cdx-1')).toMatchObject({ lastCheckedAt: 1 });
    expect(probes).toEqual([]);
    await restart();
    service = await make();
    await expect(service.refresh('cdx-1')).rejects.toThrow(`${CODEX_NOT_ENABLED}, so MuxCode can't check codex`);
    await restart();
    service = await make({ codexBinary: codexBin, noProbe: true });
    expect(await service.refresh('cdx-1')).toMatchObject({ status: 'error', statusDetail: CODEX_NOT_ENABLED });
  });

  it('marks a second home on one email as a duplicate, and not a same-email account of another provider', async () => {
    writeJson('accounts.json', [acct({ id: 'acc-1', alias: 'claude', configDir: null, identity: { email: 'alex@example.com', accountUuid: 'u-1' } })]);
    writeJson(CODEX_ACCOUNTS_FILE, [
      acct({ id: 'cdx-1', alias: 'codex', configDir: null, provider: 'codex', identity: { email: 'alex@example.com' } }),
      acct({ id: 'cdx-2', alias: 'codex-two', configDir: '/Users/alex/.codex-two', provider: 'codex' }),
    ]);
    service = await make({ codexBinary: codexBin });
    expect(await service.refresh('cdx-1')).toMatchObject({ status: 'ready' });
    expect(await service.refresh('cdx-2')).toMatchObject({ status: 'duplicate', statusDetail: 'Same Codex account as codex' });
  });

  it('ignores a Claude probe, and a background Codex probe that could not tell changes nothing', async () => {
    seed();
    service = await make({ codexBinary: codexBin });
    service.applyProbeResult('cdx-1', { ok: true, durationMs: 1, models: [{ value: 'opus', displayName: 'Opus' }] });
    expect(service.get('cdx-1')?.models).toBeUndefined();
    service.applyCodexProbeResult('cdx-1', { ok: false, signedIn: false, error: 'timed out' });
    expect(service.get('cdx-1')).toMatchObject({ status: 'ready', lastCheckedAt: 1 });
    service.applyCodexProbeResult('cdx-1', { ok: true, signedIn: false });
    expect(service.get('cdx-1')?.status).toBe('needs_signin');
  });
});

describe('removal', () => {
  it('removes an app-owned home with no logout, and refuses an imported one with the Forget sentence', async () => {
    writeJson(CODEX_ACCOUNTS_FILE, [acct({ id: 'cdx-imp', alias: 'imported', configDir: null, provider: 'codex' })]);
    service = await make({ codexBinary: codexBin });
    await expect(service.removeAppOwned('cdx-imp')).rejects.toThrow(
      'imported was not created by MuxCode, so MuxCode will not log it out or delete it. Use Forget to remove it from the app.');
    const { info, account } = await signIn('mine');
    await service.removeAppOwned(account.id);
    expect(existsSync(info.configDir)).toBe(false);
    expect(service.get(account.id)).toBeUndefined();
    expect(claudeCalls).toEqual([]);
  });

  it('refuses a home that is now a symlink, and one with a sign-in running', async () => {
    const real = h.path('real');
    mkdirSync(real);
    const link = h.path('.codex-link');
    symlinkSync(real, link);
    const dir = h.path('.codex-kept');
    mkdirSync(dir);
    writeJson(CODEX_ACCOUNTS_FILE, [
      acct({ id: 'cdx-1', alias: 'link', configDir: link, provider: 'codex', appOwned: true }),
      acct({ id: 'cdx-2', alias: 'kept', configDir: dir, provider: 'codex', appOwned: true }),
    ]);
    service = await make({ codexBinary: codexBin });
    await expect(service.removeAppOwned('cdx-1')).rejects.toThrow('it is now a symbolic link');
    expect(existsSync(real)).toBe(true);
    await service.beginLogin({ reloginAccountId: 'cdx-2' });
    await expect(service.removeAppOwned('cdx-2')).rejects.toThrow('A sign-in is running for kept');
    expect(existsSync(dir)).toBe(true);
  });
});

describe('naming and settings', () => {
  it('proposeCodexAlias: default home, a workspace, a folder, then collisions', () => {
    expect(proposeCodexAlias({ configDir: null, identity: {} }, [])).toBe('codex');
    expect(proposeCodexAlias({ configDir: null, identity: {} }, ['codex'])).toBe('codex-2');
    expect(proposeCodexAlias({ configDir: '/Users/alex/.codex-acme', identity: { organizationName: 'Acme Ltd', subscriptionType: 'team' } }, [])).toBe('codex-acme');
    expect(proposeCodexAlias({ configDir: '/Users/alex/.codex-client', identity: {} }, [])).toBe('codex-client');
    expect(proposeCodexAlias({ configDir: '/x/.codex-acme', identity: {} }, ['codex-acme', 'codex-2'])).toBe('codex-3');
  });

  it('codexSlugForDir: codex -> account; strips codex-; unique against .codex-*', () => {
    expect(codexSlugForDir('codex', [])).toBe('account');
    expect(codexSlugForDir('codex-work', [])).toBe('work');
    expect(codexSlugForDir('codex-work', ['.codex-work'])).toBe('work-2');
    expect(codexSlugForDir('work', ['/Users/alex/.codex-work', 'work-2'])).toBe('work-3');
  });

  it('settings: never defaulted, kept only when valid', () => {
    const d = defaultSettings('/Users/alex', () => false);
    for (const key of ['codexBinary', 'customCodexBinaryPath', 'newCodexAccountDirPrefix']) expect(key in d, key).toBe(false);
    expect(migrateSettings({ codexBinary: 'custom', customCodexBinaryPath: '/opt/codex', newCodexAccountDirPrefix: '/Volumes/Work/.codex-' }, d))
      .toMatchObject({ codexBinary: 'custom', customCodexBinaryPath: '/opt/codex', newCodexAccountDirPrefix: '/Volumes/Work/.codex-' });
    const bad = migrateSettings({ codexBinary: 'bundled', customCodexBinaryPath: 'codex', newCodexAccountDirPrefix: '~/.codex-' }, d);
    for (const key of ['codexBinary', 'customCodexBinaryPath', 'newCodexAccountDirPrefix']) expect(key in bad, key).toBe(false);
  });
});
