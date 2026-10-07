// ClaudeProcess: request correlation, timeouts + cancel, exit handling, kill escalation, stderr ring, frame routing
// (ARCHITECTURE §5.4, TF 5.6). Uses a tiny scripted stand-in for the CLI run with this node binary (no claude binary involved).
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  ClaudeProcess, ControlRequestError, DEFAULT_REQUEST_TIMEOUT_MS, STDERR_RING_BYTES,
} from '../../../../src/main/claude/ClaudeProcess';
import { makeTempDir } from '../../../fixtures/home.mjs';

const tmp = makeTempDir('muxcode-proc-');
const SCRIPT = path.join(tmp, 'scripted-cli.mjs');
writeFileSync(SCRIPT, String.raw`
import readline from 'node:readline';
import { spawn } from 'node:child_process';
const out = (f) => process.stdout.write(JSON.stringify(f) + '\n');
const ok = (id, response) => out({ type: 'control_response', response: { subtype: 'success', request_id: id, ...(response === undefined ? {} : { response }) } });
const fail = (id, error) => out({ type: 'control_response', response: { subtype: 'error', request_id: id, error } });
if (process.env.IGNORE_TERM === '1') process.on('SIGTERM', () => {});
// Like the real CLI (TF 5.4): a Bash tool command leads a process group of its own, and the CLI's SIGTERM handler stops it, then exits 143.
const tools = [];
if (process.env.REAP_TOOLS_ON_TERM === '1') process.on('SIGTERM', () => {
  for (const pid of tools) try { process.kill(-pid, 'SIGTERM'); } catch {}
  process.exit(143);
});
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let initializeCount = 0;
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'user') return out({ type: 'user_seen', frame: msg });
  if (msg.type === 'control_response') return out({ type: 'host_response', frame: msg });
  if (msg.type === 'control_cancel_request') return out({ type: 'cancel_seen', request_id: msg.request_id });
  if (msg.type !== 'control_request') return;
  const id = msg.request_id; const req = msg.request;
  switch (req.subtype) {
    case 'echo': return ok(id, { got: msg });
    case 'initialize': initializeCount++; return ok(id, { initializeCount, hasSystemPrompt: 'systemPrompt' in req });
    case 'empty': return ok(id);
    case 'fail': return fail(id, 'Unsupported control request subtype: fail');
    case 'hang': return;
    case 'late': return setTimeout(() => ok(id, { late: true }), req.delay_ms);
    case 'env': return ok(id, { env: process.env, cwd: process.cwd() });
    case 'ask':
      out({ type: 'keep_alive' });
      out({ type: 'control_request', request_id: 'cli-1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: {}, tool_use_id: 'toolu_1' } });
      out({ type: 'control_cancel_request', request_id: 'cli-1' });
      out({ type: 'control_response', response: { subtype: 'success', request_id: 'someone-else-9', response: {} } });
      out({ type: 'keep_alive' });
      process.stdout.write('this line is not json\n\n\r\n');
      return ok(id, { asked: true });
    case 'stderr': process.stderr.write(req.text); return ok(id, {});
    case 'big': return ok(id, { big: '中😀x'.repeat(req.n) });
    case 'exit': return process.exit(req.code);
    // a tool / MCP-server-like child that ignores SIGTERM and does not hold our pipes
    case 'spawn_child': { const c = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: 'ignore' }); return ok(id, { pid: c.pid }); }
    // a Bash tool command: the leader of its own process group, as every one is on 2.1.292 (foreground and background)
    case 'spawn_tool': { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore', detached: true }); tools.push(c.pid); return ok(id, { pid: c.pid }); }
  }
});
rl.on('close', () => { if (process.env.IGNORE_EOF === '1') setInterval(() => {}, 1000); else process.exit(0); });
`);

const procs: ClaudeProcess[] = [];
afterEach(async () => {
  for (const p of procs.splice(0)) {
    p.kill('SIGKILL');
    await p.waitForExit(1000);
  }
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function start(o: { env?: Record<string, string>; onFrame?: (f: any) => void; onStderr?: (t: string) => void; onExit?: (c: number | null, s: NodeJS.Signals | null) => void; binary?: string } = {}) {
  const frames: any[] = [];
  const p = ClaudeProcess.spawn({
    binary: o.binary ?? process.execPath,
    args: [SCRIPT],
    cwd: tmp,
    env: o.env ?? { PATH: '/usr/bin:/bin', HOME: tmp },
    onFrame: o.onFrame ?? ((f) => frames.push(f)),
    onStderr: o.onStderr,
    onExit: o.onExit,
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

describe('ClaudeProcess', () => {
  it('correlates concurrent requests by request_id (mux-<n>)', async () => {
    const { p } = start();
    expect(p.pid).toBeGreaterThan(0);
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => p.request('echo', { n })));
    results.forEach((r, i) => {
      expect(r.got.request).toEqual({ n: i + 1, subtype: 'echo' });
      expect(r.got.request_id).toBe(`mux-${i + 1}`);
      expect(r.got.type).toBe('control_request');
    });
    expect(await p.request('empty')).toEqual({});
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it('the subtype argument wins over a payload subtype', async () => {
    const { p } = start();
    const r = await p.request('echo', { subtype: 'something-else', x: 1 });
    expect(r.got.request).toEqual({ subtype: 'echo', x: 1 });
  });

  it('rejects with the CLI error string on an error response', async () => {
    const { p } = start();
    const err = await p.request('fail').catch((e) => e);
    expect(err).toBeInstanceOf(ControlRequestError);
    expect(err.message).toBe('Unsupported control request subtype: fail');
    expect(err.kind).toBe('error');
    expect(err.subtype).toBe('fail');
    expect(await p.request('echo', { still: 'alive' })).toHaveProperty('got');
  });

  it('times out, sends control_cancel_request, and swallows the late answer', async () => {
    const { p, frames } = start();
    const t0 = Date.now();
    const err = await p.request('late', { delay_ms: 1000 }, 100).catch((e) => e);
    expect(err.kind).toBe('timeout');
    expect(err.message).toMatch(/timed out after 100 ms/);
    expect(Date.now() - t0).toBeLessThan(900);
    await until(() => frames.some((f) => f.type === 'cancel_seen'));
    expect(frames.find((f) => f.type === 'cancel_seen').request_id).toBe(err.requestId);
    await new Promise((r) => setTimeout(r, 1200));
    expect(frames.filter((f) => f.type === 'control_response')).toEqual([]);
    expect(await p.request('echo', { after: 'late' })).toHaveProperty('got');
  });

  it('routes CLI control_request / control_cancel_request / foreign control_response to onFrame, drops keep_alive, logs non-JSON', async () => {
    const stderr: string[] = [];
    const { p, frames } = start({ onStderr: (t) => stderr.push(t) });
    expect(await p.request('ask')).toEqual({ asked: true });
    expect(frames.map((f) => f.type)).toEqual(['control_request', 'control_cancel_request', 'control_response']);
    expect(frames[0].request.subtype).toBe('can_use_tool');
    expect(frames[2].response.request_id).toBe('someone-else-9');
    expect(stderr.join('')).toContain('this line is not json');
    expect(p.stderrTail()).toContain('this line is not json');
  });

  it('respond / respondError / sendUser write the TF 5.6 shapes', async () => {
    const { p, frames } = start();
    p.respond('cli-1', { behavior: 'allow', updatedInput: { a: 1 }, toolUseID: 'toolu_1' });
    p.respondError('cli-2', 'nope');
    p.sendUser('Reply with the word PONG');
    await until(() => frames.length === 3);
    expect(frames[0].frame).toEqual({ type: 'control_response', response: { subtype: 'success', request_id: 'cli-1', response: { behavior: 'allow', updatedInput: { a: 1 }, toolUseID: 'toolu_1' } } });
    expect(frames[1].frame).toEqual({ type: 'control_response', response: { subtype: 'error', request_id: 'cli-2', error: 'nope' } });
    expect(frames[2].frame).toEqual({ type: 'user', message: { role: 'user', content: 'Reply with the word PONG' }, parent_tool_use_id: null, session_id: '' });
  });

  it('never sends systemPrompt in initialize', async () => {
    const { p, frames } = start();
    const err = await p.request('initialize', { systemPrompt: [''] }).catch((e) => e);
    expect(err.kind).toBe('not_sent');
    expect(await p.request('initialize')).toEqual({ initializeCount: 1, hasSystemPrompt: false });
    expect(frames).toEqual([]);
  });

  it('spawns with the env exactly as given and the cwd', async () => {
    const env = { PATH: '/usr/bin:/bin', HOME: tmp, USER: 'tester', ONLY_THIS: 'yes' };
    const { p } = start({ env });
    const r = await p.request('env');
    delete r.env.__CF_USER_TEXT_ENCODING;   // set inside the child by macOS CoreFoundation at launch, not passed by us
    expect(r.env).toEqual(env);
    expect(r.cwd).toBe(tmp);
  });

  it('delivers >5 MB frames through the pipe intact', async () => {
    const { p } = start();
    const r = await p.request('big', { n: 700_000 });
    expect(r.big).toBe('中😀x'.repeat(700_000));
  });

  it('on exit: rejects pending, calls onExit once, resolves waiters; later sends are no-ops', async () => {
    let exits = 0;
    let exitCode: number | null | undefined;
    const { p } = start({ onExit: (c) => { exits++; exitCode = c; } });
    const pending = p.request('hang').catch((e) => e);
    await p.request('echo');
    void p.request('exit', { code: 3 }).catch(() => undefined);
    const err = await pending;
    expect(err).toBeInstanceOf(ControlRequestError);
    expect(err.kind).toBe('exit');
    expect(err.message).toMatch(/exited \(code 3\)/);
    expect(await p.waitForExit()).toEqual({ code: 3, signal: null });
    expect(p.exited).toBe(true);
    expect(exits).toBe(1);
    expect(exitCode).toBe(3);
    expect(p.trySend({ type: 'user' })).toBe(false);
    expect(() => { p.send({ type: 'user' }); p.sendUser('x'); p.respond('a', {}); p.respondError('a', 'b'); p.closeInput(); p.kill(); }).not.toThrow();
    const after = await p.request('echo').catch((e) => e);
    expect(after.kind).toBe('exit');
  });

  it('closeInput makes an idle process exit 0; writes after closeInput report false', async () => {
    const { p } = start();
    await p.request('echo');
    p.closeInput();
    expect(p.trySend({ type: 'user' })).toBe(false);
    expect(await p.waitForExit(5000)).toEqual({ code: 0, signal: null });
  });

  it('waitForExit(timeout) escalates SIGTERM -> SIGKILL after 2 s', async () => {
    const { p } = start({ env: { PATH: '/usr/bin:/bin', HOME: tmp, IGNORE_EOF: '1', IGNORE_TERM: '1' } });
    await p.request('echo');
    p.closeInput();
    const t0 = Date.now();
    const r = await p.waitForExit(100);
    const elapsed = Date.now() - t0;
    expect(r).toEqual({ code: null, signal: 'SIGKILL' });
    expect(elapsed).toBeGreaterThanOrEqual(2000);
    expect(elapsed).toBeLessThan(6000);
  });

  it('waitForExit(timeout) stops at SIGTERM when that is enough', async () => {
    const { p } = start({ env: { PATH: '/usr/bin:/bin', HOME: tmp, IGNORE_EOF: '1' } });
    await p.request('echo');
    expect(await p.waitForExit(50)).toEqual({ code: null, signal: 'SIGTERM' });
  });

  it('keeps a 64 KB stderr ring buffer', async () => {
    const chunks: string[] = [];
    const { p } = start({ onStderr: (t) => chunks.push(t) });
    const text = `${'e'.repeat(90_000)}é-END\n`;
    await p.request('stderr', { text });
    await p.request('stderr', { text: 'tail line\n' });
    await until(() => p.stderrTail().endsWith('tail line\n'));
    expect(STDERR_RING_BYTES).toBe(64 * 1024);
    expect(p.stderrTail().length).toBeLessThanOrEqual(STDERR_RING_BYTES);
    expect(p.stderrTail()).toContain('é-END\ntail line\n');
    expect(chunks.join('')).toBe(`${text}tail line\n`);
  });

  it('a missing binary: no pid, requests reject, exit resolves with nulls', async () => {
    let exited = false;
    const { p } = start({ binary: path.join(tmp, 'no-such-claude'), onExit: () => { exited = true; } });
    expect(p.pid).toBeUndefined();
    const err = await p.request('initialize').catch((e) => e);
    expect(err).toBeInstanceOf(ControlRequestError);
    expect(err.message).toMatch(/could not be started|input is closed|exited/);
    expect(await p.waitForExit(1000)).toEqual({ code: null, signal: null });
    expect(exited).toBe(true);
    expect(p.spawnError).toBeInstanceOf(Error);
    expect(p.stderrTail()).toMatch(/ENOENT/);
  });

  it('an onFrame that throws does not break the stream', async () => {
    let calls = 0;
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { errors.push(a); };
    try {
      const { p } = start({ onFrame: () => { calls++; throw new Error('consumer bug'); } });
      expect(await p.request('ask')).toEqual({ asked: true });
      expect(calls).toBe(3);
      expect(errors).toHaveLength(3);
    } finally {
      console.error = orig;
    }
  });
});

describe('ClaudeProcess process group (MCP servers and tool children die with the CLI)', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  };
  const leftovers: number[] = [];
  afterEach(() => {
    for (const pid of leftovers.splice(0)) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  });

  it('the CLI leads its own process group; the SIGKILL escalation kills its children too', async () => {
    const { p } = start({ env: { PATH: '/usr/bin:/bin', HOME: tmp, IGNORE_TERM: '1' } });
    const { pid: child } = await p.request('spawn_child');
    leftovers.push(child);
    expect(alive(child)).toBe(true);
    const { execFileSync } = await import('node:child_process');
    expect(Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(p.pid)], { encoding: 'utf8' }).trim())).toBe(p.pid);
    expect(Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(child)], { encoding: 'utf8' }).trim())).toBe(p.pid);
    const r = await p.waitForExit(0);                       // SIGTERM (ignored), SIGKILL to the group 2 s later
    expect(r.signal).toBe('SIGKILL');
    await until(() => !alive(child), 2000);
  });

  it('a CLI that exits on SIGTERM takes the rest of its group with it', async () => {
    const { p } = start();
    const { pid: child } = await p.request('spawn_child');
    leftovers.push(child);
    p.kill('SIGTERM');
    expect((await p.waitForExit()).signal).toBe('SIGTERM');
    await until(() => !alive(child), 2000);
  });

  it('a clean exit (closeInput) leaves the group alone', async () => {
    const { p } = start();
    const { pid: child } = await p.request('spawn_child');
    leftovers.push(child);
    p.closeInput();
    expect(await p.waitForExit()).toEqual({ code: 0, signal: null });
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(child)).toBe(true);
  });

  it("a tool command leads its own group: the CLI's SIGTERM (sent first) stops it, a SIGKILL escalation leaves it orphaned (TF 5.4)", async () => {
    const { execFileSync } = await import('node:child_process');
    const pgid = (pid: number) => Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim());

    // A CLI that acts on SIGTERM, as the real one does: waitForExit's SIGTERM goes to its pid, and the tool goes with it.
    const reaping = start({ env: { PATH: '/usr/bin:/bin', HOME: tmp, REAP_TOOLS_ON_TERM: '1' } }).p;
    const { pid: tool } = await reaping.request('spawn_tool');
    leftovers.push(tool);
    expect(pgid(tool)).toBe(tool);
    expect(pgid(tool)).not.toBe(reaping.pid);
    expect(await reaping.waitForExit(0)).toEqual({ code: 143, signal: null });
    await until(() => !alive(tool), 2000);

    // The residual risk: a CLI that does not act on SIGTERM is SIGKILLed with its group 2 s later, and its tool command is not in that group.
    const stuck = start({ env: { PATH: '/usr/bin:/bin', HOME: tmp, IGNORE_TERM: '1' } }).p;
    const { pid: orphan } = await stuck.request('spawn_tool');
    leftovers.push(orphan);
    expect((await stuck.waitForExit(0)).signal).toBe('SIGKILL');
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(orphan)).toBe(true);
  });
});

describe('ClaudeProcess crash registry (§5.4)', () => {
  const registrar = () => {
    const calls: string[] = [];
    return { calls, record: async (pid: number, binary: string) => void calls.push(`record ${pid} ${binary}`), forget: async (pid: number) => void calls.push(`forget ${pid}`) };
  };

  it('records the CLI as it starts (pid and binary) and forgets it when it exits', async () => {
    const r = registrar();
    const p = ClaudeProcess.spawn({ binary: process.execPath, args: [SCRIPT], cwd: tmp, env: { PATH: '/usr/bin:/bin', HOME: tmp }, onFrame: () => {}, registry: r });
    procs.push(p);
    expect(r.calls).toEqual([`record ${p.pid} ${process.execPath}`]);
    await p.request('empty');
    p.closeInput();
    await p.waitForExit();
    expect(r.calls).toEqual([`record ${p.pid} ${process.execPath}`, `forget ${p.pid}`]);
  });

  it('a CLI that never started is not recorded; one killed is forgotten all the same', async () => {
    const r = registrar();
    const missing = ClaudeProcess.spawn({ binary: path.join(tmp, 'no-such-claude'), args: [], cwd: tmp, env: { PATH: '/usr/bin:/bin' }, onFrame: () => {}, registry: r });
    expect(await missing.waitForExit(1000)).toEqual({ code: null, signal: null });
    expect(r.calls).toEqual([]);
    const p = ClaudeProcess.spawn({ binary: process.execPath, args: [SCRIPT], cwd: tmp, env: { PATH: '/usr/bin:/bin', HOME: tmp, IGNORE_TERM: '1' }, onFrame: () => {}, registry: r });
    procs.push(p);
    await p.request('empty');
    p.kill('SIGKILL');
    await p.waitForExit();
    expect(r.calls).toEqual([`record ${p.pid} ${process.execPath}`, `forget ${p.pid}`]);
  });
});

describe('ClaudeProcess spawn errors', () => {
  it('names a missing working directory', async () => {
    const p = ClaudeProcess.spawn({ binary: process.execPath, args: [SCRIPT], cwd: path.join(tmp, 'deleted-worktree'), env: { PATH: '/usr/bin:/bin' }, onFrame: () => {} });
    const err = await p.request('initialize').catch((e) => e);
    expect(err.message).toMatch(/working directory .*deleted-worktree does not exist/);
    expect(await p.waitForExit(1000)).toEqual({ code: null, signal: null });
  });
});
