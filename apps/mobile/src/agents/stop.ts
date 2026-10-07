// Stopping background work from the phone (docs/REMOTE.md §7.1, DESIGN §6.17): what a monitor, a tile and the wall's sheet offer to
// stop, what each confirmation says, which control decides whether the phone may, and how a refusal reads.
//
// The Mac's own rules, never a second copy of them. The composer's Stop stops the turn alone (every initialize declares
// perTaskStopAffordance, TF 5.8), so background work is stopped here, one task at a time, with `conversations.stopBackgroundTask` —
// the `stop_task` control request the Mac's Agents view sends:
//   - one sub-agent, from its monitor or its tile: `AgentNode.stoppable`, a live standalone agent of a chat session;
//   - one workflow, as a whole, from its lead or the wall's sheet: `AgentsScope.stopTaskId` — never one agent inside it, as on the Mac;
//   - Stop all, from the wall's sheet: `stopAllTasks`, the filter the Mac's header runs (backgrounded tasks only, never the running
//     turn's own foreground work), one stop per task. A background command is not drawn on the wall (the Mac's List draws it), so
//     Stop all is its only Stop here, and the sheet offers Stop all for a lone command too.
//
// The channel is `allow` at no capability (REMOTE.md §3.3): it ends work and starts nothing, as an interrupt does. So no Face ID
// (gate 2 is for capability-gated actions, §3.4), but every stop is held rather than tapped. Nothing is optimistic: a stop that went
// through changes the tile when the Mac's next `session.background` says so.
//
// Two controllers hold the rules, apart from React so the tests can reach them: `createStopFlow` for the one-task confirmation, and
// `createSheetStops` for the wall's "…" sheet, whose two holds stay on screen, with what they were pressed for, while a call or a
// refusal belongs to them — the stream marking the stopped tasks never takes a refusal off the sheet.
//
// Pure TypeScript: no React, no React Native.

import { canStopTask, stopAllTasks } from '@shared/agents/tasks';
import type { AgentNode, AgentsScope } from '@shared/agents/viewModel';
import { plural } from '@shared/format';
import type { BackgroundTask } from '@shared/transcript/background';
import { isRemoteError } from '@protocol/frames';

import { controlFor, type ControlContext, type ControlState } from '../session/controls';

/** One thing a Stop stops: a standalone agent, or a workflow as a whole. */
export interface StopTarget {
  taskId: string;
  kind: 'agent' | 'workflow';
  /** As the tile or the header names it. */
  name: string;
}

/** A standalone live agent of a chat session. A workflow's agents have none of their own: the run stops as a whole. */
export function nodeStopTarget(n: AgentNode): StopTarget | undefined {
  return n.stoppable ? { taskId: n.taskId, kind: 'agent', name: n.name } : undefined;
}

/** The workflow on screen, while the app can stop it (a live chat task). */
export function scopeStopTarget(scope: AgentsScope | null | undefined): StopTarget | undefined {
  return scope?.stopTaskId ? { taskId: scope.stopTaskId, kind: 'workflow', name: scope.title } : undefined;
}

/** "Stop" beside an agent's state, "Stop workflow" beside the lead's. */
export function stopChipLabel(t: StopTarget): string {
  return t.kind === 'workflow' ? 'Stop workflow' : 'Stop';
}

export interface StopConfirm {
  title: string;
  body: string;
  holdLabel: string;
}

/** The confirmation, in the Mac's own words (its monitor's "Stop agent?" and its header's "Stop workflow?"). */
export function stopConfirm(t: StopTarget): StopConfirm {
  return t.kind === 'workflow'
    ? {
        title: 'Stop workflow?',
        body: `Stopping ${t.name} ends its running agents. Finished work is kept, and the workflow can be resumed later.`,
        holdLabel: 'Hold to stop it',
      }
    : { title: 'Stop agent?', body: `Stopping ${t.name} ends it now. Work it has already finished is kept.`, holdLabel: 'Hold to stop it' };
}

/** Under a confirmation whose task ended by itself while it was open: the hold is off, and this says why. */
export function endedLine(t: StopTarget): string {
  return `${t.name} is no longer running, so there is nothing left to stop.`;
}

/**
 * A live run of a session MuxCode does not hold the process of (a terminal's, or one started outside the app): the Mac cannot send
 * its stop_task, so neither can the phone. Shown where the Stop would be, as the Mac's List shows "/tasks".
 */
export const READ_ONLY_STOP_HINT = 'This session runs in a terminal: stop its background work there, with /tasks.';

/** Whether the phone may send a stop at all: connected, and the channel reachable by the Mac's policy (`welcome.policy` first). */
export function stopControl(ctx: ControlContext): ControlState {
  return controlFor('conversations:stopBackgroundTask', ctx);
}

/** Whether a task is still one the app can stop. A confirmation for one that ended has nothing left to do. */
export function stillStoppable(tasks: readonly BackgroundTask[] | undefined, taskId: string): boolean {
  return !!tasks?.some((t) => t.id === taskId && canStopTask(t));
}

/** How long a stop the Mac took reads "Stopping…" while the task still shows running: the stream says Stopped well inside it. */
export const STOP_SETTLE_MS = 10_000;

/** A stop the Mac took at `sentAt` that the stream has not confirmed yet. Past STOP_SETTLE_MS the Stop is offered again. */
export function isStopping(sentAt: number | undefined, now: number): boolean {
  return sentAt !== undefined && now - sentAt < STOP_SETTLE_MS;
}

/** The Stop chip's press, and what VoiceOver hears of it. */
export interface StopChipState {
  /** Drawn at 55 %: the phone may not stop it now, or a stop is in flight. */
  dimmed: boolean;
  accessibilityState: { disabled: boolean; busy: boolean };
  /** Only a stop in flight takes the press away. */
  disabled?: true;
}

/**
 * Dimmed while the phone may not stop it, yet still pressable, because the sheet it opens says why (REMOTE.md §9). `disabled` is left
 * out rather than false while it is pressable: React Native's Pressable (0.86) lets a non-null `disabled` prop overwrite
 * `accessibilityState.disabled`, and VoiceOver would hear a dimmed chip as enabled.
 */
export function stopChipState(stopping: boolean, control: ControlState): StopChipState {
  const dimmed = stopping || !control.enabled;
  return { dimmed, accessibilityState: { disabled: dimmed, busy: stopping }, ...(stopping ? { disabled: true as const } : {}) };
}

// ---- one stop, confirmed ---------------------------------------------------------------------------------------------------------

export interface StopFlowState {
  /** The task the open confirmation is for. Fixed when it opens: a swipe under the sheet never changes what it stops. */
  target?: StopTarget;
  /** The call is in flight. */
  busy: boolean;
  /** Why the last hold did not stop it (`stopProblem`). Kept on the open sheet until the next hold or close. */
  problem?: string;
  /** When the Mac took a stop, per task id: its Stop reads "Stopping…" until the stream says it stopped (`isStopping`). */
  sentAt: Readonly<Record<string, number>>;
}

export interface StopFlow {
  state(): StopFlowState;
  /** Opens the confirmation for one task. Nothing is sent until `confirm`. */
  open(target: StopTarget): void;
  /** Ignored while the call is in flight: its answer, a refusal above all, has to land on the sheet the owner is looking at. */
  close(): void;
  /** The hold completed: one stop for the open target. A second hold while it is in flight sends nothing. */
  confirm(): Promise<void>;
}

/**
 * The confirmation's rules, apart from React so the tests can hold it (src/agents/StopControls.tsx is the hook over it): open, then a
 * hold sends exactly one `stopBackgroundTask`; a stop the Mac took closes the sheet and marks the task "Stopping…"; a refusal stays on
 * the sheet with its sentence; and the sheet cannot be dismissed out from under a call in flight.
 */
export function createStopFlow(o: {
  /** Sends the stop, or returns null when the phone has no connection — then nothing is sent. */
  send(taskId: string): Promise<unknown> | null;
  onChange(state: StopFlowState): void;
  now?: () => number;
}): StopFlow {
  const now = o.now ?? Date.now;
  let state: StopFlowState = { busy: false, sentAt: {} };
  const set = (next: StopFlowState) => {
    state = next;
    o.onChange(next);
  };
  return {
    state: () => state,
    open(target) {
      if (state.busy) return;
      set({ target, busy: false, sentAt: state.sentAt });
    },
    close() {
      if (state.busy) return;
      set({ busy: false, sentAt: state.sentAt });
    },
    async confirm() {
      const target = state.target;
      if (!target || state.busy) return;
      const call = o.send(target.taskId);
      if (!call) {
        set({ target, busy: false, sentAt: state.sentAt, problem: STOP_NOT_CONNECTED });
        return;
      }
      set({ target, busy: true, sentAt: state.sentAt });
      try {
        await call;
        set({ busy: false, sentAt: { ...state.sentAt, [target.taskId]: now() } });
      } catch (error) {
        set({ target, busy: false, sentAt: state.sentAt, problem: stopProblem(error) });
      }
    },
  };
}

// ---- Stop all --------------------------------------------------------------------------------------------------------------------

export interface StopAllModel {
  /** The tasks it stops, in list order (`stopAllTasks`). */
  taskIds: string[];
  /**
   * Whether the wall's sheet offers it: two or more, as on the Mac (one has its own Stop) — or a command, which the wall does not
   * draw and so has no Stop of its own on the phone.
   */
  offered: boolean;
  /** "2 agents, 1 workflow and 1 command". Empty when there is nothing to stop. */
  what: string;
  body: string;
  holdLabel: string;
}

function andList(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function stopAllModel(tasks: readonly BackgroundTask[]): StopAllModel {
  const targets = stopAllTasks(tasks);
  let agents = 0;
  let workflows = 0;
  let commands = 0;
  for (const t of targets) {
    if (t.kind === 'agent') agents++;
    else if (t.kind === 'workflow') workflows++;
    else commands++;   // a shell, a monitor, a cloud session: the Mac's List draws them, the wall does not
  }
  const what = andList([
    ...(agents ? [plural(agents, 'agent')] : []),
    ...(workflows ? [plural(workflows, 'workflow')] : []),
    ...(commands ? [plural(commands, 'command')] : []),
  ]);
  return {
    taskIds: targets.map((t) => t.id),
    offered: targets.length >= 2 || commands > 0,
    what,
    body: what ? `Stopping ends the ${what} running in the background in this session. Finished work is kept. A turn Claude is in goes on.` : '',
    holdLabel: targets.length === 1 ? 'Hold to stop it' : `Hold to stop all ${targets.length}`,
  };
}

export interface StopAllOutcome {
  stopped: string[];
  failed: { taskId: string; error: unknown }[];
}

/**
 * Stop all's calls, all at once as the Mac's header sends them: the phone's client queues what is past its eight in flight
 * (REMOTE.md §2.3) and starts every deadline when the call is made, so a Mac that stops answering keeps the sheet one timeout, not one
 * per task. Every task is tried — one refusal does not leave the rest running — and the outcome keeps the list's order.
 */
export async function runStopAll(taskIds: readonly string[], stop: (taskId: string) => Promise<unknown>): Promise<StopAllOutcome> {
  const settled = await Promise.allSettled(taskIds.map((taskId) => stop(taskId)));
  const out: StopAllOutcome = { stopped: [], failed: [] };
  settled.forEach((r, i) => {
    const taskId = taskIds[i]!;
    if (r.status === 'fulfilled') out.stopped.push(taskId);
    else out.failed.push({ taskId, error: r.reason });
  });
  return out;
}

/**
 * What a Stop all that did not wholly go through says: how many stopped, how many did not and how many the Mac never confirmed, then
 * why — a definite refusal's reason before an unanswered call's. Undefined when all did.
 */
export function stopAllProblem(o: StopAllOutcome): string | undefined {
  if (o.failed.length === 0) return undefined;
  const unsure = o.failed.filter((f) => mayHaveArrived(f.error));
  const refused = o.failed.filter((f) => !mayHaveArrived(f.error));
  const why = stopProblem((refused[0] ?? unsure[0])!.error);
  if (o.stopped.length === 0) return why;
  const total = o.stopped.length + o.failed.length;
  const parts = [
    ...(refused.length ? [`${refused.length === 1 ? 'one' : refused.length} did not stop`] : []),
    ...(unsure.length ? [unsure.length === 1 ? 'one was not confirmed' : `${unsure.length} were not confirmed`] : []),
  ];
  return `Stopped ${o.stopped.length} of ${total}; ${parts.join(' and ')}. ${why}`;
}

/** A call the Mac may have carried out though the phone never heard back: a timeout, or a connection that closed under it. */
function mayHaveArrived(error: unknown): boolean {
  return isRemoteError(error) && (error.code === 'TIMEOUT' || error.code === 'CANCELLED');
}

// ---- the wall's "…" sheet --------------------------------------------------------------------------------------------------------

export interface SheetStopsState {
  /** The sheet is on screen. */
  shown: boolean;
  /**
   * The hold whose call is in flight, with what it was pressed for: the workflow, or Stop all as it read then. The two holds share one
   * call at a time.
   */
  busy?: { kind: 'workflow'; target: StopTarget } | { kind: 'all'; model: StopAllModel };
  /** Why the last hold did not wholly go through: under the hold that was asked (a workflow's with its task) until the next press or close. */
  problem?: { kind: 'workflow'; target: StopTarget; text: string } | { kind: 'all'; text: string };
}

export interface SheetStops {
  state(): SheetStopsState;
  open(): void;
  /** Whether it closed: never while a call is in flight, so its answer lands on the sheet that asked. Closing forgets a refusal. */
  close(): boolean;
  /** The workflow's hold completed: one stop for it. */
  stopWorkflow(target: StopTarget): Promise<void>;
  /** Stop all's hold completed: one stop per task it read when pressed, sent together (`runStopAll`). */
  stopAll(model: StopAllModel): Promise<void>;
}

/**
 * The "…" sheet's two holds (src/agents/StopControls.tsx is the hook over it): a call in flight keeps the sheet, a stop the Mac took
 * closes it, and a refusal stays under the hold that was asked until the next press or close. What each hold draws is
 * `sheetStopsView`'s.
 */
export function createSheetStops(o: {
  /** The stop call, or null when the phone has no connection — then nothing is sent. */
  stopper(): ((taskId: string) => Promise<unknown>) | null;
  onChange(state: SheetStopsState): void;
}): SheetStops {
  let state: SheetStopsState = { shown: false };
  const set = (next: SheetStopsState) => {
    state = next;
    o.onChange(next);
  };
  return {
    state: () => state,
    open() {
      if (!state.shown) set({ ...state, shown: true });
    },
    close() {
      if (state.busy) return false;
      set({ shown: false });
      return true;
    },
    async stopWorkflow(target) {
      if (state.busy) return;
      const stop = o.stopper();
      if (!stop) return set({ shown: state.shown, problem: { kind: 'workflow', target, text: STOP_NOT_CONNECTED } });
      set({ shown: state.shown, busy: { kind: 'workflow', target } });
      try {
        await stop(target.taskId);
        set({ shown: false });
      } catch (error) {
        set({ shown: state.shown, problem: { kind: 'workflow', target, text: stopProblem(error) } });
      }
    },
    async stopAll(model) {
      if (state.busy || model.taskIds.length === 0) return;
      const stop = o.stopper();
      if (!stop) return set({ shown: state.shown, problem: { kind: 'all', text: STOP_NOT_CONNECTED } });
      set({ shown: state.shown, busy: { kind: 'all', model } });
      const problem = stopAllProblem(await runStopAll(model.taskIds, stop));
      set(problem ? { shown: state.shown, problem: { kind: 'all', text: problem } } : { shown: false });
    },
  };
}

/** One of the sheet's holds, as drawn. */
export interface SheetHold {
  /** "Stopping…" while its own call is out. */
  label: string;
  /** A call from the sheet is in flight: neither hold takes another. */
  busy: boolean;
  /** Nothing is left for it to stop: the hold is off. */
  spent: boolean;
  /** Its refusal, until the next press or close. */
  problem?: string;
}

export interface SheetStopsView {
  /**
   * The workflow on screen — or the one a call or a refusal on the sheet still belongs to. `holdingLabel` names it while the thumb is
   * down, so what the hold stops is on screen the whole time; `ended` says why the hold is off once it stopped.
   */
  workflow?: SheetHold & { target: StopTarget; holdingLabel: string; ended?: string };
  /**
   * Stop all while it is offered — and while its call or its refusal is on the sheet, however few tasks the stream has left: the
   * stopped ones leave the list within a second, and a partial Stop all would otherwise lose its sentence with the section. Its body
   * is what was pressed while the call is out; after, the hold is for what is still running.
   */
  all?: SheetHold & { body: string };
}

export function sheetStopsView(
  s: SheetStopsState,
  live: { workflow: StopTarget | undefined; all: StopAllModel; tasks: readonly BackgroundTask[] | undefined },
): SheetStopsView {
  const out: SheetStopsView = {};
  const busy = s.busy !== undefined;
  const wfBusy = s.busy?.kind === 'workflow' ? s.busy.target : undefined;
  const wfProblem = s.problem?.kind === 'workflow' ? s.problem : undefined;
  const wf = wfBusy ?? wfProblem?.target ?? live.workflow;
  if (wf) {
    const spent = !wfBusy && !stillStoppable(live.tasks, wf.taskId);
    out.workflow = {
      target: wf,
      label: wfBusy ? 'Stopping…' : `Hold to stop ${wf.name}`,
      holdingLabel: `Keep holding to stop ${wf.name}…`,
      busy,
      spent,
      ...(spent ? { ended: endedLine(wf) } : {}),
      ...(wfProblem ? { problem: wfProblem.text } : {}),
    };
  }
  const allBusy = s.busy?.kind === 'all' ? s.busy.model : undefined;
  const allProblem = s.problem?.kind === 'all' ? s.problem.text : undefined;
  if (live.all.offered || allBusy || allProblem !== undefined) {
    const left = live.all.taskIds.length > 0;
    out.all = {
      body: (allBusy ?? live.all).body,
      label: allBusy ? 'Stopping…' : left ? live.all.holdLabel : 'Nothing left to stop',
      busy,
      spent: !allBusy && !left,
      ...(allProblem !== undefined ? { problem: allProblem } : {}),
    };
  }
  return out;
}

// ---- refusals --------------------------------------------------------------------------------------------------------------------

/** The phone has no socket: nothing was sent. */
export const STOP_NOT_CONNECTED = 'Not connected to your Mac. Nothing was sent.';

// SessionManager.stopBackgroundTask's own refusal, matched on its text, which is only safe because both ends ship from this repo;
// anything else the Mac says is shown as it is.
const NOT_LIVE = /^Only a running chat session can stop a background task/;

/**
 * Why a stop did not go through, in a sentence that says whether it was sent — or, for a call the Mac never answered, that it may have
 * arrived — the one thing the owner needs before they hold again (REMOTE.md §9). A refusal is always shown, never swallowed.
 */
export function stopProblem(error: unknown): string {
  if (!isRemoteError(error)) {
    const message = error instanceof Error ? error.message.trim() : '';
    return message || 'Your Mac did not stop it, and did not say why.';
  }
  switch (error.code) {
    case 'HANDLER_ERROR':
      return NOT_LIVE.test(error.message)
        ? "This session's Claude process is no longer running on your Mac, so there is nothing it can stop from here."
        : error.message;
    case 'NEEDS_CAP':
    case 'REMOTE_DENIED':
    case 'NOT_OWNER':
    case 'BAD_ARGS':
      return `${error.message} Nothing was sent.`;
    case 'TIMEOUT':
      // The frame may have arrived and only the reply been lost. "Still shows running" rather than a tile: Stop all stops commands,
      // which the wall does not draw, and they show in its count instead.
      return 'Your Mac did not answer in time, so the stop may or may not have arrived. If it still shows running, hold again.';
    case 'CANCELLED':
      // A closing connection fails every pending call, those already written to the socket too (the client's `failAll`), and the Mac
      // finishes a call whose reply it can no longer send — so, as with a timeout, the stop may have gone through.
      return 'The link to your Mac closed before it answered, so the stop may or may not have arrived. If it still shows running, hold again.';
    case 'RATE_LIMITED':
      return 'Your Mac is limiting how fast this phone can call it. Nothing was sent; try again in a moment.';
    case 'TOO_BUSY':
      return 'Too many requests from this phone are already in flight. Nothing was sent; try again in a moment.';
    case 'UNKNOWN_CHANNEL':
      return 'The app on your Mac is older than this phone and cannot stop background work from here. Update MuxCode on your Mac.';
    default:
      // A code this build does not know, from a newer Mac: its message is already written for the owner (frames.ts).
      return error.message || 'Your Mac did not stop it, and did not say why.';
  }
}
