// Adversarial keychain checks (ARCHITECTURE §0 rule 1, §5.3, TF 1.3): odd `security dump-keychain` layouts, hash exactness and
// the exact argv shapes in the source. The real keychain is never touched.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { credentialsServiceName, parseDumpKeychain } from '../../../../src/main/claude/keychain';

describe('parseDumpKeychain: odd layouts', () => {
  it('odd spacing around the attribute name, type and value', () => {
    const dump = [
      'keychain: "/Users/alex/Library/Keychains/login.keychain-db"',
      'class: "genp"',
      'attributes:',
      '\t"acct" <blob> = "alex"',
      '"svce"<blob>=  "Claude Code-credentials-c381b4cb"   ',
    ].join('\n');
    expect(parseDumpKeychain(dump)).toEqual([{ service: 'Claude Code-credentials-c381b4cb', account: 'alex' }]);
  });

  it('a missing or <NULL> acct gives account ""', () => {
    const dump = [
      'keychain: "k"', 'class: "genp"', 'attributes:', '    "svce"<blob>="Claude Code-credentials"',
      'keychain: "k"', 'class: "genp"', 'attributes:', '    "acct"<blob>=<NULL>', '    "svce"<blob>="Claude Code-credentials-6dad957d"',
    ].join('\n');
    expect(parseDumpKeychain(dump)).toEqual([
      { service: 'Claude Code-credentials', account: '' },
      { service: 'Claude Code-credentials-6dad957d', account: '' },
    ]);
  });

  it('items without their own keychain: line do not merge attributes', () => {
    const dump = [
      'keychain: "k"',
      'class: "genp"', 'attributes:', '    "acct"<blob>="alex"', '    "svce"<blob>="Claude Code-credentials"',
      'class: "genp"', 'attributes:', '    "svce"<blob>="Claude Code-credentials-dbec7fc2"',                   // no acct of its own
      'class: "inet"', 'attributes:', '    "acct"<blob>="alex"', '    "svce"<blob>="Claude Code"',            // not genp
    ].join('\n');
    expect(parseDumpKeychain(dump)).toEqual([
      { service: 'Claude Code-credentials', account: 'alex' },
      { service: 'Claude Code-credentials-dbec7fc2', account: '' },
    ]);
  });

  it('non-ASCII account text: octal escapes and literal characters (including astral ones) decode intact', () => {
    const dump = [
      'keychain: "k"', 'class: "genp"', '    "acct"<blob>="caf\\303\\251-\u{1F9EA}-\\\\x"', '    "svce"<blob>="Claude Code-credentials"',
    ].join('\n');
    expect(parseDumpKeychain(dump)).toEqual([{ service: 'Claude Code-credentials', account: 'caf\u00e9-\u{1F9EA}-\\x' }]);
  });

  it('garbage, truncated output and a `data:` section never throw or invent items', () => {
    for (const text of ['\0\0\0', 'keychain:', 'class: "genp"\n    "svce"<blob>=', '    "svce"<blob>="Claude Code-credentials', 'data:\n"Claude Code-credentials"\n']) {
      expect(() => parseDumpKeychain(text)).not.toThrow();
      expect(parseDumpKeychain(text)).toEqual([]);
    }
  });

  it('service names only match with lowercase 8-hex suffixes (the CLI hash format)', () => {
    const dump = ['keychain: "k"', 'class: "genp"', '    "svce"<blob>="Claude Code-credentials-C381B4CB"'].join('\n');
    expect(parseDumpKeychain(dump)).toEqual([]);
    expect(credentialsServiceName('/Users/alex/.claude-work')).toMatch(/-[0-9a-f]{8}$/);
  });
});

describe('credentialsServiceName: exactness', () => {
  it('no realpath, no trimming, no ~ expansion, NFC only', () => {
    const names = ['/Users/alex/.claude-work', '/Users/alex/.claude-work/', '/Users/alex//.claude-work', ' /Users/alex/.claude-work', '~/.claude-work']
      .map(credentialsServiceName);
    expect(new Set(names).size).toBe(names.length);
    expect(credentialsServiceName('/Users/alex/.claude-cafe\u0301')).toBe(credentialsServiceName('/Users/alex/.claude-caf\u00e9'));
  });
});

describe('guard: systemKeychain argv shapes', () => {
  it('the source runs exactly two argv shapes and nothing else', () => {
    const src = readFileSync(path.resolve(__dirname, '../../../../src/main/claude/keychain.ts'), 'utf8');
    const execCalls = [...src.matchAll(/exec\(\[([^\]]*)\]/g)].map((m) => m[1].replace(/\s+/g, ' ').trim());
    expect(execCalls).toEqual(["'find-generic-password', '-a', account, '-s', service", "'dump-keychain'"]);
    expect(src.match(/execFile\(/g)).toHaveLength(1);
    expect(src).toMatch(/execFile\(SECURITY_BIN, args,/);
  });
});
