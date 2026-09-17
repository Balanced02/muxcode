// Routines page (DESIGN §6.11 · ARCHITECTURE §6, §5.17): saved prompts MuxCode runs on a schedule while it is open, one new session per run
// (like Claude Code Desktop's scheduled tasks). One card per routine: its schedule in words, project · account, next run, the Active switch,
// Run now and a menu (Edit, Delete), then its latest run and the run history with links to the sessions.

import { CalendarClock, ChevronDown, CircleAlert, CircleCheck, CircleSlash, MoreHorizontal, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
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

const TRIGGER_LABEL: Record<RoutineRun['trigger'], string> = { schedule: 'Scheduled', catchup: 'Caught up', manual: 'Run now' };

export function RoutinesView() {
  const routines = useRoutinesStore((s) => s.routines);
  const status = useRoutinesStore((s) => s.status);
  const load = useRoutinesStore((s) => s.load);
  const remove = useRoutinesStore((s) => s.remove);
  const [editing, setEditing] = useState<{ routine?: RoutineView } | null>(null);
  const [deleting, setDeleting] = useState<RoutineView | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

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

        {routines.length === 0 && status !== 'loading' ? (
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
              <RoutineCard key={r.id} routine={r} onEdit={() => setEditing({ routine: r })} onDelete={() => setDeleting(r)} />
            ))}
          </div>
        )}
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

function RoutineCard({ routine: r, onEdit, onDelete }: { routine: RoutineView; onEdit(): void; onDelete(): void }) {
  const update = useRoutinesStore((s) => s.update);
  const runNow = useRoutinesStore((s) => s.runNow);
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === r.projectId));
  const account = useAccountsStore((s) => s.accounts.find((a) => a.id === r.accountId));
  const [running, setRunning] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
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

      {last && (
        <div className="flex flex-col gap-1.5 pl-11">
          <div className="flex min-w-0 items-center gap-2">
            <RunLine run={last} />
            {r.runs.length > 1 && (
              <button
                type="button"
                onClick={() => setHistoryOpen((o) => !o)}
                aria-expanded={historyOpen}
                className="ml-auto flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-text-3 hover:text-text"
              >
                History ({r.runs.length})
                <ChevronDown size={12} aria-hidden className={cn('transition-transform duration-150', historyOpen && 'rotate-180')} />
              </button>
            )}
          </div>
          {historyOpen && (
            <ul className="flex flex-col gap-1 border-t border-border-soft pt-1.5" aria-label={`Runs of ${r.name}`}>
              {r.runs.slice(1).map((run) => (
                <li key={run.id}><RunLine run={run} /></li>
              ))}
            </ul>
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
