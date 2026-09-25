// What one sub-agent is doing right now, folded from its own transcript (docs/ARCHITECTURE.md §5.8; TF 5.8). Pure: no node imports,
// no clock (records carry their `timestamp`; the view takes `now`). Decoding is lenient: unknown record types, blocks and fields are
// ignored, and malformed values never throw.
//
// Why a transcript fold and not the live frames: a workflow agent surfaces on the wire ONLY as `workflow_progress` prose, which the
// CLI leaves out of its 10 s throttled batches, and a terminal session gets no frames at all (TF 5.8). Every agent, though, writes
// `subagents/agent-<agentId>.jsonl` (a workflow agent under `subagents/workflows/<runId>/`) as it works, with the main chain-record
// shape, `isSidechain:true` and the agentId on every record. The main-side watcher (src/main/sessions/agentActivity.ts) tails those
// files and feeds this fold one record at a time.
//
// What the records show (verified on 2.1.2xx sub-agent transcripts): each content block is its own `assistant` record sharing
// message.id, with `stop_reason` `tool_use` on a call and null on a thinking or text block that is not the last; a tool call is an
// assistant `tool_use` record, then a `user` record with its `tool_result` once the tool finished — so an open tool_use is "running
// this tool now", and running with none open is "thinking". Most results carry no `toolUseResult` (the structured copy the main
// transcript has; Bash results sometimes do), so every preview works from the input and the result text alone and uses the
// structured copy only when it is there. An agent ends with a text record whose `stop_reason` is `end_turn`; a workflow agent with
// its `StructuredOutput` call (a `structured_output` attachment, then the call's result); and one that hit an API error or a usage
// limit with the CLI's synthetic `isApiErrorMessage` record, the only one whose `stop_reason` is `stop_sequence` (TF 4.2) — it is
// over either way, and the task list says whether it failed.
//
// Everything a view receives is capped: the preview is at most PREVIEW_MAX_LINES short lines, `recent` at most AGENT_RECENT_MAX
// calls, and nothing keeps a tool's input or result once the call has closed and stopped being the one on screen.
//
// The fold is all transcript: a WebFetch preview has the URL, the prompt and the result's text (TF 5.16), never a picture of the page,
// and a Read preview the range, never the file's lines. Main adds those to a COPY of each view it emits (`snapshot`, `content`;
// ARCHITECTURE §5.8f, src/main/sessions/agentActivity.ts), so this file stays pure and a phone's projection can drop them.

import { siteOf } from '../browser';
import { ACTIVITY_TEXT_MAX, toolActivityText } from './mission';
import { testSummary, type TestSummary } from './testSummary';
import {
  bashOutput, editHunks, patchStats, relativePath, replacementDiff, toolMeta, toolTarget, type Hunk, type StringDiff, type ToolItem,
} from './tools';

export type AgentActivityState = 'tool' | 'thinking' | 'idle' | 'done';
export type AgentToolStatus = 'running' | 'ok' | 'error' | 'denied';

// ---- Monitor enrichments (ARCHITECTURE §5.8f): what main adds to a view, never the fold ------------------------------------------

/** Where MuxCode's own picture of a WebFetch page stands (main/agents/PageSnapshots.ts). */
export type PageSnapshotState = 'loading' | 'ready' | 'blocked' | 'failed';
/**
 * Why there is no picture. blocked: `off` (Settings › Show fetched pages), `local` (a loopback or local-network host: the URL itself,
 * a redirect to one, or a DNS answer that is one), `scheme` (not http/https), `approval` (the call may still be
 * waiting for the owner's approval, so MuxCode waits until the fetch is allowed). failed: `timeout` (nothing painted in time),
 * `not-page` (a download, a PDF: not a web page), `blank` (nothing painted without scripts), `crashed`, `skipped` (too many pages at
 * once), `error` (DNS, TLS, connection).
 */
export type PageSnapshotReason =
  | 'off' | 'local' | 'scheme' | 'approval'
  | 'timeout' | 'not-page' | 'blank' | 'crashed' | 'skipped' | 'error';
export interface PageSnapshotRef {
  state: PageSnapshotState;
  /** blocked and failed only. */
  reason?: PageSnapshotReason;
  /** The capture's id (32 lowercase hex) once one was started. */
  id?: string;
  /** ready only: the image (main: muxcode-image://snapshot/<id>.jpg; the dev mock: a data:image URL) and its pixel size. */
  src?: string;
  width?: number;
  height?: number;
}

/** A Read's lines from disk around the range it asked for (main only), or why they are not shown. */
export type ReadContent =
  | { state: 'lines'; firstLine: number; lines: string[]; totalLines: number; truncated?: true }
  | { state: 'hidden'; reason: 'secret' | 'outside' | 'binary' | 'large' | 'unreadable' };

/** One link a WebSearch returned. `domain`: the host without "www.". */
export interface WebSearchHit { title: string; url: string; domain: string }

/** Grep's output_mode as the call asked for it. */
export type GrepMode = 'content' | 'files_with_matches' | 'count';

/** One tool call of an agent, as its row in the recent list. */
export interface AgentToolCall {
  toolUseId: string;
  /** The CLI tool name: Edit, Bash, Read, mcp__linear__get_issue. */
  tool: string;
  /** toolTarget: the path (relative to the agent's cwd), command, pattern or URL, one line, capped. */
  target: string;
  status: AgentToolStatus;
  /** When the call was made (its tool_use record), and when its result came back. Epoch ms. */
  at: number;
  endedAt?: number;
}

/**
 * What a mini-monitor draws for the call on screen. Built from the call's input, then refined from its result when it lands.
 * `truncated` means lines were left out or cut to PREVIEW_LINE_CHARS.
 */
export type AgentToolPreview =
  | { kind: 'edit'; path: string; hunks: Hunk[]; additions: number; deletions: number; truncated?: true }
  | {
    kind: 'bash'; command: string; description?: string;
    /** The last PREVIEW_OUTPUT_LINES lines of what it printed (once it finished); `outputLines` counts all of them. */
    output?: string; outputLines?: number; stderr?: true; truncated?: true;
    /** The test run this command printed, when its output ends with a runner's summary (testSummary). */
    test?: TestSummary;
  }
  | {
    kind: 'read'; path: string; startLine?: number; endLine?: number; totalLines?: number;
    /** Main only (§5.8f): the file's lines on disk, or why not. Never sent to a phone. */
    content?: ReadContent;
  }
  | {
    kind: 'search'; tool: 'Grep' | 'Glob'; pattern: string; glob?: string; path?: string;
    /** Grep only, when the input names one. */
    mode?: GrepMode;
    /** toolMeta's wording, once it finished: "3 matches", "12 files", "0 matches". */
    meta?: string;
    /** The first result lines (paths relative to the cwd, or matching lines). */
    lines?: string[]; truncated?: true;
  }
  | {
    kind: 'web';
    /** The URL as the call gave it, capped to WEB_URL_MAX. */
    url: string;
    /** Its host without "www."; '' when it does not parse. */
    domain: string;
    /** https: (the address bar's lock). */
    secure: boolean;
    /** What Claude asked of the page (input.prompt), one line, capped to WEB_PROMPT_CHARS. */
    prompt?: string;
    /** Once the result landed (not when denied): its text as plain text (markdown marks removed), at most WEB_RESULT_LINES lines and
     *  WEB_RESULT_CHARS characters. For an error, the error text without <tool_use_error> tags. */
    result?: string;
    /** HTTP status when the result says one (toolUseResult.code, "The server returned HTTP 404", a redirect's "Status: 301"). */
    status?: number;
    /** A cross-host redirect the CLI reported instead of following it (REDIRECT DETECTED): the target's host. */
    redirect?: string;
    truncated?: true;
    /** Main only (§5.8f): MuxCode's own picture of the page. Absent: nobody asked (the fold alone, the mock without it, a phone). */
    snapshot?: PageSnapshotRef;
  }
  | {
    kind: 'websearch';
    query: string;
    /** input.allowed_domains / blocked_domains, at most WEBSEARCH_DOMAINS_MAX each, each ≤ 100 chars. */
    allowedDomains?: string[]; blockedDomains?: string[];
    /** Once the result landed (status ok): the links, in order, deduped by url, http(s) only, at most WEBSEARCH_RESULTS_MAX. */
    results?: WebSearchHit[];
    /** All distinct links before the cap. */
    count?: number;
    truncated?: true;
  };

/** The call a monitor shows: the newest open one while the agent is in a tool, else the one that finished last (with its result). */
export interface AgentCurrentTool extends AgentToolCall {
  /** toolActivityText: "bash npm test -- sync", "edit src/app.ts". */
  text: string;
  preview?: AgentToolPreview;
}

export interface AgentActivity {
  agentId: string;
  /** The workflow run whose dir holds the transcript (`subagents/workflows/<runId>/`); absent for an Agent-tool sub-agent. */
  runId?: string;
  /**
   * `tool`: a tool call is open. `thinking`: no call open, not finished, and a record came in the last AGENT_IDLE_MS. `idle`: no record
   * for that long (a stalled agent, or one whose process is gone — the BackgroundTask's status says which). `done`: it ended its turn.
   */
  state: AgentActivityState;
  current?: AgentCurrentTool;
  /** The newest AGENT_RECENT_MAX calls, oldest first. */
  recent: AgentToolCall[];
  /** The newest record's timestamp. Epoch ms. */
  updatedAt: number;
  /** The newest test run a Bash call of this agent printed, and when its result came back. */
  testSummary?: TestSummary & { at: number };
}

/** Calls kept in `recent`. */
export const AGENT_RECENT_MAX = 12;
/** No record for this long and no call open reads `idle`: the CLI's own sub-agent stall watchdog (TF 5.8, `jr=180000`). */
export const AGENT_IDLE_MS = 180_000;
/** Diff and output lines a preview keeps, and the characters of each. */
export const PREVIEW_MAX_LINES = 24;
export const PREVIEW_LINE_CHARS = 200;
/** Output lines a Bash preview keeps (its tail) and result lines a search preview keeps (its head). */
export const PREVIEW_OUTPUT_LINES = 16;
/** 16 fills the stage's 18 rows under a search's pattern and count rows. */
export const PREVIEW_RESULT_LINES = 16;
/** A WebFetch preview's caps: the URL, the prompt (one line), and the result excerpt. */
export const WEB_URL_MAX = 2048;
export const WEB_PROMPT_CHARS = 400;
export const WEB_RESULT_CHARS = 1200;
export const WEB_RESULT_LINES = 16;
/** A WebSearch preview's caps: links kept, each title and url, and each allowed / blocked domain list. */
export const WEBSEARCH_RESULTS_MAX = 10;
export const WEBSEARCH_TITLE_CHARS = 160;
export const WEBSEARCH_URL_CHARS = 300;
export const WEBSEARCH_DOMAINS_MAX = 8;
/** A Read preview's lines from disk (§5.8f): the window, the characters of each line, and the lines shown above the range. */
export const READ_WINDOW_LINES = 40;
export const READ_LINE_CHARS = 160;
export const READ_CONTEXT_BEFORE = 3;

/**
 * The lines a Read preview shows from a file of `totalLines`: from READ_CONTEXT_BEFORE lines above the range (or line 1) for
 * READ_WINDOW_LINES lines, clamped to the file. Near the end of the file the window starts higher so that it is still full (a read of
 * a short file's last lines shows the whole file, not a half-empty editor). `last < first` for an empty file.
 */
export function readWindowRange(startLine: number | undefined, totalLines: number): { first: number; last: number } {
  const above = startLine && startLine > 1 ? Math.max(1, startLine - READ_CONTEXT_BEFORE) : 1;
  const first = Math.max(1, Math.min(above, totalLines - READ_WINDOW_LINES + 1));
  const last = Math.min(totalLines, first + READ_WINDOW_LINES - 1);
  return { first, last };
}
/** A command is shown up to this many lines. */
const COMMAND_MAX_LINES = 4;
/** Result text read per tool result: a Read of a large file is 200 KB, and a preview needs a few lines of it. */
const RESULT_SCAN_CHARS = 256 * 1024;
/** Open calls kept (a parallel batch is a handful); an agent that died mid-batch cannot grow this. */
const MAX_OPEN = 32;
/**
 * Record uuids remembered, so a record read twice is applied once: the watcher's seed overlaps the first bytes its tail delivers
 * (a few records), and a file replaced on disk is read again from the start (the CLI only appends, so that is not expected).
 */
const SEEN_MAX = 1024;
/** Tools that are how an agent returns its result, not activity (a workflow agent's final answer). */
const FINAL_TOOLS: ReadonlySet<string> = new Set(['StructuredOutput']);

type Obj = Record<string, unknown>;

interface OpenCall { call: AgentToolCall; name: string; input: unknown }

/** The fold's state for one agent. Opaque to callers: build it with createAgentActivityFold, read it with agentActivityView. */
export interface AgentActivityFold {
  readonly agentId: string;
  readonly runId?: string;
  cwd?: string;
  updatedAt: number;
  done: boolean;
  open: Map<string, OpenCall>;
  recent: AgentToolCall[];
  current?: AgentCurrentTool;
  testSummary?: TestSummary & { at: number };
  finals: Set<string>;
  seen: Set<string>;
  seenOrder: string[];
}

export interface AgentActivityOptions {
  /** A line diff for Edit previews. The desktop passes a Myers diff; the default replaces the whole block (tools.replacementDiff). */
  stringDiff?: StringDiff;
}

export function createAgentActivityFold(agentId: string, runId?: string): AgentActivityFold {
  return {
    agentId, ...(runId ? { runId } : {}), updatedAt: 0, done: false, open: new Map(), recent: [], finals: new Set(), seen: new Set(), seenOrder: [],
  };
}

/**
 * Folds one parsed record of the agent's transcript. Returns whether anything a view shows changed. Re-applying a record with the
 * same uuid is a no-op; records are expected in file order (the transcript is append-only).
 */
export function applyAgentRecord(f: AgentActivityFold, record: unknown, o: AgentActivityOptions = {}): boolean {
  if (!isObj(record)) return false;
  const type = record.type;
  if (type !== 'assistant' && type !== 'user' && type !== 'attachment') return false;
  const attachment = type === 'attachment' && isObj(record.attachment) ? record.attachment.type : undefined;
  // An agent writes a token reminder after nearly every call: attachments other than these two are not activity (and cost no dedupe slot).
  if (type === 'attachment' && attachment !== 'structured_output' && attachment !== 'queued_command') return false;
  const uuid = str(record.uuid);
  if (uuid) {
    if (f.seen.has(uuid)) return false;
    remember(f, uuid);
  }
  const ts = parseTs(record.timestamp) ?? f.updatedAt;
  const cwd = str(record.cwd);
  if (cwd) f.cwd = cwd;
  const touch = () => {
    if (ts > f.updatedAt) f.updatedAt = ts;
  };

  if (type === 'attachment') {
    touch();
    // `structured_output`: a workflow agent's final answer, written just before its StructuredOutput call returns.
    // `queued_command`: a message sent to the agent while it worked (SendMessage): it has more to do.
    f.done = attachment === 'structured_output';
    return true;
  }

  const message = isObj(record.message) ? record.message : undefined;
  if (!message) return false;

  if (type === 'assistant') {
    touch();
    const blocks = Array.isArray(message.content) ? message.content.filter(isObj) : [];
    let calls = 0;
    for (const b of blocks) {
      if (b.type !== 'tool_use' && b.type !== 'server_tool_use' && b.type !== 'mcp_tool_use') continue;
      const id = str(b.id);
      if (!id) continue;
      calls++;
      openCall(f, id, str(b.name) ?? 'tool', b.input, ts, o);
    }
    const stop = message.stop_reason;
    // `stop_sequence`: the synthetic API-error record (TF 4.2); it ends the agent as `end_turn` does. A mid-message block (null)
    // means it is still working.
    if (calls > 0) f.done = false;
    else if ((stop === 'end_turn' || stop === 'stop_sequence') && f.open.size === 0) f.done = true;
    else if (blocks.length > 0 && record.isApiErrorMessage !== true) f.done = false;
    return true;
  }

  // user: tool results, or a prompt (the agent's first message, or one sent to it later)
  const content = message.content;
  const results = Array.isArray(content) ? content.filter((b): b is Obj => isObj(b) && b.type === 'tool_result') : [];
  if (results.length > 0) {
    // Any result is a sign of life for the idle clock, even one for a call from before the watcher's window.
    const before = f.updatedAt;
    touch();
    let changed = f.updatedAt !== before;
    for (const r of results) {
      const id = str(r.tool_use_id);
      if (!id) continue;
      const text = resultText(r.content);
      const isError = r.is_error === true;
      // Denials, as the transcript reducer tells them (reducer.ts isDenialText): the record's toolDenialKind, or the CLI's own texts.
      const denied = isError && (typeof record.toolDenialKind === 'string' || isDenialText(text));
      const structured = results.length === 1 ? record.toolUseResult : undefined;
      if (closeCall(f, id, { text, isError, structured }, denied, ts, o)) changed = true;
    }
    return changed;
  }
  const prompt = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(isObj).map((b) => str(b.text) ?? '').join('\n') : '';
  const trimmed = prompt.trim();
  if (!trimmed) return false;
  touch();
  if (trimmed === '[Request interrupted by user]' || trimmed === '[Request interrupted by user for tool use]') {
    // Interrupted: nothing it had open will return, and it stops here.
    for (const [id, open] of f.open) settle(f, id, open, 'error', ts);
    f.open.clear();
    f.done = true;
    return true;
  }
  f.done = false;
  return true;
}

/** The view of the fold at `now` (the state `idle` is time-based). Fresh objects: the fold keeps its own. */
export function agentActivityView(f: AgentActivityFold, now: number): AgentActivity {
  const state: AgentActivityState = f.open.size > 0 ? 'tool' : f.done ? 'done' : now - f.updatedAt >= AGENT_IDLE_MS ? 'idle' : 'thinking';
  const out: AgentActivity = { agentId: f.agentId, state, recent: f.recent.map((c) => ({ ...c })), updatedAt: f.updatedAt };
  if (f.runId) out.runId = f.runId;
  if (f.current) out.current = { ...f.current };
  if (f.testSummary) out.testSummary = { ...f.testSummary };
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// calls

function openCall(f: AgentActivityFold, id: string, name: string, input: unknown, ts: number, o: AgentActivityOptions): void {
  if (FINAL_TOOLS.has(name)) {
    f.finals.add(id);
    return;
  }
  if (f.open.has(id) || f.recent.some((c) => c.toolUseId === id)) return;
  const item = toolItem(id, name, input);
  const call: AgentToolCall = { toolUseId: id, tool: name, target: clip(oneLine(toolTarget(item, f.cwd)), ACTIVITY_TEXT_MAX), status: 'running', at: ts };
  f.recent.push(call);
  if (f.recent.length > AGENT_RECENT_MAX) f.recent.splice(0, f.recent.length - AGENT_RECENT_MAX);
  f.open.set(id, { call, name, input });
  if (f.open.size > MAX_OPEN) {
    const oldest = f.open.keys().next().value;
    if (oldest !== undefined) f.open.delete(oldest);
  }
  f.current = current(f, call, item, o);
}

interface ResultIn { text: string; isError: boolean; structured: unknown }

function closeCall(f: AgentActivityFold, id: string, r: ResultIn, denied: boolean, ts: number, o: AgentActivityOptions): boolean {
  if (f.finals.has(id)) {
    f.finals.delete(id);
    if (!r.isError) f.done = true;
    return !r.isError;
  }
  const open = f.open.get(id);
  const row = open?.call ?? f.recent.find((c) => c.toolUseId === id);
  if (!row || row.status !== 'running') return false;   // a call from before the seed's window, or already closed
  const status: AgentToolStatus = denied ? 'denied' : r.isError ? 'error' : 'ok';
  row.status = status;
  row.endedAt = ts;
  f.open.delete(id);
  const item = toolItem(id, open?.name ?? row.tool, open?.input ?? {}, { text: r.text, isError: r.isError, structured: r.structured }, status);
  let summary: TestSummary | undefined;
  if (item.name === 'Bash' && status !== 'denied') {
    summary = testSummary(bashOutput(item).text);
    if (summary) f.testSummary = { ...summary, at: ts };
  }
  if (f.open.size > 0) {
    // Still in a tool: the monitor stays on the newest open call (the one that just closed goes back to being a recent row).
    if (!f.current || !f.open.has(f.current.toolUseId)) {
      const newest = [...f.open.values()].pop()!;
      f.current = current(f, newest.call, toolItem(newest.call.toolUseId, newest.name, newest.input), o);
    }
  } else {
    // The last call to finish is what the monitor shows until the next one opens: its diff, its output, its test run.
    f.current = current(f, row, item, o, summary);
  }
  return true;
}

/** Closes an open call without a result (an interrupt). */
function settle(f: AgentActivityFold, id: string, open: OpenCall, status: AgentToolStatus, ts: number): void {
  open.call.status = status;
  open.call.endedAt = ts;
  if (f.current?.toolUseId === id) f.current = { ...f.current, status, endedAt: ts };
}

function current(f: AgentActivityFold, call: AgentToolCall, item: ToolItem, o: AgentActivityOptions, test?: TestSummary): AgentCurrentTool {
  const out: AgentCurrentTool = { ...call, text: toolActivityText(item.name, item.input) };
  const preview = previewOf(item, f.cwd, o, test);
  if (preview) out.preview = preview;
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// previews

function previewOf(item: ToolItem, cwd: string | undefined, o: AgentActivityOptions, test?: TestSummary): AgentToolPreview | undefined {
  const i: Obj = isObj(item.input) ? item.input : {};
  switch (item.name) {
    case 'Edit':
    case 'MultiEdit':
    case 'Write': {
      // A failed or denied edit keeps the change it attempted: the call's status says it did not land.
      const hunks = editHunks(item, o.stringDiff ?? replacementDiff);
      const { additions, deletions } = patchStats(hunks);
      const capped = capHunks(hunks);
      const out: AgentToolPreview = { kind: 'edit', path: relativePath(str(i.file_path) ?? '', cwd), hunks: capped.hunks, additions, deletions };
      if (capped.truncated) out.truncated = true;
      return out;
    }
    case 'Bash': {
      const lines = (str(i.command) ?? '').replace(/\s+$/, '').split('\n');
      let truncated = lines.length > COMMAND_MAX_LINES;
      const command = lines.slice(0, COMMAND_MAX_LINES).map((l) => {
        const c = clip(l, PREVIEW_LINE_CHARS);
        if (c !== l) truncated = true;
        return c;
      }).join('\n');
      const out: Extract<AgentToolPreview, { kind: 'bash' }> = { kind: 'bash', command };
      const description = str(i.description)?.trim();
      if (description) out.description = clip(oneLine(description), ACTIVITY_TEXT_MAX);
      if (item.result && item.status !== 'denied') {
        const result = bashOutput(item);
        const all = result.text === '' ? [] : result.text.split('\n');
        out.outputLines = all.length;
        if (all.length > 0) {
          const tail = all.slice(-PREVIEW_OUTPUT_LINES).map((l) => {
            const c = clip(l, PREVIEW_LINE_CHARS);
            if (c !== l) truncated = true;
            return c;
          });
          if (all.length > PREVIEW_OUTPUT_LINES) truncated = true;
          out.output = tail.join('\n');
        }
        if (result.stderr) out.stderr = true;
        if (test) out.test = test;
      }
      if (truncated) out.truncated = true;
      return out;
    }
    case 'Read': {
      const out: Extract<AgentToolPreview, { kind: 'read' }> = { kind: 'read', path: relativePath(str(i.file_path) ?? str(i.path) ?? '', cwd) };
      const offset = num(i.offset);
      const limit = num(i.limit);
      if (offset !== undefined && offset >= 1) out.startLine = Math.floor(offset);
      if (limit !== undefined && limit >= 1) out.endLine = (out.startLine ?? 1) + Math.floor(limit) - 1;
      if (item.status === 'done') readRange(item, out);
      return out;
    }
    case 'WebFetch':
      return webPreview(item, i);
    case 'WebSearch':
      return webSearchPreview(item, i);
    case 'Grep':
    case 'Glob': {
      const out: Extract<AgentToolPreview, { kind: 'search' }> = { kind: 'search', tool: item.name, pattern: clip(oneLine(str(i.pattern) ?? ''), PREVIEW_LINE_CHARS) };
      const glob = str(i.glob);
      if (glob) out.glob = clip(glob, PREVIEW_LINE_CHARS);
      const where = str(i.path);
      if (where) out.path = relativePath(where, cwd);
      if (item.name === 'Grep' && GREP_MODES.has(i.output_mode as GrepMode)) out.mode = i.output_mode as GrepMode;
      if (item.result && item.status === 'done') {
        const meta = toolMeta(item).text;
        if (meta) out.meta = meta;
        const lines = (item.result.text ?? '').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l !== '');
        const body = /^(Found \d+ |No (?:matches|files) found)/i.test(lines[0] ?? '') ? lines.slice(1) : lines;
        if (body.length > 0) {
          let truncated = body.length > PREVIEW_RESULT_LINES;
          out.lines = body.slice(0, PREVIEW_RESULT_LINES).map((l) => {
            const rel = relativePath(l, cwd);
            const c = clip(rel, PREVIEW_LINE_CHARS);
            if (c !== rel) truncated = true;
            return c;
          });
          if (truncated) out.truncated = true;
        }
      }
      return out;
    }
    default:
      return undefined;
  }
}

/** Hunks cut to PREVIEW_MAX_LINES lines of PREVIEW_LINE_CHARS; a hunk cut short counts only the lines it kept. */
function capHunks(hunks: readonly Hunk[]): { hunks: Hunk[]; truncated: boolean } {
  const out: Hunk[] = [];
  let budget = PREVIEW_MAX_LINES;
  let truncated = false;
  for (const h of hunks) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    const kept = h.lines.slice(0, budget).map((l) => {
      const c = clip(l, PREVIEW_LINE_CHARS);
      if (c !== l) truncated = true;
      return c;
    });
    if (kept.length < h.lines.length) truncated = true;
    budget -= kept.length;
    out.push({
      oldStart: h.oldStart, newStart: h.newStart, lines: kept,
      oldLines: kept.filter((l) => !l.startsWith('+')).length, newLines: kept.filter((l) => !l.startsWith('-')).length,
    });
  }
  return { hunks: out, truncated };
}

/**
 * The lines a Read returned: the structured `file` when the record carries one, else the numbered lines of the result text
 * (`     12\t…`, or `12→…` on CLIs that print an arrow).
 */
function readRange(item: ToolItem, out: Extract<AgentToolPreview, { kind: 'read' }>): void {
  const s = isObj(item.result?.structured) ? item.result.structured : undefined;
  const file = s && isObj(s.file) ? s.file : undefined;
  const start = num(file?.startLine);
  const lines = num(file?.numLines);
  const total = num(file?.totalLines);
  if (start !== undefined && lines !== undefined) {
    out.startLine = start;
    out.endLine = lines > 0 ? start + lines - 1 : start;
    if (total !== undefined) out.totalLines = total;
    return;
  }
  let first: number | undefined;
  let last: number | undefined;
  for (const m of (item.result?.text ?? '').matchAll(/^[ \t]*(\d+)(?:\t|→)/gm)) {
    const at = Number(m[1]);
    first ??= at;
    last = at;
  }
  if (first !== undefined && last !== undefined && last >= first) {
    out.startLine = first;
    out.endLine = last;
  }
}

const GREP_MODES: ReadonlySet<GrepMode> = new Set<GrepMode>(['content', 'files_with_matches', 'count']);
/** Characters of a WebFetch result read before the excerpt is cut: far more than WEB_RESULT_CHARS, far less than a page. */
const WEB_SCAN_CHARS = 16 * 1024;

/**
 * WebFetch (TF 5.16): input { url, prompt }; the result is the small model's answer about the page (markdown), or the CLI's own text
 * for an HTTP error ("The server returned HTTP 404 Not Found.") or a cross-host redirect ("REDIRECT DETECTED: …", "Status: 301 …").
 * The structured copy { code, result, … } is used when the record has one (sub-agent records usually do not).
 */
function webPreview(item: ToolItem, i: Obj): Extract<AgentToolPreview, { kind: 'web' }> {
  const url = clip((str(i.url) ?? '').trim(), WEB_URL_MAX);
  const out: Extract<AgentToolPreview, { kind: 'web' }> = { kind: 'web', url, domain: siteOf(url) ?? '', secure: /^https:/i.test(url) };
  const prompt = clip(oneLine(str(i.prompt) ?? ''), WEB_PROMPT_CHARS);
  if (prompt) out.prompt = prompt;
  if (!item.result || item.status === 'denied' || item.status === 'running') return out;
  const s = isObj(item.result.structured) ? item.result.structured : undefined;
  const text = stripToolUseError(str(s?.result) ?? item.result.text ?? '');
  const head = text.trimStart();
  const redirected = head.startsWith('REDIRECT DETECTED');
  const code = num(s?.code)
    ?? matchNumber(/^The server returned HTTP (\d{3})\b/.exec(head))
    ?? (redirected ? matchNumber(/^\s*Status:\s*(\d{3})\b/m.exec(head)) : undefined);
  if (code !== undefined && Number.isInteger(code) && code >= 100 && code <= 599) out.status = code;
  if (redirected) {
    const target = /^Redirect URL[^:\n]*:\s*(\S+)/m.exec(head)?.[1];
    const host = target ? siteOf(target) : undefined;
    if (host) out.redirect = host;
  }
  const excerpt = webExcerpt(text);
  out.result = excerpt.text;
  if (excerpt.truncated) out.truncated = true;
  return out;
}

/**
 * WebSearch (TF 5.16): input { query, allowed_domains?, blocked_domains? }. The result text is `Web search results for query: "…"`,
 * then per entry a commentary paragraph, `Links: [{"title","url"},…]` or `No links found.`; the structured copy has
 * `results: (string | { tool_use_id, content: {title,url}[] })[]`. Links are kept in order, http(s) only, once per url.
 */
function webSearchPreview(item: ToolItem, i: Obj): Extract<AgentToolPreview, { kind: 'websearch' }> {
  const out: Extract<AgentToolPreview, { kind: 'websearch' }> = { kind: 'websearch', query: clip(oneLine(str(i.query) ?? ''), PREVIEW_LINE_CHARS) };
  const allowed = domainList(i.allowed_domains);
  if (allowed) out.allowedDomains = allowed;
  const blocked = domainList(i.blocked_domains);
  if (blocked) out.blockedDomains = blocked;
  if (!item.result || item.status !== 'done') return out;
  const s = isObj(item.result.structured) ? item.result.structured : undefined;
  const raw: { title: unknown; url: unknown }[] = [];
  if (Array.isArray(s?.results)) {
    for (const entry of s.results) {
      if (!isObj(entry) || !Array.isArray(entry.content)) continue;
      for (const link of entry.content) if (isObj(link)) raw.push({ title: link.title, url: link.url });
    }
  } else {
    for (const line of (item.result.text ?? '').split('\n')) {
      const m = /^\s*Links:\s*(.*)$/.exec(line);
      if (m) raw.push(...linksOf(m[1]!));
    }
  }
  const seen = new Set<string>();
  const hits: WebSearchHit[] = [];
  for (const r of raw) {
    const url = typeof r.url === 'string' ? r.url.trim() : '';
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    const domain = siteOf(url);
    if (!domain) continue;
    seen.add(url);
    const title = clip(oneLine(typeof r.title === 'string' ? r.title : ''), WEBSEARCH_TITLE_CHARS);
    hits.push({ title: title || domain, url: clip(url, WEBSEARCH_URL_CHARS), domain });
  }
  out.results = hits.slice(0, WEBSEARCH_RESULTS_MAX);
  out.count = hits.length;
  if (hits.length > WEBSEARCH_RESULTS_MAX) out.truncated = true;
  return out;
}

/** The array after "Links: ", or, when it does not parse (cut short), every complete {"title","url"} pair in it. */
function linksOf(json: string): { title: unknown; url: unknown }[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter(isObj).map((l) => ({ title: l.title, url: l.url })) : [];
  } catch {
    const out: { title: unknown; url: unknown }[] = [];
    for (const m of json.matchAll(/"title":"((?:[^"\\]|\\.)*)","url":"((?:[^"\\]|\\.)*)"/g)) {
      out.push({ title: jsonUnescape(m[1]!), url: jsonUnescape(m[2]!) });
    }
    return out;
  }
}

function jsonUnescape(s: string): string | undefined {
  try {
    const v: unknown = JSON.parse(`"${s}"`);
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

function domainList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((d): d is string => typeof d === 'string' && d.trim() !== '').slice(0, WEBSEARCH_DOMAINS_MAX).map((d) => clip(d.trim(), 100));
  return out.length > 0 ? out : undefined;
}

function stripToolUseError(text: string): string {
  return text.replace(/<\/?tool_use_error>/g, '');
}

function matchNumber(m: RegExpExecArray | null): number | undefined {
  return m ? Number(m[1]) : undefined;
}

/**
 * A WebFetch result as a few plain lines: markdown marks removed (plainText), runs of blank lines folded, at most WEB_RESULT_LINES
 * lines of PREVIEW_LINE_CHARS and WEB_RESULT_CHARS in all.
 */
function webExcerpt(text: string): { text: string; truncated: boolean } {
  let truncated = text.length > WEB_SCAN_CHARS;
  const body = plainText(truncated ? text.slice(0, WEB_SCAN_CHARS) : text).replace(/\n{3,}/g, '\n\n').trim();
  const all = body === '' ? [] : body.split('\n');
  if (all.length > WEB_RESULT_LINES) truncated = true;
  const lines = all.slice(0, WEB_RESULT_LINES).map((l) => {
    const c = clip(l, PREVIEW_LINE_CHARS);
    if (c !== l) truncated = true;
    return c;
  });
  const joined = lines.join('\n');
  const capped = clip(joined, WEB_RESULT_CHARS);
  if (capped !== joined) truncated = true;
  return { text: capped, truncated };
}

/**
 * Markdown as plain text, for the few marks a model's answer uses: code fences dropped, heading marks, links and images to their
 * text, bold and inline code unwrapped, list bullets as "• ". Everything else is left as it is.
 */
function plainText(markdown: string): string {
  return markdown.split(/\r?\n/)
    .filter((l) => !/^\s*```/.test(l))
    .map((l) => l
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^(\s*)[-*+]\s+/, '$1• ')
      .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/__([^_\n]+)__/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1'))
    .join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// helpers

function toolItem(id: string, name: string, input: unknown, result?: ResultIn, status?: AgentToolStatus): ToolItem {
  const item: ToolItem = {
    kind: 'tool_use', id, toolUseId: id, name, input: input === undefined ? {} : input, ts: 0, segmentIndex: 0,
    status: status === undefined || status === 'running' ? 'running' : status === 'ok' ? 'done' : status,
  };
  if (result) {
    item.result = { text: result.text, isError: result.isError };
    if (result.structured !== undefined) item.result.structured = result.structured;
  }
  return item;
}

function resultText(content: unknown): string {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const b of content) {
      if (typeof b === 'string') parts.push(b);
      else if (isObj(b) && b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
      else if (isObj(b) && b.type === 'image') parts.push('[image]');
    }
    text = parts.join('\n');
  }
  return text.length > RESULT_SCAN_CHARS ? text.slice(0, RESULT_SCAN_CHARS) : text;
}

function isDenialText(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith("The user doesn't want to proceed with this tool use") || /^Permission to use \S+ has been denied/.test(t)
    || t.startsWith('Permission for this tool use was denied') || t.startsWith('Claude requested permissions to ');
}

function remember(f: AgentActivityFold, uuid: string): void {
  f.seen.add(uuid);
  f.seenOrder.push(uuid);
  if (f.seenOrder.length > SEEN_MAX) {
    const drop = f.seenOrder.splice(0, f.seenOrder.length - SEEN_MAX);
    for (const d of drop) f.seen.delete(d);
  }
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;   // never split a surrogate pair
  return `${text.slice(0, end)}…`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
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
