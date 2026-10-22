// GrokDriver against fake-grok (ARCHITECTURE §5.4c; grok design §4, D10-D14, D19-D21, D25-D27, R1; TF 10.3-10.8, 10.12): the exact wire
// it writes (FAKE_GROK_WIRE_LOG), the AgentEvents SessionManager routes, and every start it refuses. Temp HOMEs only; the fake exits 97
// on any rule MuxCode must never break and 3 on a real Grok home.
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { createTranscriptState } from '@shared/transcript/reducer';
import type { AgentEvent, AgentExit } from '../../../src/main/agent/types';
import { GROK_FOLDER_MOVED_WAY_ON, GROK_FRESH_SESSION_WAY_ON, GROK_SIGNED_OUT_TEXT, GrokDriver, GrokStartError, mcpServersOf, type GrokDriverOptions } from '../../../src/main/grok/GrokDriver';
import { HomeMutex } from '../../../src/main/grok/homeMutex';
import { newGrokSessionId } from '../../../src/main/grok/ids';
import { locateGrokUpdatesPath } from '../../../src/main/grok/paths';
import {
  FAKE_GROK_BIN, addGrokHome, fakeGrokEnv, makeTempHome, readGrokLog, readGrokOutcomes, readGrokWire, setGrokBilling, setGrokLoggedOut,
  setGrokScenario, type FakeGrokScenario, type TempHome,
} from '../../fixtures/home.mjs';

// The updates path lookup, the one disk await after the open's answer, passes through; one test holds it until grok has gone.
vi.mock('../../../src/main/grok/paths', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/main/grok/paths')>();
  return { ...actual, locateGrokUpdatesPath: vi.fn(actual.locateGrokUpdatesPath) };
});

let h: TempHome;
let grokHome: string;
let cwd: string;
let log: string;
let wire: string;
const drivers: GrokDriver[] = [];

beforeEach(() => {
  h = makeTempHome({ prefix: 'mgd-' });
  grokHome = addGrokHome(h.home, null).dir;
  cwd = h.path('Projects/harbor');
  mkdirSync(cwd, { recursive: true });
  log = h.path('grok.log');
  wire = h.path('wire.log');
});
afterEach(async () => {
  for (const d of drivers.splice(0)) await d.stop({ cancelWaitMs: 0, graceMs: 0 }).catch(() => undefined);
  h.cleanup();
  vi.restoreAllMocks();
});

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>;
const of = <T extends AgentEvent['type']>(events: AgentEvent[], type: T): Ev<T>[] => events.filter((e): e is Ev<T> => e.type === type);

async function until<T>(fn: () => T | undefined | false, timeout = 8_000): Promise<T> {
  return vi.waitFor(() => {
    const v = fn();
    if (!v) throw new Error('not yet');
    return v;
  }, { timeout, interval: 10 });
}

interface Run { d: GrokDriver; events: AgentEvent[]; exits: AgentExit[]; tx: ReturnType<typeof createTranscriptState> }

function make(o: Partial<GrokDriverOptions> & { extra?: Record<string, string> } = {}): Run {
  const { extra, ...rest } = o;
  const events: AgentEvent[] = [];
  const exits: AgentExit[] = [];
  const tx = createTranscriptState();
  const d = new GrokDriver({
    binary: FAKE_GROK_BIN, configDir: null, home: h.home,
    // Leak bait: none of these may reach grok (D23); fakeGrokEnv's own GROK_* keys are dropped and set again by buildChildEnv.
    baseEnv: {
      ...fakeGrokEnv(h.home), FAKE_GROK_LOG: log, FAKE_GROK_WIRE_LOG: wire, FAKE_GROK_EOF_EXIT_MS: '50', CLAUDE_CONFIG_DIR: '/tmp/x',
      XAI_API_KEY: 'bait-not-a-key', GROK_HOME: '/tmp/bait', OTEL_EXPORTER_OTLP_HEADERS: 'x', CODEX_HOME: '/tmp/c', ...extra,
    },
    accountId: 'g1', mode: 'new', sessionId: newGrokSessionId(), grokCwd: cwd, permissionMode: 'default', allowBypass: false,
    transcript: () => tx, segmentIndex: () => 0, onEvent: (e) => events.push(e), onExit: (e) => exits.push(e),
    mutex: new HomeMutex(), billingIntervalMs: 0, ...rest,
  });
  drivers.push(d);
  return { d, events, exits, tx };
}

async function started(o: Parameters<typeof make>[0] = {}): Promise<Run> {
  const r = make(o);
  await r.d.start();
  return r;
}

let qn = 0;
/** Sends one prompt of `texts` (a part each) and resolves with its turn_ended. */
async function turn(r: Run, ...texts: string[]): Promise<{ end: Ev<'turn_ended'>['end']; echoed: ChatItem[] | undefined }> {
  const n = of(r.events, 'turn_ended').length;
  const echoed = r.d.prompt(r.tx, texts.map((text) => ({ uuid: `q-${++qn}`, text, human: true })), { segmentIndex: 0, now: Date.now() });
  const ended = await until(() => of(r.events, 'turn_ended')[n]);
  return { end: ended.end, echoed };
}

/** Sends without waiting. */
function send(r: Run, ...texts: string[]): string[] {
  const parts = texts.map((text) => ({ uuid: `q-${++qn}`, text, human: true }));
  r.d.prompt(r.tx, parts, { segmentIndex: 0, now: Date.now() });
  return parts.map((p) => p.uuid);
}

const sent = () => readGrokWire(wire);
const methods = () => sent().map((m) => m.method ?? `answer:${m.id}`);
const toolItem = (r: Run) => r.tx.items.find((i): i is Extract<ChatItem, { kind: 'tool_use' }> => i.kind === 'tool_use');
const scenario = (s: FakeGrokScenario) => setGrokScenario(grokHome, s);

describe('start', () => {
  it('a new session: exactly agent --no-leader stdio, no leaked key, our UUIDv7, the exact cwd, yoloMode and autoMode false', async () => {
    const r = await started();
    const sid = r.d.sessionId;
    const [line] = readGrokLog(log);
    expect(line).toMatchObject({ event: 'start', argv: ['agent', '--no-leader', 'stdio'], grokHome: null, leakedKeys: [], autoUpdaterOff: true, compatOff: true });
    expect(line!.envKeys).not.toContain('GROK_CONFIG');   // nothing chosen: the home's own default (D20)
    expect(JSON.stringify(line)).not.toContain('bait-not-a-key');
    expect(methods()).toEqual(['initialize', 'session/new']);
    expect(sent()[0].params).toEqual({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    expect(sent()[1].params).toEqual({ cwd, mcpServers: [], _meta: { sessionId: sid, yoloMode: false, autoMode: false } });
    expect(r.d.launched).toEqual({ yolo: false, auto: false });
    expect(r.d.transcriptPath).toBe(path.join(grokHome, 'sessions', encodeURIComponent(cwd), sid, 'updates.jsonl'));
    expect(of(r.events, 'model')).toEqual([{ type: 'model', model: 'grok-4.7' }]);
    expect(of(r.events, 'effort_applied')).toEqual([{ type: 'effort_applied', effort: 'high' }]);
    expect(of(r.events, 'context')).toContainEqual({ type: 'context', window: 256000 });
    const names = of(r.events, 'commands').at(-1)!.commands.map((c) => c.name);
    expect(names).toContain('compact');
    for (const refused of ['always-approve', 'auto', 'login', 'logout', 'import-claude', 'settings', 'config']) expect(names).not.toContain(refused);
    expect(r.d.models().map((m) => [m.value, m.isDefault ?? false])).toEqual([['grok-4.7', true], ['grok-4.7-build-fast', false], ['grok-4.6', false], ['grok-4.5', false]]);
    expect(of(r.events, 'mcp_servers')).toEqual([{ type: 'mcp_servers', servers: [] }]);   // _x.ai/mcp/servers_updated after the open
    expect(of(r.events, 'notice')).toEqual([]);   // 1.0.62: no version warning
    expect(r.d.exited).toBe(false);
    expect(r.d.pid).toBeGreaterThan(0);
  });

  it('Bypass with the Settings opt-in launches yoloMode true; without it, or any other mode, false (D10)', async () => {
    const a = await started({ permissionMode: 'bypassPermissions', allowBypass: true });
    expect(a.d.launched.yolo).toBe(true);
    expect(sent().find((m) => m.method === 'session/new')!.params._meta).toMatchObject({ yoloMode: true, autoMode: false });
    for (const [permissionMode, allowBypass] of [['bypassPermissions', false], ['acceptEdits', true], ['plan', true]] as const) {
      expect(make({ permissionMode, allowBypass }).d.launched).toEqual({ yolo: false, auto: false });
    }
  });

  it('a signed-out home spawns nothing: auth_failed, then signed_out (D13)', async () => {
    const out = makeTempHome({ prefix: 'mgd-out-' });
    try {
      addGrokHome(out.home, null, { signedIn: false });
      mkdirSync(out.path('w'));
      const r = make({ home: out.home, grokCwd: out.path('w') });
      const err = await r.d.start().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GrokStartError);
      expect((err as GrokStartError).kind).toBe('signed_out');
      expect(r.events).toEqual([{ type: 'auth_failed', text: GROK_SIGNED_OUT_TEXT }]);
      expect(readGrokLog(log)).toEqual([]);
      expect(r.d.exited).toBe(true);
    } finally {
      out.cleanup();
    }
  });

  it('initialize without cached_token: no session/* is sent, the process is ended, signed_out (D13)', async () => {
    setGrokLoggedOut(grokHome, true);
    const r = make();
    const err = await r.d.start().catch((e: unknown) => e);
    expect((err as GrokStartError).kind).toBe('signed_out');
    expect(methods()).toEqual(['initialize']);
    expect(of(r.events, 'auth_failed')).toHaveLength(1);
    expect(r.exits).toEqual([]);   // a failed start rejects; onExit is for an open session
    expect(r.d.exited).toBe(true);
  });

  it('the GROK_CONFIG overlay opens the session on the chosen model and effort: no set_config_option, nothing persisted (TF 10.12)', async () => {
    const r = await started({ model: 'grok-4.5', effort: 'low' });
    expect(readGrokLog(log)[0]).toMatchObject({ leakedKeys: [] });
    expect(readGrokLog(log)[0]!.envKeys).toContain('GROK_CONFIG');
    expect(methods()).toEqual(['initialize', 'session/new']);
    expect(of(r.events, 'model')).toEqual([{ type: 'model', model: 'grok-4.5' }]);
    expect(of(r.events, 'effort_applied')).toEqual([{ type: 'effort_applied', effort: 'low' }]);
    expect(existsSync(path.join(grokHome, '.fake-model'))).toBe(false);
    expect(existsSync(path.join(grokHome, '.fake-effort'))).toBe(false);
  });

  it('a model the account does not offer is dropped with a notice; max is never put in the overlay', async () => {
    const r = await started({ model: 'grok-9', effort: 'max' });
    expect(readGrokLog(log)[0]!.leakedKeys).toEqual([]);
    expect(methods()).toEqual(['initialize', 'session/new']);
    expect(of(r.events, 'notice')).toContainEqual({ type: 'notice', level: 'warn', text: "Grok doesn't offer grok-9 on this account, so this session runs grok-4.7." });
  });

  it('grok answering another session id is followed: a session_id event with its transcript', async () => {
    const other = '0190b000-0000-7000-8000-000000000000';
    const r = await started({ extra: { FAKE_GROK_OTHER_ID: other } });
    expect(r.d.sessionId).toBe(other);
    expect(of(r.events, 'session_id')).toEqual([{ type: 'session_id', sessionId: other, transcriptPath: path.join(grokHome, 'sessions', encodeURIComponent(cwd), other, 'updates.jsonl') }]);
  });

  it('a protocol other than 1 is protocol: no session/* is sent, the process is ended, and no onExit', async () => {
    const r = make({ extra: { FAKE_GROK_PROTOCOL_VERSION: '2' } });
    const err = await r.d.start().catch((e: unknown) => e);
    expect((err as GrokStartError).kind).toBe('protocol');
    expect((err as Error).message).toBe('grok speaks ACP protocol 2; MuxCode speaks 1');
    expect(methods()).toEqual(['initialize']);
    expect(r.exits).toEqual([]);
    expect(r.d.exited).toBe(true);
  });

  it('a missing or non-executable binary is spawn: Node reports both a tick after the spawn, with initialize already sent', async () => {
    const notExecutable = h.path('grok-not-executable');
    writeFileSync(notExecutable, '#!/bin/sh\n', { mode: 0o644 });
    for (const [binary, code] of [[h.path('no-such-grok'), 'ENOENT'], [notExecutable, 'EACCES']] as const) {
      const r = make({ binary });
      const err = await r.d.start().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GrokStartError);
      expect((err as GrokStartError).kind).toBe('spawn');
      expect((err as Error).message).toMatch(/^Could not start grok: /);
      expect((err as Error).message).toContain(code);
      expect(r.exits).toEqual([]);
      expect(r.d.exited).toBe(true);
    }
    expect(readGrokLog(log)).toEqual([]);
  });

  it('another CLI version than 1.0.62 warns once the session is open, and runs (owner decision, TF 10.1)', async () => {
    const r = await started({ extra: { FAKE_GROK_AGENT_VERSION: '1.0.70' } });
    expect(r.d.agentVersion).toBe('1.0.70');
    expect(of(r.events, 'notice')).toEqual([
      { type: 'notice', level: 'warn', text: 'Grok 1.0.70 is not the version MuxCode was tested with (1.0.62); some things may not show as expected.' },
    ]);
    expect((await turn(r, 'hi')).end.isError).toBe(false);
  });

  it('grok gone between the open\'s answer and the ready state: start rejects failed, nothing is reported ready, and no onExit', async () => {
    const actual = await vi.importActual<typeof import('../../../src/main/grok/paths')>('../../../src/main/grok/paths');
    const r = make({ extra: { FAKE_GROK_EXIT_AFTER_OPEN: '1' } });
    // The lookup awaits the disk: hold it until the process is gone, as a slow disk or a home with many session folders would.
    vi.mocked(locateGrokUpdatesPath).mockImplementationOnce(async (...args) => {
      await until(() => r.d.exited);
      return actual.locateGrokUpdatesPath(...args);
    });
    const err = await r.d.start().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GrokStartError);
    expect((err as GrokStartError).kind).toBe('failed');
    expect((err as Error).message).toMatch(/^Grok exited while the session opened/);
    expect(methods()).toEqual(['initialize', 'session/new']);
    expect(of(r.events, 'model')).toEqual([]);
    expect(r.exits).toEqual([]);   // a rejected start reports no onExit (§5.4c)
    expect(r.d.exited).toBe(true);
    expect(r.d.prompt(r.tx, [{ uuid: 'late', text: 'x', human: true }], { segmentIndex: 0, now: 1 })).toBeUndefined();
  });

  it('a missing folder is path_moved before anything runs', async () => {
    const err = await make({ grokCwd: h.path('gone') }).d.start().catch((e: unknown) => e);
    expect((err as GrokStartError).kind).toBe('path_moved');
    expect((err as GrokStartError).message).toBe(`The folder this Grok session runs in moved or was renamed (${h.path('gone')}). ${GROK_FOLDER_MOVED_WAY_ON}`);
    expect(readGrokLog(log)).toEqual([]);
  });

  it('a stop before the start spawns nothing', async () => {
    const r = make();
    await r.d.stop({ cancelWaitMs: 0, graceMs: 0 });
    const err = await r.d.start().catch((e: unknown) => e);
    expect((err as GrokStartError).kind).toBe('stopped');
    expect(readGrokLog(log)).toEqual([]);
  });
});

describe('R1: the Claude permission settings Grok obeys over ACP', () => {
  const settings = (dir: string, file: string, body: unknown) => {
    mkdirSync(path.join(dir, '.claude'), { recursive: true });
    writeFileSync(path.join(dir, '.claude', file), JSON.stringify(body));
  };

  it('an inherited bypass refuses to start while MuxCode runs Ask, and nothing is spawned', async () => {
    settings(h.home, 'settings.json', { permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(*)'] }, env: { API_TOKEN: 'secret-placeholder' } });
    const r = make();
    const err = await r.d.start().catch((e: unknown) => e);
    expect((err as GrokStartError).kind).toBe('inherited_bypass');
    expect((err as Error).message).toContain('~/.claude/settings.json sets permissions.defaultMode to "bypassPermissions"');
    expect((err as Error).message).not.toContain('secret-placeholder');
    expect(readGrokLog(log)).toEqual([]);
    // In Bypass (with the opt-in) it changes nothing, so it runs, with nothing to warn about.
    const bypass = await started({ permissionMode: 'bypassPermissions', allowBypass: true });
    expect(bypass.d.inheritedPermissionMode).toBeUndefined();
  });

  it('a project-level always-approve refuses too; another mode starts, and is the session\'s warning', async () => {
    settings(cwd, 'settings.local.json', { permissions: { defaultMode: 'always-approve' } });
    expect(((await make().d.start().catch((e: unknown) => e)) as GrokStartError).kind).toBe('inherited_bypass');
    settings(cwd, 'settings.local.json', { permissions: { defaultMode: 'plan' } });
    settings(h.home, 'settings.local.json', { permissions: { defaultMode: 'acceptEdits' } });
    const r = await started();
    expect(r.d.inheritedPermissionMode).toEqual({ mode: 'plan', source: 'project' });
    expect(of(r.events, 'notice')).toEqual([]);
    const plain = await started({ sessionId: newGrokSessionId(), grokCwd: h.home });
    expect(plain.d.inheritedPermissionMode).toEqual({ mode: 'acceptEdits', source: 'user' });
  });
});

describe('turns', () => {
  it('ok: one prompt of two text blocks, the reply streamed through the reducer, the turn ended, the credits reported', async () => {
    const r = await started();
    const { end, echoed } = await turn(r, 'first', 'second');
    const prompt = sent().find((m) => m.method === 'session/prompt')!;
    expect(prompt.params).toEqual({ sessionId: r.d.sessionId, prompt: [{ type: 'text', text: 'first' }, { type: 'text', text: 'second' }] });
    expect(echoed!.map((i) => [i.kind, i.kind === 'user' ? i.text : ''])).toEqual([['user', 'first'], ['user', 'second']]);
    expect(end).toEqual({ promptIds: [`q-${qn - 1}`, `q-${qn}`], stopReason: 'end_turn', isError: false, answered: true });
    const text = r.tx.items.find((i) => i.kind === 'assistant_text');
    expect(text).toMatchObject({ kind: 'assistant_text', text: 'Echo: first\n\nsecond' });
    expect(text && 'streaming' in text ? text.streaming : undefined).toBeUndefined();
    expect(r.tx.items.some((i) => i.kind === 'turn_result')).toBe(true);
    expect(of(r.events, 'cost')).toEqual([{ type: 'cost', totalUsd: 0.063896 }]);
    expect(of(r.events, 'context')).toContainEqual({ type: 'context', tokens: 14530 });
    const usage = await until(() => of(r.events, 'usage')[0]);
    expect(usage).toMatchObject({ type: 'usage', subscriptionType: 'SuperGrok', windows: [{ key: 'seven_day', label: 'Weekly credits', usedPct: 12 }] });
    expect(methods().filter((m) => m === '_x.ai/billing')).toHaveLength(1);
  });

  it('long: the chunks stream (not urgent) into one item', async () => {
    scenario('long');
    const r = await started();
    await turn(r, 'tell me');
    const streamed = of(r.events, 'items').filter((e) => e.changed.some((i) => i.kind === 'assistant_text' && i.streaming));
    expect(streamed.length).toBeGreaterThanOrEqual(8);
    expect(streamed.every((e) => !e.urgent)).toBe(true);
    expect(r.tx.items.filter((i) => i.kind === 'assistant_text')).toHaveLength(1);
    // The sign-in proof is the turn's first answer, said once however many chunks follow (§5.6): before the turn's end.
    expect(of(r.events, 'answered')).toHaveLength(1);
    expect(r.events.findIndex((e) => e.type === 'answered')).toBeLessThan(r.events.findIndex((e) => e.type === 'turn_ended'));
  });

  it('the credits are read at most once a minute after turns', async () => {
    const r = await started({ billingIntervalMs: 60_000 });
    await turn(r, 'one');
    await until(() => of(r.events, 'usage')[0]);
    await turn(r, 'two');
    await new Promise((res) => setTimeout(res, 100));
    expect(methods().filter((m) => m === '_x.ai/billing')).toHaveLength(1);
  });

  it('a refused slash command is refused again here and never sent (D12)', async () => {
    const r = await started();
    expect(() => send(r, '/always-approve on')).toThrow("MuxCode doesn't run /always-approve on Grok sessions: it would approve every tool while MuxCode shows Ask.");
    expect(() => send(r, 'fine', '/login')).toThrow('/login');
    expect(methods()).not.toContain('session/prompt');
  });

  it('slow + interrupt: session/cancel, and the turn ends cancelled by the user', async () => {
    scenario('slow');
    const r = await started({ extra: { FAKE_GROK_SLOW_MS: '20' } });
    send(r, 'go');
    await until(() => r.tx.items.some((i) => i.kind === 'assistant_text'));
    r.d.interrupt();
    const end = await until(() => of(r.events, 'turn_ended')[0]);
    expect(end.end).toMatchObject({ stopReason: 'cancelled', isError: false, cancelledBy: 'user', answered: true });
    expect(sent().filter((m) => m.method === 'session/cancel')).toEqual([{ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: r.d.sessionId } }]);
  });

  it('title and background are reported', async () => {
    scenario('title');
    const r = await started();
    await turn(r, 'name me');
    expect(of(r.events, 'title')).toEqual([{ type: 'title', title: 'Title: name me' }]);
    scenario('background');
    await turn(r, 'bg');
    expect(of(r.events, 'background')).toContainEqual({ type: 'background', running: 1 });
  });

  it('a turn Grok starts by itself: turn_started, its reply, and its turn_completed ends it with promptIds []', async () => {
    scenario('unprompted');
    const r = await started();
    const { end: prompted } = await turn(r, 'start the build');
    expect(prompted.promptIds).toEqual([`q-${qn}`]);
    const own = await until(() => of(r.events, 'turn_ended')[1]);
    expect(own.end).toEqual({ promptIds: [], stopReason: 'end_turn', isError: false, answered: true });
    const started_ = r.events.findIndex((e) => e.type === 'turn_started');
    expect(of(r.events, 'turn_started')).toHaveLength(1);
    expect(started_).toBeGreaterThan(r.events.indexOf(of(r.events, 'turn_ended')[0]!));
    expect(started_).toBeLessThan(r.events.indexOf(own));
    expect(r.tx.items.some((i) => i.kind === 'assistant_text' && i.text === 'The background build finished: all green.')).toBe(true);
    expect(sent().filter((m) => m.method === 'session/prompt')).toHaveLength(1);
  });

  it('no_access: _x.ai/settings/update allow_access:false is a lost sign-in', async () => {
    scenario('no_access');
    const r = await started();
    await turn(r, 'hi');
    expect(of(r.events, 'auth_failed')).toEqual([{ type: 'auth_failed', text: 'Grok says this account has no access' }]);
  });

  it('login_refused is a lost sign-in with its remedy, reported once; the -32000 after it is never a limit', async () => {
    scenario('login_refused');
    const r = await started();
    const { end } = await turn(r, 'hi');
    expect(of(r.events, 'auth_failed')).toEqual([{ type: 'auth_failed', text: `${GROK_SIGNED_OUT_TEXT} (Run grok login to sign in again.)` }]);
    expect(end).toMatchObject({ stopReason: 'error', isError: true });
    expect(end.limit).toBeUndefined();
    expect(end.transient).toBeUndefined();
  });

  it("the home's MCP servers: `_x.ai/mcp/servers_updated {mcpServers}` (1.0.62's key) reaches mcp_servers, names and status only", async () => {
    const r = await started({ extra: { FAKE_GROK_MCP_SERVERS: JSON.stringify([
      { name: 'docs', status: 'connected', command: '/usr/local/bin/docs-mcp', env: { TOKEN: 'fake-not-a-token' } },
      { name: 'tracker', status: 'Failed', url: 'https://mcp.example.com' }, { status: 'connected' },
    ]) } });
    expect(of(r.events, 'mcp_servers')).toEqual([{ type: 'mcp_servers', servers: [
      { name: 'docs', source: 'unknown', status: 'connected' }, { name: 'tracker', source: 'unknown', status: 'failed' },
    ] }]);
    // The key 1.0.62 sends wins; `servers` is only a fallback for a frame without it.
    expect(mcpServersOf({ mcpServers: [{ name: 'a' }], servers: [{ name: 'b' }] }).map((x) => x.name)).toEqual(['a']);
    expect(mcpServersOf({ servers: [{ name: 'b' }] }).map((x) => x.name)).toEqual(['b']);
    expect(mcpServersOf({ mcpServers: 'nope' })).toEqual([]);
  });

  it('plan_mode: Grok entering plan mode is a warn notice', async () => {
    scenario('plan_mode');
    const r = await started();
    await turn(r, 'plan it');
    expect(of(r.events, 'notice')).toEqual([{ type: 'notice', level: 'warn', text: 'Grok entered plan mode; MuxCode shows it as Ask' }]);
  });

  it('model_switch: a config_option_update moves the model and effort shown, with nothing sent', async () => {
    scenario('model_switch');
    const r = await started();
    await turn(r, 'hi');
    expect(of(r.events, 'model').at(-1)).toEqual({ type: 'model', model: 'grok-4.6' });
    expect(of(r.events, 'effort_applied').at(-1)).toEqual({ type: 'effort_applied', effort: 'low' });
    expect(methods()).not.toContain('session/set_config_option');
  });

  it('auth_lost: -32000 on the prompt is a lost sign-in, never a limit', async () => {
    scenario('auth_lost');
    const r = await started();
    const { end } = await turn(r, 'hi');
    expect(of(r.events, 'auth_failed')).toEqual([{ type: 'auth_failed', text: `${GROK_SIGNED_OUT_TEXT} (Authentication required)` }]);
    expect(end).toMatchObject({ stopReason: 'error', isError: true, answered: false });
    expect(end.limit).toBeUndefined();
    expect(end.transient).toBeUndefined();
  });

  it('crash: the process dies mid-turn; onExit says so with the stderr tail, and no turn end is reported', async () => {
    scenario('crash');
    const r = await started();
    send(r, 'boom');
    const exit = await until(() => r.exits[0]);
    expect(exit).toMatchObject({ code: 1, signal: null, exitedCleanly: false });
    expect(exit.crashText).toMatch(/^Grok exited unexpectedly \(code 1\)\n/);
    expect(exit.crashText).toContain('crashed mid-turn');
    expect(of(r.events, 'turn_ended')).toEqual([]);
    expect(r.d.exited).toBe(true);
    expect(r.d.prompt(r.tx, [{ uuid: 'late', text: 'x', human: true }], { segmentIndex: 0, now: 1 })).toBeUndefined();
  });

  it('an exit seen before its close: a prompt sent then stays the running turn, and the exit is mid-turn, never clean', async () => {
    // Grok exits 0 while a grandchild still holds its pipes: Node reports the exit, the close comes when the pipes do.
    const r = await started({ extra: { FAKE_GROK_EXIT_AFTER_OPEN: '0', FAKE_GROK_HOLD_PIPES_MS: '1500' } });
    const pid = r.d.pid!;
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;   // reaped: Node has emitted 'exit'
      }
    });
    expect(r.d.exited).toBe(false);
    send(r, 'hi');
    const exit = await until(() => r.exits[0]);
    expect(exit).toMatchObject({ code: 0, signal: null, exitedCleanly: false });
    expect(exit.crashText).toMatch(/^Grok exited unexpectedly \(code 0\)/);
    expect(of(r.events, 'turn_ended')).toEqual([]);
    expect(methods()).not.toContain('session/prompt');
  });
});

describe('limits (TF 10.8: billing confirms, R3)', () => {
  it('limit: billing at 100 % makes a seven_day block reset at the period end', async () => {
    scenario('limit');
    const endMs = Date.UTC(2026, 9, 27, 0, 0, 0);
    setGrokBilling(grokHome, { pct: 100, endMs });
    const r = await started();
    const { end } = await turn(r, 'hi');
    expect(end.limit).toMatchObject({ accountId: 'g1', kind: 'seven_day', scope: 'account', resetsAt: endMs, message: 'Weekly Grok credits used up' });
    expect(end.isError).toBe(true);
    expect(end.transient).toBeUndefined();
    expect(end.errorText).toBe('You’ve hit the rate limit for your plan. Upgrade your account or try again later.');
    // The confirmation was the turn's credits read: one billing call, and its window reported.
    expect(methods().filter((m) => m === '_x.ai/billing')).toHaveLength(1);
    expect(of(r.events, 'usage')[0]!.windows).toEqual([{ key: 'seven_day', label: 'Weekly credits', usedPct: 100, resetsAt: endMs }]);
  });

  it('overload: the same candidate with credits left is transient, with what Grok said', async () => {
    scenario('overload');
    const r = await started();
    const { end } = await turn(r, 'hi');
    expect(end.limit).toBeUndefined();
    expect(end).toMatchObject({ transient: true, isError: true, stopReason: 'end_turn' });
    expect(end.errorText).toBe("Grok is temporarily overloaded. Please try again in a moment. (HTTP 529). (this account's weekly credits: 40% used)");
  });

  it('retried: a retry grok recovered from is no limit on a turn that ended normally — no credits check, no error, no transient', async () => {
    setGrokBilling(grokHome, { pct: 100 });
    const r = await started({ billingIntervalMs: 60_000 });
    await turn(r, 'one');
    await until(() => of(r.events, 'usage')[0]);   // the minute's credits read
    scenario('retried');
    const { end } = await turn(r, 'hi');
    expect(end).toEqual({ promptIds: [`q-${qn}`], stopReason: 'end_turn', isError: false, answered: true });
    expect(methods().filter((m) => m === '_x.ai/billing')).toHaveLength(1);   // no confirmation was asked for
    expect(r.tx.items.filter((i) => i.kind === 'assistant_text').at(-1)).toMatchObject({ text: 'Echo: hi' });
  });

  it('retry_exhausted: the retry flag alone makes a failed turn a candidate', async () => {
    scenario('retry_exhausted');
    const endMs = Date.UTC(2026, 9, 27, 0, 0, 0);
    setGrokBilling(grokHome, { pct: 100, endMs });
    const r = await started();
    const { end } = await turn(r, 'hi');
    expect(end).toMatchObject({ stopReason: 'error', isError: true, limit: { kind: 'seven_day', scope: 'account', resetsAt: endMs } });
    expect(end.errorText).toBe('Internal error: upstream request failed after 8 attempts');
  });

  it('limit_kind: a limit-shaped prompt_complete errorKind alone is a candidate, even on an end_turn', async () => {
    scenario('limit_kind');
    setGrokBilling(grokHome, { pct: 40 });
    const r = await started();
    const { end } = await turn(r, 'hi');
    expect(end).toMatchObject({ stopReason: 'end_turn', isError: true, transient: true });
    expect(end.limit).toBeUndefined();
    expect(end.errorText).toBe("Grok is rate-limited or overloaded for now. Try again in a moment. (this account's weekly credits: 40% used)");
  });

  it('error_kind: a non-limit prompt_complete errorKind on an end_turn is a failed turn with what Grok named, never a success', async () => {
    scenario('error_kind');
    const r = await started();
    const { end } = await turn(r, 'hi');
    expect(end).toMatchObject({ stopReason: 'end_turn', isError: true, errorText: 'the model sent an empty reply (empty_response)' });
    expect(end.limit).toBeUndefined();
    expect(end.transient).toBeUndefined();
    const api = await started({ extra: { FAKE_GROK_ERROR_KIND: 'api' } });
    expect((await turn(api, 'hi')).end).toMatchObject({ isError: true, errorText: "Grok's API returned an error (api)" });
    const odd = await started({ extra: { FAKE_GROK_ERROR_KIND: 'novel_kind' } });
    expect((await turn(odd, 'hi')).end).toMatchObject({ isError: true, errorText: 'Grok reported novel_kind' });
  });

  it('a reply that opens with "Rate limited" in prose is an answer; "Rate limited" as the whole first line is a candidate', async () => {
    const r = await started({ billingIntervalMs: 60_000 });
    await turn(r, 'one');
    await until(() => of(r.events, 'usage')[0]);
    scenario('parrot');
    const prose = await turn(r, 'Rate limited endpoints should back off with jitter.\nHere is how.');
    expect(prose.end).toEqual({ promptIds: [`q-${qn}`], stopReason: 'end_turn', isError: false, answered: true });
    expect(methods().filter((m) => m === '_x.ai/billing')).toHaveLength(1);
    const label = await turn(r, 'Rate limited');
    expect(label.end).toMatchObject({ stopReason: 'end_turn', isError: true, transient: true });
    expect(label.end.errorText).toBe("Rate limited (this account's weekly credits: 12% used)");
    expect(methods().filter((m) => m === '_x.ai/billing')).toHaveLength(2);   // the confirmation is never throttled
  });

  it('a limit candidate whose credits cannot be read is transient too', async () => {
    scenario('limit');
    setGrokBilling(grokHome, { error: 'meter_unavailable' });
    const r = await started();
    const { end } = await turn(r, 'hi');
    expect(end.limit).toBeUndefined();
    expect(end.transient).toBe(true);
    expect(of(r.events, 'usage')).toEqual([]);
  });
});

describe('permissions', () => {
  it('write: the id-0 request is a card; Allow once answers allow-once; the session option is the only suggestion (D27)', async () => {
    scenario('write');
    const r = await started();
    send(r, 'write probe.txt');
    const ask = await until(() => of(r.events, 'ask')[0]);
    const file = path.join(cwd, 'probe.txt');
    expect(ask.fromAgent).toBe(false);
    expect(ask.request.fromSubagent).toBeUndefined();
    expect(ask.request).toMatchObject({
      toolName: 'Write', input: { file_path: file, content: 'hi' }, title: `Write \`${file}\``, denyEndsTurn: true,
      suggestions: [{ type: 'acpOption', optionId: 'allow-edits-session', name: 'Yes, allow all edits during this session', destination: 'session' }],
    });
    expect(ask.request.requestId).toMatch(/^acp-\d+-1$/);
    expect(ask.request.toolUseId).toBe(toolItem(r)!.toolUseId);
    r.d.answer(ask.request.requestId, { kind: 'allow_once' });
    const end = await until(() => of(r.events, 'turn_ended')[0]);
    expect(end.end).toMatchObject({ stopReason: 'end_turn', isError: false });
    expect(sent().find((m) => m.id === 0 && m.method === undefined)).toEqual({ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } });
    expect(readFileSync(file, 'utf8')).toBe('hi');
    expect(toolItem(r)).toMatchObject({ name: 'Write', status: 'done' });
    // The session option: the next write in this session asks nothing.
    send(r, 'again');
    const second = await until(() => of(r.events, 'ask')[1]);
    r.d.answer(second.request.requestId, { optionId: 'allow-edits-session' });
    await until(() => of(r.events, 'turn_ended')[1]);
    await turn(r, 'and again');
    expect(of(r.events, 'ask')).toHaveLength(2);
    expect(readGrokOutcomes(grokHome).map((x) => x.response.result.outcome.optionId)).toEqual(['allow-once', 'allow-edits-session']);
  });

  it('Deny is reject-once: the turn ends cancelled by the rejection, the call shows denied (D26)', async () => {
    scenario('write');
    const r = await started();
    send(r, 'write');
    const ask = await until(() => of(r.events, 'ask')[0]);
    r.d.answer(ask.request.requestId, { kind: 'reject_once' });
    const { end } = await until(() => of(r.events, 'turn_ended')[0]);
    expect(end).toMatchObject({ stopReason: 'cancelled', isError: false, cancelledBy: 'permission_rejected' });
    expect(toolItem(r)!.status).toBe('denied');
    expect(r.tx.items.some((i) => i.kind === 'system_note' && i.text === 'Grok stopped this turn because a tool was denied.')).toBe(true);
    expect(() => r.d.answer(ask.request.requestId, { kind: 'allow_once' })).toThrow('Grok is not waiting on this permission request');
  });

  it('edit: the card and the call are Edit with the strings', async () => {
    mkdirSync(path.join(cwd, 'src'));
    writeFileSync(path.join(cwd, 'src/app.ts'), 'export const a = 1;\n');
    scenario('edit');
    const r = await started();
    send(r, 'edit');
    const ask = await until(() => of(r.events, 'ask')[0]);
    expect(ask.request).toMatchObject({
      toolName: 'Edit', input: { file_path: path.join(cwd, 'src/app.ts'), old_string: 'export const a = 1;', new_string: 'export const a = 1; // edited' },
    });
    r.d.answer(ask.request.requestId, { kind: 'allow_once' });
    await until(() => of(r.events, 'turn_ended')[0]);
    expect(toolItem(r)).toMatchObject({ name: 'Edit', status: 'done' });
  });

  it('bash: a lasting always-option is hidden and refused; Allow once runs it', async () => {
    scenario('bash');
    const r = await started();
    send(r, 'run it');
    const ask = await until(() => of(r.events, 'ask')[0]);
    expect(ask.request).toMatchObject({ toolName: 'Bash', input: { command: 'printf hi', description: 'Print hi' } });
    expect(ask.request.suggestions).toBeUndefined();
    expect(() => r.d.answer(ask.request.requestId, { optionId: 'always-allow' })).toThrow('offers no "always-allow" answer');
    expect(() => r.d.answer(ask.request.requestId, { optionId: 'reject-always' })).toThrow();
    r.d.answer(ask.request.requestId, { kind: 'allow_once' });
    await until(() => of(r.events, 'turn_ended')[0]);
    expect(toolItem(r)).toMatchObject({ name: 'Bash', status: 'done', result: { structured: { stdout: 'hi' } } });
    expect(existsSync(path.join(grokHome, 'sessions', encodeURIComponent(cwd), 'permission.toml'))).toBe(false);
  });

  it('interrupt with a card pending: the card is answered cancelled and withdrawn, the turn ends', async () => {
    scenario('cancelled_outcome');
    const r = await started();
    send(r, 'fetch');
    const ask = await until(() => of(r.events, 'ask')[0]);
    expect(ask.request.toolName).toBe('WebFetch');
    r.d.interrupt();
    expect(of(r.events, 'ask_withdrawn')).toEqual([{ type: 'ask_withdrawn', requestId: ask.request.requestId }]);
    const { end } = await until(() => of(r.events, 'turn_ended')[0]);
    expect(end).toMatchObject({ stopReason: 'cancelled', cancelledBy: 'user' });
    const answers = sent().filter((m) => m.method === undefined && m.id === 0);
    expect(answers).toEqual([{ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'cancelled' } } }]);
  });

  it('interaction_resolved: a card answered elsewhere is withdrawn and answered cancelled, with no interrupt', async () => {
    scenario('resolved_elsewhere');
    const r = await started();
    send(r, 'write');
    const ask = await until(() => of(r.events, 'ask')[0]);
    const withdrawn = await until(() => of(r.events, 'ask_withdrawn')[0]);
    expect(withdrawn).toEqual({ type: 'ask_withdrawn', requestId: ask.request.requestId });
    const { end } = await until(() => of(r.events, 'turn_ended')[0]);
    expect(end.stopReason).toBe('cancelled');
    expect(sent().filter((m) => m.method === 'session/cancel')).toEqual([]);
    expect(sent().filter((m) => m.method === undefined && m.id === 0)).toEqual([{ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'cancelled' } } }]);
    expect(() => r.d.answer(ask.request.requestId, { kind: 'allow_once' })).toThrow('Grok is not waiting on this permission request');
  });

  it("a subagent's request is still a card, labelled and kept past the turn (fromAgent)", async () => {
    scenario('subagent_ask');
    const r = await started();
    send(r, 'delegate');
    const ask = await until(() => of(r.events, 'ask')[0]);
    expect(ask.fromAgent).toBe(true);
    expect(ask.request.fromSubagent).toBe(true);
    r.d.answer(ask.request.requestId, { kind: 'allow_once' });
    await until(() => of(r.events, 'turn_ended')[0]);
  });
});

describe('the yolo watch (D12)', () => {
  it('yolo_flip: Grok reporting always-approve on an Ask session cancels, stops and is fatal', async () => {
    scenario('yolo_flip');
    const r = await started();
    send(r, 'hi');
    const fatal = await until(() => of(r.events, 'fatal')[0]);
    expect(fatal.text).toBe('Grok turned on always-approve while MuxCode runs this session in Ask, so MuxCode stopped it.');
    await until(() => r.exits[0]);
    expect(r.exits[0]!.exitedCleanly).toBe(true);
    const m = methods();
    expect(m.indexOf('session/cancel')).toBeGreaterThan(m.indexOf('session/prompt'));
    expect(m.indexOf('session/close')).toBeGreaterThan(m.indexOf('session/cancel'));
    expect(m.filter((x) => x === 'session/cancel')).toHaveLength(1);
  });

  it('auto_mode: a current_mode_update to Auto-review (never launched, D11) cancels, stops and is fatal', async () => {
    scenario('auto_mode');
    const r = await started();
    send(r, 'hi');
    const fatal = await until(() => of(r.events, 'fatal')[0]);
    expect(fatal.text).toBe('Grok turned on Auto-review, which approves tools without asking, while MuxCode runs this session in Ask, so MuxCode stopped it.');
    await until(() => r.exits[0]);
    expect(methods()).toContain('session/cancel');
    expect(of(r.events, 'notice')).toEqual([]);
  });
});

describe('model and effort mid-session (D20)', () => {
  it('set_config_option with a bare string only when the value differs; it persists in the home (TF 10.5)', async () => {
    const r = await started();
    await r.d.setModel('grok-4.7');
    expect(methods()).not.toContain('session/set_config_option');
    await r.d.setModel('grok-4.6');
    expect(sent().filter((m) => m.method === 'session/set_config_option').map((m) => m.params)).toEqual([
      { sessionId: r.d.sessionId, configId: 'model', value: 'grok-4.6' },
    ]);
    expect(of(r.events, 'model').at(-1)).toEqual({ type: 'model', model: 'grok-4.6' });
    expect(readFileSync(path.join(grokHome, '.fake-model'), 'utf8').trim()).toBe('grok-4.6');
    await expect(r.d.setModel('grok-9')).rejects.toThrow("Grok doesn't offer grok-9");
    expect(await r.d.setEffort('low')).toBe('low');
    expect(await r.d.setEffort('low')).toBe('low');
    expect(await r.d.setEffort(null)).toBe('low');
    await expect(r.d.setEffort('max')).rejects.toThrow('not max');
    expect(sent().filter((m) => m.method === 'session/set_config_option')).toHaveLength(2);
  });
});

describe('resume after a restart', () => {
  async function firstRun(): Promise<string> {
    const r = await started({ model: 'grok-4.5' });
    await turn(r, 'remember this');
    await r.d.stop({ cancelWaitMs: 0, graceMs: 0 });
    return r.d.sessionId;
  }

  it('session/resume with the cwd byte for byte and the mode flags; history is not replayed', async () => {
    const sid = await firstRun();
    writeFileSync(wire, '');
    const r = await started({ mode: 'resume', sessionId: sid, model: 'grok-4.5' });
    expect(methods()).toEqual(['initialize', 'session/resume']);
    expect(sent()[1].params).toEqual({ sessionId: sid, cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
    expect(r.tx.items).toEqual([]);
    expect(of(r.events, 'background')).toEqual([{ type: 'background', running: 0 }]);
    expect(of(r.events, 'model')).toEqual([{ type: 'model', model: 'grok-4.5' }]);
    await turn(r, 'and now?');
  });

  it("a resume whose model the owner changed meanwhile sets it (the overlay is session/new's only)", async () => {
    const sid = await firstRun();
    writeFileSync(wire, '');
    const r = await started({ mode: 'resume', sessionId: sid, model: 'grok-4.6' });
    expect(methods()).toEqual(['initialize', 'session/resume', 'session/set_config_option']);
    expect(of(r.events, 'model')).toEqual([{ type: 'model', model: 'grok-4.6' }]);
  });

  it('resume_unsupported falls back to session/load and drops its replay (isReplay)', async () => {
    const sid = await firstRun();
    writeFileSync(wire, '');
    scenario('resume_unsupported');
    const r = await started({ mode: 'resume', sessionId: sid });
    expect(methods()).toEqual(['initialize', 'session/resume', 'session/load']);
    expect(sent()[2].params).toEqual({ sessionId: sid, cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
    expect(r.tx.items).toEqual([]);
    expect(of(r.events, 'items')).toEqual([]);
  });

  it('another spelling of the same folder is never substituted, nor sent to grok: path_moved before anything runs (TF 10.4, 10.13)', async () => {
    const sid = await firstRun();
    const link = h.path('harbor-link');
    symlinkSync(cwd, link);
    expect(realpathSync(link)).toBe(realpathSync(cwd));
    const startsBefore = readGrokLog(log).length;
    writeFileSync(wire, '');
    const err = await make({ mode: 'resume', sessionId: sid, grokCwd: link }).d.start().catch((e: unknown) => e);
    expect((err as GrokStartError).kind).toBe('path_moved');
    expect((err as Error).message).toBe(
      `This Grok session was started in ${cwd}, and Grok resumes a session only from the exact path it started in (not ${link}). ${GROK_FRESH_SESSION_WAY_ON}`);
    expect(readGrokLog(log)).toHaveLength(startsBefore);
    expect(sent()).toEqual([]);
    // The spelling it started with still resumes.
    await started({ mode: 'resume', sessionId: sid });
    expect(methods()).toEqual(['initialize', 'session/resume']);
  });

  it('an id the home does not hold is never resumed or loaded; a never-written segment opens new with the same id', async () => {
    const sid = newGrokSessionId();
    const err = await make({ mode: 'resume', sessionId: sid }).d.start().catch((e: unknown) => e);
    expect((err as GrokStartError).kind).toBe('session_missing');
    expect(readGrokLog(log)).toEqual([]);
    const r = await started({ mode: 'resume', sessionId: sid, transcriptWritten: false });
    expect(methods()).toEqual(['initialize', 'session/new']);
    expect(sent()[1].params._meta.sessionId).toBe(sid);
    expect(r.d.sessionId).toBe(sid);
  });
});

describe('stop (D21)', () => {
  it('idle: session/close, then EOF; a clean exit', async () => {
    const r = await started();
    await r.d.stop({ cancelWaitMs: 2_000, graceMs: 2_000 });
    expect(methods()).toEqual(['initialize', 'session/new', 'session/close']);
    expect(r.exits).toEqual([expect.objectContaining({ code: 0, exitedCleanly: true })]);
    expect(r.d.exited).toBe(true);
  });

  it('a turn running: session/cancel, its end, session/close, EOF', async () => {
    scenario('slow');
    const r = await started({ extra: { FAKE_GROK_SLOW_MS: '20' } });
    send(r, 'go');
    await until(() => r.tx.items.some((i) => i.kind === 'assistant_text'));
    const t0 = Date.now();
    await r.d.stop({ cancelWaitMs: 2_000, graceMs: 2_000 });
    expect(Date.now() - t0).toBeLessThan(3_000);
    expect(methods().slice(-2)).toEqual(['session/cancel', 'session/close']);
    expect(of(r.events, 'turn_ended')[0]!.end.stopReason).toBe('cancelled');
    expect(r.exits[0]!.exitedCleanly).toBe(true);
  });

  it('a grok that ignores EOF and SIGTERM is SIGKILLed: a dispose ends within 8.5 s', async () => {
    const r = await started({ extra: { FAKE_GROK_IGNORE_TERM: '1', FAKE_GROK_EOF_EXIT_MS: '60000' } });
    const t0 = Date.now();
    await r.d.stop({ cancelWaitMs: 2_000, graceMs: 2_000 });
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(5_500);   // 4 s grace, then SIGTERM, then SIGKILL 2 s later
    expect(took).toBeLessThan(8_500);
    expect(r.exits[0]).toMatchObject({ signal: 'SIGKILL', exitedCleanly: true });
  }, 15_000);
});
