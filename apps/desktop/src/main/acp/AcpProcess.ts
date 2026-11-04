// ACP transport: spawn + JSON-RPC 2.0 over NDJSON + request correlation + lifecycle (docs/ARCHITECTURE.md §5.4b, TF 10.5, TF 10.12).
// Generic: nothing here knows Grok but the local refusals below (grok design D11). The `_x.ai` extensions, sign-in, billing and turns
// are grok/*.
//
// - stdout is UTF-8 NDJSON, framed by claude/ClaudeProcess.ts's NdjsonDecoder (split multi-byte characters, CRLF, blank lines and lines
//   of many MB are safe). A line that is not JSON goes to the stderr ring as `[stdout, not JSON] …`, JSON that is not a JSON-RPC
//   message (an array, a scalar, an object with neither a method nor an answer) as `[stdout, not JSON-RPC] …`.
// - Both sides number their own requests, and the agent's first request carries `id: 0` (TF 10.5): no id is ever tested for truthiness.
//   Our ids are 1, 2, 3, …; a response settles request() only when its id is a number we are still waiting for. A late answer (after a
//   timeout) or one to an id we never sent is dropped and noted in the ring. A timeout sends nothing: ACP has no cancel for an ordinary
//   request.
// - An agent → client request goes to `onRequest`; 'unhandled' (or no handler) answers -32601 at once, so the agent never waits on a
//   method MuxCode does not speak (fs/*, terminal/*, x.ai/ask_user_question, TF 10.5). Each incoming request is answered at most once.
// - The process lifecycle is ClaudeProcess's, copied, not shared (CP stays byte for byte): the agent leads its own process group
//   (`detached`); it counts as exited on `close`, or 2 s after `exit` while a grandchild holds the pipes; then pending requests reject
//   (`exit`), `onExit` runs once and waitForExit resolves. stop() is EOF, then a grace, then SIGTERM, then SIGKILL to the group 2 s later
//   (D21: Grok exits by itself 2.2–2.9 s after an idle EOF and about 3.2 s after one with a permission pending, TF 10.12).
// - A chat agent is recorded in the crash registry while it runs (`registry`, claude/cliRegistry.ts), as a Claude chat CLI is.

import { spawn as spawnChild, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import {
  isNotification, isRequest, isResponse, JSONRPC_INTERNAL_ERROR, JSONRPC_METHOD_NOT_FOUND, responseError, type JsonRpcId,
} from '@shared/acp/types';
import {
  CLOSE_GRACE_MS, DEFAULT_REQUEST_TIMEOUT_MS, describeSpawnError, KILL_ESCALATION_MS, MAX_FORWARDED_LINE_CHARS, MAX_TIMER_MS,
  NdjsonDecoder, STDERR_RING_BYTES, type CliRegistrar,
} from '../claude/ClaudeProcess';
import { killProcessGroup } from '../processGroup';

/** request()'s default timeout. `session/prompt` passes MAX_TIMER_MS or more (no timeout): a turn is as long as it takes. */
export const ACP_DEFAULT_REQUEST_TIMEOUT_MS = DEFAULT_REQUEST_TIMEOUT_MS;
/** stop()'s default grace between EOF and SIGTERM (D21; TF 10.12 measured 2.2–3.2 s). */
export const ACP_EXIT_GRACE_MS = 4_000;

export interface AcpProcessOptions {
  binary: string; args: string[]; cwd: string; env: Record<string, string>;
  /** Names the process in messages: "the grok process exited". Default 'agent'. */
  name?: string;
  /** Every notification from the agent (a method and no id). */
  onNotification?: (method: string, params: unknown) => void;
  /**
   * Every request from the agent (a method and an id, `0` included). Return 'handled' when it will be (or was) answered with
   * respond()/respondError(); 'unhandled' answers -32601 at once. A handler that throws answers -32603.
   */
  onRequest?: (method: string, id: JsonRpcId, params: unknown) => 'handled' | 'unhandled';
  onStderr?: (text: string) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  /** The crash registry (chat sessions only, §5.4): the agent is recorded once it runs and forgotten when it exits. */
  registry?: CliRegistrar;
  /**
   * What `session/new|load|resume` must carry. `'grok'` (the default) requires boolean `_meta.yoloMode` and `_meta.autoMode` (TF 10.7).
   * `'plain'` does not: Copilot's open is `{cwd, mcpServers}` and must not be given Grok's meta. Auth methods and system-prompt keys are
   * refused either way.
   */
  sessionMeta?: 'grok' | 'plain';
  /** Replaces acpRefusal for a client that is not ACP but shares this transport (Codex's app-server, TF 13.1). */
  refusal?: (method: string, params: unknown) => string | undefined;
}

export type AcpRequestFailure = 'error' | 'timeout' | 'exit' | 'not_sent';

/** Rejection reason of AcpProcess.request(). For kind 'error', `message`, `code` and `data` are the agent's JSON-RPC error verbatim. */
export class AcpRequestError extends Error {
  constructor(message: string, readonly method: string, readonly kind: AcpRequestFailure, readonly code?: number, readonly data?: unknown,
    readonly requestId?: number) {
    super(message);
    this.name = 'AcpRequestError';
  }
}

// ---- D11: what MuxCode never sends (§0 rules 1 and 5, TF 10.3, TF 10.5, TF 10.7) ----

/**
 * Sign-in over ACP: `authenticate`, and the device-code pair the docs spell `x.ai/auth/*` (the wire adds `_`, TF 10.5). Every sign-in is
 * the unmodified `grok login --device-auth`, run visibly (TF 10.3); a background one could bind whichever account a browser holds.
 */
export const ACP_REFUSED_METHODS: ReadonlySet<string> = new Set([
  'authenticate', '_x.ai/auth/get_url', '_x.ai/auth/submit_code', 'x.ai/auth/get_url', 'x.ai/auth/submit_code',
]);
/** `_meta` keys that replace the agent's prompt, rules, profile or plugins (the ACP form of "never send systemPrompt", TF 10.5). */
export const ACP_REFUSED_META_KEYS: readonly string[] = ['systemPromptOverride', 'rules', 'agentProfile', 'pluginDirs'];
/** Every open names its permission mode: boolean `_meta.yoloMode` and `_meta.autoMode`, the ACP form of `--permission-mode` (TF 10.7). */
export const ACP_SESSION_OPEN_METHODS: ReadonlySet<string> = new Set(['session/new', 'session/load', 'session/resume']);

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Why AcpProcess refuses to send `method` with `params` (D11), else undefined. Pure; the key's presence is enough, whatever its value.
 * `sessionMeta` defaults to `'grok'`, so a caller that does not pass it still requires yolo and auto meta on a session open.
 */
export function acpRefusal(method: string, params: unknown, sessionMeta: 'grok' | 'plain' = 'grok'): string | undefined {
  if (ACP_REFUSED_METHODS.has(method)) return `${method} is never sent: Grok signs in only through a visible grok login (TF 10.3)`;
  const meta = isObject(params) && isObject(params._meta) ? params._meta : undefined;
  if (meta) {
    const key = ACP_REFUSED_META_KEYS.find((k) => hasOwn(meta, k));
    if (key) return `${method} must not carry _meta.${key} (TF 10.5)`;
  }
  if (sessionMeta !== 'plain' && ACP_SESSION_OPEN_METHODS.has(method) && (typeof meta?.yoloMode !== 'boolean' || typeof meta.autoMode !== 'boolean')) {
    return `${method} must carry boolean _meta.yoloMode and _meta.autoMode (TF 10.7)`;
  }
  return undefined;
}

interface PendingRequest {
  method: string;
  resolve: (value: any) => void;
  reject: (reason: AcpRequestError) => void;
  timer?: NodeJS.Timeout;
}

type ExitResult = { code: number | null; signal: NodeJS.Signals | null };

/** 0 and '0' are different ids. */
const idKey = (id: JsonRpcId) => `${typeof id}:${id}`;

/** A line NdjsonDecoder passed over is JSON when it is not an object (an array: a JSON-RPC batch, which ACP does not use, or a scalar). */
function isJson(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

function shown(line: string): string {
  return line.length > MAX_FORWARDED_LINE_CHARS
    ? `${line.slice(0, MAX_FORWARDED_LINE_CHARS)}… (${line.length - MAX_FORWARDED_LINE_CHARS} more chars)`
    : line;
}

export class AcpProcess {
  static spawn(o: AcpProcessOptions): AcpProcess {
    // env is passed as given (built by buildChildEnv); nothing from process.env is merged in.
    let child: ChildProcess;
    try {
      // detached = setsid: the agent leads a new process group, so a SIGKILL escalation reaches the MCP servers it starts.
      child = spawnChild(o.binary, o.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    } catch (e) {
      // Failures Node throws synchronously (an empty binary path, a cwd that is a file, a NUL byte) look like an asynchronous ENOENT.
      const stub = Object.assign(new EventEmitter(), { pid: undefined, stdin: null, stdout: null, stderr: null, kill: () => false });
      const proc = new AcpProcess(stub as unknown as ChildProcess, o);
      const err = e instanceof Error ? e : new Error(String(e));
      proc.spawnError = describeSpawnError(err, o.cwd);
      process.nextTick(() => {
        stub.emit('error', err);
        stub.emit('close', null, null);
      });
      return proc;
    }
    const proc = new AcpProcess(child, o);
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

  private readonly name: string;
  private readonly pending = new Map<number, PendingRequest>();
  /** Agent → client requests not answered yet, by idKey. */
  private readonly incoming = new Map<string, { id: JsonRpcId; method: string }>();
  private readonly decoder: NdjsonDecoder;
  private readonly stderrDecoder = new StringDecoder('utf8');
  private stderrRing = '';
  private seq = 0;
  private inputClosed = false;
  private sawExit?: ExitResult;
  private result?: ExitResult;
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly exitWaiters: ((r: ExitResult) => void)[] = [];
  private ownGroup = false;
  private signalled = false;
  private registry?: CliRegistrar;

  /** Prefer AcpProcess.spawn(). Public so tests can wrap a child-like object with piped stdio. */
  /** `'plain'` skips the Grok yolo/auto requirement on session opens. Default `'grok'`. Stored here: `request` does not see the spawn options. */
  private readonly sessionMeta: 'grok' | 'plain';

  constructor(private readonly child: ChildProcess,
    private readonly o: Pick<AcpProcessOptions, 'onNotification' | 'onRequest' | 'onStderr' | 'onExit' | 'name' | 'sessionMeta' | 'refusal'> & { cwd?: string }) {
    this.pid = child.pid;
    this.name = o.name ?? 'agent';
    this.sessionMeta = o.sessionMeta ?? 'grok';
    this.decoder = new NdjsonDecoder((m) => this.route(m),
      (line) => this.stderrText(`[stdout, ${isJson(line) ? 'not JSON-RPC' : 'not JSON'}] ${shown(line)}\n`));

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (this.result) return;
      this.decoder.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (this.result) return;
      const text = typeof chunk === 'string' ? chunk : this.stderrDecoder.write(chunk);
      if (text) this.stderrText(text);
    });
    child.stdin?.on('error', () => { this.inputClosed = true; });   // EPIPE after the agent exited
    child.stdout?.on('error', () => { /* surfaced through exit */ });
    child.stderr?.on('error', () => { /* surfaced through exit */ });

    let spawnErrorReported = false;
    child.on('error', (err) => {
      if (child.pid === undefined && !spawnErrorReported) {
        spawnErrorReported = true;
        this.spawnError ??= describeSpawnError(err, this.o.cwd);
        this.stderrText(`[muxcode] could not start the ${this.name} binary: ${this.spawnError.message}\n`);
      }
    });
    child.on('exit', (code, signal) => {
      this.sawExit = { code, signal };
      this.inputClosed = true;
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

  /** The last ~64 KB of stderr, plus stdout lines that were not JSON-RPC and the responses that were dropped, for error reports. */
  stderrTail(): string {
    return this.stderrRing;
  }

  /**
   * Sends a request and settles with its `result` (as sent, `null` included). Rejects with AcpRequestError: 'error' for a JSON-RPC
   * error answer, 'timeout' after `timeoutMs` (default 30 s; non-finite, ≤ 0 or above 2^31-1 ms = none), 'exit' when the process is
   * gone, and 'not_sent' — nothing written — for a D11 refusal, closed input or params that cannot be serialised.
   */
  request<T = unknown>(method: string, params: object = {}, timeoutMs: number = ACP_DEFAULT_REQUEST_TIMEOUT_MS): Promise<T> {
    const refusal = this.o.refusal ? this.o.refusal(method, params) : acpRefusal(method, params, this.sessionMeta);
    if (refusal) {
      console.error(`[AcpProcess] refused to send ${method}: ${refusal}`);
      return Promise.reject(new AcpRequestError(refusal, method, 'not_sent'));
    }
    if (this.result || this.sawExit) {
      return Promise.reject(new AcpRequestError(`ACP request ${method} not sent: ${this.goneWhy()}`, method, 'exit'));
    }
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const entry: PendingRequest = { method, resolve, reject };
      this.pending.set(id, entry);
      let sent: boolean;
      try {
        sent = this.write({ jsonrpc: '2.0', id, method, params });
      } catch (e) {
        this.pending.delete(id);
        const why = e instanceof Error ? e.message : String(e);
        reject(new AcpRequestError(`ACP request ${method} not sent: ${why}`, method, 'not_sent', undefined, undefined, id));
        return;
      }
      if (!sent) {
        this.pending.delete(id);
        const why = this.spawnError ? `the ${this.name} binary could not be started (${this.spawnError.message})` : 'process input is closed';
        reject(new AcpRequestError(`ACP request ${method} not sent: ${why}`, method, 'not_sent', undefined, undefined, id));
        return;
      }
      if (Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMER_MS) {
        entry.timer = setTimeout(() => {
          this.timers.delete(entry.timer!);
          if (!this.pending.delete(id)) return;
          reject(new AcpRequestError(`ACP request ${method} timed out after ${timeoutMs} ms`, method, 'timeout', undefined, undefined, id));
        }, timeoutMs);
        this.timers.add(entry.timer);
      }
    });
  }

  /** Sends a notification. False, and nothing written, for a D11 refusal, after exit or closeInput, or for params that cannot be serialised. */
  notify(method: string, params: object = {}): boolean {
    const refusal = this.o.refusal ? this.o.refusal(method, params) : acpRefusal(method, params, this.sessionMeta);
    if (refusal) {
      console.error(`[AcpProcess] refused to send ${method}: ${refusal}`);
      return false;
    }
    try {
      return this.write({ jsonrpc: '2.0', method, params });
    } catch {
      return false;
    }
  }

  /** Answers an outstanding agent request. False (nothing written) for an id that is not outstanding, a second answer, or after exit. */
  respond(id: JsonRpcId, result: unknown): boolean {
    return this.answer(id, { result });
  }

  /** Answers an outstanding agent request with a JSON-RPC error; the same rules as respond(). */
  respondError(id: JsonRpcId, code: number, message: string, data?: unknown): boolean {
    return this.answer(id, { error: { code, message, ...(data !== undefined ? { data } : {}) } });
  }

  /** The agent requests not answered yet, oldest first. */
  pendingIncoming(): { id: JsonRpcId; method: string }[] {
    return [...this.incoming.values()].map((r) => ({ ...r }));
  }

  /** Ends stdin. An idle agent then exits by itself (Grok: 0, 2.2–2.9 s later, TF 10.12). */
  closeInput(): void {
    if (this.inputClosed) return;
    this.inputClosed = true;
    const stdin = this.child.stdin;
    if (stdin && !stdin.destroyed && !stdin.writableEnded) stdin.end();
  }

  /** As ClaudeProcess.kill: SIGTERM (default) to the agent's pid; SIGKILL to its whole group. A no-op after exit and close. */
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
   * Resolves once the process exited. With `timeoutMs`, SIGTERM when it still runs after that long, then SIGKILL to its group
   * KILL_ESCALATION_MS later. Without it, waits indefinitely.
   */
  waitForExit(timeoutMs?: number): Promise<ExitResult> {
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

  /** EOF, then `graceMs` (default ACP_EXIT_GRACE_MS), then SIGTERM, then SIGKILL 2 s later (D21). Resolves with how it exited. */
  stop(o: { graceMs?: number } = {}): Promise<ExitResult> {
    this.closeInput();
    return this.waitForExit(o.graceMs ?? ACP_EXIT_GRACE_MS);
  }

  // ---------------------------------------------------------------------------------------------------------------

  /** JSON.stringify + '\n'. False once the process exited or its input was closed. Throws (writing nothing) when it cannot serialise. */
  private write(message: Record<string, unknown>): boolean {
    const stdin = this.child.stdin;
    if (this.result || this.sawExit || this.inputClosed || !stdin || stdin.destroyed || stdin.writableEnded) return false;
    const line = `${JSON.stringify(message)}\n`;
    stdin.write(line);
    return true;
  }

  private answer(id: JsonRpcId, body: { result: unknown } | { error: object }): boolean {
    const key = idKey(id);
    const req = this.incoming.get(key);
    if (!req) return false;
    let sent: boolean;
    try {
      // `result: undefined` would vanish from the JSON; JSON-RPC needs the member, so it goes as null.
      sent = this.write({ jsonrpc: '2.0', id: req.id, ...('result' in body ? { result: body.result ?? null } : body) });
    } catch (e) {
      console.error(`[AcpProcess] could not answer ${req.method}`, e);
      return false;
    }
    if (sent) this.incoming.delete(key);
    return sent;
  }

  private goneWhy(): string {
    if (this.spawnError) return `the ${this.name} binary could not be started (${this.spawnError.message})`;
    const r = this.result ?? this.sawExit;
    return `the ${this.name} process exited${r ? ` (${r.signal ?? `code ${r.code}`})` : ''}`;
  }

  private route(m: Record<string, unknown>): void {
    if (isResponse(m)) {
      this.settle(m);
      return;
    }
    if (isRequest(m)) {
      this.incomingRequest(m.method, m.id, m.params);
      return;
    }
    if (isNotification(m)) {
      if (!this.o.onNotification) return;
      try {
        this.o.onNotification(m.method, m.params);
      } catch (e) {
        console.error('[AcpProcess] onNotification threw', e);
      }
      return;
    }
    let text: string;
    try {
      text = JSON.stringify(m);
    } catch {
      text = String(m);
    }
    this.stderrText(`[stdout, not JSON-RPC] ${shown(text)}\n`);
  }

  private settle(m: Parameters<typeof responseError>[0]): void {
    const id = m.id;
    const p = typeof id === 'number' ? this.pending.get(id) : undefined;
    if (p && typeof id === 'number') {
      this.pending.delete(id);
      if (p.timer) {
        clearTimeout(p.timer);
        this.timers.delete(p.timer);
      }
      const error = responseError(m);
      if (error) p.reject(new AcpRequestError(error.message || `ACP request ${p.method} failed`, p.method, 'error', error.code, error.data, id));
      else p.resolve((m as { result: unknown }).result);
      return;
    }
    const own = typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= this.seq;
    const error = responseError(m);
    const what = own ? `a late answer to request ${id}` : `a response to an id MuxCode never sent (${JSON.stringify(id)})`;
    this.stderrText(`[acp] dropped ${what}${error ? `: error ${error.code} ${shown(error.message)}` : ''}\n`);
  }

  private incomingRequest(method: string, id: JsonRpcId, params: unknown): void {
    this.incoming.set(idKey(id), { id, method });
    let verdict: 'handled' | 'unhandled' = 'unhandled';
    if (this.o.onRequest) {
      try {
        verdict = this.o.onRequest(method, id, params);
      } catch (e) {
        console.error(`[AcpProcess] onRequest threw on ${method}`, e);
        this.respondError(id, JSONRPC_INTERNAL_ERROR, `MuxCode failed to handle ${method}`);
        return;
      }
    }
    if (verdict !== 'handled') this.respondError(id, JSONRPC_METHOD_NOT_FOUND, `MuxCode does not handle ${method}`);
  }

  private stderrText(text: string): void {
    this.stderrRing += text;
    if (this.stderrRing.length > STDERR_RING_BYTES) this.stderrRing = this.stderrRing.slice(-STDERR_RING_BYTES);
    if (!this.o.onStderr) return;
    try {
      this.o.onStderr(text);
    } catch (e) {
      console.error('[AcpProcess] onStderr threw', e);
    }
  }

  private finalize(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.result) return;
    this.decoder.end();
    const tail = this.stderrDecoder.end();
    if (tail) this.stderrText(tail);

    const exit = this.sawExit ?? { code, signal };
    const result: ExitResult = this.spawnError ? { code: null, signal: null } : exit;
    this.result = result;
    this.inputClosed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.child.stdout?.destroy();
    this.child.stderr?.destroy();

    const why = this.goneWhy();
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new AcpRequestError(`ACP request ${p.method} failed: ${why}`, p.method, 'exit', undefined, undefined, id));
    }
    this.pending.clear();
    this.incoming.clear();

    if (this.o.onExit) {
      try {
        this.o.onExit(result.code, result.signal);
      } catch (e) {
        console.error('[AcpProcess] onExit threw', e);
      }
    }
    for (const w of this.exitWaiters.splice(0)) w(result);
  }
}
