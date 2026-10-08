// Display helpers for tool_use items (DESIGN §4 tool summary card, diff card; §6.1 transcript). Pure: no React, no npm diff.
//
// Extracted from the renderer's components/session/chat/toolInfo.ts for docs/REMOTE.md §7: the phone draws the same rows — the
// same verb, the same mono target, the same "142 lines" / "+18 −4" meta — and a tool wording that is right on the Mac and
// different on the phone is the divergence this package exists to prevent. The renderer re-exports every name below.
//
// What stayed behind in the renderer: the Myers line diff (the npm `diff` package). `editHunks` takes it as an argument, so the
// desktop injects the real one and anything without that dependency gets `replacementDiff` — the same whole-block shape the
// renderer already falls back to when a diff is too large to compute.
//
// Structured results follow the CLI's tool output shapes (sdk-tools.d.ts: FileReadOutput, GrepOutput, GlobOutput, FileEditOutput,
// FileWriteOutput, BashOutput, WebFetchOutput); every field is read leniently and text fallbacks cover transcripts without them.

import { BROWSER_MCP_SERVER, isAgentBrowserTool } from '../browser';
import { COMPUTER_MCP_SERVER, computerMeta, computerNotice, computerTarget, computerToolName, isComputerTool } from '../computer';
import type { ChatItem } from '../chat';
import { CHROME_MCP_SERVER, isChromeTool } from '../chrome';
import { plural } from '../format';

export type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;
type Obj = Record<string, unknown>;

export const TASK_TOOLS: ReadonlySet<string> = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate']);
/** Tools whose calls get a diff card (DESIGN §6.1). */
export const EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'MultiEdit', 'Write']);
/** Subagent tools: a row that expands to nested rows. */
export const AGENT_TOOLS: ReadonlySet<string> = new Set(['Task', 'Agent']);

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export function inputOf(item: ToolItem): Obj {
  return isObj(item.input) ? item.input : {};
}

export function structuredOf(item: ToolItem): Obj | undefined {
  const s = item.result?.structured;
  return isObj(s) ? s : undefined;
}

/** `mcp__linear__get_issue` -> { server: 'linear', tool: 'get_issue' }. */
export function parseMcpName(name: string): { server: string; tool: string } | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { server: m[1]!, tool: m[2]! } : undefined;
}

/** Path relative to the session cwd when it lies inside it ("src/screens/CarerHome.tsx"), else unchanged. */
export function relativePath(path: string, cwd?: string): string {
  if (!path || !cwd) return path;
  const base = cwd.replace(/\/+$/, '');
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
}

const firstLine = (text: string) => text.trim().split('\n', 1)[0]!.trim();
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Tool name as shown in the row (12.5/600): Read, Grep, Edit, Bash, WebFetch; MCP tools show their server. */
export function toolVerb(item: ToolItem): string {
  if (TASK_TOOLS.has(item.name)) return 'Tasks';
  if (AGENT_TOOLS.has(item.name)) return 'Agent';
  if (item.name === 'ExitPlanMode') return 'Plan';
  if (item.name === 'AskUserQuestion') return 'Question';
  if (isChromeTool(item.name)) return 'Chrome';
  if (isAgentBrowserTool(item.name)) return 'Browser';
  if (isComputerTool(item.name) && computerToolName(item.name)) return 'Computer';
  const mcp = parseMcpName(item.name);
  return mcp ? mcp.server : item.name;
}

/** Mono target: the path, pattern, command, URL or query the call acts on. */
export function toolTarget(item: ToolItem, cwd?: string): string {
  const i = inputOf(item);
  switch (item.name) {
    case 'Read':
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
      return relativePath(str(i.file_path) || str(i.path), cwd);
    case 'NotebookEdit':
      return relativePath(str(i.notebook_path), cwd);
    case 'Grep':
      // A SrMh4 shows the pattern only; a glob filter is worth keeping ("useEffect  *.tsx").
      return str(i.glob) ? `${str(i.pattern)}  ${str(i.glob)}` : str(i.pattern);
    case 'Glob':
      return str(i.pattern);
    case 'Bash':
      return firstLine(str(i.command));
    case 'WebFetch':
      return str(i.url).replace(/^https?:\/\//, '');
    case 'WebSearch':
      return str(i.query);
    case 'Task':
    case 'Agent':
      return str(i.description) || str(i.subagent_type);
    case 'TodoWrite': {
      const todos = Array.isArray(i.todos) ? i.todos : [];
      return `Updated ${todos.length} ${todos.length === 1 ? 'task' : 'tasks'}`;
    }
    case 'TaskCreate':
      return str(i.subject) || str(i.content);
    case 'TaskUpdate': {
      const id = str(i.taskId) || String(num(i.taskId) ?? '');
      const status = str(i.status);
      return [id && `#${id}`, str(i.subject), status && `→ ${status.replace('_', ' ')}`].filter(Boolean).join(' ');
    }
    case 'ExitPlanMode':
      return 'Plan ready for review';
    case 'AskUserQuestion': {
      const q = Array.isArray(i.questions) && isObj(i.questions[0]) ? str(i.questions[0].question) : str(i.question);
      return oneLine(q);
    }
    default: {
      const mcp = parseMcpName(item.name);
      if (mcp?.server === CHROME_MCP_SERVER) return chromeTarget(mcp.tool, i);
      if (mcp?.server === BROWSER_MCP_SERVER) return agentBrowserTarget(mcp.tool, i);
      if (mcp?.server === COMPUTER_MCP_SERVER && computerToolName(item.name)) return computerTarget(item.name, i, item.result?.text);
      const firstArg = Object.values(i).find((v) => typeof v === 'string' || typeof v === 'number');
      const arg = firstArg === undefined ? '' : oneLine(String(firstArg));
      if (mcp) return arg ? `${mcp.tool}  ${arg}` : mcp.tool;
      return arg;
    }
  }
}

export interface ToolMeta {
  text?: string;
  additions?: number;
  deletions?: number;
}

/** What {@link toolMeta} needs that it cannot derive itself. */
export interface ToolMetaOptions {
  /** Nested tool calls under a Task/Agent row ("4 tool uses"). */
  childCount?: number;
  /** Hunks of an Edit / MultiEdit / Write call, so the caller's cache (and its line diff) is used rather than a second one. */
  hunks?: readonly Hunk[];
}

function countLines(text: string): number {
  const t = text.replace(/\n+$/, '');
  return t ? t.split('\n').length : 0;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Right-aligned mono meta: "142 lines", "3 matches", "+18 −4" (additions/deletions), "4 tool uses". */
export function toolMeta(item: ToolItem, o: ToolMetaOptions = {}): ToolMeta {
  if (item.status === 'running') return {};
  if (item.status === 'denied') return { text: 'denied' };
  if (item.status === 'error') return { text: 'failed' };
  const s = structuredOf(item);
  const text = item.result?.text ?? '';
  switch (item.name) {
    case 'Read': {
      const file = s && isObj(s.file) ? s.file : undefined;
      const counted = /^(\d+) lines?$/.exec(text.trim());
      const n = num(file?.numLines) ?? (counted ? Number(counted[1]) : countLines(text));
      return { text: plural(n, 'line') };
    }
    case 'Grep': {
      const matches = num(s?.numMatches);
      if (matches !== undefined) return { text: plural(matches, 'match', 'matches') };
      const lines = num(s?.numLines);
      if (lines !== undefined && s?.mode === 'content') return { text: plural(lines, 'line') };
      const files = num(s?.numFiles);
      if (files !== undefined) return { text: plural(files, 'file') };
      const found = /^Found (\d+) (file|line|match|occurrence)/i.exec(text.trim());
      if (found) return { text: plural(Number(found[1]), found[2]!.toLowerCase(), found[2]!.toLowerCase() === 'match' ? 'matches' : undefined) };
      if (/^No (matches|files) found/i.test(text.trim())) return { text: '0 matches' };
      return { text: plural(countLines(text), 'match', 'matches') };
    }
    case 'Glob': {
      const files = num(s?.numFiles) ?? (Array.isArray(s?.filenames) ? s.filenames.length : undefined);
      if (files !== undefined) return { text: plural(files, 'file') };
      if (/^No files found/i.test(text.trim())) return { text: '0 files' };
      return { text: plural(countLines(text), 'file') };
    }
    case 'Edit':
    case 'MultiEdit':
    case 'Write': {
      const { additions, deletions } = patchStats(o.hunks ?? editHunks(item));
      return { additions, deletions };
    }
    case 'Bash': {
      const out = bashOutput(item);
      return { text: out.text ? plural(countLines(out.text), 'line') : 'no output' };
    }
    case 'WebFetch': {
      const code = num(s?.code);
      const bytes = num(s?.bytes);
      return { text: [code, bytes !== undefined ? formatBytes(bytes) : undefined].filter((x) => x !== undefined).join(' · ') || undefined };
    }
    case 'WebSearch': {
      const results = Array.isArray(s?.results) ? s.results.length : undefined;
      return results !== undefined ? { text: plural(results, 'result') } : {};
    }
    case 'Task':
    case 'Agent':
      return (o.childCount ?? 0) > 0 ? { text: plural(o.childCount!, 'tool use') } : {};
    default: {
      // MuxCode's click tools (Phase C): where they acted, the scroll's lines, or "not done" (the screen changed under Claude).
      const acted = computerToolName(item.name) ? computerMeta(item.name, item.input, item.result?.text) : undefined;
      if (acted) return { text: acted };
      // Images an MCP tool returned: Claude in Chrome's (TF 5.13) and the agent browser's (TF 5.14) are screenshots.
      const images = item.result?.images?.length ?? 0;
      if (images === 0) return {};
      const screenshots = isChromeTool(item.name) || isAgentBrowserTool(item.name) || isComputerTool(item.name);
      return { text: screenshots ? (images === 1 ? 'screenshot' : `${images} screenshots`) : plural(images, 'image') };
    }
  }
}

/** What a Claude in Chrome call does (TF 5.13 tool list), for the row target: "example.com/pricing", "click (412, 318)", "type “Berths”". */
export function chromeTarget(tool: string, i: Obj): string {
  const at = Array.isArray(i.coordinate) && i.coordinate.length === 2 && i.coordinate.every((n) => typeof n === 'number')
    ? ` (${(i.coordinate as number[]).map((n) => Math.round(n)).join(', ')})`
    : '';
  const where = str(i.ref) ? ` ${str(i.ref)}` : at;
  switch (tool) {
    case 'navigate': {
      const url = str(i.url);
      return url === 'back' || url === 'forward' ? `go ${url}` : url.replace(/^https?:\/\//, '');
    }
    case 'computer': {
      const action = str(i.action);
      switch (action) {
        case 'left_click': return `click${where}`;
        case 'right_click': return `right-click${where}`;
        case 'double_click': return `double-click${where}`;
        case 'triple_click': return `triple-click${where}`;
        case 'hover': return `hover${where}`;
        case 'type': return `type “${oneLine(str(i.text))}”`;
        case 'key': return `press ${oneLine(str(i.text))}`;
        case 'scroll': return `scroll${str(i.scroll_direction) ? ` ${str(i.scroll_direction)}` : ''}${where}`;
        case 'scroll_to': return `scroll to${where}`;
        case 'left_click_drag': return 'drag';
        case 'wait': return num(i.duration) !== undefined ? `wait ${num(i.duration)} s` : 'wait';
        case 'screenshot': return 'screenshot';
        case 'zoom': return 'zoom';
        default: return action.replace(/_/g, ' ') || 'computer';
      }
    }
    case 'find': return str(i.query);
    case 'form_input': return `fill${str(i.ref) ? ` ${str(i.ref)}` : ' a field'}`;
    case 'read_page': return 'read the page';
    case 'get_page_text': return 'page text';
    case 'javascript_tool': return firstLine(str(i.text)) || 'run JavaScript';
    case 'tabs_context_mcp': return 'tabs';
    case 'tabs_create_mcp': return 'new tab';
    case 'tabs_close_mcp': return 'close tab';
    case 'resize_window': return `resize ${num(i.width) ?? '?'}×${num(i.height) ?? '?'}`;
    case 'read_console_messages': return str(i.pattern) ? `console ${str(i.pattern)}` : 'console';
    case 'read_network_requests': return str(i.urlPattern) ? `network ${str(i.urlPattern)}` : 'network';
    case 'gif_creator': return `GIF ${str(i.action).replace(/_/g, ' ')}`.trim();
    case 'upload_image': return 'upload an image';
    case 'file_upload': return Array.isArray(i.paths) ? i.paths.map((p) => String(p).split('/').pop()).join(', ') : 'upload a file';
    case 'shortcuts_list': return 'shortcuts';
    case 'shortcuts_execute': return str(i.command) || str(i.shortcutId) || 'shortcut';
    case 'browser_batch': return Array.isArray(i.actions) ? plural(i.actions.length, 'action') : 'actions';
    case 'switch_browser': return 'switch browser';
    case 'list_connected_browsers': return 'connected browsers';
    case 'select_browser': return 'select a browser';
    case 'update_plan': return 'plan';
    default: return tool.replace(/_/g, ' ');
  }
}

/**
 * What an agent browser call does (ARCHITECTURE §5.19 tool list, TF 5.14), for the row target: "calendar.example.com/team/harbor",
 * "read the page", "Save button", "type “Berths” into Search field". Follows the tools' own precedence (navigate's action over its URL,
 * scroll's ref over its direction, wait_for's text over its seconds).
 */
export function agentBrowserTarget(tool: string, i: Obj): string {
  const line = (v: unknown) => oneLine(str(v));
  const withoutScheme = (v: unknown) => line(v).replace(/^https?:\/\//, '');
  const index = num(i.index);
  const element = line(i.element) || line(i.ref);
  switch (tool) {
    case 'navigate': {
      const action = str(i.action);
      if (action === 'back' || action === 'forward') return `go ${action}`;
      if (action === 'reload') return 'reload';
      return withoutScheme(i.url);
    }
    case 'open_tab': return withoutScheme(i.url) || 'new tab';
    case 'select_tab': return index !== undefined ? `tab ${index}` : 'select tab';
    case 'close_tab': return index !== undefined ? `close tab ${index}` : 'close tab';
    case 'tabs': return 'tabs';
    case 'snapshot': return 'read the page';
    case 'click': return i.double === true ? `double-click${element ? ` ${element}` : ''}` : element || 'click';
    case 'type': return `type “${line(i.text)}”${line(i.element) ? ` into ${line(i.element)}` : ''}`;
    case 'press_key': return `press ${line(i.key)}`.trim();
    case 'select_option': {
      const values = Array.isArray(i.values) ? i.values.map((v) => oneLine(String(v))).filter(Boolean) : [];
      return `choose ${values.join(', ')}`.trim();
    }
    case 'hover': return `hover${element ? ` ${element}` : ''}`;
    case 'scroll': {
      if (line(i.ref)) return `scroll to ${line(i.ref)}`;
      const amount = num(i.amount);
      return `scroll ${str(i.direction) === 'up' ? 'up' : 'down'}${amount !== undefined ? ` ${amount} px` : ''}`;
    }
    case 'screenshot': return i.fullPage === true ? 'full-page screenshot' : 'screenshot';
    case 'wait_for': {
      if (line(i.text)) return `wait for “${line(i.text)}”`;
      if (line(i.textGone)) return `wait until “${line(i.textGone)}” is gone`;
      const seconds = num(i.seconds);
      return seconds !== undefined ? `wait ${seconds} s` : 'wait';
    }
    case 'evaluate': return firstLine(str(i.expression)) || 'run JavaScript';
    case 'console': return i.onlyErrors === true ? 'console errors' : 'console';
    case 'upload_file': {
      const names = Array.isArray(i.paths) ? i.paths.map((p) => String(p).replace(/\/+$/, '').split('/').pop() ?? '').filter(Boolean) : [];
      return names.length ? oneLine(names.join(', ')) : 'upload files';
    }
    case 'handle_dialog': return i.accept === true ? 'accept dialog' : 'dismiss dialog';
    default: return tool.replace(/_/g, ' ');
  }
}

// ---- diffs ----------------------------------------------------------------------------------------------------------

export interface Hunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }

function hunksFrom(v: unknown): Hunk[] | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const out: Hunk[] = [];
  for (const h of v) {
    if (!isObj(h) || !Array.isArray(h.lines)) return undefined;
    const lines = h.lines.filter((l): l is string => typeof l === 'string' && !l.startsWith('\\'));
    // The patch is read by its declared line counts (shared/diff.ts), so count them from the lines instead of trusting the record.
    const oldLines = lines.filter((l) => !l.startsWith('+')).length;
    const newLines = lines.filter((l) => !l.startsWith('-')).length;
    out.push({ oldStart: num(h.oldStart) ?? 1, oldLines, newStart: num(h.newStart) ?? 1, newLines, lines });
  }
  return out;
}

const withNewline = (t: string) => (t === '' || t.endsWith('\n') ? t : `${t}\n`);
const splitLines = (t: string) => (t === '' ? [] : t.replace(/\n$/, '').split('\n'));

/** A line diff of two texts. The desktop passes a real Myers diff; see {@link replacementDiff} for the dependency-free one. */
export type StringDiff = (oldText: string, newText: string) => Hunk[];

/**
 * The fallback line "diff": every old line removed, every new line added. No dependency, no O(N·D) worst case — and the same
 * shape the renderer already shows when a change is too large for Myers, so nothing renders in a way the desktop never would.
 */
export const replacementDiff: StringDiff = (oldText, newText) => {
  const a = withNewline(oldText);
  const b = withNewline(newText);
  if (a === b) return [];
  const del = splitLines(a).map((l) => `-${l}`);
  const add = splitLines(b).map((l) => `+${l}`);
  return [{ oldStart: del.length ? 1 : 0, oldLines: del.length, newStart: add.length ? 1 : 0, newLines: add.length, lines: [...del, ...add] }];
};

/**
 * Hunks for an Edit / MultiEdit / Write call: the CLI's `structuredPatch` when the result carries one (real line numbers),
 * else computed from the input with `stringDiff` (old_string → new_string, each MultiEdit edit, or the written content against
 * `originalFile`; a new file is all additions).
 *
 * Callers that render these on every frame should cache per item — items are immutable, so a WeakMap is enough.
 */
export function editHunks(item: ToolItem, stringDiff: StringDiff = replacementDiff): Hunk[] {
  const s = structuredOf(item);
  const fromResult = hunksFrom(s?.structuredPatch);
  if (fromResult) return fromResult;
  const i = inputOf(item);
  if (item.name === 'Edit') return stringDiff(str(i.old_string), str(i.new_string));
  if (item.name === 'MultiEdit') {
    const edits = Array.isArray(i.edits) ? i.edits.filter(isObj) : [];
    return edits.flatMap((e) => stringDiff(str(e.old_string), str(e.new_string)));
  }
  if (item.name === 'Write') {
    const content = str(i.content);
    const original = typeof s?.originalFile === 'string' ? s.originalFile : undefined;
    if (original !== undefined) return stringDiff(original, content);
    const lines = content.replace(/\n$/, '').split('\n');
    if (content === '') return [];
    return [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map((l) => `+${l}`) }];
  }
  return [];
}

export function patchStats(hunks: readonly Hunk[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.startsWith('+')) additions++;
      else if (l.startsWith('-')) deletions++;
    }
  }
  return { additions, deletions };
}

/** Unified patch text (hunk headers + lines) for a diff view. */
export function hunksToPatch(hunks: readonly Hunk[]): string {
  return hunks.map((h) => `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}`).join('\n');
}

// ---- bash -----------------------------------------------------------------------------------------------------------

// CSI (colours, cursor moves, erase), OSC (titles, hyperlinks; BEL or ST terminated), 8-bit CSI, and other two-byte escapes.
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]/g;

/**
 * Terminal output as plain text: ANSI escapes removed, CRLF normalised, and a line redrawn with bare `\r` (progress bars) reduced
 * to what the terminal would finally show.
 */
export function stripAnsi(text: string): string {
  if (!text.includes('\x1b') && !text.includes('\x9b') && !text.includes('\r')) return text;
  return text
    .replace(ANSI_RE, '')
    .replace(/\r+\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) return line;
      const parts = line.split('\r').filter((p) => p !== '');
      return parts.at(-1) ?? '';
    })
    .join('\n');
}

const outputCache = new WeakMap<ToolItem, { text: string; stderr: boolean }>();

/**
 * Output of a Bash call: stdout + stderr from the structured result, else the result text (ANSI stripped). A call that went to the
 * background (its result names a `backgroundTaskId`, with nothing on stdout or stderr) shows the CLI's own launch line instead: "Command
 * running in background with ID: …" (TF 5.8), so its output card is there to say where the command went (DESIGN §6.1). Cached per item:
 * the transcript model asks for it on every rebuild.
 */
export function bashOutput(item: ToolItem): { text: string; stderr: boolean } {
  let out = outputCache.get(item);
  if (!out) {
    out = computeBashOutput(item);
    outputCache.set(item, out);
  }
  return out;
}

function computeBashOutput(item: ToolItem): { text: string; stderr: boolean } {
  const s = structuredOf(item);
  if (s && (typeof s.stdout === 'string' || typeof s.stderr === 'string')) {
    const out = stripAnsi(str(s.stdout)).replace(/\n+$/, '');
    const err = stripAnsi(str(s.stderr)).replace(/\n+$/, '');
    if (!out && !err && typeof s.backgroundTaskId === 'string' && s.backgroundTaskId) {
      return { text: stripAnsi(item.result?.text ?? '').replace(/\n+$/, ''), stderr: false };
    }
    return { text: [out, err].filter(Boolean).join('\n'), stderr: !!err && !out };
  }
  return { text: stripAnsi(item.result?.text ?? '').replace(/\n+$/, ''), stderr: false };
}

/**
 * Error / denial text worth showing under a failed row (first line, trimmed). MuxCode's computer tools say it in the owner's words
 * (`computerNotice`), and also under a row that finished "Not done" — the screen changed under Claude, which is a normal result, not a
 * failure: the row shows it in the warning tone.
 */
export function toolErrorLine(item: ToolItem): string {
  if (computerToolName(item.name) && (item.status === 'error' || item.status === 'done')) {
    const notice = computerNotice(item.result?.text ?? '');
    if (notice || item.status === 'done') return notice ?? '';
  }
  if (item.status !== 'error' && item.status !== 'denied') return '';
  const text = stripAnsi((item.result?.text ?? '').slice(0, 4_000)).replace(/<\/?tool_use_error>/g, '').trim();
  // The CLI's standard rejection texts (ARCHITECTURE §3) add nothing to the "denied" meta; a reason the user typed does.
  if (item.status === 'denied' && (!text || DENIAL_RE.test(text))) return '';
  return text ? firstLine(text) : '';
}

const DENIAL_RE = /^(The user doesn't want to proceed with this tool use|Permission to use .+ has been denied|Permission for this tool use was denied|Claude requested permissions to )/;
