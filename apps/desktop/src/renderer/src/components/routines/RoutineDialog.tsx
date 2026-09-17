// New / Edit routine (DESIGN §6.11 · ARCHITECTURE §6, §5.17): name, instructions, project, account, model, permission mode and a schedule —
// the Claude Code Desktop presets (Manual, Hourly, Daily, Weekdays, Weekly) plus a 5-field local-time cron — with the schedule in words and
// its next run as a live preview.

import { useEffect, useMemo, useState } from 'react';
import type { PermissionMode } from '@shared/models';
import { DEFAULT_MODES, MODE_META } from '@shared/permissionModes';
import { describeSchedule, nextRunAfter, scheduleError, type RoutineInput, type RoutineSchedule, type RoutineView } from '@shared/routines';
import { formatResetTime } from '../../lib/format';
import { modelOptionName } from '../../lib/models';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useRoutinesStore } from '../../state/routinesStore';
import { Button } from '../ui/Button';
import { SegmentedControl } from '../ui/Controls';
import { Dialog } from '../ui/Dialog';
import { InputField, TextArea } from '../ui/InputField';
import { Select } from '../ui/Select';

type Kind = RoutineSchedule['kind'];
const KINDS: { value: Kind; label: string }[] = [
  { value: 'manual', label: 'Manual' }, { value: 'hourly', label: 'Hourly' }, { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' }, { value: 'weekly', label: 'Weekly' }, { value: 'cron', label: 'Cron' },
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ACCOUNT_DEFAULT_MODEL = '__account_default__';

interface Form {
  name: string; prompt: string; projectId: string; accountId: string; model: string; permissionMode: PermissionMode; enabled: boolean;
  kind: Kind; time: string; minute: string; weekday: string; expression: string;
}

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
  const accounts = useAccountsStore((s) => s.accounts);
  const settings = useAppStore((s) => s.settings);
  const create = useRoutinesStore((s) => s.create);
  const update = useRoutinesStore((s) => s.update);
  const [form, setForm] = useState<Form>();
  const [busy, setBusy] = useState(false);

  // A fresh form each time the dialog opens: the routine's values, or sensible defaults for a new one.
  useEffect(() => {
    if (!open) return;
    const s = routine?.schedule;
    const project = projects.find((p) => p.id === routine?.projectId) ?? projects[0];
    setForm({
      name: routine?.name ?? '', prompt: routine?.prompt ?? '',
      projectId: project?.id ?? '',
      accountId: routine?.accountId ?? project?.defaultAccountId ?? settings?.defaultAccountId ?? accounts[0]?.id ?? '',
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on open: later list updates must not reset what is being typed
  }, [open, routine?.id]);

  const schedule = useMemo(() => (form ? scheduleOf(form) : undefined), [form]);
  const problem = schedule ? scheduleError(schedule) : undefined;
  const account = accounts.find((a) => a.id === form?.accountId);
  const next = schedule && !problem ? nextRunAfter(schedule, Date.now()) : undefined;

  if (!form || !schedule) return null;
  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const valid = form.name.trim() !== '' && form.prompt.trim() !== '' && !!form.projectId && !!form.accountId && !problem;
  const modes = [...DEFAULT_MODES, ...(settings?.allowBypassPermissions || form.permissionMode === 'bypassPermissions' ? (['bypassPermissions'] as const) : [])];

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    const input: RoutineInput = {
      name: form.name.trim(), prompt: form.prompt.trim(), projectId: form.projectId, accountId: form.accountId, schedule,
      permissionMode: form.permissionMode, enabled: form.enabled, model: form.model === ACCOUNT_DEFAULT_MODEL ? '' : form.model,
    };
    const saved = routine ? await update(routine.id, input) : await create(input);
    setBusy(false);
    if (saved) onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={routine ? 'Edit routine' : 'New routine'}
      description="MuxCode runs it on schedule while the app is open. Each run starts a new session."
      showTitle
      width={560}
      placement="center"
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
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
            value={form.projectId || undefined}
            onValueChange={(v) => set({ projectId: v })}
            options={projects.map((p) => ({ value: p.id, label: p.name, textValue: p.name }))}
            placeholder="Pick a project"
          />
          <Select
            label="Account"
            value={form.accountId || undefined}
            onValueChange={(v) => set({ accountId: v, model: ACCOUNT_DEFAULT_MODEL })}
            options={accounts.map((a) => ({ value: a.id, label: a.alias, textValue: a.alias }))}
            placeholder="Pick an account"
          />
          <Select
            label="Model"
            value={form.model}
            onValueChange={(v) => set({ model: v })}
            options={[
              { value: ACCOUNT_DEFAULT_MODEL, label: 'Account default', textValue: 'Account default' },
              ...(account?.models ?? []).filter((m) => m.value !== 'default').map((m) => ({ value: m.value, label: modelOptionName(m), textValue: modelOptionName(m) })),
              ...(form.model !== ACCOUNT_DEFAULT_MODEL && !account?.models?.some((m) => m.value === form.model) ? [{ value: form.model, label: form.model }] : []),
            ]}
          />
          <Select
            label="Permission mode"
            value={form.permissionMode}
            onValueChange={(v) => set({ permissionMode: v as PermissionMode })}
            options={modes.map((m) => ({ value: m, label: MODE_META[m].title, textValue: MODE_META[m].title, description: MODE_META[m].description }))}
          />
        </div>
        <p className="-mt-1.5 text-[11.5px] leading-snug text-text-3">
          A run stops at a permission prompt until you answer it, so pick a mode that lets the routine do its work unattended.
        </p>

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
  );
}
