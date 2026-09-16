// Disk-source background work for one session: sub-agents and dynamic workflows read from the CLI's on-disk journals, metas and
// run snapshots (docs/ARCHITECTURE.md §5.8; TF 3.1). This is how terminal / external sessions (and a chat session's prior process
// epochs) surface their background tasks, since `task_*` frames are never persisted (research-agents.md §1.2 / §4).
//
// Read-only and defensive: transcripts can be 100+ MB, so this NEVER reads a whole transcript — it tails/heads bounded windows,
// reads only small journal/meta/snapshot files, and caps to the newest N workflows/agents (a busy repo has thousands on disk).
// Decode leniently: ignore unknown journal event types and unknown fields. Timestamps are epoch ms.
//
// On-disk layout for a session dir `projects/<slug>/<sid>/` (research-agents.md §2):
//   subagents/agent-<agentId>.jsonl (+ .meta.json)                  — Agent-tool subagents (top level)
//   subagents/workflows/<runId>/journal.jsonl (+ per-agent files)   — a live/unfinished dynamic workflow
//   workflows/<runId>.json                                          — the run SNAPSHOT, written only when the run ENDS (§2.5)
//   workflows/scripts/<slug(meta.name)>-<runId>.js                  — the persisted script (meta = {name, phases} literal, §2.5)

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import type { BackgroundTask, BgStatus, WorkflowAgentView, WorkflowPhaseView } from '@shared/transcript/background';
import { readJsonlRecords } from './jsonl';

/** Newest-N caps: a long-lived session accumulates thousands of agent/workflow dirs on disk; only the freshest are worth surfacing. */
export const MAX_WORKFLOWS = 20;
export const MAX_AGENTS = 20;
/** A run snapshot larger than this is not parsed (JSON needs the whole file); the run then reads as running/ended, not completed. */
const SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;
/** Only the first bytes of a workflow script are scanned for its `meta` literal; the script text is never retained (hard rule). */
const SCRIPT_SCAN_BYTES = 128 * 1024;
/** A run's journal.jsonl is read up to this cap: real journals are < 1.5 MB, but a resumed run with large agent results can grow
 *  unboundedly, and only the small started/result/failed events are needed. Covers every real journal fully; bounds the rest. */
const JOURNAL_MAX_BYTES = 4 * 1024 * 1024;
/** A standalone agent counts as actively running only if its transcript was written within this window (the CLI's stall watchdog, §4.6). */
const AGENT_ACTIVE_MS = 180_000;

export interface BackgroundDiskOptions {
  /** Absolute session dirs (`projects/<slug>/<sid>`) — every segment's transcript dir, across all profiles. */
  dirs: readonly string[];
  /** Whether a live CLI process still holds this session (findLiveHolders / the pty pid). Unfinished work is `running` only when true. */
  parentAlive: boolean;
  now: number;
  maxWorkflows?: number;
  maxAgents?: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const isLiveStatus = (s: BgStatus): boolean => s === 'running' || s === 'queued' || s === 'paused';

/**
 * When a workflow has finished, its journal/snapshot can still hold agents left in `running`/`queued` (a run that was stopped or
 * ended before every agent settled). The CLI marks those as errored ("Workflow ended before completion", research-agents §1.2), so
 * a finished workflow never renders a spinner next to a sub-agent that will never progress.
 */
function reconcileTerminalAgents(agents: WorkflowAgentView[]): void {
  for (const a of agents) if (a.state === 'running' || a.state === 'queued') a.state = 'error';
}

/** Collapse whitespace and clip to n code points (ellipsis on overflow). */
function cap(s: string | undefined, n = 200): string | undefined {
  if (!s) return undefined;
  const collapsed = s.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  const chars = Array.from(collapsed);
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : collapsed;
}

/** ISO string or epoch-ms number -> epoch ms (undefined otherwise). */
function toMs(v: unknown): number | undefined {
  const n = num(v);
  if (n !== undefined) return n;
  const s = str(v);
  if (!s) return undefined;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : undefined;
}

/** run snapshot `status` (completed | failed | killed) -> terminal BgStatus (killed -> stopped; research-agents §2.5). */
function snapshotStatus(s: string | undefined): BgStatus {
  switch (s) {
    case 'failed':
      return 'failed';
    case 'killed':
    case 'stopped':
      return 'stopped';
    default:
      return 'completed';
  }
}

/**
 * Disk-source background tasks for one session (newest activity first; caller merges these live-wins with any live-frame tasks).
 * Never throws: a missing/unreadable file yields no task rather than an error.
 */
export async function backgroundDisk(o: BackgroundDiskOptions): Promise<BackgroundTask[]> {
  const maxWorkflows = o.maxWorkflows ?? MAX_WORKFLOWS;
  const maxAgents = o.maxAgents ?? MAX_AGENTS;
  const out: BackgroundTask[] = [];

  const workflows = await collectWorkflows(o.dirs, o.parentAlive, maxWorkflows);
  out.push(...workflows);
  const agents = await collectAgents(o.dirs, o.parentAlive, o.now, maxAgents);
  out.push(...agents);

  return sortBackgroundTasks(out);
}

/** Sort by newest activity first (live tasks before finished; ties broken by id) — the same order background.ts materialises. */
export function sortBackgroundTasks(tasks: BackgroundTask[]): BackgroundTask[] {
  return tasks.sort((a, b) => {
    const la = isLiveStatus(a.status);
    const lb = isLiveStatus(b.status);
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
}

/**
 * Merge live-frame tasks (authoritative for the current epoch) with disk tasks, live winning. Agents match by id (a local_agent's
 * task id IS its agentId, research-agents §1.1). A running workflow's live id (`w<8>`) and its disk id (`runId`) differ, so a disk
 * workflow that is still running and whose name matches a live running workflow is dropped as a duplicate.
 */
export function mergeBackgroundTasks(live: readonly BackgroundTask[], disk: readonly BackgroundTask[]): BackgroundTask[] {
  const byId = new Map<string, BackgroundTask>();
  const liveIds = new Set<string>();
  const liveWorkflowNames = new Set<string>();
  for (const t of live) {
    byId.set(t.id, t);
    liveIds.add(t.id);
    // Track EVERY live workflow's name (not only running ones): a workflow's live id (`w<8>`) and its disk id (`runId`) always
    // differ, so a disk row for the same run must be dropped whether it is still running or has since finished — else a completed
    // run appears twice (Finished group + inflated `total`).
    if (t.kind === 'workflow') {
      const key = (t.name ?? t.title ?? '').trim();
      if (key) liveWorkflowNames.add(key);
    }
  }
  for (const d of disk) {
    if (liveIds.has(d.id)) continue; // live wins
    if (d.kind === 'workflow') {
      const key = (d.name ?? d.title ?? '').trim();
      if (key && liveWorkflowNames.has(key)) continue; // same run already tracked live (ids differ: w<8> vs runId)
    }
    byId.set(d.id, d);
  }
  return sortBackgroundTasks([...byId.values()]);
}

// ---------------------------------------------------------------------------------------------------------------
// workflows

interface WorkflowCandidate {
  runId: string;
  dir: string; // the session dir
  snapshotPath?: string; // workflows/<runId>.json (present => finished)
  liveDir?: string; // subagents/workflows/<runId> (present => a run dir on disk)
  mtimeMs: number;
  birthMs?: number; // the run's journal creation time (the real start, for elapsed)
}

async function collectWorkflows(
  dirs: readonly string[],
  parentAlive: boolean,
  maxWorkflows: number,
): Promise<BackgroundTask[]> {
  const byRunId = new Map<string, WorkflowCandidate>();
  for (const dir of dirs) {
    // Finished runs: workflows/<runId>.json snapshots.
    const snapDir = path.join(dir, 'workflows');
    for (const name of await readdirSafe(snapDir)) {
      if (!name.endsWith('.json')) continue;
      const runId = name.slice(0, -'.json'.length);
      const snapshotPath = path.join(snapDir, name);
      const mtimeMs = await mtimeOf(snapshotPath);
      byRunId.set(`${dir}::${runId}`, { runId, dir, snapshotPath, mtimeMs });
    }
    // Live/unfinished runs: subagents/workflows/<runId>/ dirs.
    const runsDir = path.join(dir, 'subagents', 'workflows');
    for (const runId of await readdirSafe(runsDir)) {
      const liveDir = path.join(runsDir, runId);
      const key = `${dir}::${runId}`;
      const existing = byRunId.get(key);
      const { mtimeMs: journalMtime, birthMs } = await statMs(path.join(liveDir, 'journal.jsonl'));
      if (existing) {
        existing.liveDir = liveDir;
        existing.mtimeMs = Math.max(existing.mtimeMs, journalMtime);
        existing.birthMs = birthMs || existing.birthMs;
      } else {
        byRunId.set(key, { runId, dir, liveDir, mtimeMs: journalMtime, birthMs });
      }
    }
  }

  const candidates = [...byRunId.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (candidates.length > maxWorkflows) {
    console.warn(`[backgroundDisk] ${candidates.length} workflow runs on disk; surfacing the newest ${maxWorkflows}`);
  }
  const out: BackgroundTask[] = [];
  for (const c of candidates.slice(0, maxWorkflows)) {
    const task = await buildWorkflow(c, parentAlive);
    if (task) out.push(task);
  }
  return out;
}

async function buildWorkflow(c: WorkflowCandidate, parentAlive: boolean): Promise<BackgroundTask | undefined> {
  const transcriptDir = c.liveDir ?? path.join(c.dir, 'subagents', 'workflows', c.runId);
  const workflow: NonNullable<BackgroundTask['workflow']> = { runId: c.runId, transcriptDir, phases: [], agents: [] };
  const task: BackgroundTask = {
    id: c.runId,
    wireType: 'local_workflow',
    kind: 'workflow',
    status: parentAlive ? 'running' : 'ended',
    background: true,
    title: c.runId,
    source: 'disk',
    workflow,
  };

  // Finished run: the snapshot is the source of truth (status, phases, agents, usage).
  const snapshot = c.snapshotPath ? await readJsonCapped(c.snapshotPath, SNAPSHOT_MAX_BYTES) : undefined;
  if (isObj(snapshot)) {
    task.status = snapshotStatus(str(snapshot.status));
    const name = str(snapshot.workflowName);
    if (name) task.name = name;
    task.title = cap(str(snapshot.title) ?? str(snapshot.summary) ?? name, 120) ?? c.runId;
    const summary = cap(str(snapshot.summary), 200);
    if (summary) task.summary = summary;
    const error = cap(str(snapshot.error), 200);
    if (error) task.error = error;
    const started = toMs(snapshot.startTime);
    if (started !== undefined) task.startedAt = started;
    const ended = toMs(snapshot.timestamp);
    if (ended !== undefined) task.endedAt = ended;
    const scriptPath = str(snapshot.scriptPath);
    if (scriptPath) workflow.scriptPath = scriptPath;
    const usage = readWorkflowUsage(snapshot);
    if (usage) task.usage = usage;
    if (Array.isArray(snapshot.phases)) workflow.phases = mapSnapshotPhases(snapshot.phases);
    if (Array.isArray(snapshot.workflowProgress)) {
      const { phases, agents } = mapWorkflowProgress(snapshot.workflowProgress);
      if (workflow.phases.length === 0) workflow.phases = phases;
      workflow.agents = agents;
    }
    const agentCount = num(snapshot.agentCount);
    workflow.agentCount = agentCount ?? workflow.agents.length;
    reconcileTerminalAgents(workflow.agents); // a finished run keeps no live agent dots (stopped/ended before every agent settled)
    return task;
  }

  // Live/unfinished run: per-agent state from journal.jsonl, name/phases from the persisted script's `meta` literal.
  const agents = c.liveDir ? await readJournalAgents(path.join(c.liveDir, 'journal.jsonl')) : [];
  workflow.agents = agents;
  workflow.agentCount = agents.length;
  const meta = await readWorkflowMeta(path.join(c.dir, 'workflows', 'scripts'), c.runId);
  if (meta?.name) {
    task.name = meta.name;
    task.title = cap(meta.name, 120) ?? c.runId;
  }
  if (meta?.phases.length) workflow.phases = meta.phases;
  else workflow.phases = phasesFromAgents(agents);

  if (c.snapshotPath) {
    // A snapshot FILE exists but could not be parsed (corrupt, a mid-write read, or > SNAPSHOT_MAX_BYTES). Its presence alone means
    // the run FINISHED (research-agents §2.5), so mark it terminal (outcome unknown) rather than leaving it 'running' — else one
    // unreadable snapshot would peg the whole session 'running' forever via the mission-status rule.
    task.status = 'ended';
    task.endedAt = c.mtimeMs;
    if (c.birthMs) task.startedAt = c.birthMs;
    reconcileTerminalAgents(workflow.agents);
  } else {
    task.startedAt = c.birthMs || c.mtimeMs; // the run's start (birthtime), not its last activity — so elapsed is right
    if (!parentAlive) {
      task.endedAt = c.mtimeMs;
      reconcileTerminalAgents(workflow.agents);
    }
  }
  return task;
}

function readWorkflowUsage(snapshot: Obj): BackgroundTask['usage'] | undefined {
  const usage: NonNullable<BackgroundTask['usage']> = {};
  const tokens = num(snapshot.totalTokens);
  if (tokens !== undefined) usage.tokens = tokens;
  const toolUses = num(snapshot.totalToolCalls);
  if (toolUses !== undefined) usage.toolUses = toolUses;
  const durationMs = num(snapshot.durationMs);
  if (durationMs !== undefined) usage.durationMs = durationMs;
  return Object.keys(usage).length ? usage : undefined;
}

function mapSnapshotPhases(entries: unknown[]): WorkflowPhaseView[] {
  const out: WorkflowPhaseView[] = [];
  entries.forEach((e, index) => {
    if (!isObj(e)) return;
    const phase: WorkflowPhaseView = { index, title: str(e.title) ?? '' };
    const detail = str(e.detail);
    if (detail) phase.detail = detail;
    out.push(phase);
  });
  return out;
}

/** workflow_progress array (same shape live and in a snapshot, research-agents §1.2) -> phases + agents. */
function mapWorkflowProgress(entries: unknown[]): { phases: WorkflowPhaseView[]; agents: WorkflowAgentView[] } {
  const phases = new Map<number, WorkflowPhaseView>();
  const agents = new Map<string, WorkflowAgentView>();
  for (const entry of entries) {
    if (!isObj(entry)) continue;
    if (entry.type === 'workflow_phase') {
      const index = num(entry.index);
      if (index === undefined) continue;
      const phase: WorkflowPhaseView = { index, title: str(entry.title) ?? '' };
      const detail = str(entry.detail);
      if (detail) phase.detail = detail;
      phases.set(index, phase);
    } else if (entry.type === 'workflow_agent') {
      const index = num(entry.index);
      const agentId = str(entry.agentId);
      const key = agentId ?? `idx:${index ?? ''}`;
      agents.set(key, buildProgressAgent(agents.get(key), entry, index, agentId));
    }
    // workflow_log entries and unknown types are ignored.
  }
  return {
    phases: [...phases.values()].sort((a, b) => a.index - b.index),
    agents: [...agents.values()].sort((a, b) => a.index - b.index),
  };
}

function progressState(s: string | undefined, entry: Obj): WorkflowAgentView['state'] {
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

function buildProgressAgent(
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
  if (rawState !== undefined) v.state = progressState(rawState, entry);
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
  const startedAt = num(entry.startedAt);
  if (startedAt !== undefined) v.startedAt = startedAt;
  const queuedAt = num(entry.queuedAt);
  if (queuedAt !== undefined) v.queuedAt = queuedAt;
  const tokens = num(entry.tokens);
  if (tokens !== undefined) v.tokens = tokens;
  const toolCalls = num(entry.toolCalls);
  if (toolCalls !== undefined) v.toolCalls = toolCalls;
  const error = str(entry.error);
  if (error !== undefined) v.error = error;
  return v;
}

/**
 * Per-agent state from a live run's journal.jsonl (research-agents §2.4): `started{key, agentId, label?, phase?}`, `result{key}` and
 * `failed{key}`. An agent is running when the latest `started` for its key has no later `result`/`failed` (a retry re-opens the key).
 * Unknown event types (`launched`, `restoring`, `restored`, …) are ignored.
 */
async function readJournalAgents(journalPath: string): Promise<WorkflowAgentView[]> {
  if (!existsSync(journalPath)) return [];
  const records = await readJsonlRecords(journalPath, { limitBytes: JOURNAL_MAX_BYTES }).catch(() => [] as unknown[]);
  const order = new Map<string, number>();
  const views = new Map<string, WorkflowAgentView>();
  for (const rec of records) {
    if (!isObj(rec)) continue;
    const type = str(rec.type);
    const key = str(rec.key) ?? str(rec.agentId);
    if (!key || (type !== 'started' && type !== 'result' && type !== 'failed')) continue;
    if (!order.has(key)) order.set(key, order.size);
    const v: WorkflowAgentView = views.get(key) ?? { index: order.get(key)!, label: key, state: 'queued' };
    if (type === 'started') {
      v.state = 'running';
      const agentId = str(rec.agentId);
      if (agentId) v.agentId = agentId;
      const label = str(rec.label);
      if (label) v.label = label;
      const phase = rec.phase;
      const phaseIndex = num(phase);
      if (phaseIndex !== undefined) v.phaseIndex = phaseIndex;
      const phaseTitle = str(phase);
      if (phaseTitle) v.phaseTitle = phaseTitle;
    } else if (type === 'result') {
      v.state = 'done';
    } else {
      v.state = 'error';
    }
    views.set(key, v);
  }
  return [...views.values()].sort((a, b) => a.index - b.index);
}

/** Distinct phase titles the journal agents reference, in first-seen order (a fallback when the script meta had none). */
function phasesFromAgents(agents: readonly WorkflowAgentView[]): WorkflowPhaseView[] {
  const seen = new Map<string, WorkflowPhaseView>();
  let index = 0;
  for (const a of agents) {
    const title = a.phaseTitle;
    if (!title || seen.has(title)) continue;
    seen.set(title, { index: a.phaseIndex ?? index, title });
    index++;
  }
  return [...seen.values()].sort((a, b) => a.index - b.index);
}

/**
 * Name and phase titles from the persisted workflow script's `export const meta = { name, phases }` literal (research-agents §2.5).
 * Only the head of the script is scanned and the script text is never retained (hard rule). Best-effort: a script whose meta cannot
 * be matched yields no name/phases.
 */
async function readWorkflowMeta(scriptsDir: string, runId: string): Promise<{ name?: string; phases: WorkflowPhaseView[] } | undefined> {
  const names = (await readdirSafe(scriptsDir)).filter((n) => n.endsWith(`-${runId}.js`)).sort();
  if (names.length === 0) return undefined;
  let text: string;
  try {
    text = await readTextHead(path.join(scriptsDir, names[names.length - 1]!), SCRIPT_SCAN_BYTES);
  } catch {
    return undefined;
  }
  return extractMetaLiteral(text);
}

function extractMetaLiteral(text: string): { name?: string; phases: WorkflowPhaseView[] } | undefined {
  const start = /export\s+const\s+meta\s*=\s*\{/.exec(text);
  if (!start) return undefined;
  const body = text.slice(start.index, start.index + 8 * 1024); // bounded slice around the literal
  const out: { name?: string; phases: WorkflowPhaseView[] } = { phases: [] };
  const nameMatch = /\bname\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(body);
  if (nameMatch) out.name = cap(nameMatch[2], 120);
  const phasesMatch = /\bphases\s*:\s*\[([\s\S]*?)\]/.exec(body);
  if (phasesMatch) {
    const region = phasesMatch[1]!;
    const titleRe = /\btitle\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
    let m: RegExpExecArray | null;
    let index = 0;
    while ((m = titleRe.exec(region)) !== null) {
      const title = cap(m[2], 120);
      if (title) out.phases.push({ index: index++, title });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// standalone agents (Agent-tool subagents, subagents/agent-<id>.jsonl + .meta.json)

interface AgentCandidate {
  agentId: string;
  dir: string;
  jsonlPath: string;
  metaPath: string;
  mtimeMs: number;
  birthMs: number;
}

async function collectAgents(
  dirs: readonly string[],
  parentAlive: boolean,
  now: number,
  maxAgents: number,
): Promise<BackgroundTask[]> {
  const candidates: AgentCandidate[] = [];
  for (const dir of dirs) {
    const subagents = path.join(dir, 'subagents');
    for (const name of await readdirSafe(subagents)) {
      // Only this dir's own agent-*.jsonl files; workflow agents live under subagents/workflows/<runId>/ (a different path).
      if (!name.startsWith('agent-') || !name.endsWith('.jsonl')) continue;
      const jsonlPath = path.join(subagents, name);
      const base = name.slice(0, -'.jsonl'.length);
      const { mtimeMs, birthMs } = await statMs(jsonlPath);
      candidates.push({
        agentId: base.slice('agent-'.length),
        dir,
        jsonlPath,
        metaPath: path.join(subagents, `${base}.meta.json`),
        mtimeMs,
        birthMs,
      });
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (candidates.length > maxAgents) {
    console.warn(`[backgroundDisk] ${candidates.length} sub-agent transcripts on disk; surfacing the newest ${maxAgents}`);
  }
  const out: BackgroundTask[] = [];
  for (const c of candidates.slice(0, maxAgents)) {
    const task = await buildAgent(c, parentAlive, now);
    if (task) out.push(task);
  }
  return out;
}

/**
 * A standalone Agent-tool subagent from disk. A meta has no status or end time (§2.3), and the authoritative completion is the
 * PARENT transcript's `task-notification` (not read here — one whole transcript per summary would be too expensive). So this only
 * surfaces states it can determine on disk: `stopped` (meta `stoppedByUser`), or `running` when a live parent is writing to it now
 * (fresh mtime, research-agents §4.5). A finished agent — whose completion lives in the parent transcript — is omitted, rather than
 * shown misleadingly as `ended`. For a chat session the live frames carry the accurate status and win the merge.
 */
async function buildAgent(c: AgentCandidate, parentAlive: boolean, now: number): Promise<BackgroundTask | undefined> {
  const meta = await readJsonCapped(c.metaPath, 1024 * 1024);
  const stoppedByUser = isObj(meta) && meta.stoppedByUser === true;
  let status: BgStatus;
  if (stoppedByUser) status = 'stopped';
  else if (parentAlive && now - c.mtimeMs < AGENT_ACTIVE_MS) status = 'running';
  else return undefined; // completion state unknown from disk alone

  const task: BackgroundTask = {
    id: c.agentId,
    kind: 'agent',
    status,
    background: !(isObj(meta) && meta.requestShape === 'foreground'),
    title: 'Agent',
    source: 'disk',
    startedAt: c.birthMs || c.mtimeMs, // the transcript's creation = the agent's start (mtime is last activity)
  };
  if (status === 'stopped') task.endedAt = c.mtimeMs;
  if (isObj(meta)) {
    const description = cap(str(meta.description), 120);
    if (description) task.title = description;
    const agentType = str(meta.agentType);
    if (agentType) task.agentType = agentType;
    const model = str(meta.model);
    if (model) task.model = model;
    const toolUseId = str(meta.toolUseId);
    if (toolUseId) task.toolUseId = toolUseId;
    const spawnDepth = num(meta.spawnDepth);
    if (spawnDepth !== undefined) task.spawnDepth = spawnDepth;
    const worktreePath = str(meta.worktreePath);
    if (worktreePath) {
      task.worktree = { path: worktreePath };
      const branch = str(meta.worktreeBranch);
      if (branch) task.worktree.branch = branch;
    }
  }
  return task;
}

// ---------------------------------------------------------------------------------------------------------------
// small fs helpers (all tolerant of missing / unreadable paths)

async function readdirSafe(dir: string): Promise<string[]> {
  try {
    return await fsp.readdir(dir);
  } catch {
    return [];
  }
}

async function mtimeOf(file: string): Promise<number> {
  try {
    return (await fsp.stat(file)).mtimeMs;
  } catch {
    return 0;
  }
}

/** mtime (last activity) and a best-effort creation time (birthtime, else ctime) for a file — the latter is the real start time. */
async function statMs(file: string): Promise<{ mtimeMs: number; birthMs: number }> {
  try {
    const st = await fsp.stat(file);
    const birth = st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs || st.mtimeMs;
    return { mtimeMs: st.mtimeMs, birthMs: birth };
  } catch {
    return { mtimeMs: 0, birthMs: 0 };
  }
}

async function readJsonCapped(file: string, maxBytes: number): Promise<unknown> {
  try {
    const st = await fsp.stat(file);
    if (st.size > maxBytes) return undefined; // too large to parse whole; leave the run as running/ended
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The first `maxBytes` bytes of a file as UTF-8 text (a huge script is not read in full). */
async function readTextHead(file: string, maxBytes: number): Promise<string> {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}
