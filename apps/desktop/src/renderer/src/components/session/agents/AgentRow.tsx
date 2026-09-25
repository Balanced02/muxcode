// One background task row (agent / shell / monitor / cloud session): kind icon, title, mono meta, last-activity line, worktree
// branch chip, and Stop (live in-process only, with a confirm). Disk/transcript tasks are read-only with a /tasks hint.

import { useState, type ReactNode } from 'react';
import type { BackgroundTask } from '@shared/transcript/background';
import { cn } from '../../../lib/cn';
import { Chip } from '../../ui/Chip';
import { ConfirmDialog } from '../../home/ConfirmDialog';
import { Spinner } from '../../ui/Spinner';
import { agentMetaParts, finishedStatusText, kindIcon, kindLabel } from './agentsModel';
import { canStopTask, isTaskLive } from '@shared/agents/tasks';
import type { TranscriptTarget } from './AgentTranscriptDrawer';

export interface AgentRowProps {
  task: BackgroundTask;
  now: number;
  onOpenTranscript(target: TranscriptTarget): void;
  onStop(taskId: string): Promise<void>;
}

export function AgentRow({ task, now, onOpenTranscript, onStop }: AgentRowProps) {
  const [confirming, setConfirming] = useState(false);
  const Icon = kindIcon(task.kind);
  const live = isTaskLive(task.status);
  const openable = task.kind === 'agent' || task.kind === 'remote';
  const meta = agentMetaParts(task, now).join(' · ');
  const stoppable = canStopTask(task);
  const finished = finishedStatusText(task);

  const open = () =>
    onOpenTranscript({
      title: task.title || kindLabel(task.kind),
      subtitle: task.agentType ?? kindLabel(task.kind),
      kind: task.kind,
      taskId: task.id,
      agentId: task.kind === 'agent' ? task.id : undefined,
    });

  const body = (
    <>
      <span aria-hidden className={cn('mt-px flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-surface-2', live ? 'text-text-2' : 'text-text-3')}>
        {live && task.status === 'running' ? <Spinner size={13} className="text-primary" /> : <Icon size={13} strokeWidth={2} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn('min-w-0 truncate text-[12.5px] font-semibold', live ? 'text-text' : 'text-text-2')} title={task.title}>
            {task.title || kindLabel(task.kind)}
          </span>
          {task.status === 'queued' && <StatusPill tone="muted">Queued</StatusPill>}
          {task.status === 'paused' && <StatusPill tone="warning">Paused</StatusPill>}
          {finished && <StatusPill tone={task.status === 'failed' ? 'error' : task.status === 'completed' ? 'success' : 'muted'}>{finished}</StatusPill>}
        </span>
        {meta && <span className="min-w-0 truncate font-mono text-[10.5px] text-text-4 tabular">{meta}</span>}
        {task.lastActivity && live && (
          <span className="min-w-0 truncate text-[11px] text-text-3" title={task.lastActivity}>
            {task.lastActivity}
          </span>
        )}
        {task.error && !live && (
          <span className="min-w-0 truncate text-[11px] text-error-text" title={task.error}>
            {task.error}
          </span>
        )}
        {task.worktree?.branch && (
          <span className="flex">
            <Chip kind="branch" shape="rounded">{task.worktree.branch}</Chip>
          </span>
        )}
      </span>
    </>
  );

  return (
    <div className="rounded-card border border-border-soft bg-surface light:border-border" data-testid="agent-row" data-kind={task.kind} data-status={task.status}>
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        {openable ? (
          <button type="button" onClick={open} className="group/agent flex min-w-0 flex-1 items-start gap-2.5 rounded-[7px] text-left" data-testid="agent-open">
            {body}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-2.5">{body}</div>
        )}
        <div className="flex shrink-0 items-center">
          {stoppable ? (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="inline-flex h-6 shrink-0 items-center rounded-chip border border-border bg-surface-2 px-2 text-[11px] font-medium text-error transition-colors hover:border-error/50 hover:bg-error-soft"
              data-testid="agent-stop"
            >
              Stop
            </button>
          ) : live && task.source !== 'live' ? (
            <span className="text-[10.5px] text-text-4" title="Stop it from the terminal with /tasks">
              /tasks
            </span>
          ) : null}
        </div>
      </div>

      {stoppable && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={`Stop ${task.kind === 'workflow' ? 'workflow' : 'agent'}?`}
          confirmLabel="Stop"
          tone="danger"
          onConfirm={() => onStop(task.id)}
        >
          Stopping <span className="font-medium text-text">{task.title || kindLabel(task.kind)}</span> ends it now. Work it has already
          finished is kept, and a workflow can be resumed later.
        </ConfirmDialog>
      )}
    </div>
  );
}

function StatusPill({ tone, children }: { tone: 'muted' | 'success' | 'warning' | 'error'; children: ReactNode }) {
  const cls =
    tone === 'success'
      ? 'bg-success-soft text-success-text'
      : tone === 'warning'
        ? 'bg-warning-soft text-warning-text'
        : tone === 'error'
          ? 'bg-error-soft text-error-text'
          : 'bg-surface-3 text-text-3';
  return <span className={cn('inline-flex h-[17px] shrink-0 items-center rounded-chip px-1.5 text-[10px] font-medium', cls)}>{children}</span>;
}
