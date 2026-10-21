// AcpProcess against fake-grok (ARCHITECTURE §5.4b, §7b; TF 10.5, TF 10.12): the exact argv, the handshake, a write turn whose
// permission request is id 0, the D11 refusals never reaching the wire, and the stop sequence. Temp HOMEs only.
import { mkdirSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { JsonRpcId } from '@shared/acp/types';
import { decodeBilling, decodeSessionsChanged, xaiUpdateOf } from '@shared/grok/wire';
import { AcpProcess, AcpRequestError } from '../../../src/main/acp/AcpProcess';
import { GROK_AGENT_ARGS } from '../../../src/main/grok/binary';
import { newGrokSessionId } from '../../../src/main/grok/ids';
import { grokSessionDirExists, locateGrokUpdatesPath } from '../../../src/main/grok/paths';
import {
  FAKE_GROK_BIN, addGrokHome, fakeGrokEnv, makeTempHome, readGrokLog, readGrokUpdates, readGrokWire, setGrokScenario, type TempHome,
} from '../../fixtures/home.mjs';

let h: TempHome;
let grokHome: string;
let cwd: string;
const procs: AcpProcess[] = [];

beforeAll(() => {
  h = makeTempHome({ prefix: 'muxcode-acpgrok-' });
  grokHome = addGrokHome(h.home, null).dir;
  cwd = h.path('Projects/harbor');
  mkdirSync(cwd, { recursive: true });
});
afterEach(async () => {
  for (const p of procs.splice(0)) {
    p.kill('SIGKILL');
    await p.waitForExit(1000);
  }
  setGrokScenario(grokHome, null);
  vi.restoreAllMocks();
});
afterAll(() => h.cleanup());

let n = 0;
function start(onRequest?: (p: AcpProcess, method: string, id: JsonRpcId, params: any) => 'handled' | 'unhandled') {
  const log = h.path(`grok-${++n}.log`);
  const wire = h.path(`wire-${n}.log`);
  const notes: { method: string; params: any }[] = [];
  let proc: AcpProcess;
  proc = AcpProcess.spawn({
    binary: FAKE_GROK_BIN,
    args: [...GROK_AGENT_ARGS],
    cwd,
    env: fakeGrokEnv(h.home, { extra: { FAKE_GROK_LOG: log, FAKE_GROK_WIRE_LOG: wire } }),
    name: 'grok',
    onNotification: (method, params) => notes.push({ method, params }),
    onRequest: onRequest ? (method, id, params) => onRequest(proc, method, id, params) : undefined,
  });
  procs.push(proc);
  return { p: proc, notes, log, wire };
}

/** The rejection of `pr`; a resolution fails the test. */
async function rejection(pr: Promise<unknown>): Promise<AcpRequestError> {
  try {
    await pr;
  } catch (e) {
    return e as AcpRequestError;
  }
  throw new Error('expected a rejection');
}

const OPEN = (sessionId: string) => ({ cwd, mcpServers: [], _meta: { sessionId, yoloMode: false, autoMode: false } });

describe('AcpProcess over fake-grok', () => {
  it('runs exactly agent --no-leader stdio with no leaked keys, and the handshake answers', async () => {
    const { p, log } = start();
    const init = await p.request<any>('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    expect(init.protocolVersion).toBe(1);
    expect(init._meta.defaultAuthMethodId).toBe('cached_token');
    const billing = decodeBilling(await p.request('_x.ai/billing', {}, 15_000));
    expect(billing?.periodType).toBe('USAGE_PERIOD_TYPE_WEEKLY');
    const [line] = readGrokLog(log);
    expect(line).toMatchObject({ event: 'start', argv: ['agent', '--no-leader', 'stdio'], grokHome: null, leakedKeys: [], autoUpdaterOff: true, compatOff: true });
    expect(await p.stop({ graceMs: 4000 })).toEqual({ code: 0, signal: null });
  });

  it('a write turn: the agent\'s request id 0 answered reject-once ends the turn cancelled / PermissionRejected', async () => {
    setGrokScenario(grokHome, 'write');
    const asked: JsonRpcId[] = [];
    const { p, notes, wire } = start((proc, method, id) => {
      if (method !== 'session/request_permission') return 'unhandled';
      asked.push(id);
      proc.respond(id, { outcome: { outcome: 'selected', optionId: 'reject-once' } });
      return 'handled';
    });
    await p.request('initialize', { protocolVersion: 1 });
    const sid = newGrokSessionId();
    const opened = await p.request<any>('session/new', OPEN(sid), 60_000);
    expect(opened.sessionId).toBe(sid);
    expect(await grokSessionDirExists(grokHome, sid)).toBe(true);
    expect(await locateGrokUpdatesPath(grokHome, sid, cwd)).toBe(`${grokHome}/sessions/${encodeURIComponent(cwd)}/${sid}/updates.jsonl`);
    const result = await p.request<any>('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'write probe.txt' }] }, Infinity);
    expect(asked).toEqual([0]);
    expect(result.stopReason).toBe('cancelled');
    expect(result._meta.cancellationCategory).toBe('PermissionRejected');
    expect(readGrokWire(wire).find((m) => m.id === 0)).toEqual({ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } });
    const kinds = notes.map((nt) => xaiUpdateOf(nt.params)?.sessionUpdate).filter(Boolean);
    expect(kinds).toContain('interaction_resolved');
    const changed = notes.filter((nt) => nt.method === '_x.ai/sessions/changed').map((nt) => decodeSessionsChanged(nt.params));
    expect(changed.every((c) => c.upserted.every((u) => u.yolo === false))).toBe(true);
    expect(readGrokUpdates(grokHome, sid).map((l) => l.params.update.sessionUpdate)).toContain('turn_completed');
    expect(await p.stop()).toEqual({ code: 0, signal: null });
  });

  it('an fs request gets -32601 from AcpProcess itself and the turn goes on', async () => {
    setGrokScenario(grokHome, 'fs_request');
    const { p } = start();
    await p.request('initialize', { protocolVersion: 1 });
    const sid = newGrokSessionId();
    await p.request('session/new', OPEN(sid), 60_000);
    const result = await p.request<any>('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'read' }] }, Infinity);
    expect(result.stopReason).toBe('end_turn');
    await p.stop();
  });

  it('every D11 refusal stays off the wire (fake-grok would exit 97 on any of them)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { p, wire, log } = start();
    await p.request('initialize', { protocolVersion: 1 });
    const refusals: [string, object][] = [
      ['authenticate', { methodId: 'grok.com' }],
      ['_x.ai/auth/get_url', {}],
      ['_x.ai/auth/submit_code', { code: 'ABCD-1234' }],
      ['session/new', { cwd, mcpServers: [] }],
      ['session/new', { cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false, systemPromptOverride: 'You are…' } }],
      ['session/resume', { sessionId: newGrokSessionId(), cwd, mcpServers: [], _meta: { yoloMode: false } }],
    ];
    for (const [method, params] of refusals) {
      const err = await rejection(p.request(method, params));
      expect(err).toBeInstanceOf(AcpRequestError);
      expect(err.kind).toBe('not_sent');
    }
    expect(readGrokWire(wire).map((m) => m.method)).toEqual(['initialize']);
    expect(readGrokLog(log).filter((l) => l.event !== 'start')).toEqual([]);
    expect(p.exited).toBe(false);
    await p.stop();
  });

  it('stop() with a turn running: EOF, and fake-grok exits 0 without answering the prompt (TF 10.12)', async () => {
    setGrokScenario(grokHome, 'slow');
    const { p } = start();
    await p.request('initialize', { protocolVersion: 1 });
    const sid = newGrokSessionId();
    await p.request('session/new', OPEN(sid), 60_000);
    const prompt = rejection(p.request('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'go' }] }, Infinity));
    expect(await p.stop({ graceMs: 4000 })).toEqual({ code: 0, signal: null });
    expect(await prompt).toMatchObject({ kind: 'exit', method: 'session/prompt' });
  });
});
