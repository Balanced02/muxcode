// Session background work: sub-agents, workflows and background tasks (frozen contract A1; docs/ARCHITECTURE.md §3 derived view).
//
// Pure TS: NO node/electron imports. All timestamps are epoch milliseconds (frame `end_time` is already ms).
// Decode leniently: ignore unknown frame types and fields. Never keep `prompt`/`promptPreview`/script text — cap or drop it.
// Wire/disk facts behind the rules here are in scratchpad reports/research-agents.md §1 (stream protocol) and §2 (on-disk layout),
// verified for CLI 2.1.273 / SDK 0.3.273; TF 5.8 keeps them current (its 2.1.292 block: run ids, parent tasks, the completion order).
//
// One state per CLI process: the caller creates a fresh one on every spawn. `system/init` arrives at the start of EVERY turn, not once
// per process (TF 5.8, 5.9), so it is not an epoch and changes no task here. A task's runs: a resumed sub-agent (a SendMessage, or a
// shell it launched finishing) sends `task_started` again with the same task_id; `run_id` (2.1.292) names the run, and a frame naming an
// older run is late and dropped.

import type { EffortLevel } from '../models';

export type BgKind = 'agent' | 'workflow' | 'shell' | 'monitor' | 'remote' | 'other';
export type BgStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'stopped' | 'ended';
// `ended` = was running/queued/paused but the parent process is gone (dropped from the level signal, or the parent dead).
// It is never a live status.

/**
 * Why a `stopped` task stopped, when the CLI says (TF 5.8): `time_limit` = a background command reached its background time limit
 * (2.1.292 stops a chat session's background Bash after 30 min by default; known only from the notification's summary text);
 * `worker_restart` = the notification's `reason` (the worker restarted and found the task orphaned). MuxCode's own stop_task and the
 * SIGTERM teardown give none.
 */
export type BgStopReason = 'time_limit' | 'worker_restart';

export interface BgUsage {
  tokens?: number;
  toolUses?: number;
  durationMs?: number;
}

export interface WorkflowPhaseView {
  index: number;
  title: string;
  detail?: string;
}

export interface WorkflowAgentView {
  index: number;
  label: string;
  phaseIndex?: number;
  phaseTitle?: string;
  agentId?: string;
  agentType?: string;
  state: 'queued' | 'running' | 'done' | 'error';
  cached?: boolean;
  model?: string;
  isolation?: 'worktree' | 'remote';
  queuedAt?: number;
  startedAt?: number;
  lastProgressAt?: number;
  tokens?: number;
  toolCalls?: number;
  durationMs?: number;
  lastToolName?: string;
  lastToolSummary?: string;
  error?: string;
  attempt?: number;
}

export interface BackgroundTask {
  id: string;
  wireType?: string;
  kind: BgKind;
  status: BgStatus;
  background: boolean;
  title: string;
  name?: string;
  agentType?: string;
  model?: string;
  /** The launching call's tool_use id: the Agent call for a sub-agent, kept across resumed runs (a resume's own id is a SendMessage's). */
  toolUseId?: string;
  spawnDepth?: number;
  /** The first start; a resumed run keeps it, so the identity colour and the order stay put. */
  startedAt?: number;
  endedAt?: number;
  lastActivity?: string;
  summary?: string;
  error?: string;
  usage?: BgUsage;
  /**
   * The wire `run_id` of the run shown (CLI 2.1.292+, TF 5.8). Not the workflow's `wf_…` run (`workflow.runId`): a resumed task keeps its
   * task id and gets a new one.
   */
  taskRunId?: string;
  /** Runs this process has seen, from the second on: more than 1 means the task was resumed. */
  runs?: number;
  /** When the run shown started (epoch ms), set from the second run on; `startedAt` stays the first start. */
  runStartedAt?: number;
  /**
   * When a task that started in the foreground (`is_backgrounded:false`) moved to the background (the `task_updated` that says so, epoch
   * ms): a person's send now, or Ctrl+B. A Bash moved there gets its background time limit's default from this moment (TF 5.8).
   */
  backgroundedAt?: number;
  /**
   * The sub-agent task whose agent launched this one (`parent_task_id`, or the agent meta's `parentAgentId`). Absent for the main thread.
   * The parent may be gone or never listed: a view treats an id it cannot find as no parent (TF 5.8).
   */
  parentTaskId?: string;
  /** The effort the Agent call asked for (its `effort` input, or the agent's meta, 2.1.292). Absent when none was asked. */
  effort?: EffortLevel;
  /** Why a `stopped` task stopped, when the CLI said (TF 5.8). */
  stopReason?: BgStopReason;
  worktree?: { path: string; branch?: string };
  workflow?: {
    runId?: string;
    scriptPath?: string;
    transcriptDir?: string;
    phases: WorkflowPhaseView[];
    agents: WorkflowAgentView[];
    agentCount?: number;
  };
  ambient?: boolean;
  source: 'live' | 'transcript' | 'disk';
}

// ---------------------------------------------------------------------------------------------------------------
// Internal (opaque) state. Callers treat BackgroundState as a black box and never read these fields.
// ---------------------------------------------------------------------------------------------------------------

interface WorkflowInternal {
  runId?: string;
  scriptPath?: string;
  transcriptDir?: string;
  phases: Map<number, WorkflowPhaseView>;
  agents: Map<string, WorkflowAgentView>;
  agentCount?: number;
}

interface TaskInternal {
  id: string;
  wireType?: string;
  kind: BgKind;
  status: BgStatus;
  background: boolean;
  title: string;
  name?: string;
  agentType?: string;
  model?: string;
  toolUseId?: string;
  spawnDepth?: number;
  startedAt?: number;
  endedAt?: number;
  lastActivity?: string;
  summary?: string;
  error?: string;
  usage?: BgUsage;
  runId?: string; // the wire run_id of the run shown (public `taskRunId`)
  runs?: number;
  runStartedAt?: number;
  backgroundedAt?: number;
  parentTaskId?: string;
  effort?: EffortLevel;
  stopReason?: BgStopReason;
  worktree?: { path: string; branch?: string };
  workflow?: WorkflowInternal;
  ambient?: boolean;
  source: 'live' | 'transcript' | 'disk';
  wasPresent: boolean; // seen at least once in a background_tasks_changed level signal
}

/** What a launch's tool result knows about its task that no task_* frame carries (TF 5.8 "How Agent/Workflow tool calls surface"). */
interface LaunchFacts {
  runId?: string;
  transcriptDir?: string;
  scriptPath?: string;
  model?: string;
}

export interface BackgroundState {
  /* opaque internal maps; not part of the wire */
  tasks: Map<string, TaskInternal>;
  present: Set<string> | null; // last background_tasks_changed membership (ids); null until the first one arrives
  launches: Map<string, LaunchFacts>; // launch results that arrived before their task_started, by task id (bounded)
  efforts: Map<string, EffortLevel>; // an Agent call's `effort` input held for its task_started, by tool_use id (bounded)
  initSeen: boolean; // a system/init has arrived: this state's process has had its first turn
}

/** Launch results held for a task_started that has not arrived yet. A result whose task never starts is dropped oldest-first. */
const MAX_HELD_LAUNCHES = 32;
/** Agent-call efforts held the same way. */
const MAX_HELD_EFFORTS = 32;

/** The end of a background command's summary when the CLI stopped it at its background time limit (CLI 2.1.292, TF 5.8). */
export const TIME_LIMIT_SUMMARY_SUFFIX = ' was stopped after reaching its background time limit';

// ---------------------------------------------------------------------------------------------------------------
// Small local helpers (do not import from reducer.ts — this module is self-contained).
// ---------------------------------------------------------------------------------------------------------------

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** Epoch ms from a number, or from an ISO string (transcript records carry `timestamp` as ISO). */
function toMs(v: unknown): number | undefined {
  const n = num(v);
  if (n !== undefined) return n;
  const s = str(v);
  if (!s) return undefined;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : undefined;
}

const EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function effortOf(v: unknown): EffortLevel | undefined {
  return typeof v === 'string' && EFFORTS.has(v) ? (v as EffortLevel) : undefined;
}

/**
 * Why a task stopped (TF 5.8): `worker_restart` from the notification's `reason`, `time_limit` from the summary the CLI writes when a
 * background command reaches its time limit. Nothing for any other stop: MuxCode's own stop_task ("… was stopped") and the SIGTERM
 * teardown (the bare description) name no cause.
 */
function stopReasonOf(status: BgStatus, reason: unknown, summary: string | undefined): BgStopReason | undefined {
  if (status !== 'stopped') return undefined;
  if (reason === 'worker_restart') return 'worker_restart';
  if (summary && summary.trimEnd().endsWith(TIME_LIMIT_SUMMARY_SUFFIX)) return 'time_limit';
  return undefined;
}

/** Collapse whitespace and clip to n chars (ellipsis on overflow). Returns the input untouched when falsy/empty. */
function cap(s: string | undefined, n = 200): string | undefined {
  if (!s) return s;
  const collapsed = s.replace(/\s+/g, ' ').trim();
  if (!collapsed) return collapsed;
  const chars = Array.from(collapsed);
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : collapsed;
}

function isLive(s: BgStatus): boolean {
  return s === 'running' || s === 'queued' || s === 'paused';
}

function isTerminal(s: BgStatus): boolean {
  return s === 'completed' || s === 'failed' || s === 'stopped' || s === 'ended';
}

/** task_type -> kind (research-agents §1.1). */
function mapKind(taskType: string | undefined, frame: Obj): BgKind {
  switch (taskType) {
    case 'local_agent':
      return 'agent';
    case 'local_workflow':
      return 'workflow';
    case 'local_bash':
      return frame.kind === 'monitor' || /monitor/i.test(str(frame.description) ?? '') ? 'monitor' : 'shell';
    case 'remote_agent':
      return 'remote';
    case 'monitor_mcp':
    case 'monitor_ws':
      return 'monitor';
    case 'in_process_teammate':
      return 'agent';
    case 'mcp_task':
      return 'other';
    default:
      return 'other';
  }
}

/** Fallback title when a task carries no description/name (research-agents §1.1 friendly labels). */
function kindLabel(kind: BgKind): string {
  switch (kind) {
    case 'agent':
      return 'Agent';
    case 'workflow':
      return 'Workflow';
    case 'shell':
      return 'Shell';
    case 'monitor':
      return 'Monitor';
    case 'remote':
      return 'Cloud session';
    default:
      return 'Task';
  }
}

/** task_updated patch status -> BgStatus (research-agents §1.2). Unknown -> undefined (leave as-is). */
function mapStatus(s: string | undefined): BgStatus | undefined {
  switch (s) {
    case 'pending':
      return 'queued';
    case 'running':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'killed':
      return 'stopped';
    case 'paused':
      return 'paused';
    default:
      return undefined;
  }
}

/** task_notification status -> terminal BgStatus (killed -> stopped; research-agents §1.2). */
function mapNotifStatus(s: string): BgStatus {
  switch (s) {
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'stopped':
    case 'killed':
      return 'stopped';
    default:
      return 'completed';
  }
}

/** workflow_agent.state -> WorkflowAgentView.state (research-agents §1.2: `start` with no startedAt = queued). */
function mapAgentState(s: string | undefined, entry: Obj): WorkflowAgentView['state'] {
  switch (s) {
    case 'start':
      return entry.startedAt != null ? 'running' : 'queued';
    case 'progress':
      return 'running';
    case 'done':
      return 'done';
    case 'error':
      return 'error';
    default:
      return 'running';
  }
}

function readUsage(u: Obj): BgUsage {
  const out: BgUsage = {};
  const tokens = num(u.total_tokens);
  if (tokens !== undefined) out.tokens = tokens;
  const toolUses = num(u.tool_uses);
  if (toolUses !== undefined) out.toolUses = toolUses;
  const durationMs = num(u.duration_ms);
  if (durationMs !== undefined) out.durationMs = durationMs;
  return out;
}

function ensureWorkflow(t: TaskInternal): WorkflowInternal {
  if (!t.workflow) t.workflow = { phases: new Map(), agents: new Map() };
  return t.workflow;
}

/** Get an existing task, or create a fresh running one (default background, non-terminal). `source` is used only on create. */
function upsert(state: BackgroundState, id: string, source: TaskInternal['source']): TaskInternal {
  let t = state.tasks.get(id);
  if (!t) {
    t = { id, kind: 'other', status: 'running', background: true, title: '', source, wasPresent: false };
    state.tasks.set(id, t);
  }
  return t;
}

// ---------------------------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------------------------

export function createBackgroundState(): BackgroundState {
  return { tasks: new Map(), present: null, launches: new Map(), efforts: new Map(), initSeen: false };
}

/**
 * Apply one live stream frame: system task_started / task_updated / task_progress / task_notification and
 * background_tasks_changed, a `user` frame whose `tool_use_result` is an Agent or Workflow launch, and an `assistant` frame whose Agent
 * call asks for an effort. Returns true when the visible task set or fields changed. Ignores unrelated or unknown frames. `system/init`
 * changes no task: it starts every turn, not a process (TF 5.8), and the caller already starts a fresh state on every spawn.
 */
export function applyBackgroundFrame(state: BackgroundState, frame: unknown, now: number): boolean {
  if (!isObj(frame)) return false;
  if (frame.type === 'user') return onLaunchResult(state, frame.tool_use_result);
  if (frame.type === 'assistant') return onAgentCalls(state, frame.message);
  if (frame.type !== 'system') return false;
  switch (frame.subtype) {
    case 'init':
      // The first one a fresh state sees is a new process's first turn: it reports a change once, so the caller replaces the list it
      // last published — after a respawn, the previous process's tasks — with this state's. Every later one is just the next turn.
      if (state.initSeen) return false;
      state.initSeen = true;
      return true;
    case 'task_started':
      return onTaskStarted(state, frame, now);
    case 'task_updated':
      return onTaskUpdated(state, frame, now);
    case 'task_progress':
      return onTaskProgress(state, frame);
    case 'task_notification':
      return onTaskNotification(state, frame, now);
    case 'background_tasks_changed':
      return onTasksChanged(state, frame);
    default:
      return false;
  }
}

/**
 * A run starts: a new task, or a known one again (TF 5.8). A `run_id` sorting after the stored one is a new run, one sorting before it a
 * late frame (dropped); without run ids (2.1.284) a `task_started` for a task that has already ended is a new run, since the CLI sends
 * one only for a new task or a re-registration after its notification. A new run is live again and starts from nothing — its status,
 * end, summary, error, usage and activity are the run's own — but keeps `startedAt` and the FIRST `tool_use_id`: the launching Agent
 * call, which the agent's frames and its meta name (a resume's own id is the SendMessage's).
 */
function onTaskStarted(state: BackgroundState, frame: Obj, now: number): boolean {
  const id = str(frame.task_id);
  if (!id) return false;
  const existing = state.tasks.get(id);
  const runId = str(frame.run_id);
  let newRun = false;
  if (existing) {
    if (runId !== undefined && existing.runId !== undefined) {
      if (runId < existing.runId) return false;
      newRun = runId > existing.runId;
    } else {
      newRun = isTerminal(existing.status);
    }
  }
  const t = existing ?? upsert(state, id, 'live');
  if (runId !== undefined) t.runId = runId;
  if (newRun) {
    t.status = 'running';
    delete t.endedAt;
    delete t.summary;
    delete t.error;
    delete t.usage;
    delete t.lastActivity;
    delete t.stopReason;
    delete t.backgroundedAt;
    t.runs = (t.runs ?? 1) + 1;
    t.runStartedAt = now;
  }
  const parent = str(frame.parent_task_id);
  if (parent !== undefined && t.parentTaskId === undefined) t.parentTaskId = parent;
  const wireType = str(frame.task_type);
  if (wireType !== undefined) t.wireType = wireType;
  t.kind = mapKind(wireType, frame);
  // Derive a title from description/workflow_name and immediately drop the raw prompt (never stored).
  t.title = cap(str(frame.description) ?? str(frame.workflow_name) ?? '', 120) || kindLabel(t.kind);
  const name = str(frame.workflow_name);
  if (name !== undefined) t.name = name;
  t.background = frame.is_backgrounded !== false;
  t.ambient = frame.ambient === true || frame.skip_transcript === true;
  const agentType = str(frame.subagent_type);
  if (agentType !== undefined) t.agentType = agentType;
  const toolUseId = str(frame.tool_use_id);
  if (toolUseId !== undefined && t.toolUseId === undefined) t.toolUseId = toolUseId;
  const spawnDepth = num(frame.spawn_depth);
  if (spawnDepth !== undefined) t.spawnDepth = spawnDepth;
  if (t.startedAt === undefined) t.startedAt = now;
  if (t.kind === 'workflow') ensureWorkflow(t);
  const held = state.launches.get(id);
  if (held) {
    attachLaunch(t, held);
    state.launches.delete(id);
  }
  if (toolUseId !== undefined) {
    const effort = state.efforts.get(toolUseId);
    if (effort !== undefined) {
      if (t.kind === 'agent' && t.effort === undefined) t.effort = effort;
      state.efforts.delete(toolUseId);
    }
  }
  if (!isTerminal(t.status)) t.status = 'running';
  return true;
}

/** A frame naming a run that sorts before the one shown is late (the SDK's rule: run ids sort by plain string comparison; TF 5.8). */
function isStale(t: TaskInternal, frame: Obj): boolean {
  const runId = str(frame.run_id);
  return runId !== undefined && t.runId !== undefined && runId < t.runId;
}

function onTaskUpdated(state: BackgroundState, frame: Obj, now: number): boolean {
  const id = str(frame.task_id);
  const t = id ? state.tasks.get(id) : undefined;
  if (!t || isStale(t, frame)) return false;
  const patch = frame.patch;
  if (!isObj(patch)) return false;
  const st = mapStatus(str(patch.status));
  if (st) t.status = st;
  const desc = str(patch.description);
  if (desc) {
    const capped = cap(desc, 120);
    if (capped) t.title = capped;
  }
  const end = num(patch.end_time);
  if (end !== undefined) t.endedAt = end;
  const err = str(patch.error);
  if (err !== undefined) t.error = err;
  if ('is_backgrounded' in patch) {
    const background = patch.is_backgrounded !== false;
    // The move itself: a foreground task going to the background. Its first move counts; the CLI never moves one back.
    if (background && !t.background && t.backgroundedAt === undefined) t.backgroundedAt = now;
    t.background = background;
  }
  return true;
}

function onTaskProgress(state: BackgroundState, frame: Obj): boolean {
  const id = str(frame.task_id);
  if (!id) return false;
  const known = state.tasks.get(id);
  if (known && isStale(known, frame)) return false;
  const t = upsert(state, id, 'live');
  if (t.runId === undefined) {
    const runId = str(frame.run_id);
    if (runId !== undefined) t.runId = runId;
  }
  const desc = str(frame.description);
  if (desc) {
    t.lastActivity = cap(desc, 200);
  } else {
    const lastTool = str(frame.last_tool_name);
    if (lastTool) t.lastActivity = cap(lastTool, 200);
  }
  if (isObj(frame.usage)) t.usage = readUsage(frame.usage);
  // Absent workflow_progress (throttled 10s batches omit it) -> keep the previous arrays.
  if (Array.isArray(frame.workflow_progress)) mergeWorkflowProgress(t, frame.workflow_progress);
  return true;
}

function onTaskNotification(state: BackgroundState, frame: Obj, now: number): boolean {
  const status = str(frame.status);
  if (!status) return false; // a Monitor *event* notification (no <status>) is not a completion — ignore.
  const id = str(frame.task_id);
  if (!id) return false;
  const known = state.tasks.get(id);
  if (known && isStale(known, frame)) return false;
  const t = upsert(state, id, 'live');
  if (t.runId === undefined) {
    const runId = str(frame.run_id);
    if (runId !== undefined) t.runId = runId;
  }
  t.status = mapNotifStatus(status);
  t.endedAt = now;
  const summary = str(frame.summary);
  if (summary) t.summary = cap(summary, 200);
  const stopReason = stopReasonOf(t.status, frame.reason, summary);
  if (stopReason) t.stopReason = stopReason;
  else delete t.stopReason;
  if (isObj(frame.usage)) t.usage = { ...(t.usage ?? {}), ...readUsage(frame.usage) };
  return true;
}

/** The level signal: membership, and (2.1.292) each entry's `parent_task_id` for a task that started without one. */
function onTasksChanged(state: BackgroundState, frame: Obj): boolean {
  const arr = Array.isArray(frame.tasks) ? frame.tasks : [];
  const ids: string[] = [];
  for (const entry of arr) {
    const id = isObj(entry) ? str(entry.task_id) : undefined;
    if (!id) continue;
    ids.push(id);
    const t = state.tasks.get(id);
    const parent = str((entry as Obj).parent_task_id);
    if (t && parent !== undefined && t.parentTaskId === undefined) t.parentTaskId = parent;
  }
  state.present = new Set(ids);
  for (const id of ids) {
    const t = state.tasks.get(id);
    if (t) t.wasPresent = true;
  }
  return true;
}

/**
 * An assistant message's Agent calls: the `effort` one asks for (2.1.292; the CLI ignores it for a fork, and writes the effort it used
 * into the agent's meta, which applyDiskAgentMeta reads). It goes onto the task the call launched (`tool_use_id`), or is held for that
 * task_started. A call that asks for no effort leaves nothing, so a view never shows an effort nobody asked for.
 */
function onAgentCalls(state: BackgroundState, message: unknown): boolean {
  if (!isObj(message) || !Array.isArray(message.content)) return false;
  let changed = false;
  for (const block of message.content) {
    if (!isObj(block) || block.type !== 'tool_use' || (block.name !== 'Agent' && block.name !== 'Task')) continue;
    const toolUseId = str(block.id);
    const effort = isObj(block.input) ? effortOf(block.input.effort) : undefined;
    if (!toolUseId || !effort) continue;
    const t = [...state.tasks.values()].find((x) => x.toolUseId === toolUseId);
    if (t) {
      if (t.kind === 'agent' && t.effort === undefined) {
        t.effort = effort;
        changed = true;
      }
      continue;
    }
    if (state.efforts.size >= MAX_HELD_EFFORTS) {
      const oldest = state.efforts.keys().next().value;
      if (oldest !== undefined) state.efforts.delete(oldest);
    }
    state.efforts.set(toolUseId, effort);
  }
  return changed;
}

function mergeWorkflowProgress(t: TaskInternal, entries: unknown[]): void {
  const wf = ensureWorkflow(t);
  mergeWorkflowProgressEntries(wf.phases, wf.agents, entries);
  wf.agentCount = wf.agents.size;
}

/**
 * Upsert one `workflow_progress` array into a workflow's phase and agent maps. The live reducer and the disk reader's run snapshots
 * both use it, so a live run and its snapshot read alike. The rule is the CLI's own (TF 5.8): each entry is keyed `${type}:${index}`,
 * so a workflow agent is a SLOT, not an agentId. A queued slot has no agentId yet and a retry respawns the slot under a new one; keying
 * by agentId would leave a frozen twin of the slot behind. Present fields overlay the slot's previous view. `workflow_log` entries never
 * arrive over the wire, and unknown entry types are ignored.
 */
export function mergeWorkflowProgressEntries(
  phases: Map<number, WorkflowPhaseView>,
  agents: Map<string, WorkflowAgentView>,
  entries: readonly unknown[],
): void {
  for (const entry of entries) {
    if (!isObj(entry)) continue;
    if (entry.type === 'workflow_phase') {
      const index = num(entry.index);
      if (index === undefined) continue;
      const phase: WorkflowPhaseView = { index, title: str(entry.title) ?? '' };
      const detail = str(entry.detail);
      if (detail !== undefined) phase.detail = detail;
      phases.set(index, phase);
    } else if (entry.type === 'workflow_agent') {
      const index = num(entry.index);
      const agentId = str(entry.agentId);
      // `index` is required on the wire; an off-spec entry without one falls back to its agentId rather than sharing one slot.
      const key = index !== undefined ? `${index}` : `id:${agentId ?? ''}`;
      agents.set(key, buildAgentView(agents.get(key), entry, index, agentId));
    }
  }
}

/**
 * Settle the agents of a workflow that has finished or whose process is gone. Its last progress can still list agents as `running` or
 * `queued`: the run was stopped or ended before every agent settled, and none of them will progress again. They are marked `error`,
 * as the CLI's desktop does (TF 5.8), so a finished run never shows a spinner next to an agent that is not working. Mutates in place.
 */
export function settleWorkflowAgents(agents: WorkflowAgentView[]): void {
  for (const a of agents) if (a.state === 'running' || a.state === 'queued') a.state = 'error';
}

/** Overlay the present fields of a workflow_agent entry onto the slot's existing view (copy each field only when present/typed). */
function buildAgentView(
  existing: WorkflowAgentView | undefined,
  entry: Obj,
  index: number | undefined,
  agentId: string | undefined,
): WorkflowAgentView {
  // A retry respawns the slot under a new agentId (the journal re-opens the same key, TF 5.8), and the CLI replaces the slot's entry. The
  // failed attempt's per-run facts (its error, last tool line, counters, timings) must not linger on the new one, so only what names the
  // slot is kept before the new entry is overlaid.
  const respawned = existing?.agentId !== undefined && agentId !== undefined && agentId !== existing.agentId;
  const v: WorkflowAgentView = !existing
    ? { index: index ?? 0, label: '', state: 'running' }
    : respawned
      ? slotOf(existing)
      : { ...existing };
  if (index !== undefined) v.index = index;
  const label = str(entry.label);
  if (label !== undefined) v.label = label;
  const rawState = str(entry.state);
  if (rawState !== undefined) v.state = mapAgentState(rawState, entry);
  const phaseIndex = num(entry.phaseIndex);
  if (phaseIndex !== undefined) v.phaseIndex = phaseIndex;
  const phaseTitle = str(entry.phaseTitle);
  if (phaseTitle !== undefined) v.phaseTitle = phaseTitle;
  if (agentId !== undefined) v.agentId = agentId;
  const agentType = str(entry.agentType);
  if (agentType !== undefined) v.agentType = agentType;
  if (typeof entry.cached === 'boolean') v.cached = entry.cached;
  const model = str(entry.model);
  if (model !== undefined) v.model = model;
  const iso = str(entry.isolation);
  if (iso === 'worktree' || iso === 'remote') v.isolation = iso;
  const queuedAt = num(entry.queuedAt);
  if (queuedAt !== undefined) v.queuedAt = queuedAt;
  const startedAt = num(entry.startedAt);
  if (startedAt !== undefined) v.startedAt = startedAt;
  const lastProgressAt = num(entry.lastProgressAt);
  if (lastProgressAt !== undefined) v.lastProgressAt = lastProgressAt;
  const tokens = num(entry.tokens);
  if (tokens !== undefined) v.tokens = tokens;
  const toolCalls = num(entry.toolCalls);
  if (toolCalls !== undefined) v.toolCalls = toolCalls;
  const durationMs = num(entry.durationMs);
  if (durationMs !== undefined) v.durationMs = durationMs;
  const lastToolName = str(entry.lastToolName);
  if (lastToolName !== undefined) v.lastToolName = lastToolName;
  const lastToolSummary = cap(str(entry.lastToolSummary), 200);
  if (lastToolSummary !== undefined) v.lastToolSummary = lastToolSummary;
  const error = str(entry.error);
  if (error !== undefined) v.error = error;
  const attempt = num(entry.attempt);
  if (attempt !== undefined) v.attempt = attempt;
  return v;
}

/** The part of a workflow agent's view that names its slot rather than one attempt at it. */
function slotOf(a: WorkflowAgentView): WorkflowAgentView {
  const v: WorkflowAgentView = { index: a.index, label: a.label, state: 'running' };
  if (a.phaseIndex !== undefined) v.phaseIndex = a.phaseIndex;
  if (a.phaseTitle !== undefined) v.phaseTitle = a.phaseTitle;
  return v;
}

/**
 * A launch's tool result, from a live `user` frame's `tool_use_result`. It carries facts no task_* frame does (TF 5.8 "How Agent/Workflow
 * tool calls surface"): a Workflow's runId, transcriptDir and scriptPath, so a workflow agent's transcript resolves without scanning every
 * run dir, and an Agent's resolved model. They are attached to the live task by id (a Workflow result's `taskId` is the task's `w<8>` id;
 * an Agent's `agentId` is its task id). A result that arrives before its task_started is held until then, so a result alone never invents
 * a task. Any other tool result is ignored.
 */
function onLaunchResult(state: BackgroundState, result: unknown): boolean {
  const launch = launchFacts(result);
  if (!launch) return false;
  const t = state.tasks.get(launch.id);
  if (t) return attachLaunch(t, launch.facts);
  if (state.launches.size >= MAX_HELD_LAUNCHES) {
    const oldest = state.launches.keys().next().value;
    if (oldest !== undefined) state.launches.delete(oldest);
  }
  state.launches.set(launch.id, launch.facts);
  return false; // nothing visible yet
}

function launchFacts(r: unknown): { id: string; facts: LaunchFacts } | undefined {
  if (!isObj(r) || r.status !== 'async_launched') return undefined;
  const taskId = str(r.taskId);
  if (taskId) {
    const facts = workflowLaunchFacts(r);
    return facts ? { id: taskId, facts } : undefined;
  }
  const agentId = str(r.agentId);
  const model = str(r.resolvedModel);
  return agentId && model ? { id: agentId, facts: { model } } : undefined;
}

/** runId / transcriptDir / scriptPath from a Workflow `async_launched` result; undefined for a failed launch or another task type. */
function workflowLaunchFacts(r: Obj): LaunchFacts | undefined {
  if (r.error || (r.taskType !== undefined && r.taskType !== 'local_workflow')) return undefined;
  const facts: LaunchFacts = {};
  const runId = str(r.runId);
  if (runId) facts.runId = runId;
  const transcriptDir = str(r.transcriptDir);
  if (transcriptDir) facts.transcriptDir = transcriptDir;
  const scriptPath = str(r.scriptPath);
  if (scriptPath) facts.scriptPath = scriptPath;
  return Object.keys(facts).length > 0 ? facts : undefined;
}

function attachLaunch(t: TaskInternal, f: LaunchFacts): boolean {
  if (f.runId !== undefined || f.transcriptDir !== undefined || f.scriptPath !== undefined) {
    const wf = ensureWorkflow(t);
    if (f.runId !== undefined) wf.runId = f.runId;
    if (f.transcriptDir !== undefined) wf.transcriptDir = f.transcriptDir;
    if (f.scriptPath !== undefined) wf.scriptPath = f.scriptPath;
  }
  if (f.model !== undefined) t.model = f.model;
  return true;
}

/**
 * Keep what the disk reader learned about a live agent from its `agent-<id>.meta.json` (TF 5.8): agentType, model, effort, toolUseId,
 * spawnDepth, the parent agent and worktree. No task_* frame carries a model (unless the launch result had `resolvedModel`), an effort
 * or a worktree, and the disk reader only
 * surfaces an agent while it can tell it is running (a fresh transcript under a live parent), so a merge alone would drop them again once
 * the agent finishes, goes quiet for 180 s, falls out of the newest-N cap or its parent exits. Stored on the reducer's task, they stay.
 * Only these static facts cross over, and only where the live task lacks them; status, title, times and activity stay the frames'.
 * `disk` is `backgroundDisk()`'s list; a disk agent's id is its agentId, which is a local agent's task id. Returns true when a task changed.
 */
export function applyDiskAgentMeta(state: BackgroundState, disk: readonly BackgroundTask[]): boolean {
  let changed = false;
  for (const d of disk) {
    if (d.kind !== 'agent') continue;
    const t = state.tasks.get(d.id);
    if (!t || t.kind !== 'agent') continue;
    const fill: Partial<Pick<TaskInternal, 'agentType' | 'model' | 'effort' | 'toolUseId' | 'spawnDepth' | 'parentTaskId' | 'worktree'>> = {};
    if (t.agentType === undefined && d.agentType !== undefined) fill.agentType = d.agentType;
    if (t.model === undefined && d.model !== undefined) fill.model = d.model;
    if (t.effort === undefined && d.effort !== undefined) fill.effort = d.effort;
    if (t.toolUseId === undefined && d.toolUseId !== undefined) fill.toolUseId = d.toolUseId;
    if (t.spawnDepth === undefined && d.spawnDepth !== undefined) fill.spawnDepth = d.spawnDepth;
    if (t.parentTaskId === undefined && d.parentTaskId !== undefined) fill.parentTaskId = d.parentTaskId;
    if (t.worktree === undefined && d.worktree !== undefined) fill.worktree = { ...d.worktree };
    if (Object.keys(fill).length === 0) continue;
    Object.assign(t, fill);
    changed = true;
  }
  return changed;
}

/**
 * Apply one transcript record (terminal/external replay; best-effort). Two shapes matter:
 *  - a tool_result with status `async_launched` (an Agent or Workflow launch);
 *  - a `user` record with origin.kind 'task-notification' (or `<task-notification>` in its content) — a settle: its `<status>` (`killed`
 *    reads `stopped`), its `<summary>` (and from it a time-limit stop, TF 5.8) and the record's ISO `timestamp` as the end.
 * Returns true when a task was created or updated.
 */
export function applyBackgroundRecord(state: BackgroundState, record: unknown): boolean {
  if (!isObj(record)) return false;

  const r = record.toolUseResult;
  if (isObj(r) && r.status === 'async_launched') {
    const agentId = str(r.agentId);
    if (agentId) {
      const t = upsert(state, agentId, 'transcript');
      t.kind = 'agent';
      t.title = cap(str(r.description), 120) || 'Agent';
      t.source = 'transcript';
      t.background = true;
      if (!isTerminal(t.status)) t.status = 'running';
      return true;
    }
    const taskId = str(r.taskId);
    if (r.taskType === 'local_workflow' && !r.error && taskId) {
      const t = upsert(state, taskId, 'transcript');
      t.kind = 'workflow';
      const name = str(r.workflowName);
      if (name !== undefined) t.name = name;
      if (!t.title) t.title = (name ? cap(name, 120) : undefined) ?? 'Workflow';
      ensureWorkflow(t);
      const facts = workflowLaunchFacts(r);
      if (facts) attachLaunch(t, facts);
      t.source = 'transcript';
      t.background = true;
      if (!isTerminal(t.status)) t.status = 'running';
      return true;
    }
    return false;
  }

  if (record.type === 'user') {
    const origin = record.origin;
    const content = concatContent(record);
    if ((isObj(origin) && origin.kind === 'task-notification') || content.includes('<task-notification>')) {
      const taskId = matchTag(content, 'task-id');
      const status = matchTag(content, 'status');
      if (taskId && status) {
        const t = upsert(state, taskId, 'transcript');
        t.status = mapNotifStatus(status);
        const ts = toMs(record.timestamp);
        if (ts !== undefined) t.endedAt = ts;
        const summary = matchTag(content, 'summary');
        if (summary) t.summary = cap(summary, 200);
        const stopReason = stopReasonOf(t.status, undefined, summary);
        if (stopReason) t.stopReason = stopReason;
        else delete t.stopReason;
        return true;
      }
    }
  }

  return false;
}

/** Concatenate the string content of a record (top-level `content`, `message.content`, and text blocks). */
function concatContent(record: Obj): string {
  const parts: string[] = [];
  const push = (v: unknown): void => {
    const s = str(v);
    if (s) parts.push(s);
  };
  const pushBlocks = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const b of v) {
        if (isObj(b)) {
          push(b.text);
          push(b.content);
        } else {
          push(b);
        }
      }
    } else {
      push(v);
    }
  };
  pushBlocks(record.content);
  if (isObj(record.message)) pushBlocks(record.message.content);
  return parts.join('\n');
}

function matchTag(content: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}>([^<]+)</${tag}>`).exec(content);
  return m ? m[1]!.trim() : undefined;
}

/**
 * Materialise the task list. When `parentAlive` is false, tasks still running/queued/paused become `ended`. Backgrounded non-ambient
 * tasks that have dropped out of the level signal (a paused one excepted) also become `ended`. A
 * real terminal status from a notification already sits in task.status and wins (it is not live). A workflow shown with a terminal
 * status has its leftover running/queued agents settled to `error`. Newest activity first; ambient tasks are included.
 */
export function backgroundTasks(state: BackgroundState, o: { parentAlive: boolean }): BackgroundTask[] {
  const out = [...state.tasks.values()].map((t) => toPublic(t, displayStatus(state, t, o.parentAlive)));
  out.sort((a, b) => {
    const la = isLive(a.status);
    const lb = isLive(b.status);
    if (la !== lb) return la ? -1 : 1;
    if (la) {
      const sa = a.startedAt ?? 0;
      const sb = b.startedAt ?? 0;
      if (sa !== sb) return sb - sa;
    } else {
      const ea = a.endedAt ?? 0;
      const eb = b.endedAt ?? 0;
      if (ea !== eb) return eb - ea;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return out;
}

function displayStatus(state: BackgroundState, t: TaskInternal, parentAlive: boolean): BgStatus {
  if (!isLive(t.status)) return t.status; // a real terminal status wins.
  // The level signal lists only running and pending tasks (TF 5.8), so a paused workflow leaves it by design; reading that as "gone" would
  // end the run and settle its agents while it waits to resume.
  const droppedFromLevel =
    t.status !== 'paused' && t.wasPresent && state.present !== null && !state.present.has(t.id) && t.background !== false && !t.ambient;
  if (!parentAlive || droppedFromLevel) return 'ended';
  return t.status;
}

function toPublic(t: TaskInternal, status: BgStatus): BackgroundTask {
  const task: BackgroundTask = { id: t.id, kind: t.kind, status, background: t.background, title: t.title, source: t.source };
  if (t.wireType !== undefined) task.wireType = t.wireType;
  if (t.name !== undefined) task.name = t.name;
  if (t.agentType !== undefined) task.agentType = t.agentType;
  if (t.model !== undefined) task.model = t.model;
  if (t.toolUseId !== undefined) task.toolUseId = t.toolUseId;
  if (t.spawnDepth !== undefined) task.spawnDepth = t.spawnDepth;
  if (t.startedAt !== undefined) task.startedAt = t.startedAt;
  if (t.endedAt !== undefined) task.endedAt = t.endedAt;
  if (t.lastActivity !== undefined) task.lastActivity = t.lastActivity;
  if (t.summary !== undefined) task.summary = t.summary;
  if (t.error !== undefined) task.error = t.error;
  if (t.usage && Object.keys(t.usage).length > 0) task.usage = { ...t.usage };
  if (t.runId !== undefined) task.taskRunId = t.runId;
  if (t.runs !== undefined) task.runs = t.runs;
  if (t.runStartedAt !== undefined) task.runStartedAt = t.runStartedAt;
  if (t.backgroundedAt !== undefined) task.backgroundedAt = t.backgroundedAt;
  if (t.parentTaskId !== undefined) task.parentTaskId = t.parentTaskId;
  if (t.effort !== undefined) task.effort = t.effort;
  // A reason belongs to the stop it explains: an `ended` (the process went) or a resumed task shows none.
  if (t.stopReason !== undefined && status === 'stopped') task.stopReason = t.stopReason;
  if (t.worktree !== undefined) task.worktree = { ...t.worktree };
  if (t.ambient !== undefined) task.ambient = t.ambient;
  if (t.workflow !== undefined) task.workflow = toPublicWorkflow(t.workflow, isTerminal(status));
  return task;
}

/**
 * `finished` is the DISPLAYED status being terminal (a notification, a terminal task_updated, or `ended` because the process is gone).
 * The leftover agents are settled on the public copies only, so a late workflow_progress still lands on the reducer's own state.
 */
function toPublicWorkflow(wf: WorkflowInternal, finished: boolean): NonNullable<BackgroundTask['workflow']> {
  const phases = [...wf.phases.values()]
    .sort((a, b) => a.index - b.index)
    .map((p) => ({ ...p }));
  const agents = [...wf.agents.values()]
    .sort((a, b) => a.index - b.index)
    .map((a) => ({ ...a }));
  if (finished) settleWorkflowAgents(agents);
  const out: NonNullable<BackgroundTask['workflow']> = { phases, agents, agentCount: wf.agentCount ?? agents.length };
  if (wf.runId !== undefined) out.runId = wf.runId;
  if (wf.scriptPath !== undefined) out.scriptPath = wf.scriptPath;
  if (wf.transcriptDir !== undefined) out.transcriptDir = wf.transcriptDir;
  return out;
}

/**
 * Counts for the header pill / LiveSessionState / SessionSummary / mission status. `running` counts tasks whose status is
 * queued/running/paused and that are backgrounded (background !== false); `total` counts non-ambient tasks.
 */
export function backgroundCounts(tasks: readonly BackgroundTask[]): { running: number; total: number } {
  let running = 0;
  let total = 0;
  for (const t of tasks) {
    if (t.ambient) continue;
    total++;
    if (isLive(t.status) && t.background !== false) running++;
  }
  return { running, total };
}
