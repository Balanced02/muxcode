// AccountService Account.needsNaming (ARCHITECTURE §2, §5.6): a new account from beginLogin is unnamed until accounts.update(alias),
// accounts.confirmNaming or an import with an alias answers it, and the flag survives a restart (accounts.json), so a reload or crash
// during Name this account can resume. Fake CLI, temp HOME, temp userData, fake keychain; placeholder identities only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, AppSettings } from '@shared/models';
import type { LoginAttemptInfo } from '@shared/ipc';
import { AccountService, type AccountsFile } from '../../../src/main/accounts/AccountService';
import { LoginRunner } from '../../../src/main/accounts/LoginRunner';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { JsonStore } from '../../../src/main/store/jsonStore';
import { defaultSettings } from '../../../src/main/settings';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, type TempHome } from '../../fixtures/home.mjs';

const USER = 'alex';
let h: TempHome;
let userData: string;
let settings: AppSettings;
let service: AccountService;
let events: LoginAttemptInfo[];
let changed: Account[][];
let ids: number;
const stores: JsonStore<AccountsFile>[] = [];
const savedMuxHome = process.env.MUXCODE_HOME;

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };

async function makeService(): Promise<AccountService> {
  const env = { ...fakeClaudeEnv(h.home, { extra: { FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'side@example.com', FAKE_LOGIN_ORG_TYPE: 'claude_pro' } }), USER, SHELL: '/bin/zsh' };
  const login = new LoginRunner({ binary: () => FAKE_CLAUDE_BIN, baseEnv: () => env, loginDir: path.join(userData, 'login'), cwd: userData });
  const store = new JsonStore<AccountsFile>({ path: path.join(userData, 'accounts.json'), defaults: () => ({ version: 1, accounts: [] }), debounceMs: 5 });
  stores.push(store);
  const s = new AccountService({
    store, home: h.home, user: USER, probeCwd: path.join(userData, 'probe'),
    binary: () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }), baseEnv: () => env, settings: () => settings, keychain, login,
    openExternal: async () => undefined,
    updateSettings: async (patch) => { settings = { ...settings, ...patch }; return settings; },
    now: () => 1_800_000_000_000, newId: () => `acc-${++ids}`,
    // The rc file is never touched here: renames of app-added alias lines are not part of this lifecycle.
    shellAliases: {
      preview: async () => { throw new Error('not used'); },
      install: async () => { throw new Error('not used'); },
      rename: async () => null,
    },
  });
  s.on('login', (e: LoginAttemptInfo) => events.push(e));
  s.on('changed', (list: Account[]) => changed.push(list));
  await s.load();
  return s;
}

function waitForSuccess(attemptId: string, ms = 10_000): Promise<LoginAttemptInfo> {
  return new Promise((resolve, reject) => {
    const hit = events.find((e) => e.attemptId === attemptId && (e.state === 'success' || e.state === 'error'));
    if (hit) return hit.state === 'success' ? resolve(hit) : reject(new Error(hit.error));
    const timer = setTimeout(() => { service.off('login', on); reject(new Error('sign-in did not finish')); }, ms);
    const on = (e: LoginAttemptInfo) => {
      if (e.attemptId !== attemptId || (e.state !== 'success' && e.state !== 'error')) return;
      clearTimeout(timer);
      service.off('login', on);
      if (e.state === 'success') resolve(e);
      else reject(new Error(e.error));
    };
    service.on('login', on);
  });
}

async function connectNew(): Promise<Account> {
  const info = await service.beginLogin({});
  const done = await waitForSuccess(info.attemptId);
  return service.get(done.accountId!)!;
}

async function restart(): Promise<void> {
  await service.flush();
  await service.dispose();
  service = await makeService();
}

const saved = () => (JSON.parse(readFileSync(path.join(userData, 'accounts.json'), 'utf8')) as AccountsFile).accounts;

beforeEach(async () => {
  h = makeTempHome();
  userData = makeTempDir('muxcode-userdata-');
  mkdirSync(path.join(userData, 'probe'), { recursive: true });
  process.env.MUXCODE_HOME = h.home;
  settings = defaultSettings(h.home, () => false);
  events = [];
  changed = [];
  ids = 0;
  service = await makeService();
});

afterEach(async () => {
  await service.dispose();
  for (const s of stores.splice(0)) s.dispose();
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
  h.cleanup();
  const { rmSync } = await import('node:fs');
  rmSync(userData, { recursive: true, force: true });
});

describe('Account.needsNaming', () => {
  it('is set on a new account before login.changed success reports it, and persists across a restart', async () => {
    const info = await service.beginLogin({});
    let flagAtSuccess: boolean | undefined;
    service.on('login', (e: LoginAttemptInfo) => {
      if (e.attemptId === info.attemptId && e.state === 'success') flagAtSuccess = service.get(e.accountId!)?.needsNaming;
    });
    const done = await waitForSuccess(info.attemptId);
    expect(flagAtSuccess).toBe(true);
    const account = service.get(done.accountId!)!;
    expect(account).toMatchObject({ alias: 'claude-example', appOwned: true, needsNaming: true });
    // the accounts.changed that announced the account already carried the flag (the renderer can resume from it)
    expect(changed.at(-1)!.find((a) => a.id === account.id)?.needsNaming).toBe(true);

    await restart();
    expect(saved().find((a) => a.id === account.id)?.needsNaming).toBe(true);
    expect(service.get(account.id)?.needsNaming).toBe(true);
  });

  it('accounts.update with an alias clears it (also when the alias stays the same); colour-only updates keep it', async () => {
    const a = await connectNew();
    await service.update(a.id, { color: '#5B8DEF' });
    expect(service.get(a.id)?.needsNaming).toBe(true);
    const renamed = await service.update(a.id, { alias: 'claude-client' });
    expect(renamed).toMatchObject({ alias: 'claude-client', monogram: 'CC' });
    expect(renamed.needsNaming).toBeUndefined();

    const b = await connectNew();
    expect(b.needsNaming).toBe(true);
    const same = await service.update(b.id, { alias: b.alias });
    expect(same.needsNaming).toBeUndefined();

    await restart();
    expect(service.list().every((x) => x.needsNaming === undefined)).toBe(true);
    expect(saved().some((x) => 'needsNaming' in x)).toBe(false);
  });

  it('confirmNaming keeps the alias, clears the flag, emits once and persists; unknown ids reject', async () => {
    const a = await connectNew();
    const before = changed.length;
    const confirmed = await service.confirmNaming(a.id);
    expect(confirmed).toMatchObject({ id: a.id, alias: a.alias });
    expect(confirmed.needsNaming).toBeUndefined();
    expect(changed.length).toBe(before + 1);
    expect(changed.at(-1)!.find((x) => x.id === a.id)?.needsNaming).toBeUndefined();
    await service.confirmNaming(a.id);   // already named: no second event
    expect(changed.length).toBe(before + 1);
    await expect(service.confirmNaming('acc-missing')).rejects.toThrow(/Unknown account/);

    await restart();
    expect(service.get(a.id)?.needsNaming).toBeUndefined();
    expect(service.get(a.id)?.alias).toBe(a.alias);
  });

  it('re-importing the profile with an alias from the scan answers it', async () => {
    const a = await connectNew();
    const scan = await service.scan();
    expect(scan.candidates.find((c) => c.key === a.configDir)?.alreadyImportedAccountId).toBe(a.id);
    const all = await service.importCandidates([{ key: a.configDir!, alias: 'claude-side' }]);
    expect(all.find((x) => x.id === a.id)).toMatchObject({ alias: 'claude-side' });
    expect(all.find((x) => x.id === a.id)?.needsNaming).toBeUndefined();
  });

  it('a relogin never marks an account unnamed', async () => {
    const a = await connectNew();
    await service.confirmNaming(a.id);
    const info = await service.beginLogin({ reloginAccountId: a.id });
    await waitForSuccess(info.attemptId);
    expect(service.get(a.id)?.needsNaming).toBeUndefined();
  });

  it('load keeps only a literal true from a hand-edited accounts.json', async () => {
    await service.dispose();
    const base = { alias: 'claude-2', configDir: h.path('.claude-2'), origins: [], appOwned: true, identity: {}, status: 'ready', flags: {} };
    writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({
      version: 1,
      accounts: [
        { ...base, id: 'acc-a', needsNaming: true },
        { ...base, id: 'acc-b', alias: 'claude-3', configDir: h.path('.claude-3'), needsNaming: 'yes' },
        { ...base, id: 'acc-c', alias: 'claude-4', configDir: h.path('.claude-4') },
      ],
    }));
    service = await makeService();
    expect(service.list().map((a) => [a.id, a.needsNaming])).toEqual([['acc-a', true], ['acc-b', undefined], ['acc-c', undefined]]);
  });
});
