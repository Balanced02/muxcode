// The one view model behind every Agents view (DESIGN §6.1 "Agents view styles"; ARCHITECTURE §5.8 background work, §5.8e live agent
// activity; docs/REMOTE.md §7). Pure: no React, no api, no three, no node — the desktop's Graph renders it in the DOM, its lazy Office
// chunk paints it onto canvases, and the phone's Agents wall draws it as monitors, and all of them take the same nodes, lines and
// screens so no two views can disagree about an agent.
//
// HONEST DATA ONLY. Every field below comes from `BackgroundTask` / `WorkflowAgentView` (the CLI's task frames, workflow progress and
// on-disk journals) or from `AgentActivity` (the agents' own transcripts, §5.8e). The design samples also drew step counts, open
// slots, handoff arrows, reviewer notes, a context meter per agent, an edit cursor line and a per-agent Stop inside a workflow;
// MuxCode has no data for any of those, so the model has no field for them and a view cannot draw them by accident. Two things on
// a monitor come from main rather than the transcript (§5.8f): a Read's lines as they are on disk, only inside the session's project
// and never from a secret-looking file, and a fetched page's picture, MuxCode's own snapshot loaded without scripts or cookies. Main
// adds them to its view (`content`, `snapshot`); the model passes them through and never makes either up.
//
// Two sources, combined (§5.8e): the activity fold knows what an agent is doing NOW, but it has no `error` state and cannot tell that
// an agent died mid-call (a long Bash can rightly write nothing for minutes). So the task side always decides failure and endings,
// and the fold only colours a node the task side still calls live.

import { accountMonogram } from '../accounts';
import { formatElapsed, plural, timeAgo } from '../format';
import type { AgentsViewKind, EffortLevel } from '../models';
import type {
  AgentActivity, AgentCurrentTool, AgentToolPreview, AgentToolStatus, GrepMode, PageSnapshotRef, ReadContent, WebSearchHit,
} from '../transcript/agentActivity';
import type { BackgroundTask, BgStatus, BgStopReason, WorkflowAgentView } from '../transcript/background';
import type { TestSummary } from '../transcript/testSummary';
import type { Hunk } from '../transcript/tools';
import { agentColor, slotColorIndex, standaloneColorIndexes } from './identity';
import { canStopTask, elapsedMs, isTaskLive } from './tasks';

// ---- states ---------------------------------------------------------------------------------------------------------------------

export type NodeState =
  | 'queued' | 'starting' | 'working' | 'thinking' | 'quiet' | 'wrapping' | 'paused'
  | 'done' | 'cached' | 'failed' | 'unfinished' | 'stopped' | 'ended';

/** How a state is coloured: active = primary, warning, queued = dashed, success, error, muted. */
export type NodeTone = 'active' | 'warning' | 'queued' | 'success' | 'error' | 'muted';

/** What kind of tool an agent is in, from the CLI tool name. */
export type ToolKind = 'edit' | 'bash' | 'read' | 'search' | 'web' | 'agent' | 'other';

const LIVE_STATES: ReadonlySet<NodeState> = new Set<NodeState>(['starting', 'working', 'thinking', 'quiet', 'wrapping', 'paused']);
const DONE_STATES: ReadonlySet<NodeState> = new Set<NodeState>(['done', 'cached']);
const HALTED_STATES: ReadonlySet<NodeState> = new Set<NodeState>(['unfinished', 'stopped', 'ended']);

/** A node whose agent is running (or paused mid-run). Queued is not live: nothing has started. */
export function isNodeLive(state: NodeState): boolean {
  return LIVE_STATES.has(state);
}

export function isNodeDone(state: NodeState): boolean {
  return DONE_STATES.has(state);
}

export function isNodeHalted(state: NodeState): boolean {
  return HALTED_STATES.has(state);
}

const TOOL_KINDS: Record<string, ToolKind> = {
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Bash: 'bash', BashOutput: 'bash', KillShell: 'bash',
  Read: 'read',
  Grep: 'search', Glob: 'search',
  WebFetch: 'web', WebSearch: 'web',
  Agent: 'agent', Task: 'agent', Workflow: 'agent',
};

/** Edit/Write → edit, Bash → bash, Read → read, Grep/Glob → search, Web* → web, Agent/Task/Workflow → agent, anything else (mcp__*) → other. */
export function toolKindOf(tool: string | undefined): ToolKind {
  return (tool && TOOL_KINDS[tool]) || 'other';
}

const WORKING_LABEL: Record<ToolKind, string> = {
  edit: 'Writing', bash: 'Running', read: 'Reading', search: 'Searching', web: 'Browsing', agent: 'Delegating', other: 'Working',
};

const STATE_LABEL: Record<NodeState, string> = {
  queued: 'Queued', starting: 'Starting', working: 'Working', thinking: 'Thinking', quiet: 'No activity', wrapping: 'Wrapping up',
  paused: 'Paused', done: 'Done', cached: 'Cached', failed: 'Failed', unfinished: "Didn't finish", stopped: 'Stopped',
  ended: 'Ended (process exited)',
};

const STATE_TONE: Record<NodeState, NodeTone> = {
  queued: 'queued', starting: 'active', working: 'active', thinking: 'active', wrapping: 'active',
  quiet: 'warning', paused: 'warning', done: 'success', cached: 'success', failed: 'error',
  unfinished: 'muted', stopped: 'muted', ended: 'muted',
};

/** The pill text for a state; a working node says what it is doing ("Writing", "Running"). */
export function stateLabel(state: NodeState, toolKind?: ToolKind): string {
  return state === 'working' ? WORKING_LABEL[toolKind ?? 'other'] : STATE_LABEL[state];
}

export function stateTone(state: NodeState): NodeTone {
  return STATE_TONE[state];
}

interface LiveResult {
  state: NodeState;
  toolKind?: ToolKind;
  /** The node is working from the CLI's prose alone (no transcript seen yet). */
  prose?: string;
}

/**
 * A node the task side calls running: the activity fold says how. Without a fold (no transcript seen yet, or the view is not
 * watching), the CLI's own prose (`lastToolSummary` / `lastActivity`, up to 10 s stale, TF 5.8) still says it is working.
 */
function liveState(act: AgentActivity | undefined, prose: string | undefined, proseTool: string | undefined): LiveResult {
  if (act) {
    switch (act.state) {
      case 'tool':
        return { state: 'working', toolKind: toolKindOf(act.current?.tool) };
      case 'thinking':
        return { state: 'thinking' };
      case 'idle':
        return { state: 'quiet' };
      case 'done':
        // The agent ended its turn but its task has not settled yet: it is handing its result back.
        return { state: 'wrapping' };
    }
  }
  if (prose) return { state: 'working', toolKind: toolKindOf(proseTool), prose };
  return { state: 'starting' };
}

/**
 * How an agent that will not progress again ended, from its task's status: a stopped run's leftovers read Stopped, an ended run's
 * (parent process gone) Ended, an agent with an error text Failed, and `settleWorkflowAgents`' leftovers of a finished run
 * "Didn't finish" (ARCHITECTURE §5.8: they are marked `error` with no text).
 */
function settledState(taskStatus: BgStatus, error: string | undefined): NodeState {
  if (taskStatus === 'stopped') return 'stopped';
  if (taskStatus === 'ended') return 'ended';
  if (error) return 'failed';
  if (!isTaskLive(taskStatus)) return 'unfinished';
  return 'failed';
}

/** A standalone agent's state (§1.3 table). */
export function standaloneState(t: Pick<BackgroundTask, 'status' | 'lastActivity'>, act: AgentActivity | undefined): LiveResult {
  switch (t.status) {
    case 'queued':
      return { state: 'queued' };
    case 'paused':
      return { state: 'paused' };
    case 'completed':
      return { state: 'done' };
    case 'failed':
      return { state: 'failed' };
    case 'stopped':
      return { state: 'stopped' };
    case 'ended':
      return { state: 'ended' };
    default:
      return liveState(act, t.lastActivity, undefined);
  }
}

/** A workflow agent's state: the first rule that matches (§1.3). */
export function workflowAgentState(taskStatus: BgStatus, a: WorkflowAgentView, act: AgentActivity | undefined): LiveResult {
  if (a.state === 'done') return { state: a.cached ? 'cached' : 'done' };
  if (a.state === 'error') return { state: settledState(taskStatus, a.error) };
  if (taskStatus === 'paused') return { state: 'paused' };
  // Defensive: settleWorkflowAgents runs on main's public copies, but a list from an older main may still carry running agents.
  if (!isTaskLive(taskStatus)) return { state: settledState(taskStatus, undefined) };
  // A queued slot with a transcript has started: the progress entry that says so has not arrived yet (it is batched, TF 5.8).
  if (a.state === 'queued' && !act) return { state: 'queued' };
  return liveState(act, a.lastToolSummary, a.lastToolName);
}

// ---- screens and lines ----------------------------------------------------------------------------------------------------------

/**
 * What a monitor shows for a node: shared by the Graph mini monitor, the Graph panel monitor, the Office screen texture and the
 * Office close-up. `last` is the most recent finished call's text (activity.current.text).
 */
export type ScreenModel =
  | { kind: 'queued'; queuedAt?: number }
  | { kind: 'starting'; startedAt?: number }
  | { kind: 'edit'; path: string; hunks: Hunk[]; additions: number; deletions: number; truncated: boolean; running: boolean }
  | {
    kind: 'bash'; command: string; description?: string; output?: string; outputLines?: number; stderr: boolean;
    /** The test run THIS command printed (preview.test, the same parser as testSummary). */
    test?: TestSummary; running: boolean; at: number;
  }
  /**
   * A file read: the path and the range, and the file's lines as main read them from disk (`content`, §5.8f: only inside the
   * session's project, never a secret-looking file), or why they are hidden. Without `content` there is none to show, and none is
   * invented.
   */
  | { kind: 'read'; path: string; startLine?: number; endLine?: number; totalLines?: number; content?: ReadContent; running?: boolean }
  | {
    kind: 'search'; tool: 'Grep' | 'Glob'; pattern: string; glob?: string; path?: string; mode?: GrepMode; meta?: string;
    lines: string[]; truncated?: boolean; running?: boolean;
  }
  /** A WebFetch: the address, what Claude asked of the page, its answer, and MuxCode's own picture of the page (§5.8f). */
  | {
    kind: 'web'; url: string; domain: string; secure: boolean; prompt?: string; result?: string; status?: number; redirect?: string;
    snapshot?: PageSnapshotRef; callStatus: AgentToolStatus; at: number;
  }
  /** A WebSearch: the query and the links it returned. */
  | {
    kind: 'websearch'; query: string; allowedDomains?: string[]; blockedDomains?: string[]; results: WebSearchHit[]; count?: number;
    callStatus: AgentToolStatus; at: number;
  }
  | { kind: 'tool'; tool: string; text: string; status: AgentToolStatus }
  /** The CLI's own activity prose (lastToolSummary / lastActivity), up to 10 s stale (TF 5.8). */
  | { kind: 'prose'; text: string; tool?: string; updatedAt?: number }
  /** `test`: the run the last finished call printed (its testSummary landed with that call's result), so it is still on screen. */
  | { kind: 'thinking'; last?: string; test?: TestSummary }
  | { kind: 'quiet'; since?: number; last?: string; test?: TestSummary }
  | { kind: 'wrapping'; last?: string; test?: TestSummary }
  | { kind: 'paused' }
  | { kind: 'done'; cached: boolean; durationMs?: number; toolCalls?: number; tokens?: number; summary?: string; last?: string; test?: TestSummary }
  | { kind: 'failed'; error?: string; last?: string }
  /** `stopReason`: why a stopped task stopped, when the CLI said (TF 5.8; `stopReasonText` words it). */
  | { kind: 'halted'; state: 'unfinished' | 'stopped' | 'ended'; last?: string; stopReason?: BgStopReason };

export type LineIcon = ToolKind | 'think' | 'queued' | 'done' | 'fail' | 'halt' | 'quiet';

export type LineMeta =
  | { kind: 'diff'; add: number; del: number }
  | { kind: 'test'; passed: number; failed: number; skipped?: number }
  | { kind: 'text'; text: string };

/** The one-line "what it is doing" under a card's monitor (and the accessible text for the monitor, which is aria-hidden). */
export interface ActivityLine {
  icon: LineIcon;
  verb: string;
  target?: string;
  meta?: LineMeta;
}

/** A line as plain text: for aria-labels and titles. */
export function lineText(line: ActivityLine): string {
  const meta = line.meta
    ? line.meta.kind === 'diff'
      ? `+${line.meta.add} −${line.meta.del}`
      : line.meta.kind === 'test'
        ? testText(line.meta)
        : line.meta.text
    : '';
  return [line.verb, line.target, meta].filter(Boolean).join(' ');
}

/** "14 passed, 1 failed" (skipped only when some were). */
export function testText(t: { passed: number; failed: number; skipped?: number }): string {
  const bits = [`${t.passed} passed`];
  if (t.failed > 0) bits.push(`${t.failed} failed`);
  if (t.skipped) bits.push(`${t.skipped} skipped`);
  return bits.join(', ');
}

// ---- nodes ----------------------------------------------------------------------------------------------------------------------

export interface AgentCounters {
  /** From the task (a.toolCalls / usage.toolUses), never `recent.length`, which is capped at 12. */
  toolCalls?: number;
  tokens?: number;
  elapsedMs?: number;
}

export interface AgentTiming {
  queuedAt?: number;
  startedAt?: number;
  endedAt?: number;
}

export interface AgentNode {
  /** `${workflowId}#${slot}` for a workflow agent (the CLI's slot key, TF 5.8: a retry keeps its card, colour and desk); the task id for a standalone agent. */
  key: string;
  /** The workflow's id for its agents; the agent's own task id when standalone. */
  taskId: string;
  /** The current attempt's agentId (a new one per retry); a standalone agent's task id IS its agentId (TF 5.8). */
  agentId?: string;
  runId?: string;
  standalone: boolean;
  source: BackgroundTask['source'];
  slot?: number;
  phaseIndex?: number;
  phaseTitle?: string;
  name: string;
  /** As reported; views hide the generic `workflow-subagent`. */
  agentType?: string;
  model?: string;
  /** The effort the Agent call asked for (standalone agents, 2.1.292); absent when none was, so a view never guesses one. */
  effort?: EffortLevel;
  /** The node of the agent that started this one (`parentTaskId`), only when that agent is in the view; `parentName` is its name. */
  parentKey?: string;
  parentName?: string;
  /** Runs of a resumed standalone agent (more than 1 = resumed; `timing.startedAt` stays the first start). */
  runs?: number;
  isolation?: 'worktree' | 'remote';
  attempt?: number;
  cached?: boolean;
  error?: string;
  branch?: string;
  monogram: string;
  colorIndex: number;
  color: string;
  state: NodeState;
  stateLabel: string;
  tone: NodeTone;
  toolKind?: ToolKind;
  live: boolean;
  activity?: AgentActivity;
  counters: AgentCounters;
  timing: AgentTiming;
  /** activity.testSummary: the ONLY source of test counts in the model. */
  test?: TestSummary & { at: number };
  summary?: string;
  /** Per-agent Stop: standalone live chat agents only. A workflow has one Stop for the whole run. */
  stoppable: boolean;
  openable: boolean;
  updatedAt?: number;
  spawnDepth?: number;
  line: ActivityLine;
  screen: ScreenModel;
  /** Changes whenever anything a card or desk shows changes (bar the ticking elapsed time): views memoise on it. */
  rev: string;
}

/** Views hide this agentType: it is what every workflow agent without a named type reports. */
export const GENERIC_AGENT_TYPE = 'workflow-subagent';

export function shownAgentType(t: string | undefined): string | undefined {
  return t && t !== GENERIC_AGENT_TYPE ? t : undefined;
}

const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;
const firstLine = (s: string) => s.split('\n', 1)[0] ?? s;

/** "0:42", "12:05": a short clock-style duration for queue waits and timeline ticks. */
export function formatMSS(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 950 → "950", 4 100 → "4.1k", 18 400 → "18.4k", 184 000 → "184k", 1 250 000 → "1.3M". */
export function formatAgentTokens(n: number | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 100_000) return `${Math.round(n / 1_000)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

/** "8s ago", "3m ago", "just now". */
export function agoText(ts: number, now: number): string {
  const t = timeAgo(ts, now, 'short');
  return t === 'now' ? 'just now' : `${t} ago`;
}

function screenFromCurrent(c: AgentCurrentTool): ScreenModel {
  const p = c.preview;
  const running = c.status === 'running';
  switch (p?.kind) {
    case 'edit':
      return { kind: 'edit', path: p.path, hunks: p.hunks, additions: p.additions, deletions: p.deletions, truncated: !!p.truncated, running };
    case 'bash':
      return {
        kind: 'bash', command: p.command, description: p.description, output: p.output, outputLines: p.outputLines, stderr: !!p.stderr,
        test: p.test, running, at: c.at,
      };
    case 'read':
      return { kind: 'read', path: p.path, startLine: p.startLine, endLine: p.endLine, totalLines: p.totalLines, content: p.content, running };
    case 'search':
      return {
        kind: 'search', tool: p.tool, pattern: p.pattern, glob: p.glob, path: p.path, mode: p.mode, meta: p.meta, lines: p.lines ?? [],
        truncated: !!p.truncated, running,
      };
    case 'web':
      return {
        kind: 'web', url: p.url, domain: p.domain, secure: p.secure, prompt: p.prompt, result: p.result, status: p.status, redirect: p.redirect,
        snapshot: p.snapshot, callStatus: c.status, at: c.at,
      };
    case 'websearch':
      return {
        kind: 'websearch', query: p.query, allowedDomains: p.allowedDomains, blockedDomains: p.blockedDomains, results: p.results ?? [],
        count: p.count, callStatus: c.status, at: c.at,
      };
    default:
      return { kind: 'tool', tool: c.tool, text: c.text, status: c.status };
  }
}

/**
 * Calls whose result is worth looking at after it lands: while the agent thinks right after one of these (ok or failed), its monitor
 * keeps the call on screen — what Claude found on the page, the search results, the lines it read, the matches — instead of the
 * Thinking status. Without this a finished call's result would never be seen: it is replaced the moment it lands.
 */
const LINGER_KINDS: ReadonlySet<AgentToolPreview['kind']> = new Set<AgentToolPreview['kind']>(['web', 'websearch', 'read', 'search']);

function lingering(act: AgentActivity | undefined): AgentCurrentTool | undefined {
  const c = act?.current;
  if (!c || (c.status !== 'ok' && c.status !== 'error') || !c.preview || !LINGER_KINDS.has(c.preview.kind)) return undefined;
  return c;
}

/** The parts of a preview main adds after the fact (a page picture turning ready, a read's lines arriving): a memoised view repaints. */
function previewRev(p: AgentToolPreview | undefined): string {
  switch (p?.kind) {
    case 'web':
      return `${p.snapshot?.state ?? ''}:${p.snapshot?.reason ?? ''}:${p.snapshot?.src ?? ''}`;
    case 'read': {
      const c = p.content;
      return c ? `${c.state}:${c.state === 'lines' ? `${c.firstLine}+${c.lines.length}` : c.reason}` : '';
    }
    case 'websearch':
      return String(p.results?.length ?? '');
    case 'search':
      return String(p.lines?.length ?? '');
    default:
      return '';
  }
}

interface NodeFacts {
  state: NodeState;
  toolKind?: ToolKind;
  prose?: string;
  proseTool?: string;
  proseAt?: number;
  act?: AgentActivity;
  counters: AgentCounters;
  timing: AgentTiming;
  error?: string;
  summary?: string;
  cached: boolean;
  stopReason?: BgStopReason;
}

/**
 * The test run the agent's last FINISHED call printed: its testSummary landed with that call's result (`at === endedAt`). The fold
 * sets `endedAt` only once a call is over, and an agent with no call open is thinking, idle or wrapping up (§5.8e), so this is how a
 * test runner's card keeps its counts while it reads the output. A summary from any earlier call is not the one on screen.
 */
function lastCallTest(act: AgentActivity | undefined): TestSummary | undefined {
  const ts = act?.testSummary;
  const c = act?.current;
  if (!ts || !c || c.status === 'running' || c.endedAt == null || ts.at !== c.endedAt) return undefined;
  return ts;
}

const testMeta = (t: TestSummary): LineMeta => ({ kind: 'test', passed: t.passed, failed: t.failed, ...(t.skipped ? { skipped: t.skipped } : {}) });

function buildScreen(f: NodeFacts): ScreenModel {
  const last = f.act?.current?.text;
  const test = lastCallTest(f.act);
  const withTest = test ? { test } : {};
  switch (f.state) {
    case 'queued':
      return { kind: 'queued', queuedAt: f.timing.queuedAt };
    case 'starting':
      return { kind: 'starting', startedAt: f.timing.startedAt };
    case 'working':
      if (f.act?.state === 'tool' && f.act.current) return screenFromCurrent(f.act.current);
      if (f.prose) return { kind: 'prose', text: f.prose, tool: f.proseTool, updatedAt: f.proseAt };
      return { kind: 'tool', tool: f.act?.current?.tool ?? 'tool', text: f.act?.current?.text ?? 'Working', status: 'running' };
    case 'thinking': {
      const keep = lingering(f.act);
      if (keep) return screenFromCurrent(keep);
      return { kind: 'thinking', last, ...withTest };
    }
    case 'quiet':
      return { kind: 'quiet', since: f.act?.updatedAt, last, ...withTest };
    case 'wrapping':
      return { kind: 'wrapping', last, ...withTest };
    case 'paused':
      return { kind: 'paused' };
    case 'done':
    case 'cached':
      return {
        kind: 'done', cached: f.state === 'cached', durationMs: f.counters.elapsedMs, toolCalls: f.counters.toolCalls, tokens: f.counters.tokens,
        summary: f.summary, last, test: f.act?.testSummary,
      };
    case 'failed':
      return { kind: 'failed', error: f.error, last };
    default:
      return {
        kind: 'halted', state: f.state as 'unfinished' | 'stopped' | 'ended', last,
        ...(f.state === 'stopped' && f.stopReason ? { stopReason: f.stopReason } : {}),
      };
  }
}

function buildLine(f: NodeFacts, screen: ScreenModel, label: string, now: number): ActivityLine {
  // A thinking agent says so, whatever its monitor keeps on screen (a lingering read, search or page).
  if (f.state === 'thinking') {
    const test = lastCallTest(f.act);
    return { icon: 'think', verb: label, ...(test ? { meta: testMeta(test) } : {}) };
  }
  switch (screen.kind) {
    case 'edit':
      return { icon: 'edit', verb: 'Editing', target: basename(screen.path), meta: { kind: 'diff', add: screen.additions, del: screen.deletions } };
    case 'bash': {
      // Counts only for the call on screen: a summary from an earlier run would put yesterday's numbers under today's command.
      const ts = f.act?.testSummary;
      const onScreen = ts && f.act?.current?.endedAt != null && ts.at === f.act.current.endedAt;
      return {
        icon: 'bash', verb: 'Running', target: firstLine(screen.command),
        ...(onScreen ? { meta: testMeta(ts) } : {}),
      };
    }
    case 'read': {
      const range = screen.startLine != null ? `L${screen.startLine}${screen.endLine != null && screen.endLine !== screen.startLine ? `–${screen.endLine}` : ''}` : undefined;
      return { icon: 'read', verb: 'Reading', target: basename(screen.path), ...(range ? { meta: { kind: 'text' as const, text: range } } : {}) };
    }
    case 'search':
      return { icon: 'search', verb: 'Searching', target: `"${screen.pattern}"`, ...(screen.meta ? { meta: { kind: 'text' as const, text: screen.meta } } : {}) };
    case 'web':
      return {
        icon: 'web', verb: 'Browsing', target: screen.domain || screen.url,
        ...(screen.status != null && screen.status >= 400 ? { meta: { kind: 'text' as const, text: String(screen.status) } } : {}),
      };
    case 'websearch':
      return {
        icon: 'web', verb: 'Searching the web', target: `"${screen.query}"`,
        ...(screen.count != null ? { meta: { kind: 'text' as const, text: plural(screen.count, 'result') } } : {}),
      };
    case 'tool':
      return { icon: f.toolKind ?? 'other', verb: WORKING_LABEL[f.toolKind ?? 'other'], target: f.act?.current?.target || screen.text };
    case 'prose':
      return { icon: f.toolKind ?? 'other', verb: screen.text, ...(screen.updatedAt != null ? { meta: { kind: 'text' as const, text: agoText(screen.updatedAt, now) } } : {}) };
    case 'queued':
      return { icon: 'queued', verb: 'Queued', ...(screen.queuedAt != null ? { meta: { kind: 'text' as const, text: `for ${formatMSS(now - screen.queuedAt)}` } } : {}) };
    case 'starting':
      return { icon: 'queued', verb: label };
    case 'done': {
      const verb = f.summary || (screen.durationMs != null ? `Finished in ${formatElapsed(screen.durationMs)}` : 'Finished');
      return { icon: 'done', verb, ...(screen.test ? { meta: testMeta(screen.test) } : {}) };
    }
    case 'failed':
      return { icon: 'fail', verb: firstLine(screen.error || label) };
    case 'thinking':
      return { icon: 'think', verb: label, ...(screen.test ? { meta: testMeta(screen.test) } : {}) };
    case 'quiet':
      return {
        icon: 'quiet', verb: label,
        ...(screen.test
          ? { meta: testMeta(screen.test) }
          : screen.since != null ? { meta: { kind: 'text' as const, text: `for ${formatElapsed(now - screen.since)}` } } : {}),
      };
    case 'wrapping':
      return { icon: 'done', verb: label, ...(screen.test ? { meta: testMeta(screen.test) } : {}) };
    case 'paused':
      return { icon: 'quiet', verb: label };
    case 'halted':
      return { icon: 'halt', verb: label };
  }
}

type ActivityIndex = (agentId: string | undefined, runId: string | undefined) => AgentActivity | undefined;

/** The activity whose agentId is the node's; a different workflow run's (both runIds set and unequal) is someone else's. */
function activityIndex(activity: readonly AgentActivity[] | undefined): ActivityIndex {
  const byId = new Map<string, AgentActivity>();
  for (const a of activity ?? []) if (a && typeof a.agentId === 'string' && !byId.has(a.agentId)) byId.set(a.agentId, a);
  return (agentId, runId) => {
    if (!agentId) return undefined;
    const a = byId.get(agentId);
    if (!a) return undefined;
    if (a.runId && runId && a.runId !== runId) return undefined;
    return a;
  };
}

function finishNode(
  base: Omit<AgentNode, 'monogram' | 'color' | 'state' | 'stateLabel' | 'tone' | 'toolKind' | 'live' | 'activity' | 'counters' | 'timing' | 'test' | 'line' | 'screen' | 'rev' | 'updatedAt'>
    & { lastProgressAt?: number },
  f: NodeFacts,
  now: number,
): AgentNode {
  const label = stateLabel(f.state, f.toolKind);
  const screen = buildScreen(f);
  const line = buildLine(f, screen, label, now);
  const act = f.act;
  // The identity fields are in too: a label, type or model can arrive after the agent started (a later progress entry, or a
  // standalone agent's disk meta, which moves none of the activity fields), and a memoised card must still repaint for it.
  const rev = [
    f.state, f.toolKind ?? '', act?.updatedAt ?? '', act?.current?.toolUseId ?? '', act?.current?.status ?? '', act?.testSummary?.at ?? '',
    f.counters.toolCalls ?? '', f.counters.tokens ?? '', base.lastProgressAt ?? '', f.error ?? '', f.summary ?? '', f.prose ?? '',
    base.name, base.agentType ?? '', base.model ?? '', base.attempt ?? '', base.isolation ?? '', base.branch ?? '', base.colorIndex,
    f.timing.queuedAt ?? '', f.timing.startedAt ?? '', f.timing.endedAt ?? '', previewRev(act?.current?.preview),
    base.effort ?? '', base.parentName ?? '', base.runs ?? '', f.stopReason ?? '',
  ].join('|');
  const { lastProgressAt, ...rest } = base;
  return {
    ...rest,
    monogram: accountMonogram(base.name),
    color: agentColor(base.colorIndex),
    state: f.state,
    stateLabel: label,
    tone: stateTone(f.state),
    ...(f.toolKind ? { toolKind: f.toolKind } : {}),
    live: isNodeLive(f.state),
    ...(act ? { activity: act } : {}),
    counters: f.counters,
    timing: f.timing,
    ...(act?.testSummary ? { test: act.testSummary } : {}),
    updatedAt: act?.updatedAt ?? lastProgressAt,
    line,
    screen,
    rev,
  };
}

function workflowNodes(task: BackgroundTask, find: ActivityIndex, now: number): AgentNode[] {
  const runId = task.workflow?.runId;
  return (task.workflow?.agents ?? []).map((a) => {
    const act = find(a.agentId, runId);
    const r = workflowAgentState(task.status, a, act);
    const live = isNodeLive(r.state);
    const startedAt = a.startedAt;
    const finished = !live && r.state !== 'queued';
    // The reported duration, else start → now while it runs, or → its last progress once it stopped.
    const until = live ? now : a.lastProgressAt;
    const endedAt = finished ? (startedAt != null && a.durationMs != null ? startedAt + a.durationMs : a.lastProgressAt) : undefined;
    const facts: NodeFacts = {
      ...r,
      proseTool: r.prose ? a.lastToolName : undefined,
      proseAt: r.prose ? a.lastProgressAt : undefined,
      act,
      counters: {
        toolCalls: a.toolCalls,
        tokens: a.tokens,
        elapsedMs: a.durationMs ?? (startedAt != null && until != null ? Math.max(0, until - startedAt) : undefined),
      },
      timing: { queuedAt: a.queuedAt, startedAt, endedAt },
      error: a.error,
      summary: undefined,
      cached: !!a.cached,
      ...(task.stopReason ? { stopReason: task.stopReason } : {}),
    };
    return finishNode(
      {
        key: `${task.id}#${a.index}`,
        taskId: task.id,
        ...(a.agentId ? { agentId: a.agentId } : {}),
        ...(runId ? { runId } : {}),
        standalone: false,
        source: task.source,
        slot: a.index,
        ...(a.phaseIndex != null ? { phaseIndex: a.phaseIndex } : {}),
        ...(a.phaseTitle ? { phaseTitle: a.phaseTitle } : {}),
        name: a.label || task.title || `Agent ${a.index + 1}`,
        ...(a.agentType ?? task.agentType ? { agentType: a.agentType ?? task.agentType } : {}),
        ...(a.model ?? task.model ? { model: a.model ?? task.model } : {}),
        ...(a.isolation ? { isolation: a.isolation } : {}),
        ...(a.attempt != null ? { attempt: a.attempt } : {}),
        ...(a.cached ? { cached: true } : {}),
        ...(a.error ?? task.error ? { error: a.error ?? task.error } : {}),
        ...(task.worktree?.branch ? { branch: task.worktree.branch } : {}),
        colorIndex: slotColorIndex(a.index),
        stoppable: false,
        openable: !!a.agentId,
        ...(task.spawnDepth != null ? { spawnDepth: task.spawnDepth } : {}),
        lastProgressAt: a.lastProgressAt,
      },
      facts,
      now,
    );
  });
}

/**
 * A standalone agent. Its parent is linked only when that agent is one of the view's own (`parents`): the CLI may name a parent that
 * is gone, foreground or never listed, and an id the view cannot find is no parent (TF 5.8).
 */
function standaloneNode(task: BackgroundTask, find: ActivityIndex, colorIndex: number, now: number, parents: ReadonlyMap<string, BackgroundTask>): AgentNode {
  const act = find(task.id, undefined);
  const r = standaloneState(task, act);
  const parent = task.parentTaskId && task.parentTaskId !== task.id ? parents.get(task.parentTaskId) : undefined;
  const facts: NodeFacts = {
    ...r,
    act,
    counters: { toolCalls: task.usage?.toolUses, tokens: task.usage?.tokens, elapsedMs: elapsedMs(task, now) },
    timing: { startedAt: task.startedAt, endedAt: task.endedAt },
    error: task.error,
    summary: task.summary,
    cached: false,
    ...(task.stopReason ? { stopReason: task.stopReason } : {}),
  };
  return finishNode(
    {
      key: task.id,
      taskId: task.id,
      agentId: task.id,
      standalone: true,
      source: task.source,
      name: task.title || 'Agent',
      ...(task.agentType ? { agentType: task.agentType } : {}),
      ...(task.model ? { model: task.model } : {}),
      ...(task.effort ? { effort: task.effort } : {}),
      ...(parent ? { parentKey: parent.id, parentName: parent.title || 'Agent' } : {}),
      ...(task.runs != null && task.runs > 1 ? { runs: task.runs } : {}),
      ...(task.worktree ? { isolation: 'worktree' as const } : {}),
      ...(task.error ? { error: task.error } : {}),
      ...(task.worktree?.branch ? { branch: task.worktree.branch } : {}),
      ...(task.summary ? { summary: task.summary } : {}),
      colorIndex,
      stoppable: canStopTask(task),
      openable: true,
      ...(task.spawnDepth != null ? { spawnDepth: task.spawnDepth } : {}),
    },
    facts,
    now,
  );
}

// ---- counts, columns, lead, connectors, timeline --------------------------------------------------------------------------------

export interface StateCounts {
  /** starting + working + thinking + wrapping */
  working: number;
  quiet: number;
  queued: number;
  /** done + cached */
  done: number;
  failed: number;
  /** unfinished + stopped + ended */
  stopped: number;
  paused: number;
  total: number;
}

export function countStates(nodes: readonly AgentNode[]): StateCounts {
  const c: StateCounts = { working: 0, quiet: 0, queued: 0, done: 0, failed: 0, stopped: 0, paused: 0, total: nodes.length };
  for (const n of nodes) {
    switch (n.state) {
      case 'starting': case 'working': case 'thinking': case 'wrapping': c.working++; break;
      case 'quiet': c.quiet++; break;
      case 'queued': c.queued++; break;
      case 'done': case 'cached': c.done++; break;
      case 'failed': c.failed++; break;
      case 'paused': c.paused++; break;
      default: c.stopped++;
    }
  }
  return c;
}

/** One state count of a scope, as the Agents header bar and the Office phase strip show it ("● 2 working"). */
export interface StateCountItem {
  key: 'working' | 'queued' | 'done' | 'failed' | 'idle';
  n: number;
  glyph: string;
  label: string;
  /** Colours the glyph: working is `primary` (DESIGN §6.1), as on every live card, pill and dot. */
  tone: NodeTone;
}

/**
 * The scope's non-zero state counts, in the order the header bar and the Office strip both show them: working, queued, done,
 * failed, then no activity (or paused). One function for both, so the two summaries cannot drift apart.
 */
export function stateCountItems(c: StateCounts): StateCountItem[] {
  const items: StateCountItem[] = [
    { key: 'working', n: c.working, glyph: '●', label: 'working', tone: 'active' },
    { key: 'queued', n: c.queued, glyph: '◌', label: 'queued', tone: 'queued' },
    { key: 'done', n: c.done, glyph: '✓', label: 'done', tone: 'success' },
    { key: 'failed', n: c.failed, glyph: '✗', label: 'failed', tone: 'error' },
    { key: 'idle', n: c.quiet + c.paused, glyph: '⏸', label: c.paused && !c.quiet ? 'paused' : 'no activity', tone: 'warning' },
  ];
  return items.filter((i) => i.n > 0);
}

export type ColumnStatus = 'active' | 'failed' | 'done' | 'waiting' | 'halted';

export interface PhaseColumn {
  key: string;
  /** The phase index; -1 for the "Agents" column (standalone agents, or workflow agents with no phase). */
  index: number;
  /** "01"; absent on an "Agents" column. */
  number?: string;
  title: string;
  detail?: string;
  nodeKeys: string[];
  counts: StateCounts;
  /** Agents known in this phase so far. */
  known: number;
  /** Done or cached. */
  done: number;
  status: ColumnStatus;
  /** "1 of 3 done so far" while the scope is live, "1 of 3 done" when it is over, "No agents yet". */
  progressLabel: string;
}

function columnStatus(nodes: readonly AgentNode[]): ColumnStatus {
  if (nodes.length === 0) return 'waiting';
  if (nodes.some((n) => n.live)) return 'active';
  if (nodes.some((n) => n.state === 'failed') && !nodes.some((n) => n.state === 'queued')) return 'failed';
  if (nodes.every((n) => isNodeDone(n.state))) return 'done';
  if (nodes.every((n) => n.state === 'queued')) return 'waiting';
  return 'halted';
}

function makeColumn(scopeKey: string, index: number, title: string, detail: string | undefined, nodes: AgentNode[], scopeLive: boolean): PhaseColumn {
  const counts = countStates(nodes);
  const done = counts.done;
  const progressLabel = nodes.length === 0 ? 'No agents yet' : `${done} of ${nodes.length} done${scopeLive ? ' so far' : ''}`;
  return {
    key: `${scopeKey}:${index}`,
    index,
    ...(index >= 0 ? { number: String(index + 1).padStart(2, '0') } : {}),
    title,
    ...(detail ? { detail } : {}),
    nodeKeys: nodes.map((n) => n.key),
    counts,
    known: nodes.length,
    done,
    status: columnStatus(nodes),
    progressLabel,
  };
}

export interface LeadModel {
  /** "Orchestrating Verify the release" while live, "Ran Verify the release" when over, "3 sub-agents" for the agents scope. */
  scopeLine: string;
  live: boolean;
  status: BgStatus;
  /** "Orchestrating", "Paused", "Finished", "Stopped", "Failed", "Ended". */
  statusLabel: string;
  tone: NodeTone;
  startedAt?: number;
  elapsedMs?: number;
  tokens?: number;
  /** "Tokens" for a workflow (its own usage), "Agents' tokens" when it is the sum over the agents. */
  tokensLabel: string;
  agentsKnown: number;
  /** "5 so far" while live, "5" when over. */
  agentsLabel: string;
  summary?: string;
}

export type ConnectorState = 'active' | 'done' | 'waiting' | 'failed';

export interface Connector {
  kind: 'spawn' | 'sequence';
  from: 'lead' | { column: string };
  to: { node: string } | { column: string };
  state: ConnectorState;
}

export type TimelineMarkKind = 'spawn' | 'done' | 'fail' | 'test-fail';

export interface TimelineLane {
  key: string;
  name: string;
  monogram: string;
  color: string;
  attempt?: number;
  /** [queuedAt, startedAt or the edge]: the dotted part of the bar. */
  queued?: [number, number];
  run?: [number, number];
  marks: { kind: TimelineMarkKind; at: number }[];
}

export interface TimelineModel {
  t0: number;
  t1: number;
  live: boolean;
  lanes: TimelineLane[];
}

export interface ScopeOption {
  key: string;
  kind: 'workflow' | 'agents';
  label: string;
  detail: string;
  live: boolean;
}

export interface AgentsScope {
  key: string;
  kind: 'workflow' | 'agents';
  title: string;
  subtitle?: string;
  /** The workflow task (workflow scope only). */
  task?: BackgroundTask;
  status: BgStatus;
  live: boolean;
  lead: LeadModel;
  columns: PhaseColumn[];
  /** Display order: column by column, slot order (workflow) or start order (agents) within a column. */
  nodes: AgentNode[];
  byKey: Record<string, AgentNode>;
  connectors: Connector[];
  timeline: TimelineModel;
  counts: StateCounts;
  /** One Stop per workflow: set when the run can be stopped from the app (a live chat task). */
  stopTaskId?: string;
  /** A live run in a terminal/external session: stopped from the CLI with /tasks, not from here. */
  readOnlyHint?: string;
}

export interface AgentsViewModel {
  /** No non-ambient background work at all. */
  empty: boolean;
  scopes: ScopeOption[];
  scope: AgentsScope | null;
  /** Shells, monitors, remote and other tasks: only the List draws them. */
  other: { total: number; running: number };
}

const connectorFromTone = (tone: NodeTone): ConnectorState =>
  tone === 'active' || tone === 'warning' ? 'active' : tone === 'success' ? 'done' : tone === 'error' ? 'failed' : 'waiting';

function buildConnectors(kind: 'workflow' | 'agents', columns: PhaseColumn[], byKey: Record<string, AgentNode>): Connector[] {
  const out: Connector[] = [];
  const spawnTo = (keys: readonly string[]) => {
    for (const k of keys) out.push({ kind: 'spawn', from: 'lead', to: { node: k }, state: connectorFromTone(byKey[k]!.tone) });
  };
  const phases = columns.filter((c) => c.index >= 0);
  if (kind === 'agents') {
    for (const c of columns) spawnTo(c.nodeKeys);
    return out;
  }
  // The lead spawns the first phase that has agents; later phases follow from the one before (the sequence edges). Agents that
  // report no phase are not in the sequence, so the lead spawns them too.
  const first = phases.find((c) => c.nodeKeys.length > 0);
  if (first) spawnTo(first.nodeKeys);
  for (const c of columns) if (c.index < 0) spawnTo(c.nodeKeys);
  for (let i = 0; i + 1 < phases.length; i++) {
    const a = phases[i]!;
    const b = phases[i + 1]!;
    const state: ConnectorState = a.status === 'done' ? 'done' : b.status === 'active' ? 'active' : 'waiting';
    out.push({ kind: 'sequence', from: { column: a.key }, to: { column: b.key }, state });
  }
  return out;
}

function buildTimeline(nodes: readonly AgentNode[], scopeStart: number | undefined, live: boolean, now: number): TimelineModel {
  let t0 = scopeStart ?? Number.POSITIVE_INFINITY;
  let latest = Number.NEGATIVE_INFINITY;
  for (const n of nodes) {
    for (const t of [n.timing.queuedAt, n.timing.startedAt]) if (t != null && t < t0) t0 = t;
    for (const t of [n.timing.endedAt, n.updatedAt, n.timing.startedAt]) if (t != null && t > latest) latest = t;
  }
  if (!Number.isFinite(t0)) t0 = Number.isFinite(latest) ? latest : now;
  let t1 = live ? now : Number.isFinite(latest) ? latest : now;
  if (t1 <= t0) t1 = t0 + 1_000;
  const lanes = nodes.map((n): TimelineLane => {
    const edge = live ? now : t1;
    const marks: TimelineLane['marks'] = [];
    const { queuedAt, startedAt, endedAt } = n.timing;
    const lastKnown = endedAt ?? (n.live ? now : n.updatedAt ?? t1);
    const runEnd = Math.max(startedAt ?? 0, endedAt ?? (n.live ? now : lastKnown));
    if (startedAt != null) marks.push({ kind: 'spawn', at: startedAt });
    if (startedAt != null && isNodeDone(n.state)) marks.push({ kind: 'done', at: runEnd });
    if (startedAt != null && n.state === 'failed') marks.push({ kind: 'fail', at: runEnd });
    if (n.test && n.test.failed > 0) marks.push({ kind: 'test-fail', at: n.test.at });
    return {
      key: n.key,
      name: n.name,
      monogram: n.monogram,
      color: n.color,
      ...(n.attempt != null && n.attempt > 1 ? { attempt: n.attempt } : {}),
      ...(queuedAt != null ? { queued: [queuedAt, startedAt ?? edge] as [number, number] } : {}),
      ...(startedAt != null ? { run: [startedAt, runEnd] as [number, number] } : {}),
      marks,
    };
  });
  return { t0, t1, live, lanes };
}

const LEAD_STATUS: Record<BgStatus, { label: string; tone: NodeTone }> = {
  running: { label: 'Orchestrating', tone: 'active' },
  queued: { label: 'Orchestrating', tone: 'active' },
  paused: { label: 'Paused', tone: 'warning' },
  completed: { label: 'Finished', tone: 'success' },
  failed: { label: 'Failed', tone: 'error' },
  stopped: { label: 'Stopped', tone: 'muted' },
  ended: { label: 'Ended', tone: 'muted' },
};

function sumTokens(nodes: readonly AgentNode[]): number | undefined {
  let sum = 0;
  let any = false;
  for (const n of nodes) {
    if (n.counters.tokens != null) {
      sum += n.counters.tokens;
      any = true;
    }
  }
  return any ? sum : undefined;
}

function workflowScope(task: BackgroundTask, nodes: AgentNode[], now: number): AgentsScope {
  const key = `wf:${task.id}`;
  const live = isTaskLive(task.status);
  const byKey: Record<string, AgentNode> = {};
  for (const n of nodes) byKey[n.key] = n;

  // Phases in index order, merged with any phase an agent references that the phase list does not carry yet.
  const phases = new Map<number, { title: string; detail?: string }>();
  for (const p of task.workflow?.phases ?? []) if (Number.isFinite(p.index)) phases.set(p.index, { title: p.title, ...(p.detail ? { detail: p.detail } : {}) });
  for (const n of nodes) {
    if (n.phaseIndex != null && !phases.has(n.phaseIndex)) phases.set(n.phaseIndex, { title: n.phaseTitle || `Phase ${n.phaseIndex + 1}` });
  }
  const bySlot = (a: AgentNode, b: AgentNode) => (a.slot ?? 0) - (b.slot ?? 0);
  const columns: PhaseColumn[] = [...phases.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, p]) => makeColumn(key, index, p.title || `Phase ${index + 1}`, p.detail, nodes.filter((n) => n.phaseIndex === index).sort(bySlot), live));
  const loose = nodes.filter((n) => n.phaseIndex == null).sort(bySlot);
  if (loose.length > 0 || columns.length === 0) columns.push(makeColumn(key, -1, 'Agents', undefined, loose, live));

  const ordered = columns.flatMap((c) => c.nodeKeys.map((k) => byKey[k]!));
  const name = task.name || task.title || 'Workflow';
  const status = LEAD_STATUS[task.status] ?? LEAD_STATUS.running;
  const agentsKnown = task.workflow?.agentCount ?? nodes.length;
  const phaseCount = columns.filter((c) => c.index >= 0).length;
  const subtitle = [
    'Workflow',
    phaseCount > 0 ? plural(phaseCount, 'phase') : undefined,
    task.startedAt != null ? `started ${timeAgo(task.startedAt, now, 'long')}` : undefined,
  ].filter(Boolean).join(' · ');

  return {
    key,
    kind: 'workflow',
    title: name,
    subtitle,
    task,
    status: task.status,
    live,
    lead: {
      scopeLine: live ? `Orchestrating ${name}` : `Ran ${name}`,
      live,
      status: task.status,
      statusLabel: status.label,
      tone: status.tone,
      ...(task.startedAt != null ? { startedAt: task.startedAt } : {}),
      elapsedMs: elapsedMs(task, now),
      ...(task.usage?.tokens != null ? { tokens: task.usage.tokens, tokensLabel: 'Tokens' } : { tokens: sumTokens(nodes), tokensLabel: "Agents' tokens" }),
      agentsKnown,
      agentsLabel: live ? `${agentsKnown} so far` : String(agentsKnown),
      ...(task.summary ? { summary: task.summary } : {}),
    },
    columns,
    nodes: ordered,
    byKey,
    connectors: buildConnectors('workflow', columns, byKey),
    timeline: buildTimeline(ordered, task.startedAt, live, now),
    counts: countStates(ordered),
    ...(canStopTask(task) ? { stopTaskId: task.id } : {}),
    ...(live && task.source !== 'live' ? { readOnlyHint: '/tasks' } : {}),
  };
}

function agentsScope(tasks: readonly BackgroundTask[], nodes: AgentNode[], now: number): AgentsScope {
  const key = 'agents';
  const live = tasks.some((t) => isTaskLive(t.status));
  const ordered = [...nodes].sort((a, b) => {
    const sa = a.timing.startedAt ?? Number.POSITIVE_INFINITY;
    const sb = b.timing.startedAt ?? Number.POSITIVE_INFINITY;
    if (sa !== sb) return sa < sb ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  const byKey: Record<string, AgentNode> = {};
  for (const n of ordered) byKey[n.key] = n;
  const columns = [makeColumn(key, -1, 'Agents', undefined, ordered, live)];
  const starts = ordered.map((n) => n.timing.startedAt).filter((t): t is number => t != null);
  const ends = ordered.map((n) => n.timing.endedAt ?? n.updatedAt).filter((t): t is number => t != null);
  const start = starts.length ? Math.min(...starts) : undefined;
  const end = live ? now : ends.length ? Math.max(...ends) : undefined;
  const status: BgStatus = live ? 'running' : 'completed';
  const s = LEAD_STATUS[status];
  const n = ordered.length;
  return {
    key,
    kind: 'agents',
    title: 'Sub-agents',
    subtitle: [plural(n, 'agent'), start != null ? `started ${timeAgo(start, now, 'long')}` : undefined].filter(Boolean).join(' · '),
    status,
    live,
    lead: {
      scopeLine: plural(n, 'sub-agent'),
      live,
      status,
      statusLabel: s.label,
      tone: s.tone,
      ...(start != null ? { startedAt: start } : {}),
      ...(start != null && end != null ? { elapsedMs: Math.max(0, end - start) } : {}),
      tokens: sumTokens(ordered),
      tokensLabel: "Agents' tokens",
      agentsKnown: n,
      agentsLabel: live ? `${n} so far` : String(n),
    },
    columns,
    nodes: ordered,
    byKey,
    connectors: buildConnectors('agents', columns, byKey),
    timeline: buildTimeline(ordered, start, live, now),
    counts: countStates(ordered),
  };
}

// ---- the entry point ------------------------------------------------------------------------------------------------------------

export interface BuildAgentsViewInput {
  tasks: readonly BackgroundTask[];
  activity?: readonly AgentActivity[];
  /** Epoch ms. */
  now: number;
  /** The scope the user picked. It always wins while it exists. */
  scopeKey?: string;
  /**
   * The scope on screen now (the caller keeps it while Graph or Office shows one). The default follows the live work only until a
   * scope is on screen; after that the shown scope stays while it still exists — a finished workflow still exists — so the view
   * never jumps away when a workflow ends. It falls back to the default rules only when the shown scope is gone.
   */
  shownKey?: string;
}

/** Whether the tasks hold anything the Graph or Office can draw (a sub-agent or a workflow), without building the model. */
export function hasDrawableAgents(tasks: readonly BackgroundTask[]): boolean {
  return tasks.some((t) => !t.ambient && (t.kind === 'workflow' || t.kind === 'agent'));
}

export function buildAgentsView({ tasks, activity, now, scopeKey, shownKey }: BuildAgentsViewInput): AgentsViewModel {
  const visible = tasks.filter((t) => t && !t.ambient);
  const workflows = visible.filter((t) => t.kind === 'workflow');
  const agents = visible.filter((t) => t.kind === 'agent');
  const others = visible.filter((t) => t.kind !== 'workflow' && t.kind !== 'agent');
  const find = activityIndex(activity);

  const wfNodes = new Map<string, AgentNode[]>();
  for (const w of workflows) wfNodes.set(w.id, workflowNodes(w, find, now));
  const colorIdx = standaloneColorIndexes(agents);
  const agentsById = new Map(agents.map((t) => [t.id, t] as const));
  const agentNodes = agents.map((t) => standaloneNode(t, find, colorIdx.get(t.id) ?? 0, now, agentsById));

  const scopes: ScopeOption[] = workflows.map((w) => {
    const nodes = wfNodes.get(w.id)!;
    const liveCount = nodes.filter((n) => n.live).length;
    const live = isTaskLive(w.status);
    return {
      key: `wf:${w.id}`,
      kind: 'workflow',
      label: w.name || w.title || 'Workflow',
      detail: live ? `${plural(nodes.length, 'agent')} · ${liveCount} running` : `${plural(nodes.length, 'agent')} · ${LEAD_STATUS[w.status]?.label.toLowerCase() ?? w.status}`,
      live,
    };
  });
  if (agents.length > 0) {
    const running = agents.filter((t) => isTaskLive(t.status)).length;
    scopes.push({ key: 'agents', kind: 'agents', label: 'Sub-agents', detail: `${plural(agents.length, 'agent')}${running ? ` · ${running} running` : ''}`, live: running > 0 });
  }

  // First rule that applies: the picked scope; the scope on screen; the live workflow with the most live nodes (ties: the newest);
  // the standalone agents while one is live; the newest workflow; any standalone agents; nothing.
  const pick = (): string | undefined => {
    if (scopeKey && scopes.some((s) => s.key === scopeKey)) return scopeKey;
    if (shownKey && scopes.some((s) => s.key === shownKey)) return shownKey;
    const liveWf = workflows
      .filter((w) => isTaskLive(w.status))
      .map((w) => ({ w, live: wfNodes.get(w.id)!.filter((n) => n.live).length }))
      .sort((a, b) => b.live - a.live || (b.w.startedAt ?? 0) - (a.w.startedAt ?? 0));
    if (liveWf[0]) return `wf:${liveWf[0].w.id}`;
    if (agents.some((t) => isTaskLive(t.status))) return 'agents';
    const newest = [...workflows].sort((a, b) => (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0))[0];
    if (newest) return `wf:${newest.id}`;
    if (agents.length > 0) return 'agents';
    return undefined;
  };
  const key = pick();
  let scope: AgentsScope | null = null;
  if (key === 'agents') scope = agentsScope(agents, agentNodes, now);
  else if (key) {
    const w = workflows.find((t) => `wf:${t.id}` === key)!;
    scope = workflowScope(w, wfNodes.get(w.id)!, now);
  }

  return {
    empty: visible.length === 0,
    scopes,
    scope,
    other: { total: others.length, running: others.filter((t) => isTaskLive(t.status)).length },
  };
}

// ---- announcements --------------------------------------------------------------------------------------------------------------

/**
 * One polite sentence for what changed between two builds of the same scope ("Schedule writer finished", "Type checker failed",
 * "2 agents started"), or undefined. The caller keeps the scope it last announced and calls this at most every 2 s, so a burst
 * of transitions comes out as one sentence. A scope switch is not announced (the header already says it).
 */
export function announce(prev: AgentsScope | null | undefined, next: AgentsScope | null | undefined): string | undefined {
  if (!prev || !next || prev.key !== next.key) return undefined;
  const finished: string[] = [];
  const failed: string[] = [];
  const started: string[] = [];
  for (const n of next.nodes) {
    const p = prev.byKey[n.key];
    if (p && p.state === n.state) continue;
    if (isNodeDone(n.state) && (!p || !isNodeDone(p.state))) finished.push(n.name);
    else if (n.state === 'failed' && p?.state !== 'failed') failed.push(n.name);
    else if (n.live && (!p || p.state === 'queued')) started.push(n.name);
  }
  const say = (names: string[], verb: string) =>
    names.length === 0 ? undefined : names.length === 1 ? `${names[0]} ${verb}` : `${names.length} agents ${verb}`;
  const parts = [say(finished, 'finished'), say(failed, 'failed'), say(started, 'started')].filter(Boolean);
  return parts.length ? `${parts.join('. ')}.` : undefined;
}

// ---- which view the tab shows ---------------------------------------------------------------------------------------------------

export type OfficeSupport = { ok: true } | { ok: false; reason: string };

export interface OfficeIssue {
  reason: string;
  retryable: boolean;
}

export const NOTHING_TO_DRAW = "Nothing to draw: this session's background work has no sub-agents or workflows.";

export interface ResolvedAgentsView {
  /** What the tab shows. */
  effective: AgentsViewKind;
  /** What the user asked for (the tab toggle, else the Settings default, else Graph). */
  preferred: AgentsViewKind;
  /** Why a view cannot be picked right now (the toggle shows it as a tooltip). */
  disabled: Partial<Record<AgentsViewKind, string>>;
  /** A notice over the view: Office was asked for and cannot run. */
  banner?: { text: string; retry: boolean };
}

/**
 * The effective view (§4.6), first rule that applies: nothing drawable → List (Graph and Office explain why); Office asked for
 * but unsupported → Graph with a banner; Office asked for but it stopped (a chunk error, a lost graphics context) → Graph with a
 * banner that can retry; otherwise what was asked for. A blank canvas is never an outcome.
 */
export function resolveAgentsView(o: {
  view?: AgentsViewKind;
  setting?: AgentsViewKind;
  drawable: boolean;
  office: OfficeSupport;
  officeIssue?: OfficeIssue;
}): ResolvedAgentsView {
  const preferred: AgentsViewKind = o.view ?? o.setting ?? 'graph';
  const disabled: Partial<Record<AgentsViewKind, string>> = {};
  if (!o.office.ok) disabled.office = o.office.reason;
  else if (o.officeIssue && !o.officeIssue.retryable) disabled.office = o.officeIssue.reason;
  if (!o.drawable) {
    disabled.graph = NOTHING_TO_DRAW;
    disabled.office = NOTHING_TO_DRAW;
    return { effective: 'list', preferred, disabled };
  }
  if (preferred === 'office' && !o.office.ok) {
    return { effective: 'graph', preferred, disabled, banner: { text: `Office isn't available: ${o.office.reason} Showing Graph.`, retry: false } };
  }
  if (preferred === 'office' && o.officeIssue) {
    return { effective: 'graph', preferred, disabled, banner: { text: `Office stopped: ${o.officeIssue.reason}`, retry: o.officeIssue.retryable } };
  }
  return { effective: preferred, preferred, disabled };
}
