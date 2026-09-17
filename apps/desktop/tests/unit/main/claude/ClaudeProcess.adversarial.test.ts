// Adversarial ClaudeProcess checks (ARCHITECTURE §5.4, TF 5.4, TF 5.6): synchronous spawn failures, writes that cannot be
// serialised, raw initialize frames with systemPrompt, a final line without newline at exit, grandchildren holding the pipes,
// unhandled rejections, leaked timers and zombies. Uses scripted stand-ins run with this node binary; no claude binary involved.
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ClaudeProcess, ControlRequestError, NdjsonDecoder } from '../../../../src/main/claude/ClaudeProcess';
import { makeTempDir } from '../../../fixtures/home.mjs';

const tmp = makeTempDir('muxcode-proc-adv-');
const SCRIPT = path.join(tmp, 'scripted-cli.mjs');
writeFileSync(SCRIPT, String.raw`
import readline from 'node:readline';
import { spawn } from 'node:child_process';
const out = (f) => process.stdout.write(JSON.stringify(f) + '\n');
const ok = (id, response) => out({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
const mode = process.env.MODE ?? '';
if (mode === 'partial-final-line') {
  process.stdout.write('{"type":"first"}\r\n\n{"type":"last","text":"中😀"}', () => process.exit(0));
} else if (mode === 'grandchild') {
  // A grandchild inherits stdout/stderr and outlives us: 'close' never comes, only 'exit'.
  const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
  process.stdout.write(JSON.stringify({ type: 'grandchild', pid: g.pid }) + '\n', () => process.exit(4));
} else {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    out({ type: 'seen', frame: msg });
    if (msg.type !== 'control_request') return;
    const id = msg.request_id;
    switch (msg.request.subtype) {
      case 'echo': return ok(id, { echoed: true });
      case 'hang': return;
      case 'exit': return process.exit(msg.request.code ?? 0);
    }
  });
  rl.on('close', () => process.exit(0));
}
`);

const procs: ClaudeProcess[] = [];
afterEach(async () => {
  for (const p of procs.splice(0)) {
    p.kill('SIGKILL');
    await p.waitForExit(1000);
  }
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function start(o: { env?: Record<string, string>; onFrame?: (f: any) => void; onExit?: (c: number | null, s: NodeJS.Signals | null) => void } = {}) {
  const frames: any[] = [];
  const p = ClaudeProcess.spawn({
    binary: process.execPath, args: [SCRIPT], cwd: tmp, env: { PATH: '/usr/bin:/bin', HOME: tmp, ...o.env },
    onFrame: o.onFrame ?? ((f) => frames.push(f)), onExit: o.onExit,
  });
  procs.push(p);
  return { p, frames };
}

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** `ps` state of a pid: '' when the process is gone (reaped), else e.g. 'S', 'R', 'Z'. */
function psState(pid: number): string {
  try {
    return execFileSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

const timersOf = (p: ClaudeProcess) => (p as unknown as { timers: Set<unknown> }).timers;
const pendingOf = (p: ClaudeProcess) => (p as unknown as { pending: Map<string, unknown> }).pending;

describe('ClaudeProcess.spawn never throws synchronously', () => {
  const cases: [string, { binary: string; args: string[]; cwd: string; env: Record<string, string> }, RegExp][] = [
    ['an empty binary path (resolveClaudeBinary found nothing)', { binary: '', args: [], cwd: tmp, env: {} }, /empty/],
    ['a cwd that is a file (ENOTDIR)', { binary: process.execPath, args: [SCRIPT], cwd: SCRIPT, env: {} }, /working directory .* is not a directory/],
    ['a NUL byte in the env', { binary: process.execPath, args: [SCRIPT], cwd: tmp, env: { A: 'a\0b' } }, /null bytes/],
    ['a NUL byte in argv', { binary: process.execPath, args: ['a\0b'], cwd: tmp, env: {} }, /null bytes/],
  ];
  for (const [name, spawnOpts, re] of cases) {
    it(name, async () => {
      let exits = 0;
      let p!: ClaudeProcess;
      expect(() => { p = ClaudeProcess.spawn({ ...spawnOpts, onFrame: () => {}, onExit: () => { exits++; } }); }).not.toThrow();
      expect(exits).toBe(0);                       // onExit never runs before spawn() has returned
      expect(p.pid).toBeUndefined();
      expect(p.trySend({ type: 'user' })).toBe(false);
      const early = await p.request('initialize').catch((e) => e);
      expect(early).toBeInstanceOf(ControlRequestError);
      expect(await p.waitForExit(1000)).toEqual({ code: null, signal: null });
      expect(p.exited).toBe(true);
      expect(exits).toBe(1);
      expect(p.spawnError?.message).toMatch(re);
      expect(p.stderrTail()).toMatch(/could not start the claude binary/);
      const late = await p.request('initialize').catch((e) => e);
      expect(late.kind).toBe('exit');
      expect(late.message).toMatch(/could not be started/);
      expect(() => { p.send({}); p.sendUser('x'); p.respond('a', {}); p.closeInput(); p.kill('SIGKILL'); }).not.toThrow();
    });
  }
});

describe('ClaudeProcess writes', () => {
  it('a frame that cannot be serialised rejects not_sent and leaves no pending entry or timer behind', async () => {
    const { p } = start();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const err = await p.request('echo', circular).catch((e) => e);
    expect(err).toBeInstanceOf(ControlRequestError);
    expect(err.kind).toBe('not_sent');
    expect(pendingOf(p).size).toBe(0);
    expect(timersOf(p).size).toBe(0);
    expect(await p.request('echo')).toEqual({ echoed: true });   // the stream is intact
  });

  it('refuses a raw initialize frame carrying systemPrompt on every write path', async () => {
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { errors.push(a); };
    try {
      const { p, frames } = start();
      expect(p.trySend({ type: 'control_request', request_id: 'x1', request: { subtype: 'initialize', systemPrompt: [''] } })).toBe(false);
      p.send({ type: 'control_request', request_id: 'x2', request: { subtype: 'initialize', systemPrompt: undefined } });
      expect((await p.request('initialize', { systemPrompt: 'custom' }).catch((e) => e)).kind).toBe('not_sent');
      expect(p.trySend({ type: 'control_request', request_id: 'x3', request: { subtype: 'initialize', appendSystemPrompt: 'ok' } })).toBe(true);
      await p.request('echo');
      const seen = frames.filter((f) => f.type === 'seen').map((f) => f.frame);
      expect(seen.map((f) => f.request_id)).toEqual(['x3', 'mux-2']);
      expect(seen.some((f) => 'systemPrompt' in (f.request ?? {}))).toBe(false);
      expect(errors).toHaveLength(2);
    } finally {
      console.error = orig;
    }
  });

  it('request() after closeInput() rejects not_sent; pending requests still reject on the exit that follows', async () => {
    const { p } = start();
    const hanging = p.request('hang').catch((e) => e);
    await until(() => pendingOf(p).size === 1);
    p.closeInput();
    expect((await p.request('echo').catch((e) => e)).kind).toBe('not_sent');
    const err = await hanging;
    expect(err.kind).toBe('exit');
    expect(await p.waitForExit(3000)).toEqual({ code: 0, signal: null });
  });

  it('timeoutMs Infinity / 0 / negative disables the request timer', async () => {
    const { p } = start();
    const reqs = [Infinity, 0, -5].map((ms) => p.request('hang', {}, ms).catch((e) => e));
    await until(() => pendingOf(p).size === 3);
    expect(timersOf(p).size).toBe(0);
    await p.request('exit', { code: 0 }).catch(() => undefined);
    for (const e of await Promise.all(reqs)) expect(e.kind).toBe('exit');
  });
});

describe('ClaudeProcess exit handling', () => {
  it('delivers a final line without newline (and CRLF / blank lines) before onExit', async () => {
    const order: string[] = [];
    const { p } = start({ env: { MODE: 'partial-final-line' }, onFrame: (f) => order.push(`frame:${f.type}:${f.text ?? ''}`), onExit: (c) => order.push(`exit:${c}`) });
    expect(await p.waitForExit(3000)).toEqual({ code: 0, signal: null });
    expect(order).toEqual(['frame:first:', 'frame:last:中😀', 'exit:0']);
  });

  it('a grandchild holding the pipes: exit still resolves (after the close grace), pending requests reject', async () => {
    const frames: any[] = [];
    const { p } = start({ env: { MODE: 'grandchild' }, onFrame: (f) => frames.push(f) });
    let grandchild: number | undefined;
    try {
      const pending = p.request('hang').catch((e) => e);
      const t0 = Date.now();
      expect(await p.waitForExit()).toEqual({ code: 4, signal: null });
      expect(Date.now() - t0).toBeLessThan(5000);
      grandchild = frames.find((f) => f.type === 'grandchild')?.pid;
      expect(grandchild).toBeGreaterThan(0);
      expect((await pending).kind).toBe('exit');
      expect(timersOf(p).size).toBe(0);
    } finally {
      if (grandchild) try { process.kill(grandchild, 'SIGKILL'); } catch { /* gone */ }
    }
  });

  it('timeouts and exits produce no unhandled rejections and leave no timers', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown) => unhandled.push(r);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { p } = start();
      const timedOut = p.request('hang', {}, 50).catch((e) => e);
      const exitRejected = p.request('hang', {}, 60_000).catch((e) => e);
      const waiter = p.waitForExit(60_000);
      expect((await timedOut).kind).toBe('timeout');
      expect(timersOf(p).size).toBe(2);        // the 60 s request timer + waitForExit's SIGTERM timer
      await p.request('exit', { code: 7 }).catch(() => undefined);
      expect((await exitRejected).kind).toBe('exit');
      expect(await waiter).toEqual({ code: 7, signal: null });
      expect(timersOf(p).size).toBe(0);
      expect(pendingOf(p).size).toBe(0);
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('no zombies', () => {
  it('every way of ending a process leaves nothing in the process table', async () => {
    const ended: number[] = [];
    // closeInput -> exit 0
    const a = start().p; await a.request('echo'); a.closeInput(); await a.waitForExit(3000); ended.push(a.pid!);
    // SIGKILL
    const b = start().p; await b.request('echo'); b.kill('SIGKILL'); await b.waitForExit(3000); ended.push(b.pid!);
    // own exit with pending requests
    const c = start().p; void c.request('hang').catch(() => undefined); await c.request('exit', { code: 2 }).catch(() => undefined); await c.waitForExit(3000); ended.push(c.pid!);
    // waitForExit escalation
    const d = start().p; await d.request('echo'); expect((await d.waitForExit(0)).signal).toBe('SIGTERM'); ended.push(d.pid!);
    for (const pid of ended) expect(psState(pid), `pid ${pid}`).toBe('');
  });
});

describe('timeouts beyond setTimeout range', () => {
  it('request(…, 2^40) and waitForExit(2^40) do not fire after 1 ms', async () => {
    const warnings: string[] = [];
    const onWarning = (w: Error) => warnings.push(w.name);
    process.on('warning', onWarning);
    try {
      const { p } = start();
      const slow = p.request('hang', {}, 2 ** 40).catch((e) => e);
      let exited = false;
      void p.waitForExit(2 ** 40).then(() => { exited = true; });
      await new Promise((r) => setTimeout(r, 150));
      expect(exited).toBe(false);
      expect(p.exited).toBe(false);
      expect(await p.request('echo')).toEqual({ echoed: true });   // still running: no SIGTERM was sent
      p.closeInput();
      expect((await slow).kind).toBe('exit');
      expect(warnings).not.toContain('TimeoutOverflowWarning');
    } finally {
      process.off('warning', onWarning);
    }
  });
});

describe('NdjsonDecoder: invalid bytes', () => {
  it('invalid UTF-8, a lone CR, NULs and a BOM never throw and never swallow the next good frame', () => {
    const frames: any[] = [];
    const invalid: string[] = [];
    const d = new NdjsonDecoder((f) => frames.push(f), (l) => invalid.push(l));
    const good = Buffer.from('{"type":"ok","n":1}\n');
    const junk = [
      Buffer.from([0xff, 0xfe, 0x0a]),
      Buffer.from([0x7b, 0x22, 0x74, 0x22, 0x3a, 0x22, 0xc3, 0x22, 0x7d, 0x0a]),   // {"t":"<truncated 2-byte seq>"}
      Buffer.from('\r\n\0\0\n'),
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"type":"bom"}\n')]),
    ];
    for (const j of junk) {
      expect(() => { d.push(j); d.push(good); }).not.toThrow();
    }
    expect(frames.filter((f) => f.type === 'ok')).toHaveLength(junk.length);
    expect(frames.find((f) => f.t !== undefined)?.t).toBe('\ufffd');
    expect(invalid.length).toBeGreaterThanOrEqual(3);
  });
});
