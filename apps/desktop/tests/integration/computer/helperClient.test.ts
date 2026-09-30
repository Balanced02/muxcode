// The real HelperClient against the fake helper over a real Unix socket (docs/ARCHITECTURE.md §5.21, TF 5.17): the handshake and
// what makes main refuse a helper, one controller, timeouts, the ping, crashes and relaunch with backoff, oversize frames, a stale
// socket, and — with the launch and verify seams — a listener that is not MuxCode's helper, an ad-hoc build, and another copy.
import { spawn, type ChildProcess } from 'node:child_process';
import { lstatSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HelperRequestError, MISSING_FEATURES_MESSAGE, NESTED_HELPER_MESSAGE, PROTOCOL_MESSAGE, REFUSED_BY_HELPER_MESSAGE, WRONG_LAUNCH_MESSAGE, type HelperClientState,
  type HelperTarget,
} from '../../../src/main/computer/HelperClient';
import { HELPER_RESTARTED, HELPER_UNAVAILABLE } from '../../../src/main/computer/messages';
import { LISTENER_MISMATCH_MESSAGE, NO_TEAM_MESSAGE, OTHER_COPY_MESSAGE, runPeercheck } from '../../../src/main/computer/peercheck';
import { CLICK_FEATURES, encodeFrame, FrameDecoder, MAX_FRAME_BYTES, MENU_FEATURES, VIEW_FEATURES } from '../../../src/main/computer/wire';
import { alive, ComputerHarness, FAKE_HELPER, FAST, waitFor } from './harness';

let h: ComputerHarness;
beforeEach(() => {
  h = new ComputerHarness();
});
afterEach(async () => {
  await h.cleanup();
});

const starts = () => h.log().filter((l) => l.event === 'start').map((l) => l.pid);

const reason = async (p: Promise<unknown>): Promise<HelperRequestError> => {
  try {
    await p;
  } catch (e) {
    return e as HelperRequestError;
  }
  throw new Error('expected a rejection');
};

/** A raw client on the fake's socket: frames in, frames out. */
async function raw(socketPath: string): Promise<{ send: (o: Record<string, unknown>) => void; frames: Record<string, unknown>[]; closed: () => boolean; socket: net.Socket }> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection(socketPath, () => resolve(s));
    s.once('error', reject);
  });
  const frames: Record<string, unknown>[] = [];
  let isClosed = false;
  const d = new FrameDecoder();
  socket.on('data', (c) => {
    try {
      frames.push(...d.push(c));
    } catch {
      socket.destroy();
    }
  });
  socket.on('error', () => undefined);
  socket.on('close', () => {
    isClosed = true;
  });
  return { send: (o) => socket.write(encodeFrame(o)), frames, closed: () => isClosed, socket };
}

describe('the handshake', () => {
  it('launches the fake, says hello first, and is ready', async () => {
    const c = h.client();
    const state = await c.start();
    expect(state).toMatchObject({ phase: 'ready', fake: true, failures: 0 });
    expect(state.hello).toMatchObject({ protocol: 1, helperVersion: '0.1.0', build: 'dev', responsibleSelf: true });
    // Phase A's three, Phase B's view-only methods (wire.ts VIEW_FEATURES) and Phase C's click and menu methods (CLICK_FEATURES,
    // MENU_FEATURES).
    expect(state.hello!.features).toEqual(['ping', 'quit', 'status', ...VIEW_FEATURES, ...CLICK_FEATURES, ...MENU_FEATURES]);
    expect(alive(state.pid)).toBe(true);
    expect(await c.request('status', {})).toEqual({ screenRecording: 'denied', accessibility: 'denied', postEvents: 'denied', secureInput: false,
      fuses: 'open', peerRefusals: 0 });
    const requests = h.requests();
    expect(requests[0]).toMatchObject({ m: 'hello', p: { protocol: 1, appVersion: '0.1.0' } });
  });

  it('hands the helper an env built by helperChildEnv: nothing of CLAUDE*, ANTHROPIC_* or NODE_OPTIONS', async () => {
    await h.client().start();
    const start = h.log().find((l) => l.event === 'start');
    expect(start?.leakedKeys).toEqual([]);
  });

  it('refuses requests until it is ready', async () => {
    const c = h.client();
    expect(await reason(c.request('status', {}))).toMatchObject({ code: 'unavailable', message: HELPER_UNAVAILABLE });
  });

  it('quits a release helper of another version, relaunches, and gives up with a sentence', async () => {
    h.setWorld({ build: 'release', helperVersion: '0.0.9' });
    const state = await h.client().start();
    expect(state.phase).toBe('error');
    expect(state.error).toBe('This helper is version 0.0.9 and MuxCode is 0.1.0.');
    // Each attempt: hello refused, then quit, and the fake gone before the next.
    expect(h.requests('hello')).toHaveLength(3);
    expect(h.requests('quit')).toHaveLength(3);
    expect(new Set(h.requests('hello').map((l) => l.pid)).size).toBe(3);
    expect(h.requests('status')).toHaveLength(0);
  });

  it('tolerates another version in a dev helper', async () => {
    h.setWorld({ helperVersion: '0.0.9' });
    expect((await h.client().start()).phase).toBe('ready');
  });

  it('refuses a helper that answers with another protocol', async () => {
    h.setWorld({ protocol: 2 });
    const state = await h.client().start();
    expect(state).toMatchObject({ phase: 'error', error: PROTOCOL_MESSAGE });
  });

  it('refuses a helper that is not its own responsible process, and uses it for nothing', async () => {
    h.setWorld({ responsibleSelf: false });
    const c = h.client();
    const state = await c.start();
    expect(state).toMatchObject({ phase: 'error', error: WRONG_LAUNCH_MESSAGE });
    expect(h.requests('quit')).toHaveLength(3);
    expect(h.requests().filter((l) => l.m !== 'hello' && l.m !== 'quit')).toEqual([]);
    // Fixed (started the right way): the next start is ready.
    h.setWorld({});
    expect((await c.start()).phase).toBe('ready');
  });

  it('accepts responsibleSelf null (the private call is gone) as unknown, not as refused', async () => {
    h.setWorld({ responsibleSelf: null });
    const state = await h.client().start();
    expect(state.phase).toBe('ready');
    expect(state.hello?.responsibleSelf).toBeNull();
  });

  it('refuses a helper without the Phase A methods', async () => {
    h.setWorld({ features: ['ping'] });
    expect(await h.client().start()).toMatchObject({ phase: 'error', error: MISSING_FEATURES_MESSAGE });
  });

  it('passes events on', async () => {
    h.setWorld({ events: [{ ev: 'tcc', d: { screenRecording: 'granted', accessibility: 'denied' } }] });
    const c = h.client();
    const events: unknown[] = [];
    c.on('event', (e) => events.push(e));
    await c.start();
    await waitFor(() => events.length > 0, 'the tcc event');
    expect(events[0]).toEqual({ ev: 'tcc', d: { screenRecording: 'granted', accessibility: 'denied' } });
  });

  it('stop() quits the helper, which removes its socket', async () => {
    const c = h.client();
    const { pid } = await c.start();
    await c.stop();
    expect(c.state().phase).toBe('off');
    expect(h.requests('quit')).toHaveLength(1);
    await waitFor(() => !alive(pid), 'the fake to exit');
    expect(() => lstatSync(h.socketPath)).toThrow();
    expect(await reason(c.request('ping', {}))).toMatchObject({ code: 'unavailable' });
  });
});

describe('a relaunch the helper asked for (status.relaunch: a grant that came while it ran; TF 5.17, 2026-09-29)', () => {
  it('quits it and launches a new one through the start loop: starting, then ready — never off, and no failure', async () => {
    const c = h.client();
    const first = await c.start();
    const phases: string[] = [];
    c.on('state', (s: HelperClientState) => phases.push(s.phase));
    h.setWorld({ delay: { status: 2_000 } });
    const inFlight = reason(c.request('status', {}));
    await waitFor(() => h.requests('status').length === 1, 'the status request to reach the helper');
    h.setWorld({});
    const state = await c.relaunch();
    expect(state).toMatchObject({ phase: 'ready', failures: 0 });
    expect(state.pid).not.toBe(first.pid);
    expect(alive(first.pid)).toBe(false);
    expect(phases).not.toContain('off');
    expect(phases[0]).toBe('starting');
    expect(phases.at(-1)).toBe('ready');
    // The old one was told to quit, and what it held fails as a restart; nothing is sent again to the new one.
    expect(h.requests('quit').map((l) => l.pid)).toEqual([first.pid]);
    expect(await inFlight).toMatchObject({ code: 'restarted', message: HELPER_RESTARTED });
    expect(h.log().filter((l) => l.event === 'start').map((l) => l.pid)).toEqual([first.pid, state.pid]);
    expect(await c.request('ping', {})).toEqual({});
    // Asked again while one runs: the same relaunch.
    const [a, b] = [c.relaunch(), c.relaunch()];
    expect((await a).pid).toBe((await b).pid);
    expect(h.log().filter((l) => l.event === 'start')).toHaveLength(3);
  });

  it('a real helper: waits for the old process to be gone before LaunchServices is asked for a new one', async () => {
    const launched: ChildProcess[] = [];
    let aliveAtLaunch: boolean[] = [];
    const c = h.client({
      target: {
        kind: 'app', build: 'release', bundleId: 'app.muxcode.computer', appPath: '/Users/alex/Applications/MuxCode Computer Helper.app',
        executablePath: '/Users/alex/Applications/MuxCode Computer Helper.app/Contents/MacOS/MuxCodeComputerHelper',
        peercheckPath: '/nonexistent/muxcode-peercheck', socketPath: h.socketPath,
      },
      // LaunchServices finds a running copy and starts none: only a new one is spawned once the old one is gone.
      launch: async (_t, env) => {
        const previous = launched.at(-1);
        aliveAtLaunch.push(!!previous && alive(previous.pid));
        if (!previous || !alive(previous.pid)) {
          launched.push(spawn(FAKE_HELPER, [], { env: { ...env, ...h.target.fakeEnv, MUXCODE_COMPUTER_SOCKET: h.socketPath }, stdio: 'ignore' }));
        }
        return {};
      },
      verify: async () => ({ ok: true, pid: launched.at(-1)!.pid! }),
    });
    const first = await c.start();
    aliveAtLaunch = [];
    // The helper takes its time to exit after answering quit (it lets go of what it holds first).
    h.setWorld({ exitDelayMs: 300 });
    const state = await c.relaunch();
    expect(state.phase).toBe('ready');
    expect(state.pid).not.toBe(first.pid);
    expect(aliveAtLaunch).toEqual([false]);
    for (const p of launched) p.kill('SIGKILL');
  });

  it('a restart pressed while it runs (setup’s "Reopen the helper") ends ready: a start after a stop never takes the older run’s promise', async () => {
    const c = h.client();
    const first = await c.start();
    h.setWorld({ exitDelayMs: 200 });
    const relaunch = c.relaunch();
    const restarted = await c.restart();
    await relaunch;
    expect(restarted.phase).toBe('ready');
    expect(restarted.pid).not.toBe(first.pid);
    expect(alive(restarted.pid)).toBe(true);
    // The relaunch that was cut short does not undo the restart as it ends.
    await new Promise((r) => setTimeout(r, 400));
    expect(c.state()).toMatchObject({ phase: 'ready', pid: restarted.pid });
    expect(await c.request('ping', {})).toEqual({});
  });

  it('a run a stop has ended never clears the one a start began after it: a start meanwhile joins the newer run', async () => {
    const gates: (() => void)[] = [];
    let launches = 0;
    const children: ChildProcess[] = [];
    const c = h.client({
      launch: async (_t, env) => {
        const n = (launches += 1);
        if (n > 1) await new Promise<void>((r) => gates.push(r));
        if (n === 2) return {};   // the relaunch's: a stop has ended it by now
        const child = spawn(FAKE_HELPER, [], { env: { ...env, ...h.target.fakeEnv, MUXCODE_COMPUTER_SOCKET: h.socketPath }, stdio: 'ignore' });
        children.push(child);
        return { child };
      },
    });
    await c.start();
    const relaunch = c.relaunch();   // quits it; its start loop waits at its launch
    await waitFor(() => gates.length === 1, 'the relaunch at its launch');
    const restart = c.restart();     // a stop, then a start whose loop waits at its launch too
    await waitFor(() => gates.length === 2, 'the restart at its launch');
    gates[0]!();
    await relaunch;                  // the older run ends while the newer one runs
    const again = c.start();
    expect(launches).toBe(3);
    gates[1]!();
    const [a, b] = await Promise.all([restart, again]);
    expect(a.phase).toBe('ready');
    expect(b.pid).toBe(a.pid);
    expect(launches).toBe(3);
    for (const p of children) p.kill('SIGKILL');
  });

  it('asked for while a stop waits for `quit`, or after it: nothing is relaunched, and the helper stays off', async () => {
    const c = h.client();
    const first = await c.start();
    h.setWorld({ exitDelayMs: 200, delay: { quit: 300 } });
    expect(c.stopping()).toBe(false);
    const stopping = c.stop();
    // The stop's `quit` is not answered yet: the phase still reads ready, and `stopping()` says why a relaunch does nothing (so
    // relaunchForGrant audits none: the review of §9.47).
    expect([c.state().phase, c.stopping()]).toEqual(['ready', true]);
    const during = c.relaunch();
    await stopping;
    await during;
    expect(c.state().phase).toBe('off');
    expect(c.stopping()).toBe(false);
    expect((await c.relaunch()).phase).toBe('off');
    await new Promise((r) => setTimeout(r, 400));
    expect(c.state().phase).toBe('off');
    expect(starts()).toEqual([first.pid]);
    expect(h.requests('quit').map((l) => l.pid)).toEqual([first.pid]);
  });
});

describe('a stop', () => {
  it('the helper going away while the stop waits for its answer to `quit` is no crash: nothing is launched after the stop', async () => {
    const c = h.client();
    const first = await c.start();
    h.setWorld({ crashOn: 'quit#1' });
    await c.stop();
    expect(c.state().phase).toBe('off');
    await new Promise((r) => setTimeout(r, 400));
    expect(c.state()).toMatchObject({ phase: 'off', failures: 0 });
    expect(starts()).toEqual([first.pid]);
  });
});

describe('one controller', () => {
  it('answers a second connection busy and keeps serving the first', async () => {
    const c = h.client();
    await c.start();
    const second = await raw(h.socketPath);
    second.send({ id: 9, m: 'hello', p: { protocol: 1, appVersion: '0.1.0' } });
    await waitFor(() => second.closed(), 'the second connection to be closed');
    expect(second.frames).toEqual([{ id: 9, ok: false, e: { code: 'busy', message: 'Another MuxCode is already connected to this helper.' } }]);
    expect(await c.request('ping', {})).toEqual({});
  });
});

describe('the fake keeps the helper’s rules', () => {
  it('answers nothing but hello and quit before hello, and closes on a frame over the limit', async () => {
    const c = h.client();
    await c.start();
    await c.stop();
    // A fresh fake, driven by hand.
    const child = spawn(FAKE_HELPER, [], { env: { ...h.childEnv(), ...h.target.fakeEnv, MUXCODE_COMPUTER_SOCKET: h.socketPath }, stdio: 'ignore' });
    try {
      await waitFor(() => { try { return lstatSync(h.socketPath).isSocket(); } catch { return false; } }, 'the fake to listen');
      const r = await raw(h.socketPath);
      r.send({ id: 1, m: 'status' });
      r.send({ id: 2, m: 'hello', p: { protocol: 1, appVersion: '0.1.0' } });
      r.send({ id: 3, m: 'keys', p: {} });   // Phase D's: no helper has it yet
      await waitFor(() => r.frames.length === 3, 'three answers');
      expect(r.frames[0]).toMatchObject({ id: 1, ok: false, e: { code: 'bad_request' } });
      expect(r.frames[1]).toMatchObject({ id: 2, ok: true });
      expect(r.frames[2]).toMatchObject({ id: 3, ok: false, e: { code: 'unknown_method' } });
      const head = Buffer.alloc(4);
      head.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
      r.socket.write(head);
      await waitFor(() => r.closed(), 'the oversize frame to close the connection');
      expect(h.log().some((l) => l.event === 'bad_frame')).toBe(true);
    } finally {
      child.kill();
    }
  });
});

describe('timeouts and the ping', () => {
  it('lets one timeout pass, and restarts the helper after two in a row', async () => {
    const c = h.client();
    const first = await c.start();
    h.setWorld({ hang: 'status' });
    expect(await reason(c.request('status', {}, { timeoutMs: 100 }))).toMatchObject({ code: 'timeout' });
    expect(c.state()).toMatchObject({ phase: 'ready', pid: first.pid });
    const restarted = new Promise<HelperClientState>((resolve) => {
      c.on('state', (s: HelperClientState) => {
        if (s.phase === 'ready') resolve(s);
      });
    });
    expect(await reason(c.request('status', {}, { timeoutMs: 100 }))).toMatchObject({ code: 'timeout' });
    h.setWorld({});
    const again = await restarted;
    expect(again.pid).not.toBe(first.pid);
    expect(alive(first.pid)).toBe(false);
    expect(await c.request('status', {})).toMatchObject({ fuses: 'open' });
  });

  it("takes the helper's own answer a while after main's timeout, when the request asks for it (lateMs; the sixth review)", async () => {
    const c = h.client();
    const first = await c.start();
    // Asked for: what comes 300 ms in, after a 100 ms timeout, is the error's `late` — a result, or a refusal.
    h.setWorld({ delay: { status: 300, focused: 300 } });
    const status = await reason(c.request('status', {}, { timeoutMs: 100, lateMs: 1_000 }));
    expect(status.code).toBe('timeout');
    expect(await status.late).toMatchObject({ ok: true, result: { fuses: 'open' } });
    const focused = await reason(c.request('focused', {}, { timeoutMs: 100, lateMs: 1_000 }));
    const refused = await focused.late;
    expect(refused?.ok === false ? refused.error : undefined).toBeInstanceOf(HelperRequestError);
    expect(refused).toMatchObject({ ok: false, error: { code: 'no_accessibility' } });
    // Not asked for: none (a late answer after it is dropped, as before).
    expect((await reason(c.request('status', {}, { timeoutMs: 100 }))).late).toBeUndefined();
    h.setWorld({});
    await c.request('status', {});   // an answer: no timeouts in a row
    // Later than it waits: none.
    h.setWorld({ delay: { status: 600 } });
    expect(await (await reason(c.request('status', {}, { timeoutMs: 100, lateMs: 200 }))).late).toBeUndefined();
    h.setWorld({});
    await c.request('status', {});
    // A helper gone meanwhile answers nothing: settled at once.
    h.setWorld({ delay: { status: 3_000 } });
    const gone = await reason(c.request('status', {}, { timeoutMs: 100, lateMs: 10_000 }));
    const since = Date.now();
    await c.stop();
    expect(await gone.late).toBeUndefined();
    expect(Date.now() - since).toBeLessThan(2_000);
    expect(c.state().phase).toBe('off');
    expect(first.phase).toBe('ready');
  });

  it('kills and relaunches a helper that misses three pings', async () => {
    const c = h.client({ timing: { ...FAST, pingEveryMs: 60, pingTimeoutMs: 60, pingMisses: 3 } });
    const first = await c.start();
    h.setWorld({ hang: 'ping' });
    await waitFor(() => c.state().phase === 'ready' && c.state().pid !== first.pid, 'a relaunch after missed pings', 8_000);
    h.setWorld({});
    expect(alive(first.pid)).toBe(false);
    expect(h.requests('ping').filter((l) => l.pid === first.pid).length).toBeGreaterThanOrEqual(3);
  });
});

describe('crashes', () => {
  it('fails what was in flight with HELPER_RESTARTED, relaunches, and never replays it', async () => {
    const c = h.client();
    const first = await c.start();
    h.setWorld({ crashOn: 'status#1' });
    const error = await reason(c.request('status', {}));
    expect(error).toMatchObject({ code: 'restarted', message: HELPER_RESTARTED });
    h.setWorld({});
    await waitFor(() => c.state().phase === 'ready' && c.state().pid !== first.pid, 'the relaunch');
    // The crashed request reached the helper once, and nothing asked for it again.
    expect(h.requests('status')).toHaveLength(1);
    expect(await c.request('status', {})).toMatchObject({ peerRefusals: 0 });
    expect(h.requests('status')).toHaveLength(2);
  });

  it('gives up after repeated crashes within the window, with a sentence', async () => {
    h.setWorld({ crashOn: 'hello#*' });
    const state = await h.client().start();
    expect(state.phase).toBe('error');
    expect(state.error).toBe(REFUSED_BY_HELPER_MESSAGE);
    expect(state.failures).toBe(3);
  });

  it('treats an oversize frame from the helper as a crash', async () => {
    const c = h.client();
    const first = await c.start();
    h.setWorld({ oversizeOn: 'status' });
    expect(await reason(c.request('status', {}))).toMatchObject({ code: 'restarted' });
    h.setWorld({});
    await waitFor(() => c.state().phase === 'ready' && c.state().pid !== first.pid, 'the relaunch');
  });

  it('replaces a stale socket file left by a crashed helper', async () => {
    // A listener killed with SIGKILL leaves its socket file behind: nothing answers it.
    const squatter = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(h.socketPath)})`], { stdio: 'ignore' });
    await waitFor(() => { try { return lstatSync(h.socketPath).isSocket(); } catch { return false; } }, 'the stale socket');
    squatter.kill('SIGKILL');
    await waitFor(() => squatter.exitCode !== null || squatter.signalCode !== null, 'the squatter to die');
    expect(lstatSync(h.socketPath).isSocket()).toBe(true);
    expect((await h.client().start()).phase).toBe('ready');
  });
});

describe('who is listening (the launch and verify seams of a real helper)', () => {
  let server: net.Server | undefined;
  let received = 0;
  const others: ChildProcess[] = [];
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
    received = 0;
    for (const o of others.splice(0)) o.kill('SIGKILL');
  });

  const appTarget = (): Extract<HelperTarget, { kind: 'app' }> => ({
    kind: 'app', build: 'release', bundleId: 'app.muxcode.computer', appPath: '/Users/alex/Applications/MuxCode Computer Helper.app',
    executablePath: '/Users/alex/Applications/MuxCode Computer Helper.app/Contents/MacOS/MuxCodeComputerHelper',
    peercheckPath: '/nonexistent/muxcode-peercheck', socketPath: h.socketPath,
  });
  const squat = async () => {
    server = net.createServer((s) => s.on('data', (d) => (received += d.length)));
    await new Promise<void>((r) => server!.listen(h.socketPath, () => r()));
  };

  it('sends nothing to a listener that is not the helper, and says so', async () => {
    await squat();
    let verified = 0;
    const c = h.client({
      target: appTarget(),
      launch: async () => ({}),
      verify: async () => {
        verified += 1;
        return { ok: false, message: LISTENER_MISMATCH_MESSAGE, fatal: false };
      },
    });
    const state = await c.start();
    expect(state).toMatchObject({ phase: 'error', error: LISTENER_MISMATCH_MESSAGE });
    expect(verified).toBe(3);
    await new Promise((r) => setTimeout(r, 50));
    expect(received).toBe(0);
  });

  it('stops at once on an ad-hoc build', async () => {
    await squat();
    const state = await h.client({ target: appTarget(), launch: async () => ({}), verify: async () => ({ ok: false, message: NO_TEAM_MESSAGE, fatal: true }) }).start();
    expect(state).toMatchObject({ phase: 'error', error: NO_TEAM_MESSAGE, failures: 1 });
    expect(received).toBe(0);
  });

  it('stops another copy of the helper by the pid peercheck named, then uses its own', async () => {
    const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
    others.push(other);
    let launched: ChildProcess | undefined;
    let calls = 0;
    const c = h.client({
      target: appTarget(),
      launch: async (_t, env) => {
        launched ??= spawn(FAKE_HELPER, [], { env: { ...env, ...h.target.fakeEnv, MUXCODE_COMPUTER_SOCKET: h.socketPath }, stdio: 'ignore' });
        return {};
      },
      verify: async () => {
        calls += 1;
        return calls === 1 ? { ok: false, message: OTHER_COPY_MESSAGE, fatal: false, otherCopy: other.pid! } : { ok: true, pid: launched!.pid! };
      },
    });
    const state = await c.start();
    others.push(launched!);
    expect(state.phase).toBe('ready');
    expect(state.pid).toBe(launched!.pid);
    await waitFor(() => other.exitCode !== null || other.signalCode !== null, 'the other copy to be stopped');
    expect(other.signalCode).toBe('SIGTERM');
  });

  it('verifies the installed copy before every launch; a failed check launches nothing and is final', async () => {
    let launched = 0;
    let prepared = 0;
    const c = h.client({
      target: appTarget(),
      prepareLaunch: async () => {
        prepared += 1;
        throw new Error('The helper at ~/Applications/MuxCode Computer Helper.app isn’t the one this MuxCode installed (it has no hardened runtime), so MuxCode won’t open it. Run setup again to reinstall it.');
      },
      launch: async () => {
        launched += 1;
        return {};
      },
    });
    const state = await c.start();
    expect(state).toMatchObject({ phase: 'error', failures: 1 });
    expect(state.error).toMatch(/isn’t the one this MuxCode installed/);
    expect([prepared, launched]).toEqual([1, 0]);
  });

  it('hands peercheck the cdhash the pre-launch check verified, on every launch', async () => {
    const seen: (string | undefined)[] = [];
    let n = 0;
    const c = h.client({
      target: appTarget(),
      prepareLaunch: async () => ({ cdhash: `${++n}`.repeat(40).slice(0, 40) }),
      launch: async (_t, env) => {
        others.push(spawn(FAKE_HELPER, [], { env: { ...env, ...h.target.fakeEnv, MUXCODE_COMPUTER_SOCKET: h.socketPath }, stdio: 'ignore' }));
        return {};
      },
      verify: async (_s, _t, _e, expectCdhash) => {
        seen.push(expectCdhash);
        return { ok: false, message: LISTENER_MISMATCH_MESSAGE, fatal: seen.length >= 2 };
      },
    });
    await c.start();
    expect(seen).toEqual(['1'.repeat(40), '2'.repeat(40)]);
  });

  it('refuses a helper that says it sits inside another app’s bundle, and stops for good', async () => {
    h.setWorld({ standalone: false });
    let launches = 0;
    const c = h.client({
      target: appTarget(),
      launch: async (_t, env) => {
        launches += 1;
        others.push(spawn(FAKE_HELPER, [], { env: { ...env, ...h.target.fakeEnv, MUXCODE_COMPUTER_SOCKET: h.socketPath }, stdio: 'ignore' }));
        return {};
      },
      verify: async () => ({ ok: true, pid: others.at(-1)!.pid! }),
    });
    const state = await c.start();
    expect(state).toMatchObject({ phase: 'error', error: NESTED_HELPER_MESSAGE });
    expect(launches).toBe(1);
    expect(h.requests().map((r) => r.m)).toEqual(['hello', 'quit']);
  });

  it('refuses a helper whose hello names another pid than the listener peercheck saw', async () => {
    const c = h.client({
      target: appTarget(),
      launch: async (_t, env) => {
        others.push(spawn(FAKE_HELPER, [], { env: { ...env, ...h.target.fakeEnv, MUXCODE_COMPUTER_SOCKET: h.socketPath }, stdio: 'ignore' }));
        return {};
      },
      verify: async () => ({ ok: true, pid: 99_999 }),
    });
    expect((await c.start()).phase).toBe('error');
  });
});

describe('runPeercheck hands the connected socket over as fd 3', () => {
  let dir: string;
  let server: net.Server;
  let socket: net.Socket;
  const stub = (body: string) => {
    const file = path.join(dir, `peercheck-${Math.random().toString(16).slice(2)}.mjs`);
    writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
    return file;
  };
  beforeEach(async () => {
    dir = h.dir;
    const accepted: net.Socket[] = [];
    server = net.createServer((s) => {
      accepted.push(s);
      s.on('data', (d) => s.write(d));   // an echo, to show the parent can still use the socket afterwards
    });
    await new Promise<void>((r) => server.listen(h.socketPath, () => r()));
    socket = await new Promise<net.Socket>((resolve) => {
      const s = net.createConnection(h.socketPath, () => resolve(s));
    });
  });
  afterEach(async () => {
    socket.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('gives the child the socket on fd 3, and the parent can read it again once resumed', async () => {
    const report = await runPeercheck({
      peercheckPath: stub(`const fs = await import('node:fs'); console.log(JSON.stringify({ ok: fs.fstatSync(3).isSocket(), pid: process.pid }));`),
      socket, expectIdentifier: 'app.muxcode.computer', env: h.childEnv(),
    });
    expect(report.ok).toBe(true);
    socket.resume();
    const echoed = new Promise<string>((r) => socket.once('data', (d) => r(d.toString())));
    socket.write('after');
    expect(await echoed).toBe('after');
  });

  it('passes the expected identifier and reports a refusal as printed', async () => {
    const report = await runPeercheck({
      peercheckPath: stub(`console.log(JSON.stringify({ ok: false, error: 'requirement', args: process.argv.slice(2) }));`),
      socket, expectIdentifier: 'app.muxcode.computer', env: h.childEnv(),
    });
    expect(report).toMatchObject({ ok: false, error: 'requirement', args: ['--expect-identifier', 'app.muxcode.computer'] });
  });

  it('fails closed on a tool that hangs, prints nonsense, or is missing', async () => {
    const t0 = Date.now();
    expect(await runPeercheck({ peercheckPath: stub('setTimeout(() => {}, 60_000);'), socket, expectIdentifier: 'x', env: h.childEnv(), timeoutMs: 200 }))
      .toEqual({ ok: false, error: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(await runPeercheck({ peercheckPath: stub('console.log("hello")'), socket, expectIdentifier: 'x', env: h.childEnv() }))
      .toEqual({ ok: false, error: 'unreadable' });
    expect((await runPeercheck({ peercheckPath: path.join(os.tmpdir(), 'no-such-peercheck'), socket, expectIdentifier: 'x', env: h.childEnv() })).ok).toBe(false);
  });
});
