// Native Grok chat in SessionManager (ARCHITECTURE §5.8 "Grok sessions"; grok design §7, §11 P7, D3, D12-D14, D19-D21, D26; TF 10.3-10.8,
// 10.12), against fake-grok: create, send and stream, the queue, send now, the cards, interrupt, stop and quit, model and effort, the
// modes, resume after a restart, the limits, a lost sign-in, a crash, the lock and every refusal a Grok session makes. Each test reads the
// exact wire MuxCode wrote (FAKE_GROK_WIRE_LOG), what grok was started with (FAKE_GROK_LOG) and what SessionManager emitted. Temp HOMEs
// only, the harness's fake CLIs, placeholder ids; a Grok account here has the default home (`configDir: null`, `<temp home>/.grok`).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { Account, LiveSessionState, PermissionRequest } from '@shared/models';
import { featureUnavailableReason, GROK_NO_TERMINAL, GROK_SESSIONS_UNAVAILABLE, grokSlashRefusal, permissionModeUnavailableReason } from '@shared/providers';
import { PLAIN_DENY_MESSAGE } from '@shared/permissionRequest';
import { GROK_FRESH_SESSION_WAY_ON, GrokDriver } from '../../../src/main/grok/GrokDriver';
import { homeMutex } from '../../../src/main/grok/homeMutex';
import { UUID_V7_RE } from '../../../src/main/grok/ids';
import {
  agentTurnFailedText, BYPASS_OFF_NOTE, BYPASS_OFF_PENDING_BACKGROUND_NOTE, BYPASS_OFF_PENDING_NOTE, BYPASS_PENDING_BACKGROUND_NOTE,
  BYPASS_RESTART_NOTE, GROK_BYPASS_LEAVE_BACKGROUND_NOTE, GROK_BYPASS_LEAVE_NOTE, GROK_CRASH_ALERT,
} from '../../../src/main/sessions/SessionManager';
import {
  addGrokHome, FAKE_GROK_BIN, readGrokLog, readGrokOutcomes, readGrokWire, setGrokLoggedOut, setGrokScenario, type FakeGrokScenario,
  type GrokLogLine,
} from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

let H: Harness;
let grok: Account;
let grokHome: string;
let log: string;
let wire: string;

/** A Grok account the way grok-accounts.json gives it (§5.6): the default home, signed in, the 1.0.77 lineup its probe listed. */
function grokAccount(id: string, alias: string): Account {
  return {
    id, alias, color: '#4E9F72', configDir: null, origins: [{ kind: 'default' }], appOwned: false, identity: { email: 'alex@example.com' },
    kind: 'personal', status: 'ready', provider: 'grok', tierWeight: 1, addedAt: 0, monogram: 'GR',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    models: [
      { value: 'grok-4.7', displayName: 'Grok 4.7', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
      { value: 'grok-4.6', displayName: 'Grok 4.6', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] },
      { value: 'grok-4.5', displayName: 'Grok 4.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] },
    ],
  };
}

beforeEach(async () => {
  H = await makeHarness();
  grokHome = addGrokHome(H.home, null).dir;
  grok = grokAccount('acc-grok', 'grok');
  H.accounts.push(grok);
  H.grokBinary = { path: FAKE_GROK_BIN, version: '1.0.77', source: 'env' };
  log = H.h.path('grok.log');
  wire = H.h.path('grok-wire.log');
  Object.assign(H.extraEnv, { FAKE_GROK_LOG: log, FAKE_GROK_WIRE_LOG: wire, FAKE_GROK_EOF_EXIT_MS: '50' });
});

afterEach(async () => {
  const pids = [...H.log().map((l) => l.pid), ...starts().map((l) => l.pid)];
  await H.cleanup();
  vi.restoreAllMocks();
  expect(pids.filter(alive)).toEqual([]);
});

const starts = (): GrokLogLine[] => readGrokLog(log).filter((l) => l.event === 'start' && l.argv?.[0] === 'agent');
const sent = (): any[] => readGrokWire(wire);
const requests = (method: string): any[] => sent().filter((m) => m.method === method);
const prompts = (): string[][] => requests('session/prompt').map((m) => m.params.prompt.map((b: { text: string }) => b.text));
const scenario = (s: FakeGrokScenario | null) => setGrokScenario(grokHome, s);
const items = (id: string) => H.items(id);
const ofKind = <K extends ChatItem['kind']>(id: string, kind: K) => items(id).filter((i): i is Extract<ChatItem, { kind: K }> => i.kind === kind);
const state = (id: string) => H.state(id)!;
const settled = (s: LiveSessionState) => s.phase === 'idle' || s.phase === 'limited' || s.phase === 'error';

async function grokSession(o: { model?: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | null; permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions' } = {}): Promise<string> {
  const c = await H.sm.create(H.project.id, { accountId: grok.id, ...o });
  return c.id;
}

/** The grok account's credits as the usage monitor holds them (a live engine's billing read after a turn, D9). */
const creditWindows = () => H.usage.getAll().find((u) => u.accountId === grok.id)?.snapshot?.windows;

/** The ids the app lock is asked to hold from now on (a new session's is MuxCode's UUIDv7, D19). */
function lockedIds(): () => string[] {
  const acquire = vi.spyOn(H.sm.lock, 'acquire');
  return () => acquire.mock.calls.map(([sid]) => sid);
}

/** Every usage.markActive of the grok account from now on: true when an engine of it starts, false once none runs. */
function activeMarks(): () => boolean[] {
  const mark = vi.spyOn(H.usage, 'markActive');
  return () => mark.mock.calls.filter(([accountId]) => accountId === grok.id).map(([, active]) => active);
}

/** Waits for the session's card (a permission request) and returns it. */
async function card(id: string): Promise<PermissionRequest> {
  return H.waitFor(() => state(id)?.pendingPermissions[0], 'a permission card');
}

/** Sends and resolves once `n` turn results exist and the phase settled. */
async function sendAndSettle(id: string, text: string, results: number): Promise<LiveSessionState> {
  await H.sm.send(id, text);
  return H.waitFor(() => {
    const s = H.state(id);
    return ofKind(id, 'turn_result').length >= results && s && settled(s) ? s : undefined;
  }, `the turn "${text}"`);
}

describe('create, start, send', () => {
  it('a Grok account creates a session whose model and effort are agentSettings.grok, never Claude\'s', async () => {
    const id = await grokSession({ model: 'grok-4.5', effort: 'low' });
    const c = H.store.getConversation(id)!;
    expect(c.agentSettings).toEqual({ grok: { model: 'grok-4.5', effort: 'low' } });
    expect(c).not.toHaveProperty('model');
    expect(c).not.toHaveProperty('effort');
    expect(c).not.toHaveProperty('ultracode');
    expect(c).not.toHaveProperty('chrome');
    expect(c).not.toHaveProperty('computer');
    expect(c.segments).toEqual([]);
    expect(starts()).toEqual([]);   // nothing runs until the first send
    // max is Claude's: an explicit max is clamped to the top level the home's default model offers, never stored as max.
    const top = await H.sm.create(H.project.id, { accountId: grok.id, effort: 'max' });
    expect(top.agentSettings).toEqual({ grok: { effort: 'xhigh' } });
  });

  it('without Grok sessions (no grok resolved) create and send refuse, and nothing runs; with none found, its warning', async () => {
    const id = await grokSession();
    H.grokBinary = undefined;
    await expect(H.sm.create(H.project.id, { accountId: grok.id })).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    await expect(H.sm.send(id, 'hello')).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    H.grokBinary = { path: '', version: null, source: 'system', warning: 'No grok-native was found on the login-shell PATH.' };
    await expect(H.sm.send(id, 'hello')).rejects.toThrow('No grok-native was found on the login-shell PATH.');
    expect(starts()).toEqual([]);
    expect(H.log()).toEqual([]);
  });

  it("the Grok home's MCP servers reach the session state from `_x.ai/mcp/servers_updated {mcpServers}` (1.0.77's key)", async () => {
    H.extraEnv.FAKE_GROK_MCP_SERVERS = JSON.stringify([{ name: 'docs', status: 'connected' }, { name: 'tracker', status: 'needs-auth' }]);
    const id = await grokSession();
    await sendAndSettle(id, 'hello grok', 1);
    expect(state(id).mcpServers).toEqual([{ name: 'docs', source: 'unknown', status: 'connected' }, { name: 'tracker', source: 'unknown', status: 'needs-auth' }]);
  });

  it('the first send starts our UUIDv7 in the exact cwd, Ask as yoloMode:false/autoMode:false, nothing leaked, and streams the reply', async () => {
    const id = await grokSession();
    const s = await sendAndSettle(id, 'hello grok', 1);
    // The credits are read once the turn has ended (D14): their round trip, before the wire and the window are read.
    await H.waitFor(() => creditWindows()?.length, 'the credits after the turn');
    const [start] = starts();
    expect(start).toMatchObject({ argv: ['agent', '--no-leader', 'stdio'], cwd: H.repo, grokHome: null, leakedKeys: [], autoUpdaterOff: true, compatOff: true });
    expect(start!.envKeys).not.toContain('GROK_CONFIG');   // nothing chosen: the home's default model, and nothing written (D20)
    expect(sent().map((m) => m.method)).toEqual(['initialize', 'session/new', 'session/prompt', '_x.ai/billing']);
    const open = requests('session/new')[0]!.params;
    expect(open).toEqual({ cwd: H.repo, mcpServers: [], _meta: { sessionId: expect.stringMatching(UUID_V7_RE), yoloMode: false, autoMode: false } });
    expect(prompts()).toEqual([['hello grok']]);
    const seg = H.store.getConversation(id)!.segments[0]!;
    expect(seg).toMatchObject({
      provider: 'grok', accountId: grok.id, configDir: null, claudeSessionId: open._meta.sessionId, grokCwd: H.repo,
      transcriptPath: path.join(grokHome, 'sessions', encodeURIComponent(H.repo), open._meta.sessionId, 'updates.jsonl'),
    });
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    expect(s).toMatchObject({ phase: 'idle', provider: 'grok', accountId: grok.id, model: 'grok-4.7', contextWindow: 256000 });
    expect(s.effort).toEqual({ requested: null, applied: 'high' });
    expect(H.sm.lock.holder(seg.claudeSessionId)).toBe(`chat:${id}`);
    expect(ofKind(id, 'user').map((u) => u.text)).toEqual(['hello grok']);
    expect(ofKind(id, 'assistant_text').map((t) => t.text)).toEqual(['Echo: hello grok']);
    expect(H.store.getConversation(id)!.title).toBe('hello grok');   // the first prompt names the session (§9.4)
    // The credits after the turn reach the usage monitor as the account's seven_day window (D9).
    expect(creditWindows()).toEqual([expect.objectContaining({ key: 'seven_day', usedPct: 12, label: 'Weekly credits' })]);
    expect(H.log()).toEqual([]);   // no claude ran
  });
});

describe('the id grok takes', () => {
  it('grok answering another id than ours: the lock, the segment and its path follow it, with a notice', async () => {
    const other = '00000000-0000-7000-8000-000000000002';
    H.extraEnv.FAKE_GROK_OTHER_ID = other;
    const id = await grokSession();
    await sendAndSettle(id, 'hello', 1);
    const asked = requests('session/new')[0]!.params._meta.sessionId;
    const seg = H.store.getConversation(id)!.segments[0]!;
    expect(seg).toMatchObject({ claudeSessionId: other, transcriptPath: path.join(grokHome, 'sessions', encodeURIComponent(H.repo), other, 'updates.jsonl') });
    expect(H.sm.lock.holder(other)).toBe(`chat:${id}`);
    expect(H.sm.lock.holder(asked)).toBeUndefined();
    expect(H.events).toContainEqual({ type: 'notice', level: 'warn', message: `Grok started session ${other} instead of ${asked}`, conversationId: id });
    expect(prompts()).toEqual([['hello']]);
    expect(requests('session/prompt')[0]!.params.sessionId).toBe(other);
  });
});

describe('turns: the queue and send now', () => {
  it('messages queued during a turn go out as ONE prompt, a text block each, once it ends', async () => {
    H.extraEnv.FAKE_GROK_DELAY_MS = '120';
    scenario('long');
    const id = await grokSession();
    await H.sm.send(id, 'one');
    await H.waitFor(() => state(id)?.phase === 'running', 'the first turn');
    await H.sm.send(id, 'two');
    await H.sm.send(id, 'three');
    expect(state(id).queuedMessages?.map((m) => m.text)).toEqual(['two', 'three']);
    await H.waitFor(() => ofKind(id, 'turn_result').length === 2 && settled(state(id)), 'the batch turn', 20_000);
    expect(prompts()).toEqual([['one'], ['two', 'three']]);
    expect(state(id).queuedMessages).toBeUndefined();
    expect(ofKind(id, 'user').map((u) => u.text)).toEqual(['one', 'two', 'three']);
  });

  it('a queued slash command is never batched: it goes alone, and a batch stops before it (TF 5.4, 10.12)', async () => {
    H.extraEnv.FAKE_GROK_DELAY_MS = '120';
    scenario('long');
    const id = await grokSession();
    await H.sm.send(id, 'one');
    await H.waitFor(() => state(id)?.phase === 'running', 'the first turn');
    scenario('ok');
    for (const text of ['a', 'b', '/compact', 'c', '/review', '/compact']) await H.sm.send(id, text);
    expect(state(id).queuedMessages?.map((m) => m.text)).toEqual(['a', 'b', '/compact', 'c', '/review', '/compact']);
    await H.waitFor(() => prompts().length === 6 && settled(state(id)) && !state(id).queuedMessages, 'every queued prompt', 20_000);
    expect(prompts()).toEqual([['one'], ['a', 'b'], ['/compact'], ['c'], ['/review'], ['/compact']]);
  });

  it('send now leads the queue and cancels the turn; the cancelled turn\'s end sends it alone, then the rest', async () => {
    H.extraEnv.FAKE_GROK_SLOW_MS = '40';
    scenario('slow');
    const id = await grokSession();
    await H.sm.send(id, 'first');
    await H.waitFor(() => ofKind(id, 'assistant_text').length > 0, 'the slow reply');
    scenario('ok');
    await H.sm.send(id, 'queued');
    await H.sm.send(id, 'right now', { interrupt: true });
    expect(state(id).queuedMessages?.map((m) => [m.text, m.interrupt ?? false])).toEqual([['right now', true], ['queued', false]]);
    await H.waitFor(() => prompts().length === 3 && settled(state(id)), 'the three prompts', 20_000);
    expect(requests('session/cancel')).toHaveLength(1);
    expect(prompts()).toEqual([['first'], ['right now'], ['queued']]);
  });
});

describe('permission cards', () => {
  it('the write card: Allow is allow-once, and the file is written', async () => {
    scenario('write');
    const id = await grokSession();
    await H.sm.send(id, 'write the probe');
    const c = await card(id);
    expect(c).toMatchObject({
      toolName: 'Write', denyEndsTurn: true, toolUseId: expect.any(String),
      suggestions: [{ type: 'acpOption', optionId: 'allow-edits-session', name: 'Yes, allow all edits during this session', destination: 'session' }],
    });
    expect(state(id).phase).toBe('requires_action');
    await H.sm.respondPermission(id, c.requestId, { behavior: 'allow' });
    await H.waitFor(() => ofKind(id, 'turn_result').length === 1 && settled(state(id)), 'the turn');
    expect(readGrokOutcomes(grokHome).map((o) => o.response.result)).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow-once' } }]);
    expect(readGrokOutcomes(grokHome)[0]!.requestId).toBe(0);   // grok's first request id is 0 (TF 10.5)
    expect(fs.readFileSync(path.join(H.repo, 'probe.txt'), 'utf8')).toBe('hi');
    expect(ofKind(id, 'tool_use')[0]).toMatchObject({ name: 'Write', status: 'done' });
  });

  it('Allow for this session sends the -session option; any other lasting answer is refused and the card stays', async () => {
    scenario('write');
    const id = await grokSession();
    await H.sm.send(id, 'write the probe');
    const c = await card(id);
    await expect(H.sm.respondPermission(id, c.requestId, {
      behavior: 'allow', updatedPermissions: [{ type: 'acpOption', optionId: 'allow-always-domain', name: 'x', destination: 'session' }],
    })).rejects.toThrow('Permission update does not match the CLI suggestions');
    expect(state(id).pendingPermissions).toHaveLength(1);
    await H.sm.respondPermission(id, c.requestId, { behavior: 'allow', updatedPermissions: [c.suggestions![0]] });
    await H.waitFor(() => ofKind(id, 'turn_result').length === 1 && settled(state(id)), 'the turn');
    expect(readGrokOutcomes(grokHome).map((o) => o.response.result.outcome.optionId)).toEqual(['allow-edits-session']);
  });

  it('Deny is reject-once and ends the turn; the typed note is queued, shown, and sent as the next message', async () => {
    scenario('write');
    const id = await grokSession();
    await H.sm.send(id, 'write the probe');
    const c = await card(id);
    // A note that is a refused command is refused like a send: nothing answered, the card stays (D12, D26).
    await expect(H.sm.respondPermission(id, c.requestId, { behavior: 'deny', message: '/always-approve' }))
      .rejects.toThrow(grokSlashRefusal('/always-approve')!);
    expect(readGrokOutcomes(grokHome)).toEqual([]);
    expect(state(id).pendingPermissions).toHaveLength(1);
    scenario('ok');
    await H.sm.respondPermission(id, c.requestId, { behavior: 'deny', message: '  Put it in notes.txt instead  ' });
    expect(state(id).pendingPermissions).toEqual([]);
    await H.waitFor(() => prompts().length === 2 && ofKind(id, 'turn_result').length === 2 && settled(state(id)), 'the note\'s turn');
    expect(readGrokOutcomes(grokHome).map((o) => o.response.result.outcome.optionId)).toEqual(['reject-once']);
    expect(prompts()).toEqual([['write the probe'], ['Put it in notes.txt instead']]);
    expect(H.events.some((e) => e.type === 'session.state' && e.state.conversationId === id
      && e.state.queuedMessages?.some((m) => m.text === 'Put it in notes.txt instead'))).toBe(true);
    expect(ofKind(id, 'tool_use')[0]).toMatchObject({ status: 'denied' });
    expect(fs.existsSync(path.join(H.repo, 'probe.txt'))).toBe(false);
  });

  it('a plain Deny queues nothing', async () => {
    scenario('write');
    const id = await grokSession();
    await H.sm.send(id, 'write the probe');
    const c = await card(id);
    await H.sm.respondPermission(id, c.requestId, { behavior: 'deny', message: PLAIN_DENY_MESSAGE });
    await H.waitFor(() => ofKind(id, 'turn_result').length === 1 && settled(state(id)), 'the denied turn');
    expect(prompts()).toEqual([['write the probe']]);
    expect(state(id).queuedMessages).toBeUndefined();
  });

  it('Stop cancels the turn and answers its pending card `cancelled`', async () => {
    scenario('write');
    const id = await grokSession();
    await H.sm.send(id, 'write the probe');
    await card(id);
    await H.sm.interrupt(id);
    expect(state(id).pendingPermissions).toEqual([]);
    await H.waitFor(() => settled(state(id)) && !state(id).pendingPermissions.length && ofKind(id, 'turn_result').length === 1, 'the cancelled turn');
    expect(requests('session/cancel')).toHaveLength(1);
    // The card's answer, after the cancel on the wire (grok already took the cancel as the turn's end, TF 10.12).
    expect(sent().filter((m) => !('method' in m))).toEqual([{ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'cancelled' } } }]);
    expect(state(id).phase).toBe('idle');
  });
});

/** A placeholder Grok session id (a UUIDv7 shape: version 7, variant 8). */
const SID = '00000000-0000-7000-8000-000000000001';

/** A conversation whose only segment is a Grok one with `sid`, as an earlier run left it (nothing on disk unless the test writes it). */
function grokConversation(sid = SID, cwd = H.repo): string {
  const c = H.store.createConversation({ projectId: H.project.id, cwd, permissionMode: 'default', origin: 'app', initialAccountId: grok.id });
  H.store.appendSegment(c.id, {
    provider: 'grok', accountId: grok.id, configDir: null, claudeSessionId: sid, grokCwd: cwd,
    transcriptPath: path.join(grokHome, 'sessions', encodeURIComponent(cwd), sid, 'updates.jsonl'), startedAt: 1,
  });
  return c.id;
}

describe('stop and quit', () => {
  it('Stop sends session/cancel, session/close, then EOF: the process ends, the lock and the home are free', async () => {
    H.extraEnv.FAKE_GROK_SLOW_MS = '40';
    scenario('slow');
    const id = await grokSession();
    await H.sm.send(id, 'keep talking');
    await H.waitFor(() => ofKind(id, 'assistant_text').length > 0, 'the slow reply');
    const pid = state(id).pid!;
    const sid = H.store.getConversation(id)!.segments[0]!.claudeSessionId;
    expect(H.sm.grokHomeBusy(grok)).toBe(true);   // UsageMonitor's homeBusy: no probe beside a live engine (D14)
    expect(H.sm.grokHomeBusy(H.personal)).toBe(false);
    await H.sm.stop(id);
    expect(alive(pid)).toBe(false);
    const tail = sent().map((m) => m.method ?? 'answer').slice(-2);
    expect(tail).toEqual(['session/cancel', 'session/close']);
    expect(state(id).phase).toBe('closed');
    expect(state(id).pid).toBeUndefined();
    expect(H.sm.lock.holder(sid)).toBeUndefined();
    expect(H.sm.grokHomeBusy(grok)).toBe(false);
    expect(H.notifications.filter((n) => n.kind === 'alert')).toEqual([]);   // a stop the owner asked for is no crash
  });

  it('quitting with a turn running and a grok that ignores EOF and SIGTERM finishes in under 9 s (D21)', async () => {
    Object.assign(H.extraEnv, { FAKE_GROK_SLOW_MS: '40', FAKE_GROK_IGNORE_TERM: '1', FAKE_GROK_EOF_EXIT_MS: '60000' });
    scenario('slow');
    const id = await grokSession();
    await H.sm.send(id, 'keep talking');
    await H.waitFor(() => ofKind(id, 'assistant_text').length > 0, 'the slow reply');
    const pid = state(id).pid!;
    const t0 = Date.now();
    await H.sm.dispose();
    const took = Date.now() - t0;
    expect(took).toBeLessThan(9_000);
    expect(alive(pid)).toBe(false);
    expect(sent().map((m) => m.method).filter(Boolean).slice(-2)).toEqual(['session/cancel', 'session/close']);
  }, 15_000);

  it('the crash registry records the engine while it runs and forgets it after', async () => {
    const recorded: [number | undefined, string][] = [];
    const forgotten: (number | undefined)[] = [];
    H.cliRegistry = {
      record: async (pid, binary) => void recorded.push([pid, binary]), forget: async (pid) => void forgotten.push(pid), reapLeftover: async () => false,
    };
    const id = await grokSession();
    await sendAndSettle(id, 'hello', 1);
    const pid = state(id).pid!;
    expect(recorded).toEqual([[pid, FAKE_GROK_BIN]]);
    await H.sm.stop(id);
    await H.waitFor(() => forgotten.includes(pid), 'the registry forgetting it');
  });
});

describe('resume after a restart', () => {
  it('session/resume with the grokCwd byte for byte: a symlinked spelling is never resolved', async () => {
    const link = H.h.path('harbor-link');
    fs.symlinkSync(H.repo, link);
    const id = grokConversation(SID, link);
    // Never written: the folder is missing and nothing of it is in the conversation, so the first send opens it new, with the same id.
    await sendAndSettle(id, 'first', 1);
    expect(requests('session/new').map((m) => m.params)).toEqual([{ cwd: link, mcpServers: [], _meta: { sessionId: SID, yoloMode: false, autoMode: false } }]);
    expect(requests('session/resume')).toEqual([]);
    await H.restart();
    await H.sm.open(id);
    await sendAndSettle(id, 'second', 1);
    expect(requests('session/resume').map((m) => m.params)).toEqual([{ sessionId: SID, cwd: link, mcpServers: [], _meta: { yoloMode: false, autoMode: false } }]);
    expect(requests('session/new')).toHaveLength(1);
    expect(H.store.getConversation(id)!.segments).toHaveLength(1);
    expect(prompts()).toEqual([['first'], ['second']]);
  });

  it('a grok without session/resume falls back to session/load, its replay dropped', async () => {
    const id = await grokSession();
    await sendAndSettle(id, 'first', 1);
    await H.restart();
    const opened = await H.sm.open(id);
    expect(opened.items.filter((i) => i.kind === 'user').map((i) => (i as Extract<ChatItem, { kind: 'user' }>).text)).toEqual(['first']);
    scenario('resume_unsupported');
    await sendAndSettle(id, 'second', 1);
    // The new engine reads the credits once the turn has ended: that request, before the wire is read.
    const sinceStart = () => {
      const methods = sent().map((m) => m.method).filter(Boolean);
      return methods.slice(methods.lastIndexOf('initialize'));
    };
    await H.waitFor(() => sinceStart().includes('_x.ai/billing'), 'the credits after the turn');
    expect(sinceStart()).toEqual(['initialize', 'session/resume', 'session/load', 'session/prompt', '_x.ai/billing']);
    // Live items since the restart: the new turn only, never the replayed 'first' a second time.
    expect(ofKind(id, 'user').map((u) => u.text)).toEqual(['second']);
  });

  it('a session folder gone from the home after something was sent on it is refused: no grok starts, nothing is resumed', async () => {
    const id = await grokSession();
    await sendAndSettle(id, 'first', 1);
    const seg = H.store.getConversation(id)!.segments[0]!;
    await H.restart();
    await H.sm.open(id);   // its history holds 'first'
    fs.rmSync(path.dirname(seg.transcriptPath), { recursive: true });
    const locked = lockedIds();
    const marks = activeMarks();
    await expect(H.sm.send(id, 'second')).rejects.toThrow(`This Grok session is no longer in grok's Grok home. ${GROK_FRESH_SESSION_WAY_ON}`);
    expect(starts()).toHaveLength(1);
    expect(requests('session/new')).toHaveLength(1);
    expect(state(id)).toMatchObject({ phase: 'error', lastError: `This Grok session is no longer in grok's Grok home. ${GROK_FRESH_SESSION_WAY_ON}` });
    // The failed start let go of the id it locked and of the account (spawnGrok's catch: a failed start reports no exit).
    expect(locked()).toEqual([seg.claudeSessionId]);
    expect(H.sm.lock.holder(seg.claudeSessionId)).toBeUndefined();
    expect(marks()).toEqual([true, false]);
  });

  it('a session folder gone after a prompt this run is refused too, with no restart between (D13: sentOn, not only the history)', async () => {
    const id = await grokSession();
    await sendAndSettle(id, 'first', 1);
    const seg = H.store.getConversation(id)!.segments[0]!;
    await H.sm.stop(id);
    fs.rmSync(path.dirname(seg.transcriptPath), { recursive: true });
    await expect(H.sm.send(id, 'second')).rejects.toThrow(`This Grok session is no longer in grok's Grok home. ${GROK_FRESH_SESSION_WAY_ON}`);
    expect(starts()).toHaveLength(1);
    expect(requests('session/new')).toHaveLength(1);
    expect(requests('session/resume')).toEqual([]);
    expect(prompts()).toEqual([['first']]);
  });
});

describe('sign-in and the fail-closed checks', () => {
  it('a signed-out home starts nothing: the account\'s sign-in is lost, said once', async () => {
    fs.rmSync(path.join(grokHome, 'auth.json'));
    const failed: unknown[] = [];
    H.sm.on('auth-failed', (e) => failed.push(e));
    const id = await grokSession();
    const locked = lockedIds();
    const marks = activeMarks();
    await expect(H.sm.send(id, 'hello')).rejects.toThrow('grok needs to sign in again');
    expect(readGrokLog(log)).toEqual([]);
    expect(sent()).toEqual([]);
    expect(failed).toEqual([expect.objectContaining({ accountId: grok.id, conversationId: id })]);
    expect(state(id)).toMatchObject({ phase: 'error', lastError: 'grok needs to sign in again' });
    expect(H.events.filter((e) => e.type === 'notice' && /needs to sign in again/.test(e.message))).toHaveLength(1);
    // The id the start locked (a new one, MuxCode's UUIDv7) and the account are let go: a failed start reports no exit.
    expect(locked()).toEqual([expect.stringMatching(UUID_V7_RE)]);
    expect(H.sm.lock.holder(locked()[0]!)).toBeUndefined();
    expect(marks()).toEqual([true, false]);
    expect(H.store.getConversation(id)!.segments).toEqual([]);
  });

  it('initialize without a cached token: no session/* is sent', async () => {
    setGrokLoggedOut(grokHome, true);
    const id = await grokSession();
    const locked = lockedIds();
    const marks = activeMarks();
    await expect(H.sm.send(id, 'hello')).rejects.toThrow('grok needs to sign in again');
    expect(sent().map((m) => m.method)).toEqual(['initialize']);
    expect(starts()).toHaveLength(1);
    expect(alive(starts()[0]!.pid)).toBe(false);
    expect(locked()).toHaveLength(1);
    expect(H.sm.lock.holder(locked()[0]!)).toBeUndefined();
    expect(marks()).toEqual([true, false]);
  });

  it('grok turning on always-approve by itself stops the session with an error (yolo watch, D12)', async () => {
    scenario('yolo_flip');
    const stops = vi.spyOn(GrokDriver.prototype, 'stop');
    const id = await grokSession();
    await H.sm.send(id, 'hello');
    const s = await H.waitFor(() => (state(id).phase === 'error' && !alive(starts()[0]?.pid) ? state(id) : undefined), 'the stop');
    expect(s.lastError).toBe('Grok turned on always-approve while MuxCode runs this session in Ask, so MuxCode stopped it.');
    expect(requests('session/cancel')).toHaveLength(1);
    // Fail closed: the cancel went out with the fatal, so no stop waits for the cancelled turn's end (SessionManager's runs first).
    expect(stops).toHaveBeenCalled();
    expect(stops.mock.calls.map(([o]) => o.cancelWaitMs)).toEqual(stops.mock.calls.map(() => 0));
  });

  it('/always-approve and any refused command are refused before anything runs, also while a turn runs', async () => {
    const id = await grokSession();
    for (const text of ['/always-approve', '/yolo on', '/auto', '/auto on', '/prefs', '/login', '/import-claude now']) {
      await expect(H.sm.send(id, text)).rejects.toThrow(grokSlashRefusal(text)!);
    }
    expect(starts()).toEqual([]);
    H.extraEnv.FAKE_GROK_SLOW_MS = '40';
    scenario('slow');
    await H.sm.send(id, 'a path is no command: /Users/alex/notes.md');
    await H.waitFor(() => state(id)?.phase === 'running', 'the turn');
    await expect(H.sm.send(id, '/settings')).rejects.toThrow(grokSlashRefusal('/settings')!);
    expect(state(id).queuedMessages).toBeUndefined();
  });

  it('an image @mention is sent as an ACP image block beside the text', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    fs.writeFileSync(path.join(H.repo, 'shot.PNG'), png);
    const id = await grokSession();
    await sendAndSettle(id, 'what is in this?\n\n@shot.PNG', 1);
    expect(requests('session/prompt')[0]!.params.prompt).toEqual([
      { type: 'text', text: 'what is in this?\n\n@shot.PNG' },
      { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
    ]);
  });

  it('a missing image fails the send and adds no prompt', async () => {
    const id = await grokSession();
    await sendAndSettle(id, 'hello', 1);
    await expect(H.sm.send(id, 'look\n\n@missing.png')).rejects.toThrow("Couldn't attach missing.png: the file is not there.");
    expect(requests('session/prompt')).toHaveLength(1);
  });

  it('the Claude-only controls refuse a Grok session with the reason its control shows, and the session runs on', async () => {
    const id = await grokSession();
    await sendAndSettle(id, 'hello', 1);
    const pid = state(id).pid!;
    await expect(H.sm.setUltracode(id, true)).rejects.toThrow(featureUnavailableReason('ultracode', 'grok')!);
    await H.sm.setUltracode(id, false);   // nothing to turn off
    await expect(H.sm.setChrome(id, true)).rejects.toThrow(featureUnavailableReason('chrome', 'grok')!);
    await expect(H.sm.setComputer(id, true)).rejects.toThrow(featureUnavailableReason('computer', 'grok')!);
    await expect(H.sm.setBrowserProfile(id, 'profile-1')).rejects.toThrow(featureUnavailableReason('agentBrowser', 'grok')!);
    await expect(H.sm.stopBackgroundTask(id, 'b00000001')).rejects.toThrow(featureUnavailableReason('backgroundAgents', 'grok')!);
    for (const mode of ['acceptEdits', 'plan', 'auto', 'dontAsk'] as const) {
      await expect(H.sm.setPermissionMode(id, mode)).rejects.toThrow(permissionModeUnavailableReason(mode, 'grok')!);
    }
    // No Claude TUI, no copyable command, no handover to a terminal (D18): the chat keeps running.
    expect(() => H.sm.terminalCommand(id)).toThrow(GROK_NO_TERMINAL);
    await expect(H.sm.releaseForTerminal(id)).rejects.toThrow(GROK_NO_TERMINAL);
    expect(await H.sm.checkChrome(id)).toBeUndefined();
    const c = H.store.getConversation(id)!;
    for (const key of ['ultracode', 'chrome', 'computer', 'browserProfileId'] as const) expect(c[key]).toBeUndefined();
    expect(c.permissionMode).toBe('default');
    expect(alive(pid)).toBe(true);
    await sendAndSettle(id, 'still there?', 2);
    expect(starts()).toHaveLength(1);
    expect(H.log()).toEqual([]);
  });
});

describe('limits, a lost sign-in, a crash', () => {
  it('a confirmed limit: limited, a seven_day block, the segment ends limit_week, the limit item and the alert', async () => {
    scenario('limit');
    const id = await grokSession();
    const s = await sendAndSettle(id, 'go', 1);
    expect(s).toMatchObject({ phase: 'limited', limit: { kind: 'seven_day', accountId: grok.id } });
    expect(H.store.getConversation(id)!.segments[0]!.endReason).toBe('limit_week');
    expect(ofKind(id, 'limit').map((i) => i.block.kind)).toEqual(['seven_day']);
    expect(H.usage.getAll().find((u) => u.accountId === grok.id)?.block?.kind).toBe('seven_day');
    expect(H.usage.getAll().find((u) => u.accountId === grok.id)?.snapshot?.windows).toEqual([expect.objectContaining({ key: 'seven_day', usedPct: 100 })]);
    expect(H.notifications.filter((n) => n.kind === 'alert' && n.conversationId === id)).toHaveLength(1);
    await expect(H.sm.send(id, 'again')).rejects.toThrow(/grok isn't available for new requests/);
  });

  it('an overload is a transient note only: no limit, the segment goes on', async () => {
    scenario('overload');
    const id = await grokSession();
    const s = await sendAndSettle(id, 'go', 1);
    expect(s.phase).toBe('idle');
    expect(s.limit).toBeUndefined();
    expect(H.store.getConversation(id)!.segments[0]!.endReason).toBeUndefined();
    const notes = ofKind(id, 'system_note').filter((n) => n.level === 'warn');
    expect(notes.map((n) => n.text)).toEqual([expect.stringMatching(/overloaded.*\(this account's weekly credits: 40% used\) Send it again in a moment, or continue this session on another account\.$/)]);
    expect(ofKind(id, 'limit')).toEqual([]);
  });

  it('auth lost on a prompt: the sign-in is lost (auth-failed), the segment ends auth, the session is in error', async () => {
    const failed: { accountId: string }[] = [];
    H.sm.on('auth-failed', (e) => failed.push(e));
    const id = await grokSession();
    await sendAndSettle(id, 'hello', 1);
    scenario('auth_lost');
    await H.sm.send(id, 'again');
    const s = await H.waitFor(() => (state(id).phase === 'error' ? state(id) : undefined), 'the failed turn');
    expect(s.lastError).toBe('grok needs to sign in again');
    expect(failed).toEqual([expect.objectContaining({ accountId: grok.id })]);
    expect(H.store.getConversation(id)!.segments[0]!.endReason).toBe('auth');
  });

  it('a reply already streaming when another session on the account lost the sign-in does not clear the mark; a turn answered after it does', async () => {
    const ok: unknown[] = [];
    H.sm.on('auth-ok', (e) => ok.push(e));
    H.sm.on('auth-failed', ({ accountId, reason }) => {
      H.accounts.find((x) => x.id === accountId)!.signInLost = { reason, at: Date.now() };   // what AccountService then reads (§5.6)
    });
    H.extraEnv.FAKE_GROK_SLOW_MS = '40';
    scenario('slow');
    const a = await grokSession();
    await H.sm.send(a, 'keep talking');
    await H.waitFor(() => ofKind(a, 'assistant_text').length > 0, "A's streaming reply");
    // B, on the same account and home, loses the sign-in while A's reply streams on.
    scenario('auth_lost');
    const b = await grokSession();
    await H.sm.send(b, 'hello');
    await H.waitFor(() => state(b)?.phase === 'error', "B's lost sign-in");
    expect(grok.signInLost).toBeDefined();
    expect(state(a).phase).toBe('running');
    await H.sm.interrupt(a);
    await H.waitFor(() => ofKind(a, 'turn_result').length === 1 && settled(state(a)), "A's stopped turn");
    expect(ok).toEqual([]);
    // A turn whose answer came after the failure proves the sign-in again.
    scenario('ok');
    await sendAndSettle(a, 'again', 2);
    expect(ok).toEqual([{ accountId: grok.id, conversationId: a }]);
  });

  it('a turn that failed for another reason leaves what grok said as an error note: no limit, the segment goes on', async () => {
    // A prompt answered with a JSON-RPC error has no turn_completed, so no turn_result: its note and the phase say it ended.
    const failed = async (text: string, notes: number) => {
      await H.sm.send(id, text);
      return H.waitFor(() => (ofKind(id, 'system_note').length === notes && settled(state(id)) ? state(id) : undefined), `the turn "${text}"`);
    };
    scenario('turn_error');
    const id = await grokSession();
    const s = await failed('go', 1);
    expect(s.phase).toBe('idle');
    expect(s.limit).toBeUndefined();
    expect(ofKind(id, 'system_note').map((n) => [n.level, n.text])).toEqual([['error', agentTurnFailedText('Grok', 'Internal error: tool executor panicked')]]);
    expect(ofKind(id, 'limit')).toEqual([]);
    expect(H.store.getConversation(id)!.segments[0]!.endReason).toBeUndefined();
    // Retries grok gave up on at 40 % of the week are a transient note, never this one.
    scenario('retry_exhausted');
    await failed('again', 2);
    expect(ofKind(id, 'system_note').map((n) => n.level)).toEqual(['error', 'warn']);
    expect(ofKind(id, 'limit')).toEqual([]);
    // An ordinary end_turn whose prompt_complete names a failure (empty_response) is a failed turn too, never a quiet success.
    scenario('error_kind');
    await failed('once more', 3);
    expect(ofKind(id, 'system_note').at(-1)).toMatchObject({ level: 'error', text: agentTurnFailedText('Grok', 'the model sent an empty reply (empty_response)') });
    expect(ofKind(id, 'limit')).toEqual([]);
    scenario('ok');
    await sendAndSettle(id, 'and again', 2);
    expect(prompts()).toEqual([['go'], ['again'], ['once more'], ['and again']]);
  });

  it('a crash mid-turn: error with what grok said, the running tool Interrupted, its card gone, the alert', async () => {
    scenario('bash');
    const id = await grokSession();
    await H.sm.send(id, 'run it');
    await card(id);
    const pid = state(id).pid!;
    const sid = H.store.getConversation(id)!.segments[0]!.claudeSessionId;
    process.kill(pid, 'SIGKILL');
    const s = await H.waitFor(() => (state(id).phase === 'error' ? state(id) : undefined), 'the crash');
    expect(s.lastError).toMatch(/^Grok exited unexpectedly \(SIGKILL\)/);
    expect(s.pendingPermissions).toEqual([]);
    expect(ofKind(id, 'tool_use')).toEqual([expect.objectContaining({ name: 'Bash', status: 'error', result: { text: 'Interrupted', isError: true } })]);
    expect(H.notifications.filter((n) => n.kind === 'alert').map((n) => n.body)).toEqual([GROK_CRASH_ALERT]);
    expect(H.sm.lock.holder(sid)).toBeUndefined();
    // The next send resumes the session in a new grok.
    scenario('ok');
    await sendAndSettle(id, 'again', 1);
    expect(requests('session/resume')).toHaveLength(1);
  });

  it('grok exiting by itself mid-turn says so with its stderr', async () => {
    scenario('crash');
    const id = await grokSession();
    await H.sm.send(id, 'go');
    const s = await H.waitFor(() => (state(id).phase === 'error' ? state(id) : undefined), 'the crash');
    expect(s.lastError).toBe('Grok exited unexpectedly (code 1)\nfake-grok: crashed mid-turn');
    expect(ofKind(id, 'assistant_text').every((t) => !t.streaming)).toBe(true);
  });
});

describe('the lock: one writer per Grok session', () => {
  it('refuses a second writer of the same id, before anything starts', async () => {
    const id = grokConversation();
    H.sm.lock.acquire(SID, 'terminal:t1');
    await expect(H.sm.send(id, 'hello')).rejects.toThrow('This session is open in a terminal. Close it first.');
    expect(starts()).toEqual([]);
    H.sm.lock.release(SID, 'terminal:t1');
    await sendAndSettle(id, 'hello', 1);
    const other = grokConversation();
    await expect(H.sm.send(other, 'me too')).rejects.toThrow('This session is already open in MuxCode.');
    expect(starts()).toHaveLength(1);
  });
});

describe('modes, model and effort', () => {
  it('Ask ↔ Bypass restarts grok with the other yoloMode; a stored mode Grok lacks runs as Ask and stays stored', async () => {
    H.settings.allowBypassPermissions = true;
    const id = await grokSession({ permissionMode: 'acceptEdits' });
    await sendAndSettle(id, 'one', 1);
    expect(requests('session/new')[0]!.params._meta).toMatchObject({ yoloMode: false, autoMode: false });
    expect(H.store.getConversation(id)!.permissionMode).toBe('acceptEdits');
    await H.sm.setPermissionMode(id, 'bypassPermissions');
    await H.waitFor(() => requests('session/resume').length === 1 && state(id).phase === 'idle', 'the restart into Bypass');
    expect(requests('session/resume')[0]!.params._meta).toEqual({ yoloMode: true, autoMode: false });
    expect(ofKind(id, 'system_note').map((n) => n.text)).toContain(BYPASS_RESTART_NOTE);
    await sendAndSettle(id, 'two', 2);
    await H.sm.setPermissionMode(id, 'default');
    await H.waitFor(() => requests('session/resume').length === 2 && state(id).phase === 'idle', 'the restart back to Ask');
    expect(requests('session/resume')[1]!.params._meta).toEqual({ yoloMode: false, autoMode: false });
    expect(ofKind(id, 'system_note').map((n) => n.text)).toContain(GROK_BYPASS_LEAVE_NOTE);
    expect(starts()).toHaveLength(3);
  });

  it('a mode change during a turn waits for its end', async () => {
    H.settings.allowBypassPermissions = true;
    H.extraEnv.FAKE_GROK_DELAY_MS = '120';
    scenario('long');
    const id = await grokSession();
    await H.sm.send(id, 'one');
    await H.waitFor(() => state(id)?.phase === 'running', 'the turn');
    await H.sm.setPermissionMode(id, 'bypassPermissions');
    expect(state(id).permissionModePending).toBe(true);
    expect(starts()).toHaveLength(1);
    await H.waitFor(() => requests('session/resume').length === 1 && state(id).phase === 'idle', 'the restart', 20_000);
    expect(requests('session/resume')[0]!.params._meta.yoloMode).toBe(true);
    expect(state(id).permissionModePending).toBeUndefined();
  });

  it('a background shell grok reports holds a mode restart; once it ends the restart runs, with no turn between (R8)', async () => {
    H.settings.allowBypassPermissions = true;
    H.extraEnv.FAKE_GROK_BACKGROUND_MS = '1500';   // the shell ends this long after the answer, outside any turn
    scenario('background');
    const id = await grokSession();
    await sendAndSettle(id, 'start the dev server', 1);
    expect(state(id).backgroundTasks).toEqual({ running: 1, total: 1 });
    await H.sm.setPermissionMode(id, 'bypassPermissions');
    expect(state(id).permissionModePending).toBe(true);
    await H.waitFor(() => ofKind(id, 'system_note').some((n) => n.text === BYPASS_PENDING_BACKGROUND_NOTE), 'the pending note');
    expect(requests('session/resume')).toEqual([]);
    expect(starts()).toHaveLength(1);
    await H.waitFor(() => requests('session/resume').length === 1 && state(id).phase === 'idle', 'the restart', 15_000);
    expect(requests('session/resume')[0]!.params._meta).toEqual({ yoloMode: true, autoMode: false });
    expect(state(id).permissionModePending).toBeUndefined();
    expect(prompts()).toEqual([['start the dev server']]);
  });

  it('leaving Bypass never waits for background work: Grok cannot leave always-approve live, so the restart ends that work (§0 rule 4)', async () => {
    H.settings.allowBypassPermissions = true;
    H.extraEnv.FAKE_GROK_BACKGROUND_MS = '60000';   // a dev server: it would hold a restart for as long as it runs
    scenario('background');
    const id = await grokSession({ permissionMode: 'bypassPermissions' });
    await sendAndSettle(id, 'start the dev server', 1);
    expect(requests('session/new')[0]!.params._meta).toMatchObject({ yoloMode: true });
    expect(state(id).backgroundTasks).toEqual({ running: 1, total: 1 });
    scenario(null);

    // Settings › Allow bypass permissions off: the restart into Ask runs now, and says the background work ends.
    H.settings.allowBypassPermissions = false;
    H.sm.applySettingsChanged();
    await H.waitFor(() => requests('session/resume').length === 1 && state(id).phase === 'idle', 'the restart into Ask', 10_000);
    expect(requests('session/resume')[0]!.params._meta).toEqual({ yoloMode: false, autoMode: false });
    const notes = ofKind(id, 'system_note').map((n) => n.text);
    expect(notes).toContain(GROK_BYPASS_LEAVE_BACKGROUND_NOTE);
    expect(notes).toContain(BYPASS_OFF_NOTE);
    expect(notes).not.toContain(BYPASS_OFF_PENDING_BACKGROUND_NOTE);
    expect(state(id).permissionModePending).toBeUndefined();

    // Picking Ask in the mode menu over background work: the same, at once.
    H.settings.allowBypassPermissions = true;
    await H.sm.setPermissionMode(id, 'bypassPermissions');
    await H.waitFor(() => requests('session/resume').length === 2 && state(id).phase === 'idle', 'the restart into Bypass');
    scenario('background');
    await sendAndSettle(id, 'start it again', 2);
    expect(state(id).backgroundTasks?.running).toBe(1);
    scenario(null);
    await H.sm.setPermissionMode(id, 'default');
    await H.waitFor(() => requests('session/resume').length === 3 && state(id).phase === 'idle', 'the restart back to Ask', 10_000);
    expect(requests('session/resume')[2]!.params._meta).toEqual({ yoloMode: false, autoMode: false });
    expect(ofKind(id, 'system_note').map((n) => n.text)).toContain(GROK_BYPASS_LEAVE_NOTE);
    expect(ofKind(id, 'system_note').filter((n) => n.text === GROK_BYPASS_LEAVE_BACKGROUND_NOTE)).toHaveLength(2);
    expect(prompts()).toEqual([['start the dev server'], ['start it again']]);
  });

  it('Bypass turned off in Settings restarts a Bypass Grok session in Ask: at once when idle, after the turn when one runs', async () => {
    H.settings.allowBypassPermissions = true;
    const id = await grokSession({ permissionMode: 'bypassPermissions' });
    await sendAndSettle(id, 'one', 1);
    expect(requests('session/new')[0]!.params._meta).toMatchObject({ yoloMode: true, autoMode: false });
    H.settings.allowBypassPermissions = false;
    H.sm.applySettingsChanged();
    expect(H.store.getConversation(id)!.permissionMode).toBe('default');
    await H.waitFor(() => requests('session/resume').length === 1 && state(id).phase === 'idle', 'the restart into Ask');
    expect(requests('session/resume')[0]!.params._meta).toEqual({ yoloMode: false, autoMode: false });
    expect(ofKind(id, 'system_note').map((n) => n.text)).toContain(BYPASS_OFF_NOTE);
    expect(state(id).permissionMode).toBe('default');

    // Mid-turn: the pending chip and note, and no restart before the turn's end.
    H.settings.allowBypassPermissions = true;
    await H.sm.setPermissionMode(id, 'bypassPermissions');
    await H.waitFor(() => requests('session/resume').length === 2 && state(id).phase === 'idle', 'the restart into Bypass');
    expect(requests('session/resume')[1]!.params._meta.yoloMode).toBe(true);
    H.extraEnv.FAKE_GROK_DELAY_MS = '120';
    scenario('long');
    await H.sm.send(id, 'two');
    await H.waitFor(() => state(id)?.phase === 'running', 'the turn');
    H.settings.allowBypassPermissions = false;
    H.sm.applySettingsChanged();
    expect(state(id).permissionModePending).toBe(true);
    await H.waitFor(() => ofKind(id, 'system_note').some((n) => n.text === BYPASS_OFF_PENDING_NOTE), 'the pending note');
    expect(requests('session/resume')).toHaveLength(2);
    await H.waitFor(() => requests('session/resume').length === 3 && state(id).phase === 'idle', 'the restart after the turn', 20_000);
    expect(requests('session/resume')[2]!.params._meta).toEqual({ yoloMode: false, autoMode: false });
    expect(ofKind(id, 'turn_result')).toHaveLength(2);
    expect(state(id).permissionModePending).toBeUndefined();
    expect(H.store.getConversation(id)!.permissionMode).toBe('default');
  });

  it('a model and an effort picked while grok starts wait for the start, then go to the open session (D20)', async () => {
    const id = await grokSession();
    // The home's mutex held elsewhere: the engine is the session's (live.agent) but its start waits, the session not open yet.
    let release!: () => void;
    const held = homeMutex.withHome(null, () => new Promise<void>((resolve) => { release = resolve; }));
    const sending = H.sm.send(id, 'one');
    await H.waitFor(() => state(id)?.phase === 'starting' && H.sm.grokHomeBusy(grok), 'the start');
    const picks = Promise.all([H.sm.setModel(id, 'grok-4.6'), H.sm.setEffort(id, 'low')]);
    release();
    await held;
    await picks;
    await sending;
    await H.waitFor(() => ofKind(id, 'turn_result').length === 1 && settled(state(id)), 'the turn');
    const sid = H.store.getConversation(id)!.segments[0]!.claudeSessionId;
    expect(requests('session/set_config_option').map((m) => m.params)).toEqual([
      { sessionId: sid, configId: 'model', value: 'grok-4.6' }, { sessionId: sid, configId: 'reasoning_effort', value: 'low' },
    ]);
    expect(H.store.getConversation(id)!.agentSettings).toEqual({ grok: { model: 'grok-4.6', effort: 'low' } });
    expect(state(id)).toMatchObject({ model: 'grok-4.6', effort: { requested: 'low', applied: 'low' } });
  });

  it('the starting pick rides GROK_CONFIG; a pick mid-session is set_config_option, stored in agentSettings.grok only', async () => {
    const id = await grokSession({ model: 'grok-4.5', effort: 'low' });
    await sendAndSettle(id, 'one', 1);
    expect(starts()[0]!.envKeys).toContain('GROK_CONFIG');
    expect(starts()[0]!.leakedKeys).toEqual([]);
    expect(requests('session/set_config_option')).toEqual([]);
    expect(state(id)).toMatchObject({ model: 'grok-4.5', effort: { requested: 'low', applied: 'low' } });
    expect((await H.sm.listModels(id)).map((m) => m.value)).toEqual(['grok-4.7', 'grok-4.7-build-fast', 'grok-4.6', 'grok-4.5']);
    const commands = (await H.sm.slashCommands(id)).map((c) => c.name);
    expect(commands).toContain('compact');
    for (const refused of ['always-approve', 'auto', 'login', 'logout', 'import-claude', 'settings', 'config']) expect(commands).not.toContain(refused);
    const sid = H.store.getConversation(id)!.segments[0]!.claudeSessionId;
    await H.sm.setModel(id, 'grok-4.6');
    await H.sm.setModel(id, 'grok-4.6');   // the same pick again sends nothing (D20)
    await H.sm.setEffort(id, 'high');
    expect(requests('session/set_config_option').map((m) => m.params)).toEqual([
      { sessionId: sid, configId: 'model', value: 'grok-4.6' }, { sessionId: sid, configId: 'reasoning_effort', value: 'high' },
    ]);
    await expect(H.sm.setModel(id, 'grok-9')).rejects.toThrow("Grok doesn't offer grok-9 on this account");
    await expect(H.sm.setEffort(id, 'max')).rejects.toThrow("Grok's models have no max effort");
    const c = H.store.getConversation(id)!;
    expect(c.agentSettings).toEqual({ grok: { model: 'grok-4.6', effort: 'high' } });
    expect(c.model).toBeUndefined();
    expect(c.effort).toBeUndefined();
    expect(state(id)).toMatchObject({ model: 'grok-4.6', effort: { requested: 'high', applied: 'high' } });
    // With no engine, the account's list and a stored pick.
    await H.sm.stop(id);
    expect((await H.sm.listModels(id)).map((m) => m.value)).toEqual(['grok-4.7', 'grok-4.6', 'grok-4.5']);
    await H.sm.setModel(id, 'grok-4.7');
    expect(H.store.getConversation(id)!.agentSettings).toEqual({ grok: { model: 'grok-4.7', effort: 'high' } });
    expect(requests('session/set_config_option')).toHaveLength(2);
  });
});
