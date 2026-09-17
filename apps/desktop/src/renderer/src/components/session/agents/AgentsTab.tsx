// Agents tab (contract C; ⌘6): the session's background work — sub-agents, workflows and background tasks — in Running and
// Finished (collapsed) groups. Fed by backgroundStore (session.background events + a seed fetch). Rows open a read-only transcript.

import { Bot, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { BackgroundTask } from '@shared/transcript/background';
import { cn } from '../../../lib/cn';
import { useNow } from '../chat/SessionContext';
import { useBackgroundStore, useBackgroundTasks } from '../../../state/backgroundStore';
import { EmptyState } from '../../ui/Surfaces';
import { AgentRow } from './AgentRow';
import { WorkflowRow } from './WorkflowRow';
import { AgentTranscriptDrawer, type TranscriptTarget } from './AgentTranscriptDrawer';
import { groupBackgroundTasks } from './agentsModel';

export interface AgentsTabProps {
  conversationId: string;
}

export function AgentsTab({ conversationId }: AgentsTabProps) {
  const ensure = useBackgroundStore((s) => s.ensure);
  const stop = useBackgroundStore((s) => s.stop);
  const tasks = useBackgroundTasks(conversationId);
  const now = useNow(1_000);
  const [target, setTarget] = useState<TranscriptTarget | null>(null);
  const [showFinished, setShowFinished] = useState(false);

  useEffect(() => {
    void ensure(conversationId);
  }, [conversationId, ensure]);

  const onStop = useCallback((taskId: string) => stop(conversationId, taskId), [conversationId, stop]);

  const { running, finished } = groupBackgroundTasks(tasks);

  const renderRow = (task: BackgroundTask) =>
    task.kind === 'workflow' ? (
      <WorkflowRow key={task.id} task={task} now={now} onOpenTranscript={setTarget} onStop={onStop} />
    ) : (
      <AgentRow key={task.id} task={task} now={now} onOpenTranscript={setTarget} onStop={onStop} />
    );

  if (running.length === 0 && finished.length === 0) {
    return (
      <EmptyState className="flex-1" icon={Bot} title="No background work">
        Sub-agents and workflows this session launches in the background show up here, with their progress and a Stop button.
      </EmptyState>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="agents-tab">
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

      <AgentTranscriptDrawer conversationId={conversationId} target={target} onClose={() => setTarget(null)} />
    </div>
  );
}
