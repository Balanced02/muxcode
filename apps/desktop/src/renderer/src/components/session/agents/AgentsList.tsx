// The Agents tab's List view (DESIGN §6.1 Agents tab): the session's background work — sub-agents, workflows and background tasks —
// in Running and Finished (collapsed) groups. Rows open a read-only transcript; a chat session's background shell expands in place to
// its Output (AgentRow, useTaskOutput: read once a second only while open, visible and live). Kept alongside the Graph and Office views
// because it is the accessible, narrow-width view and the only one that draws shells, monitors and remote tasks. It never watches live
// activity (ARCHITECTURE §5.8e): its rows show what `session.background` carries.
// A link elsewhere (the Bash card's "In background ›", the time-limit notice's Show in Agents) reaches one row through the uiStore's
// AgentsFocusRequest: Finished opens for an ended task, the row scrolls into view, takes the focus (the link that had it is gone with the
// Chat tab) and is ringed for AGENTS_FOCUS_RING_MS, and its Restart menu opens when asked, with its first item focused instead (DESIGN
// §6.1). A request for a task the list doesn't have yet waits for it.

import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { bashCallOf } from '@shared/agents/backgroundLimit';
import { isTaskLive } from '@shared/agents/tasks';
import type { BackgroundTask } from '@shared/transcript/background';
import { cn } from '../../../lib/cn';
import { AGENTS_FOCUS_RING_MS, useUiStore } from '../../../state/uiStore';
import { useBashCalls } from '../backgroundLimitActions';
import { AgentRow } from './AgentRow';
import { WorkflowRow } from './WorkflowRow';
import { AgentTranscriptDrawer, type TranscriptTarget } from './AgentTranscriptDrawer';
import { groupBackgroundTasks, kindLabel } from './agentsModel';

export interface AgentsListProps {
  conversationId: string;
  tasks: readonly BackgroundTask[];
  now: number;
  /** Why the session's account can't send now: a Restart menu's "Ask Claude to start it again" is disabled with it. */
  sendBlock?: string;
  onStop(taskId: string): Promise<void>;
}

/** Focus requests already served: each brings its row into view once, also after the list remounts (a request is a new object each time). */
const handledFocus = new WeakSet<object>();

/** The control a row reached by a link focuses: its Output toggle (every shell those links reach has one), or its transcript button. */
const ROW_CONTROL = '[data-testid="agent-output-toggle"], [data-testid="agent-open"]';

export function AgentsList({ conversationId, tasks, now, sendBlock, onStop }: AgentsListProps) {
  const [target, setTarget] = useState<TranscriptTarget | null>(null);
  const [showFinished, setShowFinished] = useState(false);
  /** The ringed row (a new object for each request, so a second ring on the same row starts its time again). */
  const [ringed, setRinged] = useState<{ taskId: string } | null>(null);
  const [restartFor, setRestartFor] = useState<string | null>(null);
  const close = useCallback(() => setTarget(null), []);
  const calls = useBashCalls(conversationId);

  const focus = useUiStore((s) => (s.agentsFocusRequest?.conversationId === conversationId ? s.agentsFocusRequest : null));
  // The ring's timeout follows the ring itself, so a remount (StrictMode's too: the request is served once) never leaves it on.
  useEffect(() => {
    if (!ringed) return;
    const timer = setTimeout(() => setRinged(null), AGENTS_FOCUS_RING_MS);
    return () => clearTimeout(timer);
  }, [ringed]);
  useEffect(() => {
    if (!focus || handledFocus.has(focus)) return;
    const task = tasks.find((t) => t.id === focus.taskId && !t.ambient);
    if (!task) return;   // not listed yet: the next session.background may bring it
    handledFocus.add(focus);
    if (!isTaskLive(task.status)) setShowFinished(true);
    if (focus.openRestart) setRestartFor(task.id);
    setRinged({ taskId: task.id });
    // After Finished has opened: the row is in the DOM by the next frame. It takes the focus — the link that had it went with the Chat
    // tab — unless its Restart menu opens, which focuses its first item.
    requestAnimationFrame(() => {
      const rows = document.querySelectorAll<HTMLElement>('[data-testid="agents-list"] [data-task-id]');
      const el = [...rows].find((r) => r.dataset.taskId === task.id);
      el?.scrollIntoView?.({ block: 'nearest' });
      if (!focus.openRestart) el?.querySelector<HTMLElement>(ROW_CONTROL)?.focus({ preventScroll: true });
    });
  }, [focus, tasks]);

  const { running, finished } = groupBackgroundTasks(tasks);
  // "from <agent>": a task's parent only when that agent is in the list (an id it cannot find is no parent, TF 5.8).
  const titles = new Map(tasks.map((t) => [t.id, t.title || kindLabel(t.kind)] as const));
  const parentTitle = (t: BackgroundTask) => (t.parentTaskId && t.parentTaskId !== t.id ? titles.get(t.parentTaskId) : undefined);

  const renderRow = (task: BackgroundTask) =>
    task.kind === 'workflow' ? (
      <WorkflowRow key={task.id} task={task} now={now} onOpenTranscript={setTarget} onStop={onStop} />
    ) : (
      <AgentRow
        key={task.id}
        conversationId={conversationId}
        task={task}
        now={now}
        parentTitle={parentTitle(task)}
        call={task.kind === 'shell' || task.kind === 'monitor' ? bashCallOf(task, calls) : undefined}
        ringed={ringed?.taskId === task.id}
        restartOpen={restartFor === task.id}
        onRestartOpenChange={(o) => setRestartFor(o ? task.id : null)}
        sendBlock={sendBlock}
        onOpenTranscript={setTarget}
        onStop={onStop}
      />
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
