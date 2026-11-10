// Stream frames / JSONL records -> ChatItem[] (docs/ARCHITECTURE.md §3). Pure and deterministic: no node imports, no clock
// (frames take `ctx.now`, records their own `timestamp`). Decoding is lenient (TF 5.3): unknown frame types, record types,
// block types and fields are ignored, and malformed values never throw.

import type { ChatItem, ToolResultImage, ToolResultView } from '../chat';
import { authFailureNoteText } from '../accounts';

type Obj = Record<string, unknown>;
type UserItem = Extract<ChatItem, { kind: 'user' }>;
type TextItem = Extract<ChatItem, { kind: 'assistant_text' }>;
type ThinkingItem = Extract<ChatItem, { kind: 'thinking' }>;
type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;
type NoteItem = Extract<ChatItem, { kind: 'system_note' }>;

/** Tool result text longer than this (UTF-16 code units, ~200 KB) is cut and flagged `truncated`. */
export const MAX_TOOL_RESULT_CHARS = 200 * 1024;
/**
 * A structured tool result (`tool_use_result`, server tool content) whose JSON is larger than this (approximate, UTF-16 code units,
 * ~64 KB) keeps only its smallest fields up to that size (a large nested object keeps its own small fields) and is flagged
 * `structuredTruncated`. A Read's file content or an Edit's `originalFile` would otherwise go over IPC and stay in memory per item.
 */
export const MAX_STRUCTURED_CHARS = 64 * 1024;
/** The synthetic user prompt a continuation / API-error tail sends (TF 3.4, 3.5). Kept as a user item with `synthetic: true`. */
export const CONTINUE_PROMPT = 'Continue from where you left off.';

interface BlockState {
  kind: string;                    // text | thinking | tool | other:<type>
  committed: boolean;              // the committed `assistant` frame for this block has been applied
  itemId?: string;
  toolUseId?: string;
  text: string;                    // streamed text / thinking so far
  json: string;                    // streamed input_json_delta so far
  parent: string | null;
}

/** Reducer bookkeeping. Rebuilt from `items` when a state was built by hand (only the tool map can be recovered). */
export interface TranscriptInternals {
  tools: Map<string, string>;                                     // tool_use_id -> item id
  aliases: Map<string, string>;                                   // `${uuid}#${blockIndex}` -> item id (frames and JSONL share uuids)
  pending: Map<string, { view?: ToolResultView; denied?: boolean }>; // results/denials that arrived before their tool_use
  messages: Map<string, Map<number, BlockState>>;                 // message.id -> blocks seen in this turn
  current: Map<string, string>;                                   // parent_tool_use_id ('' = main thread) -> message being streamed
  orphans: Map<string, BlockState[]>;                             // parent key -> streamed blocks closed without a committed frame
  turn: number;                                                   // result frames seen
  retry?: { turn: number; id: string };                           // the api_retry note of the current turn
  localOutput?: number;                                           // the turn whose num_turns 0 text is already a note (local command output, a hook's block): the result adds none
  seq: number;                                                    // fallback id counter
  lastTs: number;                                                 // newest record timestamp (records without one reuse it)
  results: Map<string, string[]>;                                 // user frame/record uuid -> tool_use ids it carried results for
  removed: Set<string>;                                           // item ids retracted since the last takeRemovedIds()
  detached: Set<string>;                                          // tool_use ids that stepped aside for a person's message (detachedToolCall, TF 5.4): shown moved until their tool_call task-notification
  foreground: Map<string, string>;                                // task id -> tool_use id of a task started in the foreground (task_started is_backgrounded:false)
  moved: Set<string>;                                             // tool_use ids whose task moved to the background mid-call (task_updated is_backgrounded:true)
}

export interface TranscriptState {
  items: ChatItem[];
  index: Map<string, number>;      // item id -> position in items (items are only appended or replaced in place)
  internal?: TranscriptInternals;
  /** Where tool-result images go (ToolResultView.images). Without it a result keeps only its "[image]" text. */
  images?: ToolImageSink;
}

/** A tool result's base64 image as something the UI can load (main: the tool image store's muxcode-image:// URL); undefined drops it. */
export type ToolImageSink = (image: { mediaType: string; data: string }) => ToolResultImage | undefined;

/** At most this many images per tool result reach ToolResultView.images (a browser_batch interleaves screenshots). */
export const MAX_RESULT_IMAGES = 20;

export function createTranscriptState(o: { images?: ToolImageSink } = {}): TranscriptState {
  return { items: [], index: new Map(), internal: newInternals(), ...(o.images ? { images: o.images } : {}) };
}

/**
 * Live stream-json frames (TF 5.3). `stream_event` deltas upsert `streaming: true` items (id `${message.id}:${blockIndex}`) that the
 * committed per-block `assistant` frame replaces in place; `user` tool_result blocks attach to their tool_use item;
 * `system/permission_denied`, `system/compact_boundary`, `system/api_retry` (one warn note per turn), `system/local_command_output`,
 * `system/informational` (a hook's block or message, a CLI warning: informationalNote) and `result` are mapped, an `assistant` frame
 * carrying `local_command_source` is a local command's output note, not a reply, and a synthetic "Stop hook feedback:" user frame is a
 * warn note; everything else (init, status, notification, rate_limit_event, control frames, …) is ignored. Returns the changed items.
 */
export function applyFrame(s: TranscriptState, frame: unknown, ctx: { segmentIndex: number; now: number }): ChatItem[] {
  if (!isObj(frame)) return [];
  const I = internals(s);
  const tx: Tx = new Map();
  switch (frame.type) {
    case 'stream_event': onStreamEvent(s, I, tx, frame, ctx); break;
    case 'assistant': onAssistantFrame(s, I, tx, frame, ctx); break;
    case 'user': onUserFrame(s, I, tx, frame, ctx); break;
    case 'result': onResult(s, I, tx, frame, ctx); break;
    case 'system': onSystemFrame(s, I, tx, frame, ctx); break;
    default: break;
  }
  return [...tx.values()];
}

/**
 * Parsed JSONL transcript records (TF 3.1). Chain records only: metadata records (no uuid: last-prompt, custom-title, ai-title,
 * mode, queue-operation, file-history-*, …), `isMeta` records (except the continuation prompt and a Stop hook's feedback), compact
 * summaries, attachments (except a human prompt queued mid-turn and a hook's message or stop, TF 5.3), and sidechain records without a
 * parent tool id are skipped. Item ids are the record uuid (`${uuid}:${i}` for
 * multi-block assistant records). Re-applying a record is a no-op apart from returning the same items again.
 */
export function applyRecord(s: TranscriptState, record: unknown, ctx: { segmentIndex: number }): ChatItem[] {
  if (!isObj(record)) return [];
  const type = record.type;
  if (type !== 'user' && type !== 'assistant' && type !== 'system' && type !== 'attachment') return [];
  const I = internals(s);
  const tx: Tx = new Map();
  const tsParsed = parseTs(record.timestamp);
  if (tsParsed !== undefined && tsParsed > I.lastTs) I.lastTs = tsParsed;
  const c: Ctx = { segmentIndex: ctx.segmentIndex, ts: tsParsed ?? I.lastTs };
  // Subagent transcripts (`subagents/agent-*.jsonl`) carry no parent tool id; a caller that knows it (from `.meta.json`
  // `toolUseId`) may set `parentToolUseId` on the record. Otherwise sidechain records are skipped.
  let parent: string | null = null;
  if (record.isSidechain === true) {
    parent = str(record.parentToolUseId) ?? str(record.parent_tool_use_id) ?? str(record.parentToolUseID) ?? null;
    if (!parent) return [];
  }
  const uuid = str(record.uuid);
  if (type === 'system') {
    if (record.subtype === 'compact_boundary' && !parent) {  // may carry isMeta; still a divider
      const meta = isObj(record.compactMetadata) ? record.compactMetadata : isObj(record.compact_metadata) ? record.compact_metadata : {};
      compactBoundary(s, I, tx, uuid, num(meta.preTokens) ?? num(meta.pre_tokens), c);
    } else if (record.subtype === 'local_command' && !parent) {
      // A command that ran is recorded as its `<command-name>` wrapper (a note) and its output (a note). One that did not run — a
      // terminal-only one (`/theme`) or, with 2.1.284's server kill switch on, an unknown name — keeps the typed line as a plain `/x args`
      // record (TF 5.6): what the owner typed, the user item drawn live when it was sent, so a reload shows it too.
      const content = str(record.content);
      if (content !== undefined) userText(s, I, tx, content, 0, uuid, c, { notesOnly: !TYPED_COMMAND_RE.test(content) });
    } else if (record.subtype === 'model_refusal_fallback') {
      refusalFallback(s, I, tx, record, uuid, c);
    } else if (record.subtype === 'informational' && !parent && record.isMeta !== true) {
      // The record of a live system/informational, same uuid (a UserPromptSubmit block has no user record of its own: this is all
      // that is left of the prompt, so its "Original prompt:" tail stays).
      informationalNote(s, I, tx, { content: record.content, level: record.level, preventContinuation: record.preventContinuation === true }, uuid, c, { live: false });
    }
    return [...tx.values()];
  }
  // The CLI writes its own API-error-tail continuation prompt as an isMeta record (TF 3.4); §3 keeps it as a synthetic user item. A Stop
  // hook's feedback to Claude is an isMeta record too (the live frame is a synthetic user frame with its uuid): a warn note.
  if (record.isMeta === true && !(type === 'user' && !parent && isObj(record.message)
    && isKeptMetaText(extractUserText(record.message.content).text))) return [];
  if (type === 'attachment') {
    const a = record.attachment;
    // A prompt typed while a turn was running is stored only as a queued_command attachment.
    if (!parent && isObj(a) && a.type === 'queued_command' && a.commandMode === 'prompt' && a.isMeta !== true && originIsHuman(a.origin)) {
      const { text, images } = extractUserText(a.prompt);
      userText(s, I, tx, text, images, uuid, tsParsed === undefined ? { ...c, ts: parseTs(a.timestamp) ?? c.ts } : c);
    } else if (!parent && isObj(a)) {
      hookAttachment(s, I, tx, a, uuid, c);
    }
    return [...tx.values()];
  }
  const message = isObj(record.message) ? record.message : undefined;
  if (!message) return [];
  if (type === 'user') {
    if (record.isCompactSummary === true || record.isVisibleInTranscriptOnly === true) return [];
    onUserContent(s, I, tx, {
      content: message.content, parent, uuid, structured: record.toolUseResult, isSynthetic: record.isMeta === true, origin: record.origin,
      deniedHint: typeof record.toolDenialKind === 'string',
    }, c);
    return [...tx.values()];
  }
  // assistant
  retract(s, I, tx, record.supersedes);            // lenient: the SDK field on a record that carries it
  const blocks = contentBlocks(message.content);
  if (record.isApiErrorMessage === true || (typeof record.error === 'string' && message.model === '<synthetic>')) {
    if (!parent) errorNote(s, I, tx, blocks, record.error, uuid, uuid ?? fallbackId(I, 'error', c), c);
    return [...tx.values()];
  }
  if (isNoResponseRequested(message, blocks)) return [];
  const messageId = str(message.id);
  const stream = messageId ? I.messages.get(messageId) : undefined;
  blocks.forEach((block, i) => {
    if (!isObj(block)) return;
    const aliasKey = uuid ? `${uuid}#${i}` : undefined;
    let id = aliasKey ? I.aliases.get(aliasKey) : undefined;
    if (!id && stream) {
      // Read from the JSONL while its message is still streaming (before the committed frame): take over the stream block.
      const idx = matchStreamedBlock(stream, blockKind(block.type), block);
      const b = idx === undefined ? undefined : stream.get(idx);
      if (b && !b.committed) {
        b.committed = true;
        if (b.kind === 'tool') b.toolUseId = str(block.id);
        b.itemId ??= uuid ? (blocks.length === 1 ? uuid : `${uuid}:${i}`) : undefined;
        id = b.itemId;
      }
    }
    id ??= uuid ? (blocks.length === 1 ? uuid : `${uuid}:${i}`) : fallbackId(I, 'block', c);
    const used = commitBlock(s, I, tx, block, id, messageId, parent, c);
    if (used && aliasKey) I.aliases.set(aliasKey, used);
  });
  return [...tx.values()];
}

/**
 * Item ids removed since the last call (then forgotten). Output the CLI retracts is evicted (SDK `supersedes` on an assistant message,
 * `system/model_refusal_fallback.retracted_message_uuids`, TF 5.3): the named messages' items, and the tool calls whose tool_result
 * messages were retracted (tombstones of the refused leg). The caller sends them as `session.items` `removedIds`.
 */
export function takeRemovedIds(s: TranscriptState): string[] {
  const removed = s.internal?.removed;
  if (!removed?.size) return [];
  const ids = [...removed];
  removed.clear();
  return ids;
}

export function itemsFromRecords(records: unknown[], ctx: { segmentIndex: number }, o: { images?: ToolImageSink } = {}): ChatItem[] {
  const s = createTranscriptState(o);
  for (const r of records) applyRecord(s, r, ctx);
  return s.items;
}

/** The uuid of a JSONL record, if it has one (chain records do; metadata records don't). */
export function recordUuid(record: unknown): string | undefined {
  return isObj(record) ? str(record.uuid) : undefined;
}

/** Chain records (TF 3.1): `user` / `assistant` / `attachment` / `system` records with a uuid. */
export function isChainRecord(record: unknown): boolean {
  if (!isObj(record) || typeof record.uuid !== 'string') return false;
  const t = record.type;
  return t === 'user' || t === 'assistant' || t === 'attachment' || t === 'system';
}

// ---------------------------------------------------------------------------------------------------------------
// state helpers

type Tx = Map<string, ChatItem>;
interface Ctx { segmentIndex: number; ts: number }
/** Block ids `${uuid}:${i}` checked when a multi-block record is retracted without aliases. */
const MAX_RECORD_BLOCKS = 64;

function newInternals(): TranscriptInternals {
  return {
    tools: new Map(), aliases: new Map(), pending: new Map(), messages: new Map(), current: new Map(), orphans: new Map(),
    turn: 0, seq: 0, lastTs: 0, results: new Map(), removed: new Set(), detached: new Set(), foreground: new Map(), moved: new Set(),
  };
}

function internals(s: TranscriptState): TranscriptInternals {
  if (s.internal) return s.internal;
  const I = newInternals();
  rebuildIndex(s);
  s.items.forEach((item) => {
    if (item.kind === 'tool_use') I.tools.set(item.toolUseId, item.id);
    if (item.ts > I.lastTs) I.lastTs = item.ts;
  });
  s.internal = I;
  return I;
}

/** id -> position of its first occurrence. Used when a caller changed `items` without `index` (e.g. inserted an item). */
function rebuildIndex(s: TranscriptState): void {
  s.index.clear();
  s.items.forEach((item, i) => {
    if (!s.index.has(item.id)) s.index.set(item.id, i);
  });
}

/** Position of item `id`. A stale or incomplete index is rebuilt instead of trusted, so an id is never appended twice. */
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

function put(s: TranscriptState, tx: Tx, item: ChatItem): ChatItem {
  const pos = locate(s, item.id);
  if (pos !== undefined) s.items[pos] = item;
  else {
    s.index.set(item.id, s.items.length);
    s.items.push(item);
  }
  tx.set(item.id, item);
  s.internal?.removed.delete(item.id);            // an id that comes back is no longer a removal
  return item;
}

/**
 * Evicts the items of retracted messages (TF 5.3; SDK `supersedes` / `retracted_message_uuids`): items whose id is a named uuid
 * (JSONL item ids, user items, notes), items aliased to `<uuid>#<block>` (live assistant blocks), and the tool calls whose results a
 * named user message carried. Unknown or already removed uuids are a no-op.
 */
function retract(s: TranscriptState, I: TranscriptInternals, tx: Tx, uuids: unknown): void {
  if (!Array.isArray(uuids) || uuids.length === 0) return;
  const named = new Set(uuids.filter((x): x is string => typeof x === 'string' && x !== ''));
  if (named.size === 0) return;
  const doomed = new Set<string>();
  for (const uuid of named) {
    if (locate(s, uuid) !== undefined) doomed.add(uuid);
    // `${uuid}:${i}` ids of a multi-block record in a state rebuilt from items (no aliases); empty blocks leave gaps.
    for (let i = 0; i < MAX_RECORD_BLOCKS; i++) if (locate(s, `${uuid}:${i}`) !== undefined) doomed.add(`${uuid}:${i}`);
    for (const toolUseId of I.results.get(uuid) ?? []) {
      const id = I.tools.get(toolUseId);
      if (id) doomed.add(id);
      I.pending.delete(toolUseId);
    }
    I.results.delete(uuid);
  }
  for (const [key, id] of I.aliases) {
    const hash = key.lastIndexOf('#');
    if (hash > 0 && named.has(key.slice(0, hash))) doomed.add(id);
  }
  const present = [...doomed].filter((id) => locate(s, id) !== undefined);
  if (present.length === 0) return;
  const gone = new Set(present);
  let w = 0;
  for (const item of s.items) if (!gone.has(item.id)) s.items[w++] = item;
  s.items.length = w;
  rebuildIndex(s);
  for (const id of gone) {
    tx.delete(id);
    I.removed.add(id);
  }
  for (const [toolUseId, id] of I.tools) if (gone.has(id)) I.tools.delete(toolUseId);
  for (const [key, id] of I.aliases) if (gone.has(id)) I.aliases.delete(key);
  for (const [messageId, blocks] of I.messages) {
    for (const [idx, b] of blocks) if (b.itemId !== undefined && gone.has(b.itemId)) blocks.delete(idx);
    if (blocks.size > 0) continue;
    I.messages.delete(messageId);
    for (const [key, open] of I.current) if (open === messageId) I.current.delete(key);
  }
  for (const [key, list] of I.orphans) {
    const kept = list.filter((b) => b.itemId === undefined || !gone.has(b.itemId));
    if (kept.length) I.orphans.set(key, kept);
    else I.orphans.delete(key);
  }
  if (I.retry && gone.has(I.retry.id)) I.retry = undefined;
}

function fallbackId(I: TranscriptInternals, prefix: string, c: { segmentIndex: number }): string {
  return `${prefix}:${c.segmentIndex}:${I.seq++}`;
}

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
function parseTs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v !== 'string' || !v) return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

function contentBlocks(content: unknown): unknown[] {
  if (Array.isArray(content)) return content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return [];
}

function originIsHuman(origin: unknown): boolean {
  if (!isObj(origin)) return true;                // absent on older producers and most records
  return origin.kind === undefined || origin.kind === 'human';
}

/** `<synthetic>` "No response requested." that follows the continuation prompt of an API-error tail (TF 3.4). */
function isNoResponseRequested(message: Obj, blocks: unknown[]): boolean {
  return message.model === '<synthetic>' && blocks.length === 1 && isObj(blocks[0]) && blocks[0].text === 'No response requested.';
}

function truncate(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;   // never split a surrogate pair
  return { text: text.slice(0, end), truncated: true };
}

// ---------------------------------------------------------------------------------------------------------------
// stream_event (TF 5.3: message_start, content_block_start/delta/stop, message_delta, message_stop)

function blockKind(type: unknown): string {
  if (type === 'text') return 'text';
  if (type === 'thinking') return 'thinking';
  if (type === 'tool_use' || type === 'server_tool_use' || type === 'mcp_tool_use') return 'tool';
  return `other:${String(type)}`;
}

function messageBlocks(I: TranscriptInternals, messageId: string): Map<number, BlockState> {
  let m = I.messages.get(messageId);
  if (!m) I.messages.set(messageId, (m = new Map()));
  return m;
}

function onStreamEvent(s: TranscriptState, I: TranscriptInternals, tx: Tx, frame: Obj, ctx: { segmentIndex: number; now: number }): void {
  const ev = frame.event;
  if (!isObj(ev)) return;
  const parent = str(frame.parent_tool_use_id) ?? null;
  const key = parent ?? '';
  const c: Ctx = { segmentIndex: ctx.segmentIndex, ts: ctx.now };
  if (ev.type === 'message_start') {
    const id = isObj(ev.message) ? str(ev.message.id) : undefined;
    if (id) {
      const open = I.current.get(key);
      if (open && open !== id) closeMessage(s, I, tx, open, key);   // a new attempt started before the old stream stopped
      I.current.set(key, id);
      messageBlocks(I, id);
    }
    return;
  }
  const messageId = I.current.get(key);
  if (!messageId) return;
  if (ev.type === 'message_stop') {
    closeMessage(s, I, tx, messageId, key);
    I.current.delete(key);
    return;
  }
  const idx = num(ev.index);
  if (idx === undefined) return;
  const blocks = messageBlocks(I, messageId);
  if (ev.type === 'content_block_start') {
    const cb = ev.content_block;
    if (!isObj(cb) || blocks.has(idx)) return;
    const b: BlockState = { kind: blockKind(cb.type), committed: false, text: '', json: '', parent };
    blocks.set(idx, b);
    if (b.kind === 'text' || b.kind === 'thinking') {
      const done = get(s, `${messageId}:${idx}`);
      if (done && !('streaming' in done && done.streaming)) {   // replayed stream of a finished block: keep the finished item
        b.committed = true;
        b.itemId = done.id;
        return;
      }
      b.text = str(b.kind === 'text' ? cb.text : cb.thinking) ?? '';
      if (b.text) streamText(s, I, tx, messageId, idx, b, c);
    } else if (b.kind === 'tool') {
      const toolUseId = str(cb.id);
      if (!toolUseId) return;
      b.toolUseId = toolUseId;
      const known = I.tools.get(toolUseId);
      if (known && get(s, known)) {                 // already committed (replayed stream)
        b.committed = true;
        b.itemId = known;
        return;
      }
      b.itemId = adoptOrphan(s, I, key, b.kind) ?? `${messageId}:${idx}`;
      const input = isObj(cb.input) ? cb.input : {};
      const adopted = get(s, b.itemId);
      putTool(s, I, tx, {
        kind: 'tool_use', id: b.itemId, toolUseId, name: str(cb.name) ?? 'tool', input, status: 'running',
        parentToolUseId: parent, ts: adopted?.ts ?? c.ts, segmentIndex: adopted?.segmentIndex ?? c.segmentIndex,
      });
    }
    return;
  }
  const b = blocks.get(idx);
  if (!b || b.committed) return;
  if (ev.type === 'content_block_delta') {
    const d = ev.delta;
    if (!isObj(d)) return;
    if (d.type === 'text_delta' && b.kind === 'text') {
      const t = str(d.text);
      if (!t) return;
      b.text += t;
      streamText(s, I, tx, messageId, idx, b, c);
    } else if (d.type === 'thinking_delta' && b.kind === 'thinking') {
      const t = str(d.thinking);
      if (!t) return;
      b.text += t;
      streamText(s, I, tx, messageId, idx, b, c);
    } else if (d.type === 'input_json_delta' && b.kind === 'tool') {
      b.json += str(d.partial_json) ?? '';
      // Only a complete object can parse; skip the attempt otherwise (keeps long inputs from re-parsing on every chunk).
      if (b.json.trimEnd().endsWith('}')) updateStreamedInput(s, tx, b);
    }
  } else if (ev.type === 'content_block_stop' && b.kind === 'tool') {
    updateStreamedInput(s, tx, b);
  }
}

function streamText(s: TranscriptState, I: TranscriptInternals, tx: Tx, messageId: string, idx: number, b: BlockState, c: Ctx): void {
  // The first non-empty text decides the item: an orphan of an abandoned attempt (closeMessage), else `${message.id}:${index}`.
  const id = b.itemId ?? adoptOrphan(s, I, b.parent ?? '', b.kind) ?? `${messageId}:${idx}`;
  b.itemId = id;
  const existing = get(s, id);
  const ts = existing?.ts ?? c.ts;
  const segmentIndex = existing?.segmentIndex ?? c.segmentIndex;
  if (b.kind === 'text') {
    put(s, tx, { kind: 'assistant_text', id, messageId, text: b.text, streaming: true, ts, segmentIndex, parentToolUseId: b.parent } satisfies TextItem);
  } else {
    put(s, tx, { kind: 'thinking', id, text: b.text, streaming: true, ts, segmentIndex, parentToolUseId: b.parent } satisfies ThinkingItem);
  }
}

function updateStreamedInput(s: TranscriptState, tx: Tx, b: BlockState): void {
  if (!b.itemId || !b.json) return;
  let input: unknown;
  try {
    input = JSON.parse(b.json);
  } catch {
    return;
  }
  const item = get(s, b.itemId);
  if (item?.kind === 'tool_use' && isObj(input)) put(s, tx, { ...item, input });
}

/**
 * Drops the `streaming` flag of blocks that never got a committed frame (message_stop, result, interrupted streams). At turn end
 * (`result`) a tool block that was only ever streamed never ran: its `running` item becomes `error`.
 */
function finalizeMessage(s: TranscriptState, I: TranscriptInternals, tx: Tx, messageId: string, turnEnd = false): void {
  const blocks = I.messages.get(messageId);
  if (!blocks) return;
  for (const b of blocks.values()) {
    if (b.committed || !b.itemId) continue;
    const item = get(s, b.itemId);
    if ((item?.kind === 'assistant_text' || item?.kind === 'thinking') && item.streaming) put(s, tx, withoutStreaming(item));
    else if (turnEnd && item?.kind === 'tool_use' && item.status === 'running' && item.toolUseId === b.toolUseId) {
      put(s, tx, { ...item, status: 'error' });
    }
  }
}

/**
 * Ends a message's stream. Its streamed blocks that never got a committed frame become orphans of the thread: when the CLI
 * abandons a response mid-stream and retries (a new message.id, streamed or not) before any user frame or result, the retry's
 * blocks take over the orphans' items in place (same kind, in order) instead of leaving the partial text next to the full one.
 */
function closeMessage(s: TranscriptState, I: TranscriptInternals, tx: Tx, messageId: string, key: string): void {
  const open = [...(I.messages.get(messageId)?.entries() ?? [])].sort((a, b) => a[0] - b[0])
    .map(([, b]) => b).filter((b) => !b.committed && b.itemId !== undefined && get(s, b.itemId) !== undefined);
  const orphans = [...(I.orphans.get(key) ?? []), ...open]
    .filter((b, i, all) => !b.committed && b.itemId !== undefined && all.indexOf(b) === i)
    .sort((a, b) => (locate(s, a.itemId!) ?? 0) - (locate(s, b.itemId!) ?? 0));
  if (orphans.length) I.orphans.set(key, orphans);
  else I.orphans.delete(key);
  finalizeMessage(s, I, tx, messageId);
}

/** Takes over the item of the first orphan of `kind` on thread `key` (see closeMessage). Returns its id. */
function adoptOrphan(s: TranscriptState, I: TranscriptInternals, key: string, kind: string): string | undefined {
  const orphans = I.orphans.get(key);
  if (!orphans) return undefined;
  const i = orphans.findIndex((b) => b.kind === kind && !b.committed && b.itemId !== undefined && get(s, b.itemId) !== undefined);
  if (i < 0) return undefined;
  const [b] = orphans.splice(i, 1);
  const id = b!.itemId!;
  b!.itemId = undefined;                            // the abandoned block no longer owns (or finalizes) the item
  if (b!.toolUseId && I.tools.get(b!.toolUseId) === id) I.tools.delete(b!.toolUseId);
  return id;
}

function withoutStreaming<T extends TextItem | ThinkingItem>(item: T): T {
  const { streaming: _drop, ...rest } = item;
  void _drop;
  return rest as T;
}

// ---------------------------------------------------------------------------------------------------------------
// assistant frames: one per completed content block, sharing message.id (TF 5.3)

function onAssistantFrame(s: TranscriptState, I: TranscriptInternals, tx: Tx, frame: Obj, ctx: { segmentIndex: number; now: number }): void {
  const message = frame.message;
  if (!isObj(message)) return;
  // A refusal-fallback replacement names the messages it replaces: evict them first (TF 5.3, SDK `supersedes`).
  retract(s, I, tx, frame.supersedes);
  const parent = str(frame.parent_tool_use_id) ?? null;
  const uuid = str(frame.uuid);
  const blocks = contentBlocks(message.content);
  const c: Ctx = { segmentIndex: ctx.segmentIndex, ts: ctx.now };
  if (!parent && typeof frame.local_command_source === 'string') {
    // A local slash command's output, as CLI 2.1.280 and 2.1.284 send it live (TF 5.6): an assistant frame of model `<synthetic>` whose
    // `local_command_source` is the `<local-command-stdout>` wrapper and whose uuid is the transcript's system/local_command record. It
    // is the note that record makes on reload — not a reply from Claude — and the num_turns 0 result after it must not add it again.
    userText(s, I, tx, frame.local_command_source, 0, uuid, c, { notesOnly: true });
    return;
  }
  const messageId = str(message.id) ?? uuid ?? fallbackId(I, 'msg', c);
  if (frame.error !== undefined && frame.error !== null) {
    // API error / usage limit (TF 4.2): a synthetic message whose text is the error. Subagent errors surface via their tool result.
    if (!parent) errorNote(s, I, tx, blocks, frame.error, uuid, `${messageId}:0`, c);
    return;
  }
  if (isNoResponseRequested(message, blocks)) return;
  const key = parent ?? '';
  const open = I.current.get(key);
  if (open && open !== messageId && !I.messages.has(messageId)) {
    // A committed message that was never streamed while another stream is open on this thread: the CLI abandoned that
    // stream and retried without streaming, so its partial blocks become orphans this message can take over.
    closeMessage(s, I, tx, open, key);
    I.current.delete(key);
  }
  const state = messageBlocks(I, messageId);
  blocks.forEach((block, i) => {
    if (!isObj(block)) return;
    const aliasKey = uuid ? `${uuid}#${i}` : undefined;
    let id = aliasKey ? I.aliases.get(aliasKey) : undefined;
    if (!id) {
      const kind = blockKind(block.type);
      let idx = matchStreamedBlock(state, kind, block);
      if (idx === undefined) {
        idx = state.size ? Math.max(...state.keys()) + 1 : 0;
        state.set(idx, { kind, committed: false, text: '', json: '', parent });
      }
      const b = state.get(idx)!;
      b.committed = true;
      // The JSONL record of this block may have been applied first (same uuid, id = uuid): keep that item.
      const recorded = uuid && !b.itemId ? get(s, uuid) : undefined;
      if (recorded && recorded.kind === ({ text: 'assistant_text', thinking: 'thinking', tool: 'tool_use' } as Record<string, string>)[kind]) {
        b.itemId = recorded.id;
      }
      // A block with content that has no item yet may replace a partial of an abandoned attempt (non-streaming retry, closeMessage).
      const content = kind === 'tool' ? str(block.id) : kind === 'text' ? str(block.text) : kind === 'thinking' ? str(block.thinking) : undefined;
      if (!b.itemId && content) b.itemId = adoptOrphan(s, I, key, kind);
      id = b.itemId ?? `${messageId}:${idx}`;
      b.itemId = id;
      if (kind === 'tool') b.toolUseId = str(block.id);
    }
    const used = commitBlock(s, I, tx, block, id, messageId, parent, c);
    if (used && aliasKey) I.aliases.set(aliasKey, used);
  });
}

/**
 * The stream block a committed block belongs to: a tool by its id; else an uncommitted block of the same kind with the same text,
 * else the lowest uncommitted one of that kind; else (re-application without uuid) a committed block of that kind with the same text.
 */
function matchStreamedBlock(state: Map<number, BlockState>, kind: string, block: Obj): number | undefined {
  const entries = [...state.entries()].sort((a, b) => a[0] - b[0]);
  if (kind === 'tool') {
    const id = str(block.id);
    const hit = entries.find(([, b]) => b.kind === 'tool' && b.toolUseId === id);
    if (hit) return hit[0];
  }
  const text = kind === 'text' ? str(block.text) : kind === 'thinking' ? str(block.thinking) : undefined;
  const open = entries.filter(([, b]) => !b.committed && b.kind === kind && (kind !== 'tool' || !b.toolUseId || b.toolUseId === str(block.id)));
  if (text !== undefined) {
    const same = open.find(([, b]) => b.text === text);
    if (same) return same[0];
  }
  if (open.length) return open[0]![0];
  if (text) {
    const again = entries.find(([, b]) => b.committed && b.kind === kind && b.text === text);
    if (again) return again[0];
  }
  return undefined;
}

/** Writes one committed assistant content block as an item with `id`. Returns the id used (a known tool keeps its item id). */
function commitBlock(s: TranscriptState, I: TranscriptInternals, tx: Tx, block: Obj, id: string, messageId: string | undefined,
  parent: string | null, c: Ctx): string | undefined {
  const kind = blockKind(block.type);
  if (kind === 'text' || kind === 'thinking') {
    const text = str(kind === 'text' ? block.text : block.thinking) ?? '';
    const existing = get(s, id);
    const prev = existing && (existing.kind === 'assistant_text' || existing.kind === 'thinking') ? existing : undefined;
    rememberText(I, messageId, id, text);
    if (!text && !prev) return undefined;       // empty blocks (e.g. signature-only thinking) render nothing
    const ts = prev?.ts ?? c.ts;
    const segmentIndex = prev?.segmentIndex ?? c.segmentIndex;
    const body = text || prev?.text || '';
    if (kind === 'text') {
      const item: TextItem = { kind: 'assistant_text', id, text: body, ts, segmentIndex, parentToolUseId: parent };
      if (messageId) item.messageId = messageId;
      put(s, tx, item);
    } else {
      put(s, tx, { kind: 'thinking', id, text: body, ts, segmentIndex, parentToolUseId: parent } satisfies ThinkingItem);
    }
    return id;
  }
  if (kind === 'tool') {
    const toolUseId = str(block.id);
    if (!toolUseId) return undefined;
    const knownId = I.tools.get(toolUseId);
    const useId = knownId && get(s, knownId) ? knownId : id;
    const existing = get(s, useId);
    // Status and result carry over only from the same tool call (an adopted orphan item held another tool id).
    const prev = existing?.kind === 'tool_use' && existing.toolUseId === toolUseId ? existing : undefined;
    const item: ToolItem = {
      kind: 'tool_use', id: useId, toolUseId, name: str(block.name) ?? prev?.name ?? 'tool',
      input: block.input !== undefined ? block.input : prev?.input ?? {},
      status: prev?.status ?? 'running', parentToolUseId: parent, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex,
    };
    if (prev?.result) item.result = prev.result;
    putTool(s, I, tx, item);
    return useId;
  }
  // Server-side tool results arrive inside assistant content (web_search_tool_result, …).
  const toolUseId = str(block.tool_use_id);
  if (toolUseId && typeof block.type === 'string' && block.type.endsWith('_tool_result')) {
    const content = block.content;
    const isError = isObj(content) && typeof content.type === 'string' && content.type.endsWith('_error');
    const text = Array.isArray(content) ? `${content.length} result${content.length === 1 ? '' : 's'}` : resultView(content, isError).text;
    attach(s, I, tx, toolUseId, withStructured({ text, isError }, content), false);
  }
  return undefined;
}

/** Keeps committed text on the message's block state so a re-applied frame without uuid finds its block again. */
function rememberText(I: TranscriptInternals, messageId: string | undefined, id: string, text: string): void {
  if (!messageId) return;
  const blocks = I.messages.get(messageId);
  if (!blocks) return;
  for (const b of blocks.values()) if (b.itemId === id) b.text = text;
}

function putTool(s: TranscriptState, I: TranscriptInternals, tx: Tx, item: ToolItem): void {
  put(s, tx, item);
  I.tools.set(item.toolUseId, item.id);
  const pending = I.pending.get(item.toolUseId);
  if (pending) {
    I.pending.delete(item.toolUseId);
    attach(s, I, tx, item.toolUseId, pending.view, pending.denied === true);
  }
}

function errorNote(s: TranscriptState, I: TranscriptInternals, tx: Tx, blocks: unknown[], error: unknown, uuid: string | undefined,
  defaultId: string, c: Ctx): void {
  const aliasKey = uuid ? `${uuid}#0` : undefined;
  const id = (aliasKey && I.aliases.get(aliasKey)) || defaultId;
  const said = blocks.filter(isObj).map((b) => (b.type === 'text' ? str(b.text) ?? '' : '')).filter(Boolean).join('\n')
    || (typeof error === 'string' && error ? `API error: ${error}` : 'API error');
  // A lost sign-in's note keeps the CLI's words but not its terminal advice (TF 1.6): the notice after it sends the owner to Accounts.
  const text = error === 'authentication_failed' ? authFailureNoteText(said) : said;
  const existing = get(s, id);
  put(s, tx, { kind: 'system_note', id, level: 'error', text, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex } satisfies NoteItem);
  if (aliasKey) I.aliases.set(aliasKey, id);
}

// ---------------------------------------------------------------------------------------------------------------
// user frames / records: tool results attach, human text becomes a user item

function onUserFrame(s: TranscriptState, I: TranscriptInternals, tx: Tx, frame: Obj, ctx: { segmentIndex: number; now: number }): void {
  const message = frame.message;
  if (!isObj(message)) return;
  const parent = str(frame.parent_tool_use_id) ?? null;
  I.orphans.delete(parent ?? '');                   // the thread moved on: nothing left to retry
  onUserContent(s, I, tx, {
    content: message.content, parent, uuid: str(frame.uuid), structured: frame.tool_use_result,
    isSynthetic: frame.isSynthetic === true, origin: frame.origin, deniedHint: false,
  }, { segmentIndex: ctx.segmentIndex, ts: parseTs(frame.timestamp) ?? ctx.now });
}

interface UserContent {
  content: unknown; parent: string | null; uuid: string | undefined; structured: unknown;
  isSynthetic: boolean; origin: unknown; deniedHint: boolean;
}

function onUserContent(s: TranscriptState, I: TranscriptInternals, tx: Tx, u: UserContent, c: Ctx): void {
  if (Array.isArray(u.content)) {
    const results = u.content.filter((b): b is Obj => isObj(b) && b.type === 'tool_result');
    if (results.length) {
      const toolUseIds: string[] = [];
      for (const r of results) {
        const toolUseId = str(r.tool_use_id);
        if (!toolUseId) continue;
        toolUseIds.push(toolUseId);
        const structured = results.length === 1 ? u.structured : undefined;
        // A WebFetch/WebSearch that stepped aside for a person's message (TF 5.4): its result goes to Claude later, as a queued tool_call
        // <task-notification> the live stream never shows (no frame names the call again). The text here is for Claude ("[Still running.
        // …]"), so the row settles now as moved to the background; read back from disk, the notification's record replaces it with the
        // real result (detachedSettled).
        if (isObj(structured) && structured.detachedToolCall === true) {
          I.detached.add(toolUseId);
          attach(s, I, tx, toolUseId, { text: '', isError: false, movedToBackground: true }, false);
          continue;
        }
        const view = resultView(r.content, r.is_error === true, structured, s.images);
        if (movedToBackground(I, toolUseId, structured)) view.movedToBackground = true;
        attach(s, I, tx, toolUseId, view, view.isError && (u.deniedHint || isDenialText(view.text)));
      }
      if (u.uuid && toolUseIds.length) I.results.set(u.uuid, toolUseIds);   // a retraction of this message removes those calls
      return;                                     // tool_result-only (or mixed) user messages are never human text
    }
  }
  if (u.parent) return;                         // subagent prompts
  if (detachedSettled(s, I, tx, u.content)) return;
  if (!originIsHuman(u.origin)) return;         // task notifications, peer/channel messages
  const { text, images } = extractUserText(u.content);
  if (u.isSynthetic && isStopHookFeedback(text)) {
    // A Stop hook blocked the stop (exit 2 or {decision:'block'}): its reason goes back to Claude, which carries on (TF 5.3). The live
    // frame (isSynthetic) and the transcript's isMeta record share a uuid, so both are this one note. The system/notification beside it
    // ("Stop hook error occurred · ctrl+o to see") is the TUI's pointer to it and stays unshown.
    const id = u.uuid ?? fallbackId(I, 'note', c);
    const existing = get(s, id);
    put(s, tx, { kind: 'system_note', id, level: 'warn', text: truncate(text.trim(), MAX_TOOL_RESULT_CHARS).text, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex } satisfies NoteItem);
    return;
  }
  if (u.isSynthetic && text.trim() !== CONTINUE_PROMPT) return;
  userText(s, I, tx, text, images, u.uuid, c);
}

/**
 * A result that says its call moved to the background mid-run so a person's message could reach Claude (TF 5.4, 2.1.292): a Bash with
 * `backgroundedToDeliverMessage`, or an Agent launch (`async_launched`) whose task started in the foreground and then moved
 * (task_updated is_backgrounded). Neither finished nor was interrupted: it runs on as a background task.
 */
function movedToBackground(I: TranscriptInternals, toolUseId: string, structured: unknown): boolean {
  if (!isObj(structured)) return false;
  return structured.backgroundedToDeliverMessage === true || (structured.status === 'async_launched' && I.moved.has(toolUseId));
}

/**
 * The later result of a detached call (TF 5.4): a `<task-notification>` whose `<task-type>` is `tool_call`, naming the call's
 * `<tool-use-id>`, with its `<status>` and the tool's own text in `<result>`. It lands on that call's row, as the CLI tells Claude the
 * owner sees it. True when the content was one.
 */
function detachedSettled(s: TranscriptState, I: TranscriptInternals, tx: Tx, content: unknown): boolean {
  const { text } = extractUserText(content);
  const t = text.trimStart();
  if (!t.startsWith('<task-notification>') || tagContent(t, 'task-type')?.trim() !== 'tool_call') return false;
  const toolUseId = tagContent(t, 'tool-use-id')?.trim();
  if (!toolUseId || (!I.detached.has(toolUseId) && !I.tools.has(toolUseId))) return false;
  I.detached.delete(toolUseId);
  const open = t.indexOf('<result>');
  const close = t.lastIndexOf('</result>');
  const body = open >= 0 && close > open ? t.slice(open + '<result>'.length, close).replace(/^\n/, '').replace(/\n$/, '') : '';
  const completed = tagContent(t, 'status')?.trim() === 'completed';
  attach(s, I, tx, toolUseId, resultView(body || (completed ? '' : 'The call ended without a result.'), !completed, undefined, s.images), false);
  return true;
}

/** The text a Stop hook's block sends back to Claude (TF 5.3; the CLI's own English prefix, pinned by the reducer tests). */
function isStopHookFeedback(text: string): boolean {
  return text.trimStart().startsWith('Stop hook feedback:');
}

/** isMeta user text the transcript keeps: the continuation prompt (TF 3.4) and a Stop hook's feedback. */
function isKeptMetaText(text: string): boolean {
  return text.trim() === CONTINUE_PROMPT || isStopHookFeedback(text);
}

/** Human text (or a command wrapper) -> user item / compact note / nothing. `notesOnly`: content that is never human text. */
function userText(s: TranscriptState, I: TranscriptInternals, tx: Tx, text: string, images: number, uuid: string | undefined, c: Ctx,
  o: { notesOnly?: boolean } = {}): void {
  if (!text.trim() && images === 0) return;
  const cls = classifyUserText(text);
  if (cls.kind === 'skip' || (o.notesOnly && cls.kind !== 'note')) return;
  const id = uuid ?? fallbackId(I, cls.kind === 'note' ? 'note' : 'user', c);
  const existing = get(s, id);
  const ts = existing?.ts ?? c.ts;
  if (cls.kind === 'note') {
    const note: NoteItem = { kind: 'system_note', id, level: 'info', text: cls.text, ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex };
    if (cls.output) {
      note.markdown = true;   // a local command's output is Markdown (/context prints a heading and a table)
      I.localOutput = I.turn;
    }
    put(s, tx, note);
    return;
  }
  const item: UserItem = { kind: 'user', id, text, ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex };
  if (images > 0) item.imageCount = images;
  if (text.trim() === CONTINUE_PROMPT) item.synthetic = true;
  put(s, tx, item);
}

function extractUserText(content: unknown): { text: string; images: number } {
  if (typeof content === 'string') return { text: content, images: 0 };
  if (!Array.isArray(content)) return { text: '', images: 0 };
  const parts: string[] = [];
  let images = 0;
  for (const b of content) {
    if (!isObj(b)) continue;
    if (b.type === 'text' && typeof b.text === 'string') {
      if (!b.text.trimStart().startsWith('<system-reminder>')) parts.push(b.text);
    } else if (b.type === 'image') images++;
  }
  return { text: parts.join('\n'), images };
}

/** A system/local_command record's plain typed line (`/theme dark`), as 2.1.284 writes it for a command that did not run (TF 5.6). */
const TYPED_COMMAND_RE = /^\/[^\s/<]/;

const COMMAND_ARGS_MAX = 200;
/** Wrappers the CLI stores in user content that are not human text (never shown). */
const SKIPPED_WRAPPERS = [
  '<local-command-caveat>', '<command-message>', '<command-args>',
  '<system-reminder>', '<task-notification>', '<bash-stdout>', '<bash-stderr>', '<user-prompt-submit-hook>',
];

function classifyUserText(text: string): { kind: 'human' } | { kind: 'note'; text: string; output?: boolean } | { kind: 'skip' } {
  const t = text.trimStart();
  // A local slash command's output (/context, /usage, "/theme isn't available in this environment."): the transcript's system/local_command
  // record, and live the `local_command_source` of a `<synthetic>` assistant frame (TF 5.6; a replayed user frame from an older CLI too).
  // Shown as a note, without terminal colour codes.
  for (const tag of ['local-command-stdout', 'local-command-stderr']) {
    if (!t.startsWith(`<${tag}>`)) continue;
    const out = stripAnsi(tagContent(t, tag) ?? '').trim();
    return out ? { kind: 'note', text: truncate(out, MAX_TOOL_RESULT_CHARS).text, output: true } : { kind: 'skip' };
  }
  if (t.trimEnd() === '[Request interrupted by user]' || t.trimEnd() === '[Request interrupted by user for tool use]') {
    return { kind: 'note', text: 'Interrupted by user' };
  }
  if (!t.startsWith('<')) return { kind: 'human' };
  const name = tagContent(t, 'command-name');
  if (name !== undefined && (t.startsWith('<command-name>') || t.startsWith('<command-message>') || t.startsWith('<command-args>'))) {
    const cmd = name.trim();
    const args = (tagContent(t, 'command-args') ?? '').trim().replace(/\s+/g, ' ');
    const shown = truncate(args, COMMAND_ARGS_MAX);
    const label = `${cmd.startsWith('/') ? cmd : `/${cmd}`}${shown.text ? ` ${shown.text}${shown.truncated ? '…' : ''}` : ''}`;
    return cmd ? { kind: 'note', text: label } : { kind: 'skip' };
  }
  const bash = t.startsWith('<bash-input>') ? tagContent(t, 'bash-input') : undefined;
  if (bash !== undefined) return bash.trim() ? { kind: 'note', text: `! ${truncate(bash.trim(), COMMAND_ARGS_MAX).text}` } : { kind: 'skip' };
  if (SKIPPED_WRAPPERS.some((w) => t.startsWith(w))) return { kind: 'skip' };
  return { kind: 'human' };
}

/** Terminal colour and cursor codes (CSI / OSC sequences) that command output written by the terminal UI can carry. */
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

function tagContent(text: string, tag: string): string | undefined {
  const open = `<${tag}>`;
  const start = text.indexOf(open);
  if (start < 0) return undefined;
  const end = text.indexOf(`</${tag}>`, start + open.length);
  return end < 0 ? undefined : text.slice(start + open.length, end);
}

/** Tool result text: a string, or text blocks joined by newlines with `[image]` / `[document]` placeholders (TF 5.3). */
function resultView(content: unknown, isError: boolean, structured?: unknown, images?: ToolImageSink): ToolResultView {
  let raw = '';
  const shown: ToolResultImage[] = [];
  if (typeof content === 'string') raw = content;
  else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const b of content) {
      if (typeof b === 'string') parts.push(b);
      else if (!isObj(b)) continue;
      else if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
      else if (b.type === 'image') {
        parts.push('[image]');
        // A base64 image block (an MCP screenshot, TF 5.13): stored by the sink, only its URL stays on the item.
        const src = isObj(b.source) ? b.source : undefined;
        if (images && shown.length < MAX_RESULT_IMAGES && src?.type === 'base64' && typeof src.data === 'string' && typeof src.media_type === 'string') {
          const img = images({ mediaType: src.media_type, data: src.data });
          if (img) shown.push(img);
        }
      } else if (b.type === 'document') parts.push('[document]');
    }
    raw = parts.join('\n');
  }
  const { text, truncated } = truncate(raw, MAX_TOOL_RESULT_CHARS);
  const view: ToolResultView = { text, isError };
  if (shown.length > 0) view.images = shown;
  if (truncated) view.truncated = true;
  withStructured(view, withoutImageData(structured));
  return view;
}

/** An MCP result's structured copy repeats its content blocks (TF 5.13): the image bytes are dropped there too (only `images` URLs stay). */
function withoutImageData(structured: unknown): unknown {
  if (!Array.isArray(structured)) return structured;
  return structured.map((b) => {
    if (!isObj(b) || b.type !== 'image' || !isObj(b.source) || typeof b.source.data !== 'string') return b;
    const { data: _data, ...source } = b.source;
    void _data;
    return { ...b, source };
  });
}

/** Sets `view.structured` to the capped value (capStructured) and flags a trim. */
function withStructured(view: ToolResultView, structured: unknown): ToolResultView {
  if (structured === undefined) return view;
  const capped = capStructured(structured);
  if (capped.value !== undefined) view.structured = capped.value;
  if (capped.truncated) view.structuredTruncated = true;
  return view;
}

/**
 * `value` when its JSON is at most `max` characters (approximate); otherwise the object's smallest fields that fit into `max` together,
 * in their original order, where a field too large on its own that is an object keeps its own small fields the same way (so a Read keeps
 * `file.numLines` without `file.content`). A non-object over the limit is dropped. `truncated` tells whether anything was left out.
 */
export function capStructured(value: unknown, max: number = MAX_STRUCTURED_CHARS): { value: unknown; truncated: boolean } {
  if (value === undefined || jsonSize(value, max) <= max) return { value, truncated: false };
  if (!isObj(value) || max <= 2) return { value: undefined, truncated: true };
  const fields: { key: string; size: number; order: number }[] = [];
  let order = 0;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) continue;
    fields.push({ key, size: jsonSize(value[key], max), order: order++ });
  }
  const kept = new Map<string, unknown>();
  let used = 2;
  for (const f of [...fields].sort((a, b) => a.size - b.size || a.order - b.order)) {
    const cost = f.key.length + 4;
    const room = max - used - cost;
    if (room <= 0) break;
    const v = value[f.key];
    if (f.size <= room) {
      kept.set(f.key, v);
      used += cost + f.size;
    } else if (isObj(v)) {
      const inner = capStructured(v, room).value;
      if (isObj(inner) && Object.keys(inner).length > 0) {
        kept.set(f.key, inner);
        used += cost + jsonSize(inner, room);
      }
    }
  }
  const out: Obj = {};
  for (const f of fields) if (kept.has(f.key)) out[f.key] = kept.get(f.key);
  return { value: out, truncated: true };
}

/** Approximate JSON length of `v` (UTF-16 code units, escapes not counted). Stops counting once it passes `limit` (returns > limit). */
function jsonSize(v: unknown, limit: number, depth = 0): number {
  if (v === null) return 4;
  switch (typeof v) {
    case 'string': return v.length + 2;
    case 'number': return String(v).length;
    case 'boolean': return v ? 4 : 5;
    case 'object': {
      if (depth > 64) return limit + 1;
      let n = 2;
      if (Array.isArray(v)) {
        for (const x of v) {
          n += jsonSize(x, limit - n, depth + 1) + 1;
          if (n > limit) return n;
        }
        return n;
      }
      for (const key in v) {
        const x = (v as Obj)[key];
        if (x === undefined || !Object.prototype.hasOwnProperty.call(v, key)) continue;
        n += key.length + 4 + jsonSize(x, limit - n, depth + 1);
        if (n > limit) return n;
      }
      return n;
    }
    default: return 0;
  }
}

/**
 * Rejection texts the CLI (2.1.273) puts in a denied tool's tool_result (JSONL has no permission_denied frame): the user's rejection,
 * "Permission to use X has been denied…" (rules, don't-ask mode), "Permission for this tool use was denied…" and, without a
 * permission prompt (`-p`), "Claude requested permissions to use X, but you haven't granted it yet."
 */
function isDenialText(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith("The user doesn't want to proceed with this tool use") || /^Permission to use \S+ has been denied/.test(t)
    || t.startsWith('Permission for this tool use was denied') || t.startsWith('Claude requested permissions to ');
}

function attach(s: TranscriptState, I: TranscriptInternals, tx: Tx, toolUseId: string, view: ToolResultView | undefined, denied: boolean,
  o: { keepResult?: boolean } = {}): void {
  const id = I.tools.get(toolUseId);
  const item = id ? get(s, id) : undefined;
  if (!item || item.kind !== 'tool_use') {
    const p = I.pending.get(toolUseId) ?? {};
    if (view && !(o.keepResult && p.view)) p.view = view;
    if (denied) p.denied = true;
    I.pending.set(toolUseId, p);
    return;
  }
  const result = o.keepResult && item.result ? item.result : view ?? item.result;
  const status: ToolItem['status'] = denied || item.status === 'denied' ? 'denied' : view && !o.keepResult ? (view.isError ? 'error' : 'done') : item.status;
  const next: ToolItem = { ...item, status };
  if (result) next.result = result;
  put(s, tx, next);
}

// ---------------------------------------------------------------------------------------------------------------
// result + system frames

function onResult(s: TranscriptState, I: TranscriptInternals, tx: Tx, frame: Obj, ctx: { segmentIndex: number; now: number }): void {
  for (const messageId of I.messages.keys()) finalizeMessage(s, I, tx, messageId, true);
  I.messages.clear();
  I.current.clear();
  I.orphans.clear();
  const c: Ctx = { segmentIndex: ctx.segmentIndex, ts: ctx.now };
  const uuid = str(frame.uuid);
  const id = uuid ?? fallbackId(I, 'result', c);
  const isError = frame.is_error === true;
  const errors = Array.isArray(frame.errors) ? frame.errors.filter((e): e is string => typeof e === 'string' && e.trim() !== '') : [];
  if (isError && errors.length && typeof frame.subtype === 'string' && frame.subtype.startsWith('error')) {
    // e.g. "No conversation found with session ID: …" (TF 3.3)
    const noteId = `${id}:errors`;
    const existing = get(s, noteId);
    put(s, tx, { kind: 'system_note', id: noteId, level: 'error', text: errors.join('\n'), ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex } satisfies NoteItem);
  }
  // A local slash command ends with num_turns 0 and its output as `result` (TF 5.6): when no output frame showed it (the `<synthetic>`
  // assistant frame's local_command_source, an older CLI's replayed user frame or system/local_command_output), the result does.
  const output = typeof frame.result === 'string' ? stripAnsi(frame.result).trim() : '';
  if (frame.num_turns === 0 && !isError && output && I.localOutput !== I.turn) {
    const noteId = `${id}:output`;
    const existingNote = get(s, noteId);
    put(s, tx, { kind: 'system_note', id: noteId, level: 'info', text: truncate(output, MAX_TOOL_RESULT_CHARS).text, ts: existingNote?.ts ?? c.ts, segmentIndex: existingNote?.segmentIndex ?? c.segmentIndex, markdown: true } satisfies NoteItem);
  }
  // A hook's `continue: false` ended the turn (TF 5.3): the wire says only that, in terminal_reason; the hook's stopReason is in the
  // transcript alone (hookAttachment names it on reload).
  const stoppedBy = frame.terminal_reason === 'hook_stopped' ? 'A hook stopped Claude.'
    : frame.terminal_reason === 'stop_hook_prevented' ? 'A Stop hook stopped Claude from continuing.' : undefined;
  if (stoppedBy) {
    const noteId = `${id}:stopped`;
    const existingNote = get(s, noteId);
    put(s, tx, { kind: 'system_note', id: noteId, level: frame.terminal_reason === 'hook_stopped' ? 'warn' : 'info', text: stoppedBy, ts: existingNote?.ts ?? c.ts, segmentIndex: existingNote?.segmentIndex ?? c.segmentIndex } satisfies NoteItem);
  }
  const existing = get(s, id);
  const item: Extract<ChatItem, { kind: 'turn_result' }> = { kind: 'turn_result', id, isError, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex };
  const duration = num(frame.duration_ms);
  const cost = num(frame.total_cost_usd);
  if (duration !== undefined) item.durationMs = duration;
  if (cost !== undefined) item.costUsd = cost;
  put(s, tx, item);
  if (!existing) I.turn++;
}

function onSystemFrame(s: TranscriptState, I: TranscriptInternals, tx: Tx, frame: Obj, ctx: { segmentIndex: number; now: number }): void {
  const c: Ctx = { segmentIndex: ctx.segmentIndex, ts: ctx.now };
  const uuid = str(frame.uuid);
  switch (frame.subtype) {
    case 'permission_denied': {
      const toolUseId = str(frame.tool_use_id);
      if (!toolUseId) return;
      const message = str(frame.message) ?? 'Permission denied';
      attach(s, I, tx, toolUseId, { text: message, isError: true }, true, { keepResult: true });
      return;
    }
    case 'compact_boundary': {
      const meta = isObj(frame.compact_metadata) ? frame.compact_metadata : {};
      compactBoundary(s, I, tx, uuid, num(meta.pre_tokens), c);
      return;
    }
    case 'api_retry': {
      const reuse = I.retry && I.retry.turn === I.turn ? I.retry.id : undefined;
      const id = reuse ?? `retry:${uuid ?? `${c.segmentIndex}:${I.seq++}`}`;
      I.retry = { turn: I.turn, id };
      const attempt = num(frame.attempt);
      const max = num(frame.max_retries);
      const status = num(frame.error_status);
      const text = `Retrying after API error${status ? ` ${status}` : ''}${attempt !== undefined ? ` · attempt ${attempt}${max !== undefined ? ` of ${max}` : ''}` : ''}`;
      const existing = get(s, id);
      put(s, tx, { kind: 'system_note', id, level: 'warn', text, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex } satisfies NoteItem);
      return;
    }
    case 'local_command_output': {
      const content = str(frame.content);
      if (!content) return;
      const inner = (tagContent(content, 'local-command-stdout') ?? content).trim();
      if (!inner) return;
      const id = uuid ?? fallbackId(I, 'note', c);
      const existing = get(s, id);
      put(s, tx, { kind: 'system_note', id, level: 'info', text: truncate(stripAnsi(inner), MAX_TOOL_RESULT_CHARS).text, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex, markdown: true } satisfies NoteItem);
      return;
    }
    case 'model_refusal_fallback':
      refusalFallback(s, I, tx, frame, uuid, c);
      return;
    case 'informational':
      if (str(frame.parent_tool_use_id)) return;
      informationalNote(s, I, tx, { content: frame.content, level: frame.level, preventContinuation: frame.prevent_continuation === true }, uuid, c, { live: true });
      return;
    case 'task_started': {
      // TF 5.8: a foreground Bash or agent gets a started frame with is_backgrounded:false; a send now can move it (TF 5.4, below).
      const taskId = str(frame.task_id);
      const toolUseId = str(frame.tool_use_id);
      if (taskId && toolUseId && frame.is_backgrounded === false) I.foreground.set(taskId, toolUseId);
      return;
    }
    case 'task_updated': {
      const toolUseId = I.foreground.get(str(frame.task_id) ?? '');
      if (!toolUseId || !isObj(frame.patch) || frame.patch.is_backgrounded !== true) return;
      I.foreground.delete(str(frame.task_id)!);
      I.moved.add(toolUseId);
      // An Agent's async_launched result that came first reads moved too.
      const id = I.tools.get(toolUseId);
      const item = id ? get(s, id) : undefined;
      if (item?.kind === 'tool_use' && item.result && !item.result.movedToBackground && movedToBackground(I, toolUseId, item.result.structured)) {
        put(s, tx, { ...item, result: { ...item.result, movedToBackground: true } });
      }
      return;
    }
    case 'task_notification': {
      I.foreground.delete(str(frame.task_id) ?? '');   // a task that ended where it started: nothing left to move
      // A detached call ended (TF 5.4; 2.1.292 sends none for a detach, a fallback): the row reads ended; its `<task-notification>` adds the text.
      const toolUseId = str(frame.tool_use_id);
      if (!toolUseId || !I.detached.has(toolUseId)) return;
      I.detached.delete(toolUseId);
      const completed = frame.status === 'completed';
      attach(s, I, tx, toolUseId, { text: completed ? '' : 'The call ended without a result.', isError: !completed }, false);
      return;
    }
    default:
      return;
  }
}

/** "\n\nOriginal prompt: <prompt>": the tail a UserPromptSubmit block's text ends with (TF 5.3). */
const ORIGINAL_PROMPT_TAIL = /\n+Original prompt: [\s\S]*$/;

/**
 * `system/informational` (TF 5.3), live or its transcript record (same uuid): what the CLI tells the user rather than Claude. A
 * UserPromptSubmit hook's block ("UserPromptSubmit operation blocked by hook:\n<reason>", `prevent_continuation`), a hook's
 * `systemMessage` ("<Event>[:<Tool>] says: <message>", level `notice`), and CLI warnings such as a working directory that vanished
 * mid-session (2.1.284) or thinking another organisation's account cannot use. `warning` and `suggestion` are a warn note, `notice` an info
 * note, `info` is not shown. A blocked prompt ends its turn with a num_turns 0 result carrying the same text: that result adds no second
 * note. Live, the prompt is on screen already (the user item MuxCode drew when it sent it), so the "Original prompt:" tail is cut; the
 * transcript has no record of the prompt, so on reload the tail stays.
 */
function informationalNote(s: TranscriptState, I: TranscriptInternals, tx: Tx, f: { content: unknown; level: unknown; preventContinuation: boolean },
  uuid: string | undefined, c: Ctx, o: { live: boolean }): void {
  if (f.level === 'info') return;
  let text = stripAnsi(str(f.content) ?? '');
  if (o.live && f.preventContinuation) text = text.replace(ORIGINAL_PROMPT_TAIL, '');
  text = text.trim();
  if (!text) return;
  const id = uuid ?? fallbackId(I, 'note', c);
  const existing = get(s, id);
  const level = f.level === 'warning' || f.level === 'suggestion' ? 'warn' : 'info';
  put(s, tx, { kind: 'system_note', id, level, text: truncate(text, MAX_TOOL_RESULT_CHARS).text, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex } satisfies NoteItem);
  if (f.preventContinuation) I.localOutput = I.turn;
}

/**
 * Hook attachments a transcript keeps (TF 5.3), for a reload to show what the live session showed. `hook_system_message` is the record of
 * a live informational notice (same uuid; "<hookName> says: <content>"). `hook_stopped_continuation` names what a hook's `continue:
 * false` said (its `message`, the stopReason), which the live wire never carried: live, the result's terminal_reason made a note of its
 * own. A Stop hook's is an info note, any other hook's a warn note (it cut the turn short).
 */
function hookAttachment(s: TranscriptState, I: TranscriptInternals, tx: Tx, a: Obj, uuid: string | undefined, c: Ctx): void {
  const hook = str(a.hookName)?.trim() || str(a.hookEvent)?.trim() || 'A';
  let text: string;
  let level: NoteItem['level'];
  if (a.type === 'hook_system_message') {
    const content = str(a.content)?.trim();
    if (!content) return;
    text = `${hook} says: ${content}`;
    level = 'info';
  } else if (a.type === 'hook_stopped_continuation') {
    const message = str(a.message)?.trim();
    text = `${hook} hook stopped Claude${message ? `: ${message}` : '.'}`;
    level = a.hookEvent === 'Stop' || hook === 'Stop' ? 'info' : 'warn';
  } else {
    return;
  }
  const id = uuid ?? fallbackId(I, 'note', c);
  const existing = get(s, id);
  put(s, tx, { kind: 'system_note', id, level, text: truncate(stripAnsi(text), MAX_TOOL_RESULT_CHARS).text, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex } satisfies NoteItem);
}

/**
 * `system/model_refusal_fallback` (TF 5.3): the refused partial and its tombstoned tool results were retracted (evicted here, idempotent
 * with an earlier `supersedes`), and the turn is retried on `fallback_model`. A retry of the main thread (`scope` 'session' or absent)
 * adds one info note so the reader knows why output disappeared and another model answers.
 */
function refusalFallback(s: TranscriptState, I: TranscriptInternals, tx: Tx, frame: Obj, uuid: string | undefined, c: Ctx): void {
  retract(s, I, tx, frame.retracted_message_uuids);
  if (frame.scope === 'local') return;
  const fallback = str(frame.fallback_model);
  const content = str(frame.content)?.trim();
  const text = content || (fallback ? `The response was declined and is retried with ${fallback}` : '');
  if (!text) return;
  const id = uuid ?? fallbackId(I, 'note', c);
  const existing = get(s, id);
  put(s, tx, { kind: 'system_note', id, level: 'info', text: truncate(text, MAX_TOOL_RESULT_CHARS).text, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex } satisfies NoteItem);
}

function compactBoundary(s: TranscriptState, I: TranscriptInternals, tx: Tx, uuid: string | undefined, preTokens: number | undefined, c: Ctx): void {
  const id = uuid ?? fallbackId(I, 'compact', c);
  const existing = get(s, id);
  const item: Extract<ChatItem, { kind: 'compact_boundary' }> = { kind: 'compact_boundary', id, ts: existing?.ts ?? c.ts, segmentIndex: existing?.segmentIndex ?? c.segmentIndex };
  if (preTokens !== undefined) item.preTokens = preTokens;
  put(s, tx, item);
}
