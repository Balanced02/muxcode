// The session screen's background time-limit notice (DESIGN §6.17; the Mac's notice above the composer, DESIGN §6.1; TF 5.8): what it
// says, what its two sheets say, and the one thing it can do from a phone.
//
// Every word and every state is the Mac's, from `@shared/agents/backgroundLimit` — `pickLimitNotice` over the session's task list and
// its Bash calls, `limitNoticeVerb`, `limitTimeoutText`, `limitNoticeTip`, `restartMessage` — so the phone and the Mac cannot disagree.
//
// **Main's summary decides whether there is anything to say** (`SessionSummary.backgroundLimit`, the deck card's own source). The phone
// opens a session's newest 60 items, so the Bash call behind a long-running command is often older than its window: without it the
// estimate would fall back to the 30-minute default, the restart message would lose the command, and "Claude started it again" would
// be judged by title. Main reads every item, and knows what was handed to a terminal at the Mac. So the notice speaks only of a command
// the summary names, and the call the window lacks for the command the summary is about (several: the first) is made from the summary's
// (`summaryCall`): the card and the notice say the same thing.
// What differs is only what a phone can do:
//
//   - **No terminal.** `terminal:open` needs the `shell` capability, the phone has no terminal screen to show the typed-in line, and a
//     terminal it opened would close with its link (docs/REMOTE.md §3.2, §1.4). So "Move it to a terminal" and "Run it in a terminal"
//     are named as the Mac's buttons, in text, never drawn as controls.
//   - **No hover.** The Mac's ⓘ tooltip is a sheet here, and so is the message "Ask Claude to start it again" sends: nothing is sent
//     the owner has not read.
//   - **Asking is an ordinary send.** One `conversations.send(id, message)` with no options — ↵ semantics: main queues it while a
//     turn runs, never sends it now, and stamps it the owner's (origin human, TF 5.4) as it does every phone send. The button reads
//     "Queue it" or "Send" by whether a turn runs, and is off with the composer's own reason when the session cannot send.
//   - **Dismissals are this phone's** (src/inbox/memory.ts `dismissedLimits`, shared with the deck's card): the Mac's notice is the
//     Mac's own.
//
// Every time shown is an estimate and says so, in the phone's clock format (`formatClock`). Pure TypeScript: no React, no React Native.

import {
  bashCallOf, limitNoticeTip, limitNoticeVerb, limitSpanText, limitStopsAtText, limitTimeoutText, pickLimitNotice, restartMessage,
  summaryLimitTaskIds, LIMIT_ESTIMATE_NOTE, type BashCall, type BashCallIndex, type LimitEstimate, type LimitName,
} from '@shared/agents/backgroundLimit';
import { formatClock } from '@shared/format';
import type { SessionBackgroundLimit, SessionPhase } from '@shared/models';
import type { BackgroundTask } from '@shared/transcript/background';

import { sendBlocker } from '../composer/queue';
import type { ControlState } from './controls';

/** The Mac's two terminal buttons, by name, where the Mac's notice draws them. */
export const MAC_RUN_LINE = 'Run it in a terminal on your Mac: no time limit there.';
export const MAC_MOVE_LINE = { lead: 'To keep it running with no limit, use ', strong: 'Move it to a terminal', tail: " on your Mac. This phone doesn't open terminals." } as const;

export interface EstimateFact {
  key: string;
  value: string;
  /** The command: drawn in mono. */
  mono?: boolean;
  /** A word after the value, in meta: "Claude set no timeout", "about 5 min from now". */
  note?: string;
}

/** The notice's ⓘ, as a sheet: the Mac's tooltip words, with the times the notice's second line had to drop. */
export interface EstimateSheetModel {
  /** "Stops at about 2:32 PM". */
  title: string;
  /** The command's name, "The dev server" (Sheet's subtitle is a plain string: the command goes in the facts, in mono). */
  subtitle: string;
  /** "That's an estimate, not a deadline from Claude Code." */
  note: string;
  facts: EstimateFact[];
  /** limitNoticeTip's detail: how Claude Code decides, and that terminals have no limit. */
  detail: string;
  mac: typeof MAC_MOVE_LINE;
}

export type LimitNoticeModel =
  | {
      state: 'soon';
      /** Identifies what is on screen: one announcement per state, and a sheet opened for another state closes. */
      key: string;
      tone: 'warning';
      taskIds: string[];
      name: LimitName;
      verb: string;
      /** The whole title, for VoiceOver and the announcement. */
      title: string;
      /** The command on the second line, in mono — absent when the name already is the command, or when it is not known here. */
      command?: string;
      /** "≈ 30 min limit". */
      limitText: string;
      sheet: EstimateSheetModel;
    }
  | {
      state: 'stopped';
      key: string;
      tone: 'neutral';
      taskIds: string[];
      name: LimitName;
      verb: string;
      title: string;
      command?: string;
      /** What "Ask Claude to start it again" sends, word for word (restartMessage). */
      message: string;
      macLine: string;
    }
  | {
      /** Several commands at once: one line, ✕ only (the Mac's Show in Agents has nothing to show on the phone's wall, which draws no shells). */
      state: 'several';
      key: string;
      tone: 'warning' | 'neutral';
      taskIds: string[];
      title: string;
    };

export interface LimitNoticeInput {
  tasks: readonly BackgroundTask[] | undefined;
  /** The Bash calls in the phone's window of the transcript (the newest 60 items, and what was loaded before them). */
  calls: BashCallIndex;
  /**
   * The session summary's time limit (`readSummaryLimit(summary.backgroundLimit)`): main's notice over the whole transcript. Only a task
   * it names is shown; undefined, nothing is.
   */
  limit: SessionBackgroundLimit | undefined;
  now: number;
  /** Task ids put away on this phone (memory.ts `dismissedTaskIds`). */
  dismissed: ReadonlySet<string>;
  clock?: (ms: number) => string;
}

/** The facts under the estimate sheet's note: the command and the start are facts; the limit and the stop carry ≈. */
function estimateFacts(estimate: LimitEstimate, command: string | undefined, now: number, clock: (ms: number) => string): EstimateFact[] {
  const left = estimate.stopAt - now;
  const limitNote = estimate.moved ? 'the default, from the move' : estimate.fromCall ? 'the timeout Claude set' : 'Claude set no timeout';
  return [
    ...(command ? [{ key: 'Command', value: command, mono: true }] : []),
    { key: estimate.moved ? 'Moved to the background' : 'Started', value: clock(estimate.startAt) },
    { key: 'Limit', value: `≈ ${limitSpanText(estimate.timeoutMs)}`, note: limitNote },
    { key: 'Stops', value: `≈ ${clock(estimate.stopAt)}`, note: left <= 0 ? 'may stop any moment' : `about ${limitSpanText(left)} from now` },
  ];
}

/**
 * The Bash call of the task the summary is about, made from the summary when the window lacks it: the command (when the summary has
 * it), the call's own timeout when the estimate came from it, and a move — what main read from the call itself.
 */
export function summaryCall(task: BackgroundTask, limit: SessionBackgroundLimit): BashCall {
  return {
    toolUseId: task.toolUseId ?? '',
    command: limit.command ?? '',
    taskId: task.id,
    moved: limit.moved === true,
    ...(limit.fromCall === true && limit.timeoutMs !== undefined ? { timeoutMs: limit.timeoutMs } : {}),
  };
}

/** The command's first line, or nothing ('' is no command). */
function firstLine(command: string | undefined): string | undefined {
  const line = (command ?? '').trim().split(/\r?\n/, 1)[0]?.trim();
  return line ? line : undefined;
}

/**
 * What the notice shows, or undefined when it has nothing to say: the Mac's state machine on the phone's copy of the task list, over the
 * tasks the summary names, less what this phone put away. A task the summary does not name is left out — main, which holds the whole
 * transcript, has nothing to say about it (or it was handed to a terminal on the Mac) — but stays in the list, so a newer copy of a
 * stopped command still clears it. Nothing is typed into a terminal from a phone, so the Mac's in-terminal state never comes up here.
 */
export function limitNoticeModel(i: LimitNoticeInput): LimitNoticeModel | undefined {
  if (!i.tasks?.length || !i.limit) return undefined;
  const clock = i.clock ?? formatClock;
  const limit = i.limit;
  const named = new Set(summaryLimitTaskIds(limit));
  const dismissed = new Set(i.dismissed);
  for (const t of i.tasks) if (!named.has(t.id)) dismissed.add(t.id);
  // The summary's task, with its Bash call older than the window: the call main read, from the summary.
  const first = i.tasks.find((t) => t.id === limit.taskId);
  const filled = first && !bashCallOf(first, i.calls) ? summaryCall(first, limit) : undefined;
  const calls = filled ? { byToolUseId: i.calls.byToolUseId, byTaskId: new Map(i.calls.byTaskId).set(limit.taskId, filled) } : i.calls;
  const notice = pickLimitNotice({ tasks: i.tasks, calls, now: i.now, dismissed });
  if (!notice || notice.state === 'in-terminal') return undefined;
  if (notice.state === 'several') {
    const taskIds = notice.tasks.map((t) => t.id);
    return { state: 'several', key: `several:${taskIds.join(',')}`, tone: notice.tone === 'warning' ? 'warning' : 'neutral', taskIds, title: notice.title };
  }
  const { task, call } = notice;
  // A call made from the summary has no description to name it by: the summary's name is main's, from the call itself.
  const name = filled && task.id === limit.taskId ? limit.name : notice.name;
  const verb = limitNoticeVerb(notice);
  const title = `${name.title} ${verb}`;
  const shown = name.mono ? undefined : firstLine(call?.command);
  if (notice.state === 'soon') {
    const estimate = notice.status.estimate!;
    const tip = limitNoticeTip(estimate, clock);
    return {
      state: 'soon', key: `soon:${task.id}`, tone: 'warning', taskIds: [task.id], name, verb, title,
      ...(shown ? { command: shown } : {}),
      limitText: limitTimeoutText(estimate),
      sheet: {
        title: limitStopsAtText(estimate, clock),
        subtitle: name.title,
        note: LIMIT_ESTIMATE_NOTE,
        facts: estimateFacts(estimate, firstLine(call?.command), i.now, clock),
        detail: tip.detail,
        mac: MAC_MOVE_LINE,
      },
    };
  }
  return {
    state: 'stopped', key: `stopped:${task.id}`, tone: 'neutral', taskIds: [task.id], name, verb, title,
    ...(shown ? { command: shown } : {}),
    message: restartMessage(name, call?.command),
    macLine: MAC_RUN_LINE,
  };
}

// ---- asking Claude to start it again -------------------------------------------------------------------------------------------

/** What the ask depends on: the composer's own conditions, minus a draft (the message is the restart message, never the draft). */
export interface AskConditions {
  connected: boolean;
  phase?: SessionPhase;
  archived?: boolean;
  /** `controls.send`: the Mac's policy for `conversations:send` (always `allow` today, but the Mac's copy decides). */
  send: ControlState;
}

/**
 * A turn holds the message until it ends: running, or paused on a permission request (main's `isTurnActive`). The composer's own
 * button reads Send on a paused turn because it sits under the request card; this sheet has to say where the message goes.
 */
export function turnHoldsMessage(phase: SessionPhase | undefined): boolean {
  return phase === 'running' || phase === 'requires_action';
}

/**
 * Why the ask cannot go: the composer's own reason (`sendBlocker` — the connection, the archive, a limit, a switch, a start), else the
 * Mac's policy for the channel, exactly as the composer gates its Send. undefined: it can.
 */
export function askBlocker(c: AskConditions): string | undefined {
  const blocked = sendBlocker({ connected: c.connected, ...(c.phase ? { phase: c.phase } : {}), ...(c.archived ? { archived: true } : {}), draft: '' });
  return blocked ?? (c.send.enabled ? undefined : c.send.reason ?? 'Not available from this phone.');
}

export interface AskSheetModel {
  title: string;
  subtitle: string;
  /** The uppercase label over the message. */
  section: string;
  /** Drawn literally, backticks included: that is how the session's user bubble will show it. */
  message: string;
  /** Where it goes: into the queue while a turn runs, or now. */
  sentence: string;
  confirmLabel: 'Queue it' | 'Send';
  enabled: boolean;
  /** Why the button is off, under it (present exactly when it is). */
  reason?: string;
}

export function askSheetModel(message: string, c: AskConditions): AskSheetModel {
  const queued = turnHoldsMessage(c.phase);
  const reason = askBlocker(c);
  return {
    title: 'Ask Claude to start it again',
    subtitle: 'Sends one message in this session.',
    section: 'Sends Claude this message',
    message,
    sentence: queued
      ? 'Claude is working, so it waits in the queue and goes when this turn ends. Until then you can edit it or remove it from the queue.'
      : "Claude isn't working, so it goes now, as if you had typed it.",
    confirmLabel: queued ? 'Queue it' : 'Send',
    enabled: reason === undefined,
    ...(reason !== undefined ? { reason } : {}),
  };
}

/** The slice of the remote API asking needs: one ordinary send. */
export interface AskApi {
  conversations: { send(conversationId: string, text: string): Promise<unknown> };
}

export interface AskFlowState {
  /** The message the open sheet is for, fixed when it opened: a change under the sheet never changes what it sends. */
  open?: { conversationId: string; taskIds: string[]; message: string };
  busy: boolean;
  /** Why the last confirm did not send, in the Mac's words. Kept on the open sheet until the next confirm or close. */
  problem?: string;
}

export interface AskFlow {
  state(): AskFlowState;
  /** Opens the sheet for one notice. Nothing is sent until `confirm`. */
  open(o: { conversationId: string; taskIds: readonly string[]; message: string }): void;
  /** Ignored while the send is in flight: its answer has to land on the sheet the owner is looking at. */
  close(): void;
  /** One `conversations.send` for the open sheet; a second tap while it is in flight sends nothing. */
  confirm(blocker?: string): Promise<boolean>;
}

/** A send that failed: the Mac's sentence, which says what happened (src/approvals/errors.ts covers requests; a send is simpler). */
function sendProblem(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "Your Mac didn't take the message. Nothing was sent.";
}

/**
 * The ask's rules, apart from React so the tests can hold it (BackgroundLimitNotice.tsx is the hook over it): open shows the exact
 * message; confirm sends it once, through `conversations.send` with nothing but the session and the text — never `interrupt`, so it is
 * queued while a turn runs and never sent now; a send the Mac took closes the sheet and puts the notice away on this phone
 * (`onAsked`); a refusal stays on the sheet. With a blocker nothing is sent.
 */
export function createAskFlow(o: {
  api(): AskApi | null;
  onAsked(conversationId: string, taskIds: readonly string[]): void;
  onChange(state: AskFlowState): void;
}): AskFlow {
  let state: AskFlowState = { busy: false };
  const set = (next: AskFlowState) => {
    state = next;
    o.onChange(next);
  };
  return {
    state: () => state,
    open(req) {
      if (state.busy) return;
      set({ busy: false, open: { conversationId: req.conversationId, taskIds: [...req.taskIds], message: req.message } });
    },
    close() {
      if (state.busy) return;
      set({ busy: false });
    },
    async confirm(blocker) {
      const open = state.open;
      if (!open || state.busy) return false;
      if (blocker) {
        set({ open, busy: false, problem: blocker });
        return false;
      }
      const api = o.api();
      if (!api) {
        set({ open, busy: false, problem: 'Not connected to your Mac. Nothing was sent.' });
        return false;
      }
      set({ open, busy: true });
      try {
        await api.conversations.send(open.conversationId, open.message);
      } catch (e) {
        set({ open, busy: false, problem: sendProblem(e) });
        return false;
      }
      o.onAsked(open.conversationId, open.taskIds);
      set({ busy: false });
      return true;
    },
  };
}
