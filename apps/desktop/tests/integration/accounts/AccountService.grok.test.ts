// Grok accounts in AccountService (ARCHITECTURE §2e, §5.6): one in-memory list, persisted in two files — accounts.json keeps the Claude
// accounts exactly as an older build writes and reads them, grok-accounts.json the Grok ones — with lookups and duplicates scoped to the
// provider, since `null` is ~/.claude for one and ~/.grok for the other. Nothing that runs `claude` or reads a Claude profile ever takes a
// Grok account, and without MUXCODE_EXPERIMENTAL_GROK=1 (no grokBinary) nothing runs grok either: the Grok paths themselves are
// grokAccounts.test.ts's. Temp HOME and userData, stubbed auth status and probe; placeholder identities only.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountIdentity, AccountOrigin, AccountStatus, AppSettings, McpServerInfo } from '@shared/models';
import { accountMonogram } from '@shared/accounts';
import { GROK_SESSIONS_UNAVAILABLE, GROK_SIGN_IN_UNAVAILABLE } from '@shared/providers';
import { AccountService, GROK_ACCOUNTS_FILE, type AccountsFile } from '../../../src/main/accounts/AccountService';
import { LoginRunner } from '../../../src/main/accounts/LoginRunner';
import { accountKind, colorForIndex } from '../../../src/main/accounts/naming';
import { commandsFromList } from '../../../src/main/claude/probe';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { JsonStore } from '../../../src/main/store/jsonStore';
import { defaultSettings } from '../../../src/main/settings';
import { FAKE_CLAUDE_BIN, makeTempDir, makeTempHome, writeDefaultProfile, type TempHome } from '../../fixtures/home.mjs';

const USER = 'alex';
const NOW = 1_800_000_000_000;

let h: TempHome;
let userData: string;
let settings: AppSettings;
let service: AccountService;
let runner: LoginRunner;
let claudeCalls: string[];
let mcpCalls: number;
let ids: number;
const stores: JsonStore<AccountsFile>[] = [];
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const accountsFile = () => path.join(userData, 'accounts.json');
const grokFile = () => path.join(userData, GROK_ACCOUNTS_FILE);
/** A dir for an injected grok-accounts.json that the test can make unwritable (0555) while accounts.json beside it stays writable. */
const lockedDir = () => path.join(userData, 'locked');
const read = (file: string) => readFileSync(file, 'utf8');
const saved = (file: string) => (JSON.parse(read(file)) as AccountsFile).accounts;

/** An account in the key order normalizeAccount produces, so a file of them loads without being rewritten. */
function acct(o: { id: string; alias: string; configDir: string | null; identity?: AccountIdentity; status?: AccountStatus; origins?: AccountOrigin[];
  appOwned?: boolean; provider?: 'grok'; color?: string }): Account {
  const identity = o.identity ?? {};
  const a: Account = {
    id: o.id, alias: o.alias, color: o.color ?? '#D97757', configDir: o.configDir, origins: o.origins ?? [{ kind: 'default' }], appOwned: o.appOwned ?? false,
    identity, kind: accountKind(identity), status: o.status ?? 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    tierWeight: 1, addedAt: NOW - 1000, monogram: accountMonogram(o.alias),
  };
  if (o.provider) a.provider = o.provider;
  return a;
}

const CLAUDE_DEFAULT = acct({ id: 'acc-1', alias: 'claude', configDir: null, identity: { email: 'alex@example.com', accountUuid: 'u-1', organizationUuid: 'o-1' } });
const CLAUDE_WORK = acct({ id: 'acc-2', alias: 'claude-work', configDir: '/Users/alex/.claude-work', color: '#8C7AE6', origins: [{ kind: 'discoveredDir' }] });
const GROK_DEFAULT = acct({ id: 'grok-1', alias: 'grok', configDir: null, provider: 'grok', color: '#4E9F72',
  identity: { email: 'alex@example.com', accountUuid: 'u-1', organizationUuid: 'o-1' } });
const GROK_TEAM = acct({ id: 'grok-2', alias: 'grok-team', configDir: '/Users/alex/.grok-team', provider: 'grok', color: '#5B8DEF', origins: [{ kind: 'createdByApp' }] });

function writeFiles(claude: unknown[] | null, grok: unknown[] | null): void {
  mkdirSync(userData, { recursive: true });
  if (claude) writeFileSync(accountsFile(), `${JSON.stringify({ version: 1, accounts: claude }, null, 2)}\n`);
  if (grok) writeFileSync(grokFile(), `${JSON.stringify({ version: 1, accounts: grok }, null, 2)}\n`);
}

async function makeService(o: { grokStore?: boolean; grokPath?: string } = {}): Promise<AccountService> {
  const store = new JsonStore<AccountsFile>({ path: accountsFile(), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 5 });
  const grokStore = new JsonStore<AccountsFile>({ path: o.grokPath ?? grokFile(), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 5 });
  stores.push(store, grokStore);
  runner = new LoginRunner({ binary: () => FAKE_CLAUDE_BIN, baseEnv: () => ({}), loginDir: path.join(userData, 'login'), cwd: userData });
  const s = new AccountService({
    store, ...(o.grokStore === false ? {} : { grokStore }),
    home: h.home, user: USER, probeCwd: path.join(userData, 'probe'),
    binary: () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.292', source: 'env' }), baseEnv: () => ({ HOME: h.home, SHELL: '/bin/zsh' }),
    settings: () => settings, keychain, login: runner, openExternal: async () => undefined,
    updateSettings: async (patch) => { settings = { ...settings, ...patch }; return settings; },
    // Anything that would run `claude` against a profile is recorded: a Grok account must never get here.
    runAuthStatus: async (x) => { claudeCalls.push(`auth status ${x.configDir}`); return { loggedIn: true, exitCode: 0, email: 'alex@example.com' }; },
    probe: async (x) => { claudeCalls.push(`probe ${x.configDir}`); return { ok: true, durationMs: 1 }; },
    listMcpServers: async (): Promise<McpServerInfo[]> => { mcpCalls++; return [{ name: 'harbor-docs', source: 'user' }]; },
    shellAliases: {
      preview: async () => { claudeCalls.push('alias preview'); return null as never; },
      install: async () => { claudeCalls.push('alias install'); return null as never; },
      rename: async () => undefined as never,
    },
    now: () => NOW, newId: () => `new-${++ids}`,
  });
  await s.load();
  return s;
}

beforeEach(() => {
  h = makeTempHome();
  userData = makeTempDir('muxcode-userdata-');
  mkdirSync(path.join(userData, 'probe'), { recursive: true });
  settings = defaultSettings(h.home, () => false);
  claudeCalls = [];
  mcpCalls = 0;
  ids = 0;
});

afterEach(async () => {
  if (existsSync(lockedDir())) chmodSync(lockedDir(), 0o755);
  await service?.dispose();
  for (const s of stores.splice(0)) s.dispose();
  await runner?.dispose();
  h.cleanup();
  rmSync(userData, { recursive: true, force: true });
});

describe('two files, one list', () => {
  it('loads both, Claude first; Grok accounts carry provider grok and Claude ones no provider at all; nothing is rewritten', async () => {
    writeFiles([CLAUDE_DEFAULT, CLAUDE_WORK], [GROK_DEFAULT, GROK_TEAM]);
    // The fixtures are already in the saved form, so a rewrite would put the same bytes back: the inode (writeJsonAtomic renames a new
    // file over the old one) and mtime tell whether anything was written at all.
    const stamp = (file: string) => { const st = statSync(file); return { bytes: read(file), ino: st.ino, mtimeMs: st.mtimeMs }; };
    const before = { claude: stamp(accountsFile()), grok: stamp(grokFile()) };
    service = await makeService();
    expect(service.list().map((a) => a.id)).toEqual(['acc-1', 'acc-2', 'grok-1', 'grok-2']);
    expect(service.list().map((a) => a.provider)).toEqual([undefined, undefined, 'grok', 'grok']);
    expect(service.list().filter((a) => !a.provider).every((a) => !('provider' in a))).toBe(true);
    expect(stores.map((s) => s.isDirty)).toEqual([false, false]);
    await service.flush();
    expect(stamp(accountsFile())).toEqual(before.claude);
    expect(stamp(grokFile())).toEqual(before.grok);
  });

  it('a lookup by configDir names the provider: null is ~/.claude for Claude and ~/.grok for Grok', async () => {
    writeFiles([CLAUDE_DEFAULT, CLAUDE_WORK], [GROK_DEFAULT, GROK_TEAM]);
    service = await makeService();
    expect(service.findByConfigDir(null)?.id).toBe('acc-1');
    expect(service.findByConfigDir(null, 'claude')?.id).toBe('acc-1');
    expect(service.findByConfigDir(null, 'grok')?.id).toBe('grok-1');
    expect(service.findByConfigDir('/Users/alex/.grok-team')).toBeUndefined();
    expect(service.findByConfigDir('/Users/alex/.grok-team', 'grok')?.id).toBe('grok-2');
    expect(service.findByConfigDir('/Users/alex/.claude-work', 'grok')).toBeUndefined();
  });

  it('a Claude-only install never gets a grok-accounts.json, and its accounts.json is written as before', async () => {
    writeFiles([CLAUDE_DEFAULT], null);
    service = await makeService();
    await service.update('acc-1', { alias: 'claude-home' });
    await service.flush();
    expect(existsSync(grokFile())).toBe(false);
    expect(readdirSync(userData).filter((f) => f.endsWith('.json'))).toEqual(['accounts.json']);
    expect(read(accountsFile())).toBe(`${JSON.stringify({ version: 1, accounts: [{ ...CLAUDE_DEFAULT, alias: 'claude-home', monogram: 'CH' }] }, null, 2)}\n`);
  });

  it('each change lands in its own file: a Grok rename leaves accounts.json byte for byte', async () => {
    writeFiles([CLAUDE_DEFAULT, CLAUDE_WORK], [GROK_DEFAULT]);
    service = await makeService();
    const claudeBefore = read(accountsFile());
    await service.update('grok-1', { alias: 'grok-home', color: '#C99A45' });
    await service.flush();
    expect(read(accountsFile())).toBe(claudeBefore);
    expect(saved(grokFile())).toEqual([{ ...GROK_DEFAULT, alias: 'grok-home', monogram: 'GH', color: '#C99A45' }]);
    await service.update('acc-2', { alias: 'claude-acme' });
    await service.flush();
    expect(saved(accountsFile()).map((a) => a.alias)).toEqual(['claude', 'claude-acme']);
    expect(saved(grokFile()).map((a) => a.alias)).toEqual(['grok-home']);
    await service.forget('grok-1');
    await service.flush();
    expect(saved(grokFile())).toEqual([]);
    expect(saved(accountsFile()).map((a) => a.id)).toEqual(['acc-1', 'acc-2']);
  });

  it("moves a hand-edited provider: 'grok' out of accounts.json, writing its new file first; any other provider value is dropped", async () => {
    writeFiles([CLAUDE_DEFAULT, { ...GROK_TEAM }, { ...CLAUDE_WORK, provider: 'claude' }], null);
    service = await makeService();
    // grok-accounts.json was written during load, before accounts.json loses the entry.
    expect(saved(grokFile())).toEqual([GROK_TEAM]);
    await service.flush();
    expect(saved(accountsFile())).toEqual([CLAUDE_DEFAULT, CLAUDE_WORK]);
    expect(service.list().map((a) => [a.id, a.provider])).toEqual([['acc-1', undefined], ['acc-2', undefined], ['grok-2', 'grok']]);
  });

  it.skipIf(isRoot)('a moved entry whose new file cannot be written stays in accounts.json through later saves until that file is on disk', async () => {
    writeFiles([CLAUDE_DEFAULT, { ...GROK_TEAM }], null);
    mkdirSync(lockedDir());
    chmodSync(lockedDir(), 0o555);
    const lockedGrok = path.join(lockedDir(), GROK_ACCOUNTS_FILE);
    service = await makeService({ grokPath: lockedGrok });
    expect(service.list().map((a) => a.id)).toEqual(['acc-1', 'grok-2']);
    // A Claude change saves accounts.json (debounced) with the raw entry still in it; the Grok file is retried and fails again.
    await service.update('acc-1', { alias: 'claude-home' });
    await vi.waitFor(() => expect(saved(accountsFile()).map((a) => a.alias)).toEqual(['claude-home', 'grok-team']));
    expect(saved(accountsFile())[1]).toEqual(GROK_TEAM);
    await expect(service.flush()).rejects.toThrow();
    expect(saved(accountsFile())).toEqual([{ ...CLAUDE_DEFAULT, alias: 'claude-home', monogram: 'CH' }, GROK_TEAM]);
    expect(existsSync(lockedGrok)).toBe(false);
    // The disk recovers: the next change writes grok-accounts.json, and only then does accounts.json lose the entry.
    chmodSync(lockedDir(), 0o755);
    await service.update('acc-1', { tierWeight: 2 });
    await vi.waitFor(() => expect(saved(accountsFile()).map((a) => a.id)).toEqual(['acc-1']));
    expect(saved(lockedGrok)).toEqual([GROK_TEAM]);
    expect(service.list().map((a) => [a.id, a.provider])).toEqual([['acc-1', undefined], ['grok-2', 'grok']]);
  });

  it.skipIf(isRoot)('a moved entry forgotten before its new file could be written is dropped from accounts.json, not brought back', async () => {
    writeFiles([CLAUDE_DEFAULT, { ...GROK_TEAM }], null);
    mkdirSync(lockedDir());
    chmodSync(lockedDir(), 0o555);
    const lockedGrok = path.join(lockedDir(), GROK_ACCOUNTS_FILE);
    service = await makeService({ grokPath: lockedGrok });
    await service.forget('grok-2');
    await vi.waitFor(() => expect(saved(accountsFile())).toEqual([CLAUDE_DEFAULT]));
    chmodSync(lockedDir(), 0o755);
    await service.flush();
    expect(saved(lockedGrok)).toEqual([]);
  });

  it.skipIf(isRoot)('a failed grok-accounts.json save is retried with the next change, even one that only touches a Claude account', async () => {
    mkdirSync(lockedDir());
    const lockedGrok = path.join(lockedDir(), GROK_ACCOUNTS_FILE);
    writeFiles([CLAUDE_DEFAULT], null);
    writeFileSync(lockedGrok, `${JSON.stringify({ version: 1, accounts: [GROK_DEFAULT] }, null, 2)}\n`);
    chmodSync(lockedDir(), 0o555);
    service = await makeService({ grokPath: lockedGrok });
    await service.update('grok-1', { alias: 'grok-home' });
    await expect(service.flush()).rejects.toThrow();
    expect(saved(lockedGrok).map((a) => a.alias)).toEqual(['grok']);
    chmodSync(lockedDir(), 0o755);
    await service.update('acc-1', { alias: 'claude-home' });
    await vi.waitFor(() => expect(saved(lockedGrok).map((a) => a.alias)).toEqual(['grok-home']));
  });

  it('grok-accounts.json makes its entries Grok whatever they say; a repeated id keeps the Claude entry', async () => {
    const { provider: _p, ...untagged } = GROK_TEAM;
    writeFiles([CLAUDE_DEFAULT], [untagged, { ...GROK_DEFAULT, provider: 'claude' }, { ...CLAUDE_DEFAULT, provider: 'grok', alias: 'clash' }]);
    service = await makeService();
    expect(service.list().map((a) => [a.id, a.alias, a.provider])).toEqual([
      ['acc-1', 'claude', undefined], ['grok-2', 'grok-team', 'grok'], ['grok-1', 'grok', 'grok'],
    ]);
    await service.flush();
    expect(saved(grokFile())).toEqual([GROK_TEAM, GROK_DEFAULT]);
  });

  it('without an injected grokStore it writes grok-accounts.json beside accounts.json', async () => {
    writeFiles([CLAUDE_DEFAULT], [GROK_DEFAULT]);
    service = await makeService({ grokStore: false });
    expect(service.list().map((a) => a.id)).toEqual(['acc-1', 'grok-1']);
    await service.update('grok-1', { tierWeight: 2 });
    await service.flush();
    expect(saved(grokFile())).toEqual([{ ...GROK_DEFAULT, tierWeight: 2 }]);
  });
});

describe('duplicates are per provider', () => {
  it('a Claude and a Grok account with the same uuids are not duplicates; two Grok ones are, in Grok words', async () => {
    const twin = acct({ id: 'grok-3', alias: 'grok-twin', configDir: '/Users/alex/.grok-twin', provider: 'grok', identity: GROK_DEFAULT.identity });
    const spare = acct({ id: 'acc-9', alias: 'claude-spare', configDir: '/Users/alex/.claude-spare' });
    writeFiles([CLAUDE_DEFAULT, spare], [GROK_DEFAULT, twin]);
    service = await makeService();
    await service.forget('acc-9');   // any change that recomputes duplicates
    const byId = new Map(service.list().map((a) => [a.id, a]));
    expect(byId.get('acc-1')).toMatchObject({ status: 'ready' });
    expect(byId.get('grok-1')).toMatchObject({ status: 'ready' });
    expect(byId.get('grok-3')).toMatchObject({ status: 'duplicate', statusDetail: 'Same Grok account as grok' });
  });
});

describe('a Grok account never reaches a Claude path (Grok not turned on)', () => {
  beforeEach(async () => {
    const appOwnedDir = path.join(h.home, '.grok-team');
    mkdirSync(appOwnedDir, { recursive: true });
    writeFiles([CLAUDE_DEFAULT], [GROK_DEFAULT, { ...GROK_TEAM, configDir: appOwnedDir, appOwned: true }]);
    service = await makeService();
  });

  it('refresh, removal, re-login and shell aliases refuse it without running anything; its dir stays', async () => {
    await expect(service.refresh('grok-1')).rejects.toThrow("Grok isn't turned on in this build, so MuxCode can't check grok");
    await expect(service.removeAppOwned('grok-2')).rejects.toThrow("Grok isn't turned on in this build, so MuxCode can't log grok-team out; the home was kept");
    await expect(service.beginLogin({ reloginAccountId: 'grok-1' })).rejects.toThrow("Grok isn't turned on in this build, so MuxCode can't sign grok in again");
    await expect(service.previewShellAlias('grok-2')).rejects.toThrow(/Grok account/);
    await expect(service.installShellAlias('grok-2')).rejects.toThrow(/Grok account/);
    expect(claudeCalls).toEqual([]);
    expect(statSync(path.join(h.home, '.grok-team')).isDirectory()).toBe(true);
  });

  it("beginLogin({ provider: 'grok' }) is refused before a dir is created or a sign-in starts", async () => {
    const start = vi.spyOn(runner, 'start');
    const startWith = vi.spyOn(runner, 'startWith');
    const before = readdirSync(h.home).sort();
    await expect(service.beginLogin({ provider: 'grok', alias: 'grok-new' })).rejects.toThrow(GROK_SIGN_IN_UNAVAILABLE);
    await expect(service.beginLogin({ provider: 'codex' as never })).rejects.toThrow('Unknown provider "codex"');
    expect(readdirSync(h.home).sort()).toEqual(before);
    expect(start).not.toHaveBeenCalled();
    expect(startWith).not.toHaveBeenCalled();
  });

  it("mcpServers lists nothing for it (never a Claude profile's servers) and caches nothing", async () => {
    expect(await service.mcpServers('grok-1')).toEqual([]);
    expect(mcpCalls).toBe(0);
    expect(service.get('grok-1')).not.toHaveProperty('mcpServers');
    expect(await service.mcpServers('acc-1')).toEqual([{ name: 'harbor-docs', source: 'user' }]);
  });

  it('a Claude refresh still runs as before', async () => {
    await service.refresh('acc-1');
    expect(claudeCalls[0]).toBe('auth status null');
  });

  it('it cannot be the default for new sessions until Grok sessions land; a Claude account still can', async () => {
    await expect(service.setDefault('grok-1')).rejects.toThrow(`grok is a Grok account. ${GROK_SESSIONS_UNAVAILABLE}.`);
    expect(settings.defaultAccountId).toBeUndefined();
    expect((await service.setDefault('acc-1')).defaultAccountId).toBe('acc-1');
    expect((await service.setDefault(null)).defaultAccountId).toBeUndefined();
  });
});

describe('scan and import match Claude profiles to Claude accounts only', () => {
  it("a Grok account with configDir null is not the default Claude profile's import", async () => {
    writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' } });
    writeFiles(null, [GROK_DEFAULT]);
    service = await makeService();
    const scan = await service.scan();
    const def = scan.candidates.find((c) => c.key === '<default>')!;
    expect(def.alreadyImportedAccountId).toBeUndefined();
    expect(def.proposedAlias).not.toBe('grok');
    const all = await service.importCandidates([{ key: '<default>', alias: 'claude' }]);
    expect(all.map((a) => [a.alias, a.configDir, a.provider])).toEqual([['claude', null, undefined], ['grok', null, 'grok']]);
    await service.flush();
    expect(saved(grokFile())).toEqual([GROK_DEFAULT]);
    expect(saved(accountsFile()).map((a) => a.alias)).toEqual(['claude']);
  });
});

// ---- an older build ----------------------------------------------------------------------------------------------------------------
// AccountService's accounts.json load as it was before Grok (7897d2a: normalizeAccount + load), copied here so that a later edit of
// the live code cannot make this test agree with itself. It reads accounts.json only, and rewrites the file when its normalised form
// differs from what it read.
const LEGACY_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const LEGACY_STATUSES = new Set(['ready', 'needs_signin', 'plaintext_credentials', 'subscription_overridden', 'duplicate', 'error']);
const LEGACY_SIGN_IN_LOSSES = new Set(['revoked', 'expired', 'failed']);
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

function legacyNormalizeAccount(raw: unknown, index: number, now: number): Account | undefined {
  if (!isObject(raw) || typeof raw.id !== 'string' || raw.id === '' || typeof raw.alias !== 'string') return undefined;
  if (raw.configDir !== null && typeof raw.configDir !== 'string') return undefined;
  const flags = isObject(raw.flags) ? raw.flags : {};
  const identity: AccountIdentity = {};
  if (isObject(raw.identity)) {
    for (const [k, v] of Object.entries(raw.identity)) if (typeof v === 'string') (identity as Record<string, string>)[k] = v;
  }
  const a: Account = {
    id: raw.id,
    alias: raw.alias,
    color: typeof raw.color === 'string' && LEGACY_HEX_COLOR_RE.test(raw.color) ? raw.color : colorForIndex(index),
    configDir: raw.configDir as string | null,
    origins: Array.isArray(raw.origins) ? (raw.origins.filter((o: unknown) => isObject(o) && typeof o.kind === 'string') as AccountOrigin[]) : [],
    appOwned: raw.appOwned === true,
    identity,
    kind: raw.kind === 'personal' || raw.kind === 'organization' || raw.kind === 'unknown' ? raw.kind : accountKind(identity),
    status: typeof raw.status === 'string' && LEGACY_STATUSES.has(raw.status) ? (raw.status as AccountStatus) : 'error',
    flags: {
      plaintextCredentials: flags.plaintextCredentials === true, apiKeyOverride: flags.apiKeyOverride === true,
      policyLimits: flags.policyLimits === true, keychainItem: flags.keychainItem === true,
    },
    tierWeight: typeof raw.tierWeight === 'number' && Number.isFinite(raw.tierWeight) && raw.tierWeight >= 0 ? raw.tierWeight : 1,
    addedAt: typeof raw.addedAt === 'number' && Number.isFinite(raw.addedAt) ? raw.addedAt : now,
    monogram: accountMonogram(raw.alias),
  };
  if (typeof raw.planLabel === 'string') a.planLabel = raw.planLabel;
  if (typeof raw.statusDetail === 'string') a.statusDetail = raw.statusDetail;
  if (Array.isArray(raw.models)) a.models = raw.models.filter((m: unknown) => isObject(m) && typeof m.value === 'string') as Account['models'];
  if (typeof raw.modelsCliVersion === 'string' && raw.modelsCliVersion) a.modelsCliVersion = raw.modelsCliVersion;
  const commands = commandsFromList(raw.slashCommands);
  if (commands) a.slashCommands = commands;
  if (typeof raw.lastCheckedAt === 'number' && Number.isFinite(raw.lastCheckedAt)) a.lastCheckedAt = raw.lastCheckedAt;
  if (Array.isArray(raw.mcpServers)) {
    a.mcpServers = raw.mcpServers.filter((m: unknown) => isObject(m) && typeof m.name === 'string').map((m: any) => ({ name: m.name, source: m.source })) as McpServerInfo[];
  }
  const sa = raw.shellAlias;
  if (isObject(sa) && typeof sa.name === 'string' && typeof sa.file === 'string' && typeof sa.line === 'number') {
    a.shellAlias = { name: sa.name, file: sa.file, line: sa.line, installedByApp: sa.installedByApp === true };
  }
  if (raw.needsNaming === true) a.needsNaming = true;
  const lost = raw.signInLost;
  if (isObject(lost)) {
    a.signInLost = {
      reason: typeof lost.reason === 'string' && LEGACY_SIGN_IN_LOSSES.has(lost.reason) ? lost.reason as never : 'failed',
      at: typeof lost.at === 'number' && Number.isFinite(lost.at) ? lost.at : now,
    };
  }
  return a;
}

/** The older build's load over userData: what it would keep, and whether it rewrites accounts.json. It never opens another file. */
function legacyLoad(dir: string): { accounts: Account[]; rewritten: boolean } {
  const file = path.join(dir, 'accounts.json');
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as unknown : undefined;
  const list = isObject(raw) && Array.isArray(raw.accounts) ? raw.accounts : [];
  const seen = new Set<string>();
  const accounts: Account[] = [];
  for (const entry of list) {
    const a = legacyNormalizeAccount(entry, accounts.length, NOW);
    if (!a || seen.has(a.id)) continue;
    seen.add(a.id);
    accounts.push(a);
  }
  const next = { version: 1, accounts };
  const rewritten = JSON.stringify(next) !== JSON.stringify(raw);
  if (rewritten) writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return { accounts, rewritten };
}

describe('what an older build makes of the files (downgrade)', () => {
  it('it reads accounts.json without rewriting it, sees no Grok account, and never touches grok-accounts.json', async () => {
    writeFiles([CLAUDE_DEFAULT, CLAUDE_WORK], [GROK_DEFAULT, GROK_TEAM]);
    service = await makeService();
    // The new build changes both partitions, and a sign-in loss and a new alias land in accounts.json the way this build writes them.
    await service.update('acc-2', { alias: 'claude-acme' });
    service.markSignInLost('acc-1', 'revoked');
    await service.update('grok-2', { alias: 'grok-acme' });
    await service.flush();
    const claudeBytes = read(accountsFile());
    const grokBytes = read(grokFile());
    const grokMtime = statSync(grokFile()).mtimeMs;

    const legacy = legacyLoad(userData);
    expect(legacy.rewritten).toBe(false);
    expect(read(accountsFile())).toBe(claudeBytes);
    expect(legacy.accounts.map((a) => a.id)).toEqual(['acc-1', 'acc-2']);
    expect(legacy.accounts.some((a) => 'provider' in a)).toBe(false);
    expect(read(grokFile())).toBe(grokBytes);
    expect(statSync(grokFile()).mtimeMs).toBe(grokMtime);
  });

  it('and the new build reads back what the older one wrote, byte for byte', async () => {
    writeFiles([CLAUDE_DEFAULT, CLAUDE_WORK], null);
    legacyLoad(userData);
    const bytes = read(accountsFile());
    service = await makeService();
    await service.flush();
    expect(read(accountsFile())).toBe(bytes);
    expect(existsSync(grokFile())).toBe(false);
  });
});
