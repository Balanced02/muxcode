// Copilot's ACP driver. Spawn `copilot --acp --stdio`, plus `--model`, `--effort` and (only with the bypass opt-in) `--allow-all`.
// initialize is `{ protocolVersion: 1, clientCapabilities: {} }` — GitHub's documented example, not Grok's fs/terminal flags.
// session/new is `{ cwd, mcpServers: [] }` with no `_meta`. The server returns the session id. Resume is session/resume, then
// session/load; both answering -32601 is "Copilot could not resume this session", never a silent session/new over a transcript.
//
// MuxCode owns the transcript: every session/update except a live user_message_chunk is appended, and a synthetic
// user_message_chunk is appended when a prompt is sent, so a reload shows the user's text. Live user chunks are not applied
// (echoAcpPrompt already drew them). Images go out as ACP image blocks beside the original text (grokPromptBlocks). A missing
// image throws before the turn.
//
// Model and effort are launch flags. setModel and setEffort throw; SessionManager restarts the process. No billing, no yolo
// watch, no inherited Claude permission mode, no GROK_CONFIG. Permission cards offer allow_once, reject_once, and an
// allow_always whose option id ends in `-session`. A lasting allow_always is not offered. denyEndsTurn is false.
//
// Whether `--allow-all` is accepted together with `--acp`, whether session/resume and session/load exist, the permission
// option ids, and the auth JSON-RPC code were read as a contract to fail clearly on, not captured from a live CLI.

import { constants as fsConstants, promises as fsp } from 'node:fs';
import path from 'node:path';
import type { ChatItem } from '@shared/chat';
import { ACP_AUTH_REQUIRED, JSONRPC_METHOD_NOT_FOUND, permissionOptionsOf, sessionIdOf, type AcpPermissionOption, type JsonRpcId } from '@shared/acp/types';
import type { AccountModel, EffortLevel, PermissionMode, PermissionRequest, SlashCommandInfo } from '@shared/models';
import { ACP_OPTION_SUGGESTION, type AcpOptionSuggestion } from '@shared/permissions';
import { copilotSlashRefusal, effectiveModeFor, refusedCopilotSlash } from '@shared/providers';
import {
  applyAcpUpdate, echoAcpPrompt, genericAcpTool, type AcpToolCall, type AcpTranscriptState, type AcpTurn,
} from '@shared/transcript/acp';
import type { TranscriptState } from '@shared/transcript/reducer';
import { AcpProcess, AcpRequestError, ACP_EXIT_GRACE_MS } from '../acp/AcpProcess';
import type { AgentEvent, AgentExit, CopilotDriverApi, PromptPart, TurnEnd } from '../agent/types';
import type { CliRegistrar } from '../claude/ClaudeProcess';
import { redactForUi, stderrForUi } from '../claude/stderrForUi';
import { buildChildEnv } from '../env/childEnv';
import { grokPromptBlocks } from '../grok/promptImages';
import type { HomeMutex } from '../grok/homeMutex';
import { COPILOT_AGENT_ARGS } from './binary';
import { copilotHomeKey, copilotHomeMutex } from './homeMutex';
import {
  COPILOT_SUMMARY_FILE, COPILOT_UPDATES_FILE, copilotHomeDir, copilotLegacySessionDir, copilotSessionDir, copilotUpdatesPath,
} from './paths';

/** session/new, resume and load. */
export const COPILOT_OPEN_TIMEOUT_MS = 60_000;
/** initialize. */
export const COPILOT_INITIALIZE_TIMEOUT_MS = 30_000;
/** session/close before EOF. Errors are ignored. */
export const COPILOT_CLOSE_TIMEOUT_MS = 1_000;
/** A failed start closes stdin and waits this long before the mutex moves on. */
export const COPILOT_FAILED_START_KILL_MS = 1_000;
export const COPILOT_ACP_PROTOCOL_VERSION = 1;
export const COPILOT_SIGNED_OUT_TEXT = 'Copilot says this account is signed out';
export const COPILOT_RESUME_UNAVAILABLE = 'Copilot could not resume this session';
/** initialize as GitHub's ACP example documents it. Not Grok's clientCapabilities. */
export const COPILOT_INITIALIZE_PARAMS = Object.freeze({
  protocolVersion: COPILOT_ACP_PROTOCOL_VERSION,
  clientCapabilities: {},
});

// Only wording that names a missing or rejected sign-in. A bare "token" or "auth" also matches "prompt is too long: 210000 tokens" or
// "author", which would show a healthy account as signed out.
const AUTH_TEXT_RE = /\bunauthori[sz]ed\b|\bnot (?:signed|logged) in\b|\b(?:sign|log)-?in (?:is )?required\b|\bauthentication (?:is )?(?:required|failed)\b|\bre-?authenticate\b|\b(?:sign|log) ?in again\b|\bcopilot login\b/i;
const STOP_REASONS: ReadonlySet<string> = new Set(['end_turn', 'cancelled', 'max_tokens', 'max_turn_requests', 'refusal']);
const EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export type CopilotStartFailure = 'signed_out' | 'protocol' | 'resume' | 'path_moved' | 'spawn' | 'stopped' | 'failed';

export class CopilotStartError extends Error {
  constructor(readonly kind: CopilotStartFailure, message: string) {
    super(message);
    this.name = 'CopilotStartError';
  }
}

export interface CopilotDriverOptions {
  binary: string;
  /** The account's COPILOT_HOME, byte for byte; null = unset (`<home>/.copilot`). */
  configDir: string | null;
  home: string;
  baseEnv: Record<string, string | undefined>;
  accountId: string;
  /** 'new': session/new, the server picks the id. 'resume': session/resume then session/load with `sessionId`. */
  mode: 'new' | 'resume';
  /** Resume: the id the server returned, stored as the segment's claudeSessionId. Ignored for a new session. */
  sessionId?: string;
  /** The exact cwd string. Never a realpath. */
  copilotCwd: string;
  /** `<userData>/copilot-sessions`: where the session's updates.jsonl is kept. Never inside the Copilot home. */
  sessionsRoot: string;
  permissionMode: PermissionMode;
  /** Settings › allowBypassPermissions. Bypass passes `--allow-all` only when this is on. */
  allowBypass: boolean;
  /** Launch flags. Absent = the flag is omitted and the CLI's home default stands. */
  model?: string;
  effort?: EffortLevel | null;
  transcript: () => TranscriptState;
  segmentIndex: () => number;
  onEvent: (e: AgentEvent) => void;
  onExit?: (e: AgentExit) => void;
  registry?: CliRegistrar;
  /** Default: the app's Copilot mutex. Callers pass a key from copilotHomeKey, never null, so it does not share Grok's default key. */
  mutex?: HomeMutex;
  now?: () => number;
}

/** `--allow-all` for a launch: Bypass, and only with the Settings opt-in. */
export function copilotAllowAllFor(mode: PermissionMode, allowBypass: boolean): boolean {
  return allowBypass && effectiveModeFor('copilot', mode) === 'bypassPermissions';
}

/** The argv a session is spawned with. Model and effort are omitted when unset; `--allow-all` only when asked. */
export function copilotLaunchArgs(o: { model?: string | null; effort?: EffortLevel | null; allowAll: boolean }): string[] {
  const args: string[] = [...COPILOT_AGENT_ARGS];
  const model = typeof o.model === 'string' ? o.model.trim() : '';
  if (model) args.push('--model', model);
  if (o.effort) args.push('--effort', o.effort);
  if (o.allowAll) args.push('--allow-all');
  return args;
}

interface TurnState {
  promptIds: string[];
  prompted: boolean;
  answered: boolean;
  cancelSent: boolean;
  cancelledByUser: boolean;
  completed?: AcpTurn;
}

interface Ask { rawId: JsonRpcId; options: AcpPermissionOption[]; toolCallId: string; foreign: boolean }

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function isSessionOption(o: AcpPermissionOption): boolean {
  return o.kind === 'allow_always' && o.optionId.endsWith('-session');
}

function isReplay(params: unknown): boolean {
  return isObject(params) && isObject(params._meta) && params._meta.isReplay === true;
}

function updateOf(params: unknown): Record<string, unknown> | undefined {
  if (!isObject(params)) return undefined;
  if (isObject(params.update) && typeof params.update.sessionUpdate === 'string') return params.update;
  if (typeof params.sessionUpdate === 'string') return params;
  return undefined;
}

function methodNotFound(e: unknown): boolean {
  return e instanceof AcpRequestError && e.kind === 'error' && e.code === JSONRPC_METHOD_NOT_FOUND;
}

/** A JSON-RPC error whose code is ACP's auth_required (-32000), or whose message or data says the sign-in is missing or rejected. */
export function copilotAuthError(e: AcpRequestError): boolean {
  if (e.kind !== 'error') return false;
  if (e.code === ACP_AUTH_REQUIRED) return true;
  if (AUTH_TEXT_RE.test(e.message)) return true;
  return typeof e.data === 'string' && AUTH_TEXT_RE.test(e.data);
}

function modelOf(raw: unknown): AccountModel | undefined {
  if (typeof raw === 'string' && raw.trim()) return { value: raw.trim() };
  if (!isObject(raw)) return undefined;
  const value = str(raw.modelId) ?? str(raw.id) ?? str(raw.value) ?? (typeof raw.name === 'string' ? raw.name.trim() : undefined);
  if (!value) return undefined;
  const m: AccountModel = { value };
  const display = str(raw.displayName) ?? (str(raw.name) !== value ? str(raw.name) : undefined);
  if (display) m.displayName = display;
  const description = str(raw.description);
  if (description) m.description = description;
  if (Array.isArray(raw.supportedEffortLevels)) {
    const offered = raw.supportedEffortLevels.filter((l): l is EffortLevel => typeof l === 'string' && EFFORTS.has(l));
    if (offered.length > 0) m.supportedEffortLevels = offered;
  }
  return m;
}

/** Models initialize listed: `models.availableModels`, `_meta.modelState.availableModels`, or string ids on a model config option. */
export function copilotModelsFromInitialize(init: unknown): AccountModel[] {
  if (!isObject(init)) return [];
  const bags: unknown[] = [];
  const take = (v: unknown) => { if (Array.isArray(v)) bags.push(...v); };
  if (isObject(init.models)) take(init.models.availableModels);
  const meta = isObject(init._meta) ? init._meta : undefined;
  if (meta && isObject(meta.modelState)) take((meta.modelState as Record<string, unknown>).availableModels);
  take(init.availableModels);
  if (Array.isArray(init.configOptions)) {
    for (const opt of init.configOptions) {
      if (typeof opt === 'string') bags.push(opt);
      else if (isObject(opt) && (opt.id === 'model' || opt.category === 'model') && Array.isArray(opt.options)) {
        for (const o of opt.options) bags.push(isObject(o) ? (o.value ?? o.id ?? o) : o);
      }
    }
  }
  const out: AccountModel[] = [];
  const seen = new Set<string>();
  for (const raw of bags) {
    const m = modelOf(raw);
    if (!m || seen.has(m.value)) continue;
    seen.add(m.value);
    out.push(m);
  }
  return out;
}

function commandsFrom(list: unknown): SlashCommandInfo[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const out: SlashCommandInfo[] = [];
  for (const raw of list) {
    if (!isObject(raw)) continue;
    const name = str(raw.name)?.trim().replace(/^\/+/, '');
    if (!name || refusedCopilotSlash(`/${name}`)) continue;
    const c: SlashCommandInfo = { name };
    const description = str(raw.description)?.trim();
    if (description) c.description = description;
    out.push(c);
  }
  return out;
}

/** Appends one JSON line at a time, in order. A write failure is logged and does not reject the turn. */
class UpdateLog {
  private chain: Promise<void> = Promise.resolve();
  constructor(private readonly file: string) {}
  append(value: unknown): void {
    const line = `${JSON.stringify(value)}\n`;
    this.chain = this.chain.then(() => fsp.appendFile(this.file, line, 'utf8')).catch((e: unknown) => {
      console.error('[CopilotDriver] could not append the transcript', e);
    });
  }
}

let driverSeq = 0;

export class CopilotDriver implements CopilotDriverApi {
  readonly provider = 'copilot' as const;
  readonly exitGraceMs = ACP_EXIT_GRACE_MS;
  readonly launched: { yolo: boolean; auto: boolean };
  /** The model flag this process was started with. null = the flag was omitted. */
  readonly launchedModel: string | null;
  /** The effort flag this process was started with. null = the flag was omitted. */
  readonly launchedEffort: EffortLevel | null;

  private readonly o: CopilotDriverOptions;
  private readonly seq = ++driverSeq;
  private readonly copilotHome: string;
  private proc?: AcpProcess;
  private env: Record<string, string> = {};
  private sid: string;
  private updatesPath?: string;
  private log?: UpdateLog;
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private opened = false;
  private dead = false;
  private stopRequested = false;
  private authReported = false;
  /** True while session/load runs: its history replay is not live output. */
  private loading = false;
  private turn?: TurnState;
  private readonly turnWaiters: (() => void)[] = [];
  private readonly asks = new Map<string, Ask>();
  private askSeq = 0;
  private catalog: AccountModel[] = [];
  private costUsd = 0;

  constructor(o: CopilotDriverOptions) {
    this.o = o;
    this.sid = o.sessionId ?? '';
    const model = typeof o.model === 'string' ? o.model.trim() : '';
    this.launchedModel = model || null;
    this.launchedEffort = o.effort ?? null;
    this.launched = { yolo: copilotAllowAllFor(o.permissionMode, o.allowBypass), auto: false };
    this.copilotHome = copilotHomeDir(o.configDir, o.home);
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  get exited(): boolean {
    return this.dead || (this.proc?.exited ?? false);
  }

  get sessionId(): string {
    return this.sid;
  }

  /** The session's `updates.jsonl` once the session id is known. */
  get transcriptPath(): string | undefined {
    return this.updatesPath;
  }

  stderrTail(): string {
    return this.proc?.stderrTail() ?? '';
  }

  models(): AccountModel[] {
    return this.catalog.map((m) => ({ ...m, ...(m.supportedEffortLevels ? { supportedEffortLevels: [...m.supportedEffortLevels] } : {}) }));
  }

  /** Resolves once the session is open; rejects with CopilotStartError. Once only. */
  start(): Promise<void> {
    const key = copilotHomeKey(this.o.configDir);
    this.startPromise ??= (this.o.mutex ?? copilotHomeMutex).withHome(key, () => this.open());
    return this.startPromise;
  }

  private async open(): Promise<void> {
    try {
      await this.openSession();
      if (this.dead || this.proc?.exited) {
        const tail = this.proc ? stderrForUi(this.proc.stderrTail(), 3, this.env) : '';
        throw new CopilotStartError('failed', `Copilot exited while the session opened${tail ? `\n${tail}` : ''}`);
      }
      this.opened = true;
      if (this.launchedModel) this.emit({ type: 'model', model: this.launchedModel });
      if (this.launchedEffort) this.emit({ type: 'effort_applied', effort: this.launchedEffort });
    } catch (e) {
      this.dead = true;
      const proc = this.proc;
      if (proc && !proc.exited) {
        proc.closeInput();
        await proc.waitForExit(COPILOT_FAILED_START_KILL_MS);
      }
      if (e instanceof CopilotStartError) throw e;
      if (this.stopRequested) throw new CopilotStartError('stopped', 'The Copilot session was stopped while it started');
      if (proc?.spawnError) throw new CopilotStartError('spawn', `Could not start copilot: ${proc.spawnError.message}`);
      const why = redactForUi(describe(e), this.env);
      const tail = proc ? stderrForUi(proc.stderrTail(), 3, this.env) : '';
      throw new CopilotStartError('failed', `Copilot could not start: ${why}${tail && !why.includes(tail) ? `\n${tail}` : ''}`);
    }
  }

  private checkStop(): void {
    if (this.stopRequested) throw new CopilotStartError('stopped', 'The Copilot session was stopped while it started');
  }

  private signedOut(detail?: string): CopilotStartError {
    const text = detail ? `${COPILOT_SIGNED_OUT_TEXT} (${detail})` : COPILOT_SIGNED_OUT_TEXT;
    this.authFailedOnce(text);
    return new CopilotStartError('signed_out', text);
  }

  private async openSession(): Promise<void> {
    const o = this.o;
    this.checkStop();
    try {
      if (!(await fsp.stat(o.copilotCwd)).isDirectory()) throw new Error('not a folder');
    } catch {
      throw new CopilotStartError('path_moved', `The folder this Copilot session runs in moved or was renamed (${o.copilotCwd}).`);
    }
    if (o.mode === 'resume' && !this.sid) {
      throw new CopilotStartError('resume', COPILOT_RESUME_UNAVAILABLE);
    }
    this.env = buildChildEnv(o.baseEnv, { configDir: o.configDir, provider: 'copilot' }, { home: o.home, dropGithubTokens: true });
    this.checkStop();

    const args = copilotLaunchArgs({ model: this.launchedModel, effort: this.launchedEffort, allowAll: this.launched.yolo });
    const proc = AcpProcess.spawn({
      binary: o.binary, args, cwd: o.copilotCwd, env: this.env, name: 'copilot', sessionMeta: 'plain', registry: o.registry,
      onNotification: (method, params) => this.onNotification(method, params),
      onRequest: (method, id, params) => this.onAgentRequest(method, id, params),
      onExit: (code, signal) => this.onProcessExit(code, signal),
    });
    this.proc = proc;
    if (proc.spawnError) throw new CopilotStartError('spawn', `Could not start copilot: ${proc.spawnError.message}`);

    let init: Record<string, unknown>;
    try {
      const raw = await proc.request<Record<string, unknown>>('initialize', COPILOT_INITIALIZE_PARAMS, COPILOT_INITIALIZE_TIMEOUT_MS);
      if (!isObject(raw)) throw new Error('copilot answered initialize with nothing');
      init = raw;
    } catch (e) {
      if (e instanceof AcpRequestError && copilotAuthError(e)) throw this.signedOut(e.message);
      throw e;
    }
    if (init.protocolVersion !== COPILOT_ACP_PROTOCOL_VERSION) {
      throw new CopilotStartError('protocol', `Copilot speaks ACP protocol ${JSON.stringify(init.protocolVersion)}; MuxCode speaks ${COPILOT_ACP_PROTOCOL_VERSION}`);
    }
    this.catalog = copilotModelsFromInitialize(init);
    const meta = isObject(init._meta) ? init._meta : {};
    const commands = commandsFrom(meta.availableCommands ?? init.availableCommands);
    if (commands) this.emit({ type: 'commands', commands });
    this.checkStop();

    const openParams = { cwd: o.copilotCwd, mcpServers: [] as unknown[] };
    let result: unknown;
    try {
      if (o.mode === 'new') {
        result = await proc.request('session/new', openParams, COPILOT_OPEN_TIMEOUT_MS);
      } else {
        const resumeParams = { sessionId: this.sid, ...openParams };
        try {
          result = await proc.request('session/resume', resumeParams, COPILOT_OPEN_TIMEOUT_MS);
        } catch (e) {
          if (!methodNotFound(e)) throw e;
          // ACP's session/load replays the whole history as plain session/update frames before it answers, with no isReplay tag.
          // The history already comes from updates.jsonl, so every update until the answer is dropped (onUpdate).
          this.loading = true;
          try {
            result = await proc.request('session/load', resumeParams, COPILOT_OPEN_TIMEOUT_MS);
          } catch (e2) {
            if (methodNotFound(e2)) throw new CopilotStartError('resume', COPILOT_RESUME_UNAVAILABLE);
            throw e2;
          } finally {
            this.loading = false;
          }
        }
      }
    } catch (e) {
      if (e instanceof CopilotStartError) throw e;
      if (e instanceof AcpRequestError && copilotAuthError(e)) throw this.signedOut(e.message);
      throw e;
    }
    const opened = isObject(result) ? result : {};
    const answeredId = str(opened.sessionId);
    if (o.mode === 'new') {
      if (!answeredId) throw new CopilotStartError('protocol', 'Copilot session/new did not return a session id');
      this.sid = answeredId;
    } else if (answeredId && answeredId !== this.sid) {
      // The server named a different id than the one we asked to resume. Keep ours: the transcript is keyed by it.
    }
    await this.ownTranscript();
    this.emit({ type: 'session_id', sessionId: this.sid, transcriptPath: this.updatesPath! });
    this.checkStop();
  }

  /**
   * Creates the session folder in MuxCode's data and the append log. The path is a Copilot transcript path. A resumed session the first
   * build kept in the Copilot home (`muxcode-sessions/`) is copied here once; the old copy is left as it is.
   */
  private async ownTranscript(): Promise<void> {
    const dir = copilotSessionDir(this.o.sessionsRoot, this.copilotHome, this.o.copilotCwd, this.sid);
    await fsp.mkdir(dir, { recursive: true });
    this.updatesPath = copilotUpdatesPath(this.o.sessionsRoot, this.copilotHome, this.o.copilotCwd, this.sid);
    if (this.o.mode === 'resume') await this.adoptLegacy(dir);
    this.log = new UpdateLog(this.updatesPath);
  }

  /** Copies the first build's updates.jsonl and summary.json into `dir` when `dir` has none. Regular files only; never a symlink. */
  private async adoptLegacy(dir: string): Promise<void> {
    const legacy = copilotLegacySessionDir(this.copilotHome, this.o.copilotCwd, this.sid);
    for (const name of [COPILOT_UPDATES_FILE, COPILOT_SUMMARY_FILE]) {
      const from = path.join(legacy, name);
      try {
        if (!(await fsp.lstat(legacy)).isDirectory() || !(await fsp.lstat(from)).isFile()) continue;
        await fsp.copyFile(from, path.join(dir, name), fsConstants.COPYFILE_EXCL);
      } catch {
        // Not there, or already copied: the new folder is the record.
      }
    }
  }

  /** Model and effort are process flags. A change restarts the CLI; this process cannot apply one. */
  async setModel(model: string): Promise<void> {
    throw new Error(`Copilot takes a model only as a launch flag (${model}). Change it in the session controls to restart.`);
  }

  async setEffort(level: EffortLevel | null): Promise<EffortLevel | null | undefined> {
    throw new Error(`Copilot takes an effort only as a launch flag (${level ?? 'default'}). Change it in the session controls to restart.`);
  }

  /**
   * One session/prompt for the batch. A refused slash command, or an image that cannot be read, throws before the request.
   * Returns the echoed user items; undefined = the input is closed.
   */
  prompt(tx: TranscriptState, parts: PromptPart[], o: { segmentIndex: number; now: number }): ChatItem[] | undefined {
    const proc = this.proc;
    if (!proc || !this.opened || this.exited || this.stopRequested) return undefined;
    if (this.turn) throw new Error('A Copilot turn is already running');
    if (parts.length === 0) throw new Error('Nothing to send');
    for (const p of parts) {
      const refused = copilotSlashRefusal(p.text);
      if (refused) throw new Error(refused);
    }
    const blocks = parts.flatMap((p) => grokPromptBlocks(p.text, this.o.copilotCwd));
    for (const p of parts) this.recordUser(p.text);
    const t: TurnState = { promptIds: parts.map((p) => p.uuid), prompted: true, answered: false, cancelSent: false, cancelledByUser: false };
    this.turn = t;
    const echoed = echoAcpPrompt(tx as AcpTranscriptState, parts, { segmentIndex: o.segmentIndex, now: o.now });
    proc.request('session/prompt', { sessionId: this.sid, prompt: blocks }, Number.POSITIVE_INFINITY)
      .then((result) => this.finishTurn(t, result, undefined), (e: unknown) => this.finishTurn(t, undefined, e))
      .catch((e: unknown) => console.error('[CopilotDriver] a turn end failed', e));
    return echoed;
  }

  /** The user's text, so a reload through itemsFromAcpLines shows it. The live echo is echoAcpPrompt, not this line. */
  private recordUser(text: string): void {
    this.log?.append({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: this.sid, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } },
    });
  }

  interrupt(): void {
    const proc = this.proc;
    if (!proc || proc.exited) return;
    const t = this.turn;
    if (t) t.cancelledByUser = true;
    if (!t?.cancelSent) {
      if (t) t.cancelSent = true;
      proc.notify('session/cancel', { sessionId: this.sid });
    }
    this.cancelAsks(() => true);
  }

  private cancelAsks(which: (a: Ask) => boolean): void {
    for (const [requestId, ask] of [...this.asks]) {
      if (!which(ask)) continue;
      this.asks.delete(requestId);
      this.proc?.respond(ask.rawId, { outcome: { outcome: 'cancelled' } });
      this.emit({ type: 'ask_withdrawn', requestId });
    }
  }

  private turnEnded(): Promise<void> {
    if (!this.turn) return Promise.resolve();
    return new Promise((resolve) => this.turnWaiters.push(resolve));
  }

  private resolveTurnWaiters(): void {
    for (const w of this.turnWaiters.splice(0)) w();
  }

  private async finishTurn(t: TurnState, result: unknown, err: unknown): Promise<void> {
    if (this.turn !== t) return;
    if (err instanceof AcpRequestError && err.kind === 'exit') return;
    this.turn = undefined;
    let stopReason: TurnEnd['stopReason'] = 'end_turn';
    let errorText: string | undefined;
    if (err !== undefined) {
      stopReason = 'error';
      const e = err instanceof AcpRequestError ? err : undefined;
      const data = typeof e?.data === 'string' ? e.data : undefined;
      errorText = e ? (data && !e.message.includes(data) ? `${e.message}: ${data}` : e.message) : describe(err);
      if (e && copilotAuthError(e)) this.authFailedOnce(`${COPILOT_SIGNED_OUT_TEXT} (${errorText})`);
    } else {
      const raw = (isObject(result) ? str(result.stopReason) : undefined) ?? t.completed?.stopReason ?? 'end_turn';
      stopReason = (STOP_REASONS.has(raw) ? raw : 'end_turn') as TurnEnd['stopReason'];
    }
    this.cancelAsks((a) => !a.foreign);
    const end: TurnEnd = {
      promptIds: t.promptIds, stopReason, isError: stopReason !== 'end_turn' && stopReason !== 'cancelled', answered: t.answered,
    };
    const category = t.completed?.cancellationCategory;
    if (category === 'PermissionRejected') end.cancelledBy = 'permission_rejected';
    else if (stopReason === 'cancelled' || t.cancelledByUser) end.cancelledBy = 'user';
    if (errorText !== undefined) end.errorText = errorText;
    this.emit({ type: 'turn_ended', end });
    this.resolveTurnWaiters();
  }

  private onAgentRequest(method: string, id: JsonRpcId, params: unknown): 'handled' | 'unhandled' {
    if (method !== 'session/request_permission') return 'unhandled';
    this.raiseAsk(id, params);
    return 'handled';
  }

  private raiseAsk(rawId: JsonRpcId, params: unknown): void {
    const proc = this.proc;
    if (!proc) return;
    if (this.stopRequested) {
      proc.respond(rawId, { outcome: { outcome: 'cancelled' } });
      return;
    }
    const toolCall = isObject(params) && isObject(params.toolCall) ? params.toolCall : {};
    const toolCallId = str(toolCall.toolCallId) ?? '';
    const options = permissionOptionsOf(params);
    const sid = sessionIdOf(params);
    const foreign = sid !== undefined && sid !== this.sid;
    const { name, input } = genericAcpTool(this.callFor(toolCall));
    const requestId = `acp-${this.seq}-${++this.askSeq}`;
    const suggestions: AcpOptionSuggestion[] = options.filter(isSessionOption)
      .map((opt) => ({ type: ACP_OPTION_SUGGESTION, optionId: opt.optionId, name: opt.name, destination: 'session' }));
    const request: PermissionRequest = { requestId, toolName: name, input, toolUseId: toolCallId };
    const title = str(toolCall.title);
    if (title) request.title = title;
    if (suggestions.length > 0) request.suggestions = suggestions;
    if (foreign) request.fromSubagent = true;
    this.asks.set(requestId, { rawId, options, toolCallId, foreign });
    this.emit({ type: 'ask', request, fromAgent: foreign });
  }

  private callFor(toolCall: Record<string, unknown>): AcpToolCall {
    const toolCallId = str(toolCall.toolCallId) ?? '';
    const known = (this.o.transcript() as AcpTranscriptState).acp?.calls.get(toolCallId);
    const call: AcpToolCall = { ...(known ?? { toolCallId }) };
    if (str(toolCall.title)) call.title = toolCall.title as string;
    if (!call.firstTitle && call.title) call.firstTitle = call.title;
    if (str(toolCall.kind)) call.kind = toolCall.kind as string;
    if (Array.isArray(toolCall.content)) call.content = toolCall.content;
    if (Array.isArray(toolCall.locations)) call.locations = toolCall.locations;
    if (isObject(toolCall.rawInput)) call.rawInput = { ...(call.rawInput ?? {}), ...toolCall.rawInput };
    return call;
  }

  /**
   * Answers a card. `allow_once` / `reject_once` pick the option of that kind. `{optionId}` is a once option or a
   * session-scoped always-option. A lasting allow_always is refused here, so it is never written into the home.
   */
  answer(requestId: string, choice: { kind: 'allow_once' | 'reject_once' } | { optionId: string }): void {
    const ask = this.asks.get(requestId);
    if (!ask) throw new Error('Copilot is not waiting on this permission request');
    const option = 'kind' in choice
      ? ask.options.find((o) => o.kind === choice.kind)
      : ask.options.find((o) => o.optionId === choice.optionId && (o.kind === 'allow_once' || o.kind === 'reject_once' || isSessionOption(o)));
    if (!option) throw new Error(`This Copilot request offers no ${'kind' in choice ? choice.kind.replace('_', ' ') : `"${choice.optionId}"`} answer`);
    this.asks.delete(requestId);
    if (!this.proc?.respond(ask.rawId, { outcome: { outcome: 'selected', optionId: option.optionId } })) {
      this.emit({ type: 'ask_withdrawn', requestId });
      throw new Error('Copilot is no longer waiting on this permission request');
    }
  }

  private onNotification(method: string, params: unknown): void {
    if (method === 'session/update') this.onUpdate(method, params);
  }

  private onUpdate(method: string, params: unknown): void {
    const sid = sessionIdOf(params);
    if (sid !== undefined && sid !== this.sid) return;
    if (this.loading || isReplay(params)) return;
    const update = updateOf(params);
    if (!update) return;
    const kind = update.sessionUpdate;
    if (kind === 'user_message_chunk') return;
    this.log?.append({ jsonrpc: '2.0', method, params });
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk' || kind === 'tool_call' || kind === 'tool_call_update') {
      this.agentSpoke(kind);
    } else if (kind === 'available_commands_update') {
      const commands = commandsFrom(update.availableCommands);
      if (commands) this.emit({ type: 'commands', commands });
    }
    const tx = this.o.transcript() as AcpTranscriptState;
    const r = applyAcpUpdate(tx, { method, params }, {
      segmentIndex: this.o.segmentIndex(), sessionId: this.sid, now: this.now(), normaliseTool: genericAcpTool, agentName: 'Copilot',
    });
    if (r.changed.length > 0 || r.removed.length > 0) {
      const urgent = r.changed.some((i) => !('streaming' in i && i.streaming)) || r.changed.length === 0;
      this.emit({ type: 'items', changed: r.changed, ...(r.removed.length ? { removed: r.removed } : {}), urgent });
    }
    if (r.title) {
      this.emit({ type: 'title', title: r.title });
      this.writeTitle(r.title);
    }
    if (r.contextTokens !== undefined) this.emit({ type: 'context', tokens: r.contextTokens });
    if (r.turn) this.onTurnCompleted(r.turn);
  }

  private writeTitle(title: string): void {
    if (!this.updatesPath) return;
    const file = path.join(path.dirname(this.updatesPath), COPILOT_SUMMARY_FILE);
    void fsp.writeFile(file, JSON.stringify({ generated_title: title }), 'utf8').catch((e: unknown) => {
      console.error('[CopilotDriver] could not write the summary', e);
    });
  }

  private agentSpoke(kind: string): void {
    if (!this.turn) {
      if (!this.opened || kind === 'tool_call_update') return;
      this.turn = { promptIds: [], prompted: false, answered: false, cancelSent: false, cancelledByUser: false };
      this.emit({ type: 'turn_started' });
    }
    const t = this.turn;
    if (!t.answered && kind !== 'tool_call_update') {
      t.answered = true;
      this.emit({ type: 'answered' });
    }
  }

  private onTurnCompleted(turn: AcpTurn): void {
    if (turn.costUsd !== undefined && Number.isFinite(turn.costUsd)) {
      this.costUsd += turn.costUsd;
      this.emit({ type: 'cost', totalUsd: this.costUsd });
    }
    const t = this.turn;
    if (!t) return;
    t.completed = turn;
    if (!t.prompted) {
      void this.finishTurn(t, { stopReason: turn.stopReason }, undefined)
        .catch((e: unknown) => console.error('[CopilotDriver] a turn end failed', e));
    }
  }

  /**
   * session/cancel (a turn running) and up to `cancelWaitMs` for its end, session/close (≤ 1 s, errors ignored), EOF,
   * then the grace. Once only.
   */
  stop(o: { cancelWaitMs: number; graceMs: number }): Promise<void> {
    this.stopPromise ??= this.stopNow(o);
    return this.stopPromise;
  }

  private async stopNow(o: { cancelWaitMs: number; graceMs: number }): Promise<void> {
    this.stopRequested = true;
    const proc = this.proc;
    if (!proc) {
      this.dead = true;
      return;
    }
    if (proc.exited) return;
    const started = Date.now();
    const budget = Math.max(COPILOT_CLOSE_TIMEOUT_MS, o.cancelWaitMs + COPILOT_CLOSE_TIMEOUT_MS / 2);
    let unanswered = false;
    if (this.turn || this.asks.size > 0) {
      const ended = this.turnEnded();
      this.interrupt();
      if (o.cancelWaitMs > 0 && this.turn) {
        let timer: NodeJS.Timeout | undefined;
        const timedOut = await Promise.race([
          ended.then(() => false),
          new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), o.cancelWaitMs); }),
        ]);
        if (timer) clearTimeout(timer);
        unanswered = timedOut;
      }
    }
    const left = budget - (Date.now() - started);
    if (this.opened && !unanswered && left > 0 && !proc.exited) {
      await proc.request('session/close', { sessionId: this.sid }, Math.min(COPILOT_CLOSE_TIMEOUT_MS, left)).catch(() => undefined);
    }
    await proc.stop({ graceMs: Math.max(o.graceMs, this.exitGraceMs) });
  }

  private onProcessExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.dead = true;
    const midTurn = this.turn !== undefined;
    this.turn = undefined;
    this.asks.clear();
    this.resolveTurnWaiters();
    if (!this.opened) return;
    const exitedCleanly = this.stopRequested || (code === 0 && signal === null && !midTurn);
    const tail = stderrForUi(this.proc?.stderrTail() ?? '', 5, this.env);
    const crashText = `Copilot exited unexpectedly (${signal ?? `code ${code}`})${tail ? `\n${tail}` : ''}`;
    try {
      this.o.onExit?.({ code, signal, exitedCleanly, crashText });
    } catch (e) {
      console.error('[CopilotDriver] onExit threw', e);
    }
  }

  private authFailedOnce(text: string): void {
    if (this.authReported) return;
    this.authReported = true;
    this.emit({ type: 'auth_failed', text });
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private emit(e: AgentEvent): void {
    try {
      this.o.onEvent(e);
    } catch (err) {
      console.error(`[CopilotDriver] a ${e.type} listener threw`, err);
    }
  }
}
