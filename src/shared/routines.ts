// Routines (ARCHITECTURE §5.17 · DESIGN §6.11): saved prompts MuxCode runs on a schedule while the app is open, each run a new session —
// like Claude Code Desktop's local scheduled tasks. Pure schedule math: the presets, the CLI's 5-field local-time cron dialect (TF 5.11),
// the next run, the latest slot for missed-run catch-up, and readable descriptions.

import type { AccountId, EffortLevel, PermissionMode } from './models';

export type RoutineSchedule =
  | { kind: 'manual' }                                   // only Run now
  | { kind: 'hourly'; minute: number }                   // every hour at :MM
  | { kind: 'daily'; time: string }                      // "HH:MM", local time
  | { kind: 'weekdays'; time: string }                   // Monday to Friday
  | { kind: 'weekly'; time: string; weekday: number }    // 0 = Sunday … 6 = Saturday
  | { kind: 'cron'; expression: string };                // 5 fields, local time (the CLI's dialect)

export interface RoutineRun {
  id: string;
  at: number;                        // when it started (or was skipped / failed)
  trigger: 'schedule' | 'catchup' | 'manual';
  scheduledFor?: number;             // the schedule slot a scheduled or catch-up run is for
  status: 'started' | 'skipped' | 'failed';
  reason?: string;                   // why it was skipped or failed
  conversationId?: string;           // the session a started run created
}

export interface Routine {
  id: string;
  name: string;
  prompt: string;
  projectId: string;
  accountId: AccountId;
  model?: string;                    // undefined: the account's default model
  effort?: EffortLevel | null;       // undefined / null: the model's default
  permissionMode: PermissionMode;    // a run stops at a permission prompt unless the mode allows the tool
  schedule: RoutineSchedule;
  enabled: boolean;                  // false: paused (Run now still works)
  createdAt: number;
  updatedAt: number;
  lastSlotAt?: number;               // the latest schedule slot handled (run, caught up or dropped): next-run math starts after it
  runs: RoutineRun[];                // newest first, at most ROUTINE_RUNS_KEPT
}

/** What the renderer gets: the routine plus its next scheduled run (none when manual, paused or never matching). */
export interface RoutineView extends Routine { nextRunAt?: number }

/** routines.create / update input. */
export type RoutineInput = Pick<Routine, 'name' | 'prompt' | 'projectId' | 'accountId' | 'model' | 'effort' | 'permissionMode' | 'schedule' | 'enabled'>;

export const ROUTINE_RUNS_KEPT = 20;
/** A slot missed while the app was closed or asleep runs once when noticed, if it is this recent (Claude Code Desktop: 7 days). */
export const CATCH_UP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** A slot noticed within this long of its time is an ordinary scheduled run, not a catch-up (the scheduler checks every 30 s). */
export const ON_TIME_GRACE_MS = 2 * 60 * 1000;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LOOKAHEAD_MS = 366 * DAY;

// ---------------------------------------------------------------------------------------------------------------
// cron

export interface CronSpec {
  minute: boolean[];   // 0–59
  hour: boolean[];     // 0–23
  dom: boolean[];      // 1–31 (index 0 unused)
  month: boolean[];    // 1–12 (index 0 unused)
  dow: boolean[];      // 0–6, Sunday = 0
  domAll: boolean;
  dowAll: boolean;
}

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 7 },   // 7 is Sunday too
] as const;

/**
 * Parses the CLI's cron dialect (TF 5.11): exactly 5 fields (minute hour day-of-month month day-of-week), each a comma list of `*`, `*∕N`,
 * `N`, `A-B` or `A-B∕N`; day of week 0–6 with 7 also Sunday; no names, `L`, `W`, `?` or `#`. Returns an error message for anything else.
 */
export function parseCron(expression: string): CronSpec | { error: string } {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] === '') return { error: 'A cron expression has 5 fields: minute hour day-of-month month day-of-week' };
  const sets: boolean[][] = [];
  for (let i = 0; i < 5; i++) {
    const f = FIELDS[i]!;
    const set = new Array<boolean>(f.max + 1).fill(false);
    for (const item of parts[i]!.split(',')) {
      const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(item);
      if (!m) return { error: `“${item}” isn't valid in the ${f.name} field` };
      const star = m[1] === '*';
      const lo = star ? f.min : Number(m[2]);
      const hi = star ? f.max : m[3] !== undefined ? Number(m[3]) : lo;
      const step = m[4] !== undefined ? Number(m[4]) : 1;
      if (!star && m[3] === undefined && m[4] !== undefined) return { error: `“${item}” isn't valid in the ${f.name} field (use A-B/N or */N)` };
      if (lo < f.min || hi > f.max || lo > hi) return { error: `The ${f.name} field takes ${f.min}–${f.max}` };
      if (step < 1) return { error: `The step in “${item}” must be at least 1` };
      for (let v = lo; v <= hi; v += step) set[v] = true;
    }
    sets.push(set);
  }
  const dow = sets[4]!.slice(0, 7);
  if (sets[4]![7]) dow[0] = true;
  const full = (set: boolean[], min: number, max: number) => set.slice(min, max + 1).every(Boolean);
  const spec: CronSpec = {
    minute: sets[0]!, hour: sets[1]!, dom: sets[2]!, month: sets[3]!, dow,
    domAll: full(sets[2]!, 1, 31), dowAll: full(dow, 0, 6),
  };
  if (nextCronRun(spec, Date.now()) === undefined) return { error: 'This cron expression never matches a date' };
  return spec;
}

/** Vixie-cron day rule: with both day fields restricted a day matches either; otherwise the restricted one decides. */
function dayMatches(spec: CronSpec, d: Date): boolean {
  if (spec.domAll && spec.dowAll) return true;
  if (spec.domAll) return spec.dow[d.getDay()]!;
  if (spec.dowAll) return spec.dom[d.getDate()]!;
  return spec.dom[d.getDate()]! || spec.dow[d.getDay()]!;
}

/** The first matching minute strictly after `after` (local time), within a year; undefined when none. */
export function nextCronRun(spec: CronSpec, after: number): number | undefined {
  const d = new Date(after);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const end = after + LOOKAHEAD_MS;
  while (d.getTime() <= end) {
    if (!spec.month[d.getMonth() + 1]) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
    if (!dayMatches(spec, d)) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!spec.hour[d.getHours()]) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!spec.minute[d.getMinutes()]) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
    return d.getTime();
  }
  return undefined;
}

/** The latest matching minute at or before `at` (local time), within a year; undefined when none. */
export function previousCronRun(spec: CronSpec, at: number): number | undefined {
  const d = new Date(at);
  d.setSeconds(0, 0);
  const end = at - LOOKAHEAD_MS;
  while (d.getTime() >= end) {
    if (!spec.month[d.getMonth() + 1]) { d.setDate(0); d.setHours(23, 59, 0, 0); continue; }   // the last minute of the month before
    if (!dayMatches(spec, d)) { d.setDate(d.getDate() - 1); d.setHours(23, 59, 0, 0); continue; }
    if (!spec.hour[d.getHours()]) { d.setMinutes(0, 0, 0); d.setTime(d.getTime() - MINUTE); continue; }   // :59 of the hour before
    if (!spec.minute[d.getMinutes()]) { d.setTime(d.getTime() - MINUTE); continue; }
    return d.getTime();
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// schedules

const pad = (n: number) => String(n).padStart(2, '0');

/** "HH:MM" (24-hour) → hours and minutes; undefined when malformed. */
export function parseTime(time: string): { hours: number; minutes: number } | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return undefined;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  return hours <= 23 && minutes <= 59 ? { hours, minutes } : undefined;
}

/** The cron expression a schedule runs on; undefined for manual (or a malformed preset). */
export function scheduleCron(schedule: RoutineSchedule): string | undefined {
  switch (schedule.kind) {
    case 'manual':
      return undefined;
    case 'hourly':
      return Number.isInteger(schedule.minute) && schedule.minute >= 0 && schedule.minute <= 59 ? `${schedule.minute} * * * *` : undefined;
    case 'daily':
    case 'weekdays':
    case 'weekly': {
      const t = parseTime(schedule.time);
      if (!t) return undefined;
      if (schedule.kind === 'daily') return `${t.minutes} ${t.hours} * * *`;
      if (schedule.kind === 'weekdays') return `${t.minutes} ${t.hours} * * 1-5`;
      return Number.isInteger(schedule.weekday) && schedule.weekday >= 0 && schedule.weekday <= 6 ? `${t.minutes} ${t.hours} * * ${schedule.weekday}` : undefined;
    }
    case 'cron':
      return schedule.expression.trim();
  }
}

/** Why a schedule can't be saved, or undefined when it is valid. */
export function scheduleError(schedule: RoutineSchedule): string | undefined {
  if (schedule.kind === 'manual') return undefined;
  const cron = scheduleCron(schedule);
  if (cron === undefined) return schedule.kind === 'hourly' ? 'Pick a minute from 0 to 59' : 'Pick a time (HH:MM)';
  const spec = parseCron(cron);
  return 'error' in spec ? spec.error : undefined;
}

function specOf(schedule: RoutineSchedule): CronSpec | undefined {
  const cron = scheduleCron(schedule);
  if (cron === undefined) return undefined;
  const spec = parseCron(cron);
  return 'error' in spec ? undefined : spec;
}

/** The next slot strictly after `after`; undefined for manual or a schedule that never matches. */
export function nextRunAfter(schedule: RoutineSchedule, after: number): number | undefined {
  const spec = specOf(schedule);
  return spec ? nextCronRun(spec, after) : undefined;
}

/** The latest slot at or before `at`; undefined for manual or when none within a year. */
export function latestSlotAtOrBefore(schedule: RoutineSchedule, at: number): number | undefined {
  const spec = specOf(schedule);
  return spec ? previousCronRun(spec, at) : undefined;
}

export type DueDecision =
  | { kind: 'wait' }
  | { kind: 'run'; slot: number; trigger: 'schedule' | 'catchup' }
  | { kind: 'drop'; slot: number };   // missed longer ago than the catch-up window: nothing runs, the slot is marked handled

/**
 * What the scheduler does with a routine at `now`: nothing until a slot after `lastSlotAt ?? createdAt` has come; then ONE run for the
 * latest slot that has passed — a scheduled run when it is at most ON_TIME_GRACE_MS old, else a catch-up if it is within
 * CATCH_UP_WINDOW_MS (older slots are dropped, never run in a burst).
 */
export function dueDecision(routine: Pick<Routine, 'schedule' | 'enabled' | 'createdAt' | 'lastSlotAt'>, now: number): DueDecision {
  if (!routine.enabled) return { kind: 'wait' };
  const first = nextRunAfter(routine.schedule, routine.lastSlotAt ?? routine.createdAt);
  if (first === undefined || first > now) return { kind: 'wait' };
  const slot = latestSlotAtOrBefore(routine.schedule, now) ?? first;
  const late = now - slot;
  if (late <= ON_TIME_GRACE_MS) return { kind: 'run', slot, trigger: 'schedule' };
  if (late <= CATCH_UP_WINDOW_MS) return { kind: 'run', slot, trigger: 'catchup' };
  return { kind: 'drop', slot };
}

// ---------------------------------------------------------------------------------------------------------------
// wording

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "9:00 AM" from "09:00". */
export function formatTimeOfDay(time: string): string {
  const t = parseTime(time);
  if (!t) return time;
  const h12 = t.hours % 12 === 0 ? 12 : t.hours % 12;
  return `${h12}:${pad(t.minutes)} ${t.hours < 12 ? 'AM' : 'PM'}`;
}

/**
 * A cron expression in words, as CLI 2.1.273 words it (TF 5.11): "Every minute", "Every 30 minutes", "Every hour", "Every hour at :07",
 * "Every 2 hours", "Every 2 hours at :30", "Every day at 9:00 AM", "Every Monday at 9:00 AM", "Weekdays at 9:00 AM"; undefined for any
 * other shape.
 */
function describeCron(expression: string): string | undefined {
  const e = expression.trim().split(/\s+/);
  if (e.length !== 5) return undefined;
  const [minute, hour, dom, month, dow] = e as [string, string, string, string, string];
  const everyDay = dom === '*' && month === '*';
  if (hour === '*' && everyDay && dow === '*') {
    if (minute === '*') return 'Every minute';
    const step = /^\*\/(\d+)$/.exec(minute);
    if (step) return Number(step[1]) === 1 ? 'Every minute' : `Every ${Number(step[1])} minutes`;
    if (/^\d+$/.test(minute)) return Number(minute) === 0 ? 'Every hour' : `Every hour at :${pad(Number(minute))}`;
  }
  const hourStep = /^\*\/(\d+)$/.exec(hour);
  if (/^\d+$/.test(minute) && hourStep && everyDay && dow === '*') {
    const at = Number(minute) === 0 ? '' : ` at :${pad(Number(minute))}`;
    return Number(hourStep[1]) === 1 ? `Every hour${at}` : `Every ${Number(hourStep[1])} hours${at}`;
  }
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour) || !everyDay) return undefined;
  const time = formatTimeOfDay(`${Number(hour)}:${pad(Number(minute))}`);
  if (dow === '*') return `Every day at ${time}`;
  if (/^\d$/.test(dow) && WEEKDAYS[Number(dow) % 7]) return `Every ${WEEKDAYS[Number(dow) % 7]} at ${time}`;
  if (dow === '1-5') return `Weekdays at ${time}`;
  return undefined;
}

/**
 * The schedule in words, like Claude Code's: "Manual", "Every hour", "Every hour at :15", "Every day at 9:00 AM", "Weekdays at 9:00 AM",
 * "Every Monday at 9:00 AM"; a cron as the CLI words it (describeCron), else "Cron 0 9 1 * *".
 */
export function describeSchedule(schedule: RoutineSchedule): string {
  switch (schedule.kind) {
    case 'manual':
      return 'Manual';
    case 'hourly':
      return schedule.minute === 0 ? 'Every hour' : `Every hour at :${pad(schedule.minute)}`;
    case 'daily':
      return `Every day at ${formatTimeOfDay(schedule.time)}`;
    case 'weekdays':
      return `Weekdays at ${formatTimeOfDay(schedule.time)}`;
    case 'weekly':
      return `Every ${WEEKDAYS[schedule.weekday] ?? 'week'} at ${formatTimeOfDay(schedule.time)}`;
    case 'cron':
      return describeCron(schedule.expression) ?? `Cron ${schedule.expression.trim()}`;
  }
}
