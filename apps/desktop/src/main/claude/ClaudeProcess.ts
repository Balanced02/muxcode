// Spawn + NDJSON framing + control request correlation (docs/ARCHITECTURE.md §5.4, TF 5.4, TF 5.6).
//
// - stdout is UTF-8 NDJSON. Lines are split on raw bytes and decoded only when complete, so chunk boundaries inside a multi-byte
//   character, CRLF endings, blank lines and very long lines (tool results with images run to many MB) are all safe. A line that is
//   not a JSON object is forwarded to the stderr log.
// - `control_response` frames answering our own `mux-<n>` requests settle request(); everything else (including CLI -> host
//   `control_request` and `control_cancel_request`) goes to onFrame. `keep_alive` is dropped.
// - Writes after the process exited, or after closeInput(), are no-ops (trySend() reports false).
// - The CLI leads its own process group (spawned `detached`): a SIGKILL goes to the group, so the MCP servers it started die with it, and
//   when a CLI we signalled exits, whatever is left of its group is killed too (src/main/processGroup.ts). Its Bash tool commands are NOT
//   in that group: every one, foreground and background, leads a process group of its own (TF 5.4 Exit). Only the CLI's own SIGTERM
//   handling stops them, so a stop always sends SIGTERM to the CLI's pid first (waitForExit); a SIGKILL, to the CLI or its group, leaves
//   them running as orphans of launchd. That is the residual risk of the escalation, 2 s after a SIGTERM the CLI did not act on.
// - A chat CLI is recorded in the crash registry while it runs (`registry`, claude/cliRegistry.ts): a later run stops one a crash left.

import { spawn as spawnChild, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { killProcessGroup } from '../processGroup';

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const KILL_ESCALATION_MS = 2_000;
export const STDERR_RING_BYTES = 64 * 1024;
/** Grace between 'exit' and a missing 'close' (a grandchild holding the pipes open) before the process counts as exited. */
export const CLOSE_GRACE_MS = 2_000;
export const MAX_FORWARDED_LINE_CHARS = 8 * 1024;
/** setTimeout turns anything above 2^31-1 ms (about 24.8 days) into 1 ms: longer timeouts mean "no timeout" here. */
export const MAX_TIMER_MS = 2_147_483_647;

export interface ClaudeProcessOptions {
  binary: string; cwd: string; env: Record<string, string>; args: string[];
  onFrame: (frame: any) => void;                    // every stdout JSON object except control_response to our own requests
  onStderr?: (text: string) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  /**
   * The crash registry (claude/cliRegistry.ts CliRegistry; chat sessions only, §5.4): the CLI is recorded once it runs (pid and binary)
   * and forgotten when it exits.
   */
  registry?: CliRegistrar;
}

/** What ClaudeProcess needs of the crash registry. Neither call may reject. */
export interface CliRegistrar {
  record(pid: number, binary: string): Promise<void>;
  forget(pid: number): Promise<void>;
}

export type ControlRequestFailure = 'error' | 'timeout' | 'exit' | 'not_sent';

/** Rejection reason of ClaudeProcess.request(). `message` is the CLI's error string verbatim for kind 'error'. */
export class ControlRequestError extends Error {
  constructor(message: string, readonly subtype: string, readonly requestId: string, readonly kind: ControlRequestFailure) {
    super(message);
    this.name = 'ControlRequestError';
  }
}

/** Incremental NDJSON decoder over raw bytes. */
export class NdjsonDecoder {
  private parts: Buffer[] = [];
  private partBytes = 0;

  constructor(private readonly onObject: (value: Record<string, unknown>) => void, private readonly onInvalid: (line: string) => void) {}

  push(chunk: Buffer): void {
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, start);
      if (nl < 0) break;
      const piece = chunk.subarray(start, nl);
      if (this.partBytes > 0) {
        this.parts.push(piece);
        const line = Buffer.concat(this.parts, this.partBytes + piece.length);
        this.parts = [];
        this.partBytes = 0;
        this.emit(line);
      } else {
        this.emit(piece);
      }
      start = nl + 1;
    }
    if (start < chunk.length) {
      // Copy: the remainder may be a small slice of a large chunk.
      const rest = Buffer.from(chunk.subarray(start));
      this.parts.push(rest);
      this.partBytes += rest.length;
    }
  }

  /** Flushes a final line that had no trailing newline. */
  end(): void {
    if (this.partBytes === 0) return;
    const line = Buffer.concat(this.parts, this.partBytes);
    this.parts = [];
    this.partBytes = 0;
    this.emit(line);
  }

  private emit(bytes: Buffer): void {
    let end = bytes.length;
    if (end > 0 && bytes[end - 1] === 0x0d) end--;             // CRLF
    const text = bytes.toString('utf8', 0, end);
    if (text.trim() === '') return;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      this.onInvalid(text);
      return;
    }
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) this.onObject(value as Record<string, unknown>);
    else this.onInvalid(text);
  }
}

interface PendingRequest {
  subtype: string;
  resolve: (value: any) => void;
  reject: (reason: ControlRequestError) => void;
  timer?: NodeJS.Timeout;
}

type ExitResult = { code: number | null; signal: NodeJS.Signals | null };

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Node reports a missing cwd as `spawn <binary> ENOENT` (and a file as cwd as ENOTDIR): say which one it was. */
export function describeSpawnError(err: Error, cwd: string | undefined): Error {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' && cwd !== undefined && !existsSync(cwd)) return new Error(`working directory ${cwd} does not exist`);
  if (code === 'ENOTDIR' && cwd !== undefined && !isDirectory(cwd)) return new Error(`working directory ${cwd} is not a directory`);
  return err;
}

/** ARCHITECTURE §0 rule 5 / TF 5.2: an `initialize` carrying a systemPrompt key would replace Claude Code's default prompt. */
function initializeWithSystemPrompt(frame: object): boolean {
  const f = frame as { type?: unknown; request?: unknown };
  if (f.type !== 'control_request' || !f.request || typeof f.request !== 'object') return false;
  const r = f.request as Record<string, unknown>;
  return r.subtype === 'initialize' && Object.prototype.hasOwnProperty.call(r, 'systemPrompt');
}

export class ClaudeProcess {
  static spawn(o: ClaudeProcessOptions): ClaudeProcess {
    // env is passed as given (built by buildChildEnv); nothing from process.env is merged in.
    let child: ChildProcess;
    try {
      // detached = setsid: the CLI leads a new process group (and has no controlling terminal; it only speaks stream-json on pipes).
      // It still exits when MuxCode goes away: its stdin closes.
      child = spawnChild(o.binary, o.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    } catch (e) {
      // Node throws synchronously for some failures (an empty binary path, a cwd that is a file (ENOTDIR), a NUL byte in
      // argv/env, E2BIG). Report them like an asynchronous ENOENT: spawnError, no pid, exit { code: null, signal: null }.
      const stub = Object.assign(new EventEmitter(), { pid: undefined, stdin: null, stdout: null, stderr: null, kill: () => false });
      const proc = new ClaudeProcess(stub as unknown as ChildProcess, o);
      const err = e instanceof Error ? e : new Error(String(e));
      proc.spawnError = describeSpawnError(err, o.cwd);   // known now: request() errors name it; callbacks still run on the next tick
      process.nextTick(() => {
        stub.emit('error', err);
        stub.emit('close', null, null);
      });
      return proc;
    }
    const proc = new ClaudeProcess(child, o);
    proc.ownGroup = child.pid !== undefined;
    if (child.pid !== undefined && o.registry) {
      proc.registry = o.registry;
      void o.registry.record(child.pid, o.binary);
    }
    return proc;
  }

  readonly pid?: number;
  /** Set when the binary could not be started (ENOENT, EACCES, bad cwd). */
  spawnError?: Error;

  private readonly pending = new Map<string, PendingRequest>();
  private readonly decoder: NdjsonDecoder;
  private readonly stderrDecoder = new StringDecoder('utf8');
  private stderrRing = '';
  private seq = 0;
  private inputClosed = false;
  private sawExit?: ExitResult;
  private result?: ExitResult;
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly exitWaiters: ((r: ExitResult) => void)[] = [];
  /** Spawned by spawn() as the leader of its own process group (kill(-pid) reaches its children). */
  private ownGroup = false;
  /** kill() sent a signal: once the CLI is gone, the rest of its group is killed as well. */
  private signalled = false;
  /** The crash registry this CLI is recorded in until it exits (spawn() with `registry`). */
  private registry?: CliRegistrar;

  /** Prefer ClaudeProcess.spawn(). Public so tests can wrap a child-like object with piped stdio. */
  constructor(private readonly child: ChildProcess,
    private readonly o: Pick<ClaudeProcessOptions, 'onFrame' | 'onStderr' | 'onExit'> & { cwd?: string }) {
    this.pid = child.pid;
    this.decoder = new NdjsonDecoder((frame) => this.route(frame), (line) => this.invalidLine(line));

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (this.result) return;
      this.decoder.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (this.result) return;
      const text = typeof chunk === 'string' ? chunk : this.stderrDecoder.write(chunk);
      if (text) this.stderrText(text);
    });
    child.stdin?.on('error', () => { this.inputClosed = true; });   // EPIPE after the CLI exited
    child.stdout?.on('error', () => { /* surfaced through exit */ });
    child.stderr?.on('error', () => { /* surfaced through exit */ });

    let spawnErrorReported = false;
    child.on('error', (err) => {
      if (child.pid === undefined && !spawnErrorReported) {
        spawnErrorReported = true;
        this.spawnError ??= describeSpawnError(err, this.o.cwd);
        this.stderrText(`[muxcode] could not start the claude binary: ${this.spawnError.message}\n`);
      }
    });
    child.on('exit', (code, signal) => {
      this.sawExit = { code, signal };
      this.inputClosed = true;
      // A CLI stopped with a signal may leave MCP servers behind in its group (its tool commands lead groups of their own, see above).
      if (this.signalled && this.ownGroup) killProcessGroup(this.pid, 'SIGKILL');
      if (this.registry) void this.registry.forget(this.pid!);
      const t = setTimeout(() => this.finalize(code, signal), CLOSE_GRACE_MS);
      t.unref?.();
      this.timers.add(t);
    });
    child.on('close', (code, signal) => this.finalize(code, signal));
  }

  get exited(): boolean {
    return this.result !== undefined;
  }

  /** The last ~64 KB of stderr (plus non-JSON stdout lines), for error reports. */
  stderrTail(): string {
    return this.stderrRing;
  }

  /**
   * JSON.stringify + '\n'. Returns false (and writes nothing) once the process exited or its input was closed, and for an
   * `initialize` control_request that carries a systemPrompt key (never sent, whichever write path is used).
   */
  trySend(frame: object): boolean {
    const stdin = this.child.stdin;
    if (this.result || this.sawExit || this.inputClosed || !stdin || stdin.destroyed || stdin.writableEnded) return false;
    if (initializeWithSystemPrompt(frame)) {
      console.error('[ClaudeProcess] refused to send an initialize request carrying systemPrompt (ARCHITECTURE §0 rule 5)');
      return false;
    }
    const line = `${JSON.stringify(frame)}\n`;   // may throw (circular, BigInt) before anything is written
    stdin.write(line);
    return true;
  }

  send(frame: object): void {                                          // JSON.stringify + '\n'; no-op after exit / closeInput
    this.trySend(frame);
  }

  request<T = any>(subtype: string, payload?: object, timeoutMs?: number): Promise<T> { // control_request; rejects on error response/timeout/exit
    const requestId = `mux-${++this.seq}`;
    if (subtype === 'initialize' && payload && Object.prototype.hasOwnProperty.call(payload, 'systemPrompt')) {
      // ARCHITECTURE §0 rule 5 / TF 5.2: a systemPrompt key replaces Claude Code's default prompt.
      return Promise.reject(new ControlRequestError('initialize must not carry systemPrompt', subtype, requestId, 'not_sent'));
    }
    const ms = timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    return new Promise<T>((resolve, reject) => {
      if (this.result || this.sawExit) {
        const why = this.spawnError ? `the claude binary could not be started (${this.spawnError.message})` : 'the claude process has exited';
        reject(new ControlRequestError(`control request ${subtype} not sent: ${why}`, subtype, requestId, 'exit'));
        return;
      }
      const entry: PendingRequest = { subtype, resolve, reject };
      this.pending.set(requestId, entry);
      let sent: boolean;
      try {
        sent = this.trySend({ type: 'control_request', request_id: requestId, request: { ...payload, subtype } });
      } catch (e) {
        this.pending.delete(requestId);
        reject(new ControlRequestError(`control request ${subtype} not sent: ${e instanceof Error ? e.message : String(e)}`,
          subtype, requestId, 'not_sent'));
        return;
      }
      if (!sent) {
        this.pending.delete(requestId);
        const why = this.spawnError ? `the claude binary could not be started (${this.spawnError.message})` : 'process input is closed';
        reject(new ControlRequestError(`control request ${subtype} not sent: ${why}`, subtype, requestId, 'not_sent'));
        return;
      }
      if (Number.isFinite(ms) && ms > 0 && ms <= MAX_TIMER_MS) {
        entry.timer = setTimeout(() => {
          this.timers.delete(entry.timer!);
          if (!this.pending.delete(requestId)) return;
          this.trySend({ type: 'control_cancel_request', request_id: requestId });
          reject(new ControlRequestError(`control request ${subtype} timed out after ${ms} ms`, subtype, requestId, 'timeout'));
        }, ms);
        this.timers.add(entry.timer);
      }
    });
  }

  respond(requestId: string, response: object): void {                // control_response success
    this.send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  respondError(requestId: string, error: string): void {
    this.send({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error } });
  }

  sendUser(text: string): void {                                      // {type:'user',message:{role:'user',content:text},parent_tool_use_id:null,session_id:''}
    this.send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' });
  }

  /** Ends stdin. Closing it while idle makes the CLI exit 0 (TF 5.4). */
  closeInput(): void {
    if (this.inputClosed) return;
    this.inputClosed = true;
    const stdin = this.child.stdin;
    if (stdin && !stdin.destroyed && !stdin.writableEnded) stdin.end();
  }

  /**
   * Signals the CLI (default SIGTERM, to its pid: its handler stops its tool commands and exits 143). SIGKILL goes to its whole process
   * group (MCP servers), also when the CLI itself already exited but its pipes are still held open; it never reaches the tool commands,
   * which lead groups of their own (TF 5.4), so use it only after a SIGTERM had its chance (waitForExit). After exit and close this is a
   * no-op.
   */
  kill(signal?: NodeJS.Signals): void {
    if (this.result) return;
    const sig = signal ?? 'SIGTERM';
    if (this.sawExit) {
      if (sig === 'SIGKILL' && this.ownGroup) killProcessGroup(this.pid, 'SIGKILL');
      return;
    }
    this.signalled = true;
    if (sig === 'SIGKILL' && this.ownGroup && killProcessGroup(this.pid, 'SIGKILL')) return;
    try {
      this.child.kill(sig);
    } catch {
      /* already gone */
    }
  }

  /**
   * Resolves once the process exited. With `timeoutMs`, sends SIGTERM to the CLI when it is still running after that long, then SIGKILL
   * to its group KILL_ESCALATION_MS later (a tool command the CLI had not stopped by then is left behind, TF 5.4). Without it, waits
   * indefinitely.
   */
  waitForExit(timeoutMs?: number): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    if (this.result) return Promise.resolve(this.result);
    return new Promise((resolve) => {
      this.exitWaiters.push(resolve);
      if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs > MAX_TIMER_MS) return;
      const term = setTimeout(() => {
        this.timers.delete(term);
        if (this.result) return;
        this.kill('SIGTERM');
        const hard = setTimeout(() => {
          this.timers.delete(hard);
          this.kill('SIGKILL');
        }, KILL_ESCALATION_MS);
        this.timers.add(hard);
      }, Math.max(0, timeoutMs));
      this.timers.add(term);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private route(frame: Record<string, unknown>): void {
    if (frame.type === 'keep_alive') return;
    if (frame.type === 'control_response') {
      const r = frame.response as { subtype?: unknown; request_id?: unknown; response?: unknown; error?: unknown } | undefined;
      const id = r?.request_id;
      if (typeof id === 'string') {
        const p = this.pending.get(id);
        if (p) {
          this.pending.delete(id);
          if (p.timer) {
            clearTimeout(p.timer);
            this.timers.delete(p.timer);
          }
          if (r!.subtype === 'success') p.resolve(r!.response ?? {});
          else {
            const message = typeof r!.error === 'string' && r!.error ? r!.error : `control request ${p.subtype} failed`;
            p.reject(new ControlRequestError(message, p.subtype, id, 'error'));
          }
          return;
        }
        if (this.isOwnRequestId(id)) return;                 // late answer to a request that already timed out
      }
    }
    try {
      this.o.onFrame(frame);
    } catch (e) {
      console.error('[ClaudeProcess] onFrame threw', e);
    }
  }

  private isOwnRequestId(id: string): boolean {
    const m = /^mux-(\d+)$/.exec(id);
    return !!m && Number(m[1]) >= 1 && Number(m[1]) <= this.seq;
  }

  private invalidLine(line: string): void {
    const shown = line.length > MAX_FORWARDED_LINE_CHARS
      ? `${line.slice(0, MAX_FORWARDED_LINE_CHARS)}… (${line.length - MAX_FORWARDED_LINE_CHARS} more chars)`
      : line;
    this.stderrText(`[stdout, not JSON] ${shown}\n`);
  }

  private stderrText(text: string): void {
    this.stderrRing += text;
    if (this.stderrRing.length > STDERR_RING_BYTES) this.stderrRing = this.stderrRing.slice(-STDERR_RING_BYTES);
    if (!this.o.onStderr) return;
    try {
      this.o.onStderr(text);
    } catch (e) {
      console.error('[ClaudeProcess] onStderr threw', e);
    }
  }

  private finalize(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.result) return;
    // Deliver whatever complete output is left before announcing the exit.
    this.decoder.end();
    const tail = this.stderrDecoder.end();
    if (tail) this.stderrText(tail);

    const exit = this.sawExit ?? { code, signal };
    const result: ExitResult = this.spawnError ? { code: null, signal: null } : exit;
    this.result = result;
    this.inputClosed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    // After a 'close' timeout the pipes may still be held by a grandchild: stop reading them.
    this.child.stdout?.destroy();
    this.child.stderr?.destroy();

    const why = this.spawnError
      ? `the claude binary could not be started (${this.spawnError.message})`
      : `the claude process exited (${result.signal ?? `code ${result.code}`})`;
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new ControlRequestError(`control request ${p.subtype} failed: ${why}`, p.subtype, id, 'exit'));
    }
    this.pending.clear();

    if (this.o.onExit) {
      try {
        this.o.onExit(result.code, result.signal);
      } catch (e) {
        console.error('[ClaudeProcess] onExit threw', e);
      }
    }
    for (const w of this.exitWaiters.splice(0)) w(result);
  }
}
