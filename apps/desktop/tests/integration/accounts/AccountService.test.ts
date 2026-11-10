// AccountService (ARCHITECTURE §5.6 + §9) with the real scanner, LoginRunner, probe and auth status against the fake CLI,
// a temp HOME, a temp userData dir and a fake keychain. Placeholder identities only.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, AppSettings } from '@shared/models';
import type { LoginAttemptInfo } from '@shared/ipc';
import { ACCOUNT_COLORS } from '@shared/accounts';
import { AccountService, type AccountsFile } from '../../../src/main/accounts/AccountService';
import { LoginRunner } from '../../../src/main/accounts/LoginRunner';
import { aliasLine } from '../../../src/main/accounts/shellAlias';
import { ActivityLog, type ActivityFile } from '../../../src/main/activity/ActivityLog';
import { credentialsServiceName, type KeychainProbe } from '../../../src/main/claude/keychain';
import { JsonStore } from '../../../src/main/store/jsonStore';
import { defaultSettings } from '../../../src/main/settings';
import {
  addProfile, aliasLine as rcAliasLine, FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, readInvocationLog, setLoggedOut, setLoginExpiresAt,
  writeDefaultProfile, writeRcFile, type TempHome,
} from '../../fixtures/home.mjs';

const USER = 'alex';
const LEAK_BAIT = { CLAUDECODE: '1', ANTHROPIC_API_KEY: 'fake-not-a-key', CLAUDE_CODE_ENTRYPOINT: 'cli', TERM_PROGRAM: 'iTerm.app' };

let h: TempHome;
let userData: string;
let logFile: string;
let env: Record<string, string>;
let settings: AppSettings;
let keychainItems: Set<string>;
let opened: string[];
let service: AccountService;
let runner: LoginRunner;
let activity: ActivityLog;
let loginEvents: LoginAttemptInfo[];
let changedCount: number;
let ids: number;
const stores: JsonStore<unknown>[] = [];
const savedMuxHome = process.env.MUXCODE_HOME;

const keychain: KeychainProbe = {
  itemExists: async (s, account) => account === USER && keychainItems.has(s),
  listServices: async () => [...keychainItems].map((service) => ({ service, account: USER })),
};

function makeService(extraEnv: Record<string, string> = {}, timeoutMs?: number): AccountService {
  env = { ...LEAK_BAIT, ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile, ...extraEnv } }), USER, SHELL: '/bin/zsh' };
  runner = new LoginRunner({ binary: () => FAKE_CLAUDE_BIN, baseEnv: () => env, loginDir: path.join(userData, 'login'), cwd: userData, timeoutMs });
  const activityStore = new JsonStore<ActivityFile>({ path: path.join(userData, 'activity.json'), defaults: () => ({ version: 1, entries: [] }) });
  const accountsStore = new JsonStore<AccountsFile>({ path: path.join(userData, 'accounts.json'), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 5 });
  stores.push(activityStore as JsonStore<unknown>, accountsStore as JsonStore<unknown>);
  activity = new ActivityLog({ store: activityStore });
  const s = new AccountService({
    store: accountsStore,
    home: h.home, user: USER, probeCwd: path.join(userData, 'probe'),
    binary: () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }), baseEnv: () => env, settings: () => settings, keychain, login: runner,
    openExternal: async (url) => { opened.push(url); },
    updateSettings: async (patch) => {
      settings = { ...settings, ...patch };
      for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (settings as unknown as Record<string, unknown>)[k];
      return settings;
    },
    activity, now: () => 1_800_000_000_000, newId: () => `acc-${++ids}`,
  });
  s.on('login', (e: LoginAttemptInfo) => loginEvents.push(e));
  s.on('changed', () => { changedCount++; });
  return s;
}

beforeEach(async () => {
  h = makeTempHome();
  userData = makeTempDir('muxcode-userdata-');
  mkdirSync(path.join(userData, 'probe'), { recursive: true });
  process.env.MUXCODE_HOME = h.home;
  logFile = h.path('fake-claude.log');
  settings = defaultSettings(h.home, () => false);
  keychainItems = new Set();
  opened = [];
  loginEvents = [];
  changedCount = 0;
  ids = 0;
  service = makeService();
  await service.load();
});

afterEach(async () => {
  await service.dispose();
  // Debounced saves would recreate userData after it is removed (writeJsonAtomic creates the parent dir).
  for (const store of stores.splice(0)) store.dispose();
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
  h.cleanup();
  const { rmSync } = await import('node:fs');
  rmSync(userData, { recursive: true, force: true });
});

function waitForLogin(attemptId: string, pred: (e: LoginAttemptInfo) => boolean, ms = 10_000): Promise<LoginAttemptInfo> {
  return new Promise((resolve, reject) => {
    const hit = loginEvents.find((e) => e.attemptId === attemptId && pred(e));
    if (hit) return resolve(hit);
    const timer = setTimeout(() => {
      service.off('login', on);
      reject(new Error(`login did not reach the state; events: ${loginEvents.filter((e) => e.attemptId === attemptId).map((e) => e.state).join(',')}`));
    }, ms);
    const on = (e: LoginAttemptInfo) => {
      if (e.attemptId === attemptId && pred(e)) { clearTimeout(timer); service.off('login', on); resolve(e); }
    };
    service.on('login', on);
  });
}

/** Polls `pred` (a loaded machine may need a moment for the BROWSER helper or the post-exit cleanup). */
async function until(pred: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
}

function typicalMachine() {
  const personal = writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' } });
  const work = addProfile(h.home, 'work', { account: { email: 'work@acme.example', orgType: 'claude_team', orgName: 'Acme Ltd' } });
  writeRcFile(h.home, '.zshrc', ['# test rc', rcAliasLine('claude-work', '~/.claude-work')]);
  writeRcFile(h.home, '.bashrc', [rcAliasLine('claude-work', '~/.claude-work')]);
  keychainItems.add('Claude Code-credentials');
  keychainItems.add(credentialsServiceName(work.dir));
  return { personal, work };
}

async function importTypical() {
  const m = typicalMachine();
  await service.scan();
  const accounts = await service.importCandidates([{ key: '<default>', alias: 'claude' }, { key: m.work.dir, alias: 'claude-work' }]);
  return { ...m, accounts, def: accounts[0], workAcc: accounts[1] };
}

describe('scan + importCandidates', () => {
  it('imports the default profile and the aliased work profile; persists; emits; logs activity', async () => {
    const { work, def, workAcc, accounts } = await importTypical();
    expect(accounts).toHaveLength(2);
    expect(def).toMatchObject({
      id: 'acc-1', alias: 'claude', monogram: 'CL', color: ACCOUNT_COLORS[0], configDir: null, origins: [{ kind: 'default' }], appOwned: false,
      status: 'ready', kind: 'personal', planLabel: 'Max 20x', tierWeight: 1, identity: { email: 'alex@example.com', subscriptionType: 'max' },
      flags: { keychainItem: true },
    });
    expect(def.shellAlias).toBeUndefined();
    expect(workAcc).toMatchObject({
      alias: 'claude-work', monogram: 'CW', color: ACCOUNT_COLORS[1], configDir: work.dir, appOwned: false, status: 'ready', planLabel: 'Team · 5x seat',
      shellAlias: { name: 'claude-work', file: h.path('.zshrc'), line: 2, installedByApp: false },
    });
    expect(workAcc.origins).toHaveLength(2);
    expect(changedCount).toBe(1);
    expect(activity.list().map((e) => e.text)).toEqual(['Connected claude-work', 'Connected claude']);
    await service.flush();
    const file = JSON.parse(readFileSync(path.join(userData, 'accounts.json'), 'utf8')) as AccountsFile;
    expect(file.accounts.map((a) => a.alias)).toEqual(['claude', 'claude-work']);
    expect(service.findByConfigDir(work.dir)?.id).toBe('acc-2');
    expect(service.findByConfigDir(`${work.dir}/`)).toBeUndefined();
    expect(service.findByConfigDir(null)?.id).toBe('acc-1');

    // re-import: updates, never duplicates
    await service.scan();
    const again = await service.importCandidates([{ key: work.dir, alias: 'claude-acme', color: '#5B8DEF' }]);
    expect(again).toHaveLength(2);
    expect(again[1]).toMatchObject({ id: 'acc-2', alias: 'claude-acme', monogram: 'CA', color: '#5B8DEF' });

    // a fresh service loads what was saved
    await service.flush();
    const reloaded = makeService();
    await reloaded.load();
    expect(reloaded.list().map((a) => a.alias)).toEqual(['claude', 'claude-acme']);
    await reloaded.dispose();
  });

  it('validates the whole selection before changing anything', async () => {
    await expect(service.importCandidates([{ key: '<default>', alias: 'claude' }])).rejects.toThrow(/scan/);
    const { work } = typicalMachine();
    writeRcFile(h.home, '.zprofile', ["alias claude-home='CLAUDE_CONFIG_DIR=~/.claude command claude'"]);
    await service.scan();
    await expect(service.importCandidates([{ key: '<default>', alias: 'claude' }, { key: work.dir, alias: 'claude' }])).rejects.toThrow(/already used/);
    await expect(service.importCandidates([{ key: '<default>', alias: 'Claude Work' }])).rejects.toThrow(/lowercase/);
    await expect(service.importCandidates([{ key: '/nope', alias: 'x' }])).rejects.toThrow(/Unknown scan candidate/);
    await expect(service.importCandidates([{ key: '<default>', alias: 'a', color: 'red' }])).rejects.toThrow(/#RRGGBB/);
    await expect(service.importCandidates([{ key: h.path('.claude'), alias: 'claude-home' }])).rejects.toThrow(/default profile/);
    expect(service.list()).toEqual([]);
    expect(changedCount).toBe(0);
  });

  it('marks an imported copy of the same Claude account as duplicate', async () => {
    const { work } = typicalMachine();
    addProfile(h.home, 'copy', { account: { email: 'work@acme.example', orgType: 'claude_team', orgName: 'Acme Ltd' } });
    await service.scan();
    const accounts = await service.importCandidates([{ key: work.dir, alias: 'claude-work' }, { key: h.path('.claude-copy'), alias: 'claude-copy' }]);
    expect(accounts[0].status).toBe('ready');
    expect(accounts[1]).toMatchObject({ status: 'duplicate', statusDetail: 'Same Claude account as claude-work' });
    await service.forget(accounts[0].id);
    expect(service.list()[0]).toMatchObject({ alias: 'claude-copy', status: 'ready' });
    expect(service.list()[0].statusDetail).toBeUndefined();
  });
});

describe('login', () => {
  it('new account: creates <home>/.claude-<slug> 0700, auto-completes, probes, creates an app-owned account', async () => {
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '300', FAKE_LOGIN_EMAIL: 'client@lumen.example', FAKE_LOGIN_ORG: 'Lumen Studio Ltd', FAKE_LOGIN_ORG_TYPE: 'claude_team' });
    await service.load();
    const info = await service.beginLogin({ alias: 'claude-client', emailHint: 'client@lumen.example' });
    const dir = h.path('.claude-client');
    expect(info).toMatchObject({ configDir: dir, state: 'starting' });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const done = await waitForLogin(info.attemptId, (e) => e.state === 'success');
    const states = loginEvents.filter((e) => e.attemptId === info.attemptId).map((e) => e.state).filter((s, i, a) => s !== a[i - 1]);
    expect(states).toEqual(['starting', 'awaiting_browser', 'verifying', 'success']);
    const account = service.get(done.accountId!)!;
    expect(account).toMatchObject({
      alias: 'claude-client', monogram: 'CC', configDir: dir, appOwned: true, origins: [{ kind: 'createdByApp' }], status: 'ready', kind: 'organization',
      identity: { email: 'client@lumen.example', organizationName: 'Lumen Studio Ltd' }, planLabel: 'Team · 5x seat',
    });
    expect(account.models?.length).toBeGreaterThan(0);
    expect(activity.list()[0]).toMatchObject({ kind: 'account_connected', text: 'Connected claude-client', accountId: account.id });
    const log = readInvocationLog(logFile);
    expect(log.map((l) => l.argv.slice(0, 2).join(' '))).toEqual(expect.arrayContaining(['auth login', 'auth status']));
    expect(log.find((l) => l.argv[1] === 'login')!.argv).toEqual(['auth', 'login', '--claudeai', '--email', 'client@lumen.example']);
    expect(log.every((l) => l.CLAUDE_CONFIG_DIR === dir)).toBe(true);
    expect(log.flatMap((l) => l.leakedKeys)).toEqual([]);
  });

  it('without an alias the proposal comes from the identity; an existing dir is never reused', async () => {
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'alex.dev@gmail.example', FAKE_LOGIN_ORG_TYPE: 'claude_pro' });
    await service.load();
    mkdirSync(h.path('.claude-account'));
    writeFileSync(h.path('.claude-account/keep.txt'), 'mine');
    mkdirSync(h.path('.claude-account-2.lock'));
    const info = await service.beginLogin({});
    expect(info.configDir).toBe(h.path('.claude-account-3'));
    const done = await waitForLogin(info.attemptId, (e) => e.state === 'success');
    expect(service.get(done.accountId!)!.alias).toBe('claude-personal');
    expect(readFileSync(h.path('.claude-account/keep.txt'), 'utf8')).toBe('mine');
  });

  it('manual flow: openLoginUrl opens the automatic URL, a pasted code completes', async () => {
    const info = await service.beginLogin({ alias: 'claude-ops' });
    await waitForLogin(info.attemptId, (e) => e.state === 'awaiting_browser' && !!e.url);
    await expect(service.openLoginUrl('nope')).rejects.toThrow(/not ready/);
    await until(() => !!runner.urlToOpen(info.attemptId)?.includes('localhost'));
    await service.openLoginUrl(info.attemptId);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^https:\/\/claude\.com\/cai\/oauth\/authorize\?.*redirect_uri=http%3A%2F%2Flocalhost/);
    await service.submitLoginCode(info.attemptId, 'pasted-code');
    const done = await waitForLogin(info.attemptId, (e) => e.state === 'success');
    expect(service.get(done.accountId!)).toMatchObject({ alias: 'claude-ops', appOwned: true });
  });

  it('cancel and a bad code remove the dir created for the attempt; a taken alias creates nothing', async () => {
    const a = await service.beginLogin({ alias: 'claude-x' });
    await waitForLogin(a.attemptId, (e) => e.state === 'awaiting_browser');
    await service.cancelLogin(a.attemptId);
    expect(loginEvents.filter((e) => e.attemptId === a.attemptId).pop()!.state).toBe('cancelled');
    expect(existsSync(h.path('.claude-x'))).toBe(false);

    const b = await service.beginLogin({ alias: 'claude-y' });
    await waitForLogin(b.attemptId, (e) => e.state === 'awaiting_browser');
    await service.submitLoginCode(b.attemptId, 'badcode');
    const failed = await waitForLogin(b.attemptId, (e) => e.state === 'error');
    expect(failed.error).toMatch(/400/);
    await runner.waitForExit(b.attemptId);
    await until(() => !existsSync(h.path('.claude-y')));
    expect(existsSync(h.path('.claude-y'))).toBe(false);
    expect(service.list()).toEqual([]);

    typicalMachine();
    await service.scan();
    await service.importCandidates([{ key: '<default>', alias: 'claude' }]);
    await expect(service.beginLogin({ alias: 'claude' })).rejects.toThrow(/already used/);
    await expect(service.beginLogin({ alias: 'Bad Alias' })).rejects.toThrow();
    expect(existsSync(h.path('.claude-account'))).toBe(false);
  });

  it('relogin keeps the dir and passes --email; a different account is an error and flags the account', async () => {
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'work@acme.example', FAKE_LOGIN_ORG: 'Acme Ltd', FAKE_LOGIN_ORG_TYPE: 'claude_team' });
    await service.load();
    const { work, workAcc } = await importTypical();
    setLoggedOut(work.dir, true);
    expect((await service.refresh(workAcc.id)).status).toBe('needs_signin');
    const ok = await service.beginLogin({ reloginAccountId: workAcc.id });
    expect(ok.configDir).toBe(work.dir);
    await expect(service.beginLogin({ reloginAccountId: workAcc.id })).rejects.toThrow(/already running/);
    const done = await waitForLogin(ok.attemptId, (e) => e.state === 'success');
    expect(done.accountId).toBe(workAcc.id);
    expect(service.get(workAcc.id)).toMatchObject({ status: 'ready', alias: 'claude-work', appOwned: false });
    expect(service.list()).toHaveLength(2);
    expect(readInvocationLog(logFile).filter((l) => l.argv[1] === 'login').pop()!.argv).toEqual(['auth', 'login', '--claudeai', '--email', 'work@acme.example']);

    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'someone.else@example.com' });
    await service.load();
    const bad = await service.beginLogin({ reloginAccountId: workAcc.id });
    const failed = await waitForLogin(bad.attemptId, (e) => e.state === 'error');
    expect(failed.error).toMatch(/Signed in as someone\.else@example\.com instead of work@acme\.example/);
    expect(service.get(workAcc.id)).toMatchObject({ status: 'error' });
    expect(existsSync(work.dir)).toBe(true);
  });

  it('relogin of the default profile runs with CLAUDE_CONFIG_DIR unset and keeps the account', async () => {
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'alex@example.com' });
    await service.load();
    const { personal, def } = await importTypical();
    setLoggedOut(personal.dir, true);
    expect((await service.refresh(def.id)).status).toBe('needs_signin');
    const info = await service.beginLogin({ reloginAccountId: def.id });
    expect(info.configDir).toBe(h.path('.claude'));
    const done = await waitForLogin(info.attemptId, (e) => e.state === 'success');
    expect(done.accountId).toBe(def.id);
    expect(service.get(def.id)).toMatchObject({ status: 'ready', configDir: null });
    const login = readInvocationLog(logFile).filter((l) => l.argv[1] === 'login').pop()!;
    expect(login.CLAUDE_CONFIG_DIR).toBeNull();
    expect(login.argv).toEqual(['auth', 'login', '--claudeai', '--email', 'alex@example.com']);
    expect(existsSync(h.path('.claude'))).toBe(true);
  });

  it('a new login of an already connected Claude account is flagged duplicate', async () => {
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'work@acme.example', FAKE_LOGIN_ORG: 'Acme Ltd', FAKE_LOGIN_ORG_TYPE: 'claude_team' });
    await service.load();
    await importTypical();
    const info = await service.beginLogin({ alias: 'claude-again' });
    const done = await waitForLogin(info.attemptId, (e) => e.state === 'success');
    expect(service.get(done.accountId!)).toMatchObject({ status: 'duplicate', statusDetail: 'Same Claude account as claude-work', appOwned: true });
  });
});

describe('a lost sign-in (signInLost, §5.6)', () => {
  const NOW = 1_800_000_000_000;
  const onDisk = () => (JSON.parse(readFileSync(path.join(userData, 'accounts.json'), 'utf8')) as AccountsFile).accounts;

  it('reads needs_signin with its reason through a refresh, an import and a restart; clearing it restores the derived status', async () => {
    const { work, workAcc } = await importTypical();
    let before = changedCount;
    service.markSignInLost(workAcc.id, 'revoked');
    expect(changedCount).toBe(before + 1);
    expect(service.get(workAcc.id)).toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in was revoked', signInLost: { reason: 'revoked', at: NOW } });
    expect(service.list().find((a) => a.id === workAcc.id)?.status).toBe('needs_signin');
    expect(service.findByConfigDir(work.dir)?.statusDetail).toBe('Sign-in was revoked');
    service.markSignInLost(workAcc.id, 'revoked');                      // the same finding again: nothing to tell
    expect(changedCount).toBe(before + 1);
    service.markSignInLost('acc-unknown', 'revoked');                   // an account removed meanwhile: ignored
    expect(changedCount).toBe(before + 1);

    // `auth status` only checks locally (TF 1.6): the profile still reads signed in, and the mark stays.
    const refreshed = await service.refresh(workAcc.id);
    expect(refreshed).toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in was revoked', identity: { email: 'work@acme.example' } });
    await service.scan();
    const reimported = await service.importCandidates([{ key: work.dir, alias: 'claude-work' }]);
    expect(reimported.find((a) => a.id === workAcc.id)).toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in was revoked' });
    expect((await service.update(workAcc.id, { color: '#5B8DEF' })).status).toBe('needs_signin');

    service.markSignInLost(workAcc.id, 'expired');                      // a later turn said something else: the latest reason wins
    expect(service.get(workAcc.id)).toMatchObject({ statusDetail: 'Sign-in expired', signInLost: { reason: 'expired' } });
    await service.flush();
    // accounts.json keeps the status a refresh derived beside the mark, so clearing the mark needs no refresh.
    expect(onDisk().find((a) => a.id === workAcc.id)).toMatchObject({ status: 'ready', signInLost: { reason: 'expired', at: NOW } });
    expect(onDisk().find((a) => a.id === workAcc.id)?.statusDetail).toBeUndefined();

    const restarted = makeService();
    await restarted.load();
    expect(restarted.get(workAcc.id)).toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in expired', signInLost: { reason: 'expired', at: NOW } });
    await restarted.dispose();

    before = changedCount;
    service.clearSignInLost(workAcc.id);
    expect(changedCount).toBe(before + 1);
    const cleared = service.get(workAcc.id)!;
    expect(cleared.status).toBe('ready');
    expect(cleared.statusDetail).toBeUndefined();
    expect(cleared.signInLost).toBeUndefined();
    service.clearSignInLost(workAcc.id);                                // nothing to clear: no event
    expect(changedCount).toBe(before + 1);
    expect(readInvocationLog(logFile).filter((l) => l.argv[1] === 'login')).toEqual([]);   // nothing ever signs in by itself
  });

  it('a profile that is invalid or signed out keeps its own status under the mark: error its wording, needs_signin the reason', async () => {
    const { work, workAcc } = await importTypical();
    service.markSignInLost(workAcc.id, 'failed');
    setLoggedOut(work.dir, true);
    expect(await service.refresh(workAcc.id)).toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in failed' });
    writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({ version: 1, accounts: [
      { id: 'a1', alias: 'claude-work', configDir: '/Users/alex/.claude-work', status: 'error', statusDetail: 'Signed in as someone else', signInLost: { reason: 'revoked', at: 5 } },
      { id: 'a2', alias: 'claude-ops', configDir: '/Users/alex/.claude-ops', status: 'ready', signInLost: { reason: 'stolen' } },
      { id: 'a3', alias: 'claude-client', configDir: '/Users/alex/.claude-client', status: 'ready', signInLost: 'revoked' },
    ] }));
    const s = makeService();
    await s.load();
    expect(s.get('a1')).toMatchObject({ status: 'error', statusDetail: 'Signed in as someone else', signInLost: { reason: 'revoked', at: 5 } });
    // A reason this build does not know is still a lost sign-in; a mark without a time is dated by the load.
    expect(s.get('a2')).toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in failed', signInLost: { reason: 'failed', at: NOW } });
    expect(s.get('a3')).toMatchObject({ status: 'ready' });
    expect(s.get('a3')!.signInLost).toBeUndefined();
    await s.dispose();
  });

  it('a re-login through MuxCode as the same account clears it; one as somebody else leaves it under the error', async () => {
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'work@acme.example', FAKE_LOGIN_ORG: 'Acme Ltd', FAKE_LOGIN_ORG_TYPE: 'claude_team' });
    await service.load();
    const { workAcc } = await importTypical();
    service.markSignInLost(workAcc.id, 'revoked');
    const ok = await service.beginLogin({ reloginAccountId: workAcc.id });
    expect(service.get(workAcc.id)?.status).toBe('needs_signin');      // until the sign-in is verified
    await waitForLogin(ok.attemptId, (e) => e.state === 'success');
    expect(service.get(workAcc.id)).toMatchObject({ status: 'ready', alias: 'claude-work' });
    expect(service.get(workAcc.id)!.signInLost).toBeUndefined();
    expect(service.get(workAcc.id)!.statusDetail).toBeUndefined();

    service.markSignInLost(workAcc.id, 'expired');
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'someone.else@example.com' });
    await service.load();
    const bad = await service.beginLogin({ reloginAccountId: workAcc.id });
    await waitForLogin(bad.attemptId, (e) => e.state === 'error');
    expect(service.get(workAcc.id)).toMatchObject({ status: 'error', signInLost: { reason: 'expired' } });
    expect(service.get(workAcc.id)!.statusDetail).toMatch(/^Signed in as someone\.else@example\.com instead of work@acme\.example/);
  });
});

describe("the sign-in's end (signInEndsAt, §5.6, TF 1.6)", () => {
  const PLACEHOLDER = Date.parse('2099-06-15T12:00:00.000Z');   // the fake CLI's default loginExpiresAt
  const onDisk = () => (JSON.parse(readFileSync(path.join(userData, 'accounts.json'), 'utf8')) as AccountsFile).accounts;

  it("comes from auth status on import and refresh; a refresh that knows no date keeps the last one; it survives a restart", async () => {
    const { work, def, workAcc } = await importTypical();
    expect(def.signInEndsAt).toBe(PLACEHOLDER);
    expect(workAcc.signInEndsAt).toBe(PLACEHOLDER);
    setLoginExpiresAt(work.dir, '2027-02-10T09:30:00.000Z');
    expect((await service.refresh(workAcc.id)).signInEndsAt).toBe(Date.UTC(2027, 1, 10, 9, 30));
    setLoginExpiresAt(work.dir, 'none');                                // a login the CLI cannot date: unknown, never "cleared"
    expect((await service.refresh(workAcc.id)).signInEndsAt).toBe(Date.UTC(2027, 1, 10, 9, 30));
    setLoggedOut(work.dir, true);                                       // signed out: the date stays beside needs_signin
    expect(await service.refresh(workAcc.id)).toMatchObject({ status: 'needs_signin', signInEndsAt: Date.UTC(2027, 1, 10, 9, 30) });
    await service.flush();
    expect(onDisk().find((a) => a.id === workAcc.id)?.signInEndsAt).toBe(Date.UTC(2027, 1, 10, 9, 30));
    const restarted = makeService();
    await restarted.load();
    expect(restarted.get(workAcc.id)?.signInEndsAt).toBe(Date.UTC(2027, 1, 10, 9, 30));
    await restarted.dispose();
  });

  it("a session result's date (noteSignInEnd) is stored when it moved; anything else is ignored", async () => {
    const { workAcc } = await importTypical();
    const before = changedCount;
    service.noteSignInEnd(workAcc.id, Date.UTC(2027, 1, 1));
    expect(changedCount).toBe(before + 1);
    expect(service.get(workAcc.id)?.signInEndsAt).toBe(Date.UTC(2027, 1, 1));
    service.noteSignInEnd(workAcc.id, Date.UTC(2027, 1, 1));            // every result carries it: no event for the same date
    service.noteSignInEnd(workAcc.id, Number.NaN);
    service.noteSignInEnd('acc-unknown', Date.UTC(2027, 1, 1));
    expect(changedCount).toBe(before + 1);
    expect(service.get(workAcc.id)?.signInEndsAt).toBe(Date.UTC(2027, 1, 1));
    // Hand-edited accounts.json: a non-number is dropped on load.
    writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({ version: 1, accounts: [
      { id: 'a1', alias: 'claude-work', configDir: '/Users/alex/.claude-work', status: 'ready', signInEndsAt: '2027-02-01' },
      { id: 'a2', alias: 'claude-ops', configDir: '/Users/alex/.claude-ops', status: 'ready', signInEndsAt: 5 },
    ] }));
    const s = makeService();
    await s.load();
    expect(s.get('a1')!.signInEndsAt).toBeUndefined();
    expect(s.get('a2')!.signInEndsAt).toBe(5);
    await s.dispose();
  });

  it("a re-login through MuxCode replaces the old login's date, and drops it when the new login has none", async () => {
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'work@acme.example', FAKE_LOGIN_ORG: 'Acme Ltd', FAKE_LOGIN_ORG_TYPE: 'claude_team' });
    await service.load();
    const { work, workAcc } = await importTypical();
    service.noteSignInEnd(workAcc.id, Date.UTC(2026, 10, 1));            // the old login's end, already past
    setLoginExpiresAt(work.dir, '2027-03-01T00:00:00.000Z');
    const first = await service.beginLogin({ reloginAccountId: workAcc.id });
    await waitForLogin(first.attemptId, (e) => e.state === 'success');
    expect(service.get(workAcc.id)?.signInEndsAt).toBe(Date.UTC(2027, 2, 1));
    setLoginExpiresAt(work.dir, 'none');
    const second = await service.beginLogin({ reloginAccountId: workAcc.id });
    await waitForLogin(second.attemptId, (e) => e.state === 'success');
    expect(service.get(workAcc.id)!.signInEndsAt).toBeUndefined();
  });

  it('Grok, Copilot and Codex accounts never take one', async () => {
    writeFileSync(path.join(userData, 'grok-accounts.json'), JSON.stringify({ version: 1, accounts: [
      { id: 'g1', alias: 'grok', configDir: null, status: 'ready', provider: 'grok' },
    ] }));
    const s = makeService();
    await s.load();
    s.noteSignInEnd('g1', Date.UTC(2027, 1, 1));
    expect(s.get('g1')!.signInEndsAt).toBeUndefined();
    await s.dispose();
  });
});

describe('default, forget, remove', () => {
  it('setDefault sets and clears settings.defaultAccountId; unknown ids reject; forget clears it', async () => {
    const { def, workAcc, work } = await importTypical();
    expect((await service.setDefault(workAcc.id)).defaultAccountId).toBe(workAcc.id);
    await expect(service.setDefault('acc-unknown')).rejects.toThrow(/Unknown account/);
    expect((await service.setDefault(null)).defaultAccountId).toBeUndefined();
    await service.setDefault(workAcc.id);
    await service.forget(workAcc.id);
    expect(settings.defaultAccountId).toBeUndefined();
    expect(service.list().map((a) => a.id)).toEqual([def.id]);
    expect(existsSync(path.join(work.dir, '.claude.json'))).toBe(true);
    expect(activity.list()[0]).toMatchObject({ kind: 'account_disconnected', text: 'Disconnected claude-work' });
    await expect(service.forget(workAcc.id)).rejects.toThrow(/Unknown account/);
  });

  it('removeAppOwned refuses imported profiles and never runs logout for them', async () => {
    const { workAcc, def, work } = await importTypical();
    await expect(service.removeAppOwned(workAcc.id)).rejects.toThrow(/not created by MuxCode/);
    await expect(service.removeAppOwned(def.id)).rejects.toThrow(/not created by MuxCode/);
    expect(existsSync(work.dir)).toBe(true);
    expect(readInvocationLog(logFile).some((l) => l.argv[1] === 'logout')).toBe(false);
    expect(service.list()).toHaveLength(2);
  });

  it('removeAppOwned logs out then deletes the app-created dir and its .lock sibling', async () => {
    await service.dispose();
    service = makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'ops@nimbus.example' });
    await service.load();
    const info = await service.beginLogin({ alias: 'claude-ops' });
    const done = await waitForLogin(info.attemptId, (e) => e.state === 'success');
    const dir = h.path('.claude-ops');
    mkdirSync(`${dir}.lock`);
    await service.setDefault(done.accountId!);
    await service.removeAppOwned(done.accountId!);
    const logout = readInvocationLog(logFile).filter((l) => l.argv.join(' ') === 'auth logout');
    expect(logout).toHaveLength(1);
    expect(logout[0].CLAUDE_CONFIG_DIR).toBe(dir);
    expect(logout[0].leakedKeys).toEqual([]);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(`${dir}.lock`)).toBe(false);
    expect(service.list()).toEqual([]);
    expect(settings.defaultAccountId).toBeUndefined();
  });
});

describe('update, refresh, shell aliases, MCP, load', () => {
  it('update validates aliases/colours/weights; renaming renames the app-installed alias line only', async () => {
    const { workAcc, def } = await importTypical();
    await expect(service.update(workAcc.id, { alias: 'claude' })).rejects.toThrow(/already used/);
    await expect(service.update(workAcc.id, { alias: 'No' })).rejects.toThrow();
    await expect(service.update(workAcc.id, { color: 'blue' })).rejects.toThrow();
    await expect(service.update(workAcc.id, { tierWeight: -1 })).rejects.toThrow();
    expect(await service.update(workAcc.id, { tierWeight: 2, color: '#C99A45' })).toMatchObject({ tierWeight: 2, color: '#C99A45' });

    // user-owned alias line: rename never touches it
    const zshrc = h.path('.zshrc');
    const userContent = readFileSync(zshrc, 'utf8');
    expect((await service.update(workAcc.id, { alias: 'claude-acme' })).shellAlias).toEqual({ name: 'claude-work', file: zshrc, line: 2, installedByApp: false });
    expect(readFileSync(zshrc, 'utf8')).toBe(userContent);

    // default profile: no alias
    expect(await service.previewShellAlias(def.id)).toBeNull();
    await expect(service.installShellAlias(def.id)).rejects.toThrow(/default profile/);

    // app-created profile with an app-installed alias
    const dir = h.path('.claude-tempo');
    addProfile(h.home, 'tempo', { account: { email: 'tempo@example.com' } });
    await service.scan();
    const [, , tempo] = await service.importCandidates([{ key: dir, alias: 'claude-tempo' }]);
    const preview = await service.previewShellAlias(tempo.id, 'claude-t');
    expect(preview).toEqual({ aliasName: 'claude-t', file: zshrc, alreadyPresent: false, line: aliasLine({ aliasName: 'claude-t', configDir: dir, home: h.home, kind: 'zsh' }) });
    const before = changedCount;
    const installed = await service.installShellAlias(tempo.id);
    expect(installed).toEqual({ name: 'claude-tempo', file: zshrc, line: 3, installedByApp: true });
    expect(service.get(tempo.id)!.shellAlias).toEqual(installed);
    expect(changedCount).toBe(before + 1);
    const renamed = await service.update(tempo.id, { alias: 'claude-tempo2' });
    expect(renamed.shellAlias).toEqual({ ...installed, name: 'claude-tempo2' });
    expect(renamed.monogram).toBe('CT');
    expect(readFileSync(zshrc, 'utf8')).toBe(`${userContent}${aliasLine({ aliasName: 'claude-tempo2', configDir: dir, home: h.home, kind: 'zsh' })}\n`);
  });

  it('refresh follows sign-out/in; applyProbeResult merges models without spawning', async () => {
    const { work, workAcc } = await importTypical();
    setLoggedOut(work.dir, true);
    expect(await service.refresh(workAcc.id)).toMatchObject({ status: 'needs_signin', identity: { email: 'work@acme.example' } });
    setLoggedOut(work.dir, false);
    const back = await service.refresh(workAcc.id);
    expect(back.status).toBe('ready');
    expect(back.models?.length).toBeGreaterThan(0);
    const logLen = readInvocationLog(logFile).length;
    service.applyProbeResult(workAcc.id, { ok: true, durationMs: 1, models: [{ value: 'opus', displayName: 'Opus' }], account: { subscriptionType: 'Claude Team' } });
    expect(service.get(workAcc.id)).toMatchObject({ models: [{ value: 'opus', displayName: 'Opus' }], identity: { subscriptionType: 'team' } });
    service.applyProbeResult('acc-unknown', { ok: true, durationMs: 1 });
    expect(readInvocationLog(logFile).length).toBe(logLen);
    await expect(service.refresh('acc-unknown')).rejects.toThrow();
  });

  it('mcpServers lists by source and caches the cwd-less list', async () => {
    const def = writeDefaultProfile(h.home, { account: { email: 'alex@example.com' }, globalConfig: { mcpServers: { pencil: { env: { KEY: 'fake' } } }, projects: { '/Users/alex/Projects/harbor': { mcpServers: { linear: {} } } } } });
    keychainItems.add('Claude Code-credentials');
    await service.scan();
    const [acc] = await service.importCandidates([{ key: '<default>', alias: 'claude' }]);
    expect(await service.mcpServers(acc.id, '/Users/alex/Projects/harbor')).toEqual([{ name: 'linear', source: 'local' }, { name: 'pencil', source: 'user' }]);
    expect(service.get(acc.id)!.mcpServers).toBeUndefined();
    const before = changedCount;
    expect(await service.mcpServers(acc.id)).toEqual([{ name: 'pencil', source: 'user' }]);
    expect(service.get(acc.id)!.mcpServers).toEqual([{ name: 'pencil', source: 'user' }]);
    expect(changedCount).toBe(before + 1);
    await service.mcpServers(acc.id);
    expect(changedCount).toBe(before + 1);
    expect(def.dir).toBeTruthy();
  });

  it('load repairs a hand-edited accounts.json', async () => {
    writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({ version: 1, accounts: [
      { id: 'a1', alias: 'claude-work', configDir: '/Users/alex/.claude-work', status: 'weird', color: 'nope' },
      { id: 'a1', alias: 'dup', configDir: null },
      { alias: 'no-id', configDir: null },
      'junk',
    ] }));
    const s = makeService();
    await s.load();
    const [a] = s.list() as Account[];
    expect(s.list()).toHaveLength(1);
    expect(a).toMatchObject({ id: 'a1', monogram: 'CW', color: ACCOUNT_COLORS[0], status: 'error', appOwned: false, tierWeight: 1, origins: [],
      flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false } });
    await s.dispose();
  });
});
