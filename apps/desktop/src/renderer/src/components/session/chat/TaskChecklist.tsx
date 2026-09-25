import { Loader, Square, SquareCheck } from 'lucide-react';
import type { TaskItem } from '@shared/models';
import { cn } from '../../../lib/cn';

export interface TaskChecklistProps {
  tasks: TaskItem[];
  /** `transcript` (A SrMh4: 13 px icons, 12.5 labels, gap 6) or `panel` (Tasks tab rows: 14 px icons, 13 labels). */
  variant?: 'transcript' | 'panel';
  className?: string;
  /** The in-progress row's right-hand note: "in progress", or Mission Control's "waiting on you" while a request blocks the turn. */
  inProgressLabel?: string;
  /** `warning` for a permission or plan that waits on the owner; `primary` (default) otherwise. */
  inProgressTone?: 'primary' | 'warning';
}

/**
 * Task checklist (DESIGN §4): success check for done, a primary spinner for in progress (label in the transcript colour plus a
 * right-aligned "in progress"), an empty box for pending.
 */
export function TaskChecklist({ tasks, variant = 'transcript', className, inProgressLabel = 'in progress', inProgressTone = 'primary' }: TaskChecklistProps) {
  const panel = variant === 'panel';
  return (
    <ul className={cn('flex flex-col', panel ? '' : 'gap-1.5 pt-0.5', className)} aria-label="Tasks" data-testid="task-checklist">
      {tasks.map((t) => (
        <TaskRow key={t.id} task={t} panel={panel} inProgressLabel={inProgressLabel} inProgressTone={inProgressTone} />
      ))}
    </ul>
  );
}

export function TaskStatusIcon({ status, size = 13, tone = 'primary' }: { status: TaskItem['status']; size?: number; tone?: 'primary' | 'warning' }) {
  if (status === 'completed') return <SquareCheck size={size} strokeWidth={2} aria-hidden className="shrink-0 text-success" />;
  if (status === 'in_progress') {
    return <Loader size={size} strokeWidth={2} aria-hidden className={cn('shrink-0 animate-[spin_2.4s_linear_infinite]', tone === 'warning' ? 'text-warning' : 'text-primary')} />;
  }
  return <Square size={size} strokeWidth={2} aria-hidden className="shrink-0 text-text-4" />;
}

const STATUS_LABEL: Record<TaskItem['status'], string> = { completed: 'completed', in_progress: 'in progress', pending: 'pending' };

function TaskRow({ task, panel, inProgressLabel, inProgressTone }: { task: TaskItem; panel: boolean; inProgressLabel: string; inProgressTone: 'primary' | 'warning' }) {
  const active = task.status === 'in_progress';
  // The in-progress row shows what Claude is doing right now ("Fixing carer home header overlap") in the Tasks tab.
  const label = panel && active && task.activeForm ? task.activeForm : task.content;
  return (
    <li
      className={cn('flex min-w-0 items-center', panel ? 'min-h-9 gap-2.5 px-3.5 py-2' : 'gap-[9px]')}
      data-status={task.status}
      aria-label={`${task.content} (${STATUS_LABEL[task.status]})`}
    >
      <TaskStatusIcon status={task.status} size={panel ? 14 : 13} tone={inProgressTone} />
      <span
        className={cn(
          'min-w-0 flex-1',
          panel ? 'text-[13px] leading-5' : 'text-[12.5px] leading-[18px]',
          active ? 'text-transcript' : 'text-[color-mix(in_srgb,var(--mux-text-2)_45%,var(--mux-text-3))]',
        )}
      >
        {label}
      </span>
      {active && <span className={cn('shrink-0 text-[10.5px]', inProgressTone === 'warning' ? 'text-warning-text' : 'text-primary')}>{inProgressLabel}</span>}
    </li>
  );
}
