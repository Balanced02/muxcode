// Adversarial naming (ARCHITECTURE §2b, TF 1.11): whatever the identity, alias name or taken list, proposeAlias returns a unique
// ALIAS_RE alias, and slugForDir never returns a slug colliding with an existing dir in any spelling. Seeded, deterministic.
import { describe, expect, it } from 'vitest';
import type { AccountIdentity } from '@shared/models';
import { ALIAS_RE } from '@shared/accounts';
import { proposeAlias, slugForDir } from '../../../../src/main/accounts/naming';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const PIECES = ['', 'claude', 'claude-', 'Claude_Work', 'acme', 'Acme Ltd', ' Inc.', "'s Organization", '日本', 'ß', '-', '--', '@', 'gmail.example', 'a'.repeat(40),
  'x.co.uk', '\u0000', '\n', 'claude-2', '2', 'ÅÄÖ', '😀', '/', '.claude-work', '~'];
const TYPES = [undefined, 'claude_max', 'claude_pro', 'claude_team', 'claude_enterprise', 'free', 'Claude Team', 'weird'];

describe('proposeAlias fuzz', () => {
  it('always ALIAS_RE and never taken', () => {
    const r = rng(42);
    const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
    const word = () => Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(PIECES)).join('');
    for (let i = 0; i < 3000; i++) {
      const identity: AccountIdentity = {};
      if (r() < 0.7) identity.email = `${word()}@${word()}`;
      if (r() < 0.7) identity.organizationName = word();
      const t = pick(TYPES);
      if (t) identity.organizationType = t;
      const taken = Array.from({ length: Math.floor(r() * 6) }, () => pick(['claude', 'claude-2', 'claude-3', 'claude-personal', 'claude-acme', 'claude-work', word()]));
      const configDir = r() < 0.2 ? null : `/Users/alex/${word()}`;
      const aliasName = r() < 0.3 ? word() : undefined;
      const alias = proposeAlias({ aliasName, configDir, identity }, taken);
      expect(alias, JSON.stringify({ aliasName, configDir, identity, taken })).toMatch(ALIAS_RE);
      expect(taken).not.toContain(alias);
    }
  });
});

describe('slugForDir fuzz', () => {
  it('the dir name never collides with an existing name, basename or path', () => {
    const r = rng(7);
    const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
    for (let i = 0; i < 2000; i++) {
      const alias = Array.from({ length: 1 + Math.floor(r() * 2) }, () => pick(PIECES)).join('');
      const existing = Array.from({ length: Math.floor(r() * 5) }, () => pick(['work', '.claude-work', '/Users/alex/.claude-work-2', 'account', '.claude-account.lock', 'acme', 'work-3']));
      const slug = slugForDir(alias, existing);
      expect(slug).toMatch(/^[a-z0-9][a-z0-9-]*$/);
      // (`.lock` leftovers are stripped by AccountService.createAccountDir before it calls slugForDir)
      const names = new Set(existing.flatMap((e) => {
        const base = e.split('/').pop()!;
        const m = /^\.claude-(.+)$/.exec(base);
        return m ? [base, m[1]] : [base];
      }));
      expect(names.has(slug), JSON.stringify({ alias, existing, slug })).toBe(false);
    }
  });
});
