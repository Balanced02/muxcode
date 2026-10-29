// Routines (docs/ARCHITECTURE.md §5.17, TF 5.11): saved prompts MuxCode runs on a schedule while it is open, each run a NEW session —
// like Claude Code Desktop's local scheduled tasks. Owns <userData>/routines.json. MuxCode watches the clock itself: a check every
// 30 s (and at start, on wake and after each change) starts every due routine once (shared/routines dueDecision), one run at a time.
// A run's session carries `routineId`, so it lists on the Routines page's Runs tab rather than in its project's groups.

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { CreateConversationOptions } from '@shared/ipc';
import type { Account, AccountUsageState, Conversation, LiveSessionState, Project } from '@shared/models';
import { accountAvailability, notConnectedText } from '@shared/accounts';
import { isEffortLevel } from '@shared/effort';
import { isPermissionMode } from '@shared/permissionModes';
import { routineAccountUnavailable } from '@shared/providers';
import {
  ROUTINE_RUNS_KEPT, dueDecision, nextRunAfter, scheduleError, type Routine, type RoutineInput, type RoutineRun, type RoutineSchedule,
  type RoutineView,
} from '@shared/routines';
import type { NewActivityEntry } from '../activity/ActivityLog';
import type { SessionNotifier } from '../sessions/notifier';
import type { JsonStore } from '../store/jsonStore';

export interface RoutinesFile {
  version: 1;
  routines: Routine[];
  /** When this MuxCode began tagging a run's session at creation (§5.17): set on the first load without it, kept after. */
  taggedSince?: number;
}

/** The SessionManager calls a run makes. */
export interface RoutineSessions {
  /** `internal.routineId` tags the session as this routine's run (Conversation.routineId): the Runs tab lists it, not its project. */
  create(projectId: string, opts: CreateConversationOptions, internal: { routineId: string }): Promise<Conversation>;
  send(conversationId: string, text: string): Promise<void>;
  liveState(conversationId: string): LiveSessionState | undefined;
}

export interface RoutineServiceOptions {
  store: JsonStore<RoutinesFile>;
  sessions: RoutineSessions;
  accounts: () => Account[];
  projects: () => Project[];
  usage: () => AccountUsageState[];
  activity?: { add(entry: NewActivityEntry): unknown };
  notifier?: SessionNotifier;
  now?: () => number;
  newId?: () => string;
  checkEveryMs?: number;
}

export const ROUTINE_CHECK_MS = 30_000;
const BUSY_PHASES = new Set<LiveSessionState['phase']>(['starting', 'running', 'requires_action']);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function isSchedule(v: unknown): v is RoutineSchedule {
  if (!isObj(v)) return false;
  switch (v.kind) {
    case 'manual': return true;
    case 'hourly': return typeof v.minute === 'number';
    case 'daily': case 'weekdays': return typeof v.time === 'string';
    case 'weekly': return typeof v.time === 'string' && typeof v.weekday === 'number';
    case 'cron': return typeof v.expression === 'string';
    default: return false;
  }
}

function isRun(v: unknown): v is RoutineRun {
  return isObj(v) && typeof v.id === 'string' && typeof v.at === 'number' && ['schedule', 'catchup', 'manual'].includes(v.trigger as string)
    && ['started', 'skipped', 'failed'].includes(v.status as string);
}

/** A stored routine as far as it can be trusted; undefined when a required field is missing. */
function readRoutine(v: unknown): Routine | undefined {
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.name !== 'string' || typeof v.prompt !== 'string' || typeof v.projectId !== 'string'
    || typeof v.accountId !== 'string' || !isSchedule(v.schedule) || typeof v.createdAt !== 'number') return undefined;
  const r: Routine = {
    id: v.id, name: v.name, prompt: v.prompt, projectId: v.projectId, accountId: v.accountId, schedule: v.schedule,
    permissionMode: isPermissionMode(v.permissionMode) ? v.permissionMode : 'default',
    enabled: v.enabled !== false, createdAt: v.createdAt, updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : v.createdAt,
    runs: Array.isArray(v.runs) ? v.runs.filter(isRun).slice(0, ROUTINE_RUNS_KEPT) : [],
  };
  if (typeof v.model === 'string' && v.model.trim()) r.model = v.model;
  if (v.effort === null || isEffortLevel(v.effort)) r.effort = v.effort;
  if (typeof v.lastSlotAt === 'number') r.lastSlotAt = v.lastSlotAt;
  return r;
}

export class RoutineService extends EventEmitter {   // emits 'changed' (RoutineView[]) -> MuxEvent routines.changed
  private readonly now: () => number;
  private readonly newId: () => string;
  private timer: NodeJS.Timeout | undefined;
  /** Runs start one at a time (a check that finds several due, or a Run now meanwhile, waits its turn). */
  private chain: Promise<unknown> = Promise.resolve();
  private checking = false;
  private disposed = false;

  constructor(private readonly o: RoutineServiceOptions) {
    super();
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
  }

  /** Loads routines.json, dropping entries it can't read. The first load without `taggedSince` stamps it with now. */
  async load(): Promise<void> {
    const raw = (await this.o.store.load()) as unknown;
    const list = isObj(raw) && Array.isArray(raw.routines) ? raw.routines : [];
    const routines = list.map(readRoutine).filter((r): r is Routine => !!r);
    const since = isObj(raw) ? raw.taggedSince : undefined;
    const taggedSince = typeof since === 'number' && Number.isFinite(since) && since > 0 ? since : this.now();
    this.o.store.set({ version: 1, routines, taggedSince });
  }

  /**
   * When this MuxCode began tagging runs at creation: every run since has `Conversation.routineId` from the start, so the startup
   * backfill's title match (services.ts backfillRoutineRuns) only looks at sessions created before it.
   */
  taggedSince(): number {
    return this.o.store.get().taggedSince ?? this.now();
  }

  /** Watches the clock: a check now and every `checkEveryMs` (30 s). */
  start(): void {
    if (this.timer || this.disposed) return;
    this.timer = setInterval(() => void this.check(), this.o.checkEveryMs ?? ROUTINE_CHECK_MS);
    this.timer.unref?.();
    void this.check();
  }

  stop(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Writes pending changes (quit sequence). */
  flush(): Promise<void> {
    return this.o.store.flush();
  }

  list(): RoutineView[] {
    const now = this.now();
    return this.routines().map((r) => this.view(r, now));
  }

  async create(input: RoutineInput): Promise<RoutineView> {
    const now = this.now();
    const routine: Routine = { ...this.validated(input), id: this.newId(), createdAt: now, updatedAt: now, runs: [] };
    this.o.store.update((f) => void f.routines.push(routine));
    this.changed();
    void this.check();
    return this.view(routine, now);
  }

  /**
   * Edits a routine. A new schedule, or resuming a paused routine, starts from now: slots that passed meanwhile are not caught up
   * (they belonged to a schedule, or a pause, the user just replaced).
   */
  async update(id: string, patch: Partial<RoutineInput>): Promise<RoutineView> {
    const current = this.find(id);
    const now = this.now();
    const next: Routine = { ...current, ...this.validated({ ...current, ...patch }), updatedAt: now };
    const rescheduled = patch.schedule !== undefined && JSON.stringify(patch.schedule) !== JSON.stringify(current.schedule);
    if (rescheduled || (next.enabled && !current.enabled)) next.lastSlotAt = now;
    if (patch.model !== undefined && !patch.model?.trim()) delete next.model;
    this.replace(next);
    void this.check();
    return this.view(next, now);
  }

  async remove(id: string): Promise<void> {
    this.find(id);
    this.o.store.update((f) => ({ ...f, routines: f.routines.filter((r) => r.id !== id) }));
    this.changed();
  }

  /** Runs a routine now, paused or not (its schedule is unchanged). Resolves the run as recorded. */
  async runNow(id: string): Promise<RoutineRun> {
    this.find(id);
    return this.serial(() => this.start1(id, 'manual'));
  }

  /** Starts every routine that is due (at most one run each); drops slots older than the catch-up window. Safe to call any time. */
  async check(): Promise<void> {
    if (this.checking || this.disposed) return;
    this.checking = true;
    try {
      const now = this.now();
      for (const routine of this.routines()) {
        const decision = dueDecision(routine, now);
        if (decision.kind === 'wait') continue;
        // The slot is handled before anything awaits, so a slow start can never fire it twice.
        this.replace({ ...routine, lastSlotAt: decision.slot }, { silent: true });
        if (decision.kind === 'drop') {
          this.record(routine.id, { trigger: 'catchup', scheduledFor: decision.slot, status: 'skipped', reason: 'Missed while MuxCode was closed or asleep (more than 7 days ago)' });
          continue;
        }
        await this.serial(() => this.start1(routine.id, decision.trigger, decision.slot));
      }
    } finally {
      this.checking = false;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async start1(id: string, trigger: RoutineRun['trigger'], scheduledFor?: number): Promise<RoutineRun> {
    const routine = this.routines().find((r) => r.id === id);
    if (!routine || this.disposed) return { id: this.newId(), at: this.now(), trigger, status: 'skipped', reason: 'The routine was removed' };
    const base = { trigger, ...(scheduledFor !== undefined ? { scheduledFor } : {}) };
    const skip = this.skipReason(routine, trigger);
    if (skip) {
      const run = this.record(id, { ...base, status: 'skipped', reason: skip });
      // A routine notice rides the same switch as a limit or an error (§5.8b `limits`): it is the Mac reporting on work it did, or
      // failed to do, while nobody was watching it.
      this.o.notifier?.({ kind: 'alert', conversationId: '', routineId: routine.id, title: `Routine “${routine.name}” skipped`, body: skip });
      return run;
    }
    let conversation: Conversation | undefined;
    try {
      const opts: CreateConversationOptions = { accountId: routine.accountId, permissionMode: routine.permissionMode, title: this.title(routine) };
      if (routine.model) opts.model = routine.model;
      if (routine.effort !== undefined) opts.effort = routine.effort;
      conversation = await this.o.sessions.create(routine.projectId, opts, { routineId: routine.id });
      await this.o.sessions.send(conversation.id, routine.prompt);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      const run = this.record(id, { ...base, status: 'failed', reason, ...(conversation ? { conversationId: conversation.id } : {}) });
      // A click opens the session when one was created, else the Runs tab, where the reason is listed.
      this.o.notifier?.({ kind: 'alert', conversationId: conversation?.id ?? '', routineId: routine.id, title: `Routine “${routine.name}” didn't start`, body: reason });
      return run;
    }
    const run = this.record(id, { ...base, status: 'started', conversationId: conversation.id });
    const project = this.o.projects().find((p) => p.id === routine.projectId);
    const account = this.o.accounts().find((a) => a.id === routine.accountId);
    this.o.activity?.add({
      kind: 'routine_ran', text: `Ran routine “${routine.name}”${project ? ` in ${project.name}` : ''}`, projectId: routine.projectId,
      conversationId: conversation.id, accountId: routine.accountId,
    });
    this.o.notifier?.({
      kind: 'alert', conversationId: conversation.id, title: `Routine “${routine.name}” started`,
      body: [project?.name, account?.alias, trigger === 'catchup' ? 'catching up a missed run' : undefined].filter(Boolean).join(' · '),
    });
    return run;
  }

  /** Why a run can't start now (recorded as skipped), else undefined. A Run now may overlap the previous run; a scheduled one may not. */
  private skipReason(routine: Routine, trigger: RoutineRun['trigger']): string | undefined {
    const project = this.o.projects().find((p) => p.id === routine.projectId);
    if (!project) return 'Its project was removed from MuxCode';
    const account = this.o.accounts().find((a) => a.id === routine.accountId);
    if (!account) return 'Its account was removed from MuxCode';
    const unavailable = routineAccountUnavailable(account);   // a routine's run is a Claude session (§5.17)
    if (unavailable) return unavailable;
    if (project.allowedAccountIds && !project.allowedAccountIds.includes(account.id)) return `${account.alias} is not allowed in ${project.name}`;
    const availability = accountAvailability(account, this.o.usage().find((u) => u.accountId === account.id), undefined, this.now());
    if (availability.kind === 'disconnected') return notConnectedText(account);
    if (availability.kind === 'limited') return `${account.alias} is ${availability.label.replace(/^Limited/, 'limited')}`;
    if (trigger === 'manual') return undefined;
    const previous = routine.runs.find((r) => r.status === 'started' && r.conversationId);
    const phase = previous?.conversationId ? this.o.sessions.liveState(previous.conversationId)?.phase : undefined;
    if (phase && BUSY_PHASES.has(phase)) return 'The previous run is still in progress';
    return undefined;
  }

  private title(routine: Routine): string {
    const day = new Date(this.now()).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `${routine.name} · ${day}`;
  }

  private record(id: string, fields: Omit<RoutineRun, 'id' | 'at'>): RoutineRun {
    const run: RoutineRun = { id: this.newId(), at: this.now(), ...fields };
    const routine = this.routines().find((r) => r.id === id);
    if (routine) this.replace({ ...routine, runs: [run, ...routine.runs].slice(0, ROUTINE_RUNS_KEPT) });
    return run;
  }

  private validated(input: RoutineInput): RoutineInput {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!name) throw new Error('A routine needs a name');
    if (!prompt) throw new Error('A routine needs instructions');
    if (!this.o.projects().some((p) => p.id === input.projectId)) throw new Error('Pick a project for the routine');
    const account = this.o.accounts().find((a) => a.id === input.accountId);
    if (!account) throw new Error('Pick an account for the routine');
    const unavailable = routineAccountUnavailable(account);
    if (unavailable) throw new Error(unavailable);
    if (!isSchedule(input.schedule)) throw new Error('Pick a schedule');
    const bad = scheduleError(input.schedule);
    if (bad) throw new Error(bad);
    const out: RoutineInput = {
      name, prompt, projectId: input.projectId, accountId: input.accountId, schedule: input.schedule, enabled: input.enabled !== false,
      permissionMode: isPermissionMode(input.permissionMode) ? input.permissionMode : 'default',
    };
    if (typeof input.model === 'string' && input.model.trim()) out.model = input.model.trim();
    if (input.effort === null || isEffortLevel(input.effort)) out.effort = input.effort;
    return out;
  }

  private view(r: Routine, now: number): RoutineView {
    const next = r.enabled ? nextRunAfter(r.schedule, Math.max(now, r.lastSlotAt ?? r.createdAt)) : undefined;
    return { ...r, runs: r.runs.map((run) => ({ ...run })), ...(next !== undefined ? { nextRunAt: next } : {}) };
  }

  private routines(): Routine[] {
    return this.o.store.get().routines;
  }

  private find(id: string): Routine {
    const r = this.routines().find((x) => x.id === id);
    if (!r) throw new Error('That routine no longer exists');
    return r;
  }

  private replace(next: Routine, o: { silent?: boolean } = {}): void {
    this.o.store.update((f) => ({ ...f, routines: f.routines.map((r) => (r.id === next.id ? next : r)) }));
    if (!o.silent) this.changed();
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private changed(): void {
    this.emit('changed', this.list());
  }
}
