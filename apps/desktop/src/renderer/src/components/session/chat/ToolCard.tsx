import {
  AppWindowMac, Ban, Bot, Check, ChevronLeft, ChevronRight, CircleX, ClipboardList, FilePen, FilePlus, FileSearch, FolderSearch, Globe, ListChecks,
  MessageCircleQuestionMark, Monitor, NotebookPen, Plug, Search, SquareTerminal, Wrench, type LucideIcon,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { isAgentBrowserTool } from '@shared/browser';
import type { ChatItem, ToolResultImage } from '@shared/chat';
import { isChromeTool } from '@shared/chrome';
import { computerToolName } from '@shared/computer';
import type { BackgroundTask } from '@shared/transcript/background';
import { cn } from '../../../lib/cn';
import { useBackgroundTasks } from '../../../state/backgroundStore';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { Spinner } from '../../ui/Spinner';
import { isTaskLive } from '@shared/agents/tasks';
import { useSessionChat } from './SessionContext';
import {
  AGENT_TOOLS, EDIT_TOOLS, TASK_TOOLS, parseMcpName, stripAnsi, structuredOf, toolErrorLine, toolMeta, toolTarget, toolVerb, type ToolItem,
} from './toolInfo';

/** Mid-tones of the tool card (A SrMh4: verb #A6A9AE, target #7E8288), derived from tokens so the light theme follows. */
export const TOOL_VERB_TONE = 'text-[color-mix(in_srgb,var(--mux-text-2)_75%,var(--mux-text))]';
export const TOOL_TARGET_TONE = 'text-[color-mix(in_srgb,var(--mux-text-2)_45%,var(--mux-text-3))]';
/**
 * Transcript card surface (tool summary, handoff summary). Dark: the tool-card fill a step above the canvas with a soft stroke.
 * Light: a white card with the regular border, so cards read as raised on the #FAFAF9 canvas (a grey fill would look recessed).
 */
export const TOOL_CARD_SURFACE = 'border-border-soft bg-tool-card light:border-border light:bg-surface';

const ICONS: Record<string, LucideIcon> = {
  Read: FileSearch, Grep: Search, Glob: FolderSearch, Edit: FilePen, MultiEdit: FilePen, Write: FilePlus, NotebookEdit: NotebookPen,
  Bash: SquareTerminal, WebFetch: Globe, WebSearch: Globe, Task: Bot, Agent: Bot, TodoWrite: ListChecks, TaskCreate: ListChecks,
  TaskUpdate: ListChecks, ExitPlanMode: ClipboardList, AskUserQuestion: MessageCircleQuestionMark,
};

export function toolIcon(name: string): LucideIcon {
  if (isChromeTool(name) || isAgentBrowserTool(name)) return AppWindowMac;
  // MuxCode's computer control (plan §6.2): "Computer · Preview · screenshot" rows and the card's tool line.
  if (computerToolName(name)) return Monitor;
  return ICONS[name] ?? (parseMcpName(name) ? Plug : Wrench);
}

export interface ToolSummaryCardProps {
  tools: ToolItem[];
  /** Subagent items by parent tool id (blocks.ts). */
  childrenOf?: Map<string, ChatItem[]>;
  className?: string;
}

/** Tool summary card (DESIGN §4): one row per call, 14 px status/tool icon, name, mono target, right-aligned meta. */
export function ToolSummaryCard({ tools, childrenOf, className }: ToolSummaryCardProps) {
  return (
    <div
      className={cn('flex flex-col gap-px rounded-input border px-2.5 py-[7px]', TOOL_CARD_SURFACE, className)}
      data-testid="tool-card"
    >
      {tools.map((t) => (
        <ToolRow key={t.id} tool={t} childrenOf={childrenOf} depth={0} />
      ))}
    </div>
  );
}

function StatusIcon({ tool, background }: { tool: ToolItem; background?: boolean }) {
  if (background) return <Spinner size={12} className="text-text-3" label="Running in background" />;
  if (tool.status === 'running') return <Spinner size={12} className="text-text-3" label="Running" />;
  if (tool.status === 'error') return <CircleX size={12} strokeWidth={2.2} aria-label="Failed" role="img" className="shrink-0 text-error" />;
  if (tool.status === 'denied') return <Ban size={12} strokeWidth={2.2} aria-label="Denied" role="img" className="shrink-0 text-warning" />;
  // A SrMh4: a finished change shows the success check; read-only calls keep their tool icon.
  if (EDIT_TOOLS.has(tool.name)) return <Check size={12} strokeWidth={2.4} aria-label="Done" role="img" className="shrink-0 text-success" />;
  const Icon = toolIcon(tool.name);
  return <Icon size={12} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />;
}

function ToolRow({ tool, childrenOf, depth }: { tool: ToolItem; childrenOf?: Map<string, ChatItem[]>; depth: number }) {
  const { cwd, conversationId } = useSessionChat();
  const bgTasks = useBackgroundTasks(conversationId);
  const nested = AGENT_TOOLS.has(tool.name) ? (childrenOf?.get(tool.toolUseId) ?? []) : [];
  const nestedTools = nested.filter((c): c is ToolItem => c.kind === 'tool_use');
  const detail = rowDetail(tool, nested);
  const images = tool.status === 'done' ? (tool.result?.images ?? []) : [];
  const expandable = nestedTools.length > 0 || !!detail || images.length > 0;
  // Subagents open while they run, so their progress is visible; everything else starts collapsed.
  const [expanded, setExpanded] = useState(AGENT_TOOLS.has(tool.name) && tool.status === 'running');
  const meta = toolMeta(tool, nestedTools.length);
  const target = toolTarget(tool, cwd);
  const errorLine = toolErrorLine(tool);
  // An Agent/Workflow tool that launched work in the background reads "Running in background" (not done) until the matching
  // background task settles (contract C). Link by toolUseId, or by task_id = agentId/taskId of the async_launched result. A call a
  // person's message moved there mid-run (send now, TF 5.4) reads "Moved to background" instead: it neither finished nor stopped.
  const moved = tool.result?.movedToBackground === true;
  const runningInBackground = moved ? isMovedTaskLive(tool, bgTasks) : isRunningInBackground(tool, bgTasks);

  const rowInner = (
    <>
      <StatusIcon tool={tool} background={runningInBackground} />
      <span className={cn('shrink-0 text-[11.5px] leading-none font-semibold', TOOL_VERB_TONE)}>{toolVerb(tool)}</span>
      <span className={cn('min-w-0 flex-1 truncate font-mono text-[11px] leading-none', TOOL_TARGET_TONE)} title={target}>
        {target}
      </span>
      {moved || runningInBackground ? (
        <span className="shrink-0 text-[10.5px] leading-none text-text-3" data-testid="tool-bg-running">
          {moved ? 'Moved to background' : 'Running in background'}
        </span>
      ) : (meta.text !== undefined || meta.additions !== undefined) && (
        <span className="shrink-0 font-mono text-[10.5px] leading-none text-text-4 tabular" data-testid="tool-meta">
          {meta.additions !== undefined ? (
            <span className="flex items-center gap-1.5">
              {(meta.additions > 0 || !meta.deletions) && <span className="text-success">+{meta.additions}</span>}
              {!!meta.deletions && <span className="text-error">−{meta.deletions}</span>}
            </span>
          ) : (
            <span className={cn(tool.status === 'error' && 'text-error', tool.status === 'denied' && 'text-warning')}>{meta.text}</span>
          )}
        </span>
      )}
      {/* Every row keeps the chevron's slot, so "212 lines" on an expandable Read lines up with "+14 −2" on an Edit that is not. */}
      {expandable ? (
        <ChevronRight
          size={11}
          aria-hidden
          className={cn('-mr-0.5 shrink-0 text-text-4 transition-transform duration-150', expanded ? 'rotate-90' : 'opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100')}
        />
      ) : (
        <span aria-hidden className="-mr-0.5 w-[11px] shrink-0" />
      )}
    </>
  );

  return (
    <div className="flex min-w-0 flex-col" data-tool={tool.name} data-status={tool.status} style={depth ? { paddingLeft: 20 } : undefined}>
      {expandable ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="group/row -mx-1.5 flex h-[22px] min-w-0 items-center gap-2 rounded-[5px] px-1.5 text-left transition-colors duration-150 hover:bg-surface-2"
        >
          {rowInner}
        </button>
      ) : (
        <div className="flex h-[22px] min-w-0 items-center gap-2">{rowInner}</div>
      )}
      {/* A failure in the error tone; a denial, or a computer action the screen changed under ("Not done: …"), in the warning tone. */}
      {errorLine && (
        <div
          className={cn('truncate pb-1 pl-5 text-[11.5px]', tool.status === 'error' ? 'text-error-text' : 'text-warning-text')}
          title={errorLine}
          data-testid="tool-error-line"
        >
          {errorLine}
        </div>
      )}
      {expanded && nestedTools.length > 0 && (
        <div className="flex flex-col gap-px border-l border-border-soft py-0.5 pl-0 ml-[5px]" data-testid="subagent-rows">
          {nestedTools.map((c) => (
            <ToolRow key={c.id} tool={c} childrenOf={childrenOf} depth={depth + 1} />
          ))}
        </div>
      )}
      {expanded && images.length > 0 && <ResultImages images={images} indent={20} />}
      {expanded && detail && <ResultPreview text={detail} indent={nestedTools.length > 0 ? 25 : 20} />}
    </div>
  );
}

/**
 * True when this tool call launched work in the background and the matching background task has not settled yet. A launch is an
 * Agent/Workflow tool_result with status `async_launched`/`remote_launched`; it links to a task by toolUseId, or by
 * task_id = the result's agentId (local_agent) / taskId (workflow, remote). Unknown-but-launched reads running until a task appears.
 */
function isRunningInBackground(tool: ToolItem, tasks: readonly BackgroundTask[]): boolean {
  const s = structuredOf(tool);
  const status = s && typeof s.status === 'string' ? s.status : undefined;
  if (status !== 'async_launched' && status !== 'remote_launched') return false;
  const agentId = s && typeof s.agentId === 'string' ? s.agentId : undefined;
  const taskId = s && typeof s.taskId === 'string' ? s.taskId : undefined;
  const linked = tasks.find(
    (t) => (!!t.toolUseId && t.toolUseId === tool.toolUseId) || (!!agentId && t.id === agentId) || (!!taskId && t.id === taskId),
  );
  return linked ? isTaskLive(linked.status) : true;
}

/**
 * A call moved to the background mid-run (ToolResultView.movedToBackground) whose task still runs: a Bash's `backgroundTaskId`, an
 * Agent's `agentId`, or the task started for the call. No task listed: not running (no spinner that never stops).
 */
function isMovedTaskLive(tool: ToolItem, tasks: readonly BackgroundTask[]): boolean {
  const s = structuredOf(tool);
  const ids = [s?.backgroundTaskId, s?.agentId].filter((v): v is string => typeof v === 'string' && v !== '');
  const linked = tasks.find((t) => ids.includes(t.id) || (!!t.toolUseId && t.toolUseId === tool.toolUseId));
  return linked ? isTaskLive(linked.status) : false;
}

/** Text behind an expandable row: a subagent's final reply, else the call's result (not for calls with their own card). */
function rowDetail(tool: ToolItem, nested: ChatItem[]): string {
  if (AGENT_TOOLS.has(tool.name)) {
    const reply = [...nested].reverse().find((c) => c.kind === 'assistant_text');
    return (reply?.kind === 'assistant_text' ? reply.text : tool.result?.text ?? '').trim();
  }
  if (EDIT_TOOLS.has(tool.name) || TASK_TOOLS.has(tool.name) || tool.name === 'Bash') return '';
  if (tool.status === 'error' || tool.status === 'denied') return '';
  const text = tool.result?.text ?? '';
  // The images show as thumbnails: their "[image]" placeholder lines are left out of the text.
  return (tool.result?.images?.length ? text.split('\n').filter((l) => l.trim() !== '[image]').join('\n') : text).trim();
}

/** Screenshots and other images a tool returned: thumbnails that open one at a time in a dialog. */
function ResultImages({ images, indent }: { images: readonly ToolResultImage[]; indent: number }) {
  const [open, setOpen] = useState<number>();
  const shown = open === undefined ? undefined : images[open];
  return (
    <div className="mt-0.5 mb-1.5 flex min-w-0 flex-wrap gap-2" style={{ paddingLeft: indent }} data-testid="tool-images">
      {images.map((img, i) => (
        <button
          key={`${img.src}\u0000${i}`}
          type="button"
          onClick={() => setOpen(i)}
          aria-label={images.length === 1 ? 'Open image' : `Open image ${i + 1} of ${images.length}`}
          className="overflow-hidden rounded-[7px] border border-border-soft bg-terminal transition-colors duration-150 hover:border-border-strong"
        >
          <img src={img.src} alt="" loading="lazy" draggable={false} className="block h-auto max-h-[160px] w-auto max-w-[280px] object-contain" />
        </button>
      ))}
      <Dialog
        open={!!shown}
        onOpenChange={(o) => !o && setOpen(undefined)}
        title={images.length === 1 ? 'Image' : `Image ${(open ?? 0) + 1} of ${images.length}`}
        showTitle
        width={720}
        placement="center"
        actions={images.length > 1 ? (
          <>
            <Button variant="secondary" size="sm" icon={ChevronLeft} disabled={!open} onClick={() => setOpen((n) => Math.max(0, (n ?? 0) - 1))}>Previous</Button>
            <Button variant="secondary" size="sm" disabled={open === images.length - 1} onClick={() => setOpen((n) => Math.min(images.length - 1, (n ?? 0) + 1))}>Next</Button>
          </>
        ) : undefined}
      >
        {shown && (
          <div className="flex max-h-[70vh] justify-center overflow-auto px-5 pb-3" data-testid="tool-image-dialog">
            <img src={shown.src} alt="" className="h-auto max-w-full rounded-[7px] border border-border-soft object-contain" />
          </div>
        )}
      </Dialog>
    </div>
  );
}

const PREVIEW_LINES = 12;
const PREVIEW_CHARS = 8_000;

function ResultPreview({ text, indent }: { text: string; indent: number }) {
  const [all, setAll] = useState(false);
  const clipped = useMemo(() => {
    const plain = stripAnsi(text.length > PREVIEW_CHARS * 2 ? text.slice(0, PREVIEW_CHARS * 2) : text);
    return plain.length > PREVIEW_CHARS ? `${plain.slice(0, PREVIEW_CHARS)}\n…` : plain;
  }, [text]);
  const lines = clipped.split('\n');
  const shown = all ? lines : lines.slice(0, PREVIEW_LINES);
  return (
    <div className="mt-0.5 mb-1.5 min-w-0" style={{ paddingLeft: indent }}>
      <pre className="selectable max-h-[420px] overflow-auto rounded-[7px] border border-border-soft bg-terminal px-2.5 py-1.5 font-mono text-[11px] leading-[17px] whitespace-pre-wrap break-words text-diff-context">
        {shown.join('\n')}
      </pre>
      {lines.length > PREVIEW_LINES && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-1 text-[11px] font-medium text-text-3 hover:text-text">
          {all ? 'Show less' : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  );
}
