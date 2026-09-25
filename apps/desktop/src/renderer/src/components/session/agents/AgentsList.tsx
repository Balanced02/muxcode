// The Agents tab's List view (DESIGN §6.1 Agents tab): the session's background work — sub-agents, workflows and background tasks —
// in Running and Finished (collapsed) groups. Rows open a read-only transcript. Kept alongside the Graph and Office views because it
// is the accessible, narrow-width view and the only one that draws shells, monitors and remote tasks. It never watches live
// activity (ARCHITECTURE §5.8e): its rows show what `session.background` carries.

import { ChevronRight } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { BackgroundTask } from '@shared/transcript/background';
import { cn } from '../../../lib/cn';
import { AgentRow } from './AgentRow';
import { WorkflowRow } from './WorkflowRow';
import { AgentTranscriptDrawer, type TranscriptTarget } from './AgentTranscriptDrawer';
import { groupBackgroundTasks } from './agentsModel';

export interface AgentsListProps {
  conversationId: string;
  tasks: readonly BackgroundTask[];
  now: number;
  onStop(taskId: string): Promise<void>;
}

export function AgentsList({ conversationId, tasks, now, onStop }: AgentsListProps) {
  const [target, setTarget] = useState<TranscriptTarget | null>(null);
  const [showFinished, setShowFinished] = useState(false);
  const close = useCallback(() => setTarget(null), []);

  const { running, finished } = groupBackgroundTasks(tasks);

  const renderRow = (task: BackgroundTask) =>
    task.kind === 'workflow' ? (
      <WorkflowRow key={task.id} task={task} now={now} onOpenTranscript={setTarget} onStop={onStop} />
    ) : (
      <AgentRow key={task.id} task={task} now={now} onOpenTranscript={setTarget} onStop={onStop} />
    );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="agents-list" data-view="list">
      <div className="mx-auto flex w-full max-w-[832px] flex-col gap-5 px-7 py-6">
        {running.length > 0 && (
          <section aria-labelledby="agents-running" className="flex flex-col gap-2" data-group="running">
            <h2 id="agents-running" className="type-section flex items-center gap-2">
              Running
              <span className="font-mono text-[10px] font-normal tracking-normal text-text-4">{running.length}</span>
            </h2>
            <div className="flex flex-col gap-2">{running.map(renderRow)}</div>
          </section>
        )}

        {finished.length > 0 && (
          <section aria-labelledby="agents-finished" className="flex flex-col gap-2" data-group="finished">
            <button
              type="button"
              id="agents-finished"
              aria-expanded={showFinished}
              onClick={() => setShowFinished((v) => !v)}
              className="type-section flex items-center gap-2 text-left"
              data-testid="agents-finished-toggle"
            >
              <ChevronRight size={13} aria-hidden className={cn('text-text-4 transition-transform duration-150', showFinished && 'rotate-90')} />
              Finished
              <span className="font-mono text-[10px] font-normal tracking-normal text-text-4">{finished.length}</span>
            </button>
            {showFinished && <div className="flex flex-col gap-2">{finished.map(renderRow)}</div>}
          </section>
        )}
      </div>

      <AgentTranscriptDrawer conversationId={conversationId} target={target} onClose={close} />
    </div>
  );
}
