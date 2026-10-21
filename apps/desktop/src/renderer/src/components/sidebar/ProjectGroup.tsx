// One project group in the sidebar (DESIGN §0 R1): collapsible header (project name 12.5/500 text-3) with hover actions
// + (new session here), filter, sort menu (recent / status / account) and … (project menu); its session rows; "Show N more".
// Project windows (DESIGN §6.21): in the main window the header can be dragged out of the window to give the project a window of its own
// (lib/tearOff.ts startProjectDrag), and a project that is out keeps its group, collapsible, with its rows, while its header says "In its
// own window" and its + becomes Show window (its new sessions are made there).

import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import { AppWindow, ArrowUpDown, Check, ChevronDown, Ellipsis, Plus, Search, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { Account, SessionSummary } from '@shared/models';
import { cn } from '../../lib/cn';
import { startProjectDrag } from '../../lib/tearOff';
import { useUiStore } from '../../state/uiStore';
import { OwnWindowBadge } from '../windows/OwnWindowBadge';
import { IconButton } from '../ui/IconButton';
import { Tooltip } from '../ui/Tooltip';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { pointBelow, type MenuPoint } from './PointerMenu';
import { SessionRow } from './SessionRow';
import { SESSION_SORTS, SESSIONS_PER_GROUP, visibleSessions, type SessionSort, type SidebarGroup } from './sidebarModel';

export interface ProjectGroupProps {
  group: SidebarGroup;
  accounts: Account[];
  collapsed: boolean;
  searching: boolean;
  expanded: boolean;
  sort: SessionSort;
  filter: string | undefined;
  selectedId?: string;
  renamingId?: string;
  /** Sessions out in windows of their own (DESIGN §6.20): their rows say so. */
  popped?: readonly string[];
  now: number;
  onToggleCollapsed(): void;
  onToggleExpanded(): void;
  onSortChange(sort: SessionSort): void;
  onFilterChange(filter: string | undefined): void;
  onNewSession(): void;
  onProjectMenu(point: MenuPoint): void;
  onOpenSession(s: SessionSummary): void;
  /** ⌘-click on a row: the session in a window of its own. */
  onOpenInNewWindow?(s: SessionSummary): void;
  /** Rows can be dragged out into windows of their own (DESIGN §6.20 tear-off). */
  tearOff?: boolean;
  /** The header can be dragged out to give the whole project a window of its own (DESIGN §6.21; the main window only). */
  tearOffProject?: boolean;
  /** The project is out in a window of its own, and this (the main) window does not hold it (DESIGN §6.21). */
  out?: boolean;
  /** An out project's Show window (its header's action in place of +). */
  onShowWindow?(): void;
  onStartRename(s: SessionSummary): void;
  onFinishRename(s: SessionSummary, title: string | undefined): void;
  onSessionMenu(s: SessionSummary, point: MenuPoint): void;
}

export function ProjectGroup({
  group, accounts, collapsed, searching, expanded, sort, filter, selectedId, renamingId, popped, now,
  onToggleCollapsed, onToggleExpanded, onSortChange, onFilterChange, onNewSession, onProjectMenu, onOpenSession, onOpenInNewWindow,
  tearOff, tearOffProject = false, out = false, onShowWindow, onStartRename, onFinishRename, onSessionMenu,
}: ProjectGroupProps) {
  const { project, sessions } = group;
  const open = !collapsed || searching;
  const filterOpen = filter !== undefined;
  const { shown, hidden } = visibleSessions(sessions, { expanded: expanded || searching, selectedId });
  const listId = `sidebar-group-${project.id}`;
  const filterRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (filterOpen) filterRef.current?.focus();
  }, [filterOpen]);

  const pinned = filterOpen || sort !== 'recent';
  const dragging = useUiStore((s) => s.projectDrag?.projectId === project.id);
  const draggable = tearOffProject && !out;

  return (
    <section aria-label={project.name} className={cn('flex flex-col gap-0.5', dragging && 'opacity-55')} data-project-group={project.id} data-out={out || undefined}>
      <div
        className="group/header relative flex h-[26px] min-w-0 items-center gap-0.5 rounded-control pr-1"
        data-new-session-anchor={`group:${project.id}`}
        data-new-session-side="right"
        onContextMenu={(e) => {
          e.preventDefault();
          onProjectMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <button
          type="button"
          data-sidebar-item="group"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={out ? `${project.name}, in its own window` : undefined}
          draggable={draggable || undefined}
          onDragStart={draggable ? (e) => startProjectDrag(e.nativeEvent, project.id, e.currentTarget) : undefined}
          onClick={onToggleCollapsed}
          onKeyDown={(e) => {
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
              e.preventDefault();
              onProjectMenu(pointBelow(e.currentTarget));
            }
          }}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-control pl-[7px] text-left text-[12.5px] font-medium text-text-3 transition-colors duration-150 hover:text-text-2"
        >
          <ChevronDown aria-hidden size={12} strokeWidth={2.2} className={cn('shrink-0 text-text-4 transition-transform duration-150', !open && '-rotate-90')} />
          <span className="truncate">{project.name}</span>
          {out && <OwnWindowBadge label="Own window" className="ml-1" />}
        </button>
        {/* Hover actions overlay the end of the name (so a narrow sidebar doesn't truncate it for nothing); they stay in flow while a
            filter or sort is active. Invisible but focusable, so keyboard users reach them (focus-within reveals them). */}
        <div
          className={cn(
            'flex shrink-0 items-center gap-px transition-opacity duration-150',
            pinned
              ? 'opacity-100'
              : 'absolute inset-y-0 right-1 bg-chrome pl-1 opacity-0 group-hover/header:opacity-100 focus-within:opacity-100',
          )}
        >
          {out
            ? <IconButton icon={AppWindow} size="xs" label={`Show ${project.name}’s window`} onClick={() => onShowWindow?.()} tooltipSide="bottom" />
            : <IconButton icon={Plus} size="xs" label={`New session in ${project.name}`} onClick={onNewSession} tooltipSide="bottom" />}
          <IconButton
            icon={Search}
            size="xs"
            label={filterOpen ? `Close ${project.name} filter` : `Filter ${project.name} sessions`}
            active={filterOpen}
            onClick={() => onFilterChange(filterOpen ? undefined : '')}
          />
          <DropdownMenu modal={false}>
            <Tooltip content={`Sort ${project.name} sessions`}>
              <DropdownMenuTrigger asChild>
                <IconButton icon={ArrowUpDown} size="xs" label={`Sort ${project.name} sessions`} tooltip={false} active={sort !== 'recent'} />
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-[180px]">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <RadixMenu.RadioGroup value={sort} onValueChange={(v) => onSortChange(v as SessionSort)}>
                {SESSION_SORTS.map((o) => (
                  <RadixMenu.RadioItem
                    key={o.value}
                    value={o.value}
                    className="flex h-8 cursor-default items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium text-text outline-none select-none data-[highlighted]:bg-surface-hover"
                  >
                    <span className="flex-1">{o.label}</span>
                    <RadixMenu.ItemIndicator>
                      <Check aria-hidden size={13} strokeWidth={2.5} className="text-primary" />
                    </RadixMenu.ItemIndicator>
                  </RadixMenu.RadioItem>
                ))}
              </RadixMenu.RadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton icon={Ellipsis} size="xs" label={`${project.name} actions`} onClick={(e) => onProjectMenu(pointBelow(e.currentTarget))} />
        </div>
      </div>

      {open && filterOpen && (
        <div className="mx-[3px] mb-0.5 flex h-7 items-center gap-1.5 rounded-control border border-border bg-surface-2 px-2 focus-within:border-primary light:bg-surface">
          <Search aria-hidden size={12} className="shrink-0 text-text-3" />
          <input
            ref={filterRef}
            value={filter}
            aria-label={`Filter ${project.name} sessions`}
            placeholder={`Filter ${project.name}`}
            spellCheck={false}
            onChange={(e) => onFilterChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onFilterChange(undefined);
              }
            }}
            className="selectable h-full min-w-0 flex-1 bg-transparent text-[12px] text-text outline-none placeholder:text-text-3"
          />
          <IconButton icon={X} size="xs" label="Clear filter" tooltip={false} onClick={() => onFilterChange(undefined)} />
        </div>
      )}

      {open && (
        <div id={listId} className="flex flex-col gap-0.5">
          {shown.length > 0 && (
            <div role="list" aria-label={`${project.name} sessions`} className="flex flex-col gap-0.5">
              {shown.map((s) => (
                <div role="listitem" key={s.conversation.id} className="min-w-0">
                  <SessionRow
                    summary={s}
                    account={accounts.find((a) => a.id === s.accountId)}
                    selected={s.conversation.id === selectedId}
                    renaming={s.conversation.id === renamingId}
                    popped={!!popped?.includes(s.conversation.id)}
                    elsewhere={out && !popped?.includes(s.conversation.id)}
                    now={now}
                    onOpen={() => onOpenSession(s)}
                    onOpenInNewWindow={onOpenInNewWindow ? () => onOpenInNewWindow(s) : undefined}
                    tearOff={tearOff}
                    onStartRename={() => onStartRename(s)}
                    onFinishRename={(title) => onFinishRename(s, title)}
                    onMenu={(point) => onSessionMenu(s, point)}
                  />
                </div>
              ))}
            </div>
          )}
          {sessions.length === 0 && (
            <div className="flex h-7 items-center pl-[28px] text-[12px] text-text-4">{filter ? 'No matches' : 'No sessions yet'}</div>
          )}
          {(hidden > 0 || (expanded && !searching && sessions.length > SESSIONS_PER_GROUP)) && (
            <button
              type="button"
              data-sidebar-item="more"
              onClick={onToggleExpanded}
              className="flex h-7 items-center rounded-control pl-[28px] text-left text-[12px] font-medium text-text-3 transition-colors duration-150 hover:bg-chrome-hover hover:text-text-2"
            >
              {hidden > 0 ? `Show ${hidden} more` : 'Show less'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
