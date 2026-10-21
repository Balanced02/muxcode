// scanSystem end to end (TF 2, ARCHITECTURE §5.6, DESIGN §6.5) on a temp HOME with the fake CLI, a fake keychain, a GitService
// with a fake exec and RecentRepos over temp repos. Placeholder identities only.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account } from '@shared/models';
import { credentialsServiceName, type KeychainProbe } from '../../../src/main/claude/keychain';
import { cachedUsageSnapshot, deriveAccountStatus, scanSystem, scanSystemWith, type ScanDeps } from '../../../src/main/accounts/scanner';
import { GitService, type GitExec } from '../../../src/main/git/GitService';
import { RecentRepos } from '../../../src/main/repos/RecentRepos';
import {
  addProfile, aliasLine, FAKE_CLAUDE_BIN, fakeClaudeEnv, makeCachedUsage, makeTempHome, makeUsage, readInvocationLog, writeDefaultProfile, writeProfileDir,
  writeRcFile, writeTranscript, type TempHome,
} from '../../fixtures/home.mjs';

const USER = 'alex';
const NOW = Date.parse('2026-09-16T12:00:00Z');
const LEAK_BAIT = { CLAUDECODE: '1', ANTHROPIC_API_KEY: 'fake-not-a-key', CLAUDE_CODE_OAUTH_TOKEN: 'fake-not-a-token', AI_AGENT: 'claude' };

let h: TempHome;
let logFile: string;
const savedMuxHome = process.env.MUXCODE_HOME;

beforeEach(() => {
  h = makeTempHome();
  process.env.MUXCODE_HOME = h.home;
  logFile = h.path('fake-claude.log');
});
afterEach(() => {
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
  h.cleanup();
});

function fakeKeychain(items: { service: string; account?: string }[]): KeychainProbe & { checked: string[] } {
  const checked: string[] = [];
  return {
    checked,
    async itemExists(service, account) {
      checked.push(service);
      return items.some((i) => i.service === service && (i.account ?? USER) === account);
    },
    async listServices() {
      return items.map((i) => ({ service: i.service, account: i.account ?? USER }));
    },
  };
}

function fakeGit(): GitService {
  const exec: GitExec = async (args) => {
    const a = args.join(' ');
    if (a === '--version') return { code: 0, stdout: 'git version 2.50.1\n', stderr: '' };
    if (a === 'config --global --get user.name') return { code: 0, stdout: 'Alex\n', stderr: '' };
    if (a === 'config --global --get user.email') return { code: 0, stdout: 'alex@example.com\n', stderr: '' };
    if (args[0] === 'branch' && args[1] === '--list') return { code: 0, stdout: 'refs/heads/main\n', stderr: '' };
    if (a === 'branch --show-current') return { code: 0, stdout: 'main\n', stderr: '' };
    if (args[0] === 'log') return { code: 0, stdout: `Initial commit\0${Math.floor(NOW / 1000) - 3600}\n`, stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  return new GitService({ baseEnv: () => ({ HOME: h.home, PATH: '/usr/bin:/bin' }), exec });
}

function makeRepo(rel: string, mtimeMs: number): string {
  const dir = h.path(rel);
  mkdirSync(path.join(dir, '.git'), { recursive: true });
  writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const t = new Date(mtimeMs);
  utimesSync(path.join(dir, '.git', 'HEAD'), t, t);
  return dir;
}

/** Every file under home except the fake CLI's log: path -> size + sha256 + mtime. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (p === logFile) continue;
      if (e.isDirectory()) {
        out[`${p}/`] = 'dir';
        walk(p);
      } else if (e.isFile()) {
        const st = statSync(p);
        out[p] = `${st.size}:${st.mtimeMs}:${createHash('sha256').update(readFileSync(p)).digest('hex')}`;
      }
    }
  };
  walk(root);
  return out;
}

function deps(over: Partial<ScanDeps> = {}): ScanDeps {
  return {
    home: h.home, binary: { path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' },
    baseEnv: { ...LEAK_BAIT, ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile } }), USER },
    keychain: fakeKeychain([]), user: USER, probeCwd: h.home, existingAccounts: [], ...over,
  };
}

describe('scanSystem on a typical machine', () => {
  it('finds, reconciles, dedupes and labels every candidate without writing anything', async () => {
    const def = writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' } });
    const accountUuid = def.oauthAccount!.accountUuid;
    const gcDefault = JSON.parse(readFileSync(def.globalConfigPath, 'utf8'));
    gcDefault.cachedUsageUtilization = makeCachedUsage(accountUuid, makeUsage({ fiveHour: 12, sevenDay: 40, now: NOW }), NOW - 10 * 60_000);
    writeFileSync(def.globalConfigPath, JSON.stringify(gcDefault));
    writeTranscript(def.dir, { cwd: '/Users/alex/Projects/harbor', turns: [{ user: 'hi', assistant: 'hello' }], mtimeMs: NOW - 86_400_000 });
    writeTranscript(def.dir, { cwd: '/Users/alex/Projects/tempo', turns: [{ user: 'hi' }], mtimeMs: NOW - 3_600_000 });

    const work = addProfile(h.home, 'work', {
      account: { email: 'work@acme.example', orgType: 'claude_team', orgName: 'Acme Ltd' }, policyLimits: { restrictions: {} },
      globalConfig: { cachedUsageUtilization: makeCachedUsage('00000000-0000-4000-8000-00000000dead', makeUsage({ now: NOW }), NOW) },
    });
    addProfile(h.home, 'client', { account: false });
    addProfile(h.home, 'plain', { account: { email: 'alex.dev@gmail.example', orgType: 'claude_pro' }, plaintextCredentials: true });
    addProfile(h.home, 'api', { account: { email: 'ops@nimbus.example', orgType: 'claude_enterprise', orgName: 'Nimbus API Inc' }, settings: { apiKeyHelper: '/usr/local/bin/key' } });
    const extraDir = h.path('.config/claude-extra');
    mkdirSync(path.dirname(extraDir), { recursive: true });
    writeProfileDir(extraDir, { account: { email: 'work@acme.example', orgType: 'claude_team', orgName: 'Acme Ltd' } });
    mkdirSync(h.path('.claude-ignored'));                               // no global config
    mkdirSync(h.path('.claude-work.lock'));                             // legacy refresh lock dir
    writeFileSync(h.path('.claude-notadir'), '');

    writeRcFile(h.home, '.zshrc', ['# test rc', aliasLine('claude-work', '~/.claude-work'), "alias claude-home='CLAUDE_CONFIG_DIR=~/.claude command claude'  # oops"]);
    writeRcFile(h.home, '.bashrc', [aliasLine('claude-work', '~/.claude-work')]);
    writeRcFile(h.home, '.zprofile', ["export CLAUDE_CONFIG_DIR='~/.claude-client'"]);

    const repoHarbor = makeRepo('Projects/harbor', NOW - 1000);
    makeRepo('Projects/tempo', NOW - 5000);
    const git = fakeGit();
    const repos = new RecentRepos({ roots: () => [h.path('Projects'), h.path('Developer')], git, now: () => NOW });

    const keychain = fakeKeychain([
      { service: 'Claude Code-credentials' },
      { service: 'Claude Code' },
      { service: credentialsServiceName(work.dir) },
      { service: credentialsServiceName(extraDir) },
      { service: credentialsServiceName(h.path('.claude')) },
      { service: 'Claude Code-credentials-deadbeef' },
      { service: 'Claude Code-credentials-0badf00d', account: 'someone-else' },
      { service: 'com.example.other' },
    ]);

    const before = snapshot(h.home);
    const result = await scanSystemWith(deps({ keychain, gitInfo: () => git.info(), discoverRepos: () => repos.discover() }), { now: () => NOW });
    expect(snapshot(h.home)).toEqual(before);

    const byKey = new Map(result.candidates.map((c) => [c.key, c]));
    expect(result.candidates.map((c) => c.key)).toEqual([
      '<default>', work.dir, h.path('.claude'), h.path('.claude-api'), h.path('.claude-client'), h.path('.claude-plain'), extraDir,
    ]);

    const d = byKey.get('<default>')!;
    expect(d).toMatchObject({
      configDir: null, origins: [{ kind: 'default' }], exists: true, keychainService: 'Claude Code-credentials', proposedAlias: 'claude',
      planLabel: 'Max 20x', kind: 'personal', status: 'ready', sessionCount: 2, newestSessionAt: NOW - 3_600_000,
      flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
      identity: { email: 'alex@example.com', accountUuid, subscriptionType: 'max' },
      authStatus: { loggedIn: true, exitCode: 0 },
    });
    expect(d.cachedUsage).toMatchObject({ accountId: '<default>', source: 'cache', observedAt: NOW - 600_000 });
    expect(d.cachedUsage!.windows.map((w) => [w.key, w.usedPct])).toEqual([['five_hour', 12], ['seven_day', 40]]);
    expect(d.warnings).toEqual([]);

    const w = byKey.get(work.dir)!;
    expect(w.origins).toEqual([
      { kind: 'shellAlias', aliasName: 'claude-work', file: h.path('.zshrc'), line: 2 },
      { kind: 'shellAlias', aliasName: 'claude-work', file: h.path('.bashrc'), line: 1 },
    ]);
    expect(w).toMatchObject({ proposedAlias: 'claude-work', planLabel: 'Team · 5x seat', kind: 'organization', status: 'ready', exists: true,
      keychainService: credentialsServiceName(work.dir), flags: { policyLimits: true, keychainItem: true } });
    expect(w.cachedUsage).toBeUndefined();                              // cache belongs to another accountUuid
    expect(w.warnings).toContain('Organization policy limits present (policy-limits.json)');

    const homeAlias = byKey.get(h.path('.claude'))!;
    expect(homeAlias).toMatchObject({ status: 'error', proposedAlias: 'claude-home', origins: [{ kind: 'shellAlias', aliasName: 'claude-home', line: 3 }] });
    expect(homeAlias.authStatus).toBeUndefined();
    expect(homeAlias.warnings[0]).toMatch(/not the default profile/);

    expect(byKey.get(h.path('.claude-client'))).toMatchObject({ status: 'needs_signin', proposedAlias: 'claude-client', origins: [{ kind: 'discoveredDir' }] });
    expect(byKey.get(h.path('.claude-client'))!.warnings.join('\n')).toMatch(/~\/\.zprofile:1 passes the literal path "~\/\.claude-client"/);

    expect(byKey.get(h.path('.claude-plain'))).toMatchObject({ status: 'plaintext_credentials', proposedAlias: 'claude-personal', kind: 'personal' });
    expect(byKey.get(h.path('.claude-api'))).toMatchObject({ status: 'subscription_overridden', proposedAlias: 'claude-nimbus-api', planLabel: 'Enterprise' });

    const extra = byKey.get(extraDir)!;
    expect(extra).toMatchObject({ status: 'duplicate', duplicateOfKey: work.dir, proposedAlias: 'claude-acme' });
    expect(extra.warnings[0]).toBe('Same Claude account as claude-work');

    expect(result.orphanKeychainServices).toEqual(['Claude Code-credentials-deadbeef']);
    expect(result.git).toEqual({ installed: true, version: '2.50.1', userName: 'Alex', userEmail: 'alex@example.com' });
    expect(result.recentRepos.map((r) => [r.name, r.branch, r.lastCommitSubject])).toEqual([['harbor', 'main', 'Initial commit'], ['tempo', 'main', 'Initial commit']]);
    expect(result.recentRepos[0].path).toBe(repoHarbor);
    expect(result.reposRoot).toBe(h.path('Projects'));
    expect(result.scannedAt).toBe(NOW);
    expect(result.binary.path).toBe(FAKE_CLAUDE_BIN);

    // auth status ran once per runnable profile with a global config, with a clean env and the exact CLAUDE_CONFIG_DIR
    const log = readInvocationLog(logFile);
    expect(log.every((l) => l.argv.join(' ') === 'auth status')).toBe(true);
    expect(log.map((l) => l.CLAUDE_CONFIG_DIR).sort()).toEqual([null, work.dir, h.path('.claude-api'), h.path('.claude-client'), h.path('.claude-plain'), extraDir].sort());
    expect(log.flatMap((l) => l.leakedKeys)).toEqual([]);

    // a second scan with work already imported keeps its alias and id; the duplicate is still flagged
    const existing = { id: 'acc-work', alias: 'claude-w', configDir: work.dir } as Account;
    const again = await scanSystemWith(deps({ keychain, existingAccounts: [existing] }), { now: () => NOW });
    const w2 = again.candidates.find((c) => c.key === work.dir)!;
    expect(w2).toMatchObject({ alreadyImportedAccountId: 'acc-work', proposedAlias: 'claude-w' });
    expect(again.candidates.find((c) => c.key === '<default>')!.cachedUsage?.accountId).toBe('<default>');
    expect(again.git).toEqual({ installed: false });
    expect(again.recentRepos).toEqual([]);
    expect(again.reposRoot).toBeUndefined();
  });
});

describe('scanSystem edge cases', () => {
  it('spelling variants: trailing slash, symlinks, missing dirs, env and launchctl sources', async () => {
    const work = addProfile(h.home, 'work', { account: { email: 'work@example.com' } });
    symlinkSync(work.dir, h.path('.claude-link'));
    writeRcFile(h.home, '.zshrc', [
      "alias cw='CLAUDE_CONFIG_DIR=~/.claude-work/ command claude'",
      "alias claude-new='CLAUDE_CONFIG_DIR=$HOME/.claude-new claude'",
      "alias claude-link='CLAUDE_CONFIG_DIR=~/.claude-link claude'",
    ]);
    const keychain = fakeKeychain([
      { service: credentialsServiceName(`${work.dir}/`) },               // the alias really logs in under the trailing-slash spelling
      { service: credentialsServiceName(h.path('.claude-launchd')) },
    ]);
    addProfile(h.home, 'launchd', { account: { email: 'launchd@example.com' } });
    const result = await scanSystemWith(deps({ keychain, baseEnv: { ...deps().baseEnv, CLAUDE_CONFIG_DIR: h.path('.claude-envonly') } }), {
      now: () => NOW, launchctlGetenv: async () => h.path('.claude-launchd'),
    });
    const byKey = new Map(result.candidates.map((c) => [c.key, c]));
    expect(result.candidates.map((c) => c.key)).toEqual([work.dir, h.path('.claude-new'), h.path('.claude-link'), h.path('.claude-envonly'), h.path('.claude-launchd')]);
    const w = byKey.get(work.dir)!;
    expect(w.origins).toEqual([{ kind: 'shellAlias', aliasName: 'cw', file: h.path('.zshrc'), line: 1 }]);
    expect(w.flags.keychainItem).toBe(false);
    expect(w.warnings.join('\n')).toMatch(/passes ".*\.claude-work\/", a different spelling/);
    expect(w.warnings.join('\n')).toMatch(/The Keychain login belongs to the spelling ".*\.claude-work\/"/);
    expect(result.orphanKeychainServices).toEqual([]);                    // the slash spelling is known, so not orphaned

    expect(byKey.get(h.path('.claude-new'))).toMatchObject({ exists: false, status: 'needs_signin', proposedAlias: 'claude-new', sessionCount: 0 });
    expect(byKey.get(h.path('.claude-link'))!.warnings.join('\n')).toMatch(/resolves to ~\/\.claude-work/);
    expect(byKey.get(h.path('.claude-envonly'))).toMatchObject({ exists: false, origins: [{ kind: 'discoveredDir' }] });
    expect(byKey.get(h.path('.claude-launchd'))).toMatchObject({ exists: true, status: 'ready', flags: { keychainItem: true } });
  });

  it('launchctl is skipped for a temp home by default; no default profile makes the plain item an orphan; keychain errors are tolerated', async () => {
    const keychain: KeychainProbe = {
      itemExists: async () => { throw new Error('security failed'); },
      listServices: async () => [{ service: 'Claude Code-credentials', account: USER }],
    };
    const result = await scanSystem(deps({ keychain, gitInfo: async () => { throw new Error('no git'); }, discoverRepos: async () => { throw new Error('x'); } }));
    expect(result.candidates).toEqual([]);
    expect(result.orphanKeychainServices).toEqual(['Claude Code-credentials']);
    expect(result.git).toEqual({ installed: false });
    expect(result.recentRepos).toEqual([]);
    const broken = await scanSystem(deps({ keychain: { itemExists: async () => false, listServices: async () => { throw new Error('dump failed'); } } }));
    expect(broken.orphanKeychainServices).toEqual([]);
  });

  it('a Grok account accounts for no keychain item: its null is ~/.grok, not the default profile, and its dir has no item (TF 10.3)', async () => {
    const grokDir = h.path('.grok-team');
    const keychain = fakeKeychain([{ service: 'Claude Code-credentials' }, { service: credentialsServiceName(grokDir) }]);
    const grok = [
      { id: 'grok-1', alias: 'grok', configDir: null, provider: 'grok' },
      { id: 'grok-2', alias: 'grok-team', configDir: grokDir, provider: 'grok' },
    ] as Account[];
    const result = await scanSystemWith(deps({ keychain, existingAccounts: grok }), { now: () => NOW });
    expect(result.candidates).toEqual([]);   // no ~/.claude, so nothing else knows the plain item either
    expect(result.orphanKeychainServices).toEqual(['Claude Code-credentials', credentialsServiceName(grokDir)].sort());
    // The same homes as Claude accounts are what the two items belong to.
    const claude = grok.map(({ provider: _p, ...a }) => a as Account);
    const again = await scanSystemWith(deps({ keychain, existingAccounts: claude }), { now: () => NOW });
    expect(again.orphanKeychainServices).toEqual([]);
  });

  it('a failing auth status (missing binary) falls back to files; an injected runner is used when given', async () => {
    writeDefaultProfile(h.home, { account: { email: 'alex@example.com' } });
    const keychain = fakeKeychain([{ service: 'Claude Code-credentials' }]);
    const r1 = await scanSystem(deps({ keychain, binary: { path: '', version: null, source: 'bundled' } }));
    expect(r1.candidates[0]).toMatchObject({ status: 'ready' });
    expect(r1.candidates[0].warnings.join('\n')).toMatch(/auth status failed/);
    const calls: (string | null)[] = [];
    const r2 = await scanSystem(deps({ keychain: fakeKeychain([]), runAuthStatus: async (o) => { calls.push(o.configDir); return { loggedIn: false, exitCode: 1 }; } }));
    expect(calls).toEqual([null]);
    expect(r2.candidates[0].status).toBe('needs_signin');
  });

  it('deriveAccountStatus precedence and cachedUsageSnapshot guard', () => {
    const flags = { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true };
    const ok = { loggedIn: true, exitCode: 0, authMethod: 'claude.ai' };
    expect(deriveAccountStatus({ invalidReason: 'bad', exists: true, hasOauthAccount: true, flags, authStatus: ok }).status).toBe('error');
    expect(deriveAccountStatus({ exists: false, hasOauthAccount: true, flags, authStatus: ok }).status).toBe('needs_signin');
    expect(deriveAccountStatus({ exists: true, hasOauthAccount: true, flags, authStatus: { loggedIn: false, exitCode: 1 } }).status).toBe('needs_signin');
    expect(deriveAccountStatus({ exists: true, hasOauthAccount: true, flags, authStatus: { ...ok, apiKeySource: 'ANTHROPIC_API_KEY' } }).status).toBe('subscription_overridden');
    expect(deriveAccountStatus({ exists: true, hasOauthAccount: true, flags: { ...flags, keychainItem: false, plaintextCredentials: true }, authStatus: ok }).status).toBe('plaintext_credentials');
    expect(deriveAccountStatus({ exists: true, hasOauthAccount: true, flags: { ...flags, plaintextCredentials: true }, authStatus: ok }).status).toBe('ready');
    expect(deriveAccountStatus({ exists: true, hasOauthAccount: true, flags: { ...flags, keychainItem: false }, authStatus: { loggedIn: false, exitCode: -1, error: 'x' } }).status).toBe('needs_signin');
    expect(cachedUsageSnapshot({ path: '', exists: true, mcpServerNames: [], oauthAccount: { accountUuid: 'a' }, cachedUsageUtilization: { fetchedAtMs: 1, accountUuid: 'b', utilization: {} } }, 'x')).toBeUndefined();
    expect(cachedUsageSnapshot({ path: '', exists: true, mcpServerNames: [], oauthAccount: { accountUuid: 'a' },
      cachedUsageUtilization: { fetchedAtMs: 1, accountUuid: 'a', utilization: { extra_usage: { is_enabled: true } } } }, 'x')).toEqual({ accountId: 'x', windows: [], observedAt: 1, source: 'cache', extraUsageEnabled: true });
  });
});
