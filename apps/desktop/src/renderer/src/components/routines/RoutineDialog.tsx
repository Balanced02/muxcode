// New / Edit routine (DESIGN §6.11 · ARCHITECTURE §6, §5.17): name, instructions, project, account, model, permission mode and a schedule —
// the Claude Code Desktop presets (Manual, Hourly, Daily, Weekdays, Weekly) plus a 5-field local-time cron — with the schedule in words and
// its next run as a live preview. The project can also be a folder that is not a project yet (a recent repository, or one chosen with
// the folder picker), added through projects.add only when the routine is created or saved, or a repository cloned through the New
// project dialog stacked on this one (locked to cloning). While a save runs the dialog can't be dismissed.

import { FolderOpen, GitBranch } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { basename } from '@shared/mentions';
import type { PermissionMode } from '@shared/models';
import { DEFAULT_MODES, MODE_META } from '@shared/permissionModes';
import { routineAccountUnavailable } from '@shared/providers';
import { describeSchedule, nextRunAfter, scheduleError, type RoutineInput, type RoutineSchedule, type RoutineView } from '@shared/routines';
import { api, errorMessage } from '../../lib/api';
import { formatResetTime, tildify } from '../../lib/format';
import { listedModelValue } from '@shared/modelNames';
import { modelOptionName } from '../../lib/models';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useRoutinesStore } from '../../state/routinesStore';
import { NewWorkspaceDialog } from '../home/NewWorkspaceDialog';
import { addProjectPath } from '../home/projectActions';
import { Button } from '../ui/Button';
import { SegmentedControl } from '../ui/Controls';
import { Dialog } from '../ui/Dialog';
import { InputField, TextArea } from '../ui/InputField';
import { Select, type SelectOption } from '../ui/Select';

type Kind = RoutineSchedule['kind'];
const KINDS: { value: Kind; label: string }[] = [
  { value: 'manual', label: 'Manual' }, { value: 'hourly', label: 'Hourly' }, { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' }, { value: 'weekly', label: 'Weekly' }, { value: 'cron', label: 'Cron' },
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ACCOUNT_DEFAULT_MODEL = '__account_default__';
// Project select values that are not project ids: a folder to add (`folder:<path>`) and the two actions.
const FOLDER = 'folder:';
const CHOOSE_FOLDER = '__choose_folder__';
const CLONE_REPO = '__clone_repo__';
/** "On this Mac" lists at most this many folders. */
const MAX_FOLDERS = 8;

interface Form {
  name: string; prompt: string; accountId: string; model: string; permissionMode: PermissionMode; enabled: boolean;
  /** The routine's project, or '' while `newProjectPath` holds a folder that becomes a project on Create / Save. */
  projectId: string; newProjectPath: string;
  kind: Kind; time: string; minute: string; weekday: string; expression: string;
}

const samePath = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

function scheduleOf(f: Form): RoutineSchedule {
  switch (f.kind) {
    case 'manual': return { kind: 'manual' };
    case 'hourly': return { kind: 'hourly', minute: f.minute.trim() === '' ? Number.NaN : Number(f.minute) };
    case 'daily': return { kind: 'daily', time: f.time };
    case 'weekdays': return { kind: 'weekdays', time: f.time };
    case 'weekly': return { kind: 'weekly', time: f.time, weekday: Number(f.weekday) };
    case 'cron': return { kind: 'cron', expression: f.expression };
  }
}

export interface RoutineDialogProps {
  open: boolean;
  /** The routine to edit; none: a new one. */
  routine?: RoutineView;
  onClose(): void;
}

export function RoutineDialog({ open, routine, onClose }: RoutineDialogProps) {
  const projects = useProjectsStore((s) => s.projects);
  const recentRepos = useProjectsStore((s) => s.recentRepos);
  const accounts = useAccountsStore((s) => s.accounts);
  const settings = useAppStore((s) => s.settings);
  const home = useAppStore((s) => s.appInfo?.home);
  const create = useRoutinesStore((s) => s.create);
  const update = useRoutinesStore((s) => s.update);
  const [form, setForm] = useState<Form>();
  const [busy, setBusy] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const projectTrigger = useRef<HTMLButtonElement>(null);
  /** Bumped when the dialog closes or switches routine: a save still awaiting then must not touch the form, `busy` or onClose. */
  const generation = useRef(0);

  // A fresh form each time the dialog opens: the routine's values, or sensible defaults for a new one.
  useEffect(() => {
    if (!open) return;
    const s = routine?.schedule;
    const project = projects.find((p) => p.id === routine?.projectId) ?? projects[0];
    setForm({
      name: routine?.name ?? '', prompt: routine?.prompt ?? '',
      projectId: project?.id ?? '', newProjectPath: '',
      // Never a Grok account by default: no routine runs on one (routineAccountUnavailable), whatever a stored default names.
      accountId: routine?.accountId ?? [project?.defaultAccountId, settings?.defaultAccountId]
        .find((id) => !!id && !routineAccountUnavailable(accounts.find((a) => a.id === id)))
        ?? accounts.find((a) => !routineAccountUnavailable(a))?.id ?? '',
      model: routine?.model ?? ACCOUNT_DEFAULT_MODEL,
      permissionMode: routine?.permissionMode ?? settings?.defaultPermissionMode ?? 'default',
      enabled: routine?.enabled ?? true,
      kind: s?.kind ?? 'weekdays',
      time: s && 'time' in s ? s.time : '09:00',
      minute: s?.kind === 'hourly' ? String(s.minute) : '0',
      weekday: s?.kind === 'weekly' ? String(s.weekday) : '1',
      expression: s?.kind === 'cron' ? s.expression : '0 9 * * 1-5',
    });
    setBusy(false);
    setCloneOpen(false);
    // The "On this Mac" folders: the repositories found under the project folders (Settings), loaded once.
    const repos = useProjectsStore.getState();
    if (repos.status.recentRepos === 'idle' || repos.status.recentRepos === 'error') void repos.loadRecentRepos();
    return () => {
      generation.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on open: later list updates must not reset what is being typed
  }, [open, routine?.id]);

  const schedule = useMemo(() => (form ? scheduleOf(form) : undefined), [form]);
  const problem = schedule ? scheduleError(schedule) : undefined;
  const account = accounts.find((a) => a.id === form?.accountId);
  // The row the stored model is, as every other model surface names it (@shared/modelNames): a routine saved as `opus[1m]` before CLI
  // 2.1.283 renamed that row shows as "Opus", not as a raw "opus[1m]" beside it. A model the list lacks is its own option, as typed.
  const shownModel = !form || form.model === ACCOUNT_DEFAULT_MODEL ? ACCOUNT_DEFAULT_MODEL : listedModelValue(account?.models, form.model);
  const next = schedule && !problem ? nextRunAfter(schedule, Date.now()) : undefined;

  if (!form || !schedule) return null;
  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const valid = form.name.trim() !== '' && form.prompt.trim() !== '' && (!!form.projectId || !!form.newProjectPath) && !!form.accountId && !problem;
  const modes = [...DEFAULT_MODES, ...(settings?.allowBypassPermissions || form.permissionMode === 'bypassPermissions' ? (['bypassPermissions'] as const) : [])];

  // A folder that already is a project selects it; any other waits in `newProjectPath` until Create / Save.
  const pickFolder = (path: string) => {
    const existing = useProjectsStore.getState().projects.find((p) => samePath(p.path, path));
    set(existing ? { projectId: existing.id, newProjectPath: '' } : { projectId: '', newProjectPath: path });
  };
  const chooseFolder = async () => {
    let dir: string | null;
    try {
      dir = await api.app.pickDirectory();
    } catch (err) {
      useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't open the folder picker", detail: errorMessage(err) });
      return;
    }
    if (dir) pickFolder(dir);   // cancelled: the selection stays
  };

  // Recent repositories that are not projects yet, plus the chosen folder when it is not one of them.
  const recent = recentRepos.map((r) => r.path).filter((path) => !projects.some((p) => samePath(p.path, path)));
  let folders = [...new Set(recent)].slice(0, MAX_FOLDERS);
  if (form.newProjectPath && !folders.includes(form.newProjectPath)) folders = [form.newProjectPath, ...folders.slice(0, MAX_FOLDERS - 1)];
  const projectOptions: SelectOption[] = [
    ...projects.map((p) => ({ value: p.id, label: p.name, textValue: p.name, group: 'Projects' })),
    ...folders.map((path) => ({ value: FOLDER + path, label: basename(path), textValue: basename(path), description: tildify(path, home), group: 'On this Mac' })),
    { value: CHOOSE_FOLDER, label: 'Choose a folder…', textValue: 'Choose a folder…', leading: <FolderOpen size={14} aria-hidden className="shrink-0 text-text-3" />, onSelect: () => void chooseFolder() },
    { value: CLONE_REPO, label: 'Clone a repository…', textValue: 'Clone a repository…', leading: <GitBranch size={14} aria-hidden className="shrink-0 text-text-3" />, onSelect: () => setCloneOpen(true) },
  ];

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    // Cancel, Esc and outside clicks wait for the save (below); only the parent can close the dialog meanwhile. Then the save stops
    // before its next request, and whatever answers late leaves a reopened form alone.
    const gen = generation.current;
    let projectId = form.projectId;
    if (form.newProjectPath) {
      // Added only now, so Cancel adds nothing. A failure is an error notice and nothing is created; the dialog stays open.
      const project = await addProjectPath(form.newProjectPath);
      if (gen !== generation.current) {
        // The dialog went away meanwhile (only its page can close it now): the folder is in, the routine never will be — say so.
        if (project) {
          useAppStore.getState().pushNotice({
            level: 'warn', message: `Added ${project.name}, but the routine wasn't ${routine ? 'saved' : 'created'}`, detail: 'The dialog closed before it was saved.',
          });
        }
        return;
      }
      if (!project) {
        setBusy(false);
        return;
      }
      projectId = project.id;
      set({ projectId, newProjectPath: '' });   // a retry after a failed save uses the project rather than adding it again
    }
    const input: RoutineInput = {
      name: form.name.trim(), prompt: form.prompt.trim(), projectId, accountId: form.accountId, schedule,
      permissionMode: form.permissionMode, enabled: form.enabled, model: form.model === ACCOUNT_DEFAULT_MODEL ? '' : form.model,
    };
    const saved = routine ? await update(routine.id, input) : await create(input);
    if (gen !== generation.current) return;
    setBusy(false);
    if (saved) onClose();
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => !o && !busy && onClose()}
        title={routine ? 'Edit routine' : 'New routine'}
        description="MuxCode runs it on schedule while the app is open. Each run starts a new session."
        showTitle
        width={560}
        placement="center"
        actions={
          <>
            <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant="primary" disabled={!valid || busy} onClick={() => void save()} data-testid="routine-save">
              {routine ? 'Save' : 'Create routine'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4 px-5 py-4" data-testid="routine-dialog">
          <InputField label="Name" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Morning PR summary" autoFocus />
          <TextArea
            label="Instructions"
            value={form.prompt}
            onChange={(e) => set({ prompt: e.target.value })}
            rows={5}
            placeholder="Summarise the pull requests opened since yesterday and flag anything that needs my review."
            hint="Sent as the first message of each run. Runs can start late (a catch-up), so say what period to look at."
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Project"
              value={form.newProjectPath ? FOLDER + form.newProjectPath : form.projectId}
              onValueChange={(v) => (v.startsWith(FOLDER) ? pickFolder(v.slice(FOLDER.length)) : set({ projectId: v, newProjectPath: '' }))}
              options={projectOptions}
              placeholder="Pick a project"
              contentClassName="max-w-[360px]"
              triggerRef={projectTrigger}
              disabled={busy}   // its actions (pick a folder, clone) must not start while the save uses the project
            />
            <Select
              label="Account"
              value={form.accountId || undefined}
              onValueChange={(v) => set({ accountId: v, model: ACCOUNT_DEFAULT_MODEL })}
              options={accounts.map((a) => {
                // A routine's run is a Claude session (§5.17): a Grok account is listed, disabled with why (main refuses it, §2e).
                const grok = routineAccountUnavailable(a);
                return { value: a.id, label: a.alias, textValue: a.alias, ...(grok ? { disabled: true, description: grok } : {}) };
              })}
              placeholder="Pick an account"
            />
            <Select
              label="Model"
              value={shownModel}
              // Picking the row a stored model already shows keeps the stored string: it is what --model gets (§5.17).
              onValueChange={(v) => { if (v !== shownModel) set({ model: v }); }}
              options={[
                { value: ACCOUNT_DEFAULT_MODEL, label: 'Account default', textValue: 'Account default' },
                ...(account?.models ?? []).filter((m) => m.value !== 'default').map((m) => ({ value: m.value, label: modelOptionName(m), textValue: modelOptionName(m) })),
                ...(shownModel !== ACCOUNT_DEFAULT_MODEL && !account?.models?.some((m) => m.value === shownModel) ? [{ value: form.model, label: form.model }] : []),
              ]}
            />
            <Select
              label="Permission mode"
              value={form.permissionMode}
              onValueChange={(v) => set({ permissionMode: v as PermissionMode })}
              options={modes.map((m) => ({ value: m, label: MODE_META[m].title, textValue: MODE_META[m].title, description: MODE_META[m].description }))}
            />
          </div>
          <div className="-mt-1.5 flex flex-col gap-1 text-[11.5px] leading-snug text-text-3">
            {form.newProjectPath && (
              <p className="truncate" title={tildify(form.newProjectPath, home)} data-testid="routine-new-project">
                “{basename(form.newProjectPath)}” will be added to MuxCode when you {routine ? 'save' : 'create'} the routine.
              </p>
            )}
            <p>A run stops at a permission prompt until you answer it, so pick a mode that lets the routine do its work unattended.</p>
          </div>

          <div className="flex flex-col gap-2" data-testid="routine-schedule">
            <span className="text-[12px] font-medium text-text-2">Schedule</span>
            <SegmentedControl aria-label="Schedule" value={form.kind} onValueChange={(v) => set({ kind: v })} options={KINDS} />
            {(form.kind === 'daily' || form.kind === 'weekdays' || form.kind === 'weekly') && (
              <div className="flex gap-3">
                {form.kind === 'weekly' && (
                  <Select
                    aria-label="Day"
                    className="flex-1"
                    value={form.weekday}
                    onValueChange={(v) => set({ weekday: v })}
                    options={WEEKDAYS.map((d, i) => ({ value: String(i), label: d, textValue: d }))}
                  />
                )}
                <InputField aria-label="Time" className="w-[140px]" type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} />
              </div>
            )}
            {form.kind === 'hourly' && (
              <InputField
                label="At minute"
                className="w-[140px]"
                type="number"
                min={0}
                max={59}
                value={form.minute}
                onChange={(e) => set({ minute: e.target.value })}
              />
            )}
            {form.kind === 'cron' && (
              <InputField
                aria-label="Cron expression"
                mono
                value={form.expression}
                onChange={(e) => set({ expression: e.target.value })}
                placeholder="0 9 * * 1-5"
                hint="5 fields in local time: minute hour day-of-month month day-of-week (e.g. */30 * * * * for every 30 minutes)"
              />
            )}
            <p className={problem ? 'text-[12px] text-error-text' : 'text-[12px] text-text-2'} data-testid="routine-schedule-preview" role={problem ? 'alert' : undefined}>
              {problem
                ?? (schedule.kind === 'manual'
                  ? 'Runs only when you press Run now.'
                  : `${describeSchedule(schedule)}${next !== undefined ? ` · next run ${formatResetTime(next)}` : ''}`)}
            </p>
          </div>
        </div>
      </Dialog>
      {/* "Clone a repository…": New project locked to cloning (its Add a folder would add one before Create / Save), over this dialog;
          the cloned project becomes the routine's. Closing it hands focus back to the Project select rather than to <body>. */}
      <NewWorkspaceDialog
        open={open && cloneOpen}
        onOpenChange={setCloneOpen}
        initialMode="clone"
        lockMode
        onCreated={(p) => set({ projectId: p.id, newProjectPath: '' })}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          projectTrigger.current?.focus();
        }}
      />
    </>
  );
}
