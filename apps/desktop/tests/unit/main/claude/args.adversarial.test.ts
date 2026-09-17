// Adversarial argv checks (ARCHITECTURE §0 rule 5, §5.3, TF 3.4, TF 4.8, TF 5.2): every combination of options keeps the hard rules.
import { describe, expect, it } from 'vitest';
import type { PermissionMode } from '@shared/models';
import { oneShotArgs, probeArgs, sessionArgs, terminalArgs } from '../../../../src/main/claude/args';

const MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
const SYSTEM_PROMPT = /system[-_]?prompt/i;

/** All 2^n subsets of optional fields, with values that look like flags or JSON to catch accidental splitting/quoting. */
function* sessionCombos() {
  const optional = {
    model: 'claude-sonnet-4-5', resume: '/Users/alex/.claude-work/projects/-Users-alex-Projects-harbor/aaaa.jsonl', forkSession: true,
    sessionId: '11111111-2222-4333-8444-555555555555', includePartialMessages: true, settings: { systemPrompt: 'not a flag', a: [1] },
    addDirs: ['/Users/alex/dir with spaces', '/Users/alex/--add-dir'],
  };
  const keys = Object.keys(optional) as (keyof typeof optional)[];
  for (let mask = 0; mask < 1 << keys.length; mask++) {
    const o: Record<string, unknown> = {};
    keys.forEach((k, i) => { if (mask & (1 << i)) o[k] = optional[k]; });
    for (const permissionMode of MODES) yield { ...o, permissionMode } as Parameters<typeof sessionArgs>[0];
  }
}

describe('sessionArgs over every option combination', () => {
  it('exactly one --permission-mode with the requested mode, no system prompt flag, TF 3.4 guard, values kept whole', () => {
    let built = 0;
    for (const o of sessionCombos()) {
      if (o.sessionId !== undefined && o.resume !== undefined && !o.forkSession) {
        expect(() => sessionArgs(o)).toThrow(/forkSession/);
        continue;
      }
      const a = sessionArgs(o);
      built++;
      expect(a.filter((x) => x === '--permission-mode')).toHaveLength(1);
      expect(a[a.indexOf('--permission-mode') + 1]).toBe(o.permissionMode);
      expect(a.filter((x) => x.startsWith('--')).some((f) => SYSTEM_PROMPT.test(f))).toBe(false);
      expect(a.slice(0, 7)).toEqual(['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio']);
      if (o.settings) expect(JSON.parse(a[a.indexOf('--settings') + 1])).toEqual(o.settings);
      if (o.addDirs) expect(a.filter((_, i) => a[i - 1] === '--add-dir')).toEqual(o.addDirs);
      if (o.resume) expect(a[a.indexOf('--resume') + 1]).toBe(o.resume);
      expect(a.every((x) => typeof x === 'string')).toBe(true);
    }
    expect(built).toBeGreaterThan(400);
  });
});

describe('other builders', () => {
  it('terminalArgs always ends with the autoContinueAtUsageLimit:false settings, whatever is passed', () => {
    for (const permissionMode of [undefined, ...MODES]) {
      for (const o of [{}, { resume: 'aaaa' }, { resume: 'aaaa', forkSession: true, sessionId: 'bbbb' }, { sessionId: 'cccc', model: 'haiku' }]) {
        const a = terminalArgs({ ...o, permissionMode });
        expect(a.slice(-2)).toEqual(['--settings', '{"autoContinueAtUsageLimit":false}']);
        expect(a.filter((x) => x === '--settings')).toHaveLength(1);
        expect(a.join(' ')).not.toMatch(SYSTEM_PROMPT);
        if (permissionMode) expect(a[a.indexOf('--permission-mode') + 1]).toBe(permissionMode);
      }
    }
  });

  it('probeArgs and oneShotArgs return fresh arrays (callers may mutate them)', () => {
    const p = probeArgs();
    p.push('--mutated');
    expect(probeArgs()).not.toContain('--mutated');
    const expected = [...oneShotArgs({ model: 'haiku' })];
    const s = oneShotArgs({ model: 'haiku' });
    s.length = 0;
    expect(oneShotArgs({ model: 'haiku' })).toEqual(expected);
    expect(oneShotArgs({ model: 'haiku' }).join(' ')).not.toMatch(SYSTEM_PROMPT);
  });
});
