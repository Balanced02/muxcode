// probe mapping helpers (ARCHITECTURE §5.5). The end-to-end probe runs in tests/integration/claude/fakeCli.test.ts.
import { describe, expect, it } from 'vitest';
import {
  accountFromInitialize, commandsFromList, DEFAULT_PROBE_TIMEOUT_MS, modelsForInitialize, modelsFromInitialize, probeAccount, PROBE_EXIT_GRACE_MS,
} from '../../../../src/main/claude/probe';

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

  it('keeps each row\'s resolvedModel: on CLI 2.1.284 Sonnet 5.5 is the `sonnet` row\'s resolved id, not a value of its own (TF 5.6)', () => {
    // The 2.1.284 initialize rows as the lab captured them (signed out; the price suffix is dropped here).
    const effort = { supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true };
    expect(modelsFromInitialize({ models: [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5)', ...effort, supportsFastMode: true, supportsAutoMode: true },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks', ...effort, supportsAutoMode: true },
      { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
      { value: 'opus', resolvedModel: '  ', displayName: 'Opus' },
      { value: 'fable', resolvedModel: 42 as never },
    ] })).toEqual([
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5)', ...effort },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks', ...effort },
      { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers', supportsEffort: false },
      { value: 'opus', displayName: 'Opus', supportsEffort: false },   // a blank or non-string id is no id
      { value: 'fable', supportsEffort: false },
    ]);
  });

  it("modelsForInitialize merges a known catalog only when the same CLI version listed it (a live session's initialize, §5.5)", () => {
    const init = { models: [{ value: 'default' }, { value: 'opus', displayName: 'Opus' }, { value: 'sonnet' }] };
    const known = { models: [{ value: 'default' }, { value: 'opus[1m]', displayName: 'Opus (1M context)' }, { value: 'claude-opus-4-8' }] };
    // Same version: list_models-only rows survive the session start (initialize wins for the rows both have).
    expect(modelsForInitialize(init, { ...known, modelsCliVersion: '2.1.284' }, '2.1.284')?.map((m) => m.value))
      .toEqual(['default', 'opus', 'sonnet', 'opus[1m]', 'claude-opus-4-8']);
    // Another version (2.1.280's catalog after the update), none recorded (persisted before the stamp), or a binary whose version is not
    // known: the initialize list alone, so a renamed row does not stay beside its new name.
    for (const [stamp, version] of [['2.1.280', '2.1.284'], [undefined, '2.1.284'], ['2.1.284', null]] as const) {
      expect(modelsForInitialize(init, { ...known, ...(stamp ? { modelsCliVersion: stamp } : {}) }, version)?.map((m) => m.value))
        .toEqual(['default', 'opus', 'sonnet']);
    }
    expect(modelsForInitialize(init, undefined, '2.1.284')?.map((m) => m.value)).toEqual(['default', 'opus', 'sonnet']);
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
