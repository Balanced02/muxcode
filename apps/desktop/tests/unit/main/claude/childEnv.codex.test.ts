// buildChildEnv's Codex branch and assertValidCodexHome. OPENAI_API_KEY and every CODEX_* key leave a Codex child only; CODEX_HOME leaves every
// child. Grok's compat cells and CLAUDE_CONFIG_DIR are never set. CODEX_HOME is only a non-default home.
import { describe, expect, it } from 'vitest';
import { assertValidCodexHome, buildChildEnv } from '../../../../src/main/env/childEnv';
import { buildTerminalEnv } from '../../../../src/main/terminal/TerminalManager';

const HOME = '/Users/alex';

function shell(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    HOME, USER: 'alex', PATH: '/opt/homebrew/bin:/usr/bin:/bin',
    OPENAI_API_KEY: 'bait-not-a-key', CODEX_API_KEY: 'bait-not-a-key', CODEX_HOME: '/tmp/bait', CODEX_SANDBOX: 'bait',
    CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other', GROK_HOME: '/Users/alex/.grok-other', COPILOT_HOME: '/Users/alex/.copilot-other',
    ...extra,
  };
}

describe('a Codex child', () => {
  it('drops OPENAI_API_KEY and every CODEX_ key from the parent and sets no other home', () => {
    const env = buildChildEnv(shell(), { configDir: null, provider: 'codex' }, { home: HOME });
    for (const key of ['CODEX_HOME', 'CODEX_API_KEY', 'CODEX_SANDBOX', 'OPENAI_API_KEY', 'CLAUDE_CONFIG_DIR', 'GROK_HOME', 'COPILOT_HOME']) {
      expect(env[key], key).toBeUndefined();
    }
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(env.GROK_DISABLE_AUTOUPDATER).toBeUndefined();
  });

  it('sets CODEX_HOME byte for byte for a non-default home, after the check, for a login child too', () => {
    const work = buildChildEnv(shell(), { configDir: '/Users/alex/.codex-work', provider: 'codex' }, { home: HOME, forLogin: true });
    expect(work.CODEX_HOME).toBe('/Users/alex/.codex-work');
    expect(work.OPENAI_API_KEY).toBeUndefined();
    expect(() => buildChildEnv(shell(), { configDir: '/Users/alex/.codex', provider: 'codex' }, { home: HOME })).toThrow(/configDir null/);
  });

  it('refuses CODEX_HOME through extra', () => {
    expect(() => buildChildEnv(shell(), { configDir: null, provider: 'codex' }, { home: HOME, extra: { CODEX_HOME: '/tmp/x' } })).toThrow(/account\.configDir/);
  });
});

describe('every other child', () => {
  it('still loses CODEX_HOME and keeps OPENAI_API_KEY and the other CODEX_ keys', () => {
    for (const account of [{ configDir: null }, { configDir: null, provider: 'grok' as const }, { configDir: null, provider: 'copilot' as const }]) {
      const env = buildChildEnv(shell(), account, { home: HOME });
      expect(env.CODEX_HOME).toBeUndefined();
      expect(env.OPENAI_API_KEY).toBe('bait-not-a-key');
      expect(env.CODEX_API_KEY).toBe('bait-not-a-key');
    }
  });
});

describe('a Codex shell tab', () => {
  it('exports the account\'s CODEX_HOME, none for the default home, and refuses a bad one', () => {
    const base = shell();
    const work = buildTerminalEnv(base, { configDir: '/Users/alex/.codex-work', provider: 'codex' }, 'c1');
    expect(work.CODEX_HOME).toBe('/Users/alex/.codex-work');
    expect(work.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(buildTerminalEnv(base, { configDir: null, provider: 'codex' }, 'c1').CODEX_HOME).toBeUndefined();
    expect(() => buildTerminalEnv(base, { configDir: '/Users/alex/.codex', provider: 'codex' }, 'c1')).toThrow(/configDir null/);
  });
});

describe('assertValidCodexHome', () => {
  it('accepts an absolute home of its own', () => {
    expect(() => assertValidCodexHome('/Users/alex/.codex-work', HOME)).not.toThrow();
    expect(() => assertValidCodexHome('/Volumes/Work/codex', HOME)).not.toThrow();
  });

  it('refuses every bad spelling', () => {
    expect(() => assertValidCodexHome('', HOME)).toThrow(/must not be empty/);
    expect(() => assertValidCodexHome('relative/codex', HOME)).toThrow(/absolute/);
    expect(() => assertValidCodexHome('~/.codex-work', HOME)).toThrow(/contains '~'/);
    expect(() => assertValidCodexHome('/Users/alex/.codex-work/', HOME)).toThrow(/must not end with/);
    expect(() => assertValidCodexHome('/Users/alex/.codex\0x', HOME)).toThrow(/NUL/);
  });

  it('refuses the default home, HOME, and the other providers\' homes', () => {
    expect(() => assertValidCodexHome('/Users/alex/.codex', HOME)).toThrow(/configDir null/);
    expect(() => assertValidCodexHome('/Users/alex//.CODEX', HOME)).toThrow(/configDir null/);
    expect(() => assertValidCodexHome(HOME, HOME)).toThrow(/HOME itself/);
    expect(() => assertValidCodexHome('/Users/alex/.claude', HOME)).toThrow(/\.claude/);
    expect(() => assertValidCodexHome('/Users/alex/.claude/work', HOME)).toThrow(/\.claude/);
    expect(() => assertValidCodexHome('/Users/alex/.grok', HOME)).toThrow(/Grok home/);
    expect(() => assertValidCodexHome('/Users/alex/.grok/work', HOME)).toThrow(/Grok home/);
    expect(() => assertValidCodexHome('/Users/alex/.grok-work', HOME)).toThrow(/Grok home/);
    expect(() => assertValidCodexHome('/Users/alex/.copilot', HOME)).toThrow(/Copilot home/);
    expect(() => assertValidCodexHome('/Users/alex/.copilot/work', HOME)).toThrow(/Copilot home/);
    expect(() => assertValidCodexHome('/Users/alex/.copilot-work', HOME)).toThrow(/Copilot home/);
  });
});
