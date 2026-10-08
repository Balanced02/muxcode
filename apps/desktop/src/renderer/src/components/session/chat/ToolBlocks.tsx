import { Check, ChevronRight, Copy, SquareTerminal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { isTaskLive, stopReasonText } from '@shared/agents/tasks';
import type { BackgroundTask } from '@shared/transcript/background';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { useBackgroundTasks } from '../../../state/backgroundStore';
import { useUiStore } from '../../../state/uiStore';
import { DiffView } from '../../ui/DiffView';
import { IconButton } from '../../ui/IconButton';
import { Tooltip } from '../../ui/Tooltip';
import { useSessionChat } from './SessionContext';
import { bashOutput, editHunks, hunksToPatch, inputOf, relativePath, structuredOf, type ToolItem } from './toolInfo';

/** Diff card for an Edit / MultiEdit / Write call (DESIGN §4, §6.1): collapsed after 12 lines with "Show all". */
export function ToolDiffCard({ tool, collapseAfter = 12, className }: { tool: ToolItem; collapseAfter?: number; className?: string }) {
  const { cwd } = useSessionChat();
  const input = inputOf(tool);
  const patch = useMemo(() => hunksToPatch(editHunks(tool)), [tool]);
  const path = relativePath(typeof input.file_path === 'string' ? input.file_path : '', cwd);
  const copyText = typeof input.new_string === 'string' ? input.new_string : typeof input.content === 'string' ? input.content : patch;
  return <DiffView path={path} patch={patch} collapseAfter={collapseAfter} copyText={copyText} className={className ?? 'min-w-0'} />;
}

const OUTPUT_LINES = 12;
/** Collapsed output shows at most this many characters (one minified line can be megabytes). */
export const OUTPUT_COLLAPSED_CHARS = 2_000;
/** Expanded output renders at most this many characters; Copy output still copies everything. */
export const OUTPUT_MAX_CHARS = 64_000;

/** Bash output (DESIGN §6.1): mono block with the command in the header, max 12 lines with expand; huge output is capped. */
export function BashOutputCard({ tool, className }: { tool: ToolItem; className?: string }) {
  const input = inputOf(tool);
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  const { text, stderr } = useMemo(() => bashOutput(tool), [tool]);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const lineCount = useMemo(() => countNewlines(text) + 1, [text]);
  const collapsible = lineCount > OUTPUT_LINES + 2 || text.length > OUTPUT_COLLAPSED_CHARS;
  const limit = collapsible && !expanded ? OUTPUT_COLLAPSED_CHARS : OUTPUT_MAX_CHARS;
  const shown = useMemo(() => {
    const head = collapsible && !expanded ? firstLines(text, OUTPUT_LINES) : text;
    return head.length > limit ? head.slice(0, limit) : head;
  }, [text, collapsible, expanded, limit]);
  const clipped = expanded && text.length > OUTPUT_MAX_CHARS;
  const failed = tool.status === 'error';

  const copy = () => {
    void api.app.copyText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className={cn('overflow-hidden rounded-card border border-border bg-terminal', className)} data-testid="bash-output">
      <div className="flex h-8 items-center gap-2 border-b border-border-soft bg-inset pr-1.5 pl-2.5">
        <SquareTerminal size={12} aria-hidden className="shrink-0 text-text-3" />
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-2" title={command}>
          <span aria-hidden className="text-text-4">$ </span>
          {command.split('\n', 1)[0]}
        </span>
        {failed && <span className="shrink-0 font-mono text-[10.5px] text-error">failed</span>}
        <BackgroundLink tool={tool} />
        <IconButton icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy output'} size="xs" onClick={copy} />
      </div>
      <pre
        className={cn(
          'selectable overflow-auto px-2.5 py-1.5 font-mono text-[11.5px] leading-[19px] whitespace-pre-wrap break-words',
          failed || stderr ? 'text-error-text' : 'text-diff-context',
          expanded && 'max-h-[480px]',
        )}
      >
        {shown}
      </pre>
      {clipped && (
        <div className="border-t border-border-soft px-2.5 py-1 text-[11px] text-text-3" role="note">
          Showing the first {Math.round(OUTPUT_MAX_CHARS / 1000)} KB of {formatKb(text.length)}. Copy output copies all of it.
        </div>
      )}
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex h-7 w-full items-center justify-center border-t border-border-soft text-[11.5px] font-medium text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
        >
          {expanded ? 'Show less' : lineCount > 1 ? `Show all ${lineCount} lines` : 'Show all'}
        </button>
      )}
    </div>
  );
}

/**
 * The background task a Bash call started, matched as ToolCard's moved-task check does: the one its result names (`backgroundTaskId`),
 * else a backgrounded task launched by this call (a foreground command's own task is the turn's, not background work).
 */
function linkedTask(tool: ToolItem, tasks: readonly BackgroundTask[]): BackgroundTask | undefined {
  const s = structuredOf(tool);
  const id = typeof s?.backgroundTaskId === 'string' && s.backgroundTaskId ? s.backgroundTaskId : undefined;
  return tasks.find((t) => (id !== undefined && t.id === id) || (t.background !== false && !!t.toolUseId && t.toolUseId === tool.toolUseId));
}

/**
 * "In background ›" / "Stopped ›" on a Bash card whose command went to the background (DESIGN §6.1): opens Agents › List on its row —
 * with the Restart menu open when the CLI stopped it at its background time limit. Shown only while a task is linked to the call.
 */
function BackgroundLink({ tool }: { tool: ToolItem }) {
  const { conversationId } = useSessionChat();
  const tasks = useBackgroundTasks(conversationId || undefined);
  const task = useMemo(() => linkedTask(tool, tasks), [tool, tasks]);
  if (!task || task.ambient || !conversationId) return null;
  const live = isTaskLive(task.status);
  const atLimit = task.status === 'stopped' && task.stopReason === 'time_limit';
  const label = live ? 'In background' : task.status === 'stopped' ? 'Stopped' : 'Finished';
  const tip = live
    ? 'Running in the background · show it in Agents'
    : atLimit
      ? `${stopReasonText(task.stopReason)} · restart it in Agents`
      : `${label} · show it in Agents`;
  return (
    <Tooltip content={tip} shortcut="⌘6">
      <button
        type="button"
        onClick={() => useUiStore.getState().showAgentsTask(conversationId, task.id, { openRestart: atLimit })}
        className={cn(
          'inline-flex h-5 shrink-0 items-center gap-[5px] rounded-chip pr-1 pl-[7px] text-[10.5px] font-medium whitespace-nowrap transition-colors duration-150',
          'hover:bg-surface-2 hover:text-text',
          live ? 'text-text-2' : 'text-text-3',
        )}
        data-testid="bash-bg-link"
        data-state={live ? 'live' : task.status}
      >
        <span
          aria-hidden
          className={cn('size-1.5 shrink-0', live ? 'rounded-full bg-primary shadow-[0_0_0_3px_color-mix(in_srgb,var(--mux-primary)_20%,transparent)]' : 'rounded-[1.5px] bg-text-4')}
        />
        {label}
        <ChevronRight size={11} strokeWidth={2} aria-hidden />
      </button>
    </Tooltip>
  );
}

function countNewlines(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

function firstLines(text: string, lines: number): string {
  let at = -1;
  for (let i = 0; i < lines; i++) {
    at = text.indexOf('\n', at + 1);
    if (at === -1) return text;
  }
  return text.slice(0, at);
}

function formatKb(chars: number): string {
  return chars >= 1_000_000 ? `${(chars / 1_000_000).toFixed(1)} MB` : `${Math.round(chars / 1000)} KB`;
}
