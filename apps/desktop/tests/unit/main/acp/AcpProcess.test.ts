// AcpProcess: JSON-RPC 2.0 over NDJSON — our ids, the agent's ids (0 included, strings), out-of-order answers, timeouts and late answers,
// -32601 for what MuxCode does not handle, framing, the stderr ring, exit, the D11 refusals and the stop sequence
// (ARCHITECTURE §5.4b, TF 10.5, TF 10.12). Uses a tiny scripted agent run with this node binary (no grok involved).
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACP_DEFAULT_REQUEST_TIMEOUT_MS, ACP_EXIT_GRACE_MS, AcpProcess, AcpRequestError, acpRefusal,
} from '../../../../src/main/acp/AcpProcess';
import { KILL_ESCALATION_MS, STDERR_RING_BYTES } from '../../../../src/main/claude/ClaudeProcess';
import { makeTempDir } from '../../../fixtures/home.mjs';

const tmp = makeTempDir('muxcode-acp-');
const SCRIPT = path.join(tmp, 'scripted-agent.mjs');
writeFileSync(SCRIPT, String.raw`
import fs from 'node:fs';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const raw = (s) => process.stdout.write(s);
const ok = (id, result) => out({ jsonrpc: '2.0', id, result });
const wire = process.env.WIRE;
if (process.env.IGNORE_TERM === '1') process.on('SIGTERM', () => {});
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); onLine(line); }
});
process.stdin.on('end', () => { if (process.env.IGNORE_EOF === '1') setInterval(() => {}, 1000); else process.exit(0); });
function onLine(line) {
  if (wire) fs.appendFileSync(wire, line + '\n');
  const m = JSON.parse(line);
  if (m.method === undefined) return out({ jsonrpc: '2.0', method: 'seen_response', params: { line } });
  const { id, method, params } = m;
  switch (method) {
    case 'echo': return ok(id, { got: m });
    case 'null_result': return ok(id, null);
    case 'null_error': return out({ jsonrpc: '2.0', id, result: { fine: true }, error: null });
    case 'fail': return out({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params', data: { why: 'bad' } } });
    case 'hang': return;
    case 'delay': return setTimeout(() => ok(id, { ms: params.ms }), params.ms);
    case 'ask0': raw(process.env.ASK0_LINE + '\n'); return ok(id, { asked: true });
    case 'ask_string': out({ jsonrpc: '2.0', id: 'req-a', method: 'session/request_permission', params: { sessionId: 's' } }); return ok(id, {});
    case 'ask_fs': out({ jsonrpc: '2.0', id: 7, method: 'fs/read_text_file', params: { path: '/tmp/x' } }); return ok(id, {});
    case 'notify':
      out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk' } } });
      out({ jsonrpc: '2.0', id: null, method: '_x.ai/sessions/changed', params: { upserted: [], removed: ['s'] } });
      return ok(id, {});
    case 'noise':
      raw('this line is not json\n\n\r\n');
      raw('[1,2,3]\n');
      raw('{"jsonrpc":"2.0","hello":"world"}\n');
      raw('{"jsonrpc":"2.0","id":999,"result":{}}\n');
      raw('{"jsonrpc":"2.0","id":"1","result":{}}\n');
      return ok(id, { noisy: true });
    case 'partial': {
      const line = JSON.stringify({ jsonrpc: '2.0', id, result: { text: 'héllo 😀 wörld' } });
      const bytes = Buffer.from(line + '\r\n', 'utf8');
      let at = 0;
      const step = () => { if (at >= bytes.length) return; process.stdout.write(bytes.subarray(at, at + 3)); at += 3; setTimeout(step, 1); };
      return step();
    }
    case 'big': return ok(id, { big: 'x'.repeat(params.n) });
    case 'stderr': process.stderr.write(params.text); return ok(id, {});
    case 'exit': return process.exit(params.code);
    default: return out({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }
}
`);

/** TF 10.5's permission request, byte for byte (its placeholders included): the agent's first request carries id 0. */
const TF_ASK0 = '{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"…","toolCall":{"toolCallId":"call-…-0","kind":"edit","title":"Write `…/probe.txt`","rawInput":{"variant":"Write","file_path":"…/probe.txt","content":"hi"},"_meta":{"x.ai/tool":{"…":"…","input":{"path":"…"}},"x.ai/requestingSessionId":"…"}},"options":[{"optionId":"allow-edits-session","name":"Yes, allow all edits during this session","kind":"allow_always"},{"optionId":"allow-once","name":"Yes","kind":"allow_once"},{"optionId":"reject-once","name":"No, and tell Grok what to do differently","kind":"reject_once"}]}}';
const TF_REPLY0 = '{"jsonrpc":"2.0","id":0,"result":{"outcome":{"outcome":"selected","optionId":"reject-once"}}}';

const procs: AcpProcess[] = [];
afterEach(async () => {
  for (const p of procs.splice(0)) {
    p.kill('SIGKILL');
    await p.waitForExit(1000);
  }
  vi.restoreAllMocks();
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let wireN = 0;
function start(o: {
  env?: Record<string, string>;
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (method: string, id: number | string, params: unknown) => 'handled' | 'unhandled';
  onStderr?: (t: string) => void;
  onExit?: (c: number | null, s: NodeJS.Signals | null) => void;
  binary?: string;
  registry?: { record: (pid: number, binary: string) => Promise<void>; forget: (pid: number) => Promise<void> };
} = {}) {
  const notes: { method: string; params: any }[] = [];
  const wire = path.join(tmp, `wire-${++wireN}.log`);
  const p = AcpProcess.spawn({
    binary: o.binary ?? process.execPath,
    args: [SCRIPT],
    cwd: tmp,
    env: { PATH: '/usr/bin:/bin', HOME: tmp, WIRE: wire, ASK0_LINE: TF_ASK0, ...o.env },
    name: 'grok',
    onNotification: o.onNotification ?? ((method, params) => notes.push({ method, params })),
    onRequest: o.onRequest,
    onStderr: o.onStderr,
    onExit: o.onExit,
    registry: o.registry,
  });
  procs.push(p);
  const wireLines = (): string[] => {
    try {
      return readFileSync(wire, 'utf8').split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };
  return { p, notes, wireLines };
}

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};
/** The rejection of `pr`; a resolution fails the test. */
async function rejection(pr: Promise<unknown>): Promise<AcpRequestError> {
  try {
    await pr;
  } catch (e) {
    return e as AcpRequestError;
  }
  throw new Error('expected a rejection');
}

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('AcpProcess requests', () => {
  it('numbers its own requests 1, 2, 3 … and correlates concurrent answers', async () => {
    const { p, wireLines } = start();
    expect(p.pid).toBeGreaterThan(0);
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => p.request<{ got: any }>('echo', { n })));
    results.forEach((r, i) => expect(r.got).toEqual({ jsonrpc: '2.0', id: i + 1, method: 'echo', params: { n: i + 1 } }));
    expect(wireLines()[0]).toBe('{"jsonrpc":"2.0","id":1,"method":"echo","params":{"n":1}}');
    expect(await p.request('echo')).toEqual({ got: { jsonrpc: '2.0', id: 6, method: 'echo', params: {} } });
    expect(await p.request('null_result')).toBeNull();
    expect(ACP_DEFAULT_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it('settles out-of-order answers by id', async () => {
    const { p } = start();
    const order: number[] = [];
    await Promise.all([60, 10, 35].map((ms) => p.request<{ ms: number }>('delay', { ms }).then((r) => order.push(r.ms))));
    expect(order).toEqual([10, 35, 60]);
  });

  it('rejects with the agent\'s JSON-RPC error verbatim', async () => {
    const { p } = start();
    const err = await rejection(p.request('fail', {}));
    expect(err).toBeInstanceOf(AcpRequestError);
    expect(err).toMatchObject({ kind: 'error', method: 'fail', code: -32602, message: 'Invalid params', data: { why: 'bad' }, requestId: 1 });
    const missing = await rejection(p.request('no/such', {}));
    expect(missing).toMatchObject({ kind: 'error', code: -32601 });
  });

  it('resolves a result that comes with error: null (decoded leniently)', async () => {
    const { p } = start();
    expect(await p.request('null_error')).toEqual({ fine: true });
  });

  it('a timeout sends nothing; the late answer is dropped and noted in the ring', async () => {
    const notes: string[] = [];
    const { p, wireLines } = start({ onNotification: (m) => notes.push(m) });
    const err = await rejection(p.request('delay', { ms: 150 }, 30));
    expect(err).toMatchObject({ kind: 'timeout', method: 'delay', requestId: 1 });
    expect(err.message).toBe('ACP request delay timed out after 30 ms');
    await until(() => p.stderrTail().includes('late answer'));
    expect(p.stderrTail()).toContain('[acp] dropped a late answer to request 1');
    expect(wireLines()).toHaveLength(1);
    expect(notes).toEqual([]);
    expect(await p.request('echo')).toMatchObject({ got: { id: 2 } });
  });

  it('a non-finite, non-positive or too-large timeout means none', async () => {
    const { p } = start();
    for (const ms of [Infinity, 0, -1, 2_147_483_648, Number.NaN]) {
      expect(await p.request('delay', { ms: 40 }, ms)).toEqual({ ms: 40 });
    }
  });

  it('pending requests reject with kind exit when the agent exits; later requests reject at once', async () => {
    const exits: unknown[] = [];
    const { p } = start({ onExit: (c, s) => exits.push([c, s]) });
    const hanging = rejection(p.request('hang', {}));
    void p.request('exit', { code: 3 }).catch(() => undefined);
    const err = await hanging;
    expect(err).toMatchObject({ kind: 'exit', method: 'hang' });
    expect(err.message).toBe('ACP request hang failed: the grok process exited (code 3)');
    expect(exits).toEqual([[3, null]]);
    expect(p.exited).toBe(true);
    expect(await rejection(p.request('echo'))).toMatchObject({ kind: 'exit' });
    expect(p.notify('x')).toBe(false);
  });

  it('params that cannot be serialised reject not_sent and leave nothing pending', async () => {
    const { p, wireLines } = start();
    const err = await rejection(p.request('echo', { n: 10n }));
    expect(err).toMatchObject({ kind: 'not_sent' });
    expect(await p.request('echo', { ok: 1 })).toMatchObject({ got: { id: 2 } });
    expect(wireLines()).toHaveLength(1);
  });

  it('after closeInput nothing is written: request rejects not_sent, notify returns false', async () => {
    const { p } = start({ env: { IGNORE_EOF: '1' } });
    await p.request('echo');
    p.closeInput();
    expect(await rejection(p.request('echo'))).toMatchObject({ kind: 'not_sent' });
    expect(p.notify('session/cancel', { sessionId: 's' })).toBe(false);
  });
});

describe('AcpProcess agent requests and notifications', () => {
  it('TF 10.5\'s permission request with id 0 round-trips to exactly the reply TF recorded', async () => {
    const seen: { method: string; id: unknown; params: any }[] = [];
    const { p, wireLines } = start({ onRequest: (method, id, params) => { seen.push({ method, id, params }); return 'handled'; } });
    await p.request('ask0', {});
    await until(() => seen.length === 1);
    expect(seen[0]).toMatchObject({ method: 'session/request_permission', id: 0 });
    expect(seen[0]!.params.options.map((o: any) => o.optionId)).toEqual(['allow-edits-session', 'allow-once', 'reject-once']);
    expect(p.pendingIncoming()).toEqual([{ id: 0, method: 'session/request_permission' }]);
    expect(p.respond(0, { outcome: { outcome: 'selected', optionId: 'reject-once' } })).toBe(true);
    await until(() => wireLines().length === 2);
    expect(wireLines()[1]).toBe(TF_REPLY0);
    // Answered once: a second answer, the string '0' and an id never asked are refused without writing.
    expect(p.respond(0, { outcome: { outcome: 'cancelled' } })).toBe(false);
    expect(p.respond('0', {})).toBe(false);
    expect(p.respondError(41, -32601, 'x')).toBe(false);
    expect(p.pendingIncoming()).toEqual([]);
    await p.request('echo');
    expect(wireLines()).toHaveLength(3);
  });

  it('answers a string id as a string', async () => {
    const ids: unknown[] = [];
    const { p, wireLines } = start({ onRequest: (_m, id) => { ids.push(id); return 'handled'; } });
    await p.request('ask_string', {});
    await until(() => ids.length === 1);
    expect(ids).toEqual(['req-a']);
    expect(p.respond('req-a', { outcome: { outcome: 'cancelled' } })).toBe(true);
    await until(() => wireLines().length === 2);
    expect(wireLines()[1]).toBe('{"jsonrpc":"2.0","id":"req-a","result":{"outcome":{"outcome":"cancelled"}}}');
  });

  it('answers -32601 at once to an unhandled request (no handler, or \'unhandled\'), -32603 when the handler throws', async () => {
    for (const onRequest of [undefined, () => 'unhandled' as const]) {
      const { p, wireLines } = start({ onRequest });
      await p.request('ask_fs', {});
      await until(() => wireLines().length === 2);
      expect(wireLines()[1]).toBe('{"jsonrpc":"2.0","id":7,"error":{"code":-32601,"message":"MuxCode does not handle fs/read_text_file"}}');
    }
    quiet();
    const { p, wireLines } = start({ onRequest: () => { throw new Error('boom'); } });
    await p.request('ask_fs', {});
    await until(() => wireLines().length === 2);
    expect(JSON.parse(wireLines()[1]!)).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32603, message: 'MuxCode failed to handle fs/read_text_file' } });
  });

  it('a handler that answered at once and said unhandled sends one answer only', async () => {
    let proc: AcpProcess | undefined;
    const { p, wireLines } = start({ onRequest: (_m, id) => { proc!.respond(id, { done: true }); return 'unhandled'; } });
    proc = p;
    await p.request('ask_fs', {});
    await until(() => wireLines().length === 2);
    await p.request('echo');
    expect(wireLines()).toHaveLength(3);
    expect(JSON.parse(wireLines()[1]!)).toEqual({ jsonrpc: '2.0', id: 7, result: { done: true } });
  });

  it('delivers notifications (an id of null reads as one) and never as requests', async () => {
    const asked: string[] = [];
    const { p, notes } = start({ onRequest: (m) => { asked.push(m); return 'handled'; } });
    await p.request('notify', {});
    await until(() => notes.length === 2);
    expect(notes[0]).toEqual({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk' } } });
    expect(notes[1]!.method).toBe('_x.ai/sessions/changed');
    expect(asked).toEqual([]);
  });

  it('a handler that throws does not stop the stream', async () => {
    quiet();
    const { p } = start({ onNotification: () => { throw new Error('boom'); } });
    await p.request('notify', {});
    expect(await p.request('echo')).toMatchObject({ got: { method: 'echo' } });
  });
});

describe('AcpProcess framing and the stderr ring', () => {
  it('reassembles a response split across chunks inside multi-byte characters, with a CRLF ending', async () => {
    const { p } = start();
    expect(await p.request('partial', {})).toEqual({ text: 'héllo 😀 wörld' });
  });

  it('reads a 5 MB line', async () => {
    const { p } = start();
    const r = await p.request<{ big: string }>('big', { n: 5 * 1024 * 1024 });
    expect(r.big.length).toBe(5 * 1024 * 1024);
  });

  it('puts non-JSON lines and JSON that is not JSON-RPC in the ring; drops answers to ids it never sent', async () => {
    const text: string[] = [];
    const { p, notes } = start({ onStderr: (t) => text.push(t) });
    expect(await p.request('noise', {})).toEqual({ noisy: true });
    const tail = p.stderrTail();
    expect(tail).toContain('[stdout, not JSON] this line is not json');
    expect(tail).toContain('[stdout, not JSON-RPC] [1,2,3]');
    expect(tail).toContain('[stdout, not JSON-RPC] {"jsonrpc":"2.0","hello":"world"}');
    expect(tail).toContain('[acp] dropped a response to an id MuxCode never sent (999)');
    expect(tail).toContain('[acp] dropped a response to an id MuxCode never sent ("1")');
    expect(text.join('')).toBe(tail);
    expect(notes).toEqual([]);
  });

  it('keeps the last 64 KB of stderr', async () => {
    const { p } = start();
    await p.request('stderr', { text: `${'a'.repeat(STDERR_RING_BYTES)}END` });
    await until(() => p.stderrTail().endsWith('END'));
    expect(p.stderrTail().length).toBe(STDERR_RING_BYTES);
  });
});

describe('AcpProcess D11 refusals', () => {
  const META = { yoloMode: false, autoMode: false };
  const refused: [string, object][] = [
    ['authenticate', { methodId: 'grok.com' }],
    ['_x.ai/auth/get_url', {}],
    ['_x.ai/auth/submit_code', { code: 'ABCD-1234' }],
    ['x.ai/auth/get_url', {}],
    ['session/new', { cwd: '/tmp', mcpServers: [] }],
    ['session/new', { cwd: '/tmp', mcpServers: [], _meta: { yoloMode: false } }],
    ['session/new', { cwd: '/tmp', mcpServers: [], _meta: { autoMode: false } }],
    ['session/new', { cwd: '/tmp', mcpServers: [], _meta: { yoloMode: 'false', autoMode: false } }],
    ['session/load', { sessionId: 's', cwd: '/tmp', mcpServers: [], _meta: { yoloMode: false, autoMode: null } }],
    ['session/resume', { sessionId: 's', cwd: '/tmp', mcpServers: [] }],
    ['session/new', { cwd: '/tmp', mcpServers: [], _meta: { ...META, systemPromptOverride: 'x' } }],
    ['session/new', { cwd: '/tmp', mcpServers: [], _meta: { ...META, rules: [] } }],
    ['session/new', { cwd: '/tmp', mcpServers: [], _meta: { ...META, agentProfile: undefined } }],
    ['session/prompt', { sessionId: 's', prompt: [], _meta: { pluginDirs: [] } }],
  ];

  it.each(refused)('%s %j is refused, not_sent, with nothing written', async (method, params) => {
    const errors = quiet();
    const { p, wireLines } = start();
    const err = await rejection(p.request(method, params));
    expect(err).toBeInstanceOf(AcpRequestError);
    expect(err.kind).toBe('not_sent');
    expect(acpRefusal(method, params)).toBe(err.message);
    expect(p.notify(method, params)).toBe(false);
    expect(errors).toHaveBeenCalled();
    await p.request('echo');
    expect(wireLines().map((l) => JSON.parse(l).method)).toEqual(['echo']);
    expect(JSON.parse(wireLines()[0]!).id).toBe(1);   // a refusal takes no id
  });

  it('sends the opens that name both modes', async () => {
    const { p, wireLines } = start();
    const opens: [string, object][] = [
      ['session/new', { cwd: '/tmp', mcpServers: [], _meta: { sessionId: '0190a000-0000-7000-8000-000000000000', yoloMode: false, autoMode: false } }],
      ['session/resume', { sessionId: 's', cwd: '/tmp', mcpServers: [], _meta: { yoloMode: true, autoMode: false } }],
      ['session/load', { sessionId: 's', cwd: '/tmp', mcpServers: [], _meta: META }],
    ];
    for (const [method, params] of opens) {
      expect(acpRefusal(method, params)).toBeUndefined();
      await p.request(method, params).catch(() => undefined);
    }
    expect(wireLines().map((l) => JSON.parse(l).method)).toEqual(['session/new', 'session/resume', 'session/load']);
    expect(acpRefusal('_x.ai/billing', {})).toBeUndefined();
    expect(acpRefusal('session/prompt', { sessionId: 's', prompt: [] })).toBeUndefined();
  });
});

describe('AcpProcess lifecycle', () => {
  it('stop(): EOF, and an idle agent exits 0 by itself', async () => {
    const { p } = start();
    await p.request('echo');
    const t0 = Date.now();
    expect(await p.stop({ graceMs: 2000 })).toEqual({ code: 0, signal: null });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(ACP_EXIT_GRACE_MS).toBe(4000);
  });

  it('stop(): SIGTERM after the grace when EOF is ignored', async () => {
    const { p } = start({ env: { IGNORE_EOF: '1' } });
    await p.request('echo');
    expect(await p.stop({ graceMs: 100 })).toEqual({ code: null, signal: 'SIGTERM' });
  });

  it('stop(): SIGKILL to the group KILL_ESCALATION_MS after a SIGTERM that was ignored', async () => {
    const { p } = start({ env: { IGNORE_EOF: '1', IGNORE_TERM: '1' } });
    await p.request('echo');
    const t0 = Date.now();
    expect(await p.stop({ graceMs: 50 })).toEqual({ code: null, signal: 'SIGKILL' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(KILL_ESCALATION_MS);
  }, 10_000);

  it('a binary that cannot start: spawnError, no pid, requests rejected, exit {null, null} on the next tick', async () => {
    const exits: unknown[] = [];
    const { p } = start({ binary: path.join(tmp, 'no-such-grok'), onExit: (c, s) => exits.push([c, s]) });
    expect(p.pid).toBeUndefined();
    await until(() => p.exited);
    expect(p.spawnError).toBeDefined();
    expect(exits).toEqual([[null, null]]);
    expect(p.stderrTail()).toContain('could not start the grok binary');
    expect(await rejection(p.request('echo'))).toMatchObject({ kind: 'exit' });
  });

  it('an empty binary path is reported like a missing one (no throw)', async () => {
    const { p } = start({ binary: '' });
    await until(() => p.exited);
    expect(p.spawnError).toBeDefined();
  });

  it('records the agent in the crash registry while it runs', async () => {
    const calls: string[] = [];
    const registry = {
      record: async (pid: number, binary: string) => { calls.push(`record ${pid} ${binary}`); },
      forget: async (pid: number) => { calls.push(`forget ${pid}`); },
    };
    const { p } = start({ registry });
    await p.request('echo');
    expect(calls).toEqual([`record ${p.pid} ${process.execPath}`]);
    await p.stop({ graceMs: 2000 });
    expect(calls).toEqual([`record ${p.pid} ${process.execPath}`, `forget ${p.pid}`]);
  });
});
