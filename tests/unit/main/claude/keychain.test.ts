// Keychain helpers (ARCHITECTURE §0 rule 1, §5.3, TF 1.3). The real keychain is never touched: `security` is injected.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLAUDE_SERVICE_RE, createSystemKeychain, credentialsServiceName, parseDumpKeychain, type SecurityExec,
} from '../../../../src/main/claude/keychain';

const SOURCE = path.resolve(__dirname, '../../../../src/main/claude/keychain.ts');

describe('credentialsServiceName (TF 1.3 vectors, placeholder paths)', () => {
  it.each([
    [null, 'Claude Code-credentials'],
    ['', 'Claude Code-credentials'],
    ['/Users/alex/.claude-work', 'Claude Code-credentials-c381b4cb'],
    ['/Users/alex/.claude-work/', 'Claude Code-credentials-6dad957d'],
    ['~/.claude-work', 'Claude Code-credentials-250d1b22'],
    ['/Users/alex/.claude', 'Claude Code-credentials-dbec7fc2'],
  ] as [string | null, string][])('%j -> %s', (dir, expected) => {
    expect(credentialsServiceName(dir)).toBe(expected);
  });

  it('hashes the NFC form (NFD input gives the same service)', () => {
    const nfc = '/Users/alex/.claude-café';
    const nfd = '/Users/alex/.claude-café';
    expect(nfc).not.toBe(nfd);
    expect(credentialsServiceName(nfd)).toBe(credentialsServiceName(nfc));
    expect(credentialsServiceName(nfc)).toMatch(CLAUDE_SERVICE_RE);
  });
});

describe('parseDumpKeychain', () => {
  const dump = [
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: "genp"',
    'attributes:',
    '    0x00000007 <blob>="Claude Code-credentials"',
    '    "acct"<blob>="alex"',
    '    "cdat"<timedate>=0x32303236303730393132303030305A00  "20260709120000Z\\000"',
    '    "svce"<blob>="Claude Code-credentials"',
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: "genp"',
    'attributes:',
    '    "acct"<blob>="alex"',
    '    "desc"<blob>=<NULL>',
    '    "svce"<blob>="Claude Code-credentials-c381b4cb"',
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: "genp"',
    'attributes:',
    '    "acct"<blob>=0x616C6578  "alex"',
    `    "svce"<blob>=0x${Buffer.from('Claude Code-6dad957d').toString('hex').toUpperCase()}  "Claude Code-6dad957d"`,
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: "genp"',
    'attributes:',
    '    "acct"<blob>="alex"',
    '    "svce"<blob>="Claude Code-device-keys"',
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: "genp"',
    'attributes:',
    '    "acct"<blob>="alex"',
    '    "svce"<blob>="Claude Code-credentials-XYZ"',
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: "inet"',
    'attributes:',
    '    "acct"<blob>="alex"',
    '    "srvr"<blob>="example.com"',
    '    "svce"<blob>="Claude Code-credentials"',
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: 0x0000000F ',
    'attributes:',
    '    0x00000001 <uint32>=0x0000000F ',
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: "genp"',
    'attributes:',
    '    "acct"<blob>="caf\\303\\251 \\"q\\""',
    '    "svce"<blob>="Claude Code-credentials-dbec7fc2"',
    'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
    'version: 512',
    'class: "genp"',
    'attributes:',
    '    "acct"<blob>="alex"',
    '    "svce"<blob>="Claude Code-credentials"',   // duplicate (e.g. the same keychain listed twice)
    '',
  ].join('\n');

  it('keeps genp Claude Code items with their account, in order, deduped', () => {
    expect(parseDumpKeychain(dump)).toEqual([
      { service: 'Claude Code-credentials', account: 'alex' },
      { service: 'Claude Code-credentials-c381b4cb', account: 'alex' },
      { service: 'Claude Code-6dad957d', account: 'alex' },
      { service: 'Claude Code-credentials-dbec7fc2', account: 'café "q"' },
    ]);
  });

  it('handles CRLF and empty output', () => {
    expect(parseDumpKeychain(dump.replace(/\n/g, '\r\n'))).toHaveLength(4);
    expect(parseDumpKeychain('')).toEqual([]);
  });

  it('service regex', () => {
    for (const ok of ['Claude Code', 'Claude Code-credentials', 'Claude Code-credentials-0123abcd', 'Claude Code-0123abcd']) expect(ok).toMatch(CLAUDE_SERVICE_RE);
    for (const bad of ['Claude Code-device-keys', 'Claude Code-doctor-probe', 'Claude Code-credentials-0123ABCD', 'Claude Code-credentials-0123abc', 'xClaude Code']) {
      expect(bad).not.toMatch(CLAUDE_SERVICE_RE);
    }
  });
});

describe('systemKeychain (injected security)', () => {
  function recorder(results: { code: number | null; stdout?: string }[] | Error): { exec: SecurityExec; calls: { args: string[]; timeoutMs: number }[] } {
    const calls: { args: string[]; timeoutMs: number }[] = [];
    let i = 0;
    const exec: SecurityExec = async (args, o) => {
      calls.push({ args, timeoutMs: o.timeoutMs });
      if (results instanceof Error) throw results;
      const r = results[Math.min(i++, results.length - 1)];
      return { code: r.code, stdout: r.stdout ?? '' };
    };
    return { exec, calls };
  }

  it('itemExists: exit 0 true, 44 false, anything else false (never throws)', async () => {
    const { exec, calls } = recorder([{ code: 0, stdout: 'attributes…' }, { code: 44 }, { code: 51 }, { code: null }]);
    const kc = createSystemKeychain(exec);
    expect(await kc.itemExists('Claude Code-credentials-c381b4cb', 'alex')).toBe(true);
    expect(await kc.itemExists('Claude Code-credentials', 'alex')).toBe(false);
    expect(await kc.itemExists('Claude Code-credentials', 'alex')).toBe(false);
    expect(await kc.itemExists('Claude Code-credentials', 'alex')).toBe(false);
    expect(calls[0].args).toEqual(['find-generic-password', '-a', 'alex', '-s', 'Claude Code-credentials-c381b4cb']);
    for (const c of calls) expect(c.timeoutMs).toBeGreaterThan(0);
    expect(await createSystemKeychain(recorder(new Error('boom')).exec).itemExists('x', 'y')).toBe(false);
  });

  it('listServices: plain dump-keychain, parsed; failures -> []', async () => {
    const out = '    "acct"<blob>="alex"\n    "svce"<blob>="Claude Code-credentials"\n';
    const { exec, calls } = recorder([{ code: 0, stdout: `keychain: "k"\nclass: "genp"\nattributes:\n${out}` }]);
    expect(await createSystemKeychain(exec).listServices()).toEqual([{ service: 'Claude Code-credentials', account: 'alex' }]);
    expect(calls[0].args).toEqual(['dump-keychain']);
    expect(await createSystemKeychain(recorder(new Error('boom')).exec).listServices()).toEqual([]);
    expect(await createSystemKeychain(recorder([{ code: 1 }]).exec).listServices()).toEqual([]);
  });

  it('never passes a secret-revealing flag (runtime)', async () => {
    const { exec, calls } = recorder([{ code: 0 }]);
    const kc = createSystemKeychain(exec);
    await kc.itemExists('-w', '-g');       // hostile values are positional, not flags
    await kc.listServices();
    for (const c of calls) {
      const flags = c.args.filter((a, idx) => !(idx > 0 && ['-a', '-s'].includes(c.args[idx - 1])));
      for (const bad of ['-w', '-g', '-d']) expect(flags).not.toContain(bad);
    }
  });
});

describe('guard: keychain.ts source is attribute-only (ARCHITECTURE §0 rule 1)', () => {
  const src = readFileSync(SOURCE, 'utf8');

  it("contains no '-w', '-g' or '-d' string literal", () => {
    for (const flag of ['-w', '-g', '-d']) {
      expect(src, `${flag} literal in keychain.ts`).not.toMatch(new RegExp(`['"\`]${flag}['"\`]`));
      expect(src).not.toMatch(new RegExp(`['"\`][^'"\`\\n]*\\s${flag}(\\s|['"\`])`));   // e.g. 'dump-keychain -d'
    }
  });

  it('only runs /usr/bin/security with find-generic-password and dump-keychain', () => {
    expect(src).toMatch(/SECURITY_BIN = '\/usr\/bin\/security'/);
    const subcommands = [...src.matchAll(/\['([a-z-]+-(?:password|keychain))'/g)].map((m) => m[1]).sort();
    expect(subcommands).toEqual(['dump-keychain', 'find-generic-password']);
    expect(src).not.toMatch(/add-generic-password|delete-generic-password|find-internet-password|security -i|execSync|spawnSync|shell:\s*true/);
  });
});
