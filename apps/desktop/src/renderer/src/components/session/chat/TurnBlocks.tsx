import { ArrowUp, ChevronRight, CircleAlert, FileCode, Hourglass, ImageIcon, Info, RotateCcw, ScrollText, TriangleAlert } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { attachmentLabel } from '@shared/attachments';
import type { ChatItem } from '@shared/chat';
import type { TaskItem } from '@shared/models';
import type { AgentProvider } from '@shared/providers';
import { cn } from '../../../lib/cn';
import { formatClock, formatResetTime } from '../../../lib/format';
import { useAccount } from '../../../state/accountsStore';
import { useSummary } from '../../../state/projectsStore';
import { Markdown } from '../../ui/Markdown';
import { ProviderMark } from '../../ui/Surfaces';
import type { TranscriptBlock, TurnPart } from './blocks';
import { parsePrompt } from './mentions';
import { useNow, useSessionChat } from './SessionContext';
import { TaskChecklist } from './TaskChecklist';
import { BashOutputCard, ToolDiffCard } from './ToolBlocks';
import { TOOL_CARD_SURFACE, ToolSummaryCard } from './ToolCard';

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;

/** 24 px gutter + body, gap 12 (A SrMh4 message rows). */
function TurnRow({ gutter, children, className, label }: { gutter: ReactNode; children: ReactNode; className?: string; label?: string }) {
  return (
    <div className={cn('flex min-w-0 gap-3', className)} aria-label={label}>
      <div className="w-6 shrink-0">{gutter}</div>
      <div className="flex min-w-0 flex-1 flex-col pt-0.5">{children}</div>
    </div>
  );
}

export function UserMonogram({ initial }: { initial: string }) {
  return (
    <span
      aria-hidden
      className="flex size-6 items-center justify-center rounded-[7px] bg-surface-3 text-[11px] leading-none font-semibold text-[color-mix(in_srgb,var(--mux-text-2)_75%,var(--mux-text))]"
    >
      {initial}
    </span>
  );
}

// ---- user ---------------------------------------------------------------------------------------------------------

export function FileChip({ path, icon: Icon = FileCode, label }: { path: string; icon?: typeof FileCode; label?: string }) {
  return (
    <span
      className="inline-flex h-[22px] max-w-[260px] min-w-0 items-center gap-[5px] rounded-chip border border-border bg-surface-2 px-[7px] font-mono text-[10.5px] leading-none text-[color-mix(in_srgb,var(--mux-text-2)_75%,var(--mux-text))]"
      title={path}
    >
      <Icon size={11} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />
      <span className="truncate">{label ?? attachmentLabel(path)}</span>
    </span>
  );
}

export const UserTurn = memo(function UserTurn({ item }: { item: Of<'user'> }) {
  const { userInitial } = useSessionChat();
  const parsed = useMemo(() => parsePrompt(item.text), [item.text]);
  if (item.synthetic) {
    return (
      <div className="flex items-center gap-2 pl-9 text-[12px] text-text-3" data-testid="synthetic-prompt">
        <RotateCcw size={12} aria-hidden />
        <span className="truncate">{item.text}</span>
      </div>
    );
  }
  if (item.handoffSummary) return <HandoffSummaryCard item={item} />;
  const images = item.imageCount ?? 0;
  return (
    <TurnRow gutter={<UserMonogram initial={userInitial} />} label="You">
      {parsed.text && <div className="type-transcript selectable leading-[1.6] break-words whitespace-pre-wrap">{parsed.text}</div>}
      {(parsed.mentions.length > 0 || images > 0) && (
        <div className={cn('flex flex-wrap items-center gap-1.5', parsed.text && 'mt-2')} data-testid="message-attachments">
          {parsed.mentions.map((m) => (
            <FileChip key={m} path={m} />
          ))}
          {images > 0 && <FileChip path="" icon={ImageIcon} label={images === 1 ? '1 image' : `${images} images`} />}
        </div>
      )}
    </TurnRow>
  );
});

/** First user message of a `summary` segment (ARCHITECTURE §3): collapsed "Handoff summary" card. */
function HandoffSummaryCard({ item }: { item: Of<'user'> }) {
  const { userInitial } = useSessionChat();
  const [open, setOpen] = useState(false);
  const words = item.text.split(/\s+/).filter(Boolean).length;
  return (
    <TurnRow gutter={<UserMonogram initial={userInitial} />}>
      <div className={cn('overflow-hidden rounded-input border', TOOL_CARD_SURFACE)} data-testid="handoff-summary">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex h-9 w-full min-w-0 items-center gap-2 px-2.5 text-left transition-colors hover:bg-surface-2"
        >
          <ScrollText size={13} aria-hidden className="shrink-0 text-text-3" />
          <span className="text-[12.5px] font-semibold text-text">Handoff summary</span>
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-text-3">Context carried over from the previous account · {words} words</span>
          <ChevronRight size={12} aria-hidden className={cn('shrink-0 text-text-3 transition-transform duration-150', open && 'rotate-90')} />
        </button>
        {open && (
          <div className="selectable border-t border-border-soft px-3 py-2.5 text-[12.5px] leading-relaxed whitespace-pre-wrap text-text-2">{item.text}</div>
        )}
      </div>
    </TurnRow>
  );
}

// ---- assistant ----------------------------------------------------------------------------------------------------

export interface AssistantTurnProps {
  block: Extract<TranscriptBlock, { kind: 'assistant' }>;
  childrenOf: Map<string, ChatItem[]>;
  tasks: TaskItem[];
  /** The session is working on this turn (typing indicator while no part streams). */
  active: boolean;
  /** The agent that wrote the turn (its segment's, SessionChatContext.providerAt): the mark and the label. Default Claude. */
  provider?: AgentProvider;
}

/** The agent's name in a turn's label and its typing indicator. */
const AGENT_NAME: Record<AgentProvider, string> = { claude: 'Claude', grok: 'Grok', copilot: 'Copilot', codex: 'Codex' };

/** The segment a turn's items belong to (its first part's, else its result's): which agent wrote it (SessionChatContext.providerAt). */
export function assistantSegment(block: AssistantTurnProps['block']): number | undefined {
  const p = block.parts[0];
  if (!p) return block.result?.segmentIndex;
  return p.kind === 'tools' ? p.tools[0]?.segmentIndex : 'item' in p ? p.item.segmentIndex : p.tool.segmentIndex;
}

export const AssistantTurn = memo(function AssistantTurn({ block, childrenOf, tasks, active, provider = 'claude' }: AssistantTurnProps) {
  const streaming = block.parts.some((p) => (p.kind === 'text' || p.kind === 'thinking') && p.item.streaming);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="assistant-turn" data-provider={provider === 'claude' ? undefined : provider}>
      <TurnRow gutter={<ProviderMark provider={provider} size={24} />} label={AGENT_NAME[provider]}>
        <div className="flex min-w-0 flex-col gap-3">
          {block.parts.map((p) => (
            <Part key={p.key} part={p} childrenOf={childrenOf} tasks={tasks} />
          ))}
          {active && !streaming && <TypingDots provider={provider} />}
        </div>
      </TurnRow>
      {block.result && <TurnFooter item={block.result} />}
    </div>
  );
}, sameTurn);

/** Streaming re-renders only the turns whose items changed (blocks are rebuilt on every update, their items are not). */
function sameTurn(a: AssistantTurnProps, b: AssistantTurnProps): boolean {
  if (a.active !== b.active || a.provider !== b.provider || a.block.result !== b.block.result || a.block.parts.length !== b.block.parts.length) return false;
  let agents = false;
  for (let i = 0; i < a.block.parts.length; i++) {
    const p = a.block.parts[i]!;
    const q = b.block.parts[i]!;
    if (p.kind !== q.kind || p.key !== q.key) return false;
    if (p.kind === 'tools' && q.kind === 'tools') {
      if (p.tools.length !== q.tools.length || p.tools.some((t, j) => t !== q.tools[j])) return false;
      if (p.tools.some((t) => t.name === 'Task' || t.name === 'Agent')) agents = true;
    } else if (p.kind === 'tasks' && q.kind === 'tasks') {
      if (p.tool !== q.tool || a.tasks !== b.tasks) return false;
    } else if ('item' in p && 'item' in q) {
      if (p.item !== q.item) return false;
    } else if ('tool' in p && 'tool' in q && p.tool !== q.tool) {
      return false;
    }
  }
  if (agents) {
    for (const p of b.block.parts) {
      if (p.kind !== 'tools') continue;
      for (const t of p.tools) if (a.childrenOf.get(t.toolUseId) !== b.childrenOf.get(t.toolUseId)) return false;
    }
  }
  return true;
}

/** The session is working but its agent (`provider`, default Claude) has not answered yet (right after a send). */
export function PendingTurn({ provider = 'claude' }: { provider?: AgentProvider }) {
  return (
    <TurnRow gutter={<ProviderMark provider={provider} size={24} />} label={AGENT_NAME[provider]}>
      <TypingDots provider={provider} />
    </TurnRow>
  );
}

function Part({ part, childrenOf, tasks }: { part: TurnPart; childrenOf: Map<string, ChatItem[]>; tasks: TaskItem[] }) {
  switch (part.kind) {
    case 'text':
      return <AssistantText item={part.item} />;
    case 'thinking':
      return <ThinkingRow item={part.item} />;
    case 'tools':
      return <ToolSummaryCard tools={part.tools} childrenOf={childrenOf} />;
    case 'diff':
      return <ToolDiffCard tool={part.tool} />;
    case 'bash':
      return <BashOutputCard tool={part.tool} />;
    case 'tasks':
      return tasks.length > 0 ? <TaskChecklist tasks={tasks} /> : null;
    case 'note':
      return <NoteLine item={part.item} />;
  }
}

/**
 * Minimum time between markdown renders of a streaming block, by its length: a short reply updates every frame, a 40 KB one about
 * five times a second (re-rendering it costs tens of ms; a delta arrives every few ms). The committed block renders at once.
 */
export function streamingInterval(chars: number): number {
  return Math.min(200, Math.max(16, Math.round(chars / 200)));
}

/** `text` while streaming, updated at most every `streamingInterval(text.length)` ms (always the latest text when it settles). */
export function useStreamingText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text);
  const lastAt = useRef(0);
  useEffect(() => {
    if (!streaming) return;
    const wait = lastAt.current + streamingInterval(text.length) - Date.now();
    if (wait <= 0) {
      lastAt.current = Date.now();
      setShown(text);
      return;
    }
    const t = setTimeout(() => {
      lastAt.current = Date.now();
      setShown(text);
    }, wait);
    return () => clearTimeout(t);
  }, [text, streaming]);
  return streaming ? shown : text;
}

function AssistantText({ item }: { item: Of<'assistant_text'> }) {
  const streaming = !!item.streaming;
  const text = useStreamingText(item.text, streaming);
  // Code blocks highlight once the block is committed (no shiki job per delta).
  return <Markdown className="leading-[1.6]" plainCode={streaming}>{text}</Markdown>;
}

function ThinkingRow({ item }: { item: Of<'thinking'> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col" data-testid="thinking">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="-mx-1 flex h-6 w-fit items-center gap-1 rounded-[5px] px-1 text-[12.5px] text-text-3 transition-colors hover:bg-surface-2 hover:text-text-2"
      >
        <ChevronRight size={12} aria-hidden className={cn('transition-transform duration-150', open && 'rotate-90')} />
        <span className={cn(item.streaming && 'animate-shimmer')}>Thinking…</span>
      </button>
      {open && (
        <div className="selectable mt-1 ml-1.5 border-l border-border pl-3 text-[12.5px] leading-relaxed whitespace-pre-wrap text-text-3">{item.text}</div>
      )}
    </div>
  );
}

function TypingDots({ provider }: { provider: AgentProvider }) {
  return (
    <span className="flex h-5 items-center gap-1" role="status" aria-label={`${AGENT_NAME[provider]} is working`}>
      {[0, 1, 2].map((i) => (
        <span key={i} aria-hidden className="size-1 animate-shimmer rounded-full bg-text-3" style={{ animationDelay: `${i * 180}ms` }} />
      ))}
    </span>
  );
}

function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

/** Subtle turn meta under an assistant turn: "41s · 3:12 PM", or the error state. */
function TurnFooter({ item }: { item: Of<'turn_result'> }) {
  return (
    <div className={cn('pl-9 text-[11px] leading-4', item.isError ? 'text-error-text' : 'text-text-4')} data-testid="turn-footer">
      {item.isError ? 'Stopped with an error' : item.durationMs !== undefined ? formatElapsed(item.durationMs) : 'Done'}
      <span> · {formatClock(item.ts)}</span>
    </div>
  );
}

// ---- notes, limits --------------------------------------------------------------------------------------------------

const NOTE_ICON = { info: Info, warn: TriangleAlert, error: CircleAlert } as const;
const NOTE_TONE = { info: 'text-text-3', warn: 'text-warning-text', error: 'text-error-text' } as const;

function NoteLine({ item }: { item: Of<'system_note'> }) {
  const Icon = NOTE_ICON[item.level];
  return (
    <div className={cn('flex min-w-0 items-start gap-2 text-[12px] leading-[18px]', NOTE_TONE[item.level])} data-testid="system-note" data-level={item.level}>
      <Icon size={13} aria-hidden className="mt-[2.5px] shrink-0" />
      {item.markdown ? (
        // A local command's output (/context, /usage): its headings, lists and tables read as such, in the note's muted tone.
        <Markdown className="selectable min-w-0 flex-1 text-[12px] leading-[18px] text-text-2">{item.text}</Markdown>
      ) : (
        <span className="selectable min-w-0 break-words whitespace-pre-wrap">{item.text}</span>
      )}
    </div>
  );
}

/** A system note outside an assistant turn, aligned with the message bodies. */
export function NoteBlock({ item }: { item: Of<'system_note'> }) {
  return (
    <div className="pl-9">
      <NoteLine item={item} />
    </div>
  );
}

const LIMIT_LABEL: Record<string, string> = {
  five_hour: 'session limit', seven_day: 'weekly limit', seven_day_opus: 'Opus limit', seven_day_sonnet: 'Sonnet limit',
};

/** Compact inline card for a limit item; the actions live in the availability banner (DESIGN §6.1). */
/** `cliText`: the CLI's own limit message this card replaced in the transcript (shown as the tooltip). */
export function LimitCard({ item, cliText }: { item: Of<'limit'>; cliText?: string }) {
  const account = useAccount(item.block.accountId);
  const { conversationId, focusBanner } = useSessionChat();
  const now = useNow();
  const label = LIMIT_LABEL[item.block.kind] ?? (item.block.kind.startsWith('model:') ? `${item.block.kind.slice(6)} limit` : 'usage limit');
  const resetsAt = item.block.resetsAt;
  const passed = resetsAt !== null && resetsAt <= now;
  // After the session continued on another account there is no banner for this limit: no dead "Options in the banner" button.
  const summary = useSummary(conversationId);
  const currentAccountId = summary?.live?.accountId ?? summary?.accountId;
  const movedOn = currentAccountId !== undefined && currentAccountId !== item.block.accountId;
  return (
    <div className="pl-9" data-testid="limit-card">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-input border border-warning-border bg-warning-soft px-2.5 py-2 text-[12.5px]" title={cliText}>
        <Hourglass size={13} aria-hidden className="shrink-0 text-warning" />
        <span className="min-w-0 text-text">
          <span className="font-mono text-[12px] font-medium">{account?.alias ?? 'This account'}</span> reached its {label}
        </span>
        {resetsAt !== null && (
          <span className="text-text-3">· {passed ? 'reset' : 'resets'} {formatResetTime(resetsAt, now)}</span>
        )}
        <span className="flex-1" />
        {!passed && !movedOn && (
          <button
            type="button"
            onClick={() => focusBanner()}
            className="inline-flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-[11.5px] font-medium text-text-2 transition-colors hover:bg-surface-3 hover:text-text"
          >
            <ArrowUp size={11} aria-hidden />
            Options in the banner
          </button>
        )}
      </div>
    </div>
  );
}
