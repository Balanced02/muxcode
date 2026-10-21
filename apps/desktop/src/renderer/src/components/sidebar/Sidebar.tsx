// Claude Code-style sidebar (DESIGN §0 R1): New session ⌘⇧N + Search ⌘F rows; project groups with session rows (status mark, title,
// account badge ↔ relative time, inline rename, row menu); "Add project…" (also: drop a folder on the sidebar); footer Accounts,
// Routines (DESIGN §6.11: selected on a routine's run session too, and marked while one awaits you or runs), Mission Control ⌘O,
// Settings ⌘,. Data: projects.summaries() via projectsStore (ARCHITECTURE §6 renderer data rules). The row menu and its actions are
// exported for the Routines page's Runs tab, whose rows are the only place a routine's run session is listed.
//
// Project windows (DESIGN §6.21): in a project's own window the sidebar is that project's alone (`scopeProjectId`: its group, no "Add
// project…", no folder drop); its footer stays, and its pages open in the main window (uiStore's gate). In the main window a project that
// is out keeps its group and rows, its header saying so; the group's menu opens a project in a window of its own, shows that window or
// moves it back, and the header can be dragged out of the window like a session row.

import {
  AppWindow, Archive, Copy, FolderOpen, FolderPlus, FolderX, LayoutGrid, Pencil, Plus, RefreshCw, Search, Settings, SquareTerminal, Trash2,
  Users, X, ArrowLeftRight, SlidersHorizontal, CalendarClock,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Conversation, Project, RemoveConversationOptions, RemoveConversationResult, SessionSummary } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { plural } from '../../lib/format';
import { isWindowDrag } from '../../lib/fileDrop';
import { formatRoute, routeConversationId } from '../../lib/router';
import { shortcutGlyph } from '../../lib/shortcuts';
import { useAccountsStore } from '../../state/accountsStore';
import { GROK_NO_TERMINAL, PROVIDER_CAPS } from '@shared/providers';
import { providerOfSession } from '../../lib/provider';
import { useRoutinesStore } from '../../state/routinesStore';
import { useAppStore, type NewNotice } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useTerminalStore } from '../../state/terminalStore';
import { useUiStore } from '../../state/uiStore';
import { useIsPopped, useIsProjectOut, useSessionHost, useWindowsStore } from '../../state/windowsStore';
import { moveProjectBackHere, moveProjectBackToMain, popOutProject, projectPopOutBlocker, showProjectWindow } from '../../lib/projectWindows';
import { popOutBlocker, popOutSession } from '../../lib/sessionCarry';
import { moveBackHere, showSessionWindow } from '../../lib/sessionWindows';
import { isProjectWindow } from '../../lib/windowMode';
import { AppWindowArrow, AppWindowArrowIn } from '../windows/windowIcons';
import { ConfirmDialog } from '../home/ConfirmDialog';
import {
  addDroppedFolders, cssEscape, isFileDrag, newSessionAnchorKey, openNewSessionFor, pickAndAddProject, removeProject,
} from '../home/projectActions';
import { RoutineRunsMark } from '../routines/RoutineRunsMark';
import { routineRunsActivity } from '../routines/routinesModel';
import { DropdownMenuItem, DropdownMenuSeparator } from '../ui/DropdownMenu';
import { ShortcutHint } from '../ui/Kbd';
import { NavRow } from '../ui/NavRow';
import { Skeleton } from '../ui/Surfaces';
import { PointerMenu, type MenuPoint } from './PointerMenu';
import { RemoveSessionDialog } from './RemoveSessionDialog';
import { RemoveWorktreeDialog } from './RemoveWorktreeDialog';
import { ProjectGroup } from './ProjectGroup';
import {
  buildGroups, freezeGroups, mostRecentProjectId, readCollapsedGroups, readGroupSorts, writeCollapsedGroups, writeGroupSorts, type SessionSort,
  type SidebarGroup,
} from './sidebarModel';

type MenuState =
  | { kind: 'session'; summary: SessionSummary; point: MenuPoint }
  | { kind: 'project'; project: Project; point: MenuPoint };

type ConfirmState =
  | { kind: 'session'; summary: SessionSummary }
  | { kind: 'project'; project: Project }
  | { kind: 'worktree'; summary: SessionSummary };

let handledSearchRequest = 0;

/** Minute clock for the relative times on hover. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function Sidebar({ scopeProjectId }: { scopeProjectId?: string } = {}) {
  const allProjects = useProjectsStore((s) => s.projects);
  // A project window's sidebar is its project's alone (DESIGN §6.21).
  const projects = useMemo(
    () => (scopeProjectId === undefined ? allProjects : allProjects.filter((p) => p.id === scopeProjectId)),
    [allProjects, scopeProjectId],
  );
  const scoped = scopeProjectId !== undefined;
  const summaries = useProjectsStore((s) => s.summaries);
  const projectsStatus = useProjectsStore((s) => s.status.projects);
  const projectsError = useProjectsStore((s) => s.errors.projects);
  const selectedProjectId = useProjectsStore((s) => s.selectedProjectId);
  const accounts = useAccountsStore((s) => s.accounts);
  const routinesActive = useRoutinesStore((s) => s.routines.filter((r) => r.enabled).length);
  const route = useUiStore((s) => s.route);
  const navigate = useUiStore((s) => s.navigate);
  const popped = useWindowsStore((s) => s.popped);
  const projectsOut = useWindowsStore((s) => s.projects);
  const sessionDrag = useUiStore((s) => s.sessionDrag);
  const projectDrag = useUiStore((s) => s.projectDrag);
  const windowDrag = !!sessionDrag || !!projectDrag;
  const searchFocusRequest = useUiStore((s) => s.searchFocusRequest);
  const newSessionOpen = useUiStore((s) => !!s.newSession);
  // Highlight the row only while the popover hangs off it (not when it was opened from a group + or the project overview).
  const newSessionFromTop = newSessionOpen && newSessionAnchorKey() === 'top';
  const now = useMinuteClock();

  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<string[]>(readCollapsedGroups);
  const [sorts, setSorts] = useState<Record<string, SessionSort>>(readGroupSorts);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<string[]>([]);
  const [renamingId, setRenamingId] = useState<string>();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  // The last target, so the dialog keeps its title while it animates out after `confirm` is cleared.
  const [lastConfirm, setLastConfirm] = useState<ConfirmState | null>(null);
  useEffect(() => {
    if (confirm) setLastConfirm(confirm);
  }, [confirm]);
  const shownConfirm = confirm ?? lastConfirm;
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuReturnFocus = useRef<HTMLElement | null>(null);

  const selectedId = routeConversationId(route);
  // A routine's run session is listed on the Routines page, so the Routines row is where it is "selected" in the sidebar.
  const onRoutineSession = !!selectedId && summaries.some((s) => s.conversation.id === selectedId && !!s.conversation.routineId);
  const routineActivity = useMemo(() => routineRunsActivity(summaries), [summaries]);

  // ⌘F: focus the search field once per request (a remount, e.g. back from Mission Control, must not steal focus again). When
  // ⌘F opened a hidden sidebar, this mounts with the new request and focuses.
  useEffect(() => {
    if (searchFocusRequest === 0 || searchFocusRequest === handledSearchRequest) return;
    handledSearchRequest = searchFocusRequest;
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [searchFocusRequest]);

  const liveGroups = useMemo(
    () => buildGroups({ projects, summaries, accounts, query, groupQueries: filters, sorts }),
    [projects, summaries, accounts, query, filters, sorts],
  );
  // A session being dragged out (DESIGN §6.20 tear-off): the list keeps the order and the rows it had when the drag started, so the
  // dragged row never moves or unmounts under the drag (a resort, "Show N more", a session going away); only their data stays live.
  const frozen = useRef<SidebarGroup[] | null>(null);
  useEffect(() => {
    if (!windowDrag) frozen.current = null;
  }, [windowDrag]);
  const groups = frozen.current ? freezeGroups(frozen.current, summaries) : liveGroups;
  const searching = query.trim().length > 0;

  const toggleCollapsed = (id: string) => {
    setCollapsed((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      writeCollapsedGroups(next);
      return next;
    });
  };
  const setSort = (id: string, sort: SessionSort) => {
    setSorts((prev) => {
      const next = { ...prev };
      if (sort === 'recent') delete next[id];
      else next[id] = sort;
      writeGroupSorts(next);
      return next;
    });
  };
  const setFilter = (id: string, value: string | undefined) => {
    // Opening the filter on a collapsed group expands it, otherwise the field would stay hidden.
    if (value !== undefined && collapsed.includes(id)) toggleCollapsed(id);
    setFilters((prev) => {
      const next = { ...prev };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });
  };

  const openSession = (s: SessionSummary) => navigate({ name: 'session', conversationId: s.conversation.id, tab: 'chat' });
  // ⌘-click (DESIGN §6.20): the session in a window of its own. A reason it cannot go is said, not tried (popOutSession).
  const openInNewWindow = (s: SessionSummary) => void popOutSession(s.conversation.id);

  const newSession = () => {
    if (newSessionFromTop) return useUiStore.getState().closeNewSession();
    const projectId = mostRecentProjectId(projects, summaries, selectedProjectId);
    if (!projectId) return useUiStore.getState().setNewWorkspaceOpen(true);
    openNewSessionFor(projectId, 'top');
  };

  const finishRename = useCallback(async (s: SessionSummary, title: string | undefined) => {
    // Enter / Esc keep keyboard focus on the row; a blur (click elsewhere) leaves focus where the user put it.
    const keyboard = document.activeElement instanceof HTMLInputElement && document.activeElement.getAttribute('aria-label') === 'Session title';
    setRenamingId(undefined);
    if (keyboard) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-session-row="${cssEscape(s.conversation.id)}"]`)?.focus({ preventScroll: true }));
    }
    await renameSession(s.conversation, title);
  }, []);

  const openMenu = (m: MenuState) => {
    menuReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMenu(m);
  };

  const onDragEnter = (e: React.DragEvent) => {
    if (scoped || !isFileDrag(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (scoped || !isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDrop = (e: React.DragEvent) => {
    if (scoped || !isFileDrag(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    void addDroppedFolders(e);
  };

  const loading = projectsStatus === 'loading' && projects.length === 0;

  // Arrow-key navigation between the rows of the list (group headers, sessions, "Show N more", "Add project…"): ↑/↓, Home/End;
  // ← on a session goes to its group header and collapses an open header; → expands a collapsed header or enters it.
  const onNavKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, [role="menu"]')) return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-sidebar-item]')];
    if (items.length === 0) return;
    // A header's hover action counts as its header.
    const current = target.closest<HTMLElement>('[data-sidebar-item]')
      ?? target.closest('[data-project-group]')?.querySelector<HTMLElement>('[data-sidebar-item="group"]')
      ?? null;
    const i = current ? items.indexOf(current) : -1;
    const focus = (el: HTMLElement | undefined | null) => {
      if (!el) return;
      e.preventDefault();
      el.focus();
    };
    const kind = current?.dataset.sidebarItem;
    switch (e.key) {
      case 'ArrowDown':
        return focus(items[Math.min(items.length - 1, i + 1)]);
      case 'ArrowUp':
        if (i <= 0) return focus(searchRef.current);
        return focus(items[i - 1]);
      case 'Home':
        return focus(items[0]);
      case 'End':
        return focus(items[items.length - 1]);
      case 'ArrowLeft': {
        const header = current?.closest('[data-project-group]')?.querySelector<HTMLElement>('[data-sidebar-item="group"]');
        if (kind === 'group' && current?.getAttribute('aria-expanded') === 'true') {
          e.preventDefault();
          return current.click();
        }
        if (kind !== 'group') return focus(header);
        return;
      }
      case 'ArrowRight':
        if (kind !== 'group' || !current) return;
        e.preventDefault();
        if (current.getAttribute('aria-expanded') !== 'true') return current.click();
        return focus(items[i + 1]?.closest('[data-project-group]') === current.closest('[data-project-group]') ? items[i + 1] : undefined);
    }
  };

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragStart={(e) => {
        if (isWindowDrag(e.dataTransfer)) frozen.current = liveGroups;
      }}
      onDragEnd={() => {
        frozen.current = null;
      }}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      data-testid="sidebar"
    >
      <div className="flex shrink-0 flex-col gap-px px-2 pt-2 pb-1.5">
        <button
          type="button"
          onClick={newSession}
          data-new-session-anchor="top"
          data-new-session-side="right"
          aria-keyshortcuts="Meta+Shift+N"
          className={cn(
            'group flex h-[30px] w-full items-center gap-[9px] rounded-control px-[9px] text-left text-[13px] font-medium transition-colors duration-150',
            newSessionFromTop ? 'bg-chrome-selected text-text' : 'text-text-2 hover:bg-chrome-hover hover:text-text',
          )}
        >
          <Plus aria-hidden size={15} strokeWidth={2} className="shrink-0 text-text-3 group-hover:text-text-2" />
          <span className="min-w-0 flex-1 truncate">New session</span>
          <ShortcutHint>{shortcutGlyph('newSession')}</ShortcutHint>
        </button>
        <label className="group flex h-[30px] w-full cursor-text items-center gap-[9px] rounded-control px-[9px] text-[13px] transition-colors duration-150 hover:bg-chrome-hover focus-within:bg-chrome-hover">
          <Search aria-hidden size={15} strokeWidth={2} className="shrink-0 text-text-3" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            placeholder="Search"
            aria-label="Search sessions"
            aria-keyshortcuts="Meta+F"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                if (query) setQuery('');
                else e.currentTarget.blur();
              } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
                const first = document.querySelector<HTMLElement>('[data-testid="sidebar"] [data-session-row]');
                if (first) {
                  e.preventDefault();
                  if (e.key === 'Enter') first.click();
                  else first.focus();
                }
              }
            }}
            className="selectable h-full min-w-0 flex-1 bg-transparent font-medium text-text outline-none placeholder:font-medium placeholder:text-text-2"
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
              className="flex size-4 shrink-0 items-center justify-center rounded-[4px] text-text-3 hover:bg-chrome-selected hover:text-text"
            >
              <X aria-hidden size={11} />
            </button>
          ) : (
            <ShortcutHint>{shortcutGlyph('search')}</ShortcutHint>
          )}
        </label>
      </div>

      <nav aria-label="Projects and sessions" onKeyDown={onNavKeyDown} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pt-1.5 pb-3">
        {loading ? (
          <div className="flex flex-col gap-2.5 px-2 pt-2" aria-busy="true" aria-label="Loading sessions">
            <Skeleton height={10} width="45%" />
            <Skeleton lines={4} height={10} />
            <Skeleton height={10} width="35%" className="mt-2" />
            <Skeleton lines={2} height={10} />
          </div>
        ) : projectsError && projects.length === 0 ? (
          <div role="alert" className="flex flex-col items-start gap-2 px-2 pt-2 text-[12px] text-text-2">
            <span>Couldn't load projects.</span>
            <span className="selectable font-mono text-[11px] break-words text-text-3">{projectsError}</span>
            <button
              type="button"
              onClick={() => void useProjectsStore.getState().load()}
              className="inline-flex items-center gap-1.5 rounded-control px-1.5 py-1 font-medium text-text-2 hover:bg-chrome-hover hover:text-text"
            >
              <RefreshCw aria-hidden size={12} /> Retry
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {projects.length === 0 && !scoped && (
              <p className="px-2 pt-1 text-[12px] leading-relaxed text-text-3">Add a project folder to start a Claude session in it.</p>
            )}
            {searching && groups.length === 0 && (
              <p className="px-2 pt-1 text-[12px] text-text-3" role="status">
                No sessions match “{query.trim()}”.
              </p>
            )}
            {groups.map((g) => (
              <ProjectGroup
                key={g.project.id}
                group={g}
                accounts={accounts}
                collapsed={collapsed.includes(g.project.id)}
                searching={searching}
                expanded={expanded.includes(g.project.id)}
                sort={sorts[g.project.id] ?? 'recent'}
                filter={filters[g.project.id]}
                selectedId={selectedId}
                renamingId={renamingId}
                popped={popped}
                out={!scoped && projectsOut.includes(g.project.id)}
                onShowWindow={() => void showProjectWindow(g.project.id)}
                tearOffProject={!scoped}
                now={now}
                onToggleCollapsed={() => toggleCollapsed(g.project.id)}
                onToggleExpanded={() =>
                  setExpanded((prev) => (prev.includes(g.project.id) ? prev.filter((x) => x !== g.project.id) : [...prev, g.project.id]))}
                onSortChange={(sort) => setSort(g.project.id, sort)}
                onFilterChange={(value) => setFilter(g.project.id, value)}
                onNewSession={() => openNewSessionFor(g.project.id, `group:${g.project.id}`)}
                onProjectMenu={(point) => openMenu({ kind: 'project', project: g.project, point })}
                onOpenSession={openSession}
                onOpenInNewWindow={openInNewWindow}
                tearOff
                onStartRename={(s) => setRenamingId(s.conversation.id)}
                onFinishRename={(s, title) => void finishRename(s, title)}
                onSessionMenu={(s, point) => openMenu({ kind: 'session', summary: s, point })}
              />
            ))}
            {!searching && !scoped && (
              <button
                type="button"
                data-sidebar-item="add"
                onClick={() => void pickAndAddProject()}
                className="group flex h-[30px] w-full items-center gap-2 rounded-control px-[7px] text-left text-[13px] text-text-3 transition-colors duration-150 hover:bg-chrome-hover hover:text-text-2"
              >
                <FolderPlus aria-hidden size={13} strokeWidth={2} className="shrink-0" />
                <span className="truncate">Add project…</span>
              </button>
            )}
          </div>
        )}
      </nav>

      {windowDrag && (
        <div
          role="status"
          className="mx-2 mb-2 flex min-h-7 shrink-0 items-center justify-center rounded-control border border-[color-mix(in_srgb,var(--mux-primary)_55%,transparent)] bg-primary-soft px-2 py-[5px] text-center text-balance text-[11px] leading-[14px] font-medium text-primary-text"
          data-testid="tearoff-hint"
        >
          {/* One line in a wide sidebar; the words wrap rather than being cut in a narrow one, balanced over the two lines so the last
              word never stands alone (at the default 248 px, "own" did). */}
          Drop outside the window to open it on its own
        </div>
      )}

      <div className="flex shrink-0 flex-col gap-px border-t border-border-soft px-2.5 py-2">
        <NavRow
          icon={Users}
          label="Accounts"
          selected={route.name === 'accounts'}
          trailing={<span className="text-[11px] text-text-4 tabular">{accounts.length}</span>}
          onClick={() => navigate({ name: 'accounts' })}
        />
        <NavRow
          icon={CalendarClock}
          label="Routines"
          selected={route.name === 'routines' || onRoutineSession}
          trailing={
            routineActivity.awaiting > 0 || routineActivity.running > 0 ? (
              <RoutineRunsMark activity={routineActivity} />
            ) : routinesActive > 0 ? (
              <span className="text-[11px] text-text-4 tabular">{routinesActive}</span>
            ) : undefined
          }
          onClick={() => navigate({ name: 'routines' })}
        />
        <NavRow
          icon={LayoutGrid}
          label="Mission Control"
          selected={route.name === 'mission'}
          trailing={<ShortcutHint className="text-[11px]">{shortcutGlyph('mission')}</ShortcutHint>}
          onClick={() => navigate({ name: 'mission' })}
        />
        <NavRow
          icon={Settings}
          label="Settings"
          selected={route.name === 'settings'}
          trailing={<ShortcutHint className="text-[11px]">{shortcutGlyph('settings')}</ShortcutHint>}
          onClick={() => navigate({ name: 'settings' })}
        />
      </div>

      {dragging && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-1.5 z-10 flex flex-col items-center justify-center gap-2 rounded-card border border-dashed border-primary bg-[color-mix(in_srgb,var(--mux-primary)_8%,var(--mux-chrome))] text-center"
        >
          <FolderPlus size={18} className="text-primary" />
          <span className="text-[12.5px] font-medium text-text">Drop a folder to add a project</span>
        </div>
      )}

      <PointerMenu
        point={menu?.point ?? null}
        onClose={() => setMenu(null)}
        label={menu?.kind === 'project' ? `${menu.project.name} actions` : 'Session actions'}
        returnFocus={() => menuReturnFocus.current}
      >
        {menu?.kind === 'session' && (
          <SessionMenuItems
            conversation={menu.summary.conversation}
            onRename={() => {
              menuReturnFocus.current = null;
              setRenamingId(menu.summary.conversation.id);
            }}
            onRemove={() => setConfirm({ kind: 'session', summary: menu.summary })}
            onRemoveWorktree={() => setConfirm({ kind: 'worktree', summary: menu.summary })}
          />
        )}
        {menu?.kind === 'project' && (
          <>
            <ProjectWindowMenuItems project={menu.project} />
            <DropdownMenuSeparator />
            <DropdownMenuItem icon={SlidersHorizontal} onSelect={() => navigate({ name: 'workspace', projectId: menu.project.id })}>
              Project settings
            </DropdownMenuItem>
            <DropdownMenuItem icon={FolderOpen} onSelect={() => void revealPath(menu.project.path)}>
              Reveal in Finder
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem icon={Trash2} destructive onSelect={() => setConfirm({ kind: 'project', project: menu.project })}>
              Remove from MuxCode
            </DropdownMenuItem>
          </>
        )}
      </PointerMenu>

      <ConfirmDialog
        open={confirm?.kind === 'project'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={shownConfirm?.kind === 'project' ? `Remove ${shownConfirm.project.name} from MuxCode?` : 'Remove project'}
        confirmLabel="Remove from MuxCode"
        tone="danger"
        onConfirm={async () => {
          if (confirm?.kind === 'project' && !(await removeProject(confirm.project))) throw new Error("Couldn't remove the project");
        }}
      >
        MuxCode forgets this project and its session list. The folder, its git history and the Claude transcripts stay on disk.
      </ConfirmDialog>
      <RemoveSessionDialog
        open={confirm?.kind === 'session'}
        onOpenChange={(o) => !o && setConfirm(null)}
        conversation={shownConfirm?.kind === 'session' ? shownConfirm.summary.conversation : undefined}
        // The dialog builds the options, because it owns the working-tree choice: whether the worktree is asked for at all, and with
        // which reviewed lists, is what the owner just picked in it. Main refuses if the worktree changed since.
        onRemove={(conversation, options) => removeSession(conversation, options)}
      />
      <RemoveWorktreeDialog
        open={confirm?.kind === 'worktree'}
        onOpenChange={(o) => !o && setConfirm(null)}
        conversation={shownConfirm?.kind === 'worktree' ? shownConfirm.summary.conversation : undefined}
      />
    </div>
  );
}

/**
 * The session row menu (DESIGN §0 R1). Also the Runs tab's row menu (DESIGN §6.11): a routine's run session is in no sidebar group, so
 * that row is the only place it can be renamed, archived or deleted from. The host owns rename and the two confirmations.
 *
 * It opens with the session's window (DESIGN §6.20, direction B: each item has a line of explanation): **Open in New Window** for a
 * session this window holds (greyed, the line saying why, while it cannot move), or for a session out in a window of its own **Show
 * Window** (raises it: an act of the owner, so macOS may switch desktop) and **Move Back to Main Window** (closes it the guarded way;
 * the main window is where the owner already is, so nothing comes forward). Open in terminal for a session out opens its Terminal tab in
 * its own window, the only place that tab is.
 */
export function SessionMenuItems({ conversation, onRename, onRemove, onRemoveWorktree }: {
  conversation: Conversation; onRename(): void; onRemove(): void; onRemoveWorktree(): void;
}) {
  const navigate = useUiStore((s) => s.navigate);
  const popped = useIsPopped(conversation.id);
  // Its project is out in a window of its own (DESIGN §6.21): a session out on its own goes back there, and one that window holds is
  // shown there (the main window has nothing of it to move).
  const projectOut = useIsProjectOut(conversation.projectId);
  const elsewhere = useSessionHost(conversation.id) === 'elsewhere';
  const inProjectWindow = !popped && elsewhere;
  const blocked = popped || inProjectWindow ? undefined : popOutBlocker(conversation.id);
  // A Grok session has no resume command (GROK_NO_TERMINAL, ARCHITECTURE §2e): listed, greyed, saying why.
  const account = useAccountsStore((s) => s.accounts.find((a) => a.id === (conversation.segments.at(-1)?.accountId ?? conversation.initialAccountId)));
  const resumeOff = PROVIDER_CAPS[providerOfSession(undefined, conversation, account)].terminalCommand ? undefined : GROK_NO_TERMINAL;
  return (
    <>
      {popped ? (
        <>
          <DropdownMenuItem icon={AppWindow} description="Switches to the desktop it’s on" onSelect={() => void showSessionWindow(conversation.id)}>
            Show Window
          </DropdownMenuItem>
          <DropdownMenuItem icon={AppWindowArrowIn} description="Closes its window. Nothing is lost." onSelect={() => void moveBackHere(conversation.id)}>
            {projectOut ? 'Move Back to Project Window' : 'Move Back to Main Window'}
          </DropdownMenuItem>
        </>
      ) : inProjectWindow ? (
        <DropdownMenuItem
          icon={AppWindow}
          description="Its project is in a window of its own"
          onSelect={() => void showSessionWindow(conversation.id)}
        >
          Show in Project Window
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem
          icon={AppWindowArrow}
          shortcut={shortcutGlyph('sessionWindow')}
          description={blocked ?? 'Chat, files, terminals and browser go with it'}
          disabled={!!blocked}
          onSelect={() => void popOutSession(conversation.id)}
        >
          Open in New Window
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem icon={Pencil} shortcut="F2" onSelect={onRename}>
        Rename
      </DropdownMenuItem>
      <DropdownMenuItem
        icon={ArrowLeftRight}
        shortcut={shortcutGlyph('switcher')}
        onSelect={() => useUiStore.getState().openSwitcher({ conversationId: conversation.id })}
      >
        Switch account…
      </DropdownMenuItem>
      <DropdownMenuItem
        icon={SquareTerminal}
        onSelect={() => {
          if (elsewhere) void showSessionWindow(conversation.id, formatRoute({ name: 'session', conversationId: conversation.id, tab: 'terminal' }));
          else navigate({ name: 'session', conversationId: conversation.id, tab: 'terminal' });
        }}
      >
        Open in terminal
      </DropdownMenuItem>
      <DropdownMenuItem icon={Copy} disabled={!!resumeOff} description={resumeOff} onSelect={() => void copyResumeCommand(conversation.id)}>
        Copy resume command
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem icon={Archive} onSelect={() => void archiveSession(conversation)}>
        Archive
      </DropdownMenuItem>
      {conversation.worktree?.createdByApp && (
        <DropdownMenuItem icon={FolderX} destructive onSelect={onRemoveWorktree}>
          Remove worktree…
        </DropdownMenuItem>
      )}
      <DropdownMenuItem icon={Trash2} destructive onSelect={onRemove}>
        Delete session and transcripts…
      </DropdownMenuItem>
    </>
  );
}

/**
 * The project's window items, first in its group's menu (DESIGN §6.21, direction B: each with its line of explanation): in the main
 * window **Open in New Window** for a project it holds (greyed, the line saying why, while one of its sessions cannot move), or for one
 * that is out **Show Window** and **Move Back to Main Window**; in the project's own window **Move Back to Main Window**.
 */
function ProjectWindowMenuItems({ project }: { project: Project }) {
  const out = useIsProjectOut(project.id);
  if (isProjectWindow()) {
    return (
      <DropdownMenuItem icon={AppWindowArrowIn} description="Closes this window. Nothing is lost." onSelect={() => void moveProjectBackToMain(project.id)}>
        Move Back to Main Window
      </DropdownMenuItem>
    );
  }
  if (out) {
    return (
      <>
        <DropdownMenuItem icon={AppWindow} description="Switches to the desktop it’s on" onSelect={() => void showProjectWindow(project.id)}>
          Show Window
        </DropdownMenuItem>
        <DropdownMenuItem icon={AppWindowArrowIn} description="Closes its window. Nothing is lost." onSelect={() => void moveProjectBackHere(project.id)}>
          Move Back to Main Window
        </DropdownMenuItem>
      </>
    );
  }
  const blocked = projectPopOutBlocker(project.id);
  return (
    <DropdownMenuItem
      icon={AppWindowArrow}
      description={blocked ?? 'Its sessions go with it: chats, files, terminals and browsers'}
      disabled={!!blocked}
      onSelect={() => void popOutProject(project.id)}
    >
      Open in New Window
    </DropdownMenuItem>
  );
}

async function revealPath(path: string): Promise<void> {
  try {
    await api.app.revealPath(path);
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't reveal the folder", detail: errorMessage(err) });
  }
}

/**
 * An inline rename's save (the sidebar row, the Runs tab row): optimistic in projectsStore, then conversations.rename; a failure puts the
 * old title back and says so. `title` is already trimmed; undefined (Esc) or an unchanged title does nothing.
 */
export async function renameSession(conversation: Conversation, title: string | undefined): Promise<void> {
  // The latest record, not the row's snapshot from when editing started (conversation.updated may have landed meanwhile).
  const prev = useProjectsStore.getState().summaries.find((x) => x.conversation.id === conversation.id)?.conversation ?? conversation;
  if (!title || title === prev.title) return;
  useProjectsStore.getState().applyConversation({ ...prev, title });   // optimistic
  try {
    const updated = await api.conversations.rename(prev.id, title);
    useProjectsStore.getState().applyConversation(updated);
  } catch (err) {
    const current = useProjectsStore.getState().summaries.find((x) => x.conversation.id === prev.id)?.conversation;
    if (current?.title === title) useProjectsStore.getState().applyConversation({ ...current, title: prev.title });
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't rename the session", detail: errorMessage(err) });
  }
}

/** conversations.terminalCommand → clipboard (DESIGN §0 R1 "Copy resume command"). */
export async function copyResumeCommand(conversationId: string): Promise<void> {
  const { pushNotice } = useAppStore.getState();
  try {
    const command = await api.conversations.terminalCommand(conversationId);
    await api.app.copyText(command);
    pushNotice({ level: 'success', message: 'Resume command copied', detail: command });
  } catch (err) {
    pushNotice({ level: 'error', message: "Couldn't copy the resume command", detail: errorMessage(err) });
  }
}

/**
 * Drop a session from the store, close its terminals (they would keep running until quit) and leave its route (archive / remove): to
 * its project, or to the Runs tab for a routine's run, which is where that session was listed.
 */
function forgetSessionLocally(conversation: Conversation): void {
  void useTerminalStore.getState().closeAll(conversation.id).catch(() => undefined);
  const store = useProjectsStore.getState();
  store.applySummaries(store.summaries.filter((s) => s.conversation.id !== conversation.id));
  const ui = useUiStore.getState();
  if (routeConversationId(ui.route) !== conversation.id) return;
  ui.navigate(conversation.routineId ? { name: 'routines', tab: 'runs' } : { name: 'workspace', projectId: conversation.projectId }, { replace: true });
}

export async function archiveSession(conversation: Conversation): Promise<void> {
  const { pushNotice } = useAppStore.getState();
  try {
    await api.conversations.archive(conversation.id);
    forgetSessionLocally(conversation);
    // The detail line is not decoration: archiving used to make a session vanish with no route back, so the notice has to name the one.
    pushNotice({
      level: 'success',
      message: `Archived “${conversation.title}”`,
      detail: 'Nothing was deleted. It waits in Settings › Storage — restore it or delete it from there.',
    });
  } catch (err) {
    pushNotice({ level: 'error', message: "Couldn't archive the session", detail: errorMessage(err) });
  }
}

/**
 * The exact inverse of Archive (conversations.unarchive, §5.8): the record goes back into every list and NOTHING is started — no
 * process, no terminal, no re-armed resume, and none of the messages that were queued when it was archived. The notice says so,
 * because a session reappearing in the sidebar could otherwise read as one that had started working again. It also names where the
 * session is back: a routine's run is listed on Routines › Runs, not in the sidebar (DESIGN §6.11).
 */
export async function restoreSession(conversation: Conversation): Promise<void> {
  const { pushNotice } = useAppStore.getState();
  try {
    await api.conversations.unarchive(conversation.id);
    await useProjectsStore.getState().loadSummaries();
    const where = conversation.routineId ? 'on Routines › Runs' : 'in the sidebar';
    pushNotice({ level: 'success', message: `Restored “${conversation.title}”`, detail: `It's back ${where}. Nothing was started.` });
  } catch (err) {
    pushNotice({ level: 'error', message: "Couldn't restore the session", detail: errorMessage(err) });
    throw err;
  }
}

/**
 * "Delete session and transcripts…": conversations.remove with the options the confirmation showed (ARCHITECTURE §4). Without
 * options it stays the old record-only removal; the sidebar always passes what RemoveSessionDialog listed.
 *
 * The notice reports the result, never a fixed sentence: a removal that could not delete a file says so, because a dialog that
 * quietly does less than it said is worse than one that did nothing (DESIGN §0 R1). The row only goes when the record really went.
 */
export async function removeSession(conversation: Conversation, opts?: RemoveConversationOptions): Promise<void> {
  const result = await api.conversations.remove(conversation.id, opts);
  if (result.removed) forgetSessionLocally(conversation);
  if (result.removed && opts?.transcripts) useProjectsStore.getState().forgetActivityOf(conversation.id);
  // A worktree MuxCode created that the owner chose to keep: named in the notice, since the app will not mention that folder again.
  const kept = conversation.worktree?.createdByApp && !opts?.worktree ? conversation.worktree.path : undefined;
  useAppStore.getState().pushNotice(removalNotice(conversation.title, opts, result, kept));
}

/** What the removal actually did, in one line: deleted, deleted-but-not-all, or nothing on disk to delete. */
function removalNotice(title: string, opts: RemoveConversationOptions | undefined, result: RemoveConversationResult, keptWorktreePath?: string): NewNotice {
  const kept = result.blocked;
  if (kept.length > 0) {
    return {
      level: 'warn',
      message: result.removed
        ? `Removed “${title}”, but ${plural(kept.length, 'file')} could not be deleted`
        : `Couldn't remove “${title}”: ${plural(kept.length, 'file')} could not be deleted`,
      detail: kept.map((b) => `${b.what} — ${b.reason}`).join('\n'),
    };
  }
  if (!opts?.transcripts && !opts?.worktree) return { level: 'success', message: `Removed “${title}” from MuxCode` };
  if (result.deleted.length === 0) return { level: 'success', message: `Removed “${title}” from MuxCode; it had nothing left on disk` };
  const deleted = `Deleted “${title}” and ${plural(result.deleted.length, 'file')} from disk`;
  // A kept working tree is stated once, here: MuxCode has stopped tracking that folder, so nothing in the app will mention it again.
  if (opts.transcripts && !opts.worktree && keptWorktreePath) {
    return { level: 'success', message: deleted, detail: `The folder ${keptWorktreePath} stays on disk.` };
  }
  return { level: 'success', message: deleted };
}
