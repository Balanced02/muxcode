// Adversarial AccountService cases (ARCHITECTURE §5.6, TF 1.8/1.9): profile dirs are never reused or deleted when they are not the
// app's to delete, hand-edited accounts.json cannot make removeAppOwned delete home, a failed logout keeps everything, argv-unsafe
// email hints create nothing. Fake CLI, temp HOME, temp userData, fake keychain; placeholder identities only.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppSettings } from '@shared/models';
import type { LoginAttemptInfo } from '@shared/ipc';
import { AccountService, type AccountsFile } from '../../../src/main/accounts/AccountService';
import { LoginRunner } from '../../../src/main/accounts/LoginRunner';
import { credentialsServiceName, type KeychainProbe } from '../../../src/main/claude/keychain';
import { JsonStore } from '../../../src/main/store/jsonStore';
import { defaultSettings } from '../../../src/main/settings';
import { addProfile, FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, readInvocationLog, type TempHome } from '../../fixtures/home.mjs';

const USER = 'alex';
let h: TempHome;
let userData: string;
let logFile: string;
let env: Record<string, string>;
let settings: AppSettings;
let keychainItems: Set<string>;
let service: AccountService;
let runner: LoginRunner;
let store: JsonStore<AccountsFile>;
let events: LoginAttemptInfo[];
const savedMuxHome = process.env.MUXCODE_HOME;

const keychain: KeychainProbe = {
  itemExists: async (s, account) => account === USER && keychainItems.has(s),
  listServices: async () => [...keychainItems].map((service) => ({ service, account: USER })),
};

async function makeService(extraEnv: Record<string, string> = {}): Promise<AccountService> {
  env = { ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile, ...extraEnv } }), USER, SHELL: '/bin/zsh' };
  runner = new LoginRunner({ binary: () => FAKE_CLAUDE_BIN, baseEnv: () => env, loginDir: path.join(userData, 'login'), cwd: userData });
  store = new JsonStore<AccountsFile>({ path: path.join(userData, 'accounts.json'), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 5 });
  const s = new AccountService({
    store, home: h.home, user: USER, probeCwd: path.join(userData, 'probe'),
    binary: () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }), baseEnv: () => env, settings: () => settings, keychain, login: runner,
    openExternal: async () => undefined,
    updateSettings: async (patch) => { settings = { ...settings, ...patch }; return settings; },
  });
  s.on('login', (e: LoginAttemptInfo) => events.push(e));
  await s.load();
  return s;
}

function waitForLogin(attemptId: string, pred: (e: LoginAttemptInfo) => boolean, ms = 10_000): Promise<LoginAttemptInfo> {
  return new Promise((resolve, reject) => {
    const hit = events.find((e) => e.attemptId === attemptId && pred(e));
    if (hit) return resolve(hit);
    const on = (e: LoginAttemptInfo) => {
      if (e.attemptId === attemptId && pred(e)) { clearTimeout(timer); service.off('login', on); resolve(e); }
    };
    const timer = setTimeout(() => { service.off('login', on); reject(new Error('login state not reached')); }, ms);
    service.on('login', on);
  });
}

beforeEach(async () => {
  h = makeTempHome();
  userData = makeTempDir('muxcode-userdata-');
  mkdirSync(path.join(userData, 'probe'), { recursive: true });
  process.env.MUXCODE_HOME = h.home;
  logFile = h.path('fake-claude.log');
  settings = defaultSettings(h.home, () => false);
  keychainItems = new Set();
  events = [];
  service = await makeService();
});

afterEach(async () => {
  await service.dispose();
  store.dispose();
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
  h.cleanup();
  const { rmSync } = await import('node:fs');
  rmSync(userData, { recursive: true, force: true });
});

/** Writes accounts.json by hand (as a user or an older version could) and reloads the service from it. */
async function handEdited(accounts: unknown[]): Promise<void> {
  await service.dispose();
  store.dispose();
  writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({ version: 1, accounts }));
  service = await makeService();
}

const logouts = () => readInvocationLog(logFile).filter((l) => l.argv.join(' ') === 'auth logout');

describe('new account dirs', () => {
  it('never reuses a symlink, a dangling symlink or a file named like the new dir; the target stays untouched', async () => {
    const elsewhere = h.path('elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, h.path('.claude-foo'));
    symlinkSync(h.path('missing-target'), h.path('.claude-foo-2'));
    writeFileSync(h.path('.claude-foo-3'), 'a file');
    const info = await service.beginLogin({ alias: 'claude-foo' });
    expect(info.configDir).toBe(h.path('.claude-foo-4'));
    expect(statSync(info.configDir).mode & 0o777).toBe(0o700);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(existsSync(h.path('missing-target'))).toBe(false);
    await service.cancelLogin(info.attemptId);
    expect(existsSync(h.path('.claude-foo-4'))).toBe(false);
    expect(readFileSync(h.path('.claude-foo-3'), 'utf8')).toBe('a file');
  });

  it('an --email hint that could be read as an option is rejected before any dir is created or process started', async () => {
    const before = readdirSync(h.home).sort();
    for (const emailHint of ['--console', '-a@example.com', 'a@example.com --sso']) {
      await expect(service.beginLogin({ alias: 'claude-hint', emailHint })).rejects.toThrow(/not a usable email/);
    }
    expect(readdirSync(h.home).sort()).toEqual(before);
    expect(readInvocationLog(logFile)).toEqual([]);
  });

  it('a cancelled attempt keeps its dir once it holds credentials (plaintext file or keychain item)', async () => {
    const a = await service.beginLogin({ alias: 'claude-keep' });
    await waitForLogin(a.attemptId, (e) => e.state === 'awaiting_browser');
    writeFileSync(path.join(a.configDir, '.credentials.json'), '{}');   // stands in for a CLI plaintext fallback write
    await service.cancelLogin(a.attemptId);
    expect(existsSync(a.configDir)).toBe(true);

    const b = await service.beginLogin({ alias: 'claude-kc' });
    await waitForLogin(b.attemptId, (e) => e.state === 'awaiting_browser');
    keychainItems.add(credentialsServiceName(b.configDir));
    await service.cancelLogin(b.attemptId);
    expect(existsSync(b.configDir)).toBe(true);
    expect(service.list()).toEqual([]);
  });

  it('cancelling a re-login never deletes the existing profile dir', async () => {
    const work = addProfile(h.home, 'work', { account: { email: 'work@example.com' } });
    keychainItems.add(credentialsServiceName(work.dir));
    await service.scan();
    const [acc] = await service.importCandidates([{ key: work.dir, alias: 'claude-work' }]);
    const info = await service.beginLogin({ reloginAccountId: acc.id });
    await waitForLogin(info.attemptId, (e) => e.state === 'awaiting_browser');
    await service.cancelLogin(info.attemptId);
    expect(existsSync(path.join(work.dir, '.claude.json'))).toBe(true);
    expect(service.get(acc.id)).toBeTruthy();
  });
});

describe('removeAppOwned guards', () => {
  it('refuses a hand-edited appOwned account whose dir is /, home, or contains home; runs no logout; deletes nothing', async () => {
    const parent = path.dirname(h.home);
    await handEdited([
      { id: 'root', alias: 'claude-root', configDir: '/', appOwned: true, status: 'ready' },
      { id: 'home', alias: 'claude-home', configDir: h.home, appOwned: true, status: 'ready' },
      { id: 'parent', alias: 'claude-parent', configDir: parent, appOwned: true, status: 'ready' },
      { id: 'dot', alias: 'claude-dot', configDir: h.path('.claude'), appOwned: true, status: 'ready' },
    ]);
    for (const id of ['root', 'home', 'parent', 'dot']) await expect(service.removeAppOwned(id)).rejects.toThrow();
    expect(logouts()).toEqual([]);
    expect(existsSync(h.home)).toBe(true);
    expect(service.list()).toHaveLength(4);
  });

  it('keeps the dir and the account when auth logout fails', async () => {
    await service.dispose();
    store.dispose();
    service = await makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '150', FAKE_LOGIN_EMAIL: 'ops@example.com' });
    const info = await service.beginLogin({ alias: 'claude-ops' });
    const done = await waitForLogin(info.attemptId, (e) => e.state === 'success');
    env.FAKE_CLAUDE_EXIT_ON_START = '1';
    env.FAKE_CLAUDE_EXIT_MESSAGE = 'Logout failed: network unreachable';
    await expect(service.removeAppOwned(done.accountId!)).rejects.toThrow(/logout failed.*kept/);
    expect(existsSync(path.join(info.configDir, '.claude.json'))).toBe(true);
    expect(service.get(done.accountId!)).toBeTruthy();
  });

  it('refuses when the app-created dir was replaced by a symlink (logout would clear the target profile)', async () => {
    const work = addProfile(h.home, 'work', { account: { email: 'work@example.com' } });
    mkdirSync(h.path('.claude-work.lock'));
    symlinkSync(work.dir, h.path('.claude-ops'));
    await handEdited([{ id: 'ops', alias: 'claude-ops', configDir: h.path('.claude-ops'), appOwned: true, status: 'ready' }]);
    await expect(service.removeAppOwned('ops')).rejects.toThrow(/symbolic link/);
    expect(logouts()).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(work.dir, '.claude.json'), 'utf8')).oauthAccount).toBeTruthy();
    expect(existsSync(h.path('.claude-work.lock'))).toBe(true);
    expect(existsSync(h.path('.claude-ops'))).toBe(true);
  });

  it('refuses while a sign-in runs for that dir', async () => {
    await service.dispose();
    store.dispose();
    service = await makeService({ FAKE_LOGIN_AUTO_COMPLETE_MS: '150', FAKE_LOGIN_EMAIL: 'ops@example.com' });
    const info = await service.beginLogin({ alias: 'claude-ops' });
    const done = await waitForLogin(info.attemptId, (e) => e.state === 'success');
    await service.dispose();
    store.dispose();
    service = await makeService();                                      // no auto-complete: the re-login waits
    const again = await service.beginLogin({ reloginAccountId: done.accountId! });
    await waitForLogin(again.attemptId, (e) => e.state === 'awaiting_browser');
    await expect(service.removeAppOwned(done.accountId!)).rejects.toThrow(/sign-in is running/);
    expect(logouts()).toEqual([]);
    expect(existsSync(info.configDir)).toBe(true);
  });
});
