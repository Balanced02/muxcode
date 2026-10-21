// Grok's tool calls as the tool cards already draw them (docs/ARCHITECTURE.md §3 "ACP to ChatItem"; grok design D5; TF 10.5, 10.12).
// Pure TS.
//
// The ACP reducer (@shared/transcript/acp) merges a call's `tool_call` and `tool_call_update` frames into one AcpToolCall and asks
// `grokToolView` what it is: Claude's canonical tool name and input shape (`Write {file_path, content}`, `Edit {file_path, old_string,
// new_string}`, `Bash {command}`, …) and the result, so the transcript, its diff and output cards, tasks.ts, mission.ts, the handoff
// package and the phone draw a Grok call as they draw Claude's. A call is keyed on `_meta['x.ai/tool'].name`: on the first frame, the
// first update and a replay (a final update has no `_meta` of its own, and the reducer's merge keeps it); ACP's `title` is that name on the
// first frame only ("Write `<path>`" after it, TF 10.12). Parameter keys are
// the session's tool_definitions.json (TF 10.12). Only `write`, `run_terminal_command`, `web_fetch` and the fake's `search_replace` have
// been seen on the wire; the rest follow their definitions, and a tool not in the table passes through under its Grok label.

import type { ToolResultView } from '../chat';
import { acpContentText, type AcpToolCall, type AcpToolView } from '../transcript/acp';

type Obj = Record<string, unknown>;

/** The `x.ai/tool.namespace` of Grok's built-in tools (TF 10.5); a tool in any other namespace is an MCP server's. */
export const GROK_BUILTIN_NAMESPACE = 'grok_build';

/** Grok's tool name (tool_definitions.json, TF 10.12) -> the Claude tool whose card draws it. `search_replace` with several edits is MultiEdit. */
export const GROK_TOOL_NAMES: Readonly<Record<string, string>> = {
  write: 'Write',
  search_replace: 'Edit',
  hashline_edit: 'Edit',
  read_file: 'Read',
  read: 'Read',
  grep: 'Grep',
  list_dir: 'Glob',
  run_terminal_command: 'Bash',
  web_fetch: 'WebFetch',
  web_search: 'WebSearch',
  todo_write: 'TodoWrite',
  spawn_subagent: 'Agent',
};

/** Grok's own `rawInput.variant` (the permission request's, TF 10.12) -> its tool, for a call that names itself no other way. */
const VARIANT_TOOLS: Readonly<Record<string, string>> = { Write: 'write', Bash: 'run_terminal_command', WebFetch: 'web_fetch', SearchReplace: 'search_replace' };

/**
 * Names a passed-through tool never takes: a Claude tool's card would read an input shape it does not have, and ExitPlanMode /
 * AskUserQuestion would raise Claude's plan and question handling (never raised on Grok, grok design §9).
 */
const CLAUDE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...Object.values(GROK_TOOL_NAMES), 'MultiEdit', 'NotebookEdit', 'Task', 'TaskCreate', 'TaskUpdate', 'TaskOutput', 'TaskStop', 'ExitPlanMode',
  'EnterPlanMode', 'AskUserQuestion', 'BashOutput', 'KillShell', 'Skill', 'SlashCommand', 'ToolSearch', 'LS',
]);

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const firstLine = (t: string): string => t.trim().split('\n', 1)[0]!.trim();

/** `_meta['x.ai/tool']` of a call (version, name, kind, namespace, label, read_only; TF 10.5), else {}. */
function xaiTool(call: AcpToolCall): Obj {
  const t = call._meta?.['x.ai/tool'];
  return isObj(t) ? t : {};
}

/**
 * Grok's own name for the call: `x.ai/tool.name`, else the first frame's title when it is a tool name (`write`), else the variant's
 * tool. undefined when the call names itself no way this module knows.
 */
export function grokToolName(call: AcpToolCall): string | undefined {
  const name = nonEmpty(xaiTool(call).name);
  if (name !== undefined) return name;
  if (call.firstTitle !== undefined && /^[a-z][a-z0-9_]*$/.test(call.firstTitle)) return call.firstTitle;
  const variant = str(call.rawInput?.variant);
  return variant !== undefined ? VARIANT_TOOLS[variant] : undefined;
}

/** The model's input: `rawInput` without the `variant` Grok adds once the call is shown (TF 10.12). */
function inputOf(call: AcpToolCall): Obj {
  const { variant: _variant, ...rest } = call.rawInput ?? {};
  void _variant;
  return rest;
}

interface Diff { path?: string; oldText?: string; newText?: string; details: { old_string: string; new_string: string }[] }

/** The call's first `{type:'diff', path, oldText, newText, _meta.details}` content block (TF 10.12), if it has one. */
function diffOf(call: AcpToolCall): Diff | undefined {
  const block = (call.content ?? []).find((b) => isObj(b) && b.type === 'diff');
  if (!isObj(block)) return undefined;
  const details = (isObj(block._meta) && Array.isArray(block._meta.details) ? block._meta.details : [])
    .filter((d): d is Obj => isObj(d) && typeof d.old_string === 'string' && typeof d.new_string === 'string')
    .map((d) => ({ old_string: d.old_string as string, new_string: d.new_string as string }));
  return { path: nonEmpty(block.path), oldText: str(block.oldText), newText: str(block.newText), details };
}

/** The first `locations[].path`, the path ACP says the call touches. */
function locationOf(call: AcpToolCall): string | undefined {
  for (const l of call.locations ?? []) if (isObj(l) && nonEmpty(l.path) !== undefined) return l.path as string;
  return undefined;
}

/** An edit from the model's own strings, else the diff's edits (several: MultiEdit), else the diff's whole old and new text. */
function editOf(call: AcpToolCall, raw: Obj): { name: string; input: Obj } {
  const diff = diffOf(call);
  const file_path = nonEmpty(raw.file_path) ?? nonEmpty(raw.path) ?? diff?.path ?? locationOf(call) ?? '';
  if (typeof raw.old_string === 'string' && typeof raw.new_string === 'string') {
    return { name: 'Edit', input: { file_path, old_string: raw.old_string, new_string: raw.new_string, ...(raw.replace_all === true ? { replace_all: true } : {}) } };
  }
  if (diff && diff.details.length > 1) return { name: 'MultiEdit', input: { file_path, edits: diff.details } };
  if (diff && diff.details.length === 1) return { name: 'Edit', input: { file_path, ...diff.details[0]! } };
  return { name: 'Edit', input: { file_path, old_string: diff?.oldText ?? '', new_string: diff?.newText ?? '' } };
}

/**
 * The Claude tool name and input a Grok call is drawn as. `write` is exactly `Write {file_path, content}`. A tool in another namespace is
 * MCP's `mcp__<namespace>__<name>`; any other tool keeps its raw input under its Grok label ("Run Command"), or its name when the label is
 * missing or a Claude tool's.
 */
export function normaliseGrokTool(call: AcpToolCall): { name: string; input: Obj } {
  const raw = inputOf(call);
  const grok = grokToolName(call);
  const xai = xaiTool(call);
  switch (grok) {
    case 'write': {
      const diff = diffOf(call);
      return { name: 'Write', input: { file_path: nonEmpty(raw.file_path) ?? diff?.path ?? locationOf(call) ?? '', content: str(raw.content) ?? diff?.newText ?? '' } };
    }
    case 'search_replace':
    case 'hashline_edit':
      return editOf(call, raw);
    case 'read_file':
    case 'read': {
      const input: Obj = { file_path: nonEmpty(raw.target_file) ?? nonEmpty(raw.file_path) ?? nonEmpty(raw.path) ?? locationOf(call) ?? '' };
      if (num(raw.offset) !== undefined) input.offset = raw.offset;
      if (num(raw.limit) !== undefined) input.limit = raw.limit;
      return { name: 'Read', input };
    }
    case 'grep':
      // tool_definitions' keys are Claude's Grep keys (pattern, path, glob, -A/-B/-C, -i, type, head_limit, multiline).
      return { name: 'Grep', input: raw };
    case 'list_dir':
      return { name: 'Glob', input: { pattern: nonEmpty(raw.target_directory) ?? nonEmpty(raw.path) ?? '' } };
    case 'run_terminal_command': {
      const input: Obj = { command: str(raw.command) ?? '' };
      if (nonEmpty(raw.description) !== undefined) input.description = raw.description;
      // block_until_ms 0 returns at once with a task id (TF 10.9); the permission request says is_background (TF 10.12).
      if (raw.block_until_ms === 0 || raw.is_background === true) input.run_in_background = true;
      return { name: 'Bash', input };
    }
    case 'web_fetch':
      return { name: 'WebFetch', input: { url: str(raw.url) ?? '', ...(nonEmpty(raw.prompt) !== undefined ? { prompt: raw.prompt } : {}) } };
    case 'web_search':
      return { name: 'WebSearch', input: { query: str(raw.query) ?? '' } };
    case 'todo_write':
      // `merge` defaults to true: the todos to add or change, by id; only `merge: false` is the whole list (TF 10.12). The reducer folds a
      // merge into the whole list (@shared/transcript/acp wholeTodos), so the item reads as Claude's TodoWrite.
      return { name: 'TodoWrite', input: { todos: Array.isArray(raw.todos) ? raw.todos : [], ...(raw.merge !== false ? { merge: true } : {}) } };
    case 'spawn_subagent': {
      const prompt = str(raw.prompt) ?? '';
      const input: Obj = { description: nonEmpty(raw.description) ?? firstLine(prompt), prompt };
      if (typeof raw.background === 'boolean') input.run_in_background = raw.background;
      return { name: 'Agent', input };
    }
    default:
      break;
  }
  const ns = nonEmpty(xai.namespace);
  if (grok !== undefined && ns !== undefined && ns !== GROK_BUILTIN_NAMESPACE) return { name: `mcp__${ns}__${grok}`, input: raw };
  if (grok !== undefined && /^[^_].*__./.test(grok)) return { name: `mcp__${grok}`, input: raw };
  if (grok === undefined) {
    const generic = byAcpKind(call, raw);
    if (generic) return generic;
  }
  const label = nonEmpty(xai.label)?.trim();
  const name = label && !CLAUDE_TOOL_NAMES.has(label) ? label : grok ?? nonEmpty(call.firstTitle) ?? nonEmpty(call.title) ?? 'Tool';
  return { name: CLAUDE_TOOL_NAMES.has(name) ? `${name} (Grok)` : name, input: raw };
}

/** A call that names no Grok tool, by ACP's own kind (TF 10.5): an edit by its diff, a command, a read, a fetch, a search. */
function byAcpKind(call: AcpToolCall, raw: Obj): { name: string; input: Obj } | undefined {
  switch (call.kind) {
    case 'edit': {
      const diff = diffOf(call);
      if (diff && !diff.oldText && typeof raw.old_string !== 'string') {
        return { name: 'Write', input: { file_path: diff.path ?? locationOf(call) ?? '', content: diff.newText ?? '' } };
      }
      return diff || typeof raw.old_string === 'string' ? editOf(call, raw) : undefined;
    }
    case 'execute':
      return typeof raw.command === 'string' ? { name: 'Bash', input: { command: raw.command } } : undefined;
    case 'read': {
      const file = nonEmpty(raw.file_path) ?? nonEmpty(raw.target_file) ?? locationOf(call);
      return file ? { name: 'Read', input: { file_path: file } } : undefined;
    }
    case 'fetch':
      return typeof raw.url === 'string' ? { name: 'WebFetch', input: { url: raw.url } } : undefined;
    case 'search':
      return typeof raw.pattern === 'string' ? { name: 'Grep', input: raw } : undefined;
    default:
      return undefined;
  }
}

/** A shell's output as text: a string, or its pieces (TF 10.12 saw `output: []` for a silent command; a piece's shape is unobserved). */
function shellOutput(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (!Array.isArray(v)) return undefined;
  const parts = v.map((p) => (typeof p === 'string' ? p : isObj(p) ? str(p.text) ?? str(p.content) ?? str(p.data) ?? '' : ''));
  return parts.length <= 1 || parts.every((p) => p.endsWith('\n')) ? parts.join('') : parts.join('\n');
}

/**
 * The result of a finished call (completed or failed; undefined while it runs), and whether it never ran:
 * - `_meta.toolNotRun` `rejected` / `cancelled`: the client refused or cancelled it (TF 10.5, 10.12).
 * - A shell command's `rawOutput {type:'Bash', output, exit_code, timed_out, signal}` becomes Bash's structured `{stdout, stderr,
 *   interrupted}` (the output card), an error when it exited non-zero or timed out, as Claude's Bash is.
 * - A write's diff keeps the old text as `originalFile` (the Write card diffs against it; empty for a new file).
 * - Otherwise the content's text (a failure's reason, a fetch's page text).
 */
export function grokResultView(call: AcpToolCall): { result?: ToolResultView; notRun?: 'rejected' | 'cancelled' } {
  const out: { result?: ToolResultView; notRun?: 'rejected' | 'cancelled' } = {};
  const notRun = call._meta?.toolNotRun;
  if (notRun === 'rejected' || notRun === 'cancelled') out.notRun = notRun;
  if (call.status !== 'completed' && call.status !== 'failed') return out;
  const failed = call.status === 'failed';
  const text = acpContentText(call.content);
  if (failed) {
    out.result = { text, isError: true };
    return out;
  }
  const raw = isObj(call.rawOutput) ? call.rawOutput : {};
  const name = normaliseGrokTool(call).name;
  if (name === 'Bash' || raw.type === 'Bash') {
    const stdout = shellOutput(raw.output) ?? '';
    const exit = num(raw.exit_code);
    const timedOut = raw.timed_out === true;
    const view: ToolResultView = {
      text: stdout || text || str(raw.output_for_prompt) || '',
      isError: (exit !== undefined && exit !== 0) || timedOut,
      structured: { stdout, stderr: '', interrupted: timedOut || (raw.signal !== null && raw.signal !== undefined), ...(exit !== undefined ? { exitCode: exit } : {}) },
    };
    out.result = view;
    return out;
  }
  const applied = isObj(raw.EditsApplied) ? raw.EditsApplied : {};
  const editText = nonEmpty(applied.tool_output_for_prompt_concise) ?? nonEmpty(applied.tool_output_for_prompt);
  const view: ToolResultView = { text: text || editText || '', isError: false };
  if (name === 'Write') {
    const diff = diffOf(call);
    if (diff?.oldText !== undefined) view.structured = { type: diff.oldText === '' ? 'create' : 'update', filePath: diff.path ?? '', originalFile: diff.oldText };
  }
  out.result = view;
  return out;
}

/** The ACP reducer's tool hook for a Grok session (AcpContext.normaliseTool): the card's name and input, and its result. */
export function grokToolView(call: AcpToolCall): AcpToolView {
  return { ...normaliseGrokTool(call), ...grokResultView(call) };
}
