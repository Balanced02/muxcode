// Adversarial scanSystem cases (TF 2): hostile rc files, a default profile without a global config (auth status must not run and
// nothing may be created), ~/.claude/ spelled with a trailing slash in an alias, duplicates that keep a more useful status.
// Temp HOME, fake CLI, fake keychain; placeholder identities only.
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { credentialsServiceName } from '../../../src/main/claude/keychain';
import { scanSystemWith, type ScanDeps } from '../../../src/main/accounts/scanner';
import { addProfile, FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempHome, readInvocationLog, writeRcFile, type TempHome } from '../../fixtures/home.mjs';

const USER = 'alex';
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

function keychain(services: string[]): KeychainProbe {
  return {
    itemExists: async (s, account) => account === USER && services.includes(s),
    listServices: async () => services.map((service) => ({ service, account: USER })),
  };
}

function deps(over: Partial<ScanDeps> = {}): ScanDeps {
  return {
    home: h.home, binary: { path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' },
    baseEnv: { ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile } }), USER }, keychain: keychain([]), user: USER,
    probeCwd: h.home, existingAccounts: [], ...over,
  };
}

/** Every path under root with its type and mtime (dirs included), minus the fake CLI log. */
function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (p === logFile) continue;
      out.push(`${p}:${e.isDirectory() ? 'd' : 'f'}:${statSync(p).mtimeMs}`);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(root);
  return out.sort();
}

describe('scanSystem adversarial', () => {
  it('a default profile dir without ~/.claude.json: listed, no auth status, nothing created', async () => {
    mkdirSync(h.path('.claude/projects/-Users-alex-Projects-harbor'), { recursive: true });
    writeFileSync(h.path('.claude/projects/-Users-alex-Projects-harbor/s1.jsonl'), '{}\n');
    const before = tree(h.home);
    const r = await scanSystemWith(deps({ keychain: keychain(['Claude Code-credentials']) }), { now: () => 1 });
    expect(tree(h.home)).toEqual(before);
    expect(readInvocationLog(logFile)).toEqual([]);
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ key: '<default>', exists: true, status: 'needs_signin', sessionCount: 1, flags: { keychainItem: true } });
    expect(r.candidates[0].authStatus).toBeUndefined();
  });

  it('hostile rc files (binary junk, unbalanced quotes, a directory named .zshrc, huge lines) do not break the scan', async () => {
    addProfile(h.home, 'work', { account: { email: 'work@example.com' } });
    mkdirSync(h.path('.zshrc'));                                           // EISDIR
    writeFileSync(h.path('.bashrc'), Buffer.from([0, 255, 254, 39, 34, 96, 40, 123, 10]));
    writeRcFile(h.home, '.zprofile', [`echo "${'x'.repeat(200_000)}`, "alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'"]);
    writeRcFile(h.home, '.profile', ["alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'"]);
    const r = await scanSystemWith(deps(), { now: () => 1 });
    const work = r.candidates.find((c) => c.key === h.path('.claude-work'))!;
    expect(work.origins).toEqual([{ kind: 'shellAlias', aliasName: 'claude-work', file: h.path('.profile'), line: 1 }]);
  });

  it('an alias to ~/.claude/ (trailing slash) or ~/.claude is never merged into the default profile', async () => {
    mkdirSync(h.path('.claude'), { recursive: true });
    writeFileSync(h.path('.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: '00000000-0000-4000-8000-000000000001', emailAddress: 'alex@example.com' } }));
    writeRcFile(h.home, '.zshrc', [
      "alias cs='CLAUDE_CONFIG_DIR=~/.claude/ claude'",
      'export CLAUDE_CONFIG_DIR=$HOME/.claude',
    ]);
    const r = await scanSystemWith(deps({ keychain: keychain(['Claude Code-credentials', credentialsServiceName(h.path('.claude'))]) }), { now: () => 1 });
    const def = r.candidates.find((c) => c.key === '<default>')!;
    expect(def.origins).toEqual([{ kind: 'default' }]);
    const home = r.candidates.find((c) => c.key === h.path('.claude'))!;
    expect(home.status).toBe('error');
    expect(home.origins).toEqual([{ kind: 'shellAlias', aliasName: 'cs', file: h.path('.zshrc'), line: 1 }, { kind: 'discoveredDir' }]);
    expect(home.authStatus).toBeUndefined();
    expect(r.orphanKeychainServices).toEqual([]);                          // the -<hash of ~/.claude> item belongs to that alias
    expect(readInvocationLog(logFile).map((l) => l.CLAUDE_CONFIG_DIR)).toEqual([null]);
  });

  it("a quoted '~/.claude' warns on the default profile instead of adding an unusable ~/.claude row", async () => {
    mkdirSync(h.path('.claude'), { recursive: true });
    writeRcFile(h.home, '.zshenv', ["export CLAUDE_CONFIG_DIR='~/.claude'"]);
    const r = await scanSystemWith(deps(), { now: () => 1 });
    expect(r.candidates.map((c) => c.key)).toEqual(['<default>']);
    expect(r.candidates[0].warnings.join('\n')).toMatch(/~\/\.zshenv:1 passes the literal path "~\/\.claude"/);
  });

  it('an NFD spelling of a dir is the same login (the CLI NFC-normalises): no spelling warning', async () => {
    const nfc = h.path('.claude-caf\u00e9');
    mkdirSync(nfc);
    writeFileSync(path.join(nfc, '.claude.json'), '{}');
    writeRcFile(h.home, '.zshrc', [`alias claude-cafe='CLAUDE_CONFIG_DIR=${h.path('.claude-cafe\u0301')} claude'`]);
    const r = await scanSystemWith(deps({ keychain: keychain([credentialsServiceName(nfc)]) }), { now: () => 1 });
    expect(r.candidates.map((c) => c.key)).toEqual([nfc]);
    expect(r.candidates[0].warnings.filter((w) => /spelling/.test(w))).toEqual([]);
    expect(r.candidates[0].flags.keychainItem).toBe(true);
  });

  it('a duplicate keeps plaintext / overridden status and still points at the original', async () => {
    const same = { email: 'work@acme.example', orgType: 'claude_team', orgName: 'Acme Ltd' };
    const a = addProfile(h.home, 'a', { account: same });
    addProfile(h.home, 'b', { account: same, plaintextCredentials: true });
    addProfile(h.home, 'c', { account: same });
    const r = await scanSystemWith(deps({ keychain: keychain([credentialsServiceName(a.dir), credentialsServiceName(h.path('.claude-c'))]) }), { now: () => 1 });
    const byKey = new Map(r.candidates.map((c) => [c.key, c]));
    expect(byKey.get(a.dir)!.status).toBe('ready');
    expect(byKey.get(h.path('.claude-b'))).toMatchObject({ status: 'plaintext_credentials', duplicateOfKey: a.dir });
    expect(byKey.get(h.path('.claude-c'))).toMatchObject({ status: 'duplicate', duplicateOfKey: a.dir });
    expect(r.candidates.map((c) => c.proposedAlias)).toEqual(['claude-acme', 'claude-2', 'claude-3']);
  });
});
