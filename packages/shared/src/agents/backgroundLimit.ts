// The background time limit as MuxCode shows it (DESIGN §6.1 "Background time limit", ARCHITECTURE §5.2 · §6; TF 5.8). Since CLI 2.1.288
// an Agent SDK session's background Bash command is stopped at its timeout: 30 minutes by default, the call's own `timeout` up to 2 hours,
// and a command moved to the background mid-run gets the default from the move. No frame carries the deadline, so every time here is an
// ESTIMATE, and an early one: `BASH_DEFAULT_TIMEOUT_MS` and `BASH_MAX_TIMEOUT_MS` (a profile's own settings `env` included) can only raise
// the limit, so the estimate can come early but never late.
//
// One module for every place that shows it — the Agents List row's time bar, the notice above the composer and the Bash card's link
// on the Mac; the session notice and the Inbox deck's card on the phone, both through the copy main puts in the session summary
// (`summaryLimit`, SessionSummary.backgroundLimit) — so they read the same estimate, the same state and the same words, and can never
// disagree. It applies only to a chat session's background shells (`local_bash`, live): a Monitor task has no deadline, and a terminal
// session runs the TUI on a pty, which has none.
//
// Pure: no React, no node, no electron. `now` is passed in; clock times use @shared/format.

import type { ChatItem } from '../chat';
import { formatClock } from '../format';
import type { SessionBackgroundLimit } from '../models';
import type { BackgroundTask } from '../transcript/background';
import { isTaskLive } from './tasks';

/** Claude Code's default for a background command (TF 5.8: `max(1,800,000 ms, BASH_DEFAULT_TIMEOUT_MS)`). */
export const BACKGROUND_DEFAULT_TIMEOUT_MS = 1_800_000;
/** The longest timeout a background command may have (TF 5.8: 7,200,000 ms unless `BASH_MAX_TIMEOUT_MS` raises it). */
export const BACKGROUND_MAX_TIMEOUT_MS = 7_200_000;
/** The notice comes, and the List's bar turns `warning`, this long before the estimated stop. */
export const LIMIT_SOON_MS = 5 * 60_000;
/** Past the estimate with the command still running, the notice says "may stop any moment" this long, then steps aside until the stop. */
export const LIMIT_OVERDUE_MS = 5 * 60_000;
/** Longer commands are never typed into a terminal (a terminal's input line has a length limit before the shell reads it): Copy instead. */
export const TYPE_IN_MAX_CHARS = 1_000;

// ---- the Bash calls behind the tasks ------------------------------------------------------------------------------------

/** What a Bash call says about the command it started (its `input`, and its result's `backgroundTaskId`). */
export interface BashCall {
  toolUseId: string;
  /** The command as Claude wrote it; '' when the call carried none. */
  command: string;
  description?: string;
  /** The call's own `timeout` in ms, when it gave a usable one (a positive number). */
  timeoutMs?: number;
  /** The background task its result names (`backgroundTaskId`, TF 5.8). */
  taskId?: string;
  /** It moved to the background mid-run (a person's send now, TF 5.4): its clock started at the move, with the default. */
  moved: boolean;
}

export interface BashCallIndex {
  byToolUseId: ReadonlyMap<string, BashCall>;
  byTaskId: ReadonlyMap<string, BashCall>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The session's Bash calls, by tool_use id and by the task their result names. Sub-agents' calls count too (`parentToolUseId`). */
export function indexBashCalls(items: readonly ChatItem[]): BashCallIndex {
  const byToolUseId = new Map<string, BashCall>();
  const byTaskId = new Map<string, BashCall>();
  for (const it of items) {
    if (it.kind !== 'tool_use' || it.name !== 'Bash') continue;
    const input = isObj(it.input) ? it.input : {};
    const structured = isObj(it.result?.structured) ? it.result.structured : undefined;
    const timeout = typeof input.timeout === 'number' && Number.isFinite(input.timeout) && input.timeout > 0 ? input.timeout : undefined;
    const taskId = typeof structured?.backgroundTaskId === 'string' && structured.backgroundTaskId ? structured.backgroundTaskId : undefined;
    const call: BashCall = {
      toolUseId: it.toolUseId,
      command: typeof input.command === 'string' ? input.command : '',
      moved: it.result?.movedToBackground === true || structured?.backgroundedToDeliverMessage === true,
      ...(typeof input.description === 'string' && input.description.trim() ? { description: input.description.trim() } : {}),
      ...(timeout !== undefined ? { timeoutMs: timeout } : {}),
      ...(taskId ? { taskId } : {}),
    };
    byToolUseId.set(it.toolUseId, call);
    if (taskId) byTaskId.set(taskId, call);
  }
  return { byToolUseId, byTaskId };
}

export const NO_BASH_CALLS: BashCallIndex = { byToolUseId: new Map(), byTaskId: new Map() };

/** The Bash call that started a task: the one whose result names it, else the one the task names (`toolUseId`). */
export function bashCallOf(task: BackgroundTask, index: BashCallIndex): BashCall | undefined {
  return index.byTaskId.get(task.id) ?? (task.toolUseId ? index.byToolUseId.get(task.toolUseId) : undefined);
}

// ---- the estimate --------------------------------------------------------------------------------------------------------

/**
 * Whether Claude Code's background time limit applies to a task: a chat session's background Bash (`local_bash`, live) — kind `shell`, or
 * one its Bash call (`call`) shows to be a Bash command whatever its kind: the reducer calls a Bash task whose description says "monitor"
 * a monitor (TF 5.8 task types). Not a Monitor tool's task (no Bash call: no deadline, TF 5.8), not a terminal session's task (read from
 * disk: the TUI's pty has no limit), and not the running turn's own foreground command (`background: false`), which has its own timeout.
 */
export function hasBackgroundLimit(task: BackgroundTask, call?: BashCall): boolean {
  return (task.kind === 'shell' || call !== undefined) && task.wireType === 'local_bash' && task.source === 'live' && task.background !== false;
}

/**
 * The CLI stopped it at its background time limit: proof by itself that it was a background Bash, whatever its kind and whether its call
 * is loaded, since a Monitor task has no deadline (TF 5.8).
 */
function stoppedAtLimit(task: BackgroundTask): boolean {
  return task.status === 'stopped' && task.stopReason === 'time_limit' && task.wireType === 'local_bash' && task.source === 'live';
}

export interface LimitEstimate {
  /** When Claude Code's clock started: the task's start, or the moment it moved to the background. */
  startAt: number;
  timeoutMs: number;
  /** The estimated stop: `startAt + timeoutMs`. */
  stopAt: number;
  /** The call's own `timeout` set it (clamped to 2 h); false: the 30-minute default. */
  fromCall: boolean;
  /** It moved to the background mid-run: the clock started at the move, with the default (TF 5.8). */
  moved: boolean;
}

/**
 * When Claude Code will stop a background command, as far as anything says: start = the task's `startedAt`, or `backgroundedAt` for a
 * command moved to the background (its start when the move time is unknown, which is earlier: never late); timeout = the call's own
 * `timeout` clamped to 2 h, else 30 min (a moved command always gets the default). undefined: no limit applies, or no start is known.
 */
export function limitEstimate(task: BackgroundTask, call?: BashCall): LimitEstimate | undefined {
  if (!hasBackgroundLimit(task, call)) return undefined;
  const moved = task.backgroundedAt !== undefined || call?.moved === true;
  const startAt = moved ? (task.backgroundedAt ?? task.startedAt) : task.startedAt;
  if (startAt === undefined || !Number.isFinite(startAt)) return undefined;
  const own = !moved && call?.timeoutMs !== undefined ? Math.min(call.timeoutMs, BACKGROUND_MAX_TIMEOUT_MS) : undefined;
  const timeoutMs = own ?? BACKGROUND_DEFAULT_TIMEOUT_MS;
  return { startAt, timeoutMs, stopAt: startAt + timeoutMs, fromCall: own !== undefined, moved };
}

/** `counting` down; `soon`: within LIMIT_SOON_MS of the estimate; `due`: past it and still running; `stopped`: the CLI stopped it there. */
export type LimitPhase = 'counting' | 'soon' | 'due' | 'stopped';

export interface LimitStatus {
  phase: LimitPhase;
  /** Absent once it stopped: only the stop itself is certain then, so nothing shows a time. */
  estimate?: LimitEstimate;
  /** Time to the estimated stop, never negative. */
  leftMs: number;
  /** How far along the bar is: the time since the start over the timeout, 0 to 1. */
  fraction: number;
}

/**
 * Where a task stands against its time limit, the one reading the List's bar and the notice both take. undefined: no limit applies (not a
 * chat session's background shell, or one that ended any other way), or nothing says when it started.
 */
export function limitStatus(task: BackgroundTask, call: BashCall | undefined, now: number): LimitStatus | undefined {
  if (stoppedAtLimit(task)) return { phase: 'stopped', leftMs: 0, fraction: 1 };
  if (!isTaskLive(task.status)) return undefined;
  const estimate = limitEstimate(task, call);
  if (!estimate) return undefined;
  const left = estimate.stopAt - now;
  const fraction = Math.min(1, Math.max(0, (now - estimate.startAt) / estimate.timeoutMs));
  const phase: LimitPhase = left <= 0 ? 'due' : left <= LIMIT_SOON_MS ? 'soon' : 'counting';
  return { phase, estimate, leftMs: Math.max(0, left), fraction };
}

// ---- words -------------------------------------------------------------------------------------------------------------

/** "5 min", "1 h 15 min", "2 h": whole minutes, at least 1, never negative. */
export function limitSpanText(ms: number): string {
  const mins = Math.max(1, Math.round((Number.isFinite(ms) ? ms : 0) / 60_000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "30 minutes", "2 hours", "1 hour 30 minutes": a timeout in a sentence. */
function spanWords(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const hours = h ? `${h} ${h === 1 ? 'hour' : 'hours'}` : '';
  const minutes = m ? `${m} ${m === 1 ? 'minute' : 'minutes'}` : '';
  return [hours, minutes].filter(Boolean).join(' ');
}

/** The List bar's label: "≈ 5 min left", or "may stop any moment" once the estimate has passed. '' after the stop. */
export function limitLeftText(status: LimitStatus): string {
  if (status.phase === 'stopped') return '';
  return status.phase === 'due' ? 'may stop any moment' : `≈ ${limitSpanText(status.leftMs)} left`;
}

/** "≈ 30 min limit" (or "≈ 2 h limit"): the notice's detail. */
export function limitTimeoutText(estimate: LimitEstimate): string {
  return `≈ ${limitSpanText(estimate.timeoutMs)} limit`;
}

/** Why the List bar's time is only an estimate; the phone's deck card closes the bar's sentence with it too. */
export const LIMIT_NOT_REPORTED = "Claude Code doesn't report the deadline.";

/** The List bar's tooltip: how the estimate was made, then why it is only one (DESIGN §6.1). */
export function limitBarTip(estimate: LimitEstimate, clock: (ms: number) => string = formatClock): { text: string; detail: string } {
  const at = clock(estimate.startAt);
  const text = estimate.moved
    ? `An estimate: it moved to the background at ${at}, and Claude Code stops a command moved there ${spanWords(estimate.timeoutMs)} later.`
    : estimate.fromCall
      ? `An estimate: it started at ${at} with a timeout of ${spanWords(estimate.timeoutMs)}, and Claude Code stops a background command at its timeout.`
      : `An estimate: it started at ${at}, and Claude Code stops a background command after ${spanWords(estimate.timeoutMs)} unless Claude set a longer timeout.`;
  return { text, detail: `${LIMIT_NOT_REPORTED} MuxCode's terminals have no limit.` };
}

/** The notice's ⓘ says this after the clock time; the phone's estimate sheet says it under its title. */
export const LIMIT_ESTIMATE_NOTE = "That's an estimate, not a deadline from Claude Code.";

/** "Stops at about 2:32 PM": the estimated clock time, the ⓘ tooltip's lead and the phone's estimate sheet's title. */
export function limitStopsAtText(estimate: Pick<LimitEstimate, 'stopAt'>, clock: (ms: number) => string = formatClock): string {
  return `Stops at about ${clock(estimate.stopAt)}`;
}

/** The notice's ⓘ tooltip: the estimated clock time, said to be an estimate (DESIGN §6.1). */
export function limitNoticeTip(estimate: LimitEstimate, clock: (ms: number) => string = formatClock): { text: string; detail: string } {
  const max = limitSpanText(BACKGROUND_MAX_TIMEOUT_MS);
  const how = estimate.moved
    ? `Claude Code stops a command moved to the background ${limitSpanText(estimate.timeoutMs)} after the move, and doesn't say when.`
    : `Claude Code stops a background command ${limitSpanText(BACKGROUND_DEFAULT_TIMEOUT_MS)} after it starts, or at the timeout Claude asked for (${max} at most), and doesn't say when.`;
  return {
    text: `${limitStopsAtText(estimate, clock)}. ${LIMIT_ESTIMATE_NOTE}`,
    detail: `${how} Terminals in MuxCode have no limit.`,
  };
}

/** How a command is named in a sentence (DESIGN §6.1): "The dev server" from "Start the dev server", else the command in mono. */
export interface LimitName {
  /** At the start of a sentence: "The dev server", or the command. */
  title: string;
  /** Inside one, as Claude wrote it: "the dev server", or the command. */
  phrase: string;
  /** The name is the command: shown in mono. */
  mono: boolean;
}

const LEADING_VERB = /^(?:start|run|launch|serve)\s+(?=\S)/i;
const TRAILING_BACKGROUND = /\s+in (?:the )?background$/i;

/** The command's first line ('' for none). */
export function commandHead(command: string | undefined): string {
  return (command ?? '').trim().split(/\r?\n/, 1)[0]!.trim();
}

/**
 * The naming rule: the call's description (else the task's title) without a leading Start / Run / Launch / Serve — "Start the dev server"
 * is "The dev server" — and without a trailing "in the background"; when that pattern does not fit, the command's first line in mono; with
 * no command known, the description in quotes.
 */
export function limitName(task: BackgroundTask, call?: BashCall): LimitName {
  const description = (call?.description ?? task.title ?? '').replace(/\s+/g, ' ').trim();
  const verb = LEADING_VERB.exec(description);
  if (verb) {
    const rest = description.slice(verb[0].length).replace(/[.\s]+$/, '').replace(TRAILING_BACKGROUND, '');
    if (rest) return { title: rest.charAt(0).toUpperCase() + rest.slice(1), phrase: rest, mono: false };
  }
  const head = commandHead(call?.command);
  if (head) return { title: head, phrase: head, mono: true };
  const quoted = `“${description || 'Background command'}”`;
  return { title: quoted, phrase: quoted, mono: false };
}

/** The restart's timeout, in words and in ms: "a 2-hour timeout (7200000 ms)". */
const MAX_TIMEOUT_WORDS = `a ${BACKGROUND_MAX_TIMEOUT_MS / 3_600_000}-hour timeout (${BACKGROUND_MAX_TIMEOUT_MS} ms)`;

/** `npm run dev` as inline Markdown code, with a longer fence when the command holds backticks. */
function inlineCode(text: string): string {
  let fence = '`';
  while (text.includes(fence)) fence += '`';
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * The message "Ask Claude to start it again" sends, through the composer's ↵ path (DESIGN §6.1): "Start the dev server again: run
 * `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows." A command of several lines goes in a
 * fenced block; with no command known, the name alone.
 */
export function restartMessage(name: LimitName, command: string | undefined): string {
  const tail = `in the background with ${MAX_TIMEOUT_WORDS}, the most Claude Code allows.`;
  const cmd = (command ?? '').trim();
  if (!cmd) return `Start ${name.phrase} again ${tail}`;
  if (/[\r\n]/.test(cmd)) {
    let fence = '```';
    while (cmd.includes(fence)) fence += '`';
    const lead = name.mono ? 'Run this command again' : `Start ${name.phrase} again: run this command`;
    return `${lead} ${tail}\n\n${fence}\n${cmd}\n${fence}`;
  }
  return name.mono ? `Run ${inlineCode(cmd)} again ${tail}` : `Start ${name.phrase} again: run ${inlineCode(cmd)} ${tail}`;
}

// ---- typing it into a terminal ------------------------------------------------------------------------------------------

export type TypeInRefusal = 'control' | 'too-long' | 'empty';

/**
 * Line breaks, every other C0/C1 control and DEL (a shell's line editor acts on them: ↵, ⌃J, Tab, Esc sequences), the Unicode line and
 * paragraph separators, and the bidi controls (they make the text on screen differ from the command that runs).
 */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/**
 * Why a command must not be typed into a terminal, or undefined when it may: MuxCode never types anything that could run by itself, so a
 * command holding a line break or any other control character is offered to copy instead, as is one too long to type in one go.
 */
export function typeInRefusal(command: string | undefined): TypeInRefusal | undefined {
  const cmd = command ?? '';
  if (!cmd.trim()) return 'empty';
  if (CONTROL.test(cmd)) return 'control';
  if (cmd.length > TYPE_IN_MAX_CHARS) return 'too-long';
  return undefined;
}

/** The sentence that says why a command is copied rather than typed in. */
export function typeInRefusalText(refusal: TypeInRefusal): string {
  switch (refusal) {
    case 'control':
      return "It has a line break or another control character, so MuxCode won't type it into a terminal, where it could run by itself. Copy it instead.";
    case 'too-long':
      return "It's too long to type into a terminal in one go. Copy it instead.";
    default:
      return "MuxCode doesn't have this command: it is in messages this window hasn't loaded.";
  }
}

// ---- the notice ---------------------------------------------------------------------------------------------------------

export type LimitNotice =
  | { state: 'soon'; task: BackgroundTask; call?: BashCall; name: LimitName; status: LimitStatus }
  | { state: 'stopped'; task: BackgroundTask; call?: BashCall; name: LimitName }
  | { state: 'in-terminal'; task: BackgroundTask; call?: BashCall; name: LimitName }
  | { state: 'several'; tasks: BackgroundTask[]; tone: 'warning' | 'info'; title: string };

export interface LimitNoticeInput {
  tasks: readonly BackgroundTask[];
  calls: BashCallIndex;
  now: number;
  /** Task ids the owner put away: ✕, Let it stop, asked Claude to start it again, or already run in a terminal. Never shown again. */
  dismissed?: ReadonlySet<string>;
  /** Task ids whose command waits, typed in, in one of the session's terminal tabs, until ↵ runs it there. */
  inTerminal?: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * A newer shell of the same command (or, with no command known, the same title): Claude started it again, which clears the stop — and a
 * command handed to a terminal tab, where a ↵ would now start a second copy.
 */
function restartedLater(task: BackgroundTask, call: BashCall | undefined, input: LimitNoticeInput): boolean {
  const command = call?.command.trim();
  return input.tasks.some((t) => {
    if (t.id === task.id || (t.startedAt ?? 0) <= (task.startedAt ?? 0)) return false;
    const otherCall = bashCallOf(t, input.calls);
    if (!hasBackgroundLimit(t, otherCall)) return false;
    const other = otherCall?.command.trim();
    return command && other ? other === command : t.title === task.title;
  });
}

/**
 * The notice above the composer (DESIGN §6.1), its state machine in one place:
 * - **soon**: within 5 min of its estimated stop, and up to LIMIT_OVERDUE_MS past it ("may stop any moment"), then it steps aside until
 *   the stop actually comes;
 * - **stopped**: the CLI stopped it at its time limit — cleared when Claude starts the same command again, whose new task gets its own
 *   notice before its own estimate;
 * - **several**: more than one command soon or stopped at once: one notice that counts them ("2 background commands stop in about 5 min");
 * - **in-terminal**: the owner moved a command to a terminal tab where it waits, typed in, for ↵ (until ↵ runs it, or ✕) — only while no
 *   other command is soon or stopped (that tab's own line says ↵ runs it), and not once Claude started the same command again.
 * Dismissed task ids (✕, Let it stop, asked, run in a terminal) never show. undefined: nothing to say.
 */
export function pickLimitNotice(input: LimitNoticeInput): LimitNotice | undefined {
  const dismissed = input.dismissed ?? NONE;
  const inTerminal = input.inTerminal ?? NONE;
  const soon: { task: BackgroundTask; call?: BashCall; status: LimitStatus }[] = [];
  const stopped: { task: BackgroundTask; call?: BashCall }[] = [];
  for (const task of input.tasks) {
    if (task.ambient || dismissed.has(task.id) || inTerminal.has(task.id)) continue;
    const call = bashCallOf(task, input.calls);
    const status = limitStatus(task, call, input.now);
    if (!status) continue;
    if (status.phase === 'soon' || (status.phase === 'due' && input.now - status.estimate!.stopAt < LIMIT_OVERDUE_MS)) {
      soon.push({ task, ...(call ? { call } : {}), status });
    } else if (status.phase === 'stopped' && !restartedLater(task, call, input)) {
      stopped.push({ task, ...(call ? { call } : {}) });
    }
  }
  soon.sort((a, b) => a.status.estimate!.stopAt - b.status.estimate!.stopAt);
  stopped.sort((a, b) => (b.task.endedAt ?? 0) - (a.task.endedAt ?? 0));
  const count = soon.length + stopped.length;
  if (count === 0) {
    const handedOff = input.tasks.find((t) => inTerminal.has(t.id) && !dismissed.has(t.id) && !restartedLater(t, bashCallOf(t, input.calls), input));
    if (!handedOff) return undefined;
    const call = bashCallOf(handedOff, input.calls);
    return { state: 'in-terminal', task: handedOff, ...(call ? { call } : {}), name: limitName(handedOff, call) };
  }
  if (count === 1) {
    const one = soon[0] ?? stopped[0]!;
    const name = limitName(one.task, one.call);
    return soon[0]
      ? { state: 'soon', task: soon[0].task, ...(soon[0].call ? { call: soon[0].call } : {}), name, status: soon[0].status }
      : { state: 'stopped', task: one.task, ...(one.call ? { call: one.call } : {}), name };
  }
  const first = soon[0]?.status;
  const title = limitSeveralTitle(count, stopped.length, first ? { leftMs: first.leftMs, due: first.phase === 'due' } : undefined);
  return { state: 'several', tasks: [...soon.map((s) => s.task), ...stopped.map((s) => s.task)], tone: soon.length ? 'warning' : 'info', title };
}

/** "stops in about 5 min", or "may stop any moment" once the estimate has passed: a soon command's verb. */
export function limitSoonVerb(leftMs: number, due: boolean): string {
  return due ? 'may stop any moment' : `stops in about ${limitSpanText(leftMs)}`;
}

/**
 * One title for several commands: "2 background commands stop in about 5 min" (the soonest's time), "… may stop any moment", "… stopped
 * at their time limit", "… are at or near their time limit".
 */
export function limitSeveralTitle(count: number, stopped: number, soonest?: { leftMs: number; due: boolean }): string {
  if (stopped === 0) {
    return soonest?.due ? `${count} background commands may stop any moment` : `${count} background commands stop in about ${limitSpanText(soonest?.leftMs ?? 0)}`;
  }
  return stopped >= count ? `${count} background commands stopped at their time limit` : `${count} background commands are at or near their time limit`;
}

/** What follows the name in a single command's notice title: "stops in about 5 min", "may stop any moment", "stopped at its time limit". */
export function limitNoticeVerb(notice: Exclude<LimitNotice, { state: 'several' }>): string {
  switch (notice.state) {
    case 'soon':
      return limitSoonVerb(notice.status.leftMs, notice.status.phase === 'due');
    case 'stopped':
      return 'stopped at its time limit';
    default:
      return 'is ready in a terminal';
  }
}

// ---- the session summary's copy -----------------------------------------------------------------------------------------

/**
 * What a session summary says about the time limit (SessionSummary.backgroundLimit; ARCHITECTURE §5.8 summaries, docs/REMOTE.md §7.1):
 * the notice main would show (pickLimitNotice, with no window's dismissals), in fields a client that holds neither the task list nor
 * the Bash calls can word — the phone's Inbox deck — and the verdict the phone's session notice defers to. `handedOff`: commands the
 * owner handed to a terminal on the Mac that is still open (Run it / Move it to a terminal: TerminalOpenOptions.limitTaskId), which
 * run — or wait for ↵ — there now, so no client offers to have Claude start a second copy. undefined: nothing to say. Stable between the edges that change it
 * (no `now` in it), so a summary recomputed for any other reason is byte-identical and nothing is sent.
 */
export function summaryLimit(
  tasks: readonly BackgroundTask[], calls: BashCallIndex, now: number, handedOff?: ReadonlySet<string>,
): SessionBackgroundLimit | undefined {
  const notice = pickLimitNotice({ tasks, calls, now, ...(handedOff?.size ? { dismissed: handedOff } : {}) });
  if (!notice || notice.state === 'in-terminal') return undefined;
  const members = notice.state === 'several' ? notice.tasks : [notice.task];
  const read = members.map((task) => {
    const call = bashCallOf(task, calls);
    return { task, call, status: limitStatus(task, call, now) };
  });
  const first = read[0]!;
  const estimate = first.status?.estimate;
  const command = first.call?.command.trim();
  const atOf = (m: (typeof read)[number]) => (m.status?.estimate ? m.status.estimate.stopAt - LIMIT_SOON_MS : (m.task.endedAt ?? 0));
  const out: SessionBackgroundLimit = {
    state: notice.state,
    taskId: first.task.id,
    name: { ...limitName(first.task, first.call) },
    ...(command && command.length <= TYPE_IN_MAX_CHARS ? { command } : {}),
    ...(estimate
      ? { stopAt: estimate.stopAt, startAt: estimate.startAt, timeoutMs: estimate.timeoutMs, fromCall: estimate.fromCall, moved: estimate.moved }
      : {}),
    at: Math.min(...read.map(atOf)),
  };
  if (notice.state === 'several') {
    out.taskIds = read.map((m) => m.task.id);
    out.stoppedCount = read.filter((m) => m.status?.phase === 'stopped').length;
  }
  return out;
}

/**
 * The moments a session's summary changes by the clock alone, after `now`: each live background command's soon edge (5 min before its
 * estimated stop) and the end of its "may stop any moment" (LIMIT_OVERDUE_MS past it). Main re-summarises at the next one, so the
 * heads-up reaches a phone that sees only summaries. A command handed to a terminal (`handedOff`, as summaryLimit) has none.
 */
export function limitEdges(tasks: readonly BackgroundTask[], calls: BashCallIndex, now: number, handedOff?: ReadonlySet<string>): number[] {
  const edges: number[] = [];
  for (const task of tasks) {
    if (task.ambient || !isTaskLive(task.status) || handedOff?.has(task.id)) continue;
    const estimate = limitEstimate(task, bashCallOf(task, calls));
    if (!estimate) continue;
    for (const edge of [estimate.stopAt - LIMIT_SOON_MS, estimate.stopAt + LIMIT_OVERDUE_MS]) if (edge > now) edges.push(edge);
  }
  return edges;
}

const LIMIT_STATES: ReadonlySet<string> = new Set(['soon', 'stopped', 'several']);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * SessionSummary.backgroundLimit, read leniently (CLAUDE.md): undefined for anything this build cannot word — an unknown state, no task
 * id, no name — and an optional field it cannot read is dropped rather than trusted. Unknown fields are ignored.
 */
export function readSummaryLimit(v: unknown): SessionBackgroundLimit | undefined {
  if (!isObj(v) || typeof v.state !== 'string' || !LIMIT_STATES.has(v.state)) return undefined;
  if (typeof v.taskId !== 'string' || !v.taskId || !isObj(v.name) || typeof v.name.title !== 'string' || !v.name.title) return undefined;
  const name = { title: v.name.title, phrase: typeof v.name.phrase === 'string' && v.name.phrase ? v.name.phrase : v.name.title, mono: v.name.mono === true };
  const out: SessionBackgroundLimit = { state: v.state as SessionBackgroundLimit['state'], taskId: v.taskId, name, at: finite(v.at) ? v.at : 0 };
  if (typeof v.command === 'string' && v.command.trim()) out.command = v.command;
  if (finite(v.stopAt)) out.stopAt = v.stopAt;
  if (finite(v.startAt)) out.startAt = v.startAt;
  if (finite(v.timeoutMs) && v.timeoutMs > 0) out.timeoutMs = v.timeoutMs;
  if (typeof v.fromCall === 'boolean') out.fromCall = v.fromCall;
  if (typeof v.moved === 'boolean') out.moved = v.moved;
  if (Array.isArray(v.taskIds)) {
    const ids = v.taskIds.filter((id): id is string => typeof id === 'string' && !!id);
    if (ids.length) out.taskIds = ids;
  }
  if (finite(v.stoppedCount) && v.stoppedCount >= 0) out.stoppedCount = Math.floor(v.stoppedCount);
  return out;
}

/** Every task a summary's time limit is about: the one, or each of several. */
export function summaryLimitTaskIds(limit: SessionBackgroundLimit): string[] {
  return limit.taskIds?.length ? [...limit.taskIds] : [limit.taskId];
}

/** The estimate a summary's soon state carries, whole, or undefined (a stop has none; an older Mac may send only `stopAt`). */
export function summaryEstimate(limit: SessionBackgroundLimit): LimitEstimate | undefined {
  if (limit.stopAt === undefined || limit.startAt === undefined || limit.timeoutMs === undefined) return undefined;
  return { startAt: limit.startAt, timeoutMs: limit.timeoutMs, stopAt: limit.stopAt, fromCall: limit.fromCall === true, moved: limit.moved === true };
}

/**
 * Whether a summary's time limit still has something to say at `now`, on this client's clock: a soon command steps aside
 * LIMIT_OVERDUE_MS past its estimate, as the notice does, even before the summary that says so arrives.
 */
export function summaryLimitShown(limit: SessionBackgroundLimit, now: number): boolean {
  return !(limit.state === 'soon' && limit.stopAt !== undefined && now - limit.stopAt >= LIMIT_OVERDUE_MS);
}

/** The soonest command's reading at `now`: time left (never negative) and whether its estimate has passed. */
function soonAt(limit: SessionBackgroundLimit, now: number): { leftMs: number; due: boolean } | undefined {
  return limit.stopAt === undefined ? undefined : { leftMs: Math.max(0, limit.stopAt - now), due: now >= limit.stopAt };
}

/** The notice's title from a summary: "The dev server stops in about 5 min", "… stopped at its time limit", "2 background commands …". */
export function summaryLimitTitle(limit: SessionBackgroundLimit, now: number): string {
  if (limit.state === 'several') {
    const ids = summaryLimitTaskIds(limit);
    return limitSeveralTitle(ids.length, limit.stoppedCount ?? 0, soonAt(limit, now));
  }
  if (limit.state === 'stopped') return `${limit.name.title} stopped at its time limit`;
  const soon = soonAt(limit, now);
  return `${limit.name.title} ${limitSoonVerb(soon?.leftMs ?? 0, soon?.due ?? false)}`;
}

/** The Inbox row's words after "Time limit": "The dev server stops in about 5 min", "The dev server stopped", or the several title. */
export function summaryLimitLine(limit: SessionBackgroundLimit, now: number): string {
  return limit.state === 'stopped' ? `${limit.name.title} stopped` : summaryLimitTitle(limit, now);
}
