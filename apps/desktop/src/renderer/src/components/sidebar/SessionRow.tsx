// Sidebar session row (DESIGN §0 R1, §4 Session row): status mark, 13 px title (text when selected, text-2 otherwise, ellipsis),
// account monogram badge that swaps to the relative time on hover. Selected: surface-3, radius 8. Double-click / F2 renames inline
// (Enter saves, Esc cancels); right-click / Shift+F10 opens the row menu.
//
// Session windows (DESIGN §6.20, direction B): ⌘-click opens the session in a window of its own (Finder's and Safari's "in a new
// window"), and so does dragging the row out of the window or onto the drop zone (lib/tearOff.ts; the row dims while it is dragged). A session out in its own window keeps its row and its status mark, and gains a second line: the "In its own window" badge
// and its status in words ("Awaiting you"). A click on it shows its card in this window (the owner's decision), and so does a ⌘-click:
// the card's [Show window], the row's menu and the Window and Dock menus are the ways to raise it. A session that has just come back
// from its window says so for a moment: "↩ Back from its window", and the row fills once with primary at 40 % (not under reduced motion).
// A session of a project that is out in a window of its own (DESIGN §6.21), seen from the main window, keeps its plain row (its group's
// header says where the project is); a click shows the project's card for it, and it is neither torn off nor opened with ⌘-click here.

import { Bot, CornerDownLeft } from 'lucide-react';
import { forwardRef, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { Account, SessionSummary } from '@shared/models';
import { cn } from '../../lib/cn';
import { timeAgo } from '../../lib/format';
import { startSessionDrag } from '../../lib/tearOff';
import { useUiStore } from '../../state/uiStore';
import { useWindowsStore } from '../../state/windowsStore';
import { AccountMonogram } from '../ui/Account';
import { PermissionModeBadge, permissionModeBadge } from '../session/PermissionModeBadge';
import { providerOfSession } from '../../lib/provider';
import { effectiveModeFor } from '@shared/providers';
import { OwnWindowBadge } from '../windows/OwnWindowBadge';
import { SessionStatusMark } from './SessionStatusMark';
import { SESSION_MARK_LABEL, sessionMark } from './sidebarModel';
import { pointBelow, type MenuPoint } from './PointerMenu';

/** How long a row says it is back from its window (its pulse runs once within it). */
export const RETURN_PULSE_MS = 2400;

export interface SessionRowProps {
  summary: SessionSummary;
  account?: Account;
  selected: boolean;
  renaming: boolean;
  now: number;
  /** The session is out in a window of its own (DESIGN §6.20). */
  popped?: boolean;
  /** Its project is out in a window of its own and this window does not hold it (DESIGN §6.21): nothing to tear off or ⌘-click here. */
  elsewhere?: boolean;
  onOpen(): void;
  /** ⌘-click on a session this window holds: open it in a window of its own. Without it a ⌘-click is a click. */
  onOpenInNewWindow?(): void;
  /**
   * The row can be dragged out to open its session in a window of its own (DESIGN §6.20 tear-off, lib/tearOff.ts). Never a session
   * already out: there is nothing to tear off.
   */
  tearOff?: boolean;
  onStartRename(): void;
  /** Called with the trimmed title, or undefined when cancelled. */
  onFinishRename(title: string | undefined): void;
  onMenu(point: MenuPoint): void;
}

/** ⌘-click (Finder's and Safari's "open in a new window"): the primary button with ⌘ and no other modifier. */
export function isNewWindowClick(e: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'button'>): boolean {
  return e.button === 0 && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
}

/**
 * True for RETURN_PULSE_MS after the session came back from a window of its own: it was listed as out, and no longer is. Only a change
 * seen while the row is mounted counts, so nothing is "back" at boot or when a collapsed group opens.
 */
export function useBackFromWindow(conversationId: string): boolean {
  const popped = useWindowsStore((s) => s.popped.includes(conversationId));
  const was = useRef(popped);
  const [back, setBack] = useState(false);
  useEffect(() => {
    const cameBack = was.current && !popped;
    was.current = popped;
    if (popped) setBack(false);
    if (!cameBack) return;
    setBack(true);
    const t = setTimeout(() => setBack(false), RETURN_PULSE_MS);
    return () => clearTimeout(t);
  }, [popped]);
  return back;
}

export const SessionRow = forwardRef<HTMLButtonElement, SessionRowProps>(function SessionRow(
  { summary, account, selected, renaming, now, popped = false, elsewhere = false, onOpen, onOpenInNewWindow, tearOff = false, onStartRename, onFinishRename, onMenu },
  ref,
) {
  const { conversation } = summary;
  const title = conversation.title || 'New session';
  const mark = sessionMark(summary);
  const back = useBackFromWindow(conversation.id) && !popped;
  const dragging = useUiStore((s) => s.sessionDrag?.conversationId === conversation.id);
  const draggable = tearOff && !popped && !elsewhere;

  if (renaming) return <RenameInput initial={title} selected={selected} summary={summary} onDone={onFinishRename} />;

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'F2') {
      e.preventDefault();
      onStartRename();
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      onMenu(pointBelow(e.currentTarget));
    }
  };

  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (!popped && !elsewhere && onOpenInNewWindow && isNewWindowClick(e)) {
      e.preventDefault();
      onOpenInNewWindow();
      return;
    }
    onOpen();
  };

  const ago = timeAgo(conversation.updatedAt, now);
  const agents = summary.backgroundTasks?.running ?? 0;
  // The mode the session runs: a Grok session never shows a Plan it cannot be in (effectiveModeFor, ARCHITECTURE §2e).
  const mode = effectiveModeFor(providerOfSession(summary.live, conversation, account), summary.live?.permissionMode ?? conversation.permissionMode);
  const modeBadge = permissionModeBadge(mode);
  const label = [
    title,
    popped ? 'In its own window' : back ? 'Back from its window' : '',
    SESSION_MARK_LABEL[mark],
    modeBadge ? `${modeBadge.label} mode` : '',
    agents > 0 ? `${agents} background ${agents === 1 ? 'agent' : 'agents'} running` : '',
    account?.alias,
    timeAgo(conversation.updatedAt, now, 'long'),
  ].filter(Boolean).join(', ');

  const line = (
    <>
      <SessionStatusMark kind={mark} />
      <span className="min-w-0 flex-1 truncate py-1" title={title} data-session-title>
        {title}
      </span>
      {modeBadge && <PermissionModeBadge mode={mode} pending={summary.live?.permissionModePending} iconOnly />}
      {agents > 0 && (
        <span
          aria-hidden
          className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-medium text-text-3 tabular"
          title={`${agents} background ${agents === 1 ? 'agent' : 'agents'} running`}
          data-testid="session-row-agents"
        >
          <Bot size={11} strokeWidth={2} />
          {agents}
        </span>
      )}
      {account && (
        <AccountMonogram
          account={account}
          size={17}
          decorative
          className="group-hover/row:hidden group-focus-visible/row:hidden"
        />
      )}
      <span
        aria-hidden
        className={cn(
          'shrink-0 text-[11px] font-normal whitespace-nowrap text-text-3 tabular',
          account ? 'hidden group-hover/row:inline group-focus-visible/row:inline' : 'inline',
        )}
      >
        {ago}
      </span>
    </>
  );

  const twoLines = popped || back;
  return (
    <button
      ref={ref}
      type="button"
      data-session-row={conversation.id}
      data-sidebar-item="session"
      data-popped={popped || undefined}
      data-back={back || undefined}
      aria-current={selected ? 'page' : undefined}
      aria-label={label}
      draggable={draggable || undefined}
      onDragStart={draggable ? (e) => startSessionDrag(e.nativeEvent, conversation.id, e.currentTarget) : undefined}
      onClick={onClick}
      onDoubleClick={(e) => {
        e.preventDefault();
        onStartRename();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={onKeyDown}
      className={cn(
        'group/row flex w-full min-w-0 rounded-control px-[7px] text-left text-[13px] leading-none transition-colors duration-150 ease-out',
        twoLines ? 'flex-col items-stretch gap-[3px] py-[5px]' : 'h-[30px] items-center gap-2',
        selected ? 'bg-chrome-selected font-semibold text-text' : 'font-medium text-text-2 hover:bg-chrome-hover hover:text-text',
        back && 'mux-return-pulse',
        dragging && 'opacity-55',
      )}
    >
      {twoLines ? (
        <>
          <span className="flex h-5 min-w-0 items-center gap-2">{line}</span>
          {/* Under the title (13 px mark + 8 px gap): where the session is. */}
          <span aria-hidden className="flex h-[18px] min-w-0 items-center gap-1.5 pl-[21px]" data-testid="session-row-where">
            {popped ? (
              <>
                <OwnWindowBadge />
                <span className="min-w-0 truncate text-[11.5px] font-normal text-text-3">{SESSION_MARK_LABEL[mark]}</span>
              </>
            ) : (
              <span className="flex min-w-0 items-center gap-1 text-[11.5px] font-normal text-text-2">
                <CornerDownLeft size={11} strokeWidth={2.2} className="shrink-0" />
                <span className="truncate">Back from its window</span>
              </span>
            )}
          </span>
        </>
      ) : (
        line
      )}
    </button>
  );
});

function RenameInput({ initial, selected, summary, onDone }: { initial: string; selected: boolean; summary: SessionSummary; onDone(title: string | undefined): void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (title: string | undefined) => {
    if (done.current) return;
    done.current = true;
    onDone(title);
  };
  return (
    <div
      className={cn(
        'flex h-[30px] w-full min-w-0 items-center gap-2 rounded-control px-[7px]',
        selected ? 'bg-chrome-selected' : 'bg-chrome-hover',
      )}
    >
      <SessionStatusMark summary={summary} />
      <input
        ref={ref}
        value={value}
        aria-label="Session title"
        maxLength={200}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            finish(value.trim().replace(/\s+/g, ' '));
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(undefined);
          }
        }}
        onBlur={() => finish(value.trim().replace(/\s+/g, ' '))}
        className="selectable h-[22px] min-w-0 flex-1 rounded-[5px] border border-primary bg-bg px-1.5 text-[13px] text-text outline-none"
      />
    </div>
  );
}
