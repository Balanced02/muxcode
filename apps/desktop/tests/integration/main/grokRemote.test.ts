// The phone and a Grok session (docs/REMOTE.md §3; ARCHITECTURE §5.8 "Grok sessions", §5.20): a paired phone's conversations:create,
// send and respondPermission reach the same policy rows, guards and SessionManager paths as a window's, so a Grok session takes from a
// phone what it takes at the Mac and refuses what it refuses there — a refused command, a missing image, a lasting answer without `rules`, a
// deny note that is a refused command. The real service graph with fake-grok injected as the grok binary, a Grok
// account in grok-accounts.json (its default home, `<temp home>/.grok`), the in-process loopback (no sockets, no crypto). Temp HOME and
// userData only; placeholder data.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { splitChannel, type IpcChannel, type MuxEvent, type MuxHandlers } from '@shared/ipc';
import type { AccountUsageState, LiveSessionState, PermissionRequest } from '@shared/models';
import { GROK_NO_TERMINAL, grokSlashRefusal, handoffModeUnavailableReason } from '@shared/providers';
import { isRemoteError, type RemoteError } from '@protocol/frames';
import { CAP_TTL_MS, capMessage, noCaps } from '@protocol/policy';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services } from '../../../src/main/services';
import { createRemoteDispatch, type RemoteDispatchDevice } from '../../../src/main/remote/dispatch';
import {
  addGrokHome, FAKE_CLAUDE_BIN, FAKE_GROK_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, readGrokOutcomes, readGrokStarts, readGrokWire,
  setGrokScenario, writeDefaultProfile, type TempHome,
} from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';
import { childPtyFactory, type ChildPtyFactory } from '../../unit/main/terminal/childPty';
import { createLoopback, type Loopback } from './remoteLoopback';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const saved = { home: process.env.MUXCODE_HOME };
const restore = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

let h: TempHome;
let outside: string;
let userData: string;
let gitFx: GitFixture;
let repo: string;
let grokHome: string;
let wire: string;
let s: Services;
let api: MuxHandlers;
let events: MuxEvent[];
let device: RemoteDispatchDevice;
let loop: Loopback;
let pty: ChildPtyFactory;

function electron(): ElectronBindings {
  return {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => repo, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
  };
}

beforeEach(async () => {
  h = makeTempHome({ prefix: 'muxcode-grok-remote-' });
  outside = makeTempDir('muxcode-grok-remote-out-');
  userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  process.env.MUXCODE_HOME = h.home;
  gitFx = makeGitFixture('muxcode-grok-remote-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n' });
  grokHome = addGrokHome(h.home, null).dir;
  wire = path.join(outside, 'grok-wire.log');
  // A Grok account as grok-accounts.json holds one (§5.6): the default home, signed in.
  fs.writeFileSync(path.join(userData, 'grok-accounts.json'), `${JSON.stringify({ version: 1, accounts: [{
    id: 'acc-grok', alias: 'grok', color: '#4E9F72', configDir: null, origins: [{ kind: 'default' }], appOwned: false,
    identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready', flags: {}, tierWeight: 1, addedAt: 1,
  }] })}\n`);
  events = [];
  pty = childPtyFactory();
  s = await createServices({
    home: h.home, userData, user: 'alex', electron: electron(), keychain,
    baseEnv: {
      ...fakeClaudeEnv(h.home, { extra: { FAKE_GROK_WIRE_LOG: wire, FAKE_GROK_EOF_EXIT_MS: '50' } }), SHELL: '/bin/sh',
      GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1',
    },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.292', source: 'env' }),
    resolveGrokBinary: async () => ({ path: FAKE_GROK_BIN, version: '1.0.62', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, ptySpawn: pty.spawn, storeDebounceMs: 5,
  });
  s.onEvent((e) => events.push(e));
  api = s.handlersFor('window-1');
  device = { id: 'phone-1', caps: noCaps() };
  loop = createLoopback(createRemoteDispatch({
    handlers: (owner) => s.handlersFor(owner), device: () => device, scope: () => ({ terminals: new Set() }),
    allowBypassPermissions: () => s.settings().allowBypassPermissions === true,
  }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await s?.dispose();
  await pty?.killAll();
  gitFx?.cleanup();
  h?.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  restore('MUXCODE_HOME', saved.home);
});

type AnyFn = (...a: unknown[]) => Promise<unknown>;

/** Through the phone: the MuxHandlers proxy, a `req` frame, the codec, the policy, the guards, `dispatchChannel`. */
function viaPhone<T = unknown>(ch: IpcChannel, args: readonly unknown[] = []): Promise<T> {
  const { group, method } = splitChannel(ch);
  const g = loop.mux[group] as unknown as Record<string, AnyFn>;
  return g[method]!(...args) as Promise<T>;
}

async function refused(ch: IpcChannel, args: readonly unknown[]): Promise<RemoteError> {
  try {
    await viaPhone(ch, args);
  } catch (e) {
    if (isRemoteError(e)) return e;
    throw e;
  }
  throw new Error(`${ch} resolved instead of being refused`);
}

async function waitFor<T>(fn: () => T | undefined | null | false, what: string, timeoutMs = 15_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const lastState = (conversationId: string): LiveSessionState | undefined => {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'session.state' && e.state.conversationId === conversationId) return e.state;
  }
  return undefined;
};
const prompts = (): string[][] => readGrokWire(wire).filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt.map((b: { text: string }) => b.text));
const idle = (id: string) => lastState(id)?.phase === 'idle';

/** A Grok session the phone created, with one turn behind it (so its engine runs). */
async function phoneSession(): Promise<string> {
  const project = await api.projects.add(repo);
  const conv = await viaPhone<{ id: string }>('conversations:create', [project.id, { accountId: 'acc-grok' }]);
  await viaPhone('conversations:send', [conv.id, 'hello from my phone']);
  await waitFor(() => prompts().length === 1 && idle(conv.id), 'the first turn');
  return conv.id;
}

async function writeCard(id: string, text: string): Promise<PermissionRequest> {
  setGrokScenario(grokHome, 'write');
  await viaPhone('conversations:send', [id, text]);
  return waitFor(() => lastState(id)?.pendingPermissions[0], 'the write card');
}

describe('a phone and a Grok session', () => {
  it('the phone learns Grok sessions are on, creates one on the Grok account and sends to it', async () => {
    const info = await viaPhone<{ grokBinary?: unknown }>('app:getInfo');
    expect(info.grokBinary).toEqual({ path: FAKE_GROK_BIN, version: '1.0.62', source: 'env' });
    const id = await phoneSession();
    const conv = s.store.getConversation(id)!;
    expect(conv.segments).toEqual([expect.objectContaining({ provider: 'grok', accountId: 'acc-grok', grokCwd: conv.cwd })]);
    expect(prompts()).toEqual([['hello from my phone']]);
    expect(lastState(id)).toMatchObject({ provider: 'grok', phase: 'idle' });
  });

  it('a refused command from the phone is refused, a missing image fails the send, and a present image goes out as an image block', async () => {
    const id = await phoneSession();
    const slash = await refused('conversations:send', [id, '/always-approve']);
    expect([slash.code, slash.message]).toEqual(['HANDLER_ERROR', grokSlashRefusal('/always-approve')]);
    const missing = await refused('conversations:send', [id, 'look\n\n@missing.png']);
    expect(missing.message).toBe("Couldn't attach missing.png: the file is not there.");
    expect(prompts()).toEqual([['hello from my phone']]);

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    fs.writeFileSync(path.join(repo, 'shot.png'), png);
    await viaPhone('conversations:send', [id, 'look\n\n@shot.png']);
    await waitFor(() => prompts().length === 2 && idle(id), 'the image turn');
    const blocks = readGrokWire(wire).filter((m) => m.method === 'session/prompt').at(-1)!.params.prompt;
    expect(blocks).toEqual([
      { type: 'text', text: 'look\n\n@shot.png' },
      { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
    ]);
  });

  it('the phone answers a Grok card: Allow is allow-once; a deny note is sent next; a note that is a refused command is refused', async () => {
    const id = await phoneSession();
    const first = await writeCard(id, 'write the probe');
    await viaPhone('conversations:respondPermission', [id, first.requestId, { behavior: 'allow' }]);
    await waitFor(() => idle(id) && prompts().length === 2, 'the allowed turn');
    expect(readGrokOutcomes(grokHome).map((o) => o.response.result.outcome.optionId)).toEqual(['allow-once']);

    const second = await writeCard(id, 'write it again');
    const note = await refused('conversations:respondPermission', [id, second.requestId, { behavior: 'deny', message: '/login' }]);
    expect([note.code, note.message]).toEqual(['HANDLER_ERROR', grokSlashRefusal('/login')]);
    expect(lastState(id)!.pendingPermissions).toHaveLength(1);
    setGrokScenario(grokHome, 'ok');
    await viaPhone('conversations:respondPermission', [id, second.requestId, { behavior: 'deny', message: 'Write notes.txt instead' }]);
    await waitFor(() => idle(id) && prompts().length === 4, 'the note\'s turn');
    expect(readGrokOutcomes(grokHome).map((o) => o.response.result.outcome.optionId)).toEqual(['allow-once', 'reject-once']);
    expect(prompts().slice(2)).toEqual([['write it again'], ['Write notes.txt instead']]);
  });

  it('Allow for this session from the phone needs `rules`, as any lasting answer does; with it, the -session option goes', async () => {
    const id = await phoneSession();
    const c = await writeCard(id, 'write the probe');
    const session = c.suggestions![0];
    const denied = await refused('conversations:respondPermission', [id, c.requestId, { behavior: 'allow', updatedPermissions: [session] }]);
    expect([denied.code, denied.message]).toEqual(['NEEDS_CAP', capMessage('rules')]);
    expect(lastState(id)!.pendingPermissions).toHaveLength(1);
    device = { ...device, caps: { ...noCaps(), rules: true }, capsUntil: Date.now() + CAP_TTL_MS };   // armed at the Mac (§3.4)
    await viaPhone('conversations:respondPermission', [id, c.requestId, { behavior: 'allow', updatedPermissions: [session] }]);
    await waitFor(() => idle(id) && !lastState(id)!.pendingPermissions.length, 'the allowed turn');
    expect(readGrokOutcomes(grokHome).map((o) => o.response.result.outcome.optionId)).toEqual(['allow-edits-session']);
  });
});

describe('a Grok session and the terminal (grok design D18)', () => {
  it('the Claude TUI is refused, from the Mac and the phone, before anything stops: the Grok chat runs on', async () => {
    const id = await phoneSession();
    const pid = lastState(id)!.pid!;
    await expect(api.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow(GROK_NO_TERMINAL);
    device = { ...device, caps: { ...noCaps(), shell: true }, capsUntil: Date.now() + CAP_TTL_MS };
    const phone = await refused('terminal:open', [id, { cols: 80, rows: 24, kind: 'claude' }]);
    expect(phone.message).toBe(GROK_NO_TERMINAL);
    expect(pty.calls).toEqual([]);
    expect(() => process.kill(pid, 0)).not.toThrow();
    await viaPhone('conversations:send', [id, 'still there?']);
    await waitFor(() => prompts().length === 2 && idle(id), 'the next turn');
    expect(lastState(id)!.pid).toBe(pid);
  });
});

describe('a running Grok engine holds its home (grok design D14)', () => {
  it('no refresh — the account\'s, from the Mac or the phone, or its usage — starts a second grok beside it; once it stops, one probes', async () => {
    // Every grok start rewrites the home's sign-in file (TF 10.3): services hands both AccountService and UsageMonitor grokHomeBusy.
    const agents = () => readGrokStarts(grokHome).starts.filter((x) => x.cmd === 'agent');
    const id = await phoneSession();
    expect(agents()).toHaveLength(1);
    expect(await api.accounts.refresh('acc-grok')).toMatchObject({ id: 'acc-grok', status: 'ready' });
    await viaPhone('accounts:refresh', ['acc-grok']);
    await api.usage.refresh('acc-grok');
    expect(agents()).toHaveLength(1);
    expect(readGrokStarts(grokHome).overlaps).toEqual([]);
    expect(lastState(id)!.phase).toBe('idle');
    await api.conversations.stop(id);
    await api.accounts.refresh('acc-grok');
    expect(agents()).toHaveLength(2);
    expect(readGrokStarts(grokHome).overlaps).toEqual([]);
  });
});

describe('a phone and a handoff across providers (grok design D17, R6)', () => {
  it('a stale full_history from the phone to a Grok account is refused before the Claude session stops; with the tick a summary goes', async () => {
    // The default Claude profile, imported as an account (§5.6): the phone's session runs on it.
    writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40, now: Date.now() }) });
    const scan = await api.setup.scan();
    const def = scan.candidates.find((c) => c.configDir === null && c.provider !== 'grok')!;
    const [claude] = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
    const project = await api.projects.add(repo);
    const conv = await viaPhone<{ id: string }>('conversations:create', [project.id, { accountId: claude!.id }]);
    await viaPhone('conversations:send', [conv.id, 'Remember the lighthouse']);
    await waitFor(() => idle(conv.id) && lastState(conv.id)!.pid !== undefined, 'the Claude turn');
    const pid = lastState(conv.id)!.pid!;

    // A phone that still offers Full history (an older build, a stale sheet): the Mac refuses it first, and nothing stops.
    const stale = await refused('conversations:continueOn', [conv.id, 'acc-grok', { mode: 'full_history', acknowledgeCrossOrg: true }]);
    expect([stale.code, stale.message]).toEqual(['HANDLER_ERROR', handoffModeUnavailableReason('full_history', 'claude', 'grok', 'grok')]);
    // Without the tick a summary is refused too: the conversation would go to another company.
    const unticked = await refused('conversations:continueOn', [conv.id, 'acc-grok', { mode: 'summary' }]);
    expect(unticked.message).toBe('Continuing on grok sends this conversation to xAI. Confirm the provider change first.');
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(lastState(conv.id)).toMatchObject({ phase: 'idle', accountId: claude!.id, pid });
    expect(readGrokStarts(grokHome).starts.filter((x) => x.cmd === 'agent')).toEqual([]);

    await viaPhone('conversations:continueOn', [conv.id, 'acc-grok', { mode: 'summary', acknowledgeCrossOrg: true }]);
    await waitFor(() => prompts().length === 1 && idle(conv.id), 'the summary turn on Grok');
    expect(prompts()[0]![0]!.startsWith('Continuing a session from another account. Handoff summary:')).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow();
    expect(s.store.getConversation(conv.id)!.segments.map((x) => [x.provider ?? 'claude', x.handoffMode ?? null])).toEqual([['claude', null], ['grok', 'summary']]);
  });
});

describe('usage.rankFor with Grok sessions on (§5.7, §5.10)', () => {
  it('a Claude session: the Grok account is a candidate, marked summary only; a Grok session ranks a Claude account against its Claude model', async () => {
    writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40, now: Date.now() }) });
    const scan = await api.setup.scan();
    const def = scan.candidates.find((c) => c.configDir === null && c.provider !== 'grok')!;
    const [claude] = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
    const project = await api.projects.add(repo);
    const now = Date.now();
    const week = (accountId: string, usedPct: number, extra: object = {}): AccountUsageState => ({
      accountId, probing: false,
      snapshot: { accountId, source: 'probe', observedAt: now, windows: [{ key: 'seven_day', label: 'Weekly', usedPct, resetsAt: now + 3_600_000 }] },
      ...extra,
    });
    const states = vi.spyOn(s.usage, 'getAll').mockReturnValue([week('acc-grok', 5), week(claude!.id, 10)]);

    // A Claude session on claude: the Grok account is eligible, marked summary only (never GROK_SESSIONS_UNAVAILABLE).
    const fromClaude = await api.conversations.create(project.id, { accountId: claude!.id });
    expect(await api.usage.rankFor(fromClaude.id)).toEqual([
      expect.objectContaining({ accountId: 'acc-grok', eligible: true, summaryOnly: true }),
      expect.objectContaining({ accountId: claude!.id, eligible: false, reason: 'current account' }),
    ]);

    // A Grok session whose conversation kept Opus as its Claude model (D20); its engine runs a Grok model.
    const id = await phoneSession();
    s.store.updateConversation(id, { model: 'opus' });
    expect(lastState(id)!.model).toMatch(/^grok-/);
    // claude's Opus week is spent: the Claude account is no candidate — the Grok model would have hidden that — and continueOn agrees.
    const resetsAt = now + 3_600_000;
    states.mockReturnValue([
      week('acc-grok', 5),
      {
        ...week(claude!.id, 10),
        snapshot: { accountId: claude!.id, source: 'probe', observedAt: now, windows: [
          { key: 'seven_day', label: 'Weekly', usedPct: 10, resetsAt }, { key: 'seven_day_opus', label: 'Opus', usedPct: 100, resetsAt },
        ] },
        block: { accountId: claude!.id, kind: 'seven_day_opus', scope: 'model', resetsAt, observedAt: now },
      },
    ]);
    const ranked = await api.usage.rankFor(id);
    expect(ranked.find((r) => r.accountId === claude!.id)).toMatchObject({ eligible: false, summaryOnly: true, reason: expect.stringMatching(/^Opus limited until /) });
    await expect(api.conversations.continueOn(id, claude!.id, { mode: 'summary', acknowledgeCrossOrg: true })).rejects.toThrow(/is limited/);
    // A Claude model with room there: the same account is the one to go on.
    s.store.updateConversation(id, { model: 'sonnet' });
    expect((await api.usage.rankFor(id))[0]).toMatchObject({ accountId: claude!.id, eligible: true, summaryOnly: true });
  });
});
