// probeGrokAccount (ARCHITECTURE §5.5b; grok design D13, D14, D29; TF 10.3, 10.5, 10.8): the mapping helpers, and the probe against
// fake-grok — the four requests and nothing else, a refused account reading `error` with why, a protocol it does not speak, the
// mutex, the tracker and a home MuxCode will not run. Temp HOME only.
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProbeTracker } from '../../../src/main/claude/probe';
import { HomeMutex } from '../../../src/main/grok/homeMutex';
import {
  GROK_INITIALIZE_PARAMS, grokCommandsFromList, grokIdentity, grokModelsFromState, probeGrokAccount,
} from '../../../src/main/grok/probe';
import {
  FAKE_GROK_BIN, addGrokHome, fakeGrokEnv, makeTempHome, readGrokLog, readGrokWire, setGrokIdentity, type TempHome,
} from '../../fixtures/home.mjs';

describe('mapping helpers', () => {
  it('grokModelsFromState: modelState rows as AccountModel, efforts ∩ EffortLevel, the current one marked', () => {
    expect(grokModelsFromState({
      currentModelId: 'grok-4.7',
      availableModels: [
        { modelId: 'grok-4.7', name: 'Grok 4.7', description: 'The default model', _meta: { supportsReasoningEffort: true, reasoningEfforts: ['xhigh', 'high', 'medium', 'low', 'turbo'] } },
        { modelId: 'grok-4.5', _meta: { supportsReasoningEffort: false } },
        { name: 'no id' }, 'junk', null,
      ],
    })).toEqual([
      { value: 'grok-4.7', displayName: 'Grok 4.7', description: 'The default model', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
      { value: 'grok-4.5', supportsEffort: false },
    ]);
    // 1.0.77's shape (TF 10.13): each effort an object, its `value` the level.
    expect(grokModelsFromState({
      availableModels: [{ modelId: 'grok-4.5', _meta: { supportsReasoningEffort: true, reasoningEfforts: [
        { id: 'xhigh', value: 'xhigh', label: 'Extra High', default: false }, { id: 'high', value: 'high', label: 'High', default: true },
        { id: 'low', label: 'Low' }, { label: 'no value' }, 3,
      ] } }],
    })).toEqual([{ value: 'grok-4.5', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'xhigh'] }]);
    expect(grokModelsFromState(undefined)).toBeUndefined();
    expect(grokModelsFromState({ availableModels: 'x' })).toBeUndefined();
  });

  it('grokCommandsFromList: the input hint as argumentHint, every refused command left out (§2e)', () => {
    expect(grokCommandsFromList([
      { name: 'compact', description: 'Compact the conversation' }, { name: '/model', description: 'Switch the model', input: { hint: 'model id' } },
      { name: 'always-approve' }, { name: 'yolo' }, { name: 'login' }, { name: 'logout' }, { name: 'import-claude' }, { name: 'settings' },
      { name: 'auto-approve-all' }, { name: 'permissions' }, { description: 'nameless' }, 7,
    ])).toEqual([
      { name: 'compact', description: 'Compact the conversation' }, { name: 'model', description: 'Switch the model', argumentHint: 'model id' },
    ]);
    expect(grokCommandsFromList(null)).toBeUndefined();
  });

  it('grokIdentity: principalId as accountUuid, teamId as organizationUuid, the tier verbatim', () => {
    expect(grokIdentity(
      { authenticated: true, email: 'alex@example.com', teamId: 'team-1', teamName: 'Acme Ltd', teamRole: 'member', subscriptionTier: 'SuperGrok Heavy' },
      { email: 'other@example.com', firstName: 'Alex', lastName: 'Example', principalId: '00000000-0000-7000-8000-00000000000a', teamBlockedReasons: [] },
    )).toEqual({
      accountUuid: '00000000-0000-7000-8000-00000000000a', organizationUuid: 'team-1', email: 'alex@example.com', displayName: 'Alex Example',
      organizationName: 'Acme Ltd', organizationRole: 'member', subscriptionType: 'SuperGrok Heavy',
    });
    expect(grokIdentity(undefined, undefined, 'SuperGrok')).toEqual({ subscriptionType: 'SuperGrok' });
  });

  it('initialize says MuxCode reads no files and runs no terminals for the agent', () => {
    expect(GROK_INITIALIZE_PARAMS).toEqual({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  });
});

describe('probeGrokAccount against fake-grok', () => {
  let h: TempHome;
  let log: string;
  let wire: string;
  const probe = (configDir: string | null, extra: Record<string, string> = {}, o: { tracker?: ProbeTracker; mutex?: HomeMutex } = {}) =>
    probeGrokAccount({
      binary: FAKE_GROK_BIN, configDir, home: h.home, cwd: h.home, accountId: 'g1',
      baseEnv: { ...fakeGrokEnv(h.home), FAKE_GROK_LOG: log, FAKE_GROK_WIRE_LOG: wire, FAKE_GROK_EOF_EXIT_MS: '20', ...extra }, ...o,
    });

  beforeEach(() => {
    h = makeTempHome({ prefix: 'mg-' });
    log = path.join(h.home, 'grok.log');
    wire = path.join(h.home, 'wire.log');
  });
  afterEach(() => h.cleanup());

  it('a signed-in home: the four requests in order, nothing else, and every field', async () => {
    addGrokHome(h.home, null, { identity: { email: 'alex@example.com', principalId: '00000000-0000-7000-8000-00000000000a', isTeamPrincipal: true, teamId: 'team-1', teamName: 'Acme Ltd' } });
    const r = await probe(null);
    expect(r).toMatchObject({
      provider: 'grok', ok: true, signedIn: true, status: 'ready', kind: 'organization', planLabel: 'SuperGrok', cliVersion: '1.0.77',
      identity: { email: 'alex@example.com', accountUuid: '00000000-0000-7000-8000-00000000000a', organizationUuid: 'team-1', organizationName: 'Acme Ltd' },
      account: { email: 'alex@example.com', organization: 'Acme Ltd', subscriptionType: 'SuperGrok' },
      snapshot: { provider: 'grok', accountId: 'g1', source: 'probe', windows: [{ key: 'seven_day', label: 'Weekly credits', usedPct: 12 }] },
    });
    expect(r.error).toBeUndefined();
    expect(readGrokWire(wire).map((m) => m.method)).toEqual(['initialize', '_x.ai/auth/check_subscription', '_x.ai/auth/info', '_x.ai/billing']);
    expect(readGrokWire(wire)[0]!.params).toEqual(GROK_INITIALIZE_PARAMS);
  });

  it('a blocked or gated account is error with why; the identity is still read', async () => {
    const { dir } = addGrokHome(h.home, 'b');
    setGrokIdentity(dir, { email: 'alex@example.com', userBlockedReason: 'policy' });
    expect(await probe(dir)).toMatchObject({ ok: true, status: 'error', statusDetail: 'xAI has blocked this account (policy)', identity: { email: 'alex@example.com' } });
    setGrokIdentity(dir, { teamBlockedReasons: ['seats'] });
    expect((await probe(dir)).statusDetail).toBe("xAI has blocked this account's team (seats)");
    setGrokIdentity(dir, { gate: { kind: 'consent' } });
    expect(await probe(dir)).toMatchObject({ status: 'error', statusDetail: 'Grok shows an access gate for this account; open grok in a terminal to see it' });
  });

  it('a protocol it does not speak is ok: false with no status, and nothing after initialize', async () => {
    addGrokHome(h.home, null);
    const r = await probe(null, { FAKE_GROK_PROTOCOL_VERSION: '2' });
    expect(r).toMatchObject({ ok: false, signedIn: false });
    expect(r.status).toBeUndefined();
    expect(r.error).toContain('grok speaks ACP protocol 2; MuxCode speaks 1');
    expect(readGrokWire(wire).map((m) => m.method)).toEqual(['initialize']);
  });

  it('waits for the home, registers with the tracker, and runs nothing once the tracker closed', async () => {
    addGrokHome(h.home, null);
    const mutex = new HomeMutex();
    const tracker = new ProbeTracker();
    let release!: () => void;
    const held = mutex.withHome(null, () => new Promise<void>((r) => { release = r; }));
    let done = false;
    const running = probe(null, {}, { mutex, tracker }).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 200));
    expect(done).toBe(false);
    expect(readGrokLog(log)).toEqual([]);
    release();
    await held;
    expect((await running).ok).toBe(true);
    expect(tracker.size).toBe(0);
    await tracker.close();
    expect(await probe(null, {}, { tracker })).toMatchObject({ ok: false, error: 'MuxCode is quitting' });
    expect(readGrokLog(log).filter((l) => l.event === 'start')).toHaveLength(1);
  });

  it('a home MuxCode will not run (HOME itself, ~/.grok spelled out) is error before anything starts', async () => {
    addGrokHome(h.home, null);
    for (const dir of [h.home, path.join(h.home, '.grok')]) {
      const r = await probe(dir);
      expect(r).toMatchObject({ ok: false, status: 'error' });
    }
    expect(await probeGrokAccount({ binary: '', configDir: null, home: h.home, cwd: h.home, baseEnv: {} })).toMatchObject({ ok: false, error: 'No grok binary to run' });
    expect(readGrokLog(log)).toEqual([]);
  });
});
