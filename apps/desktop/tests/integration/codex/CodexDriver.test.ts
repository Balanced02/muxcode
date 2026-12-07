// CodexDriver against fake-codex, whose shapes are the live capture of TF §13. Temp homes only. The wire log is what MuxCode wrote on stdin.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CODEX_THREAD_BUSY } from '@shared/providers';
import { genericAcpTool, itemsFromAcpLines } from '@shared/transcript/acp';
import { createTranscriptState } from '@shared/transcript/reducer';
import type { AgentEvent, AgentExit } from '../../../src/main/agent/types';
import { CODEX_SIGNED_OUT_TEXT, CODEX_SESSION_OPTION, CodexDriver, CodexStartError, type CodexDriverOptions } from '../../../src/main/codex/CodexDriver';
import { isCodexTranscriptPath } from '../../../src/main/codex/paths';
import { HomeMutex } from '../../../src/main/grok/homeMutex';
import { FAKE_GROK_BIN, makeTempHome, type TempHome } from '../../fixtures/home.mjs';

const FAKE_CODEX_BIN = path.join(path.dirname(FAKE_GROK_BIN), 'fake-codex.mjs');
let h: TempHome;
let cwd: string;
let wire: string;
let log: string;
const drivers: CodexDriver[] = [];

beforeEach(() => {
  h = makeTempHome({ prefix: 'mcx-' });
  cwd = h.path('Projects/harbor');
  mkdirSync(cwd, { recursive: true });
  wire = h.path('wire.log');
  log = h.path('codex.log');
});
afterEach(async () => {
  for (const d of drivers.splice(0)) await d.stop({ cancelWaitMs: 0, graceMs: 0 }).catch(() => undefined);
  h.cleanup();
});

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>;
const of = <T extends AgentEvent['type']>(events: AgentEvent[], type: T): Ev<T>[] => events.filter((e): e is Ev<T> => e.type === type);
const until = <T,>(fn: () => T | undefined | false): Promise<T> => vi.waitFor(() => {
  const v = fn();
  if (!v) throw new Error('not yet');
  return v;
}, { timeout: 8_000, interval: 10 });

function make(o: Partial<CodexDriverOptions> & { extra?: Record<string, string> } = {}) {
  const { extra, ...rest } = o;
  const events: AgentEvent[] = [];
  const exits: AgentExit[] = [];
  const tx = createTranscriptState();
  const d = new CodexDriver({
    binary: FAKE_CODEX_BIN, configDir: null, home: h.home,
    baseEnv: {
      HOME: h.home, USER: 'alex', PATH: `/usr/bin:/bin:${path.dirname(process.execPath)}`, FAKE_CODEX_WIRE_LOG: wire, FAKE_CODEX_LOG: log,
      OPENAI_API_KEY: 'bait-not-a-key', CODEX_HOME: '/tmp/bait', CLAUDE_CONFIG_DIR: '/tmp/claude', ...extra,
    },
    accountId: 'x1', mode: 'new', codexCwd: cwd, sessionsRoot: h.path('userData/codex-sessions'), permissionMode: 'default', allowBypass: false,
    transcript: () => tx, segmentIndex: () => 0, onEvent: (e) => events.push(e), onExit: (e) => exits.push(e), mutex: new HomeMutex(), ...rest,
  });
  drivers.push(d);
  return { d, events, exits, tx };
}
const sent = () => readFileSync(wire, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sentOf = (method: string) => sent().filter((m) => m.method === method);
const parts = (text: string) => [{ uuid: 'p1', text, human: true }];
const send = (r: ReturnType<typeof make>, text = 'ping') => r.d.prompt(r.tx, parts(text), { segmentIndex: 0, now: 1 });
const ended = (r: ReturnType<typeof make>) => until(() => of(r.events, 'turn_ended')[0]);

describe('start', () => {
  it('opens a thread in the exact cwd with Ask policy, and keeps its stream out of the Codex home', async () => {
    const r = make();
    await r.d.start();
    expect(sentOf('thread/start')[0].params).toEqual({ cwd, approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    // The rate-limits read is fire-and-forget after thread/start, so start() can resolve before it reaches the wire log.
    await until(() => sentOf('account/rateLimits/read')[0]);
    expect(sent().map((m) => m.method)).toEqual(['initialize', 'initialized', 'account/read', 'model/list', 'thread/start', 'account/rateLimits/read']);
    const sid = of(r.events, 'session_id')[0]!;
    expect(isCodexTranscriptPath(sid.transcriptPath)).toBe(true);
    expect(sid.transcriptPath.startsWith(h.path('userData/codex-sessions'))).toBe(true);
    expect(existsSync(path.join(h.home, '.codex'))).toBe(false);
    expect(r.d.models().map((m) => [m.value, m.supportedEffortLevels])).toEqual([['gpt-test-sol', ['low', 'high']], ['gpt-test-luna', ['medium']]]);
    const start = JSON.parse(readFileSync(log, 'utf8').trim());
    expect(start.argv).toEqual(['app-server']);
    expect(start.env).toEqual({ codexHome: null, hasOpenaiKey: false, claudeConfigDir: null });
  });

  it('Bypass with the Settings opt-in opens never + danger-full-access; without it, Ask', async () => {
    const on = make({ permissionMode: 'bypassPermissions', allowBypass: true });
    await on.d.start();
    expect(on.d.launched.yolo).toBe(true);
    expect(sentOf('thread/start')[0].params).toMatchObject({ approvalPolicy: 'never', sandbox: 'danger-full-access' });
    const off = make({ permissionMode: 'bypassPermissions', allowBypass: false });
    await off.d.start();
    expect(sentOf('thread/start')[1].params).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
  });

  it('a signed-out home gets no thread: auth_failed and signed_out (TF 13.5)', async () => {
    const r = make({ extra: { FAKE_CODEX_SIGNED_OUT: '1' } });
    await expect(r.d.start()).rejects.toMatchObject({ kind: 'signed_out' });
    expect(of(r.events, 'auth_failed')[0]!.text).toBe(CODEX_SIGNED_OUT_TEXT);
    expect(sentOf('thread/start')).toEqual([]);
  });

  it('a thread another client holds says so, and never opens a new one (TF 13.7)', async () => {
    const r = make({ mode: 'resume', sessionId: 'kept', extra: { FAKE_CODEX_BUSY: '1' } });
    const e = await r.d.start().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CodexStartError);
    expect(e).toMatchObject({ kind: 'busy', message: CODEX_THREAD_BUSY });
    expect(sentOf('thread/start')).toEqual([]);
  });

  it('never sends a token request or a system prompt, whatever the session does', async () => {
    const r = make({ extra: { FAKE_CODEX_TURN: 'reply' } });
    await r.d.start();
    send(r);
    await ended(r);
    const lines = readFileSync(wire, 'utf8');
    for (const banned of ['getAuthStatus', 'includeToken', 'baseInstructions', 'developerInstructions', 'rateLimitResetCredit']) expect(lines).not.toContain(banned);
  });
});

describe('turns', () => {
  it('streams a reply into the transcript, logs it, and a reload reads the same', async () => {
    const r = make();
    await r.d.start();
    send(r);
    const { end } = await ended(r);
    expect(end).toMatchObject({ stopReason: 'end_turn', isError: false, answered: true, promptIds: ['p1'] });
    expect(r.tx.items.map((i) => i.kind)).toEqual(['user', 'assistant_text', 'turn_result']);
    expect(of(r.events, 'context').at(-1)).toMatchObject({ tokens: 90, window: 258000 });
    await until(() => readFileSync(r.d.transcriptPath!, 'utf8').includes('turn_completed'));
    const lines = readFileSync(r.d.transcriptPath!, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const items = itemsFromAcpLines(lines, { segmentIndex: 0, sessionId: r.d.sessionId, normaliseTool: genericAcpTool, agentName: 'Codex' });
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant_text', 'turn_result']);
  });

  it('reports the limit windows at start and after a turn, in ms, keeping the plan', async () => {
    const r = make();
    await r.d.start();
    await until(() => of(r.events, 'usage')[0]);
    expect(of(r.events, 'usage')[0]).toMatchObject({ subscriptionType: 'pro', windows: [{ key: 'seven_day', usedPct: 11, resetsAt: 1794392230000 }] });
    send(r);
    await ended(r);
    expect(of(r.events, 'usage').at(-1)!.windows[0]!.usedPct).toBe(12);
  });

  it('sends a changed model and effort on the next turn, with no restart (TF 13.8)', async () => {
    const r = make();
    await r.d.start();
    await r.d.setModel('gpt-test-luna');
    await r.d.setEffort('medium');
    send(r);
    await ended(r);
    expect(sentOf('turn/start')[0].params).toMatchObject({ model: 'gpt-test-luna', effort: 'medium' });
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('sends an image @mention as a localImage path, and refuses an unreadable one before the turn', async () => {
    const r = make();
    await r.d.start();
    writeFileSync(path.join(cwd, 'shot.png'), Buffer.from('iVBORw0KGgo=', 'base64'));
    send(r, 'look\n\n@shot.png');
    await ended(r);
    expect(sentOf('turn/start')[0].params.input.at(-1)).toEqual({ type: 'localImage', path: path.join(cwd, 'shot.png') });
    expect(() => send(r, 'look\n\n@gone.png')).toThrow(/Couldn't attach gone\.png/);
    expect(sentOf('turn/start')).toHaveLength(1);
  });

  it('refuses a command that reads as a change to approvals, before the turn', async () => {
    const r = make();
    await r.d.start();
    expect(() => send(r, '/approvals never')).toThrow(/doesn't run \/approvals/);
    expect(sentOf('turn/start')).toEqual([]);
  });

  it('an interrupt ends the turn as cancelled by the owner', async () => {
    const r = make({ extra: { FAKE_CODEX_TURN: 'hold' } });
    await r.d.start();
    send(r);
    await until(() => sentOf('turn/start').length > 0);
    await until(() => r.tx.items.length > 0);
    await new Promise((x) => setTimeout(x, 50));
    r.d.interrupt();
    expect((await ended(r)).end).toMatchObject({ stopReason: 'cancelled', cancelledBy: 'user', isError: false });
  });

  it.each([
    ['unauthorized', { stopReason: 'error' }, true],
    ['overloaded', { stopReason: 'error', transient: true }, false],
  ])('a failed turn: %s', async (mode, want, auth) => {
    const r = make({ extra: { FAKE_CODEX_TURN: mode as string } });
    await r.d.start();
    send(r);
    expect((await ended(r)).end).toMatchObject(want as object);
    expect(of(r.events, 'auth_failed').length > 0).toBe(auth);
  });

  it('a usage limit is the account\'s block, on its window, with its reset', async () => {
    const r = make({ extra: { FAKE_CODEX_TURN: 'limit' } });
    await r.d.start();
    send(r);
    expect((await ended(r)).end.limit).toMatchObject({ accountId: 'x1', kind: 'seven_day', scope: 'account', resetsAt: 1794392230000 });
  });
});

describe('cards', () => {
  const firstAsk = (r: ReturnType<typeof make>, n = 0) => until(() => of(r.events, 'ask')[n]);

  it('a declined command goes on to the end of the turn (TF 13.9)', async () => {
    const r = make({ extra: { FAKE_CODEX_TURN: 'approve' } });
    await r.d.start();
    send(r);
    const { request } = await firstAsk(r);
    expect(request).toMatchObject({ toolName: 'mkdir out', input: { command: 'mkdir out' }, toolUseId: 'exec-1' });
    expect(request.suggestions).toBeUndefined();   // only a lasting amendment was listed: nothing session-scoped to offer
    r.d.answer(request.requestId, { kind: 'reject_once' });
    expect((await ended(r)).end.stopReason).toBe('end_turn');
    expect(sent().find((m) => m.result)?.result).toEqual({ decision: 'decline' });
    expect(r.tx.items.find((i) => i.kind === 'tool_use')).toMatchObject({ name: 'mkdir out', result: { isError: true } });
  });

  it('an accepted command then asks for the edit, which offers session scope; a lasting answer is refused', async () => {
    const r = make({ extra: { FAKE_CODEX_TURN: 'approve' } });
    await r.d.start();
    send(r);
    r.d.answer((await firstAsk(r)).request.requestId, { kind: 'allow_once' });
    const edit = (await firstAsk(r, 1)).request;
    expect(edit.suggestions).toMatchObject([{ optionId: CODEX_SESSION_OPTION, destination: 'session' }]);
    expect(() => r.d.answer(edit.requestId, { optionId: 'acceptWithExecpolicyAmendment' })).toThrow(/offers no/);
    r.d.answer(edit.requestId, { optionId: CODEX_SESSION_OPTION });
    await ended(r);
    expect(sent().filter((m) => m.result).map((m) => m.result.decision)).toEqual(['accept', CODEX_SESSION_OPTION]);
    const tools = r.tx.items.filter((i) => i.kind === 'tool_use');
    expect(tools).toHaveLength(2);
  });

  it('an interrupt withdraws an open card with cancel', async () => {
    const r = make({ extra: { FAKE_CODEX_TURN: 'approve' } });
    await r.d.start();
    send(r);
    await firstAsk(r);
    r.d.interrupt();
    await until(() => of(r.events, 'ask_withdrawn')[0]);
    await until(() => sent().some((m) => m.result));
    expect(sent().find((m) => m.result)?.result).toEqual({ decision: 'cancel' });
  });
});
