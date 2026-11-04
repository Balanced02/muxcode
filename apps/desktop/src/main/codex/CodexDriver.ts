// The Codex engine of one session: `codex app-server` over stdio (TF §13), behind the AgentDriver seam. Not ACP: `thread/*` and `turn/*`, with
// item frames translated into ACP updates (@shared/codex/wire), so the reducer, `updates.jsonl` and history are Grok's and Copilot's.
//
// The home is the account's CODEX_HOME. A signed-out home opens a thread and only fails on the first turn (TF 13.5), so `account/read` is
// checked first and a signed-out home never gets a thread. A resume another client holds is refused by Codex itself (TF 13.7), and the
// owner is told so: the ChatGPT app can be live on the default home. Ask is `untrusted` + `workspace-write`, Bypass `never` +
// `danger-full-access`, both fixed when the thread opens (TF 13.9), so Ask ↔ Bypass restarts. Model and effort ride on the next turn,
// no restart (TF 13.8). A card offers once, and session scope when Codex lists it; a lasting execpolicy amendment is never selected.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { ChatItem } from '@shared/chat';
import type { JsonRpcId } from '@shared/acp/types';
import {
  codexContext, codexFailureKind, codexCommandText, codexFrameToUpdates, codexLimitBlock, codexModels, codexPlan, codexStopReason, codexThreadName, codexWindows,
} from '@shared/codex/wire';
import { imageMentions } from '@shared/mentions';
import type { AccountModel, EffortLevel, PermissionMode, PermissionRequest, UsageWindow } from '@shared/models';
import { ACP_OPTION_SUGGESTION, type AcpOptionSuggestion } from '@shared/permissions';
import { CODEX_THREAD_BUSY, codexMessageRefusal, effectiveModeFor } from '@shared/providers';
import { applyAcpUpdate, echoAcpPrompt, genericAcpTool, type AcpTranscriptState, type AcpTurn } from '@shared/transcript/acp';
import type { TranscriptState } from '@shared/transcript/reducer';
import { AcpRequestError, ACP_EXIT_GRACE_MS, type AcpProcess } from '../acp/AcpProcess';
import type { AgentEvent, AgentExit, CodexDriverApi, PromptPart, TurnEnd } from '../agent/types';
import type { CliRegistrar } from '../claude/ClaudeProcess';
import { redactForUi, stderrForUi } from '../claude/stderrForUi';
import { buildChildEnv } from '../env/childEnv';
import type { HomeMutex } from '../grok/homeMutex';
import { grokPromptBlocks } from '../grok/promptImages';
import { codexHomeKey, codexHomeMutex } from './homeMutex';
import { CODEX_SUMMARY_FILE, codexHomeDir, codexSessionDir, codexUpdatesPath } from './paths';
import { codexHandshake, spawnCodex } from './rpc';

export const CODEX_OPEN_TIMEOUT_MS = 60_000;
export const CODEX_READ_TIMEOUT_MS = 15_000;
/** Short: a failed turn waits on this read before it ends. */
export const CODEX_LIMITS_TIMEOUT_MS = 5_000;
export const CODEX_FAILED_START_KILL_MS = 1_000;
export const CODEX_SIGNED_OUT_TEXT = 'Codex says this account is signed out';
export const CODEX_RESUME_UNAVAILABLE = 'Codex could not resume this session';
/** The option id of "for this session". Offered only as Codex offers it; nothing lasting is (TF 13.9). */
export const CODEX_SESSION_OPTION = 'acceptForSession';

export type CodexStartFailure = 'signed_out' | 'busy' | 'resume' | 'path_moved' | 'spawn' | 'stopped' | 'failed';

export class CodexStartError extends Error {
  constructor(readonly kind: CodexStartFailure, message: string) {
    super(message);
    this.name = 'CodexStartError';
  }
}

export interface CodexDriverOptions {
  binary: string;
  /** The account's CODEX_HOME, byte for byte; null = unset (`<home>/.codex`). */
  configDir: string | null;
  home: string;
  baseEnv: Record<string, string | undefined>;
  accountId: string;
  /** 'new': thread/start, the server picks the id. 'resume': thread/resume with `sessionId`. */
  mode: 'new' | 'resume';
  /** Resume: the thread id, stored as the segment's claudeSessionId. */
  sessionId?: string;
  /** The exact cwd string. Never a realpath. */
  codexCwd: string;
  /** `<userData>/codex-sessions`: where the session's updates.jsonl is kept. Never inside the Codex home. */
  sessionsRoot: string;
  permissionMode: PermissionMode;
  /** Settings › allowBypassPermissions. Bypass applies only when this is on. */
  allowBypass: boolean;
  /** Absent = the home's default. */
  model?: string;
  effort?: EffortLevel | null;
  transcript: () => TranscriptState;
  segmentIndex: () => number;
  onEvent: (e: AgentEvent) => void;
  onExit?: (e: AgentExit) => void;
  registry?: CliRegistrar;
  mutex?: HomeMutex;
  now?: () => number;
}

/** Bypass, and only with the Settings opt-in. */
export function codexYoloFor(mode: PermissionMode, allowBypass: boolean): boolean {
  return allowBypass && effectiveModeFor('codex', mode) === 'bypassPermissions';
}

/** What a thread opens with (TF 13.9). */
export function codexThreadPolicy(yolo: boolean): { approvalPolicy: 'untrusted' | 'never'; sandbox: 'workspace-write' | 'danger-full-access' } {
  return yolo ? { approvalPolicy: 'never', sandbox: 'danger-full-access' } : { approvalPolicy: 'untrusted', sandbox: 'workspace-write' };
}

/** `turn/start`'s `input` for one part: its text, then each image @mention as a `localImage` path (TF 13.10). */
export function codexTurnInput(text: string, cwd: string): unknown[] {
  return [
    { type: 'text', text, text_elements: [] },
    ...imageMentions(text).map((m) => ({ type: 'localImage', path: path.isAbsolute(m) ? m : path.resolve(cwd, m) })),
  ];
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

interface TurnState {
  promptIds: string[];
  answered: boolean;
  turnId?: string;
  cancelRequested: boolean;
  completed?: AcpTurn;
}

interface Ask { rawId: JsonRpcId; session: boolean }

/** Appends one JSON line at a time, in order. A write failure is logged and does not reject the turn. */
class UpdateLog {
  private chain: Promise<void> = Promise.resolve();
  constructor(private readonly file: string) {}
  append(value: unknown): void {
    const line = `${JSON.stringify(value)}\n`;
    this.chain = this.chain.then(() => fsp.appendFile(this.file, line, 'utf8')).catch((e: unknown) => {
      console.error('[CodexDriver] could not append the transcript', e);
    });
  }
}

let driverSeq = 0;

export class CodexDriver implements CodexDriverApi {
  readonly provider = 'codex' as const;
  readonly exitGraceMs = ACP_EXIT_GRACE_MS;
  readonly launched: { yolo: boolean; auto: boolean };

  private readonly o: CodexDriverOptions;
  private readonly seq = ++driverSeq;
  private readonly codexHome: string;
  private proc?: AcpProcess;
  private env: Record<string, string> = {};
  private sid: string;
  private model?: string;
  private effort: EffortLevel | null;
  private updatesPath?: string;
  private log?: UpdateLog;
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private opened = false;
  private dead = false;
  private stopRequested = false;
  private authReported = false;
  private turn?: TurnState;
  private readonly turnWaiters: (() => void)[] = [];
  private readonly asks = new Map<string, Ask>();
  private askSeq = 0;
  private catalog: AccountModel[] = [];
  private windows: UsageWindow[] = [];

  constructor(o: CodexDriverOptions) {
    this.o = o;
    this.sid = o.sessionId ?? '';
    const model = typeof o.model === 'string' ? o.model.trim() : '';
    if (model) this.model = model;
    this.effort = o.effort ?? null;
    this.launched = { yolo: codexYoloFor(o.permissionMode, o.allowBypass), auto: false };
    this.codexHome = codexHomeDir(o.configDir, o.home);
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

  /** The session's `updates.jsonl` once the thread id is known. */
  get transcriptPath(): string | undefined {
    return this.updatesPath;
  }

  stderrTail(): string {
    return this.proc?.stderrTail() ?? '';
  }

  models(): AccountModel[] {
    return this.catalog.map((m) => ({ ...m, ...(m.supportedEffortLevels ? { supportedEffortLevels: [...m.supportedEffortLevels] } : {}) }));
  }

  /** Resolves once the thread is open; rejects with CodexStartError. Once only. */
  start(): Promise<void> {
    this.startPromise ??= (this.o.mutex ?? codexHomeMutex).withHome(codexHomeKey(this.o.configDir), () => this.open());
    return this.startPromise;
  }

  private async open(): Promise<void> {
    try {
      await this.openThread();
      if (this.dead || this.proc?.exited) {
        const tail = this.proc ? stderrForUi(this.proc.stderrTail(), 3, this.env) : '';
        throw new CodexStartError('failed', `Codex exited while the session opened${tail ? `\n${tail}` : ''}`);
      }
      this.opened = true;
    } catch (e) {
      this.dead = true;
      const proc = this.proc;
      if (proc && !proc.exited) {
        proc.closeInput();
        await proc.waitForExit(CODEX_FAILED_START_KILL_MS);
      }
      if (e instanceof CodexStartError) throw e;
      if (this.stopRequested) throw new CodexStartError('stopped', 'The Codex session was stopped while it started');
      if (proc?.spawnError) throw new CodexStartError('spawn', `Could not start codex: ${proc.spawnError.message}`);
      const why = redactForUi(describe(e), this.env);
      const tail = proc ? stderrForUi(proc.stderrTail(), 3, this.env) : '';
      throw new CodexStartError('failed', `Codex could not start: ${why}${tail && !why.includes(tail) ? `\n${tail}` : ''}`);
    }
  }

  private checkStop(): void {
    if (this.stopRequested) throw new CodexStartError('stopped', 'The Codex session was stopped while it started');
  }

  private async openThread(): Promise<void> {
    const o = this.o;
    this.checkStop();
    try {
      if (!(await fsp.stat(o.codexCwd)).isDirectory()) throw new Error('not a folder');
    } catch {
      throw new CodexStartError('path_moved', `The folder this Codex session runs in moved or was renamed (${o.codexCwd}).`);
    }
    if (o.mode === 'resume' && !this.sid) throw new CodexStartError('resume', CODEX_RESUME_UNAVAILABLE);
    this.env = buildChildEnv(o.baseEnv, { configDir: o.configDir, provider: 'codex' }, { home: o.home });
    this.checkStop();

    const proc = spawnCodex({
      binary: o.binary, cwd: o.codexCwd, env: this.env, registry: o.registry,
      onNotification: (method, params) => this.onNotification(method, params),
      onRequest: (method, id, params) => this.onAgentRequest(method, id, params),
      onExit: (code, signal) => this.onProcessExit(code, signal),
    });
    this.proc = proc;
    if (proc.spawnError) throw new CodexStartError('spawn', `Could not start codex: ${proc.spawnError.message}`);
    await codexHandshake(proc);
    this.checkStop();

    // TF 13.5: the thread would open anyway and the first turn die on a 401.
    const account = await proc.request<Record<string, unknown>>('account/read', { refreshToken: false }, CODEX_READ_TIMEOUT_MS);
    if (!isObject(account) || !isObject(account.account)) {
      this.authFailedOnce(CODEX_SIGNED_OUT_TEXT);
      throw new CodexStartError('signed_out', CODEX_SIGNED_OUT_TEXT);
    }
    this.catalog = codexModels(await proc.request('model/list', {}, CODEX_READ_TIMEOUT_MS).catch(() => undefined));
    this.checkStop();

    const open = { cwd: o.codexCwd, ...codexThreadPolicy(this.launched.yolo), ...(this.model ? { model: this.model } : {}) };
    let result: unknown;
    try {
      result = o.mode === 'new'
        ? await proc.request('thread/start', open, CODEX_OPEN_TIMEOUT_MS)
        : await proc.request('thread/resume', { threadId: this.sid, ...open }, CODEX_OPEN_TIMEOUT_MS);
    } catch (e) {
      if (e instanceof AcpRequestError && e.kind === 'error' && /active writer/i.test(e.message)) throw new CodexStartError('busy', CODEX_THREAD_BUSY);
      if (o.mode === 'resume' && e instanceof AcpRequestError && e.kind === 'error') throw new CodexStartError('resume', `${CODEX_RESUME_UNAVAILABLE}: ${e.message}`);
      throw e;
    }
    const thread = isObject(result) && isObject(result.thread) ? result.thread : {};
    if (o.mode === 'new') {
      const id = str(thread.id);
      if (!id) throw new CodexStartError('failed', 'Codex thread/start did not return a thread id');
      this.sid = id;
    }
    await fsp.mkdir(codexSessionDir(o.sessionsRoot, this.codexHome, o.codexCwd, this.sid), { recursive: true });
    this.updatesPath = codexUpdatesPath(o.sessionsRoot, this.codexHome, o.codexCwd, this.sid);
    this.log = new UpdateLog(this.updatesPath);
    this.emit({ type: 'session_id', sessionId: this.sid, transcriptPath: this.updatesPath });
    const model = str(thread.model);
    if (model) this.emit({ type: 'model', model });
    if (this.effort) this.emit({ type: 'effort_applied', effort: this.effort });
    this.checkStop();
    void this.readLimits();
  }

  /** The account's windows beside a session start. Best effort: no reading never stops a session. */
  private async readLimits(): Promise<void> {
    const r = await this.proc?.request<Record<string, unknown>>('account/rateLimits/read', {}, CODEX_LIMITS_TIMEOUT_MS).catch(() => undefined);
    if (isObject(r)) this.onLimits(r.rateLimits);
  }

  private onLimits(snapshot: unknown): void {
    const windows = codexWindows(snapshot);
    if (windows.length === 0) return;
    this.windows = [...this.windows.filter((w) => !windows.some((n) => n.key === w.key)), ...windows];
    const plan = codexPlan(snapshot);
    this.emit({ type: 'usage', windows, ...(plan ? { subscriptionType: plan } : {}) });
  }

  /** Applies on the next turn (TF 13.8). */
  async setModel(model: string): Promise<void> {
    this.model = model;
    this.emit({ type: 'model', model });
  }

  /** Applies on the next turn. Null leaves the thread on what it last ran: Codex has no "back to default" (TF 13.8). */
  async setEffort(level: EffortLevel | null): Promise<EffortLevel | null | undefined> {
    this.effort = level;
    return level;
  }

  /**
   * One `turn/start` for the batch. A refused command, or an image that cannot be read, throws before the request. Returns the echoed user
   * items; undefined = the input is closed.
   */
  prompt(tx: TranscriptState, parts: PromptPart[], o: { segmentIndex: number; now: number }): ChatItem[] | undefined {
    const proc = this.proc;
    if (!proc || !this.opened || this.exited || this.stopRequested) return undefined;
    if (this.turn) throw new Error('A Codex turn is already running');
    if (parts.length === 0) throw new Error('Nothing to send');
    for (const p of parts) {
      const refused = codexMessageRefusal(p.text);
      if (refused) throw new Error(refused);
      grokPromptBlocks(p.text, this.o.codexCwd);   // the same readable-image check as every driver; Codex itself reads the path
    }
    const input = parts.flatMap((p) => codexTurnInput(p.text, this.o.codexCwd));
    for (const p of parts) this.record({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: p.text } });
    const t: TurnState = { promptIds: parts.map((p) => p.uuid), answered: false, cancelRequested: false };
    this.turn = t;
    const echoed = echoAcpPrompt(tx as AcpTranscriptState, parts, { segmentIndex: o.segmentIndex, now: o.now });
    const params = { threadId: this.sid, input, ...(this.model ? { model: this.model } : {}), ...(this.effort ? { effort: this.effort } : {}) };
    proc.request<Record<string, unknown>>('turn/start', params, CODEX_OPEN_TIMEOUT_MS).then((r) => {
      t.turnId = isObject(r) && isObject(r.turn) ? str(r.turn.id) : undefined;
      if (t.cancelRequested) this.sendInterrupt(t);
    }, (e: unknown) => {
      if (e instanceof AcpRequestError && e.kind === 'exit') return;
      this.finishTurn(t, 'error', describe(e));
    });
    return echoed;
  }

  private record(update: Record<string, unknown>): void {
    this.log?.append({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: this.sid, update } });
  }

  private sendInterrupt(t: TurnState): void {
    if (t.turnId) void this.proc?.request('turn/interrupt', { threadId: this.sid, turnId: t.turnId }, CODEX_READ_TIMEOUT_MS).catch(() => undefined);
  }

  interrupt(): void {
    const t = this.turn;
    if (t && !t.cancelRequested) {
      t.cancelRequested = true;
      this.sendInterrupt(t);
    }
    for (const [requestId, ask] of [...this.asks]) {
      this.asks.delete(requestId);
      this.proc?.respond(ask.rawId, { decision: 'cancel' });
      this.emit({ type: 'ask_withdrawn', requestId });
    }
  }

  private turnEnded(): Promise<void> {
    if (!this.turn) return Promise.resolve();
    return new Promise((resolve) => this.turnWaiters.push(resolve));
  }

  private finishTurn(t: TurnState, stopReason: TurnEnd['stopReason'], errorText?: string, extra: Partial<TurnEnd> = {}): void {
    if (this.turn !== t) return;
    this.turn = undefined;
    const end: TurnEnd = {
      promptIds: t.promptIds, stopReason, isError: stopReason !== 'end_turn' && stopReason !== 'cancelled', answered: t.answered, ...extra,
    };
    if (stopReason === 'cancelled' || t.cancelRequested) end.cancelledBy = 'user';
    if (errorText !== undefined) end.errorText = errorText;
    this.emit({ type: 'turn_ended', end });
    for (const w of this.turnWaiters.splice(0)) w();
  }

  private onAgentRequest(method: string, id: JsonRpcId, params: unknown): 'handled' | 'unhandled' {
    if (method !== 'item/commandExecution/requestApproval' && method !== 'item/fileChange/requestApproval') return 'unhandled';
    if (this.stopRequested) {
      this.proc?.respond(id, { decision: 'cancel' });
      return 'handled';
    }
    const p = isObject(params) ? params : {};
    const command = method === 'item/commandExecution/requestApproval';
    const text = command ? codexCommandText(p.command) : '';
    const requestId = `codex-${this.seq}-${++this.askSeq}`;
    const offered = Array.isArray(p.availableDecisions) ? p.availableDecisions : undefined;
    // An edit's request lists no decisions, and takes acceptForSession by its schema (TF 13.9).
    const session = offered ? offered.includes(CODEX_SESSION_OPTION) : !command;
    const suggestions: AcpOptionSuggestion[] = session
      ? [{ type: ACP_OPTION_SUGGESTION, optionId: CODEX_SESSION_OPTION, name: 'Allow for this session', destination: 'session' }] : [];
    const request: PermissionRequest = {
      requestId, toolName: command ? text || 'Command' : 'Edit files', input: command ? { command: text } : { reason: p.reason ?? null }, toolUseId: str(p.itemId) ?? '',
    };
    const title = command ? text : str(p.reason);
    if (title) request.title = title;
    if (suggestions.length > 0) request.suggestions = suggestions;
    this.asks.set(requestId, { rawId: id, session });
    this.emit({ type: 'ask', request, fromAgent: false });
    return 'handled';
  }

  /** Answers a card: once, declined, or for the session when Codex offered that. A lasting rule is refused here. */
  answer(requestId: string, choice: { kind: 'allow_once' | 'reject_once' } | { optionId: string }): void {
    const ask = this.asks.get(requestId);
    if (!ask) throw new Error('Codex is not waiting on this permission request');
    let decision: string;
    if ('kind' in choice) decision = choice.kind === 'allow_once' ? 'accept' : 'decline';
    else if (choice.optionId === CODEX_SESSION_OPTION && ask.session) decision = CODEX_SESSION_OPTION;
    else throw new Error(`This Codex request offers no "${choice.optionId}" answer`);
    this.asks.delete(requestId);
    if (!this.proc?.respond(ask.rawId, { decision })) {
      this.emit({ type: 'ask_withdrawn', requestId });
      throw new Error('Codex is no longer waiting on this permission request');
    }
  }

  private onNotification(method: string, params: unknown): void {
    const p = isObject(params) ? params : {};
    const thread = str(p.threadId);
    if (thread !== undefined && thread !== this.sid) return;
    switch (method) {
      case 'account/rateLimits/updated': this.onLimits(p.rateLimits); return;
      case 'thread/tokenUsage/updated': {
        const context = codexContext(params);
        if (context) this.emit({ type: 'context', ...context });
        return;
      }
      case 'thread/name/updated': {
        const title = codexThreadName(params);
        if (title) {
          this.emit({ type: 'title', title });
          this.writeTitle(title);
        }
        return;
      }
      case 'turn/started':
        if (!this.turn && this.opened) {
          this.turn = { promptIds: [], answered: false, cancelRequested: false };
          this.emit({ type: 'turn_started' });
        }
        break;
      default:
    }
    for (const update of codexFrameToUpdates(method, params)) this.apply(update);
    if (method === 'turn/completed') this.onTurnCompleted(p);
  }

  private apply(update: Record<string, unknown> & { sessionUpdate: string }): void {
    this.record(update);
    const kind = update.sessionUpdate;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk' || kind === 'tool_call') {
      const t = this.turn;
      if (t && !t.answered) {
        t.answered = true;
        this.emit({ type: 'answered' });
      }
    }
    const r = applyAcpUpdate(this.o.transcript() as AcpTranscriptState, { method: 'session/update', params: { sessionId: this.sid, update } }, {
      segmentIndex: this.o.segmentIndex(), sessionId: this.sid, now: this.now(), normaliseTool: genericAcpTool, agentName: 'Codex',
    });
    if (r.changed.length > 0 || r.removed.length > 0) {
      const urgent = r.changed.some((i) => !('streaming' in i && i.streaming)) || r.changed.length === 0;
      this.emit({ type: 'items', changed: r.changed, ...(r.removed.length ? { removed: r.removed } : {}), urgent });
    }
    if (r.turn && this.turn) this.turn.completed = r.turn;
  }

  private onTurnCompleted(p: Record<string, unknown>): void {
    const t = this.turn;
    if (!t) return;
    const turn = isObject(p.turn) ? p.turn : {};
    const stopReason = codexStopReason(turn.status);
    if (stopReason !== 'error') {
      this.finishTurn(t, stopReason);
      return;
    }
    const error = isObject(turn.error) ? turn.error : {};
    const text = redactForUi(str(error.message) ?? 'The Codex turn failed', this.env);
    const kind = codexFailureKind(error);
    if (kind === 'auth') this.authFailedOnce(`${CODEX_SIGNED_OUT_TEXT} (${text})`);
    if (kind === 'limit') {
      // A fresh read names the window and its reset; the one from the start may not have answered, or may be old.
      void this.readLimits().finally(() => this.finishTurn(t, 'error', text, { limit: codexLimitBlock(this.o.accountId, this.windows, text, this.now()) }));
      return;
    }
    this.finishTurn(t, 'error', text, kind === 'transient' ? { transient: true } : {});
  }

  private writeTitle(title: string): void {
    if (!this.updatesPath) return;
    void fsp.writeFile(path.join(path.dirname(this.updatesPath), CODEX_SUMMARY_FILE), JSON.stringify({ generated_title: title }), 'utf8').catch((e: unknown) => {
      console.error('[CodexDriver] could not write the summary', e);
    });
  }

  /** `turn/interrupt` (a turn running) and up to `cancelWaitMs` for its end, EOF, then the grace. Once only. */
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
    if (this.turn || this.asks.size > 0) {
      const ended = this.turnEnded();
      this.interrupt();
      if (o.cancelWaitMs > 0 && this.turn) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([ended, new Promise<void>((resolve) => { timer = setTimeout(resolve, o.cancelWaitMs); })]);
        if (timer) clearTimeout(timer);
      }
    }
    await proc.stop({ graceMs: Math.max(o.graceMs, this.exitGraceMs) });
  }

  private onProcessExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.dead = true;
    const midTurn = this.turn !== undefined;
    this.turn = undefined;
    this.asks.clear();
    for (const w of this.turnWaiters.splice(0)) w();
    if (!this.opened) return;
    const exitedCleanly = this.stopRequested || (code === 0 && signal === null && !midTurn);
    const tail = stderrForUi(this.proc?.stderrTail() ?? '', 5, this.env);
    const crashText = `Codex exited unexpectedly (${signal ?? `code ${code}`})${tail ? `\n${tail}` : ''}`;
    try {
      this.o.onExit?.({ code, signal, exitedCleanly, crashText });
    } catch (e) {
      console.error('[CodexDriver] onExit threw', e);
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
      console.error(`[CodexDriver] a ${e.type} listener threw`, err);
    }
  }
}
