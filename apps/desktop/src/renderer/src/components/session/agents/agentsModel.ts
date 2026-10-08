// Pure display helpers for the Agents tab / header pill (DESIGN §6.1; contract A1). No React, no api.
// Reads BackgroundTask leniently; every field is optional on the wire.

import { Bot, Globe, ListTree, Radio, SquareTerminal, Workflow, type LucideIcon } from 'lucide-react';
import type { BackgroundTask, BgKind, WorkflowAgentView } from '@shared/transcript/background';
import { commandHead, limitEstimate, type BashCall } from '@shared/agents/backgroundLimit';
import { elapsedMs, isTaskLive } from '@shared/agents/tasks';
import { formatDuration, formatTokens, plural } from '../../../lib/format';

const KIND_ICON: Record<BgKind, LucideIcon> = {
  agent: Bot,
  workflow: Workflow,
  shell: SquareTerminal,
  monitor: Radio,
  remote: Globe,
  other: ListTree,
};

export function kindIcon(kind: BgKind): LucideIcon {
  return KIND_ICON[kind] ?? Bot;
}

const KIND_LABEL: Record<BgKind, string> = {
  agent: 'Agent',
  workflow: 'Workflow',
  shell: 'Shell',
  monitor: 'Monitor',
  remote: 'Cloud session',
  other: 'Task',
};

export function kindLabel(kind: BgKind): string {
  return KIND_LABEL[kind] ?? 'Task';
}

/** Finished-status text for the Finished group. `ended` reads "Ended (process exited)" (contract A1). */
export function finishedStatusText(task: BackgroundTask): string {
  switch (task.status) {
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'stopped':
      return 'Stopped';
    case 'ended':
      return 'Ended (process exited)';
    default:
      return '';
  }
}

/**
 * Mono meta pieces for an agent row: agentType · model · effort · from <parent> · elapsed · tokens · tool uses (only the ones present).
 * The effort shows only when the Agent call asked for one; `parentTitle` is the title of the agent that started this task, given only
 * when that agent is in the list (an id the list cannot find is no parent, TF 5.8). A shell whose Bash call is known (`call`) leads with
 * its command, and "timeout 2h" when the call set its own (DESIGN §6.1 background time limit).
 */
export function agentMetaParts(task: BackgroundTask, now: number, parentTitle?: string, call?: BashCall): string[] {
  const parts: string[] = [];
  const command = task.kind === 'shell' || task.kind === 'monitor' ? commandHead(call?.command) : '';
  if (command && command !== task.title) parts.push(command);
  const estimate = limitEstimate(task, call);   // a shell, or a Bash the reducer calls a monitor (its call says it is a Bash)
  if (estimate?.fromCall) parts.push(`timeout ${formatDuration(estimate.timeoutMs)}`);
  if (task.agentType) parts.push(task.agentType);
  if (task.model) parts.push(task.model);
  if (task.effort) parts.push(`${task.effort} effort`);
  if (parentTitle) parts.push(`from ${parentTitle}`);
  const ms = elapsedMs(task, now);
  if (ms != null) parts.push(formatDuration(ms));
  if (task.usage?.tokens != null) parts.push(`${formatTokens(task.usage.tokens)} tok`);
  if (task.usage?.toolUses != null) parts.push(plural(task.usage.toolUses, 'tool use'));
  return parts;
}

export interface WorkflowStats {
  total: number;
  done: number;
  running: number;
  error: number;
}

export function workflowStats(task: BackgroundTask): WorkflowStats {
  const agents = task.workflow?.agents ?? [];
  const total = task.workflow?.agentCount ?? agents.length;
  let done = 0;
  let running = 0;
  let error = 0;
  for (const a of agents) {
    if (a.state === 'done') done++;
    else if (a.state === 'running') running++;
    else if (a.state === 'error') error++;
  }
  return { total, done, running, error };
}

/** "12/20 agents · 3 running" (running/error appended only when non-zero). */
export function workflowStatsLine(task: BackgroundTask): string {
  const { total, done, running, error } = workflowStats(task);
  const bits = [`${done}/${total} ${total === 1 ? 'agent' : 'agents'}`];
  if (running > 0) bits.push(`${running} running`);
  if (error > 0) bits.push(`${error} error`);
  return bits.join(' · ');
}

/** A workflow agent whose result was reused from the cache: a done agent that did no work this run. */
export function isCachedAgent(a: WorkflowAgentView): boolean {
  return a.state === 'done' && !!a.cached;
}

/**
 * The state dot of a workflow agent row (DESIGN §6.1 List view): queued a hollow `text-3` ring, done `success`, error `error`, running
 * `primary` (the row draws a spinner for it; this dot is the fallback). A cached agent has no dot — its mark is a `text-3` "cached"
 * tag (isCachedAgent) — so this returns undefined for it.
 */
export function agentDotClass(a: WorkflowAgentView): string | undefined {
  switch (a.state) {
    case 'error':
      return 'bg-error';
    case 'running':
      return 'bg-primary animate-pulse';
    case 'done':
      return a.cached ? undefined : 'bg-success';
    default:
      return 'border-[1.5px] border-text-3 bg-transparent';
  }
}

export function agentStateLabel(a: WorkflowAgentView): string {
  switch (a.state) {
    case 'error':
      return 'Error';
    case 'running':
      return 'Running';
    case 'done':
      return a.cached ? 'Cached' : 'Done';
    default:
      return 'Queued';
  }
}

export interface BackgroundGroups {
  running: BackgroundTask[];
  finished: BackgroundTask[];
}

/** Split visible (non-ambient) tasks into Running (live) and Finished (terminal). Order is preserved (newest-first from main). */
export function groupBackgroundTasks(tasks: readonly BackgroundTask[]): BackgroundGroups {
  const running: BackgroundTask[] = [];
  const finished: BackgroundTask[] = [];
  for (const t of tasks) {
    if (t.ambient) continue; // ambient/skip_transcript tasks are hidden from activity indicators (research §3)
    (isTaskLive(t.status) ? running : finished).push(t);
  }
  return { running, finished };
}

export interface PillSummary {
  agents: number;
  workflows: number;
  total: number;
}

/** Running non-ambient, backgrounded tasks split into agents vs workflows (for the header pill). */
export function runningPillSummary(tasks: readonly BackgroundTask[]): PillSummary {
  let agents = 0;
  let workflows = 0;
  for (const t of tasks) {
    if (t.ambient || t.background === false || !isTaskLive(t.status)) continue;
    if (t.kind === 'workflow') workflows++;
    else agents++;
  }
  return { agents, workflows, total: agents + workflows };
}

/** "3 agents · 1 workflow" (TUI wording); '' when nothing is running. */
export function runningPillText(s: PillSummary): string {
  const bits: string[] = [];
  if (s.agents > 0) bits.push(`${s.agents} ${s.agents === 1 ? 'agent' : 'agents'}`);
  if (s.workflows > 0) bits.push(`${s.workflows} ${s.workflows === 1 ? 'workflow' : 'workflows'}`);
  return bits.join(' · ');
}
