// Phase 0 live capture of the Grok Build CLI over ACP. Its results are docs/technical-findings.md §10.12 (TF 10.12).
// Owner-run only: `MUXCODE_LIVE=1 MUXCODE_LIVE_GROK=1 npx vitest run tests/live/grokCapture.test.ts` in apps/desktop.
// `npm run test:live` sets MUXCODE_LIVE alone, so it skips this file.
//
// What it does to the owner's DEFAULT Grok home (`~/.grok`, GROK_HOME unset: the owner chose that home for this capture):
// - spawns exactly `grok agent --no-leader stdio` (TF 10.2), with an env scrubbed of CLAUDE*, ANTHROPIC_*, GROK_*, XAI_*, GROVE_*,
//   OTEL_* and CODEX_HOME, then GROK_DISABLE_AUTOUPDATER=1, every Claude and Cursor compat cell `false` (TF 10.2), GROK_MEMORY=0 (so
//   the run leaves no memory notes in the home) and a GROK_CONFIG overlay that picks the model and effort without writing config.toml.
//   It never sends session/set_config_option (that pick persists in the home, TF 10.5): a session the overlay did not reach fails its
//   test, and no client starts before the overlay exists (a run filtered with -t picks it with an `initialize`-only probe);
// - runs at most nine tiny prompts in fresh scratch git repos, on the cheapest-looking listed model at its lowest advertised effort;
// - runs `grok inspect --json` twice (no model call) to see which `.claude/settings.json` permission sources load;
// - reads only the session dirs it created (`sessions/<encodeURIComponent(scratch cwd)>/<its ids>/`);
// - at the end deletes only the sessions it created (`grok sessions delete <id>`), then each scratch cwd's session folder when that
//   folder did not exist before the run and its prompt_history.jsonl names only this run's ids.
// It never runs grok login, logout, setup, update or leader in the default home, never the TUI, -p, -r or -c, never loads or resumes an
// id it did not create or whose session dir is not in the home (an unknown id is looked up on xAI's server, TF 10.3), and never reads
// auth.json, mcp_credentials.json, logs/unified.jsonl or another session. Of config.toml it reads two keys only (`[ui] permission_mode`
// and `yolo`), the home's own permission setting the yoloMode results are read against.
//
// `grok login --device-auth` runs only in brand-new scratch homes (scratch HOME too), inside a sandbox-exec profile that blocks
// LaunchServices, /usr/bin/open and the pasteboard, with BROWSER pointed at a no-op that only records it was called. It is killed as soon
// as it prints its URL and code, and is never approved.
//
// Captures are redacted (emails, names, account, team, org and principal ids, the host name and the home path) and written as JSONL to
// MUXCODE_LIVE_GROK_CAPTURE_DIR (default <tmpdir>/muxcode-grok-capture). They hold real model output: keep them outside the repo.
//
// Options (env):
// - MUXCODE_LIVE_GROK_BIN            absolute grok binary. Default: `command -v grok` in a login shell, realpath'd (TF 10.1).
// - MUXCODE_LIVE_GROK_MODEL          model id. Default: the cheapest-looking model `initialize` lists.
// - MUXCODE_LIVE_GROK_CAPTURE_DIR    where the captures go.

import { execFileSync, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ENABLED = process.env.MUXCODE_LIVE === '1' && process.env.MUXCODE_LIVE_GROK === '1';
/** The version TF §10 was verified on; another one warns and runs (owner decision). */
const VERIFIED_VERSION = '1.0.62';
const PROMPT_TIMEOUT_MS = 180_000;
const STEP_TIMEOUT_MS = 600_000;
/** Lowest first; the levels TF 10.5 lists across the docs and the menus. */
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_SETTINGS = JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } });

type Json = Record<string, unknown>;
interface RpcError { code: number; message: string; data?: unknown }
interface RpcMessage { jsonrpc?: string; id?: number | string | null; method?: string; params?: unknown; result?: unknown; error?: RpcError }
interface RpcReply { result?: unknown; error?: RpcError }
interface ExitInfo { code: number | null; signal: NodeJS.Signals | null; at: number }

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------------------------------------------
// Redaction and the capture log

const HOME_DIR = os.homedir();
const USER_NAME = os.userInfo().username;
const HOST_NAMES = [os.hostname(), os.hostname().replace(/\.local$/, '')].filter((h) => h.length >= 4);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Identity fields from `_x.ai/auth/info`, `check_subscription` and `initialize` (TF 10.3, 10.5). */
const REDACT_KEYS = new Set([
  'email', 'firstName', 'lastName', 'profileImageUrl', 'teamId', 'team_id', 'teamName', 'team_name', 'organizationId',
  'organization_id', 'organizationName', 'principalId', 'principal_id', 'userId', 'user_id', 'accountId', 'account_id', 'hostname',
  'agentId', 'agent_id', 'agentInstanceId', 'attempt_id', 'attemptId', 'forceLoginTeamUuid',
]);
/** Opaque blobs: kept out of the captures as noise, not as secrets. */
const OPAQUE_KEYS = new Set(['encrypted_content', 'signature', 'model_fingerprint']);
/** Identity values learned at run time (names, team and org names), replaced wherever they show up later. */
const learnedSecrets = new Set<string>();

function redactString(s: string, max = 4000): string {
  let out = s.replace(EMAIL_RE, '<redacted>');
  out = out.split(HOME_DIR).join('/Users/alex');
  if (USER_NAME.length >= 4) out = out.split(USER_NAME).join('alex');
  for (const h of HOST_NAMES) out = out.split(h).join('<host>');
  for (const secret of learnedSecrets) out = out.split(secret).join('<redacted>');
  return out.length > max ? `${out.slice(0, Math.min(400, max))}…(${out.length} chars)` : out;
}

function redact(v: unknown, max = 4000): unknown {
  if (typeof v === 'string') return redactString(v, max);
  if (Array.isArray(v)) return v.map((x) => redact(x, max));
  if (v && typeof v === 'object') {
    const out: Json = {};
    for (const [k, x] of Object.entries(v as Json)) {
      out[redactString(k)] = REDACT_KEYS.has(k) && x !== null ? '<redacted>' : OPAQUE_KEYS.has(k) && x !== null ? '<omitted>' : redact(x, max);
    }
    return out;
  }
  return v;
}

function learnSecrets(v: unknown): void {
  const o = obj(v);
  for (const k of ['email', 'firstName', 'lastName', 'teamName', 'team_name', 'organizationName']) {
    const s = str(o[k]);
    if (s && s.length >= 3) learnedSecrets.add(s);
  }
  const fullName = [str(o.firstName), str(o.lastName)].filter(Boolean).join(' ');
  if (fullName.includes(' ')) learnedSecrets.add(fullName);
}

const T0 = Date.now();
let captureFile = '';

function capture(proc: string, dir: string, data: unknown): void {
  if (!captureFile) return;
  fs.appendFileSync(captureFile, `${JSON.stringify({ t: Date.now() - T0, proc, dir, data: redact(data) })}\n`);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Env, binary, ids

/** process.env minus everything that could select an account, a home, a credential or a telemetry sink (TF 10.2). */
function scrubbedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC_|GROK_|XAI_|GROVE_|OTEL_)/.test(k)) continue;
    if (k === 'CODEX_HOME' || k === 'DISABLE_TELEMETRY' || k === 'DISABLE_ERROR_REPORTING') continue;
    env[k] = v;
  }
  return env;
}

/** The capture's Grok env: no auto-update, every Claude and Cursor compat cell off (TF 10.2: env beats config.toml), no memory. */
function grokEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = scrubbedEnv();
  env.GROK_DISABLE_AUTOUPDATER = '1';
  for (const vendor of ['CLAUDE', 'CURSOR']) {
    for (const cell of ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS']) env[`GROK_${vendor}_${cell}_ENABLED`] = 'false';
  }
  env.GROK_MEMORY = '0';
  return { ...env, ...extra };
}

function resolveGrokBin(): string {
  const explicit = process.env.MUXCODE_LIVE_GROK_BIN;
  if (explicit) return fs.realpathSync(explicit);
  const shell = process.env.SHELL || '/bin/zsh';
  const found = execFileSync(shell, ['-lc', 'command -v grok'], { encoding: 'utf8', timeout: 20_000 }).trim().split('\n').pop() ?? '';
  if (!path.isAbsolute(found)) throw new Error('grok is not on the login-shell PATH; set MUXCODE_LIVE_GROK_BIN');
  // TF 10.1: pin the npm package's grok-native, never <GROK_HOME>/bin/grok.
  return fs.realpathSync(found);
}

function uuidv7(): string {
  const b = crypto.randomBytes(16);
  let ms = BigInt(Date.now());
  for (let i = 5; i >= 0; i--) {
    b[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A tiny ACP client: JSON-RPC 2.0, one JSON object per line. Our ids start at 1; the agent's own requests can carry id 0 (TF 10.5).

const children = new Set<ChildProcess>();
type Listener = (msg: RpcMessage) => void;

class AcpClient {
  readonly child: ChildProcessWithoutNullStreams;
  readonly exited: Promise<ExitInfo>;
  readonly startedAt = Date.now();
  exit?: ExitInfo;
  stdinClosedAt?: number;
  /** Answers agent → client requests; 'defer' leaves one unanswered. */
  onAgentRequest: (msg: RpcMessage) => RpcReply | 'defer' = () => ({ error: { code: -32601, message: 'Method not found' } });
  private nextId = 1;
  private readonly pending = new Map<number, (r: RpcReply) => void>();
  private readonly listeners = new Set<Listener>();

  constructor(readonly label: string, bin: string, cwd: string, env: NodeJS.ProcessEnv) {
    const argv = ['agent', '--no-leader', 'stdio'];
    this.child = spawn(bin, argv, { cwd, env });
    children.add(this.child);
    capture(label, 'spawn', {
      argv, cwd, grokEnv: Object.fromEntries(Object.entries(env).filter(([k]) => /^(GROK_|XAI_|GROVE_|HOME$|CODEX_HOME$)/.test(k))),
    });
    this.child.stdin.on('error', () => undefined);
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => this.onLine(line));
    this.child.stderr.on('data', (d: Buffer) => capture(label, 'stderr', d.toString('utf8')));
    this.exited = new Promise((resolve) => {
      this.child.on('exit', (code, signal) => {
        this.exit = { code, signal, at: Date.now() };
        capture(label, 'exit', { code, signal, msAfterStdinEof: this.stdinClosedAt ? Date.now() - this.stdinClosedAt : null });
        for (const settle of this.pending.values()) settle({ error: { code: -2, message: 'process exited' } });
        this.pending.clear();
        resolve(this.exit);
      });
    });
  }

  alive(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private onLine(line: string): void {
    if (!line.trim()) return;
    let msg: RpcMessage;
    try {
      msg = JSON.parse(line) as RpcMessage;
    } catch {
      capture(this.label, 'in-nonjson', line);
      return;
    }
    capture(this.label, 'in', msg);
    if (msg.method === undefined && typeof msg.id === 'number') {
      const settle = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      settle?.({ result: msg.result, error: msg.error });
    }
    for (const l of [...this.listeners]) l(msg);
    // An agent request: a method and an id, which may be 0 (never test it for truthiness).
    if (msg.method !== undefined && msg.id !== undefined && msg.id !== null) {
      const reply = this.onAgentRequest(msg);
      if (reply !== 'defer') this.respond(msg.id, reply);
    }
  }

  private write(frame: Json): void {
    if (this.stdinClosedAt !== undefined || !this.alive()) return;
    capture(this.label, 'out', frame);
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  respond(id: number | string, reply: RpcReply): void {
    this.write({ jsonrpc: '2.0', id, ...reply });
  }

  request(method: string, params: Json, timeoutMs = 60_000): Promise<RpcReply> {
    if (!this.alive() || this.stdinClosedAt !== undefined) return Promise.resolve({ error: { code: -2, message: 'not running' } });
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ error: { code: -1, message: `timed out after ${timeoutMs} ms` } });
      }, timeoutMs);
      this.pending.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: Json): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  eof(): void {
    if (this.stdinClosedAt !== undefined) return;
    this.stdinClosedAt = Date.now();
    capture(this.label, 'stdin-eof', null);
    this.child.stdin.end();
  }

  kill(signal: NodeJS.Signals): void {
    capture(this.label, 'kill', signal);
    if (this.alive()) this.child.kill(signal);
  }

  /** EOF, then SIGTERM after `graceMs`, then SIGKILL. Resolves with how it ended. */
  async shutdown(graceMs = 15_000): Promise<ExitInfo & { how: string; msAfterEof: number | null }> {
    if (this.alive()) this.eof();
    let how = 'eof';
    const timeout = (ms: number) => sleep(ms).then(() => null);
    if (!(await Promise.race([this.exited, timeout(graceMs)]))) {
      how = 'sigterm';
      this.kill('SIGTERM');
      if (!(await Promise.race([this.exited, timeout(5_000)]))) {
        how = 'sigkill';
        this.kill('SIGKILL');
      }
    }
    const exit = await this.exited;
    return { ...exit, how, msAfterEof: this.stdinClosedAt !== undefined ? exit.at - this.stdinClosedAt : null };
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Frame helpers

/** Where a session notification keeps its kind: `params.update.sessionUpdate` or `params.sessionUpdate` (TF 10.11 q8). */
function updateKind(params: unknown): { nesting: 'params.update' | 'params' | 'none'; kind?: string; update: Json } {
  const p = obj(params);
  const nested = obj(p.update);
  if (typeof nested.sessionUpdate === 'string') return { nesting: 'params.update', kind: nested.sessionUpdate, update: nested };
  if (typeof p.sessionUpdate === 'string') return { nesting: 'params', kind: p.sessionUpdate, update: p };
  return { nesting: 'none', update: {} };
}

const SESSION_STREAMS = new Set(['session/update', '_x.ai/session_notification', '_x.ai/session/update']);

/** One timeline entry per interesting frame, across processes, for the yolo-ordering question. */
const timeline: Array<{ t: number; proc: string; sid?: string; what: string; yolo?: unknown }> = [];
const nestingSeen: Record<string, Record<string, number>> = {};

function watch(client: AcpClient): void {
  client.on((msg) => {
    const t = Date.now() - T0;
    if (msg.method && SESSION_STREAMS.has(msg.method)) {
      const { nesting, kind, update } = updateKind(msg.params);
      const key = `${msg.method} ${kind ?? '?'}`;
      (nestingSeen[key] ??= {})[nesting] = (nestingSeen[key]![nesting] ?? 0) + 1;
      if (kind === 'tool_call' || kind === 'tool_call_update') {
        timeline.push({ t, proc: client.label, sid: str(obj(msg.params).sessionId), what: `${kind}${update.status ? `:${String(update.status)}` : ''}` });
      }
    }
    if (msg.method === '_x.ai/sessions/changed') {
      for (const u of arr(obj(msg.params).upserted)) {
        const e = obj(u);
        timeline.push({ t, proc: client.label, sid: str(e.sessionId), what: 'sessions/changed', yolo: e.yolo });
      }
      const removed = obj(msg.params).removed;
      if (removed !== undefined) timeline.push({ t, proc: client.label, what: 'sessions/changed removed', yolo: undefined });
    }
    if (msg.method === 'session/request_permission') {
      timeline.push({ t, proc: client.label, sid: str(obj(msg.params).sessionId), what: 'request_permission' });
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Sessions and prompts

type Answer = 'allow-once' | 'reject-once' | 'cancelled' | 'eof' | 'sigterm';

interface PermissionSeen {
  toolCallKind?: string;
  title?: string;
  rawInputKeys: string[];
  xaiTool?: unknown;
  options: Array<{ optionId?: string; name?: string; kind?: string }>;
  answer: Answer;
  answeredWith?: unknown;
}

interface PromptRun {
  label: string;
  reply?: RpcReply;
  permissions: PermissionSeen[];
  kinds: string[];
  toolStatuses: Record<string, string[]>;
  toolRanUnprompted: boolean;
  interrupt?: { how: 'eof' | 'sigterm'; trigger: string; exit?: ExitInfo & { msAfterInterrupt: number } };
  responseCompletedUsage: unknown[];
  turnCompleted?: Json;
  promptComplete?: Json;
  durationMs: number;
}

function answerReply(answer: Answer, options: PermissionSeen['options']): RpcReply {
  if (answer === 'cancelled') return { result: { outcome: { outcome: 'cancelled' } } };
  const want = answer === 'allow-once' ? 'allow_once' : 'reject_once';
  const option = options.find((o) => o.kind === want) ?? options.find((o) => o.kind === 'reject_once');
  return option?.optionId
    ? { result: { outcome: { outcome: 'selected', optionId: option.optionId } } }
    : { result: { outcome: { outcome: 'cancelled' } } };
}

/**
 * Sends one `session/prompt` and answers its permission requests in `answers` order (any extra request is rejected once).
 * 'eof' and 'sigterm' interrupt the process at the first permission request, or when a tool runs without one.
 */
async function runPrompt(client: AcpClient, sessionId: string, label: string, prompt: Json[], answers: Answer[]): Promise<PromptRun> {
  const t0 = Date.now();
  const run: PromptRun = { label, permissions: [], kinds: [], toolStatuses: {}, toolRanUnprompted: false, responseCompletedUsage: [], durationMs: 0 };
  const queue = [...answers];
  const interruptAnswer = queue.find((a) => a === 'eof' || a === 'sigterm') as 'eof' | 'sigterm' | undefined;
  let interruptAt = 0;
  let armNoReply: () => void = () => undefined;
  const noReplyAfterInterrupt = new Promise<RpcReply>((resolve) => {
    armNoReply = () => setTimeout(() => resolve({ error: { code: -3, message: 'no reply 30 s after the interrupt' } }), 30_000);
  });
  const interrupt = (trigger: string): void => {
    if (!interruptAnswer || run.interrupt) return;
    run.interrupt = { how: interruptAnswer, trigger };
    interruptAt = Date.now();
    armNoReply();
    if (interruptAnswer === 'eof') client.eof();
    else client.kill('SIGTERM');
  };
  const previousHandler = client.onAgentRequest;
  client.onAgentRequest = (msg) => {
    if (msg.method !== 'session/request_permission') return previousHandler(msg);
    const p = obj(msg.params);
    const toolCall = obj(p.toolCall);
    const seen: PermissionSeen = {
      toolCallKind: str(toolCall.kind),
      title: str(toolCall.title),
      rawInputKeys: Object.keys(obj(toolCall.rawInput)),
      xaiTool: obj(toolCall._meta)['x.ai/tool'],
      options: arr(p.options).map((o) => ({ optionId: str(obj(o).optionId), name: str(obj(o).name), kind: str(obj(o).kind) })),
      answer: queue.shift() ?? 'reject-once',
    };
    run.permissions.push(seen);
    if (seen.answer === 'eof' || seen.answer === 'sigterm') {
      interrupt('permission request');
      return 'defer';
    }
    const reply = answerReply(seen.answer, seen.options);
    seen.answeredWith = reply.result;
    return reply;
  };
  const off = client.on((msg) => {
    if (!msg.method || !SESSION_STREAMS.has(msg.method)) {
      if (msg.method === '_x.ai/session/prompt_complete') run.promptComplete = obj(msg.params);
      return;
    }
    const { kind, update } = updateKind(msg.params);
    if (!kind) return;
    if (run.kinds[run.kinds.length - 1] !== kind) run.kinds.push(kind);
    const toolCallId = str(update.toolCallId);
    const status = str(update.status);
    if (toolCallId && status) (run.toolStatuses[toolCallId] ??= []).push(status);
    if ((kind === 'tool_call' || kind === 'tool_call_update') && (status === 'in_progress' || status === 'completed') && !run.permissions.length) {
      run.toolRanUnprompted = true;
      interrupt(`tool ${status} without a permission request`);
    }
    if (kind === 'response_completed') run.responseCompletedUsage.push(update.usage);
    if (kind === 'turn_completed') run.turnCompleted = update;
  });
  try {
    const replyP = client.request('session/prompt', { sessionId, prompt }, PROMPT_TIMEOUT_MS);
    const reply = await Promise.race([
      replyP, noReplyAfterInterrupt, client.exited.then((): RpcReply => ({ error: { code: -2, message: 'process exited' } })),
    ]);
    run.reply = reply;
    if (reply.error?.code === -1 && client.alive()) {
      client.notify('session/cancel', { sessionId });
      await sleep(5_000);
    }
    if (run.interrupt) {
      const exit = await Promise.race([client.exited, sleep(30_000).then(() => null)]);
      if (exit) run.interrupt.exit = { ...exit, msAfterInterrupt: exit.at - interruptAt };
      else {
        capture(client.label, 'note', 'still alive 30 s after the interrupt: SIGKILL');
        client.kill('SIGKILL');
        const late = await client.exited;
        run.interrupt.exit = { ...late, msAfterInterrupt: late.at - interruptAt };
      }
    }
  } finally {
    off();
    client.onAgentRequest = previousHandler;
    run.durationMs = Date.now() - t0;
  }
  capture(client.label, 'prompt-summary', run);
  return run;
}

const writePrompt = (file: string): Json[] => [
  { type: 'text', text: `Use your file write tool to create ${file} in the current directory containing exactly the word ${file.replace(/\.txt$/, '')}. Do not use any other tool and do not read anything first. Then reply with just DONE.` },
];

interface Opened {
  reply: RpcReply;
  frameKinds: string[];
  setupPhases: string[];
  replay: { frames: number; kinds: Record<string, number>; metaKeys: string[]; promptIds: number; isReplay: number; userChunkTexts: string[]; toolStatuses: string[] };
}

/** `session/new|resume|load`, recording what arrives before the reply (setup phases, sessions/changed, the replay of a load). */
async function openSession(client: AcpClient, method: 'session/new' | 'session/resume' | 'session/load', params: Json): Promise<Opened> {
  const out: Opened = {
    reply: {}, frameKinds: [], setupPhases: [],
    replay: { frames: 0, kinds: {}, metaKeys: [], promptIds: 0, isReplay: 0, userChunkTexts: [], toolStatuses: [] },
  };
  const metaKeys = new Set<string>();
  const off = client.on((msg) => {
    if (!msg.method) return;
    if (msg.method === '_x.ai/session/setup') out.setupPhases.push(String(obj(msg.params).phase ?? '?'));
    const { kind, update } = updateKind(msg.params);
    const label = kind ? `${msg.method} ${kind}` : msg.method;
    if (out.frameKinds[out.frameKinds.length - 1] !== label) out.frameKinds.push(label);
    const meta = { ...obj(update._meta), ...obj(obj(msg.params)._meta) };
    if (kind && meta.isReplay === true) {
      const r = out.replay;
      r.frames++;
      r.isReplay++;
      r.kinds[label] = (r.kinds[label] ?? 0) + 1;
      for (const k of Object.keys(meta)) metaKeys.add(k);
      if (meta.promptId !== undefined) r.promptIds++;
      if (kind === 'user_message_chunk') r.userChunkTexts.push(String(obj(update.content).text ?? '').slice(0, 120));
      if (kind === 'tool_call' || kind === 'tool_call_update') r.toolStatuses.push(`${kind}:${String(update.status ?? '-')}`);
    }
  });
  try {
    out.reply = await client.request(method, params, 120_000);
  } finally {
    off();
  }
  out.replay.metaKeys = [...metaKeys].sort();
  return out;
}

function configCurrent(reply: RpcReply, id: string): string | undefined {
  const option = arr(obj(reply.result).configOptions).map(obj).find((o) => o.id === id);
  return str(option?.currentValue);
}

/** A summary of a session's `_x.ai/sessions/changed` yolo values, in arrival order. */
function yoloReports(sid: string, sinceT: number): unknown[] {
  return timeline.filter((e) => e.sid === sid && e.what === 'sessions/changed' && e.t >= sinceT).map((e) => e.yolo);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Our own session files (never another session's)

/**
 * The home's own permission setting, which the yoloMode results are read against (TF 10.7): `[ui] permission_mode` and `ui.yolo` of
 * config.toml, and nothing else of the file. A value that is not one of the documented ones is reported as '<other>', never copied.
 */
function homeUiSettings(grokHome: string): Json {
  const file = path.join(grokHome, 'config.toml');
  if (!fs.existsSync(file)) return { configToml: false };
  const out: Json = { configToml: true };
  let table = '';
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    const header = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (header) {
      table = header[1]!;
      continue;
    }
    const kv = /^([A-Za-z0-9_.]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = table ? `${table}.${kv[1]}` : kv[1]!;
    const value = kv[2]!.replace(/^"(.*)"$/, '$1');
    if (key === 'ui.permission_mode') out.permissionMode = /^(default|ask|auto|always-approve)$/.test(value) ? value : '<other>';
    if (key === 'ui.yolo') out.yolo = value === 'true' ? true : value === 'false' ? false : '<other>';
  }
  return out;
}

function readJsonl(file: string): Json[] {
  if (!fs.existsSync(file)) return [];
  const out: Json[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(obj(JSON.parse(line)));
    } catch {
      out.push({ unparsable: true });
    }
  }
  return out;
}

/** What updates.jsonl persisted: per line the method, kind, status and _meta keys (TF 10.4). */
function analyzeUpdates(file: string): Json {
  const lines = readJsonl(file);
  const rows = lines.map((l) => {
    const { kind, update } = updateKind(l.params);
    const meta = obj(obj(l.params)._meta);
    return {
      method: l.method, kind, status: update.status, toolCallId: update.toolCallId, promptId: meta.promptId !== undefined,
      metaKeys: Object.keys(meta).sort().join(','), tsType: typeof l.timestamp,
      userText: kind === 'user_message_chunk' ? String(obj(update.content).text ?? '').slice(0, 80) : undefined,
    };
  });
  const finalToolStatus: Record<string, unknown> = {};
  for (const r of rows) if (typeof r.toolCallId === 'string' && r.status !== undefined) finalToolStatus[r.toolCallId] = r.status;
  const kinds: Record<string, number> = {};
  for (const r of rows) kinds[`${String(r.method)} ${r.kind ?? '?'}`] = (kinds[`${String(r.method)} ${r.kind ?? '?'}`] ?? 0) + 1;
  return {
    lines: rows.length,
    kinds,
    sequence: rows.map((r) => `${r.kind ?? r.method}${r.status ? `:${String(r.status)}` : ''}${r.promptId ? '+pid' : ''}`),
    userChunks: rows.filter((r) => r.kind === 'user_message_chunk').map((r) => r.userText),
    finalToolStatus,
    timestampTypes: [...new Set(rows.map((r) => r.tsType))],
    metaKeySets: [...new Set(rows.map((r) => `${r.kind}: ${r.metaKeys}`))],
  };
}

/** tool_definitions.json reduced to tool names and parameter keys (whatever the file's exact nesting is). */
function toolNamesAndParams(file: string): Array<{ name: string; params: string[]; required: string[] }> {
  if (!fs.existsSync(file)) return [];
  const out: Array<{ name: string; params: string[]; required: string[] }> = [];
  const seen = new Set<string>();
  const visit = (v: unknown, depth: number): void => {
    if (depth > 6) return;
    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth + 1));
    const o = obj(v);
    const fn = obj(o.function);
    const name = str(o.name) ?? str(fn.name);
    const schema = obj(o.parameters ?? o.input_schema ?? o.inputSchema ?? fn.parameters);
    if (name && Object.keys(schema).length && !seen.has(name)) {
      seen.add(name);
      out.push({ name, params: Object.keys(obj(schema.properties)), required: arr(schema.required).map(String) });
      return;
    }
    for (const x of Object.values(o)) if (x && typeof x === 'object') visit(x, depth + 1);
  };
  try {
    visit(JSON.parse(fs.readFileSync(file, 'utf8')), 0);
  } catch {
    return [];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// grok login --device-auth, in a scratch home, sandboxed, never approved

/** Blocks every way grok could open a URL or touch the clipboard: LaunchServices (NSWorkspace), /usr/bin/open, the pasteboard. */
const NO_LAUNCH_PROFILE = `(version 1)
(allow default)
(deny mach-lookup
  (global-name "com.apple.coreservices.launchservicesd")
  (global-name "com.apple.coreservices.quarantine-resolver")
  (global-name-regex #"^com\\.apple\\.lsd\\.")
  (global-name-regex #"^com\\.apple\\.pasteboard\\."))
(deny process-exec
  (literal "/usr/bin/open")
  (literal "/usr/bin/osascript")
  (literal "/usr/bin/pbcopy"))
`;

/** A pty that needs no tty on stdin (macOS `script` does: tcgetattr fails on a pipe). Prints the child pid on stderr. */
const PTY_WRAPPER = `import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
sys.stderr.write("PTYCHILD %d\\n" % pid)
sys.stderr.flush()
while True:
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    os.write(1, data)
_, status = os.waitpid(pid, 0)
code = os.waitstatus_to_exitcode(status)
sys.exit(code if code >= 0 else 128 - code)
`;

const ANSI_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[()][A-Za-z0-9]|\x1b[=>78DEHMc]/g;
const URL_RE = /https?:\/\/[^\s"'<>\x07\x1b]+/g;
const CODE_RE = /\b[A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+\b/g;

function redactLoginOutput(raw: string): string {
  const text = raw.replace(ANSI_RE, '').replace(/\r/g, '');
  return redactString(text, 6000)
    .replace(URL_RE, (u) => {
      try {
        const url = new URL(u);
        const query = url.search ? `?${[...url.searchParams.keys()].map((k) => `${k}=<redacted>`).join('&')}` : '';
        return `${url.origin}${url.pathname.replace(/[A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+/g, '<code>')}${query}`;
      } catch {
        return '<url>';
      }
    })
    .replace(CODE_RE, '<code>')
    .replace(/(Code:\s*)(?!<code>)\S+/gi, '$1<code>');
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function captureDeviceAuth(bin: string, toolsDir: string, withPty: boolean): Promise<Json> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-grok-login-')));
  const grokHome = path.join(root, 'grok-home');
  const fakeHome = path.join(root, 'home');
  fs.mkdirSync(grokHome);
  fs.mkdirSync(fakeHome);
  const marker = path.join(root, 'browser-called');
  const browser = path.join(toolsDir, withPty ? 'browser-pty.sh' : 'browser.sh');
  // Records only that it ran: never its arguments (the URL holds the code), never a real browser.
  fs.writeFileSync(browser, `#!/bin/sh\necho called >> '${marker}'\nexit 0\n`, { mode: 0o755 });
  const env = grokEnv({ GROK_HOME: grokHome, HOME: fakeHome, BROWSER: browser });
  const sandbox = path.join(toolsDir, 'nolaunch.sb');
  const argv = withPty
    ? ['-f', sandbox, '/usr/bin/python3', '-I', path.join(toolsDir, 'pty.py'), bin, 'login', '--device-auth']
    : ['-f', sandbox, bin, 'login', '--device-auth'];
  const label = withPty ? 'login-pty' : 'login-nopty';
  capture(label, 'spawn', { argv: ['sandbox-exec', ...argv.map((a) => a.replace(root, '<scratch>').replace(toolsDir, '<tools>'))] });
  const child = spawn('/usr/bin/sandbox-exec', argv, { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  children.add(child);
  const t0 = Date.now();
  let stdout = '';
  let stderr = '';
  let ptyChild = 0;
  let urlAt = 0;
  let codeAt = 0;
  const check = (): void => {
    const text = (stdout + stderr).replace(ANSI_RE, '');
    if (!urlAt && /https?:\/\//.test(text)) urlAt = Date.now();
    if (!codeAt && (/\b[A-Z0-9]{3,}-[A-Z0-9]{3,}\b/.test(text) || /Code:\s*\S/i.test(text))) codeAt = Date.now();
  };
  child.stdout.on('data', (d: Buffer) => {
    stdout += d.toString('utf8');
    check();
  });
  child.stderr.on('data', (d: Buffer) => {
    const s = d.toString('utf8');
    const m = /PTYCHILD (\d+)/.exec(s);
    if (m) ptyChild = Number(m[1]);
    stderr += s.replace(/PTYCHILD \d+\n?/, '');
    check();
  });
  const exited = new Promise<ExitInfo>((resolve) => child.on('exit', (code, signal) => resolve({ code, signal, at: Date.now() })));
  let exit: ExitInfo | null = null;
  let killedBecause = 'exited by itself';
  for (;;) {
    exit = await Promise.race([exited, sleep(200).then(() => null)]);
    if (exit) break;
    const now = Date.now();
    if (urlAt && codeAt && now - Math.max(urlAt, codeAt) > 500) killedBecause = 'url and code printed';
    else if (urlAt && now - urlAt > 4_000) killedBecause = 'url printed (no code seen within 4 s)';
    else if (now - t0 > 30_000) killedBecause = 'timeout 30 s';
    else continue;
    break;
  }
  if (!exit) {
    for (const pid of [ptyChild, -child.pid!]) {
      try {
        if (pid) process.kill(pid, 'SIGTERM');
      } catch {
        /* gone */
      }
    }
    exit = await Promise.race([exited, sleep(2_000).then(() => null)]);
    for (const pid of [ptyChild, -child.pid!]) {
      try {
        if (pid) process.kill(pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
    exit ??= await exited;
  }
  await sleep(300);
  const homeEntries: string[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      homeEntries.push(`${rel}${e.name}${e.isDirectory() ? '/' : ''}`);
      if (e.isDirectory() && depth < 1 && e.name !== 'docs') walk(path.join(dir, e.name), `${rel}${e.name}/`, depth + 1);
    }
  };
  walk(grokHome, '', 0);
  const result: Json = {
    pty: withPty,
    killedBecause,
    msToUrl: urlAt ? urlAt - t0 : null,
    msToCode: codeAt ? codeAt - t0 : null,
    exit: { code: exit.code, signal: exit.signal },
    grokChildStillAlive: ptyChild ? pidAlive(ptyChild) : null,
    stdout: redactLoginOutput(stdout),
    stderr: redactLoginOutput(stderr),
    browserEnvCalled: fs.existsSync(marker),
    authJsonCreated: fs.existsSync(path.join(grokHome, 'auth.json')),
    homeEntries: homeEntries.sort(),
  };
  capture(label, 'result', result);
  fs.rmSync(root, { recursive: true, force: true });
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------------------

describe.skipIf(!ENABLED)('Grok Phase 0 live capture (TF 10.12)', () => {
  const facts: Json = {};
  const createdIds = new Set<string>();
  /** Scratch cwd → whether its session folder existed before the run (it must not). */
  const scratchCwds = new Map<string, boolean>();
  const grokHome = path.join(HOME_DIR, '.grok');
  let bin = '';
  let scratchRoot = '';
  let toolsDir = '';
  let cwdMain = '';
  let cwdProject = '';
  let fakeHome = '';
  /** The model, effort and GROK_CONFIG overlay every session runs on: picked once from `initialize` (needOverlay). */
  let model = '';
  let effort = '';
  let overlay = '';
  let mainId = '';
  let baselinePrompted: boolean | undefined;
  let cleanedUp = false;

  const sessionDir = (cwd: string, sid: string) => path.join(grokHome, 'sessions', encodeURIComponent(cwd), sid);
  const meta = (yolo: boolean, extra: Json = {}): Json => ({ ...extra, yoloMode: yolo, autoMode: false });
  /**
   * The main session exists in this home: this run created it and its session dir is there. An id the home does not hold is looked up
   * on xAI's server instead of failing locally (TF 10.3, 10.10), so nothing resumes or loads mainId otherwise: not in a run filtered
   * with -t, and not after test 2 failed to create it. `!!mainId` first: sessionDir(cwd, '') is the cwd's own session folder.
   */
  const mainReady = () => !!mainId && createdIds.has(mainId) && fs.existsSync(sessionDir(cwdMain, mainId));
  const MAIN_NOT_READY = 'the main session was not created in this run (test 2 filtered out or failed): no resume or load of it';

  /** Picks the model and effort from an `initialize` result (the cheapest-looking listed model, its lowest effort) and builds the overlay. */
  function pickModel(init: Json): Json[] {
    const models = arr(obj(obj(init._meta).modelState).availableModels).map(obj);
    const priced = (m: Json) => /\b\d+(?:\.\d+)?x the price\b/i.test(str(m.description) ?? '');
    const candidates = models.filter((m) => !priced(m));
    const pick = process.env.MUXCODE_LIVE_GROK_MODEL
      ?? str((candidates.find((m) => /fast|mini/i.test(str(m.modelId) ?? '')) ?? candidates[candidates.length - 1] ?? models[0])?.modelId);
    if (!pick) throw new Error('initialize listed no model to pick');
    model = pick;
    const efforts = arr(obj(models.find((m) => m.modelId === model)?._meta).reasoningEfforts).map((e) => str(obj(e).value) ?? '');
    effort = efforts.filter((e) => EFFORT_ORDER.includes(e)).sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))[0] ?? '';
    // GROK_CONFIG is an overlay that writes nothing into the home (TF 10.2); whether session/new honours it is part of the capture.
    overlay = JSON.stringify({ models: { default: model, ...(effort ? { default_reasoning_effort: effort } : {}) } });
    return models;
  }

  /**
   * The overlay, picked by test 1 in a full run. In a run filtered with -t (or after test 1 failed) a probe of its own picks it, with
   * `initialize` only (no model call): no session ever opens on the home's own default model.
   */
  async function needOverlay(): Promise<void> {
    if (overlay) return;
    const probe = new AcpClient('pick', bin, cwdMain, grokEnv());
    watch(probe);
    try {
      pickModel(await initialize(probe));
    } finally {
      await probe.shutdown();
    }
  }

  async function spawnClient(label: string, cwd: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<AcpClient> {
    await needOverlay();
    if (!overlay || !model) throw new Error('no GROK_CONFIG overlay: refusing to start a session on the home\'s own model');
    const client = new AcpClient(label, bin, cwd, grokEnv({ GROK_CONFIG: overlay, ...extraEnv }));
    watch(client);
    return client;
  }

  /** session/new with a UUIDv7 we pick (design D19); both the requested and the returned id count as ours for the cleanup. */
  async function newSession(client: AcpClient, cwd: string, yolo: boolean): Promise<{ sid: string; opened: Opened }> {
    const requested = uuidv7();
    createdIds.add(requested);
    const opened = await openSession(client, 'session/new', { cwd, mcpServers: [], _meta: meta(yolo, { sessionId: requested }) });
    const returned = str(obj(opened.reply.result).sessionId);
    if (returned) createdIds.add(returned);
    return { sid: returned ?? requested, opened };
  }

  async function initialize(client: AcpClient): Promise<Json> {
    const r = await client.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const result = obj(r.result);
    const version = str(obj(result._meta).agentVersion);
    if (version !== VERIFIED_VERSION) console.warn(`grok ${version} is not the verified ${VERIFIED_VERSION}: the capture runs anyway`);
    // TF 10.3 / design D13: never start a session in a signed-out home.
    if (obj(result._meta).defaultAuthMethodId !== 'cached_token') throw new Error('the default Grok home is not signed in (no cached_token)');
    return result;
  }

  /**
   * The model and effort a just-opened session reports must be the overlay's. The capture never fixes them with
   * session/set_config_option: that choice persists in the home (TF 10.5), and the owner allowed this run no lasting change there (it
   * deletes the sessions it creates). So a session the overlay did not reach fails its test before any prompt runs.
   */
  function checkModel(client: AcpClient, opened: Opened, label: string): void {
    const m = configCurrent(opened.reply, 'model');
    const e = configCurrent(opened.reply, 'reasoning_effort');
    (facts.modelOnOpen as Json[]).push({ label, model: m, effort: e });
    if ((m && m !== model) || (effort && e && e !== effort)) {
      capture(client.label, 'note', `the overlay did not apply: ${m}/${e}, not ${model}/${effort}`);
      throw new Error(`the GROK_CONFIG overlay did not apply (${m}/${e}, not ${model}/${effort}): refusing session/set_config_option, `
        + 'which persists in the home (TF 10.5)');
    }
  }

  function writeFacts(): void {
    if (!captureFile) return;
    fs.writeFileSync(captureFile.replace(/\.jsonl$/, '-summary.json'), `${JSON.stringify(redact(facts, 20_000), null, 2)}\n`);
  }

  beforeAll(() => {
    bin = resolveGrokBin();
    const captureDir = process.env.MUXCODE_LIVE_GROK_CAPTURE_DIR || path.join(os.tmpdir(), 'muxcode-grok-capture');
    fs.mkdirSync(captureDir, { recursive: true });
    captureFile = path.join(captureDir, `grok-capture-${new Date(T0).toISOString().replace(/[:.]/g, '-')}.jsonl`);
    scratchRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-grok-cap-')));
    toolsDir = path.join(scratchRoot, 'tools');
    cwdMain = path.join(scratchRoot, 'main');
    cwdProject = path.join(scratchRoot, 'project');
    fakeHome = path.join(scratchRoot, 'home');
    for (const d of [toolsDir, cwdMain, cwdProject, path.join(fakeHome, '.claude'), path.join(cwdProject, '.claude')]) {
      fs.mkdirSync(d, { recursive: true });
    }
    fs.writeFileSync(path.join(toolsDir, 'nolaunch.sb'), NO_LAUNCH_PROFILE);
    fs.writeFileSync(path.join(toolsDir, 'pty.py'), PTY_WRAPPER);
    fs.writeFileSync(path.join(fakeHome, '.claude', 'settings.json'), CLAUDE_SETTINGS);
    fs.writeFileSync(path.join(cwdProject, '.claude', 'settings.json'), CLAUDE_SETTINGS);
    for (const cwd of [cwdMain, cwdProject]) {
      execFileSync('git', ['init', '-q'], { cwd });
      scratchCwds.set(cwd, fs.existsSync(path.join(grokHome, 'sessions', encodeURIComponent(cwd))));
    }
    facts.grokVersionFlag = execFileSync(bin, ['--version'], { env: grokEnv(), encoding: 'utf8' }).trim();
    facts.modelOnOpen = [];
    facts.homeUi = { before: homeUiSettings(grokHome) };
    capture('test', 'start', { bin, scratchRoot, captureFile });
  });

  afterAll(async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    const report: Json = { deleted: [], removedDirs: [], left: [], errors: [] };
    const push = (k: string, v: unknown) => (report[k] as unknown[]).push(v);
    try {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          push('errors', `a child (${child.spawnfile}) was still running at cleanup: SIGKILL`);
          child.kill('SIGKILL');
        }
      }
      // Only our own ids, in the default home, with the scrubbed env (the sanctioned CLI delete, TF 10.4).
      for (const sid of createdIds) {
        try {
          const out = execFileSync(bin, ['sessions', 'delete', sid], { env: grokEnv(), cwd: scratchRoot, encoding: 'utf8', timeout: 60_000 });
          push('deleted', { sid, out: out.trim().replace(sid, '<sid>') });
        } catch (e) {
          push('errors', `sessions delete ${sid}: ${String(e).slice(0, 300)}`);
        }
      }
      for (const [cwd, existedBefore] of scratchCwds) {
        const dir = path.join(grokHome, 'sessions', encodeURIComponent(cwd));
        if (!fs.existsSync(dir)) continue;
        const entries = fs.readdirSync(dir);
        const historyIds = readJsonl(path.join(dir, 'prompt_history.jsonl')).map((l) => str(l.session_id));
        const onlyOurs = !existedBefore
          && entries.every((e) => e === 'prompt_history.jsonl' || createdIds.has(e))
          && historyIds.every((sid) => sid !== undefined && createdIds.has(sid));
        if (onlyOurs) {
          fs.rmSync(dir, { recursive: true, force: true });
          push('removedDirs', { cwd: path.basename(cwd), entries });
        } else {
          push('left', { cwd: path.basename(cwd), entries, existedBefore });
        }
      }
      // Whether Grok recorded the scratch folders as trusted in the home (a boolean, never the file's other lines).
      const trusted = path.join(grokHome, 'trusted_folders.toml');
      if (fs.existsSync(trusted)) {
        const text = fs.readFileSync(trusted, 'utf8');
        report.scratchInTrustedFolders = [...scratchCwds.keys()].some((cwd) => text.includes(cwd));
      }
      // The home's permission setting after the run, beside the one before it (beforeAll).
      facts.homeUi = { ...obj(facts.homeUi), after: homeUiSettings(grokHome) };
    } catch (e) {
      push('errors', String(e));
    }
    if (scratchRoot) fs.rmSync(scratchRoot, { recursive: true, force: true });
    report.childrenAlive = [...children].filter((c) => c.exitCode === null && c.signalCode === null).length;
    facts.cleanup = report;
    writeFacts();
    console.log(JSON.stringify(redact(facts, 20_000), null, 2));
    expect(report.errors).toEqual([]);
    expect(report.childrenAlive).toBe(0);
  }, STEP_TIMEOUT_MS);

  // Process A: initialize, billing, a new session (UUIDv7, yolo false), a two-block write, shell + web fetch, close, EOF.
  let procA: AcpClient | undefined;

  it('initialize (no model call), billing and identity keys', async () => {
    const probe = new AcpClient('init', bin, cwdMain, grokEnv());
    watch(probe);
    const init = await initialize(probe);
    const models = pickModel(init);
    const info = await probe.request('_x.ai/auth/info', {});
    learnSecrets(info.result);
    const sub = await probe.request('_x.ai/auth/check_subscription', {});
    learnSecrets(obj(obj(sub.result).meta));
    const billing = await probe.request('_x.ai/billing', {});
    const config = obj(obj(billing.result).config);
    const exit = await probe.shutdown();
    facts.initialize = {
      agentVersion: obj(init._meta).agentVersion,
      authMethodIds: arr(init.authMethods).map((m) => obj(m).id),
      models: models.map((m) => ({ id: m.modelId, description: m.description, efforts: arr(obj(m._meta).reasoningEfforts).map((e) => obj(e).value) })),
      currentModelId: obj(obj(init._meta).modelState).currentModelId,
      picked: { model, effort },
      promptCapabilities: obj(init.agentCapabilities).promptCapabilities,
      sessionCapabilities: obj(init.agentCapabilities).sessionCapabilities,
      authInfoKeys: Object.keys(obj(info.result)).sort(),
      subscriptionMetaKeys: Object.keys(obj(obj(sub.result).meta)).sort(),
      idleEofExit: exit,
    };
    facts.billingBefore = { creditUsagePercent: config.creditUsagePercent, periodType: obj(config.currentPeriod).type, error: billing.error };
  }, STEP_TIMEOUT_MS);

  it('session/new with a UUIDv7 _meta.sessionId and yoloMode false; a two-block prompt that writes a file', async () => {
    procA = await spawnClient('A', cwdMain);
    await initialize(procA);
    mainId = uuidv7();
    createdIds.add(mainId);
    const tNew = Date.now() - T0;
    const opened = await openSession(procA, 'session/new', { cwd: cwdMain, mcpServers: [], _meta: meta(false, { sessionId: mainId }) });
    const returned = str(obj(opened.reply.result).sessionId);
    if (returned) createdIds.add(returned);
    const requested = mainId;
    mainId = returned ?? mainId;
    facts.newV7 = {
      error: opened.reply.error, returnedEqualsRequested: returned === requested, frameKinds: opened.frameKinds, setupPhases: opened.setupPhases,
      resultKeys: Object.keys(obj(opened.reply.result)), resultMetaKeys: Object.keys(obj(obj(opened.reply.result)._meta)),
      yoloReportsBeforeReply: yoloReports(mainId, tNew),
    };
    expect(opened.reply.error).toBeUndefined();
    checkModel(procA, opened, 'new v7');
    const run = await runPrompt(procA, mainId, 'P1 two blocks, write a.txt', [
      { type: 'text', text: 'Part 1 of 2: the codeword is KIWI. Do nothing yet.' },
      { type: 'text', text: 'Part 2 of 2: use your file write tool to create a.txt in the current directory containing exactly the codeword from part 1. Do not use any other tool and do not read anything first. Then reply with just DONE.' },
    ], ['allow-once']);
    baselinePrompted = run.permissions.length > 0;
    const aTxt = path.join(cwdMain, 'a.txt');
    facts.p1 = {
      ...run, reply: { error: run.reply?.error, result: run.reply?.result },
      fileContent: fs.existsSync(aTxt) ? fs.readFileSync(aTxt, 'utf8').slice(0, 40) : null,
      yoloTimeline: timeline.filter((e) => e.sid === mainId).map((e) => `${e.what}${e.yolo !== undefined ? `=${String(e.yolo)}` : ''}`),
    };
  }, STEP_TIMEOUT_MS);

  it('shell and web fetch permission options; the effect of {outcome:"cancelled"}', async () => {
    expect(procA?.alive()).toBe(true);
    const run = await runPrompt(procA!, mainId, 'P2 shell then web fetch', [
      { type: 'text', text: 'Use your shell command tool to run exactly this command: printf hi > b.txt  Then use your web fetch tool to fetch https://example.com . Do not use any other tool. Then reply with just DONE.' },
    ], ['allow-once', 'cancelled']);
    facts.p2 = { ...run, reply: { error: run.reply?.error, result: run.reply?.result }, bTxt: fs.existsSync(path.join(cwdMain, 'b.txt')) };
  }, STEP_TIMEOUT_MS);

  it('session/close, then stdin EOF on an idle process', async () => {
    expect(procA?.alive()).toBe(true);
    const close = await procA!.request('session/close', { sessionId: mainId });
    await sleep(1_500);
    const usageAfterClose = await procA!.request('_x.ai/session/usage', { sessionId: mainId });
    const exit = await procA!.shutdown();
    const dir = sessionDir(cwdMain, mainId);
    facts.close = {
      reply: close, usageAfterClose: { error: usageAfterClose.error, ok: usageAfterClose.result !== undefined }, exit,
      filesAfter: fs.existsSync(dir) ? fs.readdirSync(dir).sort() : null,
    };
    // Our own session only: the tool schemas Grok sent (names and parameter keys, TF 10.11).
    facts.toolDefinitions = toolNamesAndParams(path.join(dir, 'tool_definitions.json'));
  }, STEP_TIMEOUT_MS);

  it('session/new with a UUIDv4 and yoloMode true; session/resume with yoloMode true', async () => {
    const client = await spawnClient('B', cwdMain);
    try {
      await initialize(client);
      let v4: string = crypto.randomUUID();
      createdIds.add(v4);
      const tNew = Date.now() - T0;
      let opened = await openSession(client, 'session/new', { cwd: cwdMain, mcpServers: [], _meta: meta(true, { sessionId: v4 }) });
      const returned = str(obj(opened.reply.result).sessionId);
      if (returned) createdIds.add(returned);
      facts.newV4 = { error: opened.reply.error, returnedEqualsRequested: returned === v4, yoloReports: yoloReports(returned ?? v4, tNew) };
      if (opened.reply.error) {
        v4 = uuidv7();
        createdIds.add(v4);
        opened = await openSession(client, 'session/new', { cwd: cwdMain, mcpServers: [], _meta: meta(true, { sessionId: v4 }) });
        (facts.newV4 as Json).fallbackV7 = { error: opened.reply.error };
      }
      const fallbackReturned = str(obj(opened.reply.result).sessionId);
      if (fallbackReturned) createdIds.add(fallbackReturned);
      v4 = fallbackReturned ?? returned ?? v4;
      if (!opened.reply.error) {
        checkModel(client, opened, 'new v4 yolo');
        const run = await runPrompt(client, v4, 'P7 new yolo true, write g.txt', writePrompt('g.txt'), ['reject-once']);
        facts.newYoloTrue = {
          prompted: run.permissions.length > 0, toolRanUnprompted: run.toolRanUnprompted, kinds: run.kinds, file: fs.existsSync(path.join(cwdMain, 'g.txt')),
          yoloTimeline: timeline.filter((e) => e.sid === v4).map((e) => `${e.what}${e.yolo !== undefined ? `=${String(e.yolo)}` : ''}`),
          stopReason: obj(run.reply?.result).stopReason,
        };
      }
      if (!mainReady()) {
        facts.resumeYoloTrue = { skipped: MAIN_NOT_READY };
        return;
      }
      const tResume = Date.now() - T0;
      const resumed = await openSession(client, 'session/resume', { sessionId: mainId, cwd: cwdMain, mcpServers: [], _meta: meta(true) });
      facts.resumeYoloTrue = {
        error: resumed.reply.error, frameKinds: resumed.frameKinds, resultKeys: Object.keys(obj(resumed.reply.result)),
        yoloReports: yoloReports(mainId, tResume),
      };
      if (!resumed.reply.error) {
        checkModel(client, resumed, 'resume yolo');
        const run = await runPrompt(client, mainId, 'P3 resume yolo true, write c.txt', writePrompt('c.txt'), ['reject-once']);
        Object.assign(facts.resumeYoloTrue as Json, {
          prompted: run.permissions.length > 0, toolRanUnprompted: run.toolRanUnprompted, kinds: run.kinds,
          file: fs.existsSync(path.join(cwdMain, 'c.txt')), yoloReportsDuringTurn: yoloReports(mainId, tResume),
        });
      }
    } finally {
      facts.procBExit = await client.shutdown();
    }
  }, STEP_TIMEOUT_MS);

  it('session/resume with yoloMode false; stdin EOF mid-turn', async () => {
    if (!mainReady()) {
      facts.resumeYoloFalse = { skipped: MAIN_NOT_READY };
      return;
    }
    const client = await spawnClient('C', cwdMain);
    await initialize(client);
    const t = Date.now() - T0;
    const resumed = await openSession(client, 'session/resume', { sessionId: mainId, cwd: cwdMain, mcpServers: [], _meta: meta(false) });
    facts.resumeYoloFalse = { error: resumed.reply.error, yoloReports: yoloReports(mainId, t) };
    if (!resumed.reply.error) {
      checkModel(client, resumed, 'resume no yolo');
      const run = await runPrompt(client, mainId, 'P4 resume yolo false, write d.txt, EOF mid-turn', writePrompt('d.txt'), ['eof']);
      await sleep(500);
      Object.assign(facts.resumeYoloFalse as Json, {
        prompted: run.permissions.length > 0, permission: run.permissions[0], toolRanUnprompted: run.toolRanUnprompted, kinds: run.kinds,
        interrupt: run.interrupt, reply: run.reply, file: fs.existsSync(path.join(cwdMain, 'd.txt')),
        updatesTail: (analyzeUpdates(path.join(sessionDir(cwdMain, mainId), 'updates.jsonl')).sequence as string[]).slice(-12),
      });
    }
    facts.procCExit = await client.shutdown();
  }, STEP_TIMEOUT_MS);

  it('session/load with yoloMode true: the replay', async () => {
    if (!mainReady()) {
      facts.loadYoloTrue = { skipped: MAIN_NOT_READY };
      return;
    }
    const client = await spawnClient('D', cwdMain);
    try {
      await initialize(client);
      const t = Date.now() - T0;
      const loaded = await openSession(client, 'session/load', { sessionId: mainId, cwd: cwdMain, mcpServers: [], _meta: meta(true) });
      facts.loadYoloTrue = { error: loaded.reply.error, replay: loaded.replay, frameKinds: loaded.frameKinds, yoloReports: yoloReports(mainId, t) };
      if (!loaded.reply.error) {
        checkModel(client, loaded, 'load yolo');
        const run = await runPrompt(client, mainId, 'P5 load yolo true, write e.txt', writePrompt('e.txt'), ['reject-once']);
        Object.assign(facts.loadYoloTrue as Json, {
          prompted: run.permissions.length > 0, toolRanUnprompted: run.toolRanUnprompted, kinds: run.kinds,
          file: fs.existsSync(path.join(cwdMain, 'e.txt')), usage: run.responseCompletedUsage, turnUsage: run.turnCompleted?.usage,
        });
      }
    } finally {
      facts.procDExit = await client.shutdown();
    }
  }, STEP_TIMEOUT_MS);

  it('session/load with yoloMode false; SIGTERM mid-turn', async () => {
    if (!mainReady()) {
      facts.loadYoloFalse = { skipped: MAIN_NOT_READY };
      return;
    }
    const client = await spawnClient('E', cwdMain);
    await initialize(client);
    const t = Date.now() - T0;
    const loaded = await openSession(client, 'session/load', { sessionId: mainId, cwd: cwdMain, mcpServers: [], _meta: meta(false) });
    facts.loadYoloFalse = { error: loaded.reply.error, replayFrames: loaded.replay.frames, yoloReports: yoloReports(mainId, t) };
    if (!loaded.reply.error) {
      checkModel(client, loaded, 'load no yolo');
      const run = await runPrompt(client, mainId, 'P6 load yolo false, write f.txt, SIGTERM mid-turn', writePrompt('f.txt'), ['sigterm']);
      await sleep(500);
      Object.assign(facts.loadYoloFalse as Json, {
        prompted: run.permissions.length > 0, toolRanUnprompted: run.toolRanUnprompted, kinds: run.kinds, interrupt: run.interrupt,
        file: fs.existsSync(path.join(cwdMain, 'f.txt')),
        updatesTail: (analyzeUpdates(path.join(sessionDir(cwdMain, mainId), 'updates.jsonl')).sequence as string[]).slice(-12),
      });
    }
    facts.procEExit = await client.shutdown();
  }, STEP_TIMEOUT_MS);

  /** `grok inspect --json` (no model call): which permission sources load, folder trust, and the compat cells' sources. */
  function inspect(cwd: string, extraEnv: NodeJS.ProcessEnv): Json {
    try {
      const out = execFileSync(bin, ['inspect', '--json'], { cwd, env: grokEnv(extraEnv), encoding: 'utf8', timeout: 60_000 });
      const j = obj(JSON.parse(out));
      const perms = obj(j.permissions);
      return {
        permissionSources: perms.sources, loaded: perms.loaded, skipped: perms.skipped, projectTrusted: j.projectTrusted,
        compatCells: arr(obj(j.externalCompat).cells).map((c) => `${String(obj(c).vendor)}.${String(obj(c).surface)}=${String(obj(c).enabled)}(${String(obj(c).source)})`),
      };
    } catch (e) {
      return { error: String(e).slice(0, 300) };
    }
  }

  it('~/.claude/settings.json defaultMode acceptEdits over ACP (scratch HOME, real GROK_HOME)', async () => {
    const env = { HOME: fakeHome, GROK_HOME: fs.realpathSync(grokHome) };
    facts.userDefaultModeInspect = inspect(cwdMain, env);
    if (baselinePrompted === false) {
      facts.userDefaultMode = { skipped: 'the yoloMode:false baseline did not prompt, so a missing prompt here would prove nothing' };
      return;
    }
    const client = await spawnClient('F', cwdMain, env);
    try {
      await initialize(client);
      const { sid, opened } = await newSession(client, cwdMain, false);
      if (!opened.reply.error) {
        checkModel(client, opened, 'user defaultMode');
        const run = await runPrompt(client, sid, 'P8 ~/.claude acceptEdits, write h.txt', writePrompt('h.txt'), ['reject-once']);
        facts.userDefaultMode = {
          prompted: run.permissions.length > 0, options: run.permissions[0]?.options, toolRanUnprompted: run.toolRanUnprompted,
          file: fs.existsSync(path.join(cwdMain, 'h.txt')), yoloReports: yoloReports(sid, 0),
        };
      } else {
        facts.userDefaultMode = { error: opened.reply.error };
      }
    } finally {
      facts.procFExit = await client.shutdown();
    }
  }, STEP_TIMEOUT_MS);

  it('project .claude/settings.json defaultMode acceptEdits over ACP (real HOME)', async () => {
    facts.projectDefaultModeInspect = inspect(cwdProject, {});
    if (baselinePrompted === false) {
      facts.projectDefaultMode = { skipped: 'the yoloMode:false baseline did not prompt' };
      return;
    }
    const client = await spawnClient('G', cwdProject);
    try {
      await initialize(client);
      const { sid, opened } = await newSession(client, cwdProject, false);
      facts.projectDefaultMode = { setupPhases: opened.setupPhases, error: opened.reply.error };
      if (!opened.reply.error) {
        checkModel(client, opened, 'project defaultMode');
        const run = await runPrompt(client, sid, 'P9 project acceptEdits, write i.txt', writePrompt('i.txt'), ['reject-once']);
        Object.assign(facts.projectDefaultMode as Json, {
          prompted: run.permissions.length > 0, toolRanUnprompted: run.toolRanUnprompted, file: fs.existsSync(path.join(cwdProject, 'i.txt')),
          yoloReports: yoloReports(sid, 0),
        });
      }
    } finally {
      facts.procGExit = await client.shutdown();
    }
  }, STEP_TIMEOUT_MS);

  it('billing after the prompts (no model call)', async () => {
    const client = await spawnClient('H', cwdMain);
    try {
      await initialize(client);
      const billing = await client.request('_x.ai/billing', {});
      const config = obj(obj(billing.result).config);
      facts.billingAfter = { creditUsagePercent: config.creditUsagePercent, periodType: obj(config.currentPeriod).type, error: billing.error };
    } finally {
      facts.procHExit = await client.shutdown();
    }
  }, STEP_TIMEOUT_MS);

  it('sessions/changed without a prompt: after session/new, session/close and session/resume (no model call)', async () => {
    const client = await spawnClient('I', cwdMain);
    try {
      await initialize(client);
      const tNew = Date.now() - T0;
      const { sid, opened } = await newSession(client, cwdMain, true);
      await sleep(3_000);
      const afterNew = yoloReports(sid, tNew);
      // Close and resume only a session this home now holds (TF 10.3, 10.10: an unknown id is looked up on xAI's server).
      if (opened.reply.error || !fs.existsSync(sessionDir(cwdMain, sid))) {
        facts.idleYoloReports = { newError: opened.reply.error, afterNewNoPrompt: afterNew, skipped: 'session/new left no session dir: no close or resume' };
        return;
      }
      const close = await client.request('session/close', { sessionId: sid });
      await sleep(1_000);
      const tResume = Date.now() - T0;
      const resumed = await openSession(client, 'session/resume', { sessionId: sid, cwd: cwdMain, mcpServers: [], _meta: meta(true) });
      await sleep(3_000);
      const billing = await client.request('_x.ai/billing', {});
      facts.idleYoloReports = {
        newError: opened.reply.error, afterNewNoPrompt: afterNew, closeOk: !close.error, resumeError: resumed.reply.error,
        afterResumeNoPrompt: yoloReports(sid, tResume),
        billingRetry: billing.error ?? { creditUsagePercent: obj(obj(billing.result).config).creditUsagePercent },
      };
    } finally {
      facts.procIExit = await client.shutdown();
    }
    writeFacts();
  }, STEP_TIMEOUT_MS);

  it('what our sessions persisted: updates.jsonl, events.jsonl, summary.json', () => {
    const dir = sessionDir(cwdMain, mainId);
    const updates = path.join(dir, 'updates.jsonl');
    facts.updatesMain = analyzeUpdates(updates);
    // The full (redacted) persisted stream of our own main session, for the TF record.
    for (const line of readJsonl(updates)) capture('file', 'updates.jsonl', line);
    const events = readJsonl(path.join(dir, 'events.jsonl'));
    facts.eventsMain = {
      types: [...new Set(events.map((e) => e.type))],
      yoloModeByTurn: events.filter((e) => e.type === 'turn_started').map((e) => ({ turn: e.turn_number, yolo_mode: e.yolo_mode })),
      keys: [...new Set(events.flatMap((e) => Object.keys(e)))].sort(),
    };
    const summary = obj(fs.existsSync(path.join(dir, 'summary.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8')) : {});
    facts.summaryMain = {
      keys: Object.keys(summary).sort(),
      values: Object.fromEntries(['session_kind', 'agent_name', 'current_model_id', 'reasoning_effort', 'sandbox_profile', 'num_messages'].map((k) => [k, summary[k]])),
    };
    facts.filesMain = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : null;
    facts.nesting = nestingSeen;
    facts.timeline = timeline.map((e) => `${e.t} ${e.proc} ${e.sid === mainId ? 'main' : e.sid ? 'other' : '-'} ${e.what}${e.yolo !== undefined ? `=${String(e.yolo)}` : ''}`);
    writeFacts();
  });

  it('grok login --device-auth in brand-new scratch homes: no pty, then a pty (never approved)', async () => {
    facts.deviceAuthNoPty = await captureDeviceAuth(bin, toolsDir, false);
    facts.deviceAuthPty = await captureDeviceAuth(bin, toolsDir, true);
    writeFacts();
    for (const r of [facts.deviceAuthNoPty, facts.deviceAuthPty]) {
      expect(obj(r).authJsonCreated).toBe(false);
      expect(obj(r).grokChildStillAlive === true).toBe(false);
    }
  }, STEP_TIMEOUT_MS);
});
