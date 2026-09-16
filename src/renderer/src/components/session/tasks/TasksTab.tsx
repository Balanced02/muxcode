// Tasks tab (DESIGN §4 task checklist): the session's latest task state (tasksFromItems over the transcript, ARCHITECTURE §3),
// grouped In progress / Pending / Completed.

import { ListChecks } from 'lucide-react';
import type { TaskItem } from '@shared/models';
import { EmptyState, Skeleton } from '../../ui/Surfaces';
import { TaskChecklist } from '../chat/TaskChecklist';

export interface TaskGroup {
  status: TaskItem['status'];
  label: string;
  tasks: TaskItem[];
}

const ORDER: { status: TaskItem['status']; label: string }[] = [
  { status: 'in_progress', label: 'In progress' },
  { status: 'pending', label: 'Pending' },
  { status: 'completed', label: 'Completed' },
];

/** Non-empty groups in display order; tasks keep their list order inside a group. */
export function groupTasks(tasks: TaskItem[]): TaskGroup[] {
  return ORDER.map(({ status, label }) => ({ status, label, tasks: tasks.filter((t) => t.status === status) })).filter((g) => g.tasks.length > 0);
}

export interface TasksTabProps {
  tasks: TaskItem[];
  loading?: boolean;
}

export function TasksTab({ tasks, loading }: TasksTabProps) {
  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-[832px] flex-col gap-3 px-7 py-6" aria-busy="true" aria-label="Loading tasks">
        <Skeleton height={14} width={180} />
        <Skeleton height={120} rounded="md" />
      </div>
    );
  }
  if (tasks.length === 0) {
    return (
      <EmptyState className="flex-1" icon={ListChecks} title="No tasks yet">
        Claude keeps a task list here when it plans multi-step work.
      </EmptyState>
    );
  }
  const done = tasks.filter((t) => t.status === 'completed').length;
  const pct = Math.round((done / tasks.length) * 100);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="tasks-tab">
      <div className="mx-auto flex w-full max-w-[832px] flex-col gap-5 px-7 py-6">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-semibold text-text">Tasks</div>
            <div className="text-[11.5px] text-text-3">{done} of {tasks.length} completed</div>
          </div>
          <div
            className="h-1 w-40 overflow-hidden rounded-full bg-surface-3"
            role="progressbar"
            aria-label="Tasks completed"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="h-full rounded-full bg-success transition-[width] duration-300" style={{ width: `${pct}%` }} />
          </div>
        </div>
        {groupTasks(tasks).map((g) => (
          <section key={g.status} aria-labelledby={`tasks-${g.status}`} className="flex flex-col gap-2" data-group={g.status}>
            <h2 id={`tasks-${g.status}`} className="type-section flex items-center gap-2">
              {g.label}
              <span className="font-mono text-[10px] font-normal tracking-normal text-text-4">{g.tasks.length}</span>
            </h2>
            <div className="overflow-hidden rounded-card border border-border bg-surface">
              <TaskChecklist tasks={g.tasks} variant="panel" className="divide-y divide-border-soft" />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
