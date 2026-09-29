// MuxCode main's end of the computer helper channel (docs/ARCHITECTURE.md §5.21, TF 5.17): launch, connect, verify, handshake,
// requests with timeouts, events, a ping, and recovery when the helper dies or stops answering. No electron import.
//
//   prepare  release: the installed copy in ~/Applications is verified again right before EVERY launch (helperInstall.ts
//            verifyForLaunch: a real folder, signed by MuxCode's team as app.muxcode.computer, the hardened runtime, this version and
//            the payload's cdhash); a failure is final (no retry), and nothing is launched.
//   launch   the real helper: `/usr/bin/open -g -j -a <path>` (never -n, never -b, never a direct spawn: LaunchServices is what makes
//            the helper its own responsible process). The fake (tests): spawned as a child, on its own socket.
//   connect  retry every 150 ms for up to 5 s.
//   verify   muxcode-peercheck with the socket as fd 3, BEFORE a byte is written (peercheck.ts): the listener must be the copy main
//            launched, by path and (release) by the cdhash `prepare` verified; skipped for the fake.
//   hello    protocol 1 and MuxCode's version. A `version` answer, a wrong protocol, missing features, or `responsibleSelf: false`
//            (the helper was started the wrong way) → quit that helper and launch again. `standalone: false` (the helper sits inside
//            another app's bundle, so macOS would name that app in its prompts, TF 5.17) → quit it, and stop: that is final.
//   run      per-method timeouts (wire.ts); two timeouts in a row → the helper is unhealthy → kill it and relaunch. A ping every 2 s;
//            three missed → SIGTERM, SIGKILL 2 s later, relaunch.
//   crash    in-flight requests reject with HELPER_RESTARTED (a held action is never replayed); relaunch after 0.5, 1, 2, 4 s; five
//            failures within 60 s → phase `error` with a sentence.
//
// Written without TypeScript-only runtime syntax (no parameter properties, no enums) so `tools/computer-probe.ts` can run it from
// source under Node's type stripping.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import type { HelperSelection } from './helperPaths';
import { HELPER_RESTARTED, HELPER_UNAVAILABLE } from './messages';
import { judgePeer, runPeercheck, type PeerVerdict } from './peercheck';
import {
  classifyInbound, encodeFrame, FrameDecoder, HELPER_PROTOCOL, REQUIRED_FEATURES, timeoutFor,
  type HelloResult, type HelperEvent, type HelperMethod, type ParamsOf, type ResultOf,
} from './wire';

export type HelperTarget = Extract<HelperSelection, { kind: 'app' | 'fake' }>;
export type HelperClientPhase = 'off' | 'starting' | 'ready' | 'error';

export interface HelperClientState {
  phase: HelperClientPhase;
  error?: string;
  hello?: HelloResult;
  /** The helper's pid: from peercheck (the real helper) or the child (the fake). */
  pid?: number;
  fake: boolean;
  /** Launch attempts that failed within the current failure window. */
  failures: number;
}

export interface HelperTiming {
  connectBudgetMs: number;
  connectRetryMs: number;
  pingEveryMs: number;
  pingTimeoutMs: number;
  pingMisses: number;
  killGraceMs: number;
  backoffMs: readonly number[];
  maxFailures: number;
  failureWindowMs: number;
  timeoutsBeforeRestart: number;
  quitWaitMs: number;
}

export const DEFAULT_TIMING: HelperTiming = {
  connectBudgetMs: 5_000,
  connectRetryMs: 150,
  pingEveryMs: 2_000,
  pingTimeoutMs: 2_000,
  pingMisses: 3,
  killGraceMs: 2_000,
  backoffMs: [500, 1_000, 2_000, 4_000],
  maxFailures: 5,
  failureWindowMs: 60_000,
  timeoutsBeforeRestart: 2,
  quitWaitMs: 1_000,
};

export const HELPER_DID_NOT_START_MESSAGE = "The computer helper didn't start.";
export const WRONG_LAUNCH_MESSAGE = 'The helper was started the wrong way, so macOS would charge its permissions to another app.';
export const PROTOCOL_MESSAGE = 'The computer helper speaks another version of the protocol than this MuxCode.';
export const MISSING_FEATURES_MESSAGE = "The computer helper doesn't offer what this MuxCode needs.";
/** The helper closed the connection instead of answering hello: it did not accept this MuxCode as its peer (TF 5.17). */
export const REFUSED_BY_HELPER_MESSAGE = "The computer helper didn't accept this MuxCode.";
export const NESTED_HELPER_MESSAGE =
  "The helper is inside another app's bundle, so macOS would name that app in its permission prompts. It has to run from its own place: set up computer control again to install it in ~/Applications.";
export const REFUSED_BY_DEV_HELPER_MESSAGE = "The dev computer helper didn't accept this MuxCode: rebuild it with `npm run helper:dev` (it is pinned to this checkout's Electron).";
export const versionMessage = (helper: string, app: string): string => `The computer helper is version ${helper} and MuxCode is ${app}.`;

/**
 * Why a request failed: a helper error code (`not_authorized`, `busy`, Phase C's `covered`, `stale`…), or `timeout`, `restarted`,
 * `stopped`, `unavailable`. `data` is what the helper found, when it says (Phase C's input refusals: `{hit: HelperHit, partial?, dragReturned?,
 * dropCovered?, droppedOn?, droppedOnItem?}`; a stopped drag's `{dragReturned}` or `{dropCovered, droppedOn | droppedOnItem}`).
 */
export class HelperRequestError extends Error {
  readonly code: string;
  readonly data: Record<string, unknown> | undefined;
  constructor(code: string, message: string, data?: Record<string, unknown>) {
    super(message);
    this.name = 'HelperRequestError';
    this.code = code;
    this.data = data;
  }
}

export interface LaunchedHelper { child?: ChildProcess }

export interface HelperClientOptions {
  target: HelperTarget;
  appVersion: string;
  /** helperEnv.ts helperChildEnv(baseEnv, home): the env for `open` — which hands it to the helper (TF 5.17) — peercheck and the fake. */
  childEnv: () => Record<string, string>;
  /**
   * Run before every launch (release: helperInstall.ts verifyForLaunch). Resolves with the cdhash the listener must have (peercheck
   * pins it), or rejects with the sentence to show — which is final: nothing is launched, and the start loop stops.
   */
  prepareLaunch?: (target: HelperTarget) => Promise<{ cdhash?: string }>;
  /** Test seams. */
  launch?: (target: HelperTarget, env: Record<string, string>, running: ChildProcess | undefined) => Promise<LaunchedHelper>;
  verify?: (socket: net.Socket, target: HelperTarget, env: Record<string, string>, expectCdhash?: string) => Promise<PeerVerdict>;
  timing?: Partial<HelperTiming>;
  log?: (line: string) => void;
}

type Attempt = { ok: true } | { ok: false; message: string; fatal: boolean };
interface Pending {
  method: string;
  resolve: (r: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** `open -g -j -a <app>`: LaunchServices starts it (or finds it running) in the background, hidden, never frontmost. */
export function launchWithOpen(appPath: string, env: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/open', ['-g', '-j', '-a', appPath], { env, timeout: 10_000 }, (error) => (error ? reject(error) : resolve()));
  });
}

async function defaultLaunch(target: HelperTarget, env: Record<string, string>, running: ChildProcess | undefined): Promise<LaunchedHelper> {
  if (target.kind === 'app') {
    await launchWithOpen(target.appPath, env);
    return {};
  }
  if (running && running.exitCode === null && running.signalCode === null) return { child: running };
  const child = spawn(target.script, [], {
    env: { ...env, ...target.fakeEnv, MUXCODE_COMPUTER_SOCKET: target.socketPath },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  child.on('error', () => undefined);   // a missing script shows up as a connect failure
  return { child };
}

async function defaultVerify(socket: net.Socket, target: HelperTarget, env: Record<string, string>, expectCdhash?: string): Promise<PeerVerdict> {
  if (target.kind !== 'app') return { ok: true, pid: 0 };
  const report = await runPeercheck({ peercheckPath: target.peercheckPath, socket, expectIdentifier: target.bundleId, env });
  return judgePeer(report, { identifier: target.bundleId, executablePath: target.executablePath, ...(expectCdhash ? { cdhash: expectCdhash } : {}) });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class HelperClient extends EventEmitter {
  private readonly o: HelperClientOptions;
  private readonly timing: HelperTiming;
  private phase: HelperClientPhase = 'off';
  private error: string | undefined;
  private hello: HelloResult | undefined;
  private pid: number | undefined;
  private child: ChildProcess | undefined;
  private socket: net.Socket | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private failureTimes: number[] = [];
  private consecutiveTimeouts = 0;
  private pingMissed = 0;
  private pingTimer: NodeJS.Timeout | undefined;
  private pingInFlight = false;
  private running: Promise<HelperClientState> | undefined;
  /** Bumped by stop(): a start loop from an older generation gives up. */
  private generation = 0;

  constructor(o: HelperClientOptions) {
    super();
    this.o = o;
    this.timing = { ...DEFAULT_TIMING, ...o.timing };
  }

  state(): HelperClientState {
    return {
      phase: this.phase,
      ...(this.error ? { error: this.error } : {}),
      ...(this.hello ? { hello: this.hello } : {}),
      ...(this.pid ? { pid: this.pid } : {}),
      fake: this.o.target.kind === 'fake',
      failures: this.recentFailures(),
    };
  }

  /** Launches, connects, verifies and says hello; resolves once `ready` or `error` (it never rejects). */
  start(): Promise<HelperClientState> {
    if (this.phase === 'ready') return Promise.resolve(this.state());
    if (this.running) return this.running;
    this.failureTimes = [];
    this.running = this.loop(this.generation).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Quits the helper (best effort), closes the channel and stays off until start(). */
  async stop(): Promise<void> {
    this.generation += 1;
    this.stopPing();
    const socket = this.socket;
    if (socket && this.phase === 'ready') {
      await this.request('quit', {}, { timeoutMs: this.timing.quitWaitMs }).catch(() => undefined);
    }
    this.dropConnection(new HelperRequestError('stopped', HELPER_UNAVAILABLE));
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((r) => child.once('exit', () => r()));
      await Promise.race([exited, sleep(this.timing.quitWaitMs)]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    this.child = undefined;
    this.setPhase('off', undefined);
  }

  /** Quits the running helper and launches it again (Screen Recording can need a relaunch, Phase B). */
  async restart(): Promise<HelperClientState> {
    await this.stop();
    return this.start();
  }

  request<M extends HelperMethod>(method: M, params: ParamsOf<M>, opts?: { timeoutMs?: number }): Promise<ResultOf<M>> {
    const socket = this.socket;
    const usable = method === 'hello' || method === 'quit' || this.phase === 'ready';
    if (!socket || socket.destroyed || !usable) return Promise.reject(new HelperRequestError('unavailable', HELPER_UNAVAILABLE));
    const id = this.nextId++;
    const timeoutMs = opts?.timeoutMs ?? timeoutFor(method);
    return new Promise<ResultOf<M>>((resolve, reject) => {
      const timer = setTimeout(() => this.timedOut(id), timeoutMs);
      this.pending.set(id, { method, resolve: resolve as (r: unknown) => void, reject, timer });
      try {
        socket.write(encodeFrame({ id, m: method, p: params as Record<string, unknown> }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  // ------------------------------------------------------------------------------------------ the start loop

  private async loop(generation: number): Promise<HelperClientState> {
    this.setPhase('starting', undefined);
    for (;;) {
      const result = await this.attempt(generation);
      if (generation !== this.generation) return this.state();
      if (result.ok) {
        this.consecutiveTimeouts = 0;
        this.pingMissed = 0;
        this.setPhase('ready', undefined);
        this.startPing();
        return this.state();
      }
      this.log(`attempt failed: ${result.message}`);
      const failures = this.recordFailure();
      if (result.fatal || failures >= this.timing.maxFailures) {
        this.setPhase('error', result.message);
        return this.state();
      }
      this.error = result.message;
      const backoff = this.timing.backoffMs[Math.min(failures - 1, this.timing.backoffMs.length - 1)] ?? 0;
      await sleep(backoff);
      if (generation !== this.generation) return this.state();
    }
  }

  private async attempt(generation: number): Promise<Attempt> {
    const env = this.o.childEnv();
    const target = this.o.target;
    let expectCdhash: string | undefined;
    if (this.o.prepareLaunch) {
      try {
        expectCdhash = (await this.o.prepareLaunch(target)).cdhash;
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e), fatal: true };
      }
      if (generation !== this.generation) return { ok: false, message: HELPER_UNAVAILABLE, fatal: false };
    }
    try {
      const launched = await (this.o.launch ?? defaultLaunch)(target, env, this.child);
      if (generation !== this.generation) {
        if (launched.child && launched.child !== this.child) launched.child.kill('SIGKILL');
        return { ok: false, message: HELPER_UNAVAILABLE, fatal: false };
      }
      if (launched.child) {
        this.child = launched.child;
        this.pid = launched.child.pid;
      }
    } catch (e) {
      return { ok: false, message: `${HELPER_DID_NOT_START_MESSAGE} (${e instanceof Error ? e.message : String(e)})`, fatal: false };
    }
    const socket = await this.connect(target.socketPath, generation);
    if (!socket) return { ok: false, message: HELPER_DID_NOT_START_MESSAGE, fatal: false };

    const verdict = await (this.o.verify ?? defaultVerify)(socket, target, env, expectCdhash);
    if (!verdict.ok) {
      socket.destroy();
      if (verdict.otherCopy) await this.kill(verdict.otherCopy);
      return { ok: false, message: verdict.message, fatal: verdict.fatal };
    }
    if (generation !== this.generation) {
      socket.destroy();
      return { ok: false, message: HELPER_UNAVAILABLE, fatal: false };
    }
    if (target.kind === 'app') this.pid = verdict.pid;
    this.adopt(socket);

    let hello: HelloResult;
    try {
      hello = await this.request('hello', { protocol: HELPER_PROTOCOL, appVersion: this.o.appVersion });
    } catch (e) {
      const code = e instanceof HelperRequestError ? e.code : 'internal';
      await this.quitAndDrop();
      if (code === 'version') return { ok: false, message: e instanceof Error && e.message ? e.message : PROTOCOL_MESSAGE, fatal: false };
      if (code === 'restarted') {
        const dev = target.kind === 'app' && target.build === 'dev';
        return { ok: false, message: dev ? REFUSED_BY_DEV_HELPER_MESSAGE : REFUSED_BY_HELPER_MESSAGE, fatal: false };
      }
      return { ok: false, message: e instanceof Error ? e.message : String(e), fatal: false };
    }
    const release = target.kind === 'app' && target.build === 'release';
    if (hello.standalone === false) {
      await this.quitAndDrop();
      return { ok: false, message: NESTED_HELPER_MESSAGE, fatal: true };
    }
    let refusal: string | undefined;
    if (hello.protocol !== HELPER_PROTOCOL) refusal = PROTOCOL_MESSAGE;
    else if (release && hello.helperVersion !== this.o.appVersion) refusal = versionMessage(hello.helperVersion, this.o.appVersion);
    else if (hello.responsibleSelf === false) refusal = WRONG_LAUNCH_MESSAGE;
    else if (!REQUIRED_FEATURES.every((f) => Array.isArray(hello.features) && hello.features.includes(f))) refusal = MISSING_FEATURES_MESSAGE;
    if (refusal) {
      await this.quitAndDrop();
      return { ok: false, message: refusal, fatal: false };
    }
    if (target.kind === 'app' && typeof hello.pid === 'number' && hello.pid !== this.pid) {
      // peercheck named the listener; hello names itself. They are one process or something is very wrong.
      await this.quitAndDrop();
      return { ok: false, message: HELPER_DID_NOT_START_MESSAGE, fatal: false };
    }
    this.hello = hello;
    // Only a dev helper accepts a peer whose launch its exec screen flagged, and then lends it none of its permissions (CC-SEC-2).
    if (typeof hello.peerScreen === 'string') {
      this.log(`this MuxCode was started with ${hello.peerScreen}, so the helper lends it none of its permissions`);
    }
    return { ok: true };
  }

  private async connect(socketPath: string, generation: number): Promise<net.Socket | undefined> {
    const deadline = Date.now() + this.timing.connectBudgetMs;
    for (;;) {
      if (generation !== this.generation) return undefined;
      const socket = await new Promise<net.Socket | undefined>((resolve) => {
        const s = net.createConnection(socketPath);
        const fail = () => {
          s.destroy();
          resolve(undefined);
        };
        s.once('connect', () => {
          s.off('error', fail);
          resolve(s);
        });
        s.once('error', fail);
      });
      if (socket) return socket;
      if (Date.now() + this.timing.connectRetryMs > deadline) return undefined;
      await sleep(this.timing.connectRetryMs);
    }
  }

  // ------------------------------------------------------------------------------------------ the connection

  private adopt(socket: net.Socket): void {
    this.socket = socket;
    const decoder = new FrameDecoder();
    socket.on('data', (chunk: Buffer) => {
      let frames: Record<string, unknown>[];
      try {
        frames = decoder.push(chunk);
      } catch (e) {
        // A helper that breaks the framing is not trusted to be in any state: stop it, and the crash path relaunches it.
        this.log(`bad frame from the helper: ${e instanceof Error ? e.message : String(e)}`);
        void this.killAndRelaunch();
        return;
      }
      for (const frame of frames) this.inbound(frame);
    });
    socket.on('error', () => undefined);
    socket.on('close', () => this.closed(socket));
    // peercheck borrowed the socket as a child's stdio, which stops the parent reading it (see peercheck.ts).
    socket.resume();
  }

  private inbound(frame: Record<string, unknown>): void {
    const message = classifyInbound(frame);
    if (message.kind === 'response') {
      const pending = this.pending.get(message.frame.id);
      if (!pending) return;
      this.pending.delete(message.frame.id);
      clearTimeout(pending.timer);
      if (pending.method !== 'ping') this.consecutiveTimeouts = 0;
      // A null result is an answer (elementAt: nothing there); only a missing one reads as {}.
      if (message.frame.ok) pending.resolve(message.frame.r === undefined ? {} : message.frame.r);
      else pending.reject(new HelperRequestError(message.frame.e.code, message.frame.e.message, message.frame.e.data));
    } else if (message.kind === 'event') {
      this.emit('event', message.frame satisfies HelperEvent);
    }
  }

  private timedOut(id: number): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.reject(new HelperRequestError('timeout', `The computer helper didn't answer ${pending.method} in time.`));
    if (pending.method === 'ping' || pending.method === 'hello' || pending.method === 'quit') return;
    this.consecutiveTimeouts += 1;
    if (this.consecutiveTimeouts >= this.timing.timeoutsBeforeRestart && this.phase === 'ready') {
      this.log(`${this.consecutiveTimeouts} timeouts in a row: restarting the helper`);
      void this.killAndRelaunch();
    }
  }

  /** The socket closed. While ready that is a crash: everything in flight fails, and the helper is launched again. */
  private closed(socket: net.Socket): void {
    if (this.socket !== socket) return;
    this.socket = undefined;
    this.rejectAll(new HelperRequestError('restarted', HELPER_RESTARTED));
    if (this.phase !== 'ready') return;
    this.stopPing();
    this.log('the helper connection closed; relaunching');
    this.recordFailure();
    const generation = this.generation;
    this.setPhase('starting', undefined);
    this.running = (async () => {
      const backoff = this.timing.backoffMs[0] ?? 0;
      await sleep(backoff);
      if (generation !== this.generation) return this.state();
      if (this.recentFailures() >= this.timing.maxFailures) {
        this.setPhase('error', HELPER_DID_NOT_START_MESSAGE);
        return this.state();
      }
      return this.loop(generation);
    })().finally(() => {
      this.running = undefined;
    });
  }

  private rejectAll(error: HelperRequestError): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(error);
    }
  }

  private dropConnection(error: HelperRequestError): void {
    const socket = this.socket;
    this.socket = undefined;
    this.rejectAll(error);
    socket?.destroy();
  }

  private async quitAndDrop(): Promise<void> {
    await this.request('quit', {}, { timeoutMs: this.timing.quitWaitMs }).catch(() => undefined);
    this.dropConnection(new HelperRequestError('restarted', HELPER_RESTARTED));
    // The fake is our child: make sure it is gone before the next attempt spawns another on the same socket.
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      await Promise.race([new Promise<void>((r) => child.once('exit', () => r())), sleep(this.timing.quitWaitMs)]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }

  private async killAndRelaunch(): Promise<void> {
    const pid = this.pid;
    if (pid) await this.kill(pid);
    // Closing the socket runs the crash path: in-flight requests fail with HELPER_RESTARTED, then the relaunch.
    this.socket?.destroy();
  }

  /** SIGTERM, then SIGKILL after the grace period if it is still there. */
  private async kill(pid: number): Promise<void> {
    if (pid <= 1 || pid === process.pid) return;
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return;
    }
    const deadline = Date.now() + this.timing.killGraceMs;
    while (Date.now() < deadline && alive(pid)) await sleep(50);
    if (alive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // gone
      }
    }
  }

  // ------------------------------------------------------------------------------------------ the ping

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => void this.ping(), this.timing.pingEveryMs);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
    this.pingInFlight = false;
  }

  private async ping(): Promise<void> {
    if (this.pingInFlight || this.phase !== 'ready') return;
    this.pingInFlight = true;
    try {
      await this.request('ping', {}, { timeoutMs: this.timing.pingTimeoutMs });
      this.pingMissed = 0;
    } catch (e) {
      if (e instanceof HelperRequestError && e.code === 'timeout') {
        this.pingMissed += 1;
        if (this.pingMissed >= this.timing.pingMisses && this.phase === 'ready') {
          this.log(`${this.pingMissed} pings missed: restarting the helper`);
          this.pingMissed = 0;
          void this.killAndRelaunch();
        }
      }
    } finally {
      this.pingInFlight = false;
    }
  }

  // ------------------------------------------------------------------------------------------ bookkeeping

  private recordFailure(): number {
    const now = Date.now();
    this.failureTimes = this.failureTimes.filter((t) => now - t < this.timing.failureWindowMs);
    this.failureTimes.push(now);
    return this.failureTimes.length;
  }

  private recentFailures(): number {
    const now = Date.now();
    return this.failureTimes.filter((t) => now - t < this.timing.failureWindowMs).length;
  }

  private setPhase(phase: HelperClientPhase, error: string | undefined): void {
    this.phase = phase;
    this.error = error;
    if (phase !== 'ready') this.hello = undefined;
    this.emit('state', this.state());
  }

  private log(line: string): void {
    this.o.log?.(`[computer helper] ${line}`);
  }
}
