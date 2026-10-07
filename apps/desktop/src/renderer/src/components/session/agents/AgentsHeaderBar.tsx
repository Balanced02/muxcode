// The Agents tab's 40 px header bar (DESIGN §6.1 "Agents view styles"), the Git tab's bar layout: what is on screen on the left
// (the scope — a picker when there is more than one — its subtitle and live state counts), and on the right "N other tasks" (the
// List draws them), the Graph | Office | List toggle, the workflow's one Stop, and Stop all while two or more backgrounded tasks can be
// stopped. The toggle only changes this session's view for this window run; the Settings default is the persisted preference.

import { Armchair, Bot, List, Network, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentsViewKind } from '@shared/models';
import { stopAllTasks } from '@shared/agents/tasks';
import type { BackgroundTask } from '@shared/transcript/background';
import { cn } from '../../../lib/cn';
import { plural } from '../../../lib/format';
import { ConfirmDialog } from '../../home/ConfirmDialog';
import { Button } from '../../ui/Button';
import { SegmentedControl } from '../../ui/Controls';
import { Select } from '../../ui/Select';
import { Tooltip } from '../../ui/Tooltip';
import type { AgentsViewModel, ResolvedAgentsView, StateCountItem } from '@shared/agents/viewModel';
import { groupBackgroundTasks } from './agentsModel';
import { StateCountList } from './graph/agentVisuals';
import { useElementSize } from './useElementSize';

export interface AgentsHeaderBarProps {
  model: AgentsViewModel;
  tasks: readonly BackgroundTask[];
  resolved: ResolvedAgentsView;
  onViewChange(view: AgentsViewKind): void;
  onScopeChange(key: string): void;
  /** Stops one task (conversations.stopBackgroundTask): the workflow's Stop, and Stop all once per task. */
  onStopWorkflow(taskId: string): Promise<void>;
}

/** Under 880 px of bar the stats keep only working and done. */
const keepWhenNarrow = (i: StateCountItem) => i.key === 'working' || i.key === 'done';

const VIEW_META: { value: AgentsViewKind; label: string; icon: typeof Network }[] = [
  { value: 'graph', label: 'Graph', icon: Network },
  { value: 'office', label: 'Office', icon: Armchair },
  { value: 'list', label: 'List', icon: List },
];

export function AgentsHeaderBar({ model, tasks, resolved, onViewChange, onScopeChange, onStopWorkflow }: AgentsHeaderBarProps) {
  const [ref, size] = useElementSize<HTMLDivElement>();
  const [confirming, setConfirming] = useState(false);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const w = size.width || 1200;
  // Stop all (the terminal's Ctrl+X Ctrl+K): every backgrounded task the app can stop, now that Stop in the composer stops the turn only
  // (TF 5.8). A foreground one (`background: false`: the running turn's own Bash or sub-agent, TF 5.8) is the turn's, which goes on.
  // The phone's wall offers the same list (`stopAllTasks`).
  const stoppable = stopAllTasks(tasks);
  const stopAll = stoppable.length >= 2;
  const view = resolved.effective;
  const scope = model.scope;
  const list = view === 'list';
  const iconOnly = w < 600;

  const toggle = (
    <SegmentedControl<AgentsViewKind>
      size="sm"
      aria-label="Agents view"
      value={view}
      onValueChange={onViewChange}
      options={VIEW_META.map((v) => ({
        value: v.value,
        disabledReason: resolved.disabled[v.value],
        label: (
          <span className="inline-flex items-center gap-1.5">
            <v.icon size={12} aria-hidden />
            <span className={cn(iconOnly && 'sr-only')}>{v.label}</span>
          </span>
        ),
      }))}
    />
  );

  let left;
  if (list || !scope) {
    const { running, finished } = groupBackgroundTasks(tasks);
    left = (
      <span className="min-w-0 truncate text-[12px] text-text-2" data-testid="agents-header-summary">
        <span className="font-medium text-text">Background work</span>
        <span className="font-mono text-[10.5px] text-text-3 tabular"> · {running.length} running · {finished.length} finished</span>
      </span>
    );
  } else {
    const Icon = scope.kind === 'workflow' ? Workflow : Bot;
    // The stats give way before the actions on the right: under 880 px of bar (its content box) only working and done, under
    // 740 px none (the graph and its legend still show every agent's state). Measured with "Verify the release" in the picker,
    // four counts, "2 other tasks", the labelled toggle and "Stop workflow" (about 870 px): at an 820 px tab the full stats pushed
    // Stop off the bar. Stop all takes about 70 px more, so with it each step comes that much sooner.
    const extra = stopAll ? 70 : 0;
    const narrow = w < 880 + extra;
    const noStats = w < 740 + extra;
    left = (
      <>
        <Icon size={13} aria-hidden className="shrink-0 text-text-3" />
        {model.scopes.length > 1 ? (
          <Select
            size="pill"
            aria-label="Show agents of"
            value={scope.key}
            onValueChange={onScopeChange}
            // Radix's Value span is inline, so the label inside it cannot ellipsize on its own: make it a truncating block, or a long
            // scope name spills over the stats beside it.
            // The scope name is what the whole canvas is about: it keeps its natural width (up to 240 px) and the subtitle gives
            // way first — at a 990 px tab both shrinking together cut it to "Verify t…".
            className="max-w-[240px] min-w-[132px] shrink [&_button]:font-mono [&_button>span:first-child>span]:block [&_button>span:first-child>span]:truncate"
            options={model.scopes.map((s) => ({ value: s.key, label: s.label, description: s.detail, textValue: s.label }))}
          />
        ) : (
          <span className="min-w-0 truncate font-mono text-[12px] font-medium text-text" title={scope.title}>{scope.title}</span>
        )}
        {scope.subtitle && w >= 1080 && <span className="min-w-0 truncate text-[11px] text-text-3 [flex-shrink:100]">{scope.subtitle}</span>}
        {!noStats && <span className="flex min-w-0 shrink items-center gap-2.5 overflow-hidden font-mono text-[10.5px] whitespace-nowrap text-text-3 tabular" data-testid="agents-header-stats">
          <StateCountList counts={scope.counts} keep={narrow ? keepWhenNarrow : undefined} />
        </span>}
      </>
    );
  }

  const stopTask = !list && scope?.stopTaskId ? scope.task : undefined;
  // A confirmation whose workflow ended goes with its Stop: left open, it would come back by itself with the next stoppable workflow.
  const stopTaskId = stopTask?.id;
  useEffect(() => {
    if (!stopTaskId) setConfirming(false);
  }, [stopTaskId]);

  return (
    <div ref={ref} className="flex h-10 shrink-0 items-center gap-2.5 border-b border-border px-4" data-testid="agents-header">
      {left}
      <span className="flex-1" />
      {!list && model.other.total > 0 && (
        <button
          type="button"
          onClick={() => onViewChange('list')}
          className="shrink-0 text-[11.5px] font-medium text-text-3 underline-offset-2 transition-colors hover:text-text hover:underline"
          data-testid="agents-other-tasks"
        >
          {plural(model.other.total, 'other task')}
        </button>
      )}
      {toggle}
      {stopTask ? (
        <Button size="sm" variant="danger" onClick={() => setConfirming(true)} data-testid="agents-stop-workflow">
          Stop workflow
        </Button>
      ) : !list && scope?.readOnlyHint ? (
        <Tooltip content="Stop it from the terminal with /tasks">
          <span tabIndex={0} className="shrink-0 text-[10.5px] text-text-4 outline-none">{scope.readOnlyHint}</span>
        </Tooltip>
      ) : null}
      {stopAll && (
        <Button size="sm" variant="danger" onClick={() => setConfirmingAll(true)} data-testid="agents-stop-all">
          Stop all
        </Button>
      )}
      {/* Mounted while open: a task finishing under the owner neither pulls the dialog away (or its error) nor leaves it to reopen alone. */}
      {(stopAll || confirmingAll) && (
        <ConfirmDialog
          open={confirmingAll}
          onOpenChange={setConfirmingAll}
          title="Stop all background work?"
          confirmLabel="Stop all"
          tone="danger"
          onConfirm={async () => {
            const failed = (await Promise.allSettled(stoppable.map((t) => onStopWorkflow(t.id)))).find((r) => r.status === 'rejected');
            if (failed) throw (failed as PromiseRejectedResult).reason;
          }}
        >
          Stopping ends the <span className="font-medium text-text">{stoppable.length}</span> agents, workflows and commands running in this
          session. Finished work is kept. A turn Claude is in goes on.
        </ConfirmDialog>
      )}
      {stopTask && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Stop workflow?"
          confirmLabel="Stop"
          tone="danger"
          onConfirm={() => onStopWorkflow(stopTask.id)}
        >
          Stopping <span className="font-medium text-text">{stopTask.name ?? (stopTask.title || 'this workflow')}</span> ends its running agents.
          Finished work is kept, and the workflow can be resumed later.
        </ConfirmDialog>
      )}
    </div>
  );
}
