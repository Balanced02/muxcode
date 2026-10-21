// Mission Control ⌘O (DESIGN §6.8): two views of every session behind "Inbox | Board". The Inbox (default; inbox/MissionInboxView)
// is a triage queue: what needs the owner first, acted on without opening the session. The Board is today's board: Running /
// Awaiting you / Ready to review / Idle (C HnVxs).
// The board renders projects.summaries() (patched by summaries.changed in projectsStore): filter tabs with counts, group-by menu, one
// column per status / project / account, session cards (account-coloured spine, title + time, project · branch, activity line,
// AccountTag, file stats) and a footer status bar with account alerts. Clicking a card opens the session.

import {
  Bot, Check, ChevronDown, CircleAlert, CirclePlay, Hourglass, LayoutGrid, Layers, Loader, OctagonAlert, Plus, RotateCw, type LucideProps,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import type { Account, SessionSummary } from '@shared/models';
import { cn } from '../../lib/cn';
import { MINUS } from '../../lib/format';
import { fadeMaskStyle, useOverflowEdges } from '../../lib/overflowFade';
import { shortcutGlyph } from '../../lib/shortcuts';
import { useAccountsStore } from '../../state/accountsStore';
import { useGitWatches } from '../../state/gitStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { AccountTag } from '../ui/Account';
import { PermissionModeBadge, permissionModeBadge } from '../session/PermissionModeBadge';
import { providerOfSession } from '../../lib/provider';
import { effectiveModeFor } from '@shared/providers';
import { Button } from '../ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { IconButton } from '../ui/IconButton';
import { EmptyState, Skeleton } from '../ui/Surfaces';
import {
  MISSION_FILTERS, MISSION_GROUP_LABELS, MISSION_STATUS_LABELS, accountAlerts, groupMission, missionAccountId, missionCounts, sessionsLine,
  worktreesLine, type MissionColumn, type MissionFilter, type MissionGroupBy,
} from './missionModel';
import { cardTime } from '@shared/transcript/mission';
import { BackButton } from '../layout/BackButton';
import { MissionAlerts } from './MissionAlerts';
import { MissionViewToggle } from './MissionViewToggle';
import { readMissionView, writeMissionView, type MissionView } from './missionView';
import { MissionInboxView } from './inbox/MissionInboxView';
import { useInboxModel } from './inbox/useInboxModel';

const GROUP_KEY = 'muxcode.mission.groupBy';

/** C HnVxs mid-tones: #A6A9AE column titles, #6B8F79 running time, #8FB79F running activity, #D8C89E question text. */
const TEXT_MUTED = 'text-[color-mix(in_srgb,var(--mux-text)_17%,var(--mux-text-2))]';
const RUNNING_TIME = 'text-[color-mix(in_srgb,var(--mux-success)_60%,var(--mux-text-3))]';

const STATUS_DOT: Record<string, string> = { running: 'bg-success', awaiting: 'bg-warning', review: 'bg-purple', idle: 'bg-text-4' };

/** Filter tab labels below 900 px of toolbar (the minimum window with the sidebar open): the full label stays the accessible name. */
const SHORT_FILTER_LABELS: Partial<Record<MissionFilter, string>> = { awaiting: 'Awaiting', review: 'Review' };
const SHORT_GROUP_LABELS: Record<MissionGroupBy, string> = { status: 'By status', project: 'By project', account: 'By account' };

function readGroupBy(): MissionGroupBy {
  try {
    const v = window.localStorage.getItem(GROUP_KEY);
    return v === 'project' || v === 'account' ? v : 'status';
  } catch {
    return 'status';
  }
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/**
 * The shell: which view shows (the owner's pick, or `?view=` for one visit), and the toggle both toolbars carry. The inbox model is
 * built here so the toggle can count what needs the owner from the board too.
 */
export function MissionControlView() {
  const [view, setView] = useState<MissionView>(() => readMissionView(useUiStore.getState().query));
  const model = useInboxModel();
  const choose = (v: MissionView) => {
    setView(v);
    writeMissionView(v);
  };
  const toggle = <MissionViewToggle view={view} needs={model.needsCount} onChange={choose} />;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg" data-testid="mission-control" data-view={view}>
      {view === 'board' ? <MissionBoardView toggle={toggle} /> : <MissionInboxView toggle={toggle} model={model} onShowBoard={() => choose('board')} />}
    </div>
  );
}

export function MissionBoardView({ toggle }: { toggle: ReactNode }) {
  const summaries = useProjectsStore((s) => s.summaries);
  const projects = useProjectsStore((s) => s.projects);
  const status = useProjectsStore((s) => s.status.summaries);
  const error = useProjectsStore((s) => s.errors.summaries);
  const selectedProjectId = useProjectsStore((s) => s.selectedProjectId);
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const ui = useUiStore.getState;

  const [filter, setFilter] = useState<MissionFilter>('all');
  const [groupBy, setGroupByState] = useState<MissionGroupBy>(readGroupBy);
  const [syncedAt, setSyncedAt] = useState(() => Date.now());
  const now = useNow(1000);

  useEffect(() => {
    if (useProjectsStore.getState().status.summaries === 'idle') void useProjectsStore.getState().loadSummaries();
  }, []);
  // The cards' "N files · +a −d" follow their folders while Mission Control is open (the statuses loaded here update summaries in main).
  useGitWatches(summaries.map((s) => s.conversation.cwd));
  useEffect(() => {
    setSyncedAt(Date.now());
  }, [summaries]);

  const setGroupBy = (g: MissionGroupBy) => {
    setGroupByState(g);
    try {
      window.localStorage.setItem(GROUP_KEY, g);
    } catch {
      /* per-run preference only */
    }
  };

  const counts = useMemo(() => missionCounts(summaries), [summaries]);
  const columns = useMemo(() => groupMission(summaries, { groupBy, filter, projects, accounts }), [summaries, groupBy, filter, projects, accounts]);
  const alerts = useMemo(() => accountAlerts(accounts, usage, now), [accounts, usage, now]);
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? 'Unknown project';
  const newSession = (projectId?: string) => ui().openNewSession({ projectId: projectId ?? selectedProjectId });

  const loading = (status === 'loading' || status === 'idle') && summaries.length === 0;

  // The filter tabs scroll (hidden scrollbar, faded edge) so the group menu and New session always stay in view.
  const filtersRef = useRef<HTMLDivElement>(null);
  const filterEdges = useOverflowEdges(filtersRef);
  const boardRef = useRef<HTMLDivElement>(null);
  const boardEdges = useOverflowEdges(boardRef, [loading, columns.length]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg" data-testid="mission-board-view">
      <div className="@container/toolbar flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4" data-testid="mission-toolbar">
        <div
          ref={filtersRef}
          className="flex min-w-0 flex-1 items-center gap-2.5 overflow-x-auto scrollbar-none"
          style={fadeMaskStyle(filterEdges, 20)}
          data-testid="mission-filters"
        >
        <BackButton className="ml-0" />
        {toggle}
        <div role="radiogroup" aria-label="Filter sessions" className="flex shrink-0 items-center gap-0.5 rounded-input border border-border bg-surface p-0.5">
          {MISSION_FILTERS.map((f) => {
            const on = f === filter;
            return (
              <button
                key={f}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setFilter(f)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                  e.preventDefault();
                  const i = MISSION_FILTERS.indexOf(filter);
                  const next = MISSION_FILTERS[(i + (e.key === 'ArrowRight' ? 1 : -1) + MISSION_FILTERS.length) % MISSION_FILTERS.length]!;
                  setFilter(next);
                  (e.currentTarget.parentElement?.querySelector(`[data-filter="${next}"]`) as HTMLElement | null)?.focus();
                }}
                tabIndex={on ? 0 : -1}
                data-filter={f}
                className={cn(
                  'inline-flex h-[26px] items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] whitespace-nowrap transition-colors duration-150 ease-out',
                  on ? 'bg-surface-3 font-semibold text-text' : 'font-medium text-text-2 hover:bg-surface-2 hover:text-text',
                )}
              >
                {SHORT_FILTER_LABELS[f] ? (
                  <>
                    <span className="@max-[900px]/toolbar:hidden">{f === 'all' ? 'All' : MISSION_STATUS_LABELS[f]}</span>
                    <span aria-hidden className="hidden @max-[900px]/toolbar:inline">{SHORT_FILTER_LABELS[f]}</span>
                  </>
                ) : (
                  f === 'all' ? 'All' : MISSION_STATUS_LABELS[f]
                )}
                <span className={cn('font-mono text-[10px] tabular', on ? 'text-text-2' : 'text-text-4')}>{counts[f]}</span>
              </button>
            );
          })}
        </div>
        </div>
        <div className="flex shrink-0 items-center gap-2.5" data-testid="mission-toolbar-actions">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={MISSION_GROUP_LABELS[groupBy]}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control border border-border px-[9px] text-[11.5px] whitespace-nowrap transition-colors duration-150 hover:border-border-strong hover:bg-surface-2',
                TEXT_MUTED,
              )}
            >
              <span className="@max-[900px]/toolbar:hidden">{MISSION_GROUP_LABELS[groupBy]}</span>
              <span aria-hidden className="hidden @max-[900px]/toolbar:inline">{SHORT_GROUP_LABELS[groupBy]}</span>
              <ChevronDown size={12} aria-hidden className="text-text-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[180px]">
            {(['status', 'project', 'account'] as const).map((g) => (
              <DropdownMenuItem key={g} checked={g === groupBy} onSelect={() => setGroupBy(g)}>
                {MISSION_GROUP_LABELS[g]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="primary"
          size="sm"
          icon={Plus}
          shortcut={shortcutGlyph('newSession')}
          onClick={() => newSession()}
          className="[&>span[aria-hidden]]:@max-[900px]/toolbar:hidden"
          data-testid="mission-new-session"
        >
          New session
        </Button>
        </div>
      </div>

      {loading ? (
        <BoardSkeleton />
      ) : status === 'error' && summaries.length === 0 ? (
        <EmptyState
          className="flex-1"
          icon={CircleAlert}
          tone="error"
          title="Couldn't load sessions"
          action={<Button variant="secondary" icon={RotateCw} onClick={() => void useProjectsStore.getState().loadSummaries()}>Try again</Button>}
        >
          <span className="selectable">{error}</span>
        </EmptyState>
      ) : summaries.length === 0 ? (
        <EmptyState
          className="flex-1"
          icon={LayoutGrid}
          title="No sessions yet"
          action={projects.length ? <Button variant="primary" icon={Plus} onClick={() => newSession()}>New session</Button> : <Button variant="primary" onClick={() => ui().setNewWorkspaceOpen(true)}>Add project</Button>}
        >
          Sessions from every project show up here, grouped by what they need from you.
        </EmptyState>
      ) : (
        <div ref={boardRef} className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4" style={fadeMaskStyle(boardEdges, 36)} data-testid="mission-board">
          {columns.map((col) => (
            <Column
              key={col.key}
              column={col}
              accounts={accounts}
              now={now}
              projectName={projectName}
              onNew={() => newSession(col.projectId)}
              onOpen={(id) => ui().navigate({ name: 'session', conversationId: id, tab: 'chat' })}
            />
          ))}
          {columns.length === 0 && (
            <p className="m-auto text-[12.5px] text-text-3">{filter === 'all' ? 'No sessions.' : `No ${MISSION_STATUS_LABELS[filter].toLowerCase()} sessions.`}</p>
          )}
        </div>
      )}

      {/* Narrow widths give way in order: the worktrees/synced note, then the second alert (as "+N more"), then the sessions line
          truncates; the alerts keep a readable floor. */}
      <footer className="@container/status flex h-8 shrink-0 items-center gap-3.5 overflow-hidden border-t border-border bg-surface px-4 text-[11px] whitespace-nowrap" data-testid="mission-status">
        <span className="inline-flex min-w-[64px] shrink-[4] items-center gap-1.5 text-text-2" title={sessionsLine(summaries, projects.length)}>
          <Layers size={12} aria-hidden className="shrink-0" />
          <span className="truncate">{sessionsLine(summaries, projects.length)}</span>
        </span>
        {counts.running > 0 && (
          <span className={cn('inline-flex shrink-0 items-center gap-1.5', RUNNING_TIME)}>
            <CirclePlay size={12} aria-hidden />
            {counts.running} running
          </span>
        )}
        {counts.awaiting > 0 && (
          <button type="button" onClick={() => setFilter('awaiting')} className="inline-flex shrink-0 items-center gap-1.5 rounded-chip text-warning hover:underline">
            <CircleAlert size={12} aria-hidden />
            {counts.awaiting} waiting on you
          </button>
        )}
        <span className="min-w-0 flex-1" />
        <MissionAlerts alerts={alerts} />
        <span aria-hidden className={cn('h-3 w-px shrink-0 bg-border @max-[1000px]/status:hidden', alerts.length === 0 && 'hidden')} />
        <span className="shrink-0 font-mono text-[10px] text-text-4 @max-[1000px]/status:hidden">
          {worktreesLine(summaries)} · synced {new Date(syncedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
        </span>
      </footer>
    </div>
  );
}

interface ColumnProps {
  column: MissionColumn;
  accounts: readonly Account[];
  now: number;
  projectName(id: string): string;
  onNew(): void;
  onOpen(conversationId: string): void;
}

function Column({ column, accounts, now, projectName, onNew, onOpen }: ColumnProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex max-w-[420px] min-w-[240px] flex-1 basis-0 flex-col gap-2" data-testid="mission-column">
      <div className="flex h-7 shrink-0 items-center gap-2 px-1">
        <span
          aria-hidden
          className={cn('size-[7px] shrink-0 rounded-full', column.status ? STATUS_DOT[column.status] : !column.color && 'bg-text-4')}
          style={column.color && !column.status ? { backgroundColor: column.color } : undefined}
        />
        <h2 id={headingId} className={cn('min-w-0 flex-1 truncate text-[11.5px] font-bold tracking-[0.3px]', TEXT_MUTED, column.kind === 'account' && 'font-mono font-semibold tracking-normal')}>
          {column.title}
        </h2>
        <span className="font-mono text-[10.5px] text-text-4 tabular">{column.items.length}</span>
        <IconButton icon={Plus} label={column.projectId ? `New session in ${column.title}` : 'New session'} size="xs" onClick={onNew} className="text-text-4" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pb-2">
        {column.items.map((s) => (
          <SessionCard
            key={s.conversation.id}
            summary={s}
            account={accounts.find((a) => a.id === missionAccountId(s))}
            now={now}
            projectName={projectName(s.conversation.projectId)}
            onOpen={() => onOpen(s.conversation.id)}
          />
        ))}
        {column.items.length === 0 && (
          <div className="flex h-[74px] items-center justify-center rounded-card border border-dashed border-border-soft text-[11.5px] text-text-4">
            Nothing here
          </div>
        )}
      </div>
    </section>
  );
}

export interface SessionCardProps {
  summary: SessionSummary;
  account?: Account;
  now: number;
  projectName: string;
  onOpen(): void;
}

/** C HnVxs session card: 2.5 px account-colour spine, title + time, project · mono branch, activity line, AccountTag + file stats. */
export function SessionCard({ summary, account, now, projectName, onOpen }: SessionCardProps) {
  const s = summary;
  const idle = s.status === 'idle';
  const activity = activityLine(s);
  const agents = s.backgroundTasks?.running ?? 0;
  const mode = effectiveModeFor(providerOfSession(s.live, s.conversation, account), s.live?.permissionMode ?? s.conversation.permissionMode);
  const modeBadge = permissionModeBadge(mode);
  const changes = s.changes && s.changes.files > 0 ? `${s.changes.files} ${s.changes.files === 1 ? 'file' : 'files'} · +${s.changes.additions} ${MINUS}${s.changes.deletions}` : '';
  const stats = s.status === 'awaiting' && s.activity?.kind === 'question' ? 'paused on question' : changes;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${s.conversation.title}, ${projectName}, ${MISSION_STATUS_LABELS[s.status]}${modeBadge ? `, ${modeBadge.label} mode` : ''}${account ? `, ${account.alias}` : ''}`}
      data-testid="mission-card"
      data-conversation-id={s.conversation.id}
      className={cn(
        'group flex w-full shrink-0 overflow-hidden rounded-card border text-left transition-colors duration-150 ease-out',
        idle ? 'bg-tool-card' : 'bg-surface',
        s.status === 'awaiting' ? 'border-[color-mix(in_srgb,var(--mux-warning)_24%,var(--mux-border))] hover:border-[color-mix(in_srgb,var(--mux-warning)_40%,var(--mux-border))]' : 'border-border-soft hover:border-border-strong light:border-border light:hover:border-border-strong',
        'hover:bg-surface-2',
      )}
    >
      <span aria-hidden className="w-[2.5px] shrink-0 self-stretch" style={{ backgroundColor: account?.color ?? 'var(--mux-border-strong)' }} />
      <span className="flex min-w-0 flex-1 flex-col gap-[7px] px-[11px] py-[9px]">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn('min-w-0 flex-1 truncate text-[12.5px] font-semibold', idle ? TEXT_MUTED : 'text-text')}>{s.conversation.title}</span>
          <span className={cn('shrink-0 font-mono text-[10px] tabular', s.status === 'running' ? RUNNING_TIME : 'text-text-4')}>{cardTime(s, now)}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 text-[10.5px] text-text-3">{projectName}</span>
          {s.branch && (
            <>
              <span aria-hidden className="text-[10.5px] text-border-strong">·</span>
              <span className="min-w-0 truncate font-mono text-[10px] text-text-4">{s.branch}</span>
            </>
          )}
        </span>
        {activity && (
          <span className={cn('flex h-6 min-w-0 items-center gap-[7px] rounded-chip px-2', activity.box)}>
            <activity.icon size={11} aria-hidden className={cn('shrink-0', activity.iconClass)} />
            <span className={cn('min-w-0 truncate', activity.mono ? 'font-mono text-[10.5px]' : 'text-[11px]', activity.textClass)}>{activity.text}</span>
          </span>
        )}
        <span className="flex min-w-0 items-center gap-2">
          {account ? <AccountTag account={account} /> : <span className="text-[10px] text-text-4">no account</span>}
          {modeBadge && <PermissionModeBadge mode={mode} pending={s.live?.permissionModePending} iconOnly />}
          {agents > 0 && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-chip bg-surface-2 px-1.5 py-0.5 text-[9.5px] font-medium text-text-3"
              title={`${agents} background ${agents === 1 ? 'agent' : 'agents'} running`}
              data-testid="mission-agents"
            >
              <Bot size={10} strokeWidth={2} aria-hidden />
              {agents}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-right font-mono text-[9.5px] text-text-4">{stats}</span>
        </span>
      </span>
    </button>
  );
}

interface ActivityLine {
  icon: ComponentType<LucideProps>;
  text: string;
  mono: boolean;
  box: string;
  iconClass: string;
  textClass: string;
}

/** The mono activity line: spinner + tool, "! question", "✓ finished …", limit or error. Idle cards only show errors and limits. */
function activityLine(s: SessionSummary): ActivityLine | null {
  const a = s.activity;
  if (!a) return s.status === 'running' ? { icon: Loader, text: 'working…', mono: true, box: 'bg-success/[0.06]', iconClass: 'animate-spin text-success', textClass: 'text-success-text' } : null;
  switch (a.kind) {
    case 'tool':
      if (s.status !== 'running') return null;
      return { icon: Loader, text: a.text, mono: true, box: 'bg-success/[0.06]', iconClass: 'animate-spin [animation-duration:2s] text-success', textClass: 'text-[color-mix(in_srgb,var(--mux-success-text)_80%,var(--mux-text-3))]' };
    case 'question':
      return { icon: CircleAlert, text: a.text, mono: false, box: 'bg-warning-soft', iconClass: 'text-warning', textClass: 'text-[color-mix(in_srgb,var(--mux-warning-text)_70%,var(--mux-text))]' };
    case 'limited':
      return { icon: Hourglass, text: a.text, mono: true, box: 'bg-warning-soft', iconClass: 'text-warning', textClass: 'text-warning-text' };
    case 'error':
      return { icon: OctagonAlert, text: a.text, mono: true, box: 'bg-error-soft', iconClass: 'text-error', textClass: 'text-error-text' };
    case 'finished':
      if (s.status === 'idle') return null;
      return { icon: Check, text: a.text, mono: true, box: 'bg-purple/[0.05]', iconClass: 'text-purple', textClass: 'text-purple-text' };
  }
}

function BoardSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 gap-3 p-4" aria-busy="true" aria-label="Loading sessions">
      {[3, 1, 2, 4].map((n, i) => (
        <div key={i} className="flex max-w-[420px] min-w-[240px] flex-1 basis-0 flex-col gap-2">
          <Skeleton height={14} width="45%" className="mx-1 my-[7px]" />
          {Array.from({ length: n }, (_, j) => (
            <Skeleton key={j} height={98} rounded="md" />
          ))}
        </div>
      ))}
    </div>
  );
}
