// ACP session updates -> ChatItem[] (docs/ARCHITECTURE.md §3 "ACP to ChatItem"; grok design D5). Pure and deterministic: no node imports,
// no clock (a live frame without a time of its own takes `ctx.now`, a persisted line its `timestamp`). One reducer for an ACP agent's live
// `session/update` frames and for its persisted stream (Grok's `updates.jsonl`, TF 10.4), so a session reads the same live and reloaded.
// Decoding is lenient: unknown methods, kinds and fields are ignored, and malformed values never throw.
//
// The items are the ChatItem union Claude's reducer produces (§3), so the transcript, tasks.ts, mission.ts, the handoff package and the
// phone need nothing new. What a tool call looks like is the provider's: `ctx.normaliseTool` maps a call to Claude's canonical tool name,
// input and result (Grok's is @shared/grok/tools), so a Grok write is drawn by the same Write card as Claude's. A merging TodoWrite
// (`merge: true`, only the todos it changes) is folded here into the whole list, as Claude's TodoWrite always carries (wholeTodos).
//
// Ids (stable, so re-applying a frame updates the item it made):
//   user          `acp:<sid>:u<promptIndex>` for a prompt's first block, `…u<promptIndex>.<k>` for block k (user_message_chunk is replay- and
//                 file-only; live, the client's own prompt is echoed with its queue ids by echoAcpPrompt, TF 10.5)
//   text, thought `acp:<sid>:t:<promptId>:<n>`, `acp:<sid>:th:<promptId>:<n>`: `n` counts the prompt's tool calls so far, so the text
//                 before and after a call are two items, live (many chunks) and persisted (one merged chunk, TF 10.12) alike
//   tool          `acp:tool:<toolCallId>`
//   turn          `acp:<sid>:r:<promptId>`, its note `…:stopped`

import type { ChatItem, ToolResultView } from '../chat';
import { CONTINUE_PROMPT, MAX_TOOL_RESULT_CHARS, capStructured, type TranscriptState } from './reducer';

type Obj = Record<string, unknown>;
type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;
type NoteItem = Extract<ChatItem, { kind: 'system_note' }>;

/**
 * The methods whose params carry a session update: ACP's `session/update`, and the two spellings of Grok's extension, live
 * `_x.ai/session_notification` and persisted (and replayed) `_x.ai/session/update` (TF 10.5). Every other method is ignored.
 */
export const ACP_UPDATE_METHODS: ReadonlySet<string> = new Set(['session/update', '_x.ai/session_notification', '_x.ai/session/update']);

/** Cost ticks per USD: `turn_completed.usage.costUsdTicks` counts 1e-10 USD (TF 10.12: 603 176 000 ticks for a $0.06 turn). */
export const ACP_TICKS_PER_USD = 1e10;

/** The note a turn a denied tool ended gets: rejecting a permission ends the whole turn on Grok (TF 10.5, grok design D26). */
export function acpDeniedNote(agentName = 'The agent'): string {
  return `${agentName} stopped this turn because a tool was denied.`;
}

/**
 * One tool call as its frames left it: the `tool_call`, then every `tool_call_update` merged in order. `rawInput` and `_meta` merge key by
 * key (an update adds `variant` to the model's input, a failed one adds `toolNotRun` beside `x.ai/tool`, TF 10.12); every other field is
 * replaced by the newest frame that has it.
 */
export interface AcpToolCall {
  toolCallId: string;
  /** The first frame's title. Grok's first `tool_call` names the tool by its own name (`write`); later frames say "Write `<path>`". */
  firstTitle?: string;
  title?: string;
  /** ACP's kind (`edit`, `execute`, `fetch`, `read`, …), not a provider's own. */
  kind?: string;
  /** `pending` | `in_progress` | `completed` | `failed` (absent until an update says). */
  status?: string;
  rawInput?: Obj;
  rawOutput?: unknown;
  content?: unknown[];
  locations?: unknown[];
  _meta?: Obj;
}

/**
 * What a provider makes of a call: the card's tool name and input, and its result. `notRun`: the call never ran because the client refused
 * it (`rejected`, shown `denied`) or cancelled it (`cancelled`, shown as an interrupted call).
 */
export interface AcpToolView { name: string; input: unknown; result?: ToolResultView; notRun?: 'rejected' | 'cancelled' }
export type AcpToolNormaliser = (call: AcpToolCall) => AcpToolView;

export interface AcpContext {
  segmentIndex: number;
  /** The session the items belong to (ids embed it). A frame naming another session (a subagent's, TF 10.9) is ignored. */
  sessionId?: string;
  /** Live: the time of a frame that carries none of its own. */
  now?: number;
  /** The provider's tool mapping (Grok: grokToolView); without one a call keeps its ACP title and raw input. */
  normaliseTool?: AcpToolNormaliser;
  /** A persisted stream (itemsFromAcpLines): nothing is `streaming`. */
  persisted?: boolean;
  /** Who the turn notes name ("Grok stopped this turn because a tool was denied."); default "The agent". */
  agentName?: string;
}

/** A finished turn, from `turn_completed` (TF 10.5, 10.12): what a driver needs beside the items. */
export interface AcpTurn {
  promptId?: string;
  /** As sent: `end_turn` | `cancelled` | `max_tokens` | `max_turn_requests` | `refusal`, or anything newer. */
  stopReason: string;
  /** `PermissionRejected` | `PermissionCancelled` | `MidTurnAbort` (TF 10.5, 10.12), when cancelled. */
  cancellationCategory?: string;
  durationMs?: number;
  /** This turn's cost (not the session's): `costUsdTicks` / ACP_TICKS_PER_USD. */
  costUsd?: number;
  /** The turn's totals: input includes cache reads (TF 10.12). */
  usage?: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; reasoningTokens?: number; totalTokens?: number };
}

export interface AcpApplied {
  changed: ChatItem[];
  /** Item ids the frame retracted: none on ACP today (kept for the session.items contract). */
  removed: string[];
  /** `session_info_update`'s title (live only: it is not persisted, TF 10.12). */
  title?: string;
  /** `turn_completed`. */
  turn?: AcpTurn;
  /** A live `response_completed`'s request size: input + cache reads + cache writes + output tokens of that one model call. */
  contextTokens?: number;
}

interface PromptCursor {
  /** Tool calls of the prompt so far: the text and thought item index. */
  n: number;
  /** Keys of the chunks applied (re-applying one is a no-op). Dropped with the cursor when the turn completes. */
  chunks: Set<string>;
}

/**
 * Reducer bookkeeping, kept on the state. Rebuilt from `items` when absent (a state SessionManager rebuilt on reload, §5.8): only the tool
 * map of this reducer's own items (`acp:tool:<toolCallId>`) can be recovered. Another provider's items, a Claude segment's call left
 * `running` among them, are never the cursor's: SessionManager ends a segment's open items itself.
 */
export interface AcpCursor {
  calls: Map<string, AcpToolCall>;           // the frames of each call still open; dropped when it completes, fails or is interrupted (the item keeps the result)
  ended: Set<string>;                         // toolCallIds whose call completed or failed: a later frame of theirs returns the item as it is
  adopted: Set<string>;                       // toolCallIds known only as items (a rebuilt state): their item's name and input stand until a tool_call frame
  tools: Map<string, string>;                 // toolCallId -> item id
  running: Set<string>;                       // ids of tool items still running
  prompts: Map<string, PromptCursor>;         // prompt key -> its cursor (until its turn completes)
  completed: Set<string>;                     // prompt keys whose turn_completed was applied: later chunks of theirs are re-applications
  users: Map<string, string>;                 // user chunk frame key -> item id
  blocks: Map<number, number>;                // promptIndex -> user blocks seen
  promptIndex: number;                        // newest prompt index (a line without one continues the numbering)
  inUser: boolean;                            // the previous frame was a user chunk (consecutive chunks are one prompt's blocks)
  prompt?: string;                            // the prompt a frame without a promptId belongs to
  open: Set<string>;                          // streaming item ids
  lastTs: number;
}

/** A transcript state the ACP reducer can run on: TranscriptState (§3) plus its cursor. */
export type AcpTranscriptState = TranscriptState & { acp?: AcpCursor };

/**
 * Applies one envelope: a live JSON-RPC notification `{method, params}` or a persisted line `{timestamp, method, params}`. Kinds:
 * `user_message_chunk` → a user item per block; `agent_message_chunk` / `agent_thought_chunk` → assistant_text / thinking, merged per prompt
 * and tool-call gap, `streaming` until the next tool call, `response_completed` or `turn_completed` (live only); `tool_call` /
 * `tool_call_update` → tool_use (pending / in_progress → running, completed → done, or error when the result is one; failed → error,
 * `denied` when the client rejected it, "Interrupted" when it cancelled it); `turn_completed` → turn_result (running tools become
 * "Interrupted", a cancelled turn adds a note); `session_info_update` → `title`; `response_completed` → `contextTokens`. Everything else
 * (commands, config, modes, plans, background tasks, deltas, interactions, …) is ignored. Re-applying a frame is a no-op apart from
 * returning its items again.
 */
export function applyAcpUpdate(s: AcpTranscriptState, env: unknown, ctx: AcpContext): AcpApplied {
  const out: AcpApplied = { changed: [], removed: [] };
  if (!isObj(env) || typeof env.method !== 'string' || !ACP_UPDATE_METHODS.has(env.method) || !isObj(env.params)) return out;
  const params = env.params;
  const frameSid = str(params.sessionId);
  if (ctx.sessionId !== undefined && frameSid !== undefined && frameSid !== ctx.sessionId) return out;
  const update = updateOf(params);
  if (!update) return out;
  const C = cursor(s);
  const meta = isObj(params._meta) ? params._meta : {};
  const own = update !== params && isObj(update._meta) ? update._meta : {};
  const r: Run = {
    s, C, ctx, tx: new Map(), sid: ctx.sessionId ?? frameSid ?? '', meta, own, ts: tsOf(env, meta, ctx, C),
    live: !ctx.persisted && meta.isReplay !== true,
  };
  const kind = update.sessionUpdate;
  switch (kind) {
    case 'user_message_chunk': onUserChunk(r, update); break;
    case 'agent_message_chunk': onChunk(r, update, 'assistant_text'); break;
    case 'agent_thought_chunk': onChunk(r, update, 'thinking'); break;
    case 'tool_call':
    case 'tool_call_update': onTool(r, update, kind === 'tool_call'); break;
    case 'response_completed': {
      closeOpen(r);
      out.contextTokens = requestTokens(update.usage);
      break;
    }
    case 'turn_completed': out.turn = onTurnCompleted(r, update); break;
    case 'session_info_update': {
      const title = str(update.title)?.trim();
      if (title) out.title = title;
      break;
    }
    default: break;
  }
  C.inUser = kind === 'user_message_chunk';
  out.changed = [...r.tx.values()];
  if (out.contextTokens === undefined) delete out.contextTokens;
  return out;
}

/**
 * The user items of a prompt MuxCode sends (one per part, the part's queue id as the item id, `ctx.now` as the time): ACP never echoes the
 * client's own prompt live (TF 10.5), so the driver draws it, as SessionManager draws Claude's host user frame. Returns the items.
 */
export function echoAcpPrompt(s: AcpTranscriptState, parts: readonly { uuid: string; text: string }[], ctx: { segmentIndex: number; now: number }): ChatItem[] {
  const C = cursor(s);
  const tx: Tx = new Map();
  for (const p of parts) {
    const existing = get(s, p.uuid);
    put(s, tx, {
      kind: 'user', id: p.uuid, text: p.text, ts: existing?.ts ?? ctx.now, segmentIndex: existing?.segmentIndex ?? ctx.segmentIndex,
      ...(p.text.trim() === CONTINUE_PROMPT ? { synthetic: true } : {}),
    });
  }
  if (parts[0]) C.prompt = `q:${parts[0].uuid}`;
  C.inUser = false;
  if (ctx.now > C.lastTs) C.lastTs = ctx.now;
  return [...tx.values()];
}

/**
 * A persisted stream's items (Grok's `updates.jsonl` lines, parsed, in file order): every line through applyAcpUpdate, then what the
 * file leaves open is closed — nothing streams, and a call still running when the file ends (the process died before it wrote an end,
 * TF 10.12) is "Interrupted".
 */
export function itemsFromAcpLines(lines: readonly unknown[], ctx: Omit<AcpContext, 'persisted' | 'now'>): ChatItem[] {
  const s: AcpTranscriptState = { items: [], index: new Map() };
  const c: AcpContext = { ...ctx, persisted: true };
  for (const line of lines) applyAcpUpdate(s, line, c);
  const r: Run = { s, C: cursor(s), ctx: c, tx: new Map(), sid: ctx.sessionId ?? '', meta: {}, own: {}, ts: 0, live: false };
  closeOpen(r);
  interruptRunning(r);
  return s.items;
}

/** The text of ACP content: a text block, `{type:'content', content:{type:'text', text}}` blocks joined by newlines, or a string. */
export function acpContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (isObj(content)) {
    if (content.type === 'text' && typeof content.text === 'string') return content.text;
    if (content.type === 'content') return acpContentText(content.content);
    return '';
  }
  if (!Array.isArray(content)) return '';
  return content.map(acpContentText).filter((t) => t !== '').join('\n');
}

/** A call with no provider mapping: its first title (or ACP title) and raw input, and the text of its content as the result. */
export function genericAcpTool(call: AcpToolCall): AcpToolView {
  const view: AcpToolView = { name: call.firstTitle ?? call.title ?? 'Tool', input: call.rawInput ?? {} };
  if (call.status === 'completed' || call.status === 'failed') view.result = { text: acpContentText(call.content), isError: call.status === 'failed' };
  return view;
}

// ---------------------------------------------------------------------------------------------------------------
// state helpers

type Tx = Map<string, ChatItem>;
interface Run {
  s: AcpTranscriptState;
  C: AcpCursor;
  ctx: AcpContext;
  tx: Tx;
  sid: string;
  /** The envelope's `_meta` (eventId, promptId, agentTimestampMs, isReplay, totalTokens, …; beside `update`, TF 10.12). */
  meta: Obj;
  /** The update's own `_meta` (a user chunk's promptIndex and modelId; a failed call's toolNotRun, TF 10.12). */
  own: Obj;
  ts: number;
  /** A live frame (not persisted, not replayed): its text streams. */
  live: boolean;
}

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
function nonEmpty(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** `params.update` (every frame TF 10.12 captured), else `params` itself when it is flat (never seen). */
function updateOf(params: Obj): (Obj & { sessionUpdate: string }) | undefined {
  if (isObj(params.update) && typeof params.update.sessionUpdate === 'string') return params.update as Obj & { sessionUpdate: string };
  if (typeof params.sessionUpdate === 'string') return params as Obj & { sessionUpdate: string };
  return undefined;
}

function newCursor(): AcpCursor {
  return {
    calls: new Map(), ended: new Set(), adopted: new Set(), tools: new Map(), running: new Set(), prompts: new Map(), completed: new Set(), users: new Map(),
    blocks: new Map(), promptIndex: -1, inUser: false, open: new Set(), lastTs: 0,
  };
}

/**
 * The state's cursor, rebuilt when absent from the tool map only: the reducer's own tool items, by their `acp:tool:` id. Nothing is put in
 * `running` or `open`, so a turn_completed never ends an item it did not make (a Claude call a crash left `running`, loaded with the
 * conversation, stays as its history reads).
 */
function cursor(s: AcpTranscriptState): AcpCursor {
  if (s.acp) return s.acp;
  const C = newCursor();
  if (s.index.size !== s.items.length) rebuildIndex(s);
  for (const item of s.items) {
    if (item.kind === 'tool_use' && item.id === `acp:tool:${item.toolUseId}`) {
      C.tools.set(item.toolUseId, item.id);
      C.adopted.add(item.toolUseId);
    }
    if (item.ts > C.lastTs) C.lastTs = item.ts;
  }
  s.acp = C;
  return C;
}

function rebuildIndex(s: TranscriptState): void {
  s.index.clear();
  s.items.forEach((item, i) => {
    if (!s.index.has(item.id)) s.index.set(item.id, i);
  });
}

/** Position of item `id`; a stale index is rebuilt instead of trusted, so an id is never appended twice. */
function locate(s: TranscriptState, id: string): number | undefined {
  let pos = s.index.get(id);
  if (pos !== undefined && s.items[pos]?.id === id) return pos;
  if (pos === undefined && s.index.size === s.items.length) return undefined;
  rebuildIndex(s);
  pos = s.index.get(id);
  return pos !== undefined && s.items[pos]?.id === id ? pos : undefined;
}

function get(s: TranscriptState, id: string): ChatItem | undefined {
  const pos = locate(s, id);
  return pos === undefined ? undefined : s.items[pos];
}

function put(s: TranscriptState, tx: Tx, item: ChatItem): void {
  const pos = locate(s, item.id);
  if (pos !== undefined) s.items[pos] = item;
  else {
    s.index.set(item.id, s.items.length);
    s.items.push(item);
  }
  tx.set(item.id, item);
}

/**
 * A frame's time, epoch ms: the agent's `_meta.agentTimestampMs`, else the persisted line's `timestamp` (epoch SECONDS in `updates.jsonl`,
 * TF 10.4; a value already in ms, or an ISO string, is read as such), else `ctx.now` (live), else the newest time seen.
 */
function tsOf(env: Obj, meta: Obj, ctx: AcpContext, C: AcpCursor): number {
  let ts = num(meta.agentTimestampMs);
  if (ts === undefined) {
    const t = env.timestamp;
    if (typeof t === 'number' && Number.isFinite(t) && t > 0) ts = t < 1e12 ? Math.round(t * 1000) : t;
    else if (typeof t === 'string' && t) {
      const ms = Date.parse(t);
      if (Number.isFinite(ms)) ts = ms;
    }
  }
  ts ??= ctx.now ?? C.lastTs;
  if (ts > C.lastTs) C.lastTs = ts;
  return ts;
}

/** A chunk's identity: its kind, `eventId` and agent time. Grok counts its eventIds per process (TF 10.12): the time keeps them apart. */
function chunkKey(kind: string, meta: Obj): string | undefined {
  const eventId = nonEmpty(meta.eventId);
  return eventId === undefined ? undefined : `${kind}|${eventId}|${num(meta.agentTimestampMs) ?? ''}`;
}

/** The prompt an agent frame belongs to: its `promptId` (TF 10.12: on thought, message and tool frames), else the current one. */
function promptOf(r: Run): string {
  const id = nonEmpty(r.meta.promptId);
  if (id !== undefined) {
    r.C.prompt = id;
    return id;
  }
  return r.C.prompt ?? 'p';
}

function promptCursor(C: AcpCursor, key: string): PromptCursor {
  let p = C.prompts.get(key);
  if (!p) C.prompts.set(key, (p = { n: 0, chunks: new Set() }));
  return p;
}

/** Ends the streaming of every open text and thought item (or only those of one prompt's ids). */
function closeOpen(r: Run, prefix?: string): void {
  for (const id of [...r.C.open]) {
    if (prefix !== undefined && !id.startsWith(prefix)) continue;
    r.C.open.delete(id);
    const item = get(r.s, id);
    if ((item?.kind === 'assistant_text' || item?.kind === 'thinking') && item.streaming) {
      const { streaming: _streaming, ...rest } = item;
      void _streaming;
      put(r.s, r.tx, rest);
    }
  }
}

/**
 * Every call still running becomes `error` "Interrupted", as SessionManager marks a call its process left behind (§5.8). Its frames go
 * too (dropCall): the item holds what it shows, and they may hold whole files (a diff's oldText and newText, a write's content).
 */
function interruptRunning(r: Run): void {
  for (const id of [...r.C.running]) {
    r.C.running.delete(id);
    const item = get(r.s, id);
    if (item?.kind === 'tool_use' && item.status === 'running') put(r.s, r.tx, { ...item, status: 'error', result: { text: 'Interrupted', isError: true } });
    if (item?.kind === 'tool_use') dropCall(r.C, item.toolUseId);
  }
}

/**
 * A call that will get no end of its own (an interrupted turn, a process gone): its merged frames are dropped and it is `adopted`, as a
 * rebuilt state's call is — a late update still lands, keeping the item's name and input, but nothing of its frames stays in memory.
 */
function dropCall(C: AcpCursor, toolCallId: string): void {
  if (!C.calls.delete(toolCallId)) return;
  if (!C.ended.has(toolCallId)) C.adopted.add(toolCallId);
}

/**
 * The process whose frames this state reduced is gone (SessionManager.processGone, beside its own finishOpenItems): the frames still held
 * for its calls, the chunk keys of prompts whose turn never completed and the streaming ids are dropped — nothing will apply them again
 * (a resume replays nothing, a load's replay is dropped, TF 10.12). The items stay as they are. A state without a cursor is left alone.
 */
export function releaseAcpCursor(s: AcpTranscriptState): void {
  const C = s.acp;
  if (!C) return;
  for (const toolCallId of [...C.calls.keys()]) dropCall(C, toolCallId);
  C.running.clear();
  C.prompts.clear();
  C.open.clear();
  delete C.prompt;
}

// ---------------------------------------------------------------------------------------------------------------
// kinds

/**
 * A prompt block (replay and file only, TF 10.5, 10.12): its prompt's index from the update's own `_meta.promptIndex` (else the envelope's,
 * else the next number for the first of consecutive chunks), one user item per block, as echoAcpPrompt draws one per queued message.
 */
function onUserChunk(r: Run, update: Obj): void {
  const { s, C } = r;
  closeOpen(r);
  const text = acpContentText(update.content);
  const key = chunkKey('user_message_chunk', r.meta);
  const known = key !== undefined ? C.users.get(key) : undefined;
  let id = known;
  let index: number | undefined;
  if (id === undefined) {
    index = num(r.own.promptIndex) ?? num(r.meta.promptIndex);
    if (index === undefined || !Number.isInteger(index) || index < 0) index = C.inUser ? Math.max(C.promptIndex, 0) : C.promptIndex + 1;
    if (index > C.promptIndex) C.promptIndex = index;
    const k = C.blocks.get(index) ?? 0;
    C.blocks.set(index, k + 1);
    id = `acp:${r.sid}:u${index}${k > 0 ? `.${k}` : ''}`;
    if (key !== undefined) C.users.set(key, id);
  }
  const prompt = /^acp:.*:u(\d+)/.exec(id)?.[1];
  if (prompt !== undefined) C.prompt = `u${prompt}`;
  if (!text) return;
  const existing = get(s, id);
  put(s, r.tx, {
    kind: 'user', id, text, ts: existing?.ts ?? r.ts, segmentIndex: existing?.segmentIndex ?? r.ctx.segmentIndex,
    ...(text.trim() === CONTINUE_PROMPT ? { synthetic: true } : {}),
  });
}

function onChunk(r: Run, update: Obj, kind: 'assistant_text' | 'thinking'): void {
  const piece = acpContentText(update.content);
  if (!piece) return;
  const P = promptOf(r);
  // Nothing of a prompt arrives after its turn_completed (TF 10.5 order of a turn): a chunk that does is a frame applied again.
  if (r.C.completed.has(P)) return;
  const pc = promptCursor(r.C, P);
  const key = chunkKey(kind, r.meta);
  if (key !== undefined) {
    if (pc.chunks.has(key)) return;
    pc.chunks.add(key);
  }
  const id = `acp:${r.sid}:${kind === 'assistant_text' ? 't' : 'th'}:${P}:${pc.n}`;
  const existing = get(r.s, id);
  const base = existing?.kind === kind ? existing : undefined;
  const item = {
    kind, id, text: (base?.text ?? '') + piece, ts: base?.ts ?? r.ts, segmentIndex: base?.segmentIndex ?? r.ctx.segmentIndex,
  } as Extract<ChatItem, { kind: 'assistant_text' | 'thinking' }>;
  if (r.live) {
    item.streaming = true;
    r.C.open.add(id);
  }
  put(r.s, r.tx, item);
}

const TOOL_FIELDS = ['title', 'kind', 'status', 'rawOutput', 'content', 'locations'] as const;

function mergeCall(call: AcpToolCall, update: Obj, first: boolean): void {
  if (first && call.firstTitle === undefined && nonEmpty(update.title) !== undefined) call.firstTitle = update.title as string;
  for (const f of TOOL_FIELDS) {
    const v = update[f];
    if (v === undefined || v === null) continue;
    if (f === 'content' || f === 'locations') {
      if (Array.isArray(v)) call[f] = v;
    } else if (f === 'rawOutput') call.rawOutput = v;
    else if (typeof v === 'string') call[f] = v;
  }
  if (isObj(update.rawInput)) call.rawInput = { ...(call.rawInput ?? {}), ...update.rawInput };
  if (isObj(update._meta)) call._meta = { ...(call._meta ?? {}), ...update._meta };
}

function onTool(r: Run, update: Obj, first: boolean): void {
  const toolCallId = nonEmpty(update.toolCallId);
  if (toolCallId === undefined) return;
  const { s, C } = r;
  const P = promptOf(r);
  if (C.ended.has(toolCallId)) {
    // Nothing follows a call's end (TF 10.12): this frame is one applied again, and the item already holds what the call left.
    const done = get(s, C.tools.get(toolCallId) ?? `acp:tool:${toolCallId}`);
    if (done) put(s, r.tx, done);
    return;
  }
  let call = C.calls.get(toolCallId);
  if (!call) C.calls.set(toolCallId, (call = { toolCallId }));
  if (first) C.adopted.delete(toolCallId);
  mergeCall(call, update, first);
  const knownId = C.tools.get(toolCallId);
  if (knownId === undefined) {
    // A new call ends the text before it: what the agent says next is the prompt's next text item (n + 1).
    closeOpen(r, `acp:${r.sid}:t:${P}:`);
    closeOpen(r, `acp:${r.sid}:th:${P}:`);
    if (!C.completed.has(P)) promptCursor(C, P).n++;
  }
  const id = knownId ?? `acp:tool:${toolCallId}`;
  C.tools.set(toolCallId, id);
  const existing = get(s, id);
  const view = (r.ctx.normaliseTool ?? genericAcpTool)(call);
  let status: ToolItem['status'] = 'running';
  let result = view.result;
  if (call.status === 'completed') status = result?.isError ? 'error' : 'done';
  else if (call.status === 'failed') {
    status = view.notRun === 'rejected' ? 'denied' : 'error';
    if (view.notRun === 'cancelled') result = { text: 'Interrupted', isError: true };
    else if (result) result = { ...result, isError: true };
  }
  // A state rebuilt from items (§5.8 reload) has the item but not the frames that named it: its updates keep the item's name and input.
  const kept = C.adopted.has(toolCallId) && existing?.kind === 'tool_use' ? existing : undefined;
  const segmentIndex = existing?.segmentIndex ?? r.ctx.segmentIndex;
  const item: ToolItem = {
    kind: 'tool_use', id, toolUseId: toolCallId, name: kept?.name ?? (view.name || 'Tool'),
    input: kept ? kept.input : view.name === 'TodoWrite' ? wholeTodos(s, id, view.input, segmentIndex) : view.input,
    status, ts: existing?.ts ?? r.ts, segmentIndex,
  };
  if (result) item.result = capped(result);
  put(s, r.tx, item);
  if (status === 'running') C.running.add(id);
  else C.running.delete(id);
  if (call.status === 'completed' || call.status === 'failed') {
    // The frames held whole files (a diff's oldText and newText, a write's content) only to build the item, which now holds the capped result.
    C.calls.delete(toolCallId);
    C.adopted.delete(toolCallId);
    C.ended.add(toolCallId);
  }
}

/** A todo's `id` as a string (Grok's are strings; a number is read as its digits), else undefined. */
function todoId(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

/**
 * A merging TodoWrite's whole list. `TodoWrite {todos, merge: true}` (Grok's todo_write, whose `merge` defaults to true, TF 10.12) carries
 * only the todos it adds or changes, matched by `id`: it is folded into the list of the TodoWrite before it, so every TodoWrite item holds
 * the whole list, as Claude's does, and tasks.ts, the history window's task seed, the handoff package and the phone read it unchanged. A
 * todo whose id is on the list sets the fields it has (a status-only update keeps the text); a new one is added when it has `content` (a
 * new item needs one), else dropped. The list before is the newest earlier TodoWrite item of the same segment that did not fail or get
 * denied (each one whole already), read from the items and not the cursor, so a re-applied frame, a rebuilt state and a reload agree. A
 * new segment is a new agent session with a list of its own (grok design D17). Any other input is returned as it is.
 */
function wholeTodos(s: TranscriptState, id: string, input: unknown, segmentIndex: number): unknown {
  if (!isObj(input) || input.merge !== true || !Array.isArray(input.todos)) return input;
  const end = locate(s, id) ?? s.items.length;
  let before: unknown[] = [];
  for (let i = end - 1; i >= 0; i--) {
    const it = s.items[i]!;
    if (it.kind !== 'tool_use' || it.name !== 'TodoWrite' || it.segmentIndex !== segmentIndex || it.parentToolUseId) continue;
    if (it.status === 'error' || it.status === 'denied' || !isObj(it.input) || !Array.isArray(it.input.todos)) continue;
    before = it.input.todos;
    break;
  }
  const list: Obj[] = before.filter(isObj).map((t) => ({ ...t }));
  for (const u of input.todos) {
    if (!isObj(u)) continue;
    const fields = Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined && v !== null));
    const key = todoId(u.id);
    const at = key === undefined ? -1 : list.findIndex((t) => todoId(t.id) === key);
    if (at >= 0) list[at] = { ...list[at], ...fields };
    else if (typeof u.content === 'string') list.push(fields);
  }
  const { merge: _merge, ...rest } = input;
  void _merge;
  return { ...rest, todos: list };
}

/** A result within the transcript's limits (§3): text over MAX_TOOL_RESULT_CHARS is cut, a large structured value trimmed. */
function capped(view: ToolResultView): ToolResultView {
  const out: ToolResultView = { ...view };
  if (out.text.length > MAX_TOOL_RESULT_CHARS) {
    let end = MAX_TOOL_RESULT_CHARS;
    const code = out.text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
    out.text = out.text.slice(0, end);
    out.truncated = true;
  }
  if (out.structured !== undefined) {
    const c = capStructured(out.structured);
    if (c.value === undefined) delete out.structured;
    else out.structured = c.value;
    if (c.truncated) out.structuredTruncated = true;
  }
  return out;
}

/** The note a turn's end adds, if any: a cancelled turn says why, the other stops but `end_turn` say what stopped it. */
function stopNote(stopReason: string, category: string | undefined, agentName: string): { level: NoteItem['level']; text: string } | undefined {
  switch (stopReason) {
    case 'cancelled': return { level: 'info', text: category === 'PermissionRejected' ? acpDeniedNote(agentName) : 'Interrupted by user' };
    case 'max_tokens': return { level: 'warn', text: `${agentName} stopped: the reply reached its length limit.` };
    case 'max_turn_requests': return { level: 'warn', text: `${agentName} stopped: this turn reached its limit of model requests.` };
    case 'refusal': return { level: 'warn', text: `${agentName} declined to continue.` };
    default: return undefined;
  }
}

/**
 * `turn_completed {prompt_id, stop_reason, usage, elapsed_ms}`, `_meta.cancellationCategory` when cancelled (TF 10.5, 10.12; live
 * under `_x.ai/session_notification`, persisted under `_x.ai/session/update`). A turn ends without an error: a failure comes as the
 * prompt's JSON-RPC error, which the driver reports.
 */
function onTurnCompleted(r: Run, update: Obj): AcpTurn {
  const { s, C } = r;
  const promptId = nonEmpty(update.prompt_id) ?? nonEmpty(update.promptId) ?? nonEmpty(r.meta.promptId);
  const P = promptId ?? C.prompt ?? 'p';
  closeOpen(r);
  interruptRunning(r);
  const stopReason = nonEmpty(update.stop_reason) ?? nonEmpty(update.stopReason) ?? 'end_turn';
  const category = nonEmpty(r.meta.cancellationCategory) ?? nonEmpty(update.cancellationCategory);
  const usage = isObj(update.usage) ? update.usage : {};
  const ticks = num(usage.costUsdTicks);
  const turn: AcpTurn = { stopReason };
  if (promptId !== undefined) turn.promptId = promptId;
  if (category !== undefined) turn.cancellationCategory = category;
  const duration = num(update.elapsed_ms);
  if (duration !== undefined) turn.durationMs = duration;
  if (ticks !== undefined) turn.costUsd = ticks / ACP_TICKS_PER_USD;
  const totals: NonNullable<AcpTurn['usage']> = {};
  for (const k of ['inputTokens', 'outputTokens', 'cachedReadTokens', 'reasoningTokens', 'totalTokens'] as const) {
    const v = num(usage[k]);
    if (v !== undefined) totals[k] = v;
  }
  if (Object.keys(totals).length > 0) turn.usage = totals;

  const id = `acp:${r.sid}:r:${P}`;
  const note = stopNote(stopReason, category, r.ctx.agentName ?? 'The agent');
  if (note) {
    const noteId = `${id}:stopped`;
    const existing = get(s, noteId);
    put(s, r.tx, { kind: 'system_note', id: noteId, level: note.level, text: note.text, ts: existing?.ts ?? r.ts, segmentIndex: existing?.segmentIndex ?? r.ctx.segmentIndex });
  }
  const existing = get(s, id);
  const item: Extract<ChatItem, { kind: 'turn_result' }> = {
    kind: 'turn_result', id, isError: false, ts: existing?.ts ?? r.ts, segmentIndex: existing?.segmentIndex ?? r.ctx.segmentIndex,
  };
  if (turn.durationMs !== undefined) item.durationMs = turn.durationMs;
  if (turn.costUsd !== undefined) item.costUsd = turn.costUsd;
  put(s, r.tx, item);
  C.completed.add(P);
  C.prompts.delete(P);
  return turn;
}

/** One model call's size: input (cache reads excluded there, TF 10.12) + cache reads + cache writes + output tokens; undefined when 0. */
function requestTokens(usage: unknown): number | undefined {
  if (!isObj(usage)) return undefined;
  const total = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens']
    .reduce((n, k) => n + (num(usage[k]) ?? 0), 0);
  return total > 0 ? total : undefined;
}
