// Sidebar session row (DESIGN §0 R1, §4 Session row): status mark, 13 px title (text when selected, text-2 otherwise, ellipsis),
// account monogram badge that swaps to the relative time on hover. Selected: surface-3, radius 8. Double-click / F2 renames inline
// (Enter saves, Esc cancels); right-click / Shift+F10 opens the row menu.

import { Bot } from 'lucide-react';
import { forwardRef, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Account, SessionSummary } from '@shared/models';
import { cn } from '../../lib/cn';
import { timeAgo } from '../../lib/format';
import { AccountMonogram } from '../ui/Account';
import { PermissionModeBadge, permissionModeBadge } from '../session/PermissionModeBadge';
import { SessionStatusMark } from './SessionStatusMark';
import { SESSION_MARK_LABEL, sessionMark } from './sidebarModel';
import { pointBelow, type MenuPoint } from './PointerMenu';

export interface SessionRowProps {
  summary: SessionSummary;
  account?: Account;
  selected: boolean;
  renaming: boolean;
  now: number;
  onOpen(): void;
  onStartRename(): void;
  /** Called with the trimmed title, or undefined when cancelled. */
  onFinishRename(title: string | undefined): void;
  onMenu(point: MenuPoint): void;
}

export const SessionRow = forwardRef<HTMLButtonElement, SessionRowProps>(function SessionRow(
  { summary, account, selected, renaming, now, onOpen, onStartRename, onFinishRename, onMenu },
  ref,
) {
  const { conversation } = summary;
  const title = conversation.title || 'New session';
  const mark = sessionMark(summary);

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

  const ago = timeAgo(conversation.updatedAt, now);
  const agents = summary.backgroundTasks?.running ?? 0;
  const mode = summary.live?.permissionMode ?? conversation.permissionMode;
  const modeBadge = permissionModeBadge(mode);
  const label = [
    title,
    SESSION_MARK_LABEL[mark],
    modeBadge ? `${modeBadge.label} mode` : '',
    agents > 0 ? `${agents} background ${agents === 1 ? 'agent' : 'agents'} running` : '',
    account?.alias,
    timeAgo(conversation.updatedAt, now, 'long'),
  ].filter(Boolean).join(', ');

  return (
    <button
      ref={ref}
      type="button"
      data-session-row={conversation.id}
      data-sidebar-item="session"
      aria-current={selected ? 'page' : undefined}
      aria-label={label}
      onClick={onOpen}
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
        'group/row flex h-[30px] w-full min-w-0 items-center gap-2 rounded-control px-[7px] text-left text-[13px] leading-none transition-colors duration-150 ease-out',
        selected ? 'bg-chrome-selected font-semibold text-text' : 'font-medium text-text-2 hover:bg-chrome-hover hover:text-text',
      )}
    >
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
