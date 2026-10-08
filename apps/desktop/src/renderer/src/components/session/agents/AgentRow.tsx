// One background task row (agent / shell / monitor / cloud session): kind icon, title, mono meta, last-activity line, why a stopped task
// stopped, worktree branch chip, and Stop (live in-process only, with a confirm). Disk/transcript tasks are read-only with a /tasks hint.
// A chat session's background shell (`local_bash`: a shell, or a Monitor-tool monitor) expands in place to its Output: the tail of what
// it printed (useTaskOutput, CLI 2.1.292+). A chat session's background shell also shows Claude Code's background time limit (DESIGN
// §6.1, TF 5.8): its command in the meta, a time bar toward the ESTIMATED stop while it runs (@shared/agents/backgroundLimit, the
// reading the notice above the composer takes too), and once the CLI stopped it there, a Restart split button where Stop was.

import { Check, ChevronRight, Copy, Info, MessageSquareText, RotateCcw, SquareTerminal } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  BACKGROUND_DEFAULT_TIMEOUT_MS, BACKGROUND_MAX_TIMEOUT_MS, commandHead, limitBarTip, limitLeftText, limitName, limitStatus,
  type BashCall, type LimitStatus,
} from '@shared/agents/backgroundLimit';
import type { TaskOutputUnavailable } from '@shared/agents/taskOutput';
import type { BackgroundTask } from '@shared/transcript/background';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { tildify } from '../../../lib/format';
import { useAppStore } from '../../../state/appStore';
import { Chip } from '../../ui/Chip';
import { DropdownMenuItem, DropdownMenuSeparator } from '../../ui/DropdownMenu';
import { IconButton } from '../../ui/IconButton';
import { ConfirmDialog } from '../../home/ConfirmDialog';
import { Spinner } from '../../ui/Spinner';
import { MenuNote, SplitButton } from '../../ui/SplitButton';
import { Tooltip } from '../../ui/Tooltip';
import { askClaudeToRestart, copyCommand, openInTerminal, terminalPath } from '../backgroundLimitActions';
import { useSessionChat } from '../chat/SessionContext';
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
  /** A shell's Bash call (its command, description and timeout), when the session's loaded messages have it. */
  call?: BashCall;
  /** Reached from a link (uiStore.showAgentsTask): a `primary` ring for AGENTS_FOCUS_RING_MS. */
  ringed?: boolean;
  /** The Restart menu, controlled: the List opens it on arrival with `openRestart`. */
  restartOpen?: boolean;
  onRestartOpenChange?(open: boolean): void;
  /** Why the session's account can't send now: "Ask Claude to start it again" is disabled with it. */
  sendBlock?: string;
  onOpenTranscript(target: TranscriptTarget): void;
  onStop(taskId: string): Promise<void>;
}

/** Whether a row expands to its Output: a background Bash task of a chat session (the CLI reads only `local_bash` output, TF 5.8). */
export function hasTaskOutput(task: BackgroundTask): boolean {
  return task.wireType === 'local_bash' && task.source === 'live';
}

export function AgentRow({
  conversationId, task, now, parentTitle, call, ringed, restartOpen, onRestartOpenChange, sendBlock, onOpenTranscript, onStop,
}: AgentRowProps) {
  const [confirming, setConfirming] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const Icon = kindIcon(task.kind);
  const live = isTaskLive(task.status);
  const openable = task.kind === 'agent' || task.kind === 'remote';
  const outputable = !openable && hasTaskOutput(task);
  const output = useTaskOutput(conversationId, task, outputable && expanded);
  const meta = agentMetaParts(task, now, parentTitle, call).join(' · ');
  const stoppable = canStopTask(task);
  const finished = finishedStatusText(task);
  const reason = task.status === 'stopped' ? stopReasonText(task.stopReason) : undefined;
  const limit = limitStatus(task, call, now);
  const restartable = limit?.phase === 'stopped';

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
    <div
      className={cn(
        'rounded-card border border-border-soft bg-surface transition-shadow duration-300 light:border-border',
        ringed && 'border-transparent shadow-[0_0_0_2px_color-mix(in_srgb,var(--mux-primary)_70%,transparent)] light:border-transparent',
      )}
      data-testid="agent-row"
      data-kind={task.kind}
      data-status={task.status}
      data-task-id={task.id}
      data-ringed={ringed || undefined}
    >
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
          {restartable ? (
            <RestartButton
              conversationId={conversationId}
              task={task}
              call={call}
              sendBlock={sendBlock}
              open={restartOpen}
              onOpenChange={onRestartOpenChange}
            />
          ) : stoppable ? (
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

      {limit && limit.phase !== 'stopped' && (
        // Under the meta line, outside the row's toggle (a tooltip trigger can't sit inside a button): aligned with the text column.
        <div className="-mt-1.5 pr-3 pb-2.5 pl-[46px]">
          <TimeLimitBar status={limit} />
        </div>
      )}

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

/**
 * The time bar (DESIGN §6.1): a 260 × 4 track filled with the time since the start over the timeout — `primary`, `warning` in the last 5
 * minutes — then mono "≈ 5 min left" (or "may stop any moment") and an info glyph. Hovering or focusing it says how the estimate is made.
 */
function TimeLimitBar({ status }: { status: LimitStatus }) {
  const warn = status.phase !== 'counting';
  const tip = limitBarTip(status.estimate!);
  const left = limitLeftText(status);
  return (
    <Tooltip
      content={
        <span className="block">
          {tip.text}
          <span className="mt-[3px] block font-normal text-text-3">{tip.detail}</span>
        </span>
      }
    >
      <span
        tabIndex={0}
        aria-label={`${left}. ${tip.text}`}
        className="flex w-fit max-w-full items-center gap-2 rounded-[4px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        data-testid="agent-time-limit"
        data-phase={status.phase}
      >
        <span aria-hidden className="relative h-1 w-[260px] min-w-[80px] shrink overflow-hidden rounded-full bg-surface-3">
          <span className={cn('absolute inset-y-0 left-0 rounded-full', warn ? 'bg-warning' : 'bg-primary')} style={{ width: `${(status.fraction * 100).toFixed(1)}%` }} />
        </span>
        <span aria-hidden className={cn('font-mono text-[10.5px] font-medium whitespace-nowrap tabular', warn ? 'text-warning-text' : 'text-text-3')}>{left}</span>
        <Info size={12} strokeWidth={2} aria-hidden className="shrink-0 text-text-4" />
      </span>
    </Tooltip>
  );
}

/**
 * Restart ▾ on a shell the CLI stopped at its background time limit (DESIGN §6.1): the main segment runs it in a terminal (copies a
 * command MuxCode won't type in; asks Claude when the command isn't known here); the menu has both paths, each with what it does, and a
 * footer note on the limit.
 */
function RestartButton({ conversationId, task, call, sendBlock, open, onOpenChange }: {
  conversationId: string; task: BackgroundTask; call?: BashCall; sendBlock?: string; open?: boolean; onOpenChange?(open: boolean): void;
}) {
  const { cwd } = useSessionChat();
  const home = useAppStore((s) => s.appInfo?.home);
  const [ownOpen, setOwnOpen] = useState(false);
  const menuOpen = open ?? ownOpen;
  const setMenuOpen = (o: boolean) => {
    setOwnOpen(o);
    onOpenChange?.(o);
  };
  const path = terminalPath(call);
  const name = limitName(task, call);
  const ask = () => void askClaudeToRestart(conversationId, task, call, name);
  /** Whether a new terminal tab took the focus (it waits for ↵ there). */
  const runInTerminal = (): boolean => {
    if (path.kind === 'type' && call) return !!openInTerminal({ conversationId, task, call, mode: 'run' });
    if (path.kind === 'copy') copyCommand(path.command);
    return false;
  };
  // The menu's Run it in a terminal focused the new tab: the menu's close must not hand focus back to the chevron, where the ↵ the tab
  // asks for would open this menu again (and a second tab). Copy and Ask leave focus on the chevron, as usual.
  const handedOff = useRef(false);
  const onMain = () => {
    if (path.kind !== 'none') runInTerminal();
    else if (!sendBlock) ask();
    else setMenuOpen(true);   // nothing to do on its own: show the choices and why they're unavailable
  };
  const mono = (text: string) => <span className="font-mono text-[11px] whitespace-nowrap">{text}</span>;
  const folder = cwd ? tildify(cwd, home) : 'the session’s folder';
  const head = path.kind === 'none' ? '' : commandHead(path.command);
  const max = `${BACKGROUND_MAX_TIMEOUT_MS / 3_600_000} hours`;
  return (
    <SplitButton
      icon={RotateCcw}
      onClick={onMain}
      menuLabel="More ways to restart"
      open={menuOpen}
      onOpenChange={setMenuOpen}
      onCloseAutoFocus={(e) => {
        if (!handedOff.current) return;
        handedOff.current = false;
        e.preventDefault();
      }}
      data-testid="agent-restart"
      menu={
        <>
          {path.kind === 'copy' ? (
            <DropdownMenuItem icon={Copy} shortcut="↵" description={path.why} onSelect={runInTerminal} data-testid="restart-copy">
              Copy the command
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              icon={SquareTerminal}
              shortcut={path.kind === 'type' ? '↵' : undefined}
              disabled={path.kind === 'none'}
              description={path.kind === 'type' ? <>Opens a terminal tab in {mono(folder)} with {mono(head)} typed in. Terminals have no time limit.</> : path.why}
              onSelect={() => {
                handedOff.current = runInTerminal();
              }}
              data-testid="restart-terminal"
            >
              Run it in a terminal
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            icon={MessageSquareText}
            disabled={!!sendBlock}
            description={sendBlock ?? `Sends Claude a message to run it again in the background with a longer timeout. It stops again after ${max} at most.`}
            onSelect={ask}
            data-testid="restart-ask"
          >
            Ask Claude to start it again
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <MenuNote>
            {path.kind === 'type' ? 'Restart on its own runs it in a terminal.' : path.kind === 'copy' ? 'Restart on its own copies the command.' : 'Restart on its own asks Claude.'}{' '}
            Claude Code stops a background command after {BACKGROUND_DEFAULT_TIMEOUT_MS / 60_000} minutes unless Claude sets a timeout, {max} at
            most.
          </MenuNote>
        </>
      }
    >
      Restart
    </SplitButton>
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
