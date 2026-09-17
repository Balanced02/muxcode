// Session background work: sub-agents, workflows and background tasks (frozen contract A1; docs/ARCHITECTURE.md §3 derived view).
//
// Pure TS: NO node/electron imports. All timestamps are epoch milliseconds (frame `end_time` is already ms).
// Decode leniently: ignore unknown frame types and fields. Never keep `prompt`/`promptPreview`/script text — cap or drop it.
// Wire/disk facts behind the rules here are in scratchpad reports/research-agents.md §1 (stream protocol) and §2 (on-disk layout),
// verified for CLI 2.1.273 / SDK 0.3.273.

export type BgKind = 'agent' | 'workflow' | 'shell' | 'monitor' | 'remote' | 'other';
export type BgStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'stopped' | 'ended';
// `ended` = was running/queued/paused but the parent process is gone (a new epoch, dropped from the level signal, or parent dead).
// It is never a live status.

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
  toolUseId?: string;
  spawnDepth?: number;
  startedAt?: number;
  endedAt?: number;
  lastActivity?: string;
  summary?: string;
  error?: string;
  usage?: BgUsage;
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
  worktree?: { path: string; branch?: string };
  workflow?: WorkflowInternal;
  ambient?: boolean;
  source: 'live' | 'transcript' | 'disk';
  epoch: number; // the process epoch this task was (re)started in; a lower value than state.epoch means a prior process
  wasPresent: boolean; // seen at least once in a background_tasks_changed level signal
}

export interface BackgroundState {
  /* opaque internal maps; not part of the wire */
  tasks: Map<string, TaskInternal>;
  epoch: number; // bumped on every system/init (a new CLI process epoch)
  present: Set<string> | null; // last background_tasks_changed membership (ids); null until the first one arrives
}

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
    t = { id, kind: 'other', status: 'running', background: true, title: '', source, epoch: state.epoch, wasPresent: false };
    state.tasks.set(id, t);
  }
  return t;
}

// ---------------------------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------------------------

export function createBackgroundState(): BackgroundState {
  return { tasks: new Map(), epoch: 0, present: null };
}

/**
 * Apply one live stream frame: system task_started / task_updated / task_progress / task_notification,
 * system background_tasks_changed, and system/init (a new process epoch). Returns true when the visible task
 * set or fields changed. Ignores unrelated or unknown frames.
 */
export function applyBackgroundFrame(state: BackgroundState, frame: unknown, now: number): boolean {
  if (!isObj(frame) || frame.type !== 'system') return false;
  switch (frame.subtype) {
    case 'init':
      // A new CLI process epoch: prior-epoch live tasks materialise as `ended`, and the level signal is unknown again.
      state.epoch++;
      state.present = null;
      return true;
    case 'task_started':
      return onTaskStarted(state, frame, now);
    case 'task_updated':
      return onTaskUpdated(state, frame);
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

function onTaskStarted(state: BackgroundState, frame: Obj, now: number): boolean {
  const id = str(frame.task_id);
  if (!id) return false;
  const t = upsert(state, id, 'live');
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
  if (toolUseId !== undefined) t.toolUseId = toolUseId;
  const spawnDepth = num(frame.spawn_depth);
  if (spawnDepth !== undefined) t.spawnDepth = spawnDepth;
  if (t.startedAt === undefined) t.startedAt = now;
  t.epoch = state.epoch;
  if (t.kind === 'workflow') ensureWorkflow(t);
  if (!isTerminal(t.status)) t.status = 'running';
  return true;
}

function onTaskUpdated(state: BackgroundState, frame: Obj): boolean {
  const id = str(frame.task_id);
  const t = id ? state.tasks.get(id) : undefined;
  if (!t) return false;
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
  if ('is_backgrounded' in patch) t.background = patch.is_backgrounded !== false;
  return true;
}

function onTaskProgress(state: BackgroundState, frame: Obj): boolean {
  const id = str(frame.task_id);
  if (!id) return false;
  const t = upsert(state, id, 'live');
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
  const t = upsert(state, id, 'live');
  t.status = mapNotifStatus(status);
  t.endedAt = now;
  const summary = str(frame.summary);
  if (summary) t.summary = cap(summary, 200);
  if (isObj(frame.usage)) t.usage = { ...(t.usage ?? {}), ...readUsage(frame.usage) };
  return true;
}

function onTasksChanged(state: BackgroundState, frame: Obj): boolean {
  const arr = Array.isArray(frame.tasks) ? frame.tasks : [];
  const ids: string[] = [];
  for (const entry of arr) {
    const id = isObj(entry) ? str(entry.task_id) : undefined;
    if (id) ids.push(id);
  }
  state.present = new Set(ids);
  for (const id of ids) {
    const t = state.tasks.get(id);
    if (t) t.wasPresent = true;
  }
  return true;
}

function mergeWorkflowProgress(t: TaskInternal, entries: unknown[]): void {
  const wf = ensureWorkflow(t);
  for (const entry of entries) {
    if (!isObj(entry)) continue;
    if (entry.type === 'workflow_phase') {
      const index = num(entry.index);
      if (index === undefined) continue;
      const phase: WorkflowPhaseView = { index, title: str(entry.title) ?? '' };
      const detail = str(entry.detail);
      if (detail !== undefined) phase.detail = detail;
      wf.phases.set(index, phase);
    } else if (entry.type === 'workflow_agent') {
      const index = num(entry.index);
      const agentId = str(entry.agentId);
      const key = agentId ?? `idx:${index ?? ''}`;
      wf.agents.set(key, buildAgentView(wf.agents.get(key), entry, index, agentId));
    }
    // workflow_log entries never arrive over the wire; unknown entry types are ignored.
  }
  wf.agentCount = wf.agents.size;
}

/** Overlay the present fields of a workflow_agent entry onto the existing view (copy each field only when present/typed). */
function buildAgentView(
  existing: WorkflowAgentView | undefined,
  entry: Obj,
  index: number | undefined,
  agentId: string | undefined,
): WorkflowAgentView {
  const v: WorkflowAgentView = existing ? { ...existing } : { index: index ?? 0, label: '', state: 'running' };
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

/**
 * Apply one transcript record (terminal/external replay; best-effort). Two shapes matter:
 *  - a tool_result with status `async_launched` (an Agent or Workflow launch);
 *  - a `user` record with origin.kind 'task-notification' (or `<task-notification>` in its content) — a settle.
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
      t.epoch = state.epoch;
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
      const wf = ensureWorkflow(t);
      const runId = str(r.runId);
      if (runId !== undefined) wf.runId = runId;
      t.source = 'transcript';
      t.background = true;
      t.epoch = state.epoch;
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
        const ts = num(record.timestamp);
        if (ts !== undefined) t.endedAt = ts;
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
 * Materialise the task list. When `parentAlive` is false, tasks still running/queued/paused become `ended`. Tasks from a prior
 * epoch, and backgrounded non-ambient tasks that have dropped out of the level signal, also become `ended`. A real terminal status
 * from a notification already sits in task.status and wins (it is not live). Newest activity first; ambient tasks are included.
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
  const droppedFromLevel =
    t.wasPresent && state.present !== null && !state.present.has(t.id) && t.background !== false && !t.ambient;
  if (!parentAlive || t.epoch < state.epoch || droppedFromLevel) return 'ended';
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
  if (t.worktree !== undefined) task.worktree = { ...t.worktree };
  if (t.ambient !== undefined) task.ambient = t.ambient;
  if (t.workflow !== undefined) task.workflow = toPublicWorkflow(t.workflow);
  return task;
}

function toPublicWorkflow(wf: WorkflowInternal): NonNullable<BackgroundTask['workflow']> {
  const phases = [...wf.phases.values()]
    .sort((a, b) => a.index - b.index)
    .map((p) => ({ ...p }));
  const agents = [...wf.agents.values()]
    .sort((a, b) => a.index - b.index)
    .map((a) => ({ ...a }));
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
