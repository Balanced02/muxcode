// One background task row (agent / shell / monitor / cloud session): kind icon, title, mono meta, last-activity line, why a stopped task
// stopped, worktree branch chip, and Stop (live in-process only, with a confirm). Disk/transcript tasks are read-only with a /tasks hint.
// A chat session's background shell (`local_bash`: a shell, or a Monitor-tool monitor) expands in place to its Output: the tail of what
// it printed (useTaskOutput, CLI 2.1.292+).

import { Check, ChevronRight, Copy, SquareTerminal } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TaskOutputUnavailable } from '@shared/agents/taskOutput';
import type { BackgroundTask } from '@shared/transcript/background';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { Chip } from '../../ui/Chip';
import { IconButton } from '../../ui/IconButton';
import { ConfirmDialog } from '../../home/ConfirmDialog';
import { Spinner } from '../../ui/Spinner';
import { agentMetaParts, finishedStatusText, kindIcon, kindLabel } from './agentsModel';
import { canStopTask, isTaskLive, stopReasonText } from '@shared/agents/tasks';
import type { TranscriptTarget } from './AgentTranscriptDrawer';
import { useTaskOutput, type TaskOutputView } from './useTaskOutput';

export interface AgentRowProps {
  /** The session the task runs in: a shell's Output reads it (conversations.taskOutput). */
  conversationId: string;
  task: BackgroundTask;
  now: number;
  /** The title of the agent that started this task, when that agent is in the list ("from <title>" in the meta). */
  parentTitle?: string;
  onOpenTranscript(target: TranscriptTarget): void;
  onStop(taskId: string): Promise<void>;
}

/** Whether a row expands to its Output: a background Bash task of a chat session (the CLI reads only `local_bash` output, TF 5.8). */
export function hasTaskOutput(task: BackgroundTask): boolean {
  return task.wireType === 'local_bash' && task.source === 'live';
}

export function AgentRow({ conversationId, task, now, parentTitle, onOpenTranscript, onStop }: AgentRowProps) {
  const [confirming, setConfirming] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const Icon = kindIcon(task.kind);
  const live = isTaskLive(task.status);
  const openable = task.kind === 'agent' || task.kind === 'remote';
  const outputable = !openable && hasTaskOutput(task);
  const output = useTaskOutput(conversationId, task, outputable && expanded);
  const meta = agentMetaParts(task, now, parentTitle).join(' · ');
  const stoppable = canStopTask(task);
  const finished = finishedStatusText(task);
  const reason = task.status === 'stopped' ? stopReasonText(task.stopReason) : undefined;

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
        {reason && (
          <span className="min-w-0 truncate text-[11px] text-text-3" data-testid="agent-stop-reason">
            {reason}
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
        ) : outputable ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="flex min-w-0 flex-1 items-start gap-2.5 rounded-[7px] text-left"
            data-testid="agent-output-toggle"
          >
            {body}
            <ChevronRight size={13} aria-hidden className={cn('mt-1 shrink-0 text-text-4 transition-transform duration-150', expanded && 'rotate-90')} />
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

      {output && (
        <div className="border-t border-border-soft px-3 py-2.5">
          <TaskOutputBlock view={output} live={live} />
        </div>
      )}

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

/** Collapsed, the Output shows this many of the newest lines (the transcript's Bash output shows 12). */
const OUTPUT_LINES = 12;

const UNAVAILABLE_TEXT: Readonly<Record<TaskOutputUnavailable, string>> = {
  unsupported: "This version of Claude Code can't show a background command's output.",
  'not-live': 'The output can be read only while the session is running.',
  'unknown-task': 'Claude Code has no output for this command.',
  unavailable: "This session's connection doesn't give out command output.",
};
/** An ended command's reads failed, the retries too (useTaskOutput). */
const READ_FAILED_TEXT = "Couldn't read the output. Close the row and open it again to try again.";

/**
 * The Output block, in the transcript's Bash output style (DESIGN §6.1): mono on `bg-terminal`, the newest 12 lines with Show all, Copy,
 * and "Last 8 KB" when the CLI sent only the end of a longer output. Expanded, it stays scrolled to the newest line unless the reader
 * scrolled up.
 */
function TaskOutputBlock({ view, live }: { view: TaskOutputView; live: boolean }) {
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const pre = useRef<HTMLPreElement | null>(null);
  const atEnd = useRef(true);
  const lines = view.state === 'ready' ? view.lines : [];
  const collapsible = lines.length > OUTPUT_LINES + 2;
  const shown = collapsible && !all ? lines.slice(-OUTPUT_LINES) : lines;
  const text = shown.join('\n');

  useLayoutEffect(() => {
    const el = pre.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [text]);

  if (view.state === 'unavailable') {
    return <p className="text-[11px] text-text-3" data-testid="agent-output-note" data-reason={view.reason}>{UNAVAILABLE_TEXT[view.reason]}</p>;
  }
  if (view.state === 'failed') {
    return <p className="text-[11px] text-text-3" data-testid="agent-output-note" data-reason="failed">{READ_FAILED_TEXT}</p>;
  }

  const copy = () => {
    void api.app.copyText(lines.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="overflow-hidden rounded-card border border-border bg-terminal" data-testid="agent-output" data-state={view.state}>
      <div className="flex h-8 items-center gap-2 border-b border-border-soft bg-inset pr-1.5 pl-2.5">
        <SquareTerminal size={12} aria-hidden className="shrink-0 text-text-3" />
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-text-2">Output</span>
        {view.state === 'ready' && view.truncated && (
          <span className="shrink-0 font-mono text-[10.5px] text-text-4" title="Claude Code sends the last 8 KB of a longer output">Last 8 KB</span>
        )}
        {view.state === 'ready' && lines.length > 0 && <IconButton icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy output'} size="xs" onClick={copy} />}
      </div>
      {view.state === 'loading' ? (
        <p className="px-2.5 py-1.5 text-[11px] text-text-4">Reading the output…</p>
      ) : lines.length === 0 ? (
        <p className="px-2.5 py-1.5 text-[11px] text-text-4">{live ? 'No output yet.' : 'It printed nothing.'}</p>
      ) : (
        <pre
          ref={pre}
          onScroll={(e) => {
            const el = e.currentTarget;
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
          }}
          className={cn(
            'selectable overflow-auto px-2.5 py-1.5 font-mono text-[11.5px] leading-[19px] whitespace-pre-wrap break-words text-diff-context',
            all && 'max-h-[480px]',
          )}
          data-testid="agent-output-text"
        >
          {text}
        </pre>
      )}
      {collapsible && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          aria-expanded={all}
          className="flex h-7 w-full items-center justify-center border-t border-border-soft text-[11.5px] font-medium text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
        >
          {all ? 'Show less' : `Show all ${lines.length} lines`}
        </button>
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
