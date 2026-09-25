// Mission Control status + activity line for a session (docs/ARCHITECTURE.md §3 derived views, §5.8 summaries, DESIGN §6.8). Pure.

import type { ChatItem } from '../chat';
import type { LiveSessionState, MissionStatus, SessionActivity, SessionSummary, WindowKey } from '../models';

type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;
type Obj = Record<string, unknown>;

/** Activity texts are one mono line; longer ones are cut with an ellipsis. */
export const ACTIVITY_TEXT_MAX = 120;

/**
 * First match wins (ARCHITECTURE §3):
 * - `awaiting`: pendingPermissions non-empty, or phase requires_action | limited
 * - `running`: phase starting | running | switching, OR any background task is still running (live sub-agents/workflows keep the
 *   session `running` even when its main turn is idle — see the background-task rule below)
 * - `review`: phase idle, no background task running, the last turn ended successfully (`lastTurnOk`) and there are changes to review
 *   (`hasUncommittedChanges`; SessionManager passes it only when the cwd has uncommitted changes AND this session's last turn edited
 *   files, lastTurnMadeEdits, so sessions sharing a project folder do not all read "Ready to review")
 * - `idle`: everything else (closed, error, no live state, idle without changes)
 *
 * Background-task rule (AGENTS_SPEC §B): a session with ANY running background task (live or disk) is `running` — never `review`/`idle`
 * — even when the main turn is idle; `awaiting` still wins on a pending permission/question (and a limit). `review` only applies once
 * every background task has finished (`backgroundTasks.running === 0`), so every existing case is unchanged when nothing runs.
 */
export function missionStatus(
  live: LiveSessionState | undefined,
  o: { lastTurnOk: boolean; hasUncommittedChanges: boolean; backgroundTasks?: { running: number } },
): MissionStatus {
  const bgRunning = o.backgroundTasks?.running ?? 0;
  if (!live) return bgRunning > 0 ? 'running' : 'idle';
  if (live.pendingPermissions.length > 0 || live.phase === 'requires_action' || live.phase === 'limited') return 'awaiting';
  if (live.phase === 'starting' || live.phase === 'running' || live.phase === 'switching') return 'running';
  if (bgRunning > 0) return 'running';
  if (live.phase === 'idle' && o.lastTurnOk && o.hasUncommittedChanges) return 'review';
  return 'idle';
}

/**
 * Activity line. A pending permission wins -> `question` (title ?? displayName ?? toolName; `at` = its tool_use item's ts, else
 * the newest item's ts, else 0). Otherwise the newest relevant item: a running tool_use -> `tool` ("bash npm test -- CarerHome",
 * "edit src/app.tsx"), a `limit` item -> `limited` ("session limit reached"), an error turn_result / error system_note -> `error`
 * (the turn's error note text, else "error"), a successful turn_result -> `finished` ("finished"). `at` is the item's ts.
 * undefined when nothing relevant.
 */
export function missionActivity(items: ChatItem[], live: LiveSessionState | undefined): SessionActivity | undefined {
  const pending = live?.pendingPermissions[0];
  if (pending) {
    const tool = items.find((it): it is ToolItem => it.kind === 'tool_use' && it.toolUseId === pending.toolUseId);
    const at = tool?.ts ?? items[items.length - 1]?.ts ?? 0;
    const label = [pending.title, pending.displayName, pending.toolName].map((v) => (typeof v === 'string' ? oneLine(v) : '')).find(Boolean);
    return { kind: 'question', text: clip(label ?? 'question'), at };
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    switch (it.kind) {
      case 'tool_use':
        if (it.status === 'running') return { kind: 'tool', text: toolActivityText(it.name, it.input), at: it.ts };
        break;
      case 'limit':
        return { kind: 'limited', text: limitText(it.block.kind), at: it.ts };
      case 'system_note':
        if (it.level === 'error') return { kind: 'error', text: clip(firstLine(it.text) || 'error'), at: it.ts };
        break;
      case 'turn_result':
        if (!it.isError) return { kind: 'finished', text: 'finished', at: it.ts };
        return { kind: 'error', text: clip(firstLine(turnErrorText(items, i)) || 'error'), at: it.ts };
      default:
        break;
    }
  }
  return undefined;
}

/** Tool calls that change files in the session folder (review status). Bash counts: commands edit files too. */
export const FILE_EDITING_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash']);

/**
 * Whether the session's last turn (the items after its newest `user` item, subagent calls included) changed files: an Edit / Write /
 * MultiEdit / NotebookEdit call that finished (`done`), or a Bash call that ran (`done` or `error`; a failing command may still have
 * written files). Denied calls, failed edits and running calls do not count.
 */
export function lastTurnMadeEdits(items: readonly ChatItem[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === 'user') return false;
    if (it.kind !== 'tool_use' || !FILE_EDITING_TOOLS.has(it.name)) continue;
    if (it.status === 'done' || (it.name === 'Bash' && it.status === 'error' && !isRejectedCall(it))) return true;
  }
  return false;
}

/** A Bash call the CLI rejected before running it (input validation, `<tool_use_error>`). */
function isRejectedCall(it: ToolItem): boolean {
  return (it.result?.text ?? '').trimStart().startsWith('<tool_use_error>');
}

/** Same as {@link missionActivity} without live state (no pending permissions). */
export function activityFromItems(items: ChatItem[]): SessionActivity | undefined {
  return missionActivity(items, undefined);
}

/** "bash npm test -- CarerHome", "edit src/app.tsx", "grep styles.header", "agent Review the diff", "github create_issue". */
export function toolActivityText(name: string, input: unknown): string {
  const i: Obj = isObj(input) ? input : {};
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  let out: string;
  switch (name) {
    case 'Bash': out = `bash ${firstLine(s(i.command))}`; break;
    case 'Read': case 'Edit': case 'Write': case 'MultiEdit':
      out = `${name.toLowerCase()} ${shortPath(s(i.file_path) || s(i.path))}`; break;
    case 'NotebookEdit': out = `edit ${shortPath(s(i.notebook_path))}`; break;
    case 'Grep': out = `grep ${s(i.pattern)}`; break;
    case 'Glob': out = `glob ${s(i.pattern)}`; break;
    case 'WebFetch': out = `fetch ${hostOf(s(i.url))}`; break;
    case 'WebSearch': out = `search ${s(i.query)}`; break;
    case 'Task': case 'Agent': out = `agent ${s(i.description) || s(i.subagent_type)}`; break;
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': out = 'update tasks'; break;
    case 'AskUserQuestion': out = 'question'; break;
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      out = mcp ? `${mcp[1]} ${mcp[2]}` : name.toLowerCase();
    }
  }
  return clip(out.replace(/\s+/g, ' ').trim() || name.toLowerCase());
}

/** TF 4.2 label map. */
function limitText(kind: WindowKey | 'unknown'): string {
  const labels: Record<string, string> = {
    five_hour: 'session limit', seven_day: 'weekly limit', seven_day_opus: 'Opus limit', seven_day_sonnet: 'Sonnet limit',
    seven_day_overage_included: 'Fable limit',
  };
  const label = labels[kind] ?? (typeof kind === 'string' && kind.startsWith('model:') && kind.length > 'model:'.length
    ? `${kind.slice('model:'.length)} limit` : 'usage limit');
  return clip(oneLine(`${label} reached`));
}

/** Text of the newest error note between the previous turn boundary and the error turn_result at `resultIndex`. */
function turnErrorText(items: ChatItem[], resultIndex: number): string {
  for (let j = resultIndex - 1; j >= 0; j--) {
    const it = items[j]!;
    if (it.kind === 'turn_result' || it.kind === 'user') break;
    if (it.kind === 'system_note' && it.level === 'error') return it.text;
  }
  return '';
}

/** The last two path segments: "/Users/alex/Projects/harbor/src/app.tsx" -> "src/app.tsx". */
function shortPath(p: string): string {
  const parts = p.split('/').filter(Boolean);
  return parts.length <= 2 ? p : parts.slice(-2).join('/');
}

function hostOf(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url);
  return m ? m[1]! : url;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function firstLine(text: string): string {
  return text.trim().split('\n', 1)[0]!.trim();
}

function clip(text: string): string {
  const chars = Array.from(text);
  return chars.length <= ACTIVITY_TEXT_MAX ? text : `${chars.slice(0, ACTIVITY_TEXT_MAX - 1).join('')}…`;
}

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * Card time (C HnVxs): a running session shows how long its current step has run ("8s", "1m 12s", "1h 5m"); every other card how
 * long ago it was updated ("now", "6m", "2h", "1d", "Fri", "Sep 3").
 */
export function cardTime(s: SessionSummary, now: number): string {
  if (s.status === 'running') {
    const since = Math.max(0, now - (s.activity?.at || s.conversation.updatedAt));
    if (since < MIN) return `${Math.floor(since / SEC)}s`;
    if (since < HOUR) {
      const m = Math.floor(since / MIN);
      const sec = Math.floor((since % MIN) / SEC);
      return sec ? `${m}m ${sec}s` : `${m}m`;
    }
    const h = Math.floor(since / HOUR);
    const m = Math.floor((since % HOUR) / MIN);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const ago = Math.max(0, now - s.conversation.updatedAt);
  if (ago < 5 * SEC) return 'now';
  if (ago < MIN) return `${Math.floor(ago / SEC)}s`;
  if (ago < HOUR) return `${Math.floor(ago / MIN)}m`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)}h`;
  if (ago < 2 * DAY) return '1d';
  const d = new Date(s.conversation.updatedAt);
  if (ago < 7 * DAY) return d.toLocaleDateString('en-US', { weekday: 'short' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
