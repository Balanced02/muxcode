// Grok accounts end to end against fake-grok (ARCHITECTURE §5.5b, §5.6, §7b; grok design §6, D13–D16, D28, D29): the stat-only scan
// candidate, import probing the home once under its mutex, `grok login --device-auth` in a (pipe-backed) pty with the URL and code
// picked out of its text, a re-login as someone else, a failed or cancelled attempt cleaning up, removal logging out only an app-owned
// home, a signed-out home that never reaches session/*, and a probe and a login on one home never running at once. Temp HOME and
// userData; MuxCode's own env recipe reaches the fake (buildChildEnv), which exits 97 on any rule break and 3 on a real ~/.grok.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, AccountIdentity, AppSettings, BinaryInfo } from '@shared/models';
import type { LoginAttemptInfo } from '@shared/ipc';
import { accountMonogram } from '@shared/accounts';
import { GROK_SIGN_IN_UNAVAILABLE } from '@shared/providers';
import { AccountService, GROK_ACCOUNTS_FILE, GROK_NO_CODE_TO_PASTE, type AccountsFile } from '../../../src/main/accounts/AccountService';
import { LoginRunner } from '../../../src/main/accounts/LoginRunner';
import { GROK_CANDIDATE_WARNING, GROK_DEFAULT_CANDIDATE_KEY, GROK_SHARED_HOME_WARNING } from '../../../src/main/accounts/scanner';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { GrokLoginRunner } from '../../../src/main/grok/GrokLoginRunner';
import { HomeMutex } from '../../../src/main/grok/homeMutex';
import type { GrokProbeResult } from '../../../src/main/grok/probe';
import { JsonStore } from '../../../src/main/store/jsonStore';
import { defaultSettings } from '../../../src/main/settings';
import {
  FAKE_CLAUDE_BIN, FAKE_GROK_BIN, addGrokHome, approveGrokLogin, fakeGrokEnv, makeTempDir, makeTempHome, readGrokLog, readGrokStarts,
  readGrokWire, setGrokBilling, setGrokIdentity, setGrokLoggedOut, setGrokLoginIdentity, writeDefaultProfile, type TempHome,
} from '../../fixtures/home.mjs';
import { childPtyFactory, waitFor, type ChildPtyFactory } from '../../unit/main/terminal/childPty';

const PRINCIPAL_A = '00000000-0000-7000-8000-00000000000a';
const PRINCIPAL_B = '00000000-0000-7000-8000-00000000000b';
const CODE = 'WXYZ-1234';
const GROK_BIN: BinaryInfo = { path: FAKE_GROK_BIN, version: '1.0.77', source: 'env' };

let h: TempHome;
let userData: string;
let settings: AppSettings;
let service: AccountService;
let claudeRunner: LoginRunner;
let grokLogin: GrokLoginRunner;
let pty: ChildPtyFactory;
let mutex: HomeMutex;
let grokOn: boolean;
let grokBin: BinaryInfo;
/** More of the captured login-shell env: an exported GROK_HOME, a fake-grok knob. */
let shellEnv: Record<string, string>;
let claudeCalls: string[];
let opened: string[];
let probes: { accountId: string; result: GrokProbeResult }[];
let logins: LoginAttemptInfo[];
/** Accounts whose home a live Grok engine of this app holds (SessionManager.grokHomeBusy in services). */
let busyHomes: Set<string>;
let ids: number;
let log: string;
let wire: string;
const stores: JsonStore<AccountsFile>[] = [];

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const grokFile = () => path.join(userData, GROK_ACCOUNTS_FILE);
const baseEnv = () => ({
  ...fakeGrokEnv(h.home), SHELL: '/bin/zsh', FAKE_GROK_LOG: log, FAKE_GROK_WIRE_LOG: wire, FAKE_GROK_LOGIN_CODE: CODE, FAKE_GROK_EOF_EXIT_MS: '50',
  ...shellEnv,
});
const starts = () => readGrokLog(log).filter((l) => l.event === 'start');
const wireMethods = () => readGrokWire(wire).map((m) => m.method).filter(Boolean);

function grokAccount(o: { id: string; alias: string; configDir: string | null; appOwned?: boolean; identity?: AccountIdentity }): Account {
  return {
    id: o.id, alias: o.alias, color: '#4E9F72', configDir: o.configDir, origins: [{ kind: o.appOwned ? 'createdByApp' : 'default' }],
    appOwned: o.appOwned ?? false, identity: o.identity ?? {}, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false }, tierWeight: 1, addedAt: 1,
    monogram: accountMonogram(o.alias), provider: 'grok',
  };
}

function seedGrokAccounts(accounts: Account[]): void {
  mkdirSync(userData, { recursive: true });
  writeFileSync(grokFile(), `${JSON.stringify({ version: 1, accounts }, null, 2)}\n`);
}

async function makeService(): Promise<AccountService> {
  const store = new JsonStore<AccountsFile>({ path: path.join(userData, 'accounts.json'), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 5 });
  const grokStore = new JsonStore<AccountsFile>({ path: grokFile(), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 5 });
  stores.push(store, grokStore);
  claudeRunner = new LoginRunner({ binary: () => FAKE_CLAUDE_BIN, baseEnv: () => ({}), loginDir: path.join(userData, 'login'), cwd: userData });
  grokLogin = new GrokLoginRunner({ binary: () => FAKE_GROK_BIN, baseEnv, home: h.home, cwd: path.join(userData, 'probe'), spawn: pty.spawn, mutex });
  const s = new AccountService({
    store, grokStore, home: h.home, user: 'alex', probeCwd: path.join(userData, 'probe'),
    binary: () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.292', source: 'env' }), baseEnv,
    settings: () => settings, keychain, login: claudeRunner, openExternal: async (url) => void opened.push(url),
    updateSettings: async (patch) => { settings = { ...settings, ...patch }; return settings; },
    // Anything that would run `claude` is recorded: a Grok account must never get there.
    runAuthStatus: async (x) => { claudeCalls.push(`auth status ${x.configDir}`); return { loggedIn: true, exitCode: 0 }; },
    probe: async (x) => { claudeCalls.push(`probe ${x.configDir}`); return { ok: true, durationMs: 1 }; },
    grokBinary: () => (grokOn ? grokBin : undefined), grokLogin, homeMutex: mutex, homeBusy: (a) => busyHomes.has(a.id),
    onGrokProbe: (accountId, result) => probes.push({ accountId, result }),
    now: () => 1_800_000_000_000, newId: () => `grok-new-${++ids}`,
  });
  s.on('login', (i: LoginAttemptInfo) => logins.push(i));
  await s.load();
  return s;
}

/** The latest login event AccountService reported for the attempt, once `pred` holds for it. */
const loginState = (attemptId: string, pred: (i: LoginAttemptInfo) => boolean, label: string) =>
  waitFor(() => [...logins].reverse().find((i) => i.attemptId === attemptId && pred(i)), label, 15_000);

beforeEach(() => {
  // A short name: `<home>/.grok-account/leader.sock` must stay under 104 bytes (assertValidGrokHome, TF 10.2), and the temp dir is long.
  h = makeTempHome({ prefix: 'mg-' });
  userData = makeTempDir('muxcode-userdata-');
  mkdirSync(path.join(userData, 'probe'), { recursive: true });
  settings = defaultSettings(h.home, () => false);
  pty = childPtyFactory(undefined, { detached: true });
  mutex = new HomeMutex();
  grokOn = true;
  grokBin = GROK_BIN;
  shellEnv = {};
  claudeCalls = [];
  opened = [];
  probes = [];
  logins = [];
  busyHomes = new Set();
  ids = 0;
  log = path.join(userData, 'grok.log');
  wire = path.join(userData, 'grok-wire.log');
});

afterEach(async () => {
  await service?.dispose();
  await grokLogin?.dispose();
  await pty.killAll();
  for (const s of stores.splice(0)) s.dispose();
  await claudeRunner?.dispose();
  h.cleanup();
  rmSync(userData, { recursive: true, force: true });
});

describe('the scan (D15): stat only', () => {
  it('offers the default ~/.grok with an auth.json and spawns nothing', async () => {
    const { dir } = addGrokHome(h.home, null);
    mkdirSync(path.join(dir, 'sessions', encodeURIComponent('/Users/alex/Projects/harbor'), '00000000-0000-7000-8000-000000000001'), { recursive: true });
    mkdirSync(path.join(dir, 'sessions', encodeURIComponent('/Users/alex/Projects/tempo'), '00000000-0000-7000-8000-000000000002'), { recursive: true });
    service = await makeService();
    const scan = await service.scan();
    const c = scan.candidates.find((x) => x.key === GROK_DEFAULT_CANDIDATE_KEY)!;
    expect(c).toMatchObject({
      provider: 'grok', configDir: null, origins: [{ kind: 'default' }], keychainService: '', identity: {}, proposedAlias: 'grok', status: 'ready',
      sessionCount: 2, warnings: [GROK_CANDIDATE_WARNING, GROK_SHARED_HOME_WARNING],
      flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    });
    expect(scan.grokBinary).toEqual(GROK_BIN);
    expect(existsSync(log)).toBe(false);   // FAKE_GROK_LOG: not one grok invocation
    expect(readGrokStarts(dir).starts).toEqual([]);
    expect(claudeCalls).toEqual([]);
  });

  it('offers nothing with no grok resolved, without an auth.json, or for a symlinked ~/.grok', async () => {
    addGrokHome(h.home, null);
    grokOn = false;
    service = await makeService();
    let scan = await service.scan();
    expect(scan.candidates.some((c) => c.provider === 'grok')).toBe(false);
    expect(scan.grokBinary).toBeUndefined();

    grokOn = true;
    rmSync(path.join(h.home, '.grok', 'auth.json'));
    scan = await service.scan();
    expect(scan.candidates.some((c) => c.provider === 'grok')).toBe(false);

    rmSync(path.join(h.home, '.grok'), { recursive: true });
    const elsewhere = addGrokHome(h.home, 'real').dir;
    symlinkSync(elsewhere, path.join(h.home, '.grok'));
    scan = await service.scan();
    expect(scan.candidates.some((c) => c.provider === 'grok')).toBe(false);
    expect(existsSync(log)).toBe(false);
  });

  it('offers no Grok home when no grok was found, so importing the Claude accounts still goes through', async () => {
    writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' } });
    addGrokHome(h.home, null);
    grokBin = { path: '', version: null, source: 'system', warning: 'No grok-native was found on the login-shell PATH.' };
    service = await makeService();
    const scan = await service.scan();
    expect(scan.grokBinary).toEqual(grokBin);   // the Grok Build CLI row: Not found
    expect(scan.candidates.map((c) => c.key)).toEqual(['<default>']);
    const all = await service.importCandidates(scan.candidates.map((c) => ({ key: c.key, alias: c.proposedAlias })));
    expect(all.map((a) => [a.alias, a.configDir, a.provider])).toEqual([['claude', null, undefined]]);
    expect(existsSync(log)).toBe(false);
  });

  it('offers an exported GROK_HOME beside ~/.grok (discoveredDir), whose own grok no longer shares ~/.grok', async () => {
    const def = addGrokHome(h.home, null).dir;
    const work = addGrokHome(h.home, 'work', { identity: { email: 'alex@example.com', principalId: PRINCIPAL_B, tier: 'SuperGrok Heavy' } }).dir;
    mkdirSync(path.join(work, 'sessions', encodeURIComponent('/Users/alex/Projects/tempo'), '00000000-0000-7000-8000-000000000003'), { recursive: true });
    shellEnv = { GROK_HOME: work };
    service = await makeService();
    const scan = await service.scan();
    expect(scan.candidates.filter((c) => c.provider === 'grok').map((c) => [c.key, c.configDir, c.origins, c.proposedAlias, c.sessionCount, c.warnings])).toEqual([
      [GROK_DEFAULT_CANDIDATE_KEY, null, [{ kind: 'default' }], 'grok', 0, [GROK_CANDIDATE_WARNING]],
      [`grok:${work}`, work, [{ kind: 'discoveredDir' }], 'grok-work', 1, [GROK_CANDIDATE_WARNING, GROK_SHARED_HOME_WARNING]],
    ]);
    expect(existsSync(log)).toBe(false);

    // Imported, never app-owned: grok runs there with GROK_HOME set (MuxCode's own, not the inherited one), and only there.
    const all = await service.importCandidates([{ key: `grok:${work}`, alias: 'grok-work' }]);
    expect(all.find((a) => a.provider === 'grok')).toMatchObject({
      alias: 'grok-work', configDir: work, appOwned: false, origins: [{ kind: 'discoveredDir' }], status: 'ready', planLabel: 'SuperGrok Heavy',
      identity: { email: 'alex@example.com', accountUuid: PRINCIPAL_B },
    });
    expect(starts().map((l) => [l.argv, l.grokHome, l.leakedKeys])).toEqual([[['agent', '--no-leader', 'stdio'], work, []]]);
    expect(readGrokStarts(def).starts).toEqual([]);
    expect((await service.scan()).candidates.find((c) => c.key === `grok:${work}`)?.alreadyImportedAccountId).toBe(all.find((a) => a.provider === 'grok')!.id);
  });

  it("never offers or imports a Grok home in a Claude account's folder, either way round (§5.2): grok would write into that profile", async () => {
    addGrokHome(h.home, null);
    const shared = addGrokHome(h.home, 'shared').dir;   // a folder holding a grok sign-in…
    const claudeWork: Account = {
      id: 'c-work', alias: 'claude-work', color: '#C96442', configDir: shared, origins: [{ kind: 'discoveredDir' }], appOwned: false,
      identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready',
      flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 1, monogram: 'CW',
    };
    shellEnv = { GROK_HOME: shared };
    // …that is also a Claude account's config dir: the scan leaves it out.
    writeFileSync(path.join(userData, 'accounts.json'), `${JSON.stringify({ version: 1, accounts: [claudeWork] })}\n`);
    service = await makeService();
    expect((await service.scan()).candidates.filter((c) => c.provider === 'grok').map((c) => c.key)).toEqual([GROK_DEFAULT_CANDIDATE_KEY]);
    await service.dispose();
    for (const s of stores.splice(0)) s.dispose();

    // A scan from before that Claude account existed: the import refuses the candidate, before grok runs anywhere.
    rmSync(path.join(userData, 'accounts.json'));
    service = await makeService();
    const scan = await service.scan();
    expect(scan.candidates.some((c) => c.key === `grok:${shared}`)).toBe(true);
    (service as unknown as { accounts: Account[] }).accounts.push(structuredClone(claudeWork));
    await expect(service.importCandidates([{ key: `grok:${shared}`, alias: 'grok-shared' }])).rejects.toThrow(
      `${shared} is also claude-work's Claude Code folder: a Grok home can't share a Claude account's folder`);
    expect(existsSync(log)).toBe(false);
    expect(service.list().filter((a) => a.provider === 'grok')).toEqual([]);
  });

  it('an exported GROK_HOME grok would refuse adds nothing, and one that is ~/.grok leaves ~/.grok shared', async () => {
    addGrokHome(h.home, null);
    const target = addGrokHome(h.home, 'target').dir;
    const link = path.join(h.home, '.grok-link');
    symlinkSync(target, link);
    const keys = async () => (await service.scan()).candidates.filter((c) => c.provider === 'grok').map((c) => [c.key, c.warnings.length]);
    service = await makeService();
    for (const exported of [link, `${target}/`, '.grok-target', `${h.home}/.grok/`, `${h.home}/.GROK`]) {
      shellEnv = { GROK_HOME: exported };
      expect(await keys(), exported).toEqual([[GROK_DEFAULT_CANDIDATE_KEY, 2]]);
    }
    shellEnv = { GROK_HOME: addGrokHome(h.home, 'out', { signedIn: false }).dir };   // no auth.json: not signed in there
    expect(await keys()).toEqual([[GROK_DEFAULT_CANDIDATE_KEY, 1]]);
    expect(existsSync(log)).toBe(false);
  });
});

describe('import (D15): grok runs in the home once, under its mutex', () => {
  it('probes once, after the home is free, and the account takes identity, plan, models and credits', async () => {
    const { dir } = addGrokHome(h.home, null, {
      identity: { email: 'alex@example.com', firstName: 'Alex', lastName: 'Example', principalId: PRINCIPAL_A, tier: 'SuperGrok' },
      billing: { pct: 37, endMs: Date.UTC(2026, 9, 27, 12) },
    });
    service = await makeService();
    await service.scan();
    // Something else holds the home: import must wait for it, not run beside it.
    let release!: () => void;
    const held = mutex.withHome(null, () => new Promise<void>((r) => { release = r; }));
    const importing = service.importCandidates([{ key: GROK_DEFAULT_CANDIDATE_KEY, alias: 'grok' }]);
    await new Promise((r) => setTimeout(r, 300));
    expect(starts()).toEqual([]);
    release();
    await held;
    const all = await importing;

    const a = all.find((x) => x.provider === 'grok')!;
    expect(a).toMatchObject({
      alias: 'grok', configDir: null, appOwned: false, origins: [{ kind: 'default' }], status: 'ready', kind: 'personal', planLabel: 'SuperGrok',
      identity: { email: 'alex@example.com', accountUuid: PRINCIPAL_A, displayName: 'Alex Example', subscriptionType: 'SuperGrok' },
      flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false }, modelsCliVersion: '1.0.77',
    });
    expect(a.models?.map((m) => m.value)).toEqual(['grok-4.7', 'grok-4.7-build-fast', 'grok-4.6', 'grok-4.5']);
    expect(a.models?.[0]).toMatchObject({ displayName: 'Grok 4.7', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], isDefault: true });
    const names = a.slashCommands?.map((c) => c.name) ?? [];
    expect(names).toContain('compact');
    for (const refused of ['always-approve', 'auto', 'login', 'logout', 'import-claude', 'settings', 'config']) expect(names).not.toContain(refused);

    expect(starts()).toHaveLength(1);
    expect(starts()[0]).toMatchObject({ argv: ['agent', '--no-leader', 'stdio'], grokHome: null, leakedKeys: [], autoUpdaterOff: true, compatOff: true });
    expect(wireMethods()).toEqual(['initialize', '_x.ai/auth/check_subscription', '_x.ai/auth/info', '_x.ai/billing']);
    expect(readGrokStarts(dir).overlaps).toEqual([]);

    expect(probes).toHaveLength(1);
    expect(probes[0]!.accountId).toBe(a.id);
    expect(probes[0]!.result.snapshot).toMatchObject({
      provider: 'grok', accountId: a.id, source: 'probe', subscriptionType: 'SuperGrok',
      windows: [{ key: 'seven_day', label: 'Weekly credits', usedPct: 37, resetsAt: Date.UTC(2026, 9, 27, 12) }],
    });
    await service.flush();
    expect((JSON.parse(readFileSync(grokFile(), 'utf8')) as AccountsFile).accounts.map((x) => x.alias)).toEqual(['grok']);
    expect(claudeCalls).toEqual([]);
  });

  it('is refused with no grok resolved, before anything runs', async () => {
    addGrokHome(h.home, null);
    service = await makeService();
    await service.scan();
    grokOn = false;
    await expect(service.importCandidates([{ key: GROK_DEFAULT_CANDIDATE_KEY, alias: 'grok' }])).rejects.toThrow("There's no grok CLI to run, so MuxCode can't import a Grok account");
    expect(existsSync(log)).toBe(false);
  });
});

describe('Add Grok account: grok login --device-auth (D16)', () => {
  it('runs in a new 0700 home, shows the URL, code and output, and on approval saves the identity and plan', async () => {
    service = await makeService();
    const info = await service.beginLogin({ provider: 'grok' });
    const dir = path.join(h.home, '.grok-account');
    expect(info).toMatchObject({ provider: 'grok', configDir: dir });
    expect(statSync(dir).mode & 0o777).toBe(0o700);

    const waiting = await loginState(info.attemptId, (i) => i.state === 'awaiting_browser' && !!i.userCode && !!i.outputTail?.includes('Waiting for authorization'), 'the code');
    expect(waiting.url).toBe(`https://accounts.x.ai/oauth2/device?user_code=${CODE}`);
    expect(waiting.userCode).toBe(CODE);
    expect(waiting.outputTail).toContain('Confirm this code in your browser:');
    await service.openLoginUrl(info.attemptId);
    expect(opened).toEqual([`https://accounts.x.ai/oauth2/device?user_code=${CODE}`]);
    await expect(service.submitLoginCode(info.attemptId, CODE)).rejects.toThrow(GROK_NO_CODE_TO_PASTE);

    setGrokLoginIdentity(dir, { email: 'grok@example.com', principalId: PRINCIPAL_B, tier: 'SuperGrok Heavy', teamId: null });
    approveGrokLogin(dir);
    const done = await loginState(info.attemptId, (i) => i.state === 'success' || i.state === 'error', 'the end');
    expect(done.error).toBeUndefined();
    expect(done.state).toBe('success');
    const a = service.get(done.accountId!)!;
    expect(a).toMatchObject({
      provider: 'grok', configDir: dir, appOwned: true, origins: [{ kind: 'createdByApp' }], needsNaming: true, alias: 'grok-example',
      status: 'ready', planLabel: 'SuperGrok Heavy', identity: { email: 'grok@example.com', accountUuid: PRINCIPAL_B },
    });

    const all = starts();
    expect(all.map((l) => l.argv)).toEqual([['login', '--device-auth'], ['agent', '--no-leader', 'stdio']]);
    for (const l of all) expect(l).toMatchObject({ grokHome: dir, leakedKeys: [], autoUpdaterOff: true, compatOff: true });
    expect(pty.calls.map((c) => c.args)).toEqual([['login', '--device-auth']]);
    expect(readGrokStarts(dir).overlaps).toEqual([]);
    expect(probes.map((p) => p.accountId)).toEqual([a.id]);
    expect(claudeCalls).toEqual([]);
  });

  it('is refused with no grok resolved, before a home is created', async () => {
    grokOn = false;
    service = await makeService();
    await expect(service.beginLogin({ provider: 'grok' })).rejects.toThrow(GROK_SIGN_IN_UNAVAILABLE);
    expect(existsSync(path.join(h.home, '.grok-account'))).toBe(false);
    expect(pty.calls).toEqual([]);
  });

  it('a denied attempt fails and its home is removed; one whose home holds an auth.json keeps it', async () => {
    service = await makeService();
    const first = await service.beginLogin({ provider: 'grok' });
    const dir = first.configDir;
    await loginState(first.attemptId, (i) => i.state === 'awaiting_browser', 'the code');
    writeFileSync(path.join(dir, '.fake-login-deny'), '');
    const failed = await loginState(first.attemptId, (i) => i.state === 'error', 'the failure');
    expect(failed.error).toMatch(/grok login exited with code 1: Authorization denied\./);
    await waitFor(() => !existsSync(dir), 'the home to go');
    expect(service.list()).toEqual([]);

    const second = await service.beginLogin({ provider: 'grok' });
    await loginState(second.attemptId, (i) => i.state === 'awaiting_browser', 'the code');
    writeFileSync(path.join(second.configDir, 'auth.json'), '{}\n', { mode: 0o600 });   // a sign-in landed after all
    writeFileSync(path.join(second.configDir, '.fake-login-deny'), '');
    await loginState(second.attemptId, (i) => i.state === 'error', 'the failure');
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(path.join(second.configDir, 'auth.json'))).toBe(true);
  });

  it('cancel kills the process and removes the home it created', async () => {
    service = await makeService();
    const info = await service.beginLogin({ provider: 'grok' });
    await loginState(info.attemptId, (i) => i.state === 'awaiting_browser', 'the code');
    await service.cancelLogin(info.attemptId);
    expect(logins.filter((i) => i.attemptId === info.attemptId).at(-1)?.state).toBe('cancelled');
    expect(pty.calls[0]!.pty.signals).toContain('SIGTERM');
    expect(existsSync(info.configDir)).toBe(false);
  });
});

describe('re-login (grok design §6 step 6)', () => {
  it('as the same principal reconnects and clears a lost sign-in; as another one fails and says so', async () => {
    const { dir } = addGrokHome(h.home, 'team', { identity: { email: 'alex@example.com', principalId: PRINCIPAL_A } });
    seedGrokAccounts([{ ...grokAccount({ id: 'g1', alias: 'grok-team', configDir: dir, appOwned: true, identity: { email: 'alex@example.com', accountUuid: PRINCIPAL_A } }),
      signInLost: { reason: 'expired', at: 1 } }]);
    service = await makeService();

    const same = await service.beginLogin({ reloginAccountId: 'g1' });
    expect(same).toMatchObject({ provider: 'grok', configDir: dir });
    await loginState(same.attemptId, (i) => i.state === 'awaiting_browser', 'the code');
    setGrokLoginIdentity(dir, { email: 'alex@example.com', principalId: PRINCIPAL_A });
    approveGrokLogin(dir);
    expect((await loginState(same.attemptId, (i) => i.state === 'success' || i.state === 'error', 'the end')).state).toBe('success');
    expect(service.get('g1')).toMatchObject({ status: 'ready', identity: { accountUuid: PRINCIPAL_A } });
    expect(service.get('g1')).not.toHaveProperty('signInLost');

    const other = await service.beginLogin({ reloginAccountId: 'g1' });
    await loginState(other.attemptId, (i) => i.state === 'awaiting_browser', 'the code');
    setGrokLoginIdentity(dir, { email: 'grok@example.com', principalId: PRINCIPAL_B });
    approveGrokLogin(dir);
    const end = await loginState(other.attemptId, (i) => i.state === 'success' || i.state === 'error', 'the end');
    expect(end.state).toBe('error');
    expect(end.error).toContain('different xAI account (grok@example.com) instead of alex@example.com');
    expect(service.get('g1')).toMatchObject({ status: 'error', identity: { accountUuid: PRINCIPAL_A } });
    expect(existsSync(dir)).toBe(true);   // never deleted: the account still names it
    expect(readGrokStarts(dir).overlaps).toEqual([]);
  });

  it('fails, and keeps the account and its lost sign-in, when grok dies after auth/info and never names the principal', async () => {
    const { dir } = addGrokHome(h.home, 'team', { identity: { email: 'alex@example.com', principalId: PRINCIPAL_A } });
    const before = { ...grokAccount({ id: 'g1', alias: 'grok-team', configDir: dir, appOwned: true, identity: { email: 'alex@example.com', accountUuid: PRINCIPAL_A } }),
      signInLost: { reason: 'expired' as const, at: 1 } };
    seedGrokAccounts([before]);
    service = await makeService();
    const login = await service.beginLogin({ reloginAccountId: 'g1' });
    await loginState(login.attemptId, (i) => i.state === 'awaiting_browser', 'the code');
    setGrokLoginIdentity(dir, { email: 'grok@example.com', principalId: PRINCIPAL_B });   // grok now holds someone else's sign-in…
    setGrokBilling(dir, { error: 'crash' });                                             // …and the probe never learns whose
    approveGrokLogin(dir);
    const end = await loginState(login.attemptId, (i) => i.state === 'success' || i.state === 'error', 'the end');
    expect(end.state).toBe('error');
    expect(end.error).toMatch(/^Sign-in finished, but grok could not be checked/);
    expect(wireMethods().slice(-2)).toEqual(['_x.ai/auth/info', '_x.ai/billing']);
    expect(service.get('g1')).toMatchObject({ status: 'needs_signin', identity: { accountUuid: PRINCIPAL_A }, signInLost: { reason: 'expired' } });
    expect(probes).toEqual([]);
    expect(existsSync(dir)).toBe(true);
  });
});

describe('removal (grok design §6): grok logout only for an app-owned home', () => {
  it('logs an app-owned home out with GROK_HOME set, then deletes it', async () => {
    const { dir } = addGrokHome(h.home, 'work');
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok-work', configDir: dir, appOwned: true })]);
    service = await makeService();
    await service.removeAppOwned('g1');
    expect(starts().map((l) => [l.argv, l.grokHome, l.leakedKeys])).toEqual([[['logout'], dir, []]]);
    expect(existsSync(dir)).toBe(false);
    expect(service.list()).toEqual([]);
  });

  it('never logs out or deletes an imported home: removal is refused, forget leaves it as it was', async () => {
    const { dir } = addGrokHome(h.home, null);
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok', configDir: null })]);
    service = await makeService();
    await expect(service.removeAppOwned('g1')).rejects.toThrow('grok was not created by MuxCode, so MuxCode will not log it out or delete it');
    await service.forget('g1');
    expect(service.list()).toEqual([]);
    expect(existsSync(path.join(dir, 'auth.json'))).toBe(true);
    expect(existsSync(log)).toBe(false);
  });

  it('keeps the home when it is now a symlink, and runs nothing', async () => {
    const target = addGrokHome(h.home, 'target').dir;
    const link = path.join(h.home, '.grok-link');
    symlinkSync(target, link);
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok-link', configDir: link, appOwned: true })]);
    service = await makeService();
    await expect(service.removeAppOwned('g1')).rejects.toThrow(/real path|symbolic link/);
    expect(existsSync(path.join(target, 'auth.json'))).toBe(true);
    expect(existsSync(log)).toBe(false);
  });

  it('keeps the home, still signed in, and the account when grok logout fails', async () => {
    const { dir } = addGrokHome(h.home, 'work');
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok-work', configDir: dir, appOwned: true })]);
    service = await makeService();
    shellEnv = { FAKE_GROK_EXIT_ON_START: '1', FAKE_GROK_EXIT_MESSAGE: 'fake-grok: logout failed' };
    await expect(service.removeAppOwned('g1')).rejects.toThrow(/^grok logout failed for grok-work.*; the home was kept$/);
    expect(starts().map((l) => [l.argv, l.grokHome])).toEqual([[['logout'], dir]]);
    expect(existsSync(path.join(dir, 'auth.json'))).toBe(true);
    expect(service.list().map((a) => a.id)).toEqual(['g1']);
  });
});

describe('status (D13, D29)', () => {
  it('a home without an auth.json is needs_signin, and grok never starts in it', async () => {
    const { dir } = addGrokHome(h.home, 'out', { signedIn: false });
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok-out', configDir: dir, appOwned: true })]);
    service = await makeService();
    expect(await service.refresh('g1')).toMatchObject({ status: 'needs_signin', statusDetail: 'Not signed in to Grok' });
    expect(existsSync(log)).toBe(false);
  });

  it('a signed-out home answers initialize without cached_token: needs_signin, and no further request (no session/*)', async () => {
    const { dir } = addGrokHome(h.home, 'out');
    setGrokLoggedOut(dir, true);
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok-out', configDir: dir, appOwned: true })]);
    service = await makeService();
    expect(await service.refresh('g1')).toMatchObject({ status: 'needs_signin' });
    expect(wireMethods()).toEqual(['initialize']);
    expect(starts()).toHaveLength(1);
  });

  it("billing's -32603 keeps the identity and leaves the credits out, with why (TF 10.12)", async () => {
    const { dir } = addGrokHome(h.home, 'meter', { billing: { error: 'meter_unavailable' } });
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok-meter', configDir: dir, appOwned: true })]);
    service = await makeService();
    expect(await service.refresh('g1')).toMatchObject({ status: 'ready', planLabel: 'SuperGrok', identity: { email: 'alex@example.com' } });
    expect(probes[0]!.result).toMatchObject({ ok: true, signedIn: true });
    expect(probes[0]!.result.snapshot).toBeUndefined();
    expect(probes[0]!.result.error).toMatch(/credits meter is unavailable for now \(-32603 Billing service error/);
    setGrokBilling(dir, null);
  });
});

describe('one home, one grok at a time (D14)', () => {
  it('a refresh started while a re-login runs waits for it; their processes never overlap', async () => {
    const { dir } = addGrokHome(h.home, 'busy', { identity: { email: 'alex@example.com', principalId: PRINCIPAL_A } });
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok-busy', configDir: dir, appOwned: true, identity: { accountUuid: PRINCIPAL_A } })]);
    service = await makeService();
    const login = await service.beginLogin({ reloginAccountId: 'g1' });
    await loginState(login.attemptId, (i) => i.state === 'awaiting_browser', 'the code');
    let refreshed = false;
    const refreshing = service.refresh('g1').then((a) => {
      refreshed = true;
      return a;
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(refreshed).toBe(false);
    expect(starts().map((l) => l.argv?.[0])).toEqual(['login']);
    setGrokLoginIdentity(dir, { email: 'alex@example.com', principalId: PRINCIPAL_A });
    approveGrokLogin(dir);
    await loginState(login.attemptId, (i) => i.state === 'success', 'the sign-in');
    expect(await refreshing).toMatchObject({ status: 'ready' });
    const { starts: s, overlaps } = readGrokStarts(dir);
    expect(s.map((x) => x.cmd)).toEqual(['login', 'agent', 'agent']);
    expect(overlaps).toEqual([]);
  });

  it('a re-import never probes a home a live engine holds: only the alias, colour and origins change (as refresh)', async () => {
    const { dir } = addGrokHome(h.home, null, { identity: { email: 'alex@example.com', principalId: PRINCIPAL_A } });
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok', configDir: null, identity: { email: 'alex@example.com', accountUuid: PRINCIPAL_A } })]);
    service = await makeService();
    const scan = await service.scan();
    expect(scan.candidates.find((c) => c.key === GROK_DEFAULT_CANDIDATE_KEY)).toMatchObject({ alreadyImportedAccountId: 'g1' });
    busyHomes.add('g1');   // a Grok session's engine runs in ~/.grok
    const all = await service.importCandidates([{ key: GROK_DEFAULT_CANDIDATE_KEY, alias: 'grok-home', color: '#3366CC' }]);
    expect(all.find((a) => a.id === 'g1')).toMatchObject({ alias: 'grok-home', color: '#3366CC', status: 'ready' });
    expect(existsSync(log)).toBe(false);   // no grok started beside the engine (TF 10.3: every start rewrites auth.json)
    expect(probes).toEqual([]);
    expect(readGrokStarts(dir).starts).toEqual([]);

    // The engine gone, a re-import checks the home again.
    busyHomes.clear();
    await service.scan();
    await service.importCandidates([{ key: GROK_DEFAULT_CANDIDATE_KEY, alias: 'grok-home' }]);
    expect(starts()).toHaveLength(1);
    expect(probes.map((p) => p.accountId)).toEqual(['g1']);
  });

  it('a re-login is refused while a live engine holds the home, before grok login runs there', async () => {
    const { dir } = addGrokHome(h.home, 'team', { identity: { email: 'alex@example.com', principalId: PRINCIPAL_A } });
    seedGrokAccounts([grokAccount({ id: 'g1', alias: 'grok-team', configDir: dir, appOwned: true, identity: { accountUuid: PRINCIPAL_A } })]);
    service = await makeService();
    busyHomes.add('g1');
    await expect(service.beginLogin({ reloginAccountId: 'g1' })).rejects.toThrow(
      'A Grok session is running on grok-team. Stop its Grok sessions first: grok-team signs in again only while none runs.');
    expect(existsSync(log)).toBe(false);
    expect(readGrokStarts(dir).starts).toEqual([]);
    busyHomes.clear();
    const login = await service.beginLogin({ reloginAccountId: 'g1' });
    await loginState(login.attemptId, (i) => i.state === 'awaiting_browser', 'the code');
    await service.cancelLogin(login.attemptId);
  });
});
