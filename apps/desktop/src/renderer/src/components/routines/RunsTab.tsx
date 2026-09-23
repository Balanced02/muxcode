// The Routines page's Runs tab (#/routines/runs; DESIGN §6.11 · ARCHITECTURE §6, §5.17): every run of every routine, whatever its
// project — the sessions routines start are listed here, not under their project. A filter by routine, "Running now" (awaiting you,
// limited, running) and "Earlier"; a row with a session opens its chat, a skipped run or one that didn't start says why.
//
// This is the only list a routine's run session is in, so a row with a session carries the sidebar row's menu (DESIGN §0 R1: Rename,
// Switch account…, Open in terminal, Copy resume command, Archive, Remove worktree…, Delete…) from a hover ⋯ and from right-click /
// Shift+F10, through the sidebar's own actions and dialogs. The rows join run records with the session summaries, so until those have
// loaded the tab is a skeleton (an error with Try again if they failed): no started run is called "gone" before its session could be seen.

import { CalendarClock, ChevronRight, CircleAlert, CircleSlash, Ellipsis, Plus, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Conversation } from '@shared/models';
import type { RoutineView } from '@shared/routines';
import { cn } from '../../lib/cn';
import { formatResetTime } from '../../lib/format';
import { useAccountsStore } from '../../state/accountsStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useRoutinesStore } from '../../state/routinesStore';
import { useUiStore } from '../../state/uiStore';
import { PointerMenu, pointBelow, type MenuPoint } from '../sidebar/PointerMenu';
import { RemoveSessionDialog } from '../sidebar/RemoveSessionDialog';
import { RemoveWorktreeDialog } from '../sidebar/RemoveWorktreeDialog';
import { SessionMenuItems, removeSession, renameSession } from '../sidebar/Sidebar';
import { SessionStatusMark } from '../sidebar/SessionStatusMark';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { SectionLabel } from '../ui/SectionLabel';
import { Select } from '../ui/Select';
import { EmptyState, Skeleton } from '../ui/Surfaces';
import { RUN_STATE_LABEL, TRIGGER_LABEL, runCountsByRoutine, type RunRow, type RunRows, type RunRowState } from './routinesModel';

const ALL = '__all__';

const STATE_TONE: Readonly<Record<RunRowState, string>> = {
  running: 'text-success',
  awaiting: 'text-warning',
  limited: 'text-warning',
  idle: 'text-text-3',
  skipped: 'text-text-3',
  failed: 'text-error-text',
  gone: 'text-text-4',
};

export interface RunsTabProps {
  routines: RoutineView[];
  /** Every routine's rows (buildRunRows without a filter); the tab narrows them to the routine picked in the filter. */
  rows: RunRows;
  /** The session summaries have loaded (buildRunRows' `summariesReady`); until then the tab shows a skeleton, or the load error. */
  summariesReady: boolean;
  /** "New routine" in the empty state (shown only when there are no routines). */
  onNewRoutine(): void;
}

/** What the row menu is for; `conversation` is the snapshot at opening, so the menu keeps its items while it animates out. */
interface MenuState {
  conversation: Conversation;
  point: MenuPoint;
}

/** One of the sidebar's two confirmations; kept (with `open` false) while the dialog animates out. */
interface ConfirmState {
  kind: 'session' | 'worktree';
  conversation: Conversation;
  open: boolean;
}

/**
 * The row callbacks the tab owns: the menu, the rename and the confirmations live once, here, not per row. So does the rename's draft:
 * a row that moves between "Running now" and "Earlier" mid-rename is a new element, and must not drop what was typed.
 */
interface RowActions {
  renamingId?: string;
  /** What the rename field holds; undefined until the owner types (the field starts from the title, all selected). */
  renameDraft?: string;
  menuFor?: string;
  onMenu(conversationId: string, point: MenuPoint): void;
  onStartRename(conversationId: string): void;
  onRenameDraft(value: string): void;
  onFinishRename(conversationId: string, title: string | undefined): void;
}

export function RunsTab({ routines, rows, summariesReady, onNewRoutine }: RunsTabProps) {
  const runsFilter = useRoutinesStore((s) => s.runsFilter);
  const setRunsFilter = useRoutinesStore((s) => s.setRunsFilter);
  const summariesStatus = useProjectsStore((s) => s.status.summaries);
  const summariesError = useProjectsStore((s) => s.errors.summaries);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [rename, setRename] = useState<{ id: string; draft?: string }>();
  const menuReturnFocus = useRef<HTMLElement | null>(null);

  const counts = runCountsByRoutine(rows);
  // A deleted routine's rows have no entry of their own: they stay under "All routines".
  const filterable = routines.filter((r) => (counts.get(r.id) ?? 0) > 0);
  const filter = runsFilter && filterable.some((r) => r.id === runsFilter) ? runsFilter : undefined;
  const pick = (list: RunRow[]) => (filter ? list.filter((r) => r.routineId === filter) : list);
  const live = pick(rows.live);
  const earlier = pick(rows.earlier);

  // The latest record (a rename or a worktree removal may have landed since the menu opened), else the snapshot.
  const latest = (id: string) => useProjectsStore.getState().summaries.find((s) => s.conversation.id === id)?.conversation;
  const actions: RowActions = {
    renamingId: rename?.id,
    renameDraft: rename?.draft,
    menuFor: menu?.conversation.id,
    onMenu(conversationId, point) {
      const conversation = latest(conversationId);
      if (!conversation) return;
      menuReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setMenu({ conversation, point });
    },
    onStartRename: (conversationId) => setRename({ id: conversationId }),
    onRenameDraft: (draft) => setRename((r) => r && { ...r, draft }),
    onFinishRename(conversationId, title) {
      setRename(undefined);
      const conversation = latest(conversationId);
      if (conversation) void renameSession(conversation, title);
    },
  };
  const menuConversation = menu ? latest(menu.conversation.id) ?? menu.conversation : undefined;

  let content: ReactNode;
  if (!summariesReady) {
    content = summariesStatus === 'error' ? (
      <EmptyState
        icon={CircleAlert}
        tone="error"
        title="Couldn't load sessions"
        action={<Button variant="secondary" icon={RotateCw} onClick={() => void useProjectsStore.getState().loadSummaries()}>Try again</Button>}
      >
        <span className="selectable">{summariesError}</span>
      </EmptyState>
    ) : (
      <div aria-busy="true" aria-label="Loading runs" className="flex flex-col gap-2" data-testid="routine-runs-loading">
        <Skeleton height={10} width={84} className="mx-0.5" />
        <Skeleton height={162} rounded="md" />
      </div>
    );
  } else if (rows.live.length + rows.earlier.length === 0) {
    content = (
      <EmptyState
        icon={CalendarClock}
        title="No runs yet"
        action={routines.length === 0 ? <Button variant="primary" icon={Plus} onClick={onNewRoutine}>New routine</Button> : undefined}
      >
        Each run starts a new session. Runs are listed here, not under their project.
      </EmptyState>
    );
  } else {
    content = (
      <>
        <div className="flex items-center gap-2">
          <Select
            size="pill"
            aria-label="Show runs of"
            value={filter ?? ALL}
            onValueChange={(v) => setRunsFilter(v === ALL ? undefined : v)}
            options={[
              { value: ALL, label: 'All routines' },
              ...filterable.map((r) => ({ value: r.id, label: r.name })),
            ]}
          />
        </div>
        {live.length > 0 && <RunSection id="routine-runs-live" title="Running now" rows={live} actions={actions} />}
        {earlier.length > 0 && <RunSection id="routine-runs-earlier" title="Earlier" rows={earlier} actions={actions} />}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5" data-testid="routine-runs">
      {content}

      {/* The sidebar row's menu and dialogs (Sidebar.tsx): Archive and Delete go through archiveSession / removeSession, so the
          session on screen, if it is this one, leaves for the Runs tab. */}
      <PointerMenu
        point={menu?.point ?? null}
        onClose={() => setMenu(null)}
        label="Session actions"
        returnFocus={() => menuReturnFocus.current}
      >
        {menuConversation && (
          <SessionMenuItems
            conversation={menuConversation}
            onRename={() => {
              menuReturnFocus.current = null;
              setRename({ id: menuConversation.id });
            }}
            onRemove={() => setConfirm({ kind: 'session', conversation: menuConversation, open: true })}
            onRemoveWorktree={() => setConfirm({ kind: 'worktree', conversation: menuConversation, open: true })}
          />
        )}
      </PointerMenu>
      <RemoveSessionDialog
        open={confirm?.kind === 'session' && confirm.open}
        onOpenChange={(o) => !o && setConfirm((c) => c && { ...c, open: false })}
        conversation={confirm?.kind === 'session' ? confirm.conversation : undefined}
        onRemove={(conversation, options) => removeSession(conversation, options)}
      />
      <RemoveWorktreeDialog
        open={confirm?.kind === 'worktree' && confirm.open}
        onOpenChange={(o) => !o && setConfirm((c) => c && { ...c, open: false })}
        conversation={confirm?.kind === 'worktree' ? confirm.conversation : undefined}
      />
    </div>
  );
}

function RunSection({ id, title, rows, actions }: { id: string; title: string; rows: RunRow[]; actions: RowActions }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <SectionLabel as="h2" id={id} className="px-0.5" action={<span className="tabular">{rows.length}</span>}>
        {title}
      </SectionLabel>
      <ul className="divide-y divide-border-soft overflow-hidden rounded-[11px] border border-border bg-surface light:shadow-card">
        {rows.map((r) => (
          <li key={r.key}>
            <RunRowItem row={r} actions={actions} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function RunRowItem({ row, actions }: { row: RunRow; actions: RowActions }) {
  const navigate = useUiStore((s) => s.navigate);
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === row.projectId));
  const account = useAccountsStore((s) => s.accounts.find((a) => a.id === row.accountId));
  const openRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const conversationId = row.conversationId;
  const renaming = !!conversationId && actions.renamingId === conversationId;

  // Enter / Esc in the rename field keep keyboard focus on the row; a blur leaves it where the owner put it (as in the sidebar).
  useEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    openRef.current?.focus({ preventScroll: true });
  }, [renaming]);

  const meta = [
    row.routineName,
    project?.name ?? 'Removed project',
    account?.alias ?? (row.accountId ? 'Removed account' : undefined),
    row.trigger ? TRIGGER_LABEL[row.trigger] : undefined,
    formatResetTime(row.at),
  ].filter(Boolean).join(' · ');
  const body = (
    <>
      {/* Decorative here: the status label on the right says the same in words (the mark keeps its tooltip). */}
      <span aria-hidden className="flex shrink-0">
        <RunMark state={row.state} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        {renaming ? (
          <RenameField
            value={actions.renameDraft ?? row.title}
            fresh={actions.renameDraft === undefined}
            onChange={actions.onRenameDraft}
            onDone={(title, keyboard) => {
              refocus.current = keyboard;
              actions.onFinishRename(conversationId!, title);
            }}
          />
        ) : (
          <span className="truncate text-[13px] leading-4 font-medium text-text">{row.title}</span>
        )}
        <span className="truncate text-[11.5px] leading-[14px] text-text-3">{meta}</span>
        {row.reason && (
          <span className="truncate text-[11.5px] leading-[14px] text-text-2" title={row.reason}>
            {row.reason}
          </span>
        )}
      </span>
      <span className={cn('shrink-0 text-[11.5px] font-medium', STATE_TONE[row.state])}>{RUN_STATE_LABEL[row.state]}</span>
      {conversationId && <ChevronRight aria-hidden size={15} className="shrink-0 text-text-4 group-hover/run:text-text-3" />}
    </>
  );
  const cls = 'flex min-h-[54px] w-full min-w-0 items-center gap-3 py-2 pl-3.5 text-left';
  if (!conversationId) {
    return (
      <div className={cn(cls, 'pr-3.5')} data-testid="routine-run-row" data-state={row.state}>
        {body}
      </div>
    );
  }

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'F2') {
      e.preventDefault();
      actions.onStartRename(conversationId);
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      actions.onMenu(conversationId, pointBelow(e.currentTarget));
    }
  };
  const menuOpen = actions.menuFor === conversationId;
  return (
    <div
      data-testid="routine-run-row"
      data-state={row.state}
      onContextMenu={(e) => {
        if (renaming) return;
        e.preventDefault();
        actions.onMenu(conversationId, { x: e.clientX, y: e.clientY });
      }}
      className={cn('group/run flex min-w-0 items-center transition-colors duration-150 hover:bg-surface-2', menuOpen && 'bg-surface-2')}
    >
      {renaming ? (
        <div className={cn(cls, 'pr-2')}>{body}</div>
      ) : (
        <button
          ref={openRef}
          type="button"
          data-run-open={conversationId}
          onClick={() => navigate({ name: 'session', conversationId, tab: 'chat' })}
          onKeyDown={onKeyDown}
          className={cn(cls, 'pr-2')}
        >
          {body}
        </button>
      )}
      {/* Its own button beside the row's, never inside it; shown on hover, on keyboard focus in the row, while its menu is open and while
          the row is being renamed. */}
      <IconButton
        icon={Ellipsis}
        size="sm"
        label={`More actions for ${row.title}`}
        tooltip={false}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(e) => actions.onMenu(conversationId, pointBelow(e.currentTarget))}
        className={cn(
          'mr-2.5 opacity-0 group-hover/run:opacity-100 group-focus-within/run:opacity-100',
          (menuOpen || renaming) && 'opacity-100',
        )}
      />
    </div>
  );
}

/**
 * The inline rename (the sidebar row's): Enter saves, Esc cancels, blur saves. `keyboard` is true for Enter / Esc. Controlled: the tab
 * keeps the draft (RowActions.renameDraft). `fresh`: nothing typed yet, so the whole title is selected; a field that comes back with a
 * draft (its row changed section) puts the caret at the end instead.
 */
function RenameField({ value, fresh, onChange, onDone }: {
  value: string; fresh: boolean; onChange(value: string): void; onDone(title: string | undefined, keyboard: boolean): void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const input = ref.current;
    input?.focus();
    if (fresh) input?.select();
    else input?.setSelectionRange(input.value.length, input.value.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on mount only: typing must not re-select
  }, []);
  const finish = (title: string | undefined, keyboard: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(title, keyboard);
  };
  const clean = () => value.trim().replace(/\s+/g, ' ');
  return (
    <input
      ref={ref}
      value={value}
      aria-label="Session title"
      maxLength={200}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          finish(clean(), true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(undefined, true);
        }
      }}
      onBlur={() => finish(clean(), false)}
      className="selectable -mx-1.5 -my-[3px] h-[22px] min-w-0 rounded-[5px] border border-primary bg-bg px-1.5 text-[13px] font-medium text-text outline-none"
    />
  );
}

/** The leading mark: a session's sidebar mark, ⃠ skipped, ⚠ didn't start, a hollow ring for a session that is gone. */
function RunMark({ state }: { state: RunRowState }) {
  if (state === 'running' || state === 'awaiting' || state === 'limited' || state === 'idle') return <SessionStatusMark kind={state} />;
  const label = RUN_STATE_LABEL[state];
  return (
    <span role="img" aria-label={label} title={label} data-mark={state} className="flex size-[13px] shrink-0 items-center justify-center">
      {state === 'skipped' ? (
        <CircleSlash aria-hidden size={12} strokeWidth={2.2} className="text-text-4" />
      ) : state === 'failed' ? (
        <CircleAlert aria-hidden size={12} strokeWidth={2.2} className="text-error" />
      ) : (
        <span aria-hidden className="block size-[7px] rounded-full border border-text-4" />
      )}
    </span>
  );
}
