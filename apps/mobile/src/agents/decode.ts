// The two payloads the Agents wall is built from, read leniently (CLAUDE.md: decode protocol frames leniently).
//
// `session.background` (and `conversations.backgroundTasks`) carries the session's BackgroundTask list; `session.agentActivity` (and
// `conversations.watchAgents`) carries what each agent is doing now (ARCHITECTURE §5.8e). The transport passes an event's body through
// without looking at it (packages/protocol frames.ts), so a Mac newer or older than this build can send a shape this build half knows.
// Entries this build cannot use are dropped, fields it does not know are ignored, and nothing here throws — the shared view model
// (`@shared/agents/viewModel`) already reads every optional field defensively; this only guarantees the few it relies on.
//
// Pure TypeScript: no React, no React Native.

import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask } from '@shared/transcript/background';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const BG_KINDS: ReadonlySet<string> = new Set(['agent', 'workflow', 'shell', 'monitor', 'remote', 'other']);
const BG_STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'paused', 'completed', 'failed', 'stopped', 'ended']);
const STOP_REASONS: ReadonlySet<string> = new Set(['time_limit', 'worker_restart']);
const EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const ACTIVITY_STATES: ReadonlySet<string> = new Set(['tool', 'thinking', 'idle', 'done']);

/**
 * A task list: entries with an id, a known kind and a known status. A workflow's agent list is kept only as an array. The fields a
 * newer Mac adds (CLI 2.1.292: `stopReason`, `effort`, `parentTaskId`, `runs`, `runStartedAt`) are kept only when this build can read
 * them, so a reason or an effort it does not know is dropped rather than drawn.
 */
export function asTasks(v: unknown): BackgroundTask[] {
  if (!Array.isArray(v)) return [];
  const out: BackgroundTask[] = [];
  for (const t of v) {
    if (!isObj(t) || typeof t.id !== 'string' || !t.id) continue;
    if (typeof t.kind !== 'string' || !BG_KINDS.has(t.kind)) continue;
    if (typeof t.status !== 'string' || !BG_STATUSES.has(t.status)) continue;
    const task = { ...t, title: typeof t.title === 'string' ? t.title : '' } as unknown as BackgroundTask;
    const loose = task as unknown as Obj;
    if (loose.stopReason !== undefined && !(typeof t.stopReason === 'string' && STOP_REASONS.has(t.stopReason))) delete loose.stopReason;
    if (loose.effort !== undefined && !(typeof t.effort === 'string' && EFFORTS.has(t.effort))) delete loose.effort;
    if (loose.parentTaskId !== undefined && typeof t.parentTaskId !== 'string') delete loose.parentTaskId;
    for (const k of ['runs', 'runStartedAt'] as const) if (loose[k] !== undefined && !(typeof t[k] === 'number' && Number.isFinite(t[k]))) delete loose[k];
    if (t.workflow !== undefined) {
      if (!isObj(t.workflow)) {
        delete (task as { workflow?: unknown }).workflow;
      } else {
        task.workflow = {
          ...(t.workflow as object),
          phases: Array.isArray(t.workflow.phases) ? t.workflow.phases.filter(isObj) : [],
          agents: Array.isArray(t.workflow.agents) ? t.workflow.agents.filter((a) => isObj(a) && typeof a.index === 'number') : [],
        } as unknown as BackgroundTask['workflow'];
      }
    }
    out.push(task);
  }
  return out;
}

/** An activity list: entries with an agentId and a known state. `recent` is always an array. */
export function asActivity(v: unknown): AgentActivity[] {
  if (!Array.isArray(v)) return [];
  const out: AgentActivity[] = [];
  for (const a of v) {
    if (!isObj(a) || typeof a.agentId !== 'string' || !a.agentId) continue;
    if (typeof a.state !== 'string' || !ACTIVITY_STATES.has(a.state)) continue;
    const activity = {
      ...a,
      recent: Array.isArray(a.recent) ? a.recent.filter((c) => isObj(c) && typeof c.toolUseId === 'string' && typeof c.tool === 'string') : [],
      updatedAt: typeof a.updatedAt === 'number' && Number.isFinite(a.updatedAt) ? a.updatedAt : 0,
    } as unknown as AgentActivity;
    if (a.current !== undefined && !(isObj(a.current) && typeof a.current.tool === 'string')) delete (activity as { current?: unknown }).current;
    out.push(activity);
  }
  return out;
}
