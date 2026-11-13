// An early reset reaches an open session through the real service graph (TF 4.5; services.ts wires UsageMonitor 'changed' to
// SessionManager.usageChanged): a reading that lifts the account's block ends a limited session's limit and runs its scheduled resume,
// with nobody calling usageChanged by hand. The fake CLI, a temp HOME and the fake keychain stand in for the real ones.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import type { LiveSessionState } from '@shared/models';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services } from '../../../src/main/services';
import { USAGE_SNAPSHOT_MAX_AGE_MS } from '../../../src/main/usage/UsageMonitor';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import {
  FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, profileDirOf, setScenario, setUsage, writeDefaultProfile,
  type TempHome,
} from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const savedMuxHome = process.env.MUXCODE_HOME;

let h: TempHome;
let outside: string;
let gitFx: GitFixture;
let repo: string;
let s: Services;
let events: MuxEvent[];

async function start(extraEnv: Record<string, string> = {}): Promise<void> {
  const userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  const electron: ElectronBindings = {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => repo, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
  };
  s = await createServices({
    home: h.home, userData, user: 'alex', electron, keychain,
    baseEnv: { ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1', ...extraEnv },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, storeDebounceMs: 5,
  });
  events = [];
  s.onEvent((e) => events.push(e));
}

async function waitFor<T>(fn: () => T | undefined | null | false, what: string, timeoutMs = 10_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

/**
 * The clock USAGE_SNAPSHOT_MAX_AGE_MS on, for Date only (timers, the fake CLI and the monitor's own probes keep real time): a probe's reading may be the
 * CLI's saved copy of a reply about that old (TF 4.3), so only a reading from a probe that starts that long after the block lifts it.
 */
function aMinuteLater(): void {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(Date.now() + USAGE_SNAPSHOT_MAX_AGE_MS);
}

const stateOf = (id: string): LiveSessionState | undefined =>
  events.filter((e): e is Extract<MuxEvent, { type: 'session.state' }> => e.type === 'session.state' && e.state.conversationId === id).at(-1)?.state;
const assistantSaid = (id: string, text: string): boolean =>
  events.some((e) => e.type === 'session.items' && e.conversationId === id
    && e.items.some((i) => i.kind === 'assistant_text' && (i as { text?: string }).text === text));

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-usage-reset-' });
  outside = makeTempDir('muxcode-usage-reset-out-');
  process.env.MUXCODE_HOME = h.home;
  // The session window is used up, so the monitor's own probes keep the block until the owner spends a reset.
  writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 100, sevenDay: 40 }) });
  gitFx = makeGitFixture('muxcode-usage-reset-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n' });
});

afterEach(async () => {
  vi.useRealTimers();
  await s?.dispose();
  gitFx?.cleanup();
  h?.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

describe('an early reset through the service graph (TF 4.5)', () => {
  it("a reading that lifts the block runs a limited session's scheduled resume at once", async () => {
    await start();
    const api = s.handlersFor('window-main');
    const scan = await api.setup.scan();
    const def = scan.candidates.find((c) => c.configDir === null)!;
    const [personal] = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
    await api.setup.completeOnboarding();
    const project = await api.projects.add(repo);
    const id = (await api.conversations.create(project.id, { accountId: personal!.id })).id;

    const profile = profileDirOf(h.home, null);
    setScenario(profile, 'limit_on_first_turn');
    await s.sessions.send(id, 'Hit the limit');
    await waitFor(() => stateOf(id)?.phase === 'limited', 'the limit');
    await s.sessions.stop(id);
    setScenario(profile, null);
    s.sessions.scheduleResumeAtReset(id);
    expect(stateOf(id)).toMatchObject({ phase: 'limited' });
    expect(stateOf(id)!.scheduledResumeAt).toBeGreaterThan(Date.now());

    // The owner spent a reset: a probe (run elsewhere and handed in) reads every window well below 100 %.
    const block = () => s.usage.getAll().find((x) => x.accountId === personal!.id);
    await waitFor(() => block()?.block && !block()!.probing, 'no usage probe in flight');
    aMinuteLater();
    s.usage.ingestProbeResult(personal!.id, { ok: true, durationMs: 1, usage: makeUsage({ fiveHour: 2, sevenDay: 3 }) });
    expect(block()!.block).toBeUndefined();

    // Nobody calls usageChanged here: the monitor's throttled 'changed' emit reaches the session through services.ts.
    await waitFor(() => assistantSaid(id, 'Echo: Continue from where you left off.') && stateOf(id)?.phase === 'idle', 'the resumed turn');
    expect(stateOf(id)!.limit).toBeUndefined();
    expect(stateOf(id)!.scheduledResumeAt).toBeUndefined();
  });
  // [E] 2026-11-11 (TF 4.5): right after a spent reset credit the owner's accounts read seven_day 0 % and 5 % with the very `resets_at`
  // of the stored seven_day blocks. The unchanged reset must not keep the block.
  it.each([0, 5])('a weekly block lifts on seven_day %i %% with the same resets_at, and the limited session resumes', async (pct) => {
    const R = Math.ceil((Date.now() + 4 * 86_400_000) / 3_600_000) * 3_600_000;   // a whole hour, as the server's weekly resets are
    const profile = profileDirOf(h.home, null);
    setUsage(profile, makeUsage({ fiveHour: 12, sevenDay: 100, sevenDayResetsAt: R }));
    await start({ FAKE_CLAUDE_LIMIT_TYPE: 'seven_day' });
    const api = s.handlersFor('window-main');
    const scan = await api.setup.scan();
    const def = scan.candidates.find((c) => c.configDir === null)!;
    const [personal] = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
    await api.setup.completeOnboarding();
    const project = await api.projects.add(repo);
    const id = (await api.conversations.create(project.id, { accountId: personal!.id })).id;

    setScenario(profile, 'limit_on_first_turn');
    await s.sessions.send(id, 'Hit the limit');
    await waitFor(() => stateOf(id)?.phase === 'limited', 'the limit');
    await s.sessions.stop(id);
    setScenario(profile, null);
    s.sessions.scheduleResumeAtReset(id);
    const block = () => s.usage.getAll().find((x) => x.accountId === personal!.id);
    expect(block()!.block).toMatchObject({ kind: 'seven_day', scope: 'account', resetsAt: R });

    // The reset credit: usage zeroed, the window's reset kept (the server's state and a reading of it).
    const spent = makeUsage({ fiveHour: 12, sevenDay: pct, sevenDayResetsAt: R });
    setUsage(profile, spent);
    await waitFor(() => !block()!.probing, 'no usage probe in flight');
    aMinuteLater();
    s.usage.ingestProbeResult(personal!.id, { ok: true, durationMs: 1, usage: spent });
    expect(block()!.snapshot!.windows.find((w) => w.key === 'seven_day')).toMatchObject({ usedPct: pct, resetsAt: R });
    expect(block()!.block).toBeUndefined();

    await waitFor(() => assistantSaid(id, 'Echo: Continue from where you left off.') && stateOf(id)?.phase === 'idle', 'the resumed turn');
    expect(stateOf(id)!.limit).toBeUndefined();
    expect(stateOf(id)!.scheduledResumeAt).toBeUndefined();
  });
});
