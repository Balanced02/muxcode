// buildChildEnv's Copilot branch and assertValidCopilotHome. GitHub tokens stay unless the caller asks to drop them.
// Grok's compat cells and CLAUDE_CONFIG_DIR are never set. COPILOT_HOME is only a non-default home.
import { describe, expect, it } from 'vitest';
import { assertValidCopilotHome, buildChildEnv } from '../../../../src/main/env/childEnv';

const HOME = '/Users/alex';

function shell(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    HOME, USER: 'alex', PATH: '/opt/homebrew/bin:/usr/bin:/bin',
    GH_TOKEN: 'bait-not-a-token', GITHUB_TOKEN: 'bait-not-a-token',
    CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other', GROK_HOME: '/Users/alex/.grok-other',
    COPILOT_HOME: '/tmp/bait', COPILOT_GITHUB_TOKEN: 'bait-not-a-token',
    GROK_DISABLE_AUTOUPDATER: '0', ...extra,
  };
}

describe('a Copilot child', () => {
  it('drops every COPILOT_ key from the parent, sets no Claude or Grok home, and keeps GitHub tokens unless asked', () => {
    const env = buildChildEnv(shell(), { configDir: null, provider: 'copilot' }, { home: HOME });
    expect(env.COPILOT_HOME).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(env.GROK_HOME).toBeUndefined();
    expect(env.COPILOT_GITHUB_TOKEN).toBeUndefined();
    expect(env.GH_TOKEN).toBe('bait-not-a-token');
    expect(env.GITHUB_TOKEN).toBe('bait-not-a-token');
    expect(env.GROK_DISABLE_AUTOUPDATER).toBeUndefined();
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();

    const dropped = buildChildEnv(shell(), { configDir: null, provider: 'copilot' }, { home: HOME, dropGithubTokens: true });
    expect(dropped.GH_TOKEN).toBeUndefined();
    expect(dropped.GITHUB_TOKEN).toBeUndefined();

    const work = buildChildEnv(shell(), { configDir: '/Users/alex/.copilot-work', provider: 'copilot' }, { home: HOME, dropGithubTokens: true });
    expect(work.COPILOT_HOME).toBe('/Users/alex/.copilot-work');
    expect(work.GH_TOKEN).toBeUndefined();
  });

  it('a login child is the same recipe without the token drop', () => {
    const env = buildChildEnv(shell(), { configDir: '/Users/alex/.copilot-work', provider: 'copilot' }, { home: HOME, forLogin: true });
    expect(env.GH_TOKEN).toBe('bait-not-a-token');
    expect(env.COPILOT_HOME).toBe('/Users/alex/.copilot-work');
  });
});

describe('assertValidCopilotHome', () => {
  it('accepts an absolute home of its own and refuses the default, HOME, a Claude home and a Grok home', () => {
    expect(() => assertValidCopilotHome('/Users/alex/.copilot-work', HOME)).not.toThrow();
    expect(() => assertValidCopilotHome('/Users/alex/.copilot', HOME)).toThrow(/configDir null/);
    expect(() => assertValidCopilotHome(HOME, HOME)).toThrow(/HOME itself/);
    expect(() => assertValidCopilotHome('/Users/alex/.claude', HOME)).toThrow(/\.claude/);
    expect(() => assertValidCopilotHome('/Users/alex/.claude/work', HOME)).toThrow(/\.claude/);
    expect(() => assertValidCopilotHome('/Users/alex/.grok', HOME)).toThrow(/Grok home/);
    expect(() => assertValidCopilotHome('/Users/alex/.grok-work', HOME)).toThrow(/Grok home/);
    expect(() => assertValidCopilotHome('/Users/alex/.copilot-work/', HOME)).toThrow(/must not end with/);
    expect(() => assertValidCopilotHome('~/.copilot-work', HOME)).toThrow(/contains '~'/);
    expect(() => assertValidCopilotHome('', HOME)).toThrow(/must not be empty/);
  });
});
