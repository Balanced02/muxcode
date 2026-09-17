// probe mapping helpers (ARCHITECTURE §5.5). The end-to-end probe runs in tests/integration/claude/fakeCli.test.ts.
import { describe, expect, it } from 'vitest';
import { accountFromInitialize, commandsFromList, DEFAULT_PROBE_TIMEOUT_MS, modelsFromInitialize, probeAccount, PROBE_EXIT_GRACE_MS } from '../../../../src/main/claude/probe';

describe('probe helpers', () => {
  it('accountFromInitialize keeps the four documented string fields only', () => {
    expect(accountFromInitialize({ account: { email: 'work@example.com', organization: 'Acme Ltd', subscriptionType: 'Claude Team', apiProvider: 'firstParty', tokenSource: 'x', extra: 1 } }))
      .toEqual({ email: 'work@example.com', organization: 'Acme Ltd', subscriptionType: 'Claude Team', apiProvider: 'firstParty' });
    expect(accountFromInitialize({ account: { email: 42 as unknown as string, apiProvider: 'firstParty' } })).toEqual({ apiProvider: 'firstParty' });
    expect(accountFromInitialize({})).toBeUndefined();
    expect(accountFromInitialize(undefined)).toBeUndefined();
  });

  it('commandsFromList maps initialize.commands leniently (names without "/", empty hints and bad aliases dropped)', () => {
    expect(commandsFromList([
      { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<optional custom summarization instructions>' },
      { name: '/usage', description: 'Show plan usage limits', argumentHint: '', aliases: ['cost', '/stats', 7, ''] },
      { name: 'context', description: '', argumentHint: '   ' },
      { description: 'no name' },
      { name: '' },
      null,
      'init',
    ])).toEqual([
      { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<optional custom summarization instructions>' },
      { name: 'usage', description: 'Show plan usage limits', aliases: ['cost', 'stats'] },
      { name: 'context' },
    ]);
    expect(commandsFromList(undefined)).toBeUndefined();
    expect(commandsFromList({ commands: [] })).toBeUndefined();
    expect(commandsFromList([])).toEqual([]);
  });

  it('modelsFromInitialize maps value/displayName/description and skips bad entries', () => {
    expect(modelsFromInitialize({ models: [
      { value: 'default', displayName: 'Default (recommended)', description: 'Opus for complex work', supportsEffort: true },
      { value: 'haiku', displayName: 'Haiku' },
      { displayName: 'no value' } as never,
      null as never,
      { value: '' },
    ] })).toEqual([
      // CLI 2.1.273 omits the effort fields on a model without effort, so a list where one entry describes effort marks the
      // others supportsEffort:false (shared/effort.ts, probe.ts modelsFromInitialize).
      { value: 'default', displayName: 'Default (recommended)', description: 'Opus for complex work', supportsEffort: true },
      { value: 'haiku', displayName: 'Haiku', supportsEffort: false },
    ]);
    expect(modelsFromInitialize({})).toBeUndefined();
  });

  it('defaults', () => {
    expect(DEFAULT_PROBE_TIMEOUT_MS).toBe(20_000);
    expect(PROBE_EXIT_GRACE_MS).toBe(3_000);
  });

  it('never throws: a bad config dir is ok:false without spawning', async () => {
    const r = await probeAccount({ binary: '/nonexistent/claude', configDir: '~/.claude-work', baseEnv: { HOME: '/Users/alex', PATH: '/usr/bin' }, cwd: '/', usage: true });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/'~'/);
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
  });
});
