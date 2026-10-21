// Transcript view (DESIGN §6.1): blocks from blocks.ts, windowed (the newest WINDOW blocks render; older ones load as the reader
// scrolls up, keeping the scroll position), stick-to-bottom while streaming, and a "Jump to latest" pill when scrolled away.
// History main has not sent yet (a long conversation opens with its newest page, sessionStore `earlier`) comes in with "Load earlier
// messages" once every loaded block is shown; the reader stays where they were.

import { ArrowDown, MessagesSquare } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChatItem } from '@shared/chat';
import type { AgentProvider } from '@shared/providers';
import { tasksFromItems } from '@shared/transcript/tasks';
import { cn } from '../../../lib/cn';
import { EmptyState } from '../../ui/Surfaces';
import { buildTranscript, type TranscriptBlock } from './blocks';
import { CompactDivider, ContinuationDivider } from './Dividers';
import { useSessionChat } from './SessionContext';
import { AssistantTurn, LimitCard, NoteBlock, PendingTurn, UserTurn, assistantSegment } from './TurnBlocks';

/** Blocks rendered at once; the window grows by this much each time the reader reaches the top. */
export const TRANSCRIPT_WINDOW = 60;
/** Distance from the bottom (px) that still counts as "at the bottom" for stick-to-bottom. */
const STICK_PX = 48;
/** Show "Jump to latest" once the reader is this far from the bottom. */
const JUMP_PX = 240;

export interface TranscriptProps {
  items: ChatItem[];
  /** The session is running a turn (typing indicator on the last assistant turn). */
  running?: boolean;
  className?: string;
  /** Rendered when there are no items. */
  empty?: ReactNode;
  /** Older history not loaded yet (EarlierHistory): its message count and task calls (the checklist includes them). */
  earlier?: { messages: number; taskItems: ChatItem[] };
  /** Loads the page before the first item; resolves true when items were added. Shown once every loaded block renders. */
  onLoadEarlier?: () => Promise<boolean>;
  loadingEarlier?: boolean;
}

export function Transcript({ items, running, className, empty, earlier, onLoadEarlier, loadingEarlier }: TranscriptProps) {
  // Which agent wrote each turn: read here and passed down, so a turn is memoised on the answer, not on the whole chat context.
  const { providerAt } = useSessionChat();
  const model = useMemo(() => buildTranscript(items), [items]);
  const seed = earlier?.taskItems;
  const tasks = useMemo(() => tasksFromItems(seed?.length ? [...seed, ...items] : items), [items, seed]);
  const { blocks, children } = model;
  const len = blocks.length;
  /** A "Load earlier messages" request: the scroll position and block count before it, and the first item it loads before. */
  const prepend = useRef<{ len: number; height: number; top: number; firstItemId: string | undefined } | null>(null);
  const prepended = !!prepend.current && items[0]?.id !== prepend.current.firstItemId;

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const [showJump, setShowJump] = useState(false);

  // Window start (index of the first rendered block). null until the first items arrive.
  const [start, setStart] = useState<number | null>(null);
  let first = start ?? Math.max(0, len - TRANSCRIPT_WINDOW);
  if (first > len) first = Math.max(0, len - TRANSCRIPT_WINDOW);   // items were reset to a shorter list
  // Older blocks arrived in front of the window (it started at 0): show up to a window of them.
  if (prepended) first = Math.max(0, len - prepend.current!.len - TRANSCRIPT_WINDOW);
  if (start === null && len > 0) setStart(first);
  else if (start !== null && start !== first) setStart(first);
  const visible = blocks.slice(first);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    atBottom.current = true;
    if (smooth && typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    else el.scrollTop = el.scrollHeight;
    setShowJump(false);
  }, []);

  const loadEarlier = useCallback(() => {
    const el = scrollRef.current;
    if (first <= 0) return;
    if (el) anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    setStart(Math.max(0, first - TRANSCRIPT_WINDOW));
  }, [first]);

  const loadEarlierHistory = async () => {
    if (!onLoadEarlier || loadingEarlier || prepend.current) return;
    const el = scrollRef.current;
    prepend.current = { len, height: el?.scrollHeight ?? 0, top: el?.scrollTop ?? 0, firstItemId: items[0]?.id };
    let added = false;
    try {
      added = await onLoadEarlier();
    } finally {
      // Nothing came back (or it failed): forget the request, nothing is waiting to be anchored.
      if (!added) prepend.current = null;
    }
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prepend.current && prepended) {
      // Older history was prepended: keep the reader on the same content.
      el.scrollTop = prepend.current.top + (el.scrollHeight - prepend.current.height);
      prepend.current = null;
      anchor.current = null;
      return;
    }
    if (anchor.current) {
      // Older blocks were prepended: keep the reader where they were.
      el.scrollTop = anchor.current.top + (el.scrollHeight - anchor.current.height);
      anchor.current = null;
      return;
    }
    if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
      // Streaming at the bottom: keep the DOM bounded by sliding the window forward.
      if (len - first > TRANSCRIPT_WINDOW * 2) setStart(len - TRANSCRIPT_WINDOW);
    }
  }, [items, first, len]);

  // Content that grows after render (highlighting, expanding cards) keeps the view pinned while at the bottom.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const el = scrollRef.current;
      if (el && atBottom.current && !anchor.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, []);

  // Reaching the top loads the previous window.
  useEffect(() => {
    const sentinel = topRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || first <= 0 || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && root.scrollHeight > root.clientHeight) loadEarlier();
    }, { root, rootMargin: '400px 0px 0px 0px' });
    io.observe(sentinel);
    return () => io.disconnect();
  }, [first, loadEarlier]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = distance < STICK_PX;
    const jump = distance > JUMP_PX;
    setShowJump((prev) => (prev === jump ? prev : jump));
  };

  const lastAssistant = findLastAssistant(blocks);

  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col', className)}>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto"
        data-testid="transcript-scroll"
        tabIndex={-1}
      >
        <div ref={contentRef} className="mx-auto flex min-h-full w-full max-w-[832px] flex-col justify-end gap-[22px] px-7 pt-5 pb-5">
          {len === 0 ? (
            (empty ?? <EmptyState icon={MessagesSquare} size="sm" title="No messages yet" className="my-auto">Ask Claude to change something to get started.</EmptyState>)
          ) : (
            <>
              <div ref={topRef} aria-hidden className="h-px shrink-0" />
              {first > 0 && (
                <button
                  type="button"
                  onClick={loadEarlier}
                  className="mx-auto -mt-3 inline-flex h-7 items-center rounded-full border border-border bg-surface px-3 text-[11.5px] font-medium text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
                >
                  Show {Math.min(first, TRANSCRIPT_WINDOW)} earlier {first === 1 ? 'message' : 'messages'}
                </button>
              )}
              {first === 0 && earlier && onLoadEarlier && (
                <button
                  type="button"
                  onClick={() => void loadEarlierHistory()}
                  disabled={loadingEarlier}
                  aria-busy={loadingEarlier || undefined}
                  data-testid="load-earlier"
                  className="mx-auto -mt-3 inline-flex h-7 items-center rounded-full border border-border bg-surface px-3 text-[11.5px] font-medium text-text-3 transition-colors hover:bg-surface-2 hover:text-text disabled:cursor-default disabled:opacity-70"
                >
                  {loadingEarlier
                    ? 'Loading earlier messages…'
                    : earlier.messages > 0
                      ? `Load ${earlier.messages} earlier ${earlier.messages === 1 ? 'message' : 'messages'}`
                      : 'Load earlier activity'}
                </button>
              )}
              {visible.map((b) => (
                <Block key={b.key} block={b} childrenOf={children} tasks={tasks} active={!!running && b === lastAssistant && b === blocks.at(-1)}
                  provider={b.kind === 'assistant' ? providerAt?.(assistantSegment(b)) : undefined} />
              ))}
              {running && blocks.at(-1)?.kind !== 'assistant' && <PendingTurn provider={providerAt?.()} />}
            </>
          )}
        </div>
      </div>
      {showJump && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-3 left-1/2 z-10 inline-flex h-7 -translate-x-1/2 animate-pop-in items-center gap-1.5 rounded-full border border-border-strong bg-elevated px-3 text-[12px] font-medium text-text-2 shadow-popover transition-colors hover:text-text"
        >
          <ArrowDown size={12} aria-hidden />
          Jump to latest
        </button>
      )}
    </div>
  );
}

function findLastAssistant(blocks: TranscriptBlock[]): TranscriptBlock | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.kind === 'assistant') return blocks[i];
  return undefined;
}

function Block({ block, childrenOf, tasks, active, provider }: {
  block: TranscriptBlock; childrenOf: Map<string, ChatItem[]>; tasks: ReturnType<typeof tasksFromItems>; active: boolean; provider?: AgentProvider;
}) {
  switch (block.kind) {
    case 'user':
      return <UserTurn item={block.item} />;
    case 'assistant':
      return <AssistantTurn block={block} childrenOf={childrenOf} tasks={tasks} active={active} provider={provider} />;
    case 'switch':
      return <ContinuationDivider item={block.item} />;
    case 'compact':
      return <CompactDivider item={block.item} />;
    case 'limit':
      return <LimitCard item={block.item} cliText={block.cliText} />;
    case 'note':
      return <NoteBlock item={block.item} />;
  }
}
