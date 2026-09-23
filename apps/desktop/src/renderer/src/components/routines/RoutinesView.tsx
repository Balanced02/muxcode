// Routines page (DESIGN §6.11 · ARCHITECTURE §6, §5.17): saved prompts MuxCode runs on a schedule while it is open, one new session per run
// (like Claude Code Desktop's scheduled tasks). Two tabs under the header: Routines (#/routines), one card per routine — its schedule in
// words, project · account, next run, the Active switch, Run now and a menu (Edit, Delete), its latest run and "All runs (N)" — and Runs
// (#/routines/runs, RunsTab), every run of every routine in one list: the sessions routines start are listed there, not under their project.

import { CalendarClock, ChevronRight, CircleAlert, CircleCheck, CircleSlash, History, MoreHorizontal, Pencil, Play, Plus, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { describeSchedule, type RoutineRun, type RoutineView } from '@shared/routines';
import { cn } from '../../lib/cn';
import { formatResetTime } from '../../lib/format';
import { useAccountsStore } from '../../state/accountsStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useRoutinesStore } from '../../state/routinesStore';
import { useUiStore } from '../../state/uiStore';
import { ConfirmDialog } from '../home/ConfirmDialog';
import { BackButton } from '../layout/BackButton';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { EmptyState } from '../ui/Surfaces';
import { RoutineDialog } from './RoutineDialog';
import { RoutineRunsMark } from './RoutineRunsMark';
import { RunsTab } from './RunsTab';
import { TRIGGER_LABEL, buildRunRows, routineRunsActivity, runCountsByRoutine, type RoutineRunsActivity } from './routinesModel';

type PageTab = 'routines' | 'runs';
const PAGE_TABS: readonly PageTab[] = ['routines', 'runs'];
const TAB_META: Record<PageTab, { label: string; icon: LucideIcon }> = {
  routines: { label: 'Routines', icon: CalendarClock },
  runs: { label: 'Runs', icon: History },
};

export function RoutinesView() {
  const routines = useRoutinesStore((s) => s.routines);
  const status = useRoutinesStore((s) => s.status);
  const load = useRoutinesStore((s) => s.load);
  const remove = useRoutinesStore((s) => s.remove);
  const summaries = useProjectsStore((s) => s.summaries);
  const summariesStatus = useProjectsStore((s) => s.status.summaries);
  const route = useUiStore((s) => s.route);
  const navigate = useUiStore((s) => s.navigate);
  const [editing, setEditing] = useState<{ routine?: RoutineView } | null>(null);
  const [deleting, setDeleting] = useState<RoutineView | null>(null);

  useEffect(() => {
    void load();
    if (useProjectsStore.getState().status.summaries === 'idle') void useProjectsStore.getState().loadSummaries();
  }, [load]);

  const tab: PageTab = route.name === 'routines' && route.tab === 'runs' ? 'runs' : 'routines';
  // Like the session tabs: a tab change is a new history entry, but not a place Back returns to (uiStore.setLocation).
  const setTab = (t: PageTab) => navigate(t === 'runs' ? { name: 'routines', tab: 'runs' } : { name: 'routines' });
  // The rows join run records with the session summaries: until those have loaded (or when they failed with nothing loaded), a started
  // run can't be told from one whose session was archived, so the Runs tab waits and the run counts stay hidden (DESIGN §6.11).
  const summariesReady = summariesStatus === 'ready' || summaries.length > 0;
  const rows = useMemo(() => buildRunRows({ routines, summaries, summariesReady }), [routines, summaries, summariesReady]);
  const runCounts = useMemo(() => (summariesReady ? runCountsByRoutine(rows) : new Map<string, number>()), [rows, summariesReady]);
  const activity = useMemo(() => routineRunsActivity(summaries), [summaries]);
  const showRuns = (routineId: string) => {
    useRoutinesStore.getState().setRunsFilter(routineId);
    setTab('runs');
  };

  const active = routines.filter((r) => r.enabled).length;
  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="routines-view">
      <div className="flex w-full flex-col gap-5 p-7">
        <BackButton className="-mb-2 self-start" />
        <header className="flex items-center gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
            <h1 className="type-page-title">Routines</h1>
            <p className="text-[12.5px] text-text-2">
              {routines.length
                ? `${active} active of ${routines.length} · MuxCode runs them while it's open, each run in a new session`
                : "Prompts MuxCode runs on a schedule while it's open, each run in a new session"}
            </p>
          </div>
          <Button variant="primary" icon={Plus} onClick={() => setEditing({})} data-testid="routine-new">
            New routine
          </Button>
        </header>

        <PageTabs
          tab={tab}
          onTabChange={setTab}
          counts={{ routines: routines.length, runs: summariesReady ? rows.live.length + rows.earlier.length : 0 }}
          activity={activity}
        />

        <div role="tabpanel" id="routines-tabpanel" aria-labelledby={`routines-tab-${tab}`} className="flex flex-col">
          {tab === 'runs' ? (
            status === 'loading' && routines.length === 0 ? null : (
              <RunsTab routines={routines} rows={rows} summariesReady={summariesReady} onNewRoutine={() => setEditing({})} />
            )
          ) : routines.length === 0 && status !== 'loading' ? (
            <EmptyState
              icon={CalendarClock}
              title="No routines yet"
              action={<Button variant="primary" icon={Plus} onClick={() => setEditing({})}>New routine</Button>}
            >
              Save a prompt and when to run it — every weekday at 9:00 AM, every hour, or on a cron schedule. A slot missed while MuxCode was closed
              runs once when it opens again.
            </EmptyState>
          ) : (
            <div className="flex flex-col gap-3">
              {routines.map((r) => (
                <RoutineCard
                  key={r.id}
                  routine={r}
                  runCount={runCounts.get(r.id) ?? 0}
                  onEdit={() => setEditing({ routine: r })}
                  onDelete={() => setDeleting(r)}
                  onShowRuns={() => showRuns(r.id)}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <RoutineDialog open={!!editing} routine={editing?.routine} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete “${deleting?.name ?? ''}”?`}
        confirmLabel="Delete routine"
        tone="danger"
        onConfirm={async () => {
          if (deleting && !(await remove(deleting.id))) throw new Error("Couldn't delete the routine");
        }}
      >
        It won't run again. Sessions from earlier runs stay.
      </ConfirmDialog>
    </div>
  );
}

/** The page-level tab strip: the session toolbar's tab look (DESIGN §5) with ←/→, Home and End; Runs carries the live mark. */
function PageTabs({ tab, onTabChange, counts, activity }: {
  tab: PageTab; onTabChange(tab: PageTab): void; counts: Record<PageTab, number>; activity: RoutineRunsActivity;
}) {
  const refs = useRef<Partial<Record<PageTab, HTMLButtonElement | null>>>({});
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = PAGE_TABS.indexOf(tab);
    let next: PageTab | undefined;
    if (e.key === 'ArrowRight') next = PAGE_TABS[(i + 1) % PAGE_TABS.length];
    else if (e.key === 'ArrowLeft') next = PAGE_TABS[(i - 1 + PAGE_TABS.length) % PAGE_TABS.length];
    else if (e.key === 'Home') next = PAGE_TABS[0];
    else if (e.key === 'End') next = PAGE_TABS.at(-1);
    if (!next) return;
    e.preventDefault();
    onTabChange(next);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label="Routines views" className="flex items-center gap-1 border-b border-border pb-2" onKeyDown={onKeyDown}>
      {PAGE_TABS.map((t) => {
        const { label, icon: Icon } = TAB_META[t];
        const selected = t === tab;
        const count = counts[t];
        return (
          <button
            key={t}
            ref={(el) => {
              refs.current[t] = el;
            }}
            type="button"
            role="tab"
            id={`routines-tab-${t}`}
            aria-selected={selected}
            aria-controls="routines-tabpanel"
            tabIndex={selected ? 0 : -1}
            onClick={() => onTabChange(t)}
            data-testid={`routines-tab-${t}`}
            className={cn(
              'inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-[7px] px-[9px] text-[12px] leading-none transition-colors duration-150',
              selected
                ? 'bg-surface-3 font-semibold text-text'
                : 'font-medium text-[color-mix(in_srgb,var(--mux-text-2)_90%,var(--mux-text-3))] hover:bg-surface-2 hover:text-text',
            )}
          >
            <Icon size={13} strokeWidth={2} aria-hidden className={selected ? 'text-text' : 'text-text-3'} />
            <span>{label}</span>
            {count > 0 && <span className="font-mono text-[10px] font-normal text-text-4 tabular">{count}</span>}
            {t === 'runs' && <RoutineRunsMark activity={activity} />}
          </button>
        );
      })}
    </div>
  );
}

function RoutineCard({ routine: r, runCount, onEdit, onDelete, onShowRuns }: {
  routine: RoutineView; runCount: number; onEdit(): void; onDelete(): void; onShowRuns(): void;
}) {
  const update = useRoutinesStore((s) => s.update);
  const runNow = useRoutinesStore((s) => s.runNow);
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === r.projectId));
  const account = useAccountsStore((s) => s.accounts.find((a) => a.id === r.accountId));
  const [running, setRunning] = useState(false);
  const last = r.runs[0];

  const nextLine = !r.enabled ? 'Paused' : r.schedule.kind === 'manual' ? 'Runs when you press Run now' : r.nextRunAt !== undefined ? `Next run ${formatResetTime(r.nextRunAt)}` : 'No upcoming run';

  return (
    <article className="flex flex-col gap-3 rounded-card border border-border bg-surface px-4 py-3.5 light:shadow-card" data-testid="routine" aria-label={r.name}>
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[9px] bg-surface-2', r.enabled ? 'text-primary' : 'text-text-4')}>
          <CalendarClock size={16} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13.5px] font-semibold text-text">{r.name}</span>
            {!r.enabled && <Badge tone="neutral">Paused</Badge>}
          </div>
          <p className="truncate text-[12px] text-text-3" title={r.prompt}>{r.prompt.split('\n', 1)[0]}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Switch
            checked={r.enabled}
            onCheckedChange={(on) => void update(r.id, { enabled: on })}
            aria-label={r.enabled ? `Pause ${r.name}` : `Resume ${r.name}`}
          />
          <Button
            variant="secondary"
            size="sm"
            icon={Play}
            disabled={running}
            onClick={async () => {
              setRunning(true);
              await runNow(r.id);
              setRunning(false);
            }}
          >
            Run now
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={`More actions for ${r.name}`} className="flex size-7 items-center justify-center rounded-control text-text-3 hover:bg-surface-hover hover:text-text">
                <MoreHorizontal size={15} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem icon={Pencil} onSelect={onEdit}>Edit</DropdownMenuItem>
              <DropdownMenuItem icon={Trash2} destructive onSelect={onDelete}>Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-11 text-[11.5px] text-text-3">
        <span className="font-medium text-text-2">{describeSchedule(r.schedule)}</span>
        <span>{[project?.name ?? 'Removed project', account?.alias ?? 'Removed account'].join(' · ')}</span>
        <span data-testid="routine-next">{nextLine}</span>
      </div>

      {(last || runCount > 0) && (
        <div className="flex min-w-0 items-center gap-2 pl-11">
          {last && <RunLine run={last} />}
          {runCount > 0 && (
            <button
              type="button"
              onClick={onShowRuns}
              data-testid="routine-all-runs"
              className="ml-auto flex shrink-0 items-center gap-0.5 text-[11.5px] font-medium text-text-3 hover:text-text"
            >
              All runs ({runCount})
              <ChevronRight size={12} aria-hidden />
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function RunLine({ run }: { run: RoutineRun }) {
  const navigate = useUiStore((s) => s.navigate);
  const Icon = run.status === 'started' ? CircleCheck : run.status === 'skipped' ? CircleSlash : CircleAlert;
  const tone = run.status === 'started' ? 'text-success' : run.status === 'skipped' ? 'text-text-4' : 'text-error';
  const verb = run.status === 'started' ? 'Started' : run.status === 'skipped' ? 'Skipped' : "Didn't start";
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-text-3" data-testid="routine-run">
      <Icon size={12} aria-hidden className={cn('shrink-0', tone)} />
      <span className="shrink-0 text-text-2">{verb}</span>
      <span className="shrink-0">{formatResetTime(run.at)} · {TRIGGER_LABEL[run.trigger]}</span>
      {run.reason && <span className="min-w-0 truncate" title={run.reason}>· {run.reason}</span>}
      {run.conversationId && (
        <button
          type="button"
          onClick={() => navigate({ name: 'session', conversationId: run.conversationId!, tab: 'chat' })}
          className="shrink-0 font-medium text-primary hover:underline"
        >
          Open session
        </button>
      )}
    </span>
  );
}
