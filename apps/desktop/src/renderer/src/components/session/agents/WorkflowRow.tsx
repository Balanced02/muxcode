// A workflow task row: name + description + "12/20 agents · 3 running"; expands to phases, then per-agent rows with state marks
// (queued hollow ring, running spinner, done / error dots, a "cached" tag). Each agent row opens its read-only transcript. Stop (live
// in-process only, confirm).

import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { BackgroundTask, WorkflowAgentView, WorkflowPhaseView } from '@shared/transcript/background';
import { cn } from '../../../lib/cn';
import { formatDuration } from '../../../lib/format';
import { ConfirmDialog } from '../../home/ConfirmDialog';
import { Spinner } from '../../ui/Spinner';
import { agentDotClass, agentStateLabel, finishedStatusText, isCachedAgent, kindIcon, workflowStatsLine } from './agentsModel';
import { elapsedMs, isTaskLive } from '@shared/agents/tasks';
import type { TranscriptTarget } from './AgentTranscriptDrawer';

export interface WorkflowRowProps {
  task: BackgroundTask;
  now: number;
  onOpenTranscript(target: TranscriptTarget): void;
  onStop(taskId: string): Promise<void>;
}

interface PhaseGroup {
  phase?: WorkflowPhaseView;
  agents: WorkflowAgentView[];
}

/** Group the workflow's agents under their phase (in phase order); agents with no phase land in a trailing group. */
function groupByPhase(task: BackgroundTask): PhaseGroup[] {
  const phases = task.workflow?.phases ?? [];
  const agents = task.workflow?.agents ?? [];
  const groups = new Map<number, PhaseGroup>();
  const order: number[] = [];
  const ensure = (index: number, phase?: WorkflowPhaseView) => {
    let g = groups.get(index);
    if (!g) {
      g = { phase, agents: [] };
      groups.set(index, g);
      order.push(index);
    } else if (phase && !g.phase) g.phase = phase;
    return g;
  };
  for (const p of phases) ensure(p.index, p);
  const NO_PHASE = Number.MAX_SAFE_INTEGER;
  for (const a of agents) ensure(a.phaseIndex ?? NO_PHASE, a.phaseIndex != null ? { index: a.phaseIndex, title: a.phaseTitle ?? '' } : undefined).agents.push(a);
  return order.map((i) => groups.get(i)!).filter((g) => g.phase || g.agents.length > 0);
}

export function WorkflowRow({ task, now, onOpenTranscript, onStop }: WorkflowRowProps) {
  const live = isTaskLive(task.status);
  const [expanded, setExpanded] = useState(live);
  const [confirming, setConfirming] = useState(false);
  const Icon = kindIcon('workflow');
  const groups = groupByPhase(task);
  const stoppable = task.source === 'live' && live;
  const finished = finishedStatusText(task);

  const metaBits: string[] = [workflowStatsLine(task)];
  if (task.model) metaBits.push(task.model);
  const ms = elapsedMs(task, now);
  if (ms != null) metaBits.push(formatDuration(ms));

  const openAgent = (a: WorkflowAgentView) =>
    onOpenTranscript({
      title: a.label || `Agent ${a.index + 1}`,
      subtitle: [a.phaseTitle, a.model].filter(Boolean).join(' · ') || 'Workflow agent',
      kind: 'agent',
      runId: task.workflow?.runId,
      agentId: a.agentId,
      taskId: task.id,
    });

  return (
    <div className="rounded-card border border-border-soft bg-surface light:border-border" data-testid="workflow-row" data-status={task.status}>
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-start gap-2.5 rounded-[7px] text-left"
          data-testid="workflow-toggle"
        >
          <span aria-hidden className={cn('mt-px flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-surface-2', live ? 'text-text-2' : 'text-text-3')}>
            {live && task.status === 'running' ? <Spinner size={13} className="text-primary" /> : <Icon size={13} strokeWidth={2} />}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className={cn('min-w-0 truncate text-[12.5px] font-semibold', live ? 'text-text' : 'text-text-2')} title={task.name ?? task.title}>
                {task.name ?? (task.title || 'Workflow')}
              </span>
              {finished && (
                <span
                  className={cn(
                    'inline-flex h-[17px] shrink-0 items-center rounded-chip px-1.5 text-[10px] font-medium',
                    task.status === 'failed' ? 'bg-error-soft text-error-text' : task.status === 'completed' ? 'bg-success-soft text-success-text' : 'bg-surface-3 text-text-3',
                  )}
                >
                  {finished}
                </span>
              )}
            </span>
            {task.summary && task.name && task.summary !== task.title && (
              <span className="min-w-0 truncate text-[11px] text-text-3" title={task.summary}>
                {task.summary}
              </span>
            )}
            <span className="min-w-0 truncate font-mono text-[10.5px] text-text-4 tabular">{metaBits.join(' · ')}</span>
            {task.lastActivity && live && (
              <span className="min-w-0 truncate text-[11px] text-text-3" title={task.lastActivity}>
                {task.lastActivity}
              </span>
            )}
          </span>
          <ChevronRight size={13} aria-hidden className={cn('mt-1 shrink-0 text-text-4 transition-transform duration-150', expanded && 'rotate-90')} />
        </button>
        {stoppable && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="inline-flex h-6 shrink-0 items-center rounded-chip border border-border bg-surface-2 px-2 text-[11px] font-medium text-error transition-colors hover:border-error/50 hover:bg-error-soft"
            data-testid="workflow-stop"
          >
            Stop
          </button>
        )}
      </div>

      {expanded && groups.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border-soft px-3 py-2.5" data-testid="workflow-phases">
          {groups.map((g, gi) => (
            <div key={g.phase?.index ?? `g${gi}`} className="flex flex-col gap-1">
              <div className="flex items-center gap-2 px-0.5">
                <span className="text-[10px] font-bold tracking-[0.06em] text-text-4 uppercase">
                  {g.phase?.title || 'Agents'}
                </span>
                {g.phase?.detail && <span className="min-w-0 truncate text-[10.5px] text-text-4">{g.phase.detail}</span>}
              </div>
              <div className="flex flex-col">
                {g.agents.map((a) => (
                  <AgentStateRow key={a.agentId ?? `idx-${a.index}`} agent={a} onOpen={() => openAgent(a)} />
                ))}
                {g.agents.length === 0 && <span className="px-1.5 py-1 text-[11px] text-text-4">No agents yet</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {stoppable && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Stop workflow?"
          confirmLabel="Stop"
          tone="danger"
          onConfirm={() => onStop(task.id)}
        >
          Stopping <span className="font-medium text-text">{task.name ?? (task.title || 'this workflow')}</span> ends its running agents.
          Finished work is kept, and the workflow can be resumed later.
        </ConfirmDialog>
      )}
    </div>
  );
}

function AgentStateRow({ agent, onOpen }: { agent: WorkflowAgentView; onOpen(): void }) {
  const openable = !!agent.agentId;
  const metaBits = [agent.model, agent.durationMs != null ? formatDuration(agent.durationMs) : undefined, agent.lastToolName]
    .filter(Boolean)
    .join(' · ');
  const cached = isCachedAgent(agent);
  const dot = agentDotClass(agent);
  const inner = (
    <>
      {/* DESIGN §6.1: a running agent shows the `primary` spinner, a queued one a hollow text-3 ring, done / error a filled dot, and a
          cached one no dot but a text-3 "cached" tag after its name; one 11 px slot keeps the labels aligned either way. */}
      <span
        aria-hidden
        className="mt-[3px] flex size-[11px] shrink-0 items-center justify-center"
        title={agentStateLabel(agent)}
        data-mark={cached ? 'cached' : agent.state}
      >
        {agent.state === 'running' ? <Spinner size={11} className="text-primary" /> : dot ? <span className={cn('size-[7px] rounded-full', dot)} /> : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-[11.5px] text-text-2" title={agent.label}>
            {agent.label || `Agent ${agent.index + 1}`}
          </span>
          {cached && <span className="shrink-0 text-[9.5px] text-text-3" data-testid="workflow-agent-cached">cached</span>}
          {agent.isolation === 'worktree' && <span className="shrink-0 text-[9.5px] text-text-4">worktree</span>}
          {agent.attempt != null && agent.attempt > 1 && <span className="shrink-0 text-[9.5px] text-warning-text">retry {agent.attempt}</span>}
        </span>
        {(metaBits || agent.lastToolSummary) && (
          <span className="min-w-0 truncate font-mono text-[10px] text-text-4 tabular" title={agent.lastToolSummary ?? undefined}>
            {agent.lastToolSummary || metaBits}
          </span>
        )}
        {agent.error && <span className="min-w-0 truncate text-[10.5px] text-error-text">{agent.error}</span>}
      </span>
    </>
  );
  return openable ? (
    <button
      type="button"
      onClick={onOpen}
      className="-mx-1 flex min-w-0 items-start gap-2 rounded-[6px] px-1 py-1 text-left transition-colors hover:bg-surface-2"
      data-testid="workflow-agent"
      data-state={agent.state}
    >
      {inner}
    </button>
  ) : (
    <div className="-mx-1 flex min-w-0 items-start gap-2 px-1 py-1" data-testid="workflow-agent" data-state={agent.state}>
      {inner}
    </div>
  );
}
