// The inbox model (DESIGN §6.8 Inbox): every session sorted into Needs you / Ready to review / Running / Idle, the needs sorted by urgency
// (a paused turn first, then limits, then errors, then — on the phone — a background command's time limit; oldest first inside each), the
// row text, the "waiting 6m" age, auto-advance after a decision and selection reconciliation when the list changes under it.
//
// ONE model for both clients (docs/REMOTE.md §7): Mission Control's inbox on the Mac and the phone's Inbox deck classify, order and word
// the same sessions with these functions, so the two can never disagree about what needs the owner or in what order. Only what one
// client has and the other does not stays with it: the desktop's two-pane layout and key pacing (`mission/inbox/inboxLayout.ts`) and
// its Myers line diff, which it passes in as `RowContext.editHunks`; the phone's deck (`apps/mobile/src/inbox/deck.ts`).
//
// One switch tells the two clients apart, and it is the input's, not the model's: `timeLimitCards`. The phone's deck turns it on, so a
// session whose background command is near or at its time limit (SessionSummary.backgroundLimit, main's own pickLimitNotice) is a card
// of its own, "Time limit"; Mission Control leaves it off, because the Mac already says so on the Agents List row and above the composer
// (ARCHITECTURE §9.72), and the owner kept it at those two.
//
// Pure: no React, no stores, no DOM, no node, and `now` is always passed in. Every field it reads is a real one (SessionSummary,
// LiveSessionState, PermissionRequest.createdAt, LimitBlock, AccountUsageState); what is unknown stays unknown (an age is never guessed).

import { accountAvailability } from '../accounts';
import { readSummaryLimit, summaryLimitLine, summaryLimitShown, summaryLimitTaskIds } from '../agents/backgroundLimit';
import { formatClock } from '../format';
import type { Account, AccountUsageState, LimitBlock, LiveSessionState, PermissionRequest, SessionBackgroundLimit, SessionSummary } from '../models';
import { asToolItem, promptKind, questionsOf, requestTarget, requestVerb } from '../permissionRequest';
import { cardTime } from '../transcript/mission';
import { EDIT_TOOLS, editHunks as sharedEditHunks, patchStats, type Hunk, type ToolItem } from '../transcript/tools';
import { formatResetTime, limitName } from '../usage/format';
import type { ClearedEntry } from './cleared';

/** An error older than this is history, not a decision: it drops to Idle (its row still says the last turn failed). */
export const ERROR_FRESH_MS = 24 * 3600_000;
/** A cleared row keeps its "✓ allowed" tag this long. */
export const JUST_CLEARED_MS = 60_000;
/** Idle rows shown before "Show N more". */
export const IDLE_VISIBLE = 8;
/** Cleared rows shown before "Show N earlier". */
export const CLEARED_VISIBLE = 2;
/** Above this many segments the progress strip becomes proportional. */
export const PROGRESS_MAX_SEGMENTS = 24;
/** Tool calls in the "In this session" digest. */
export const DIGEST_TOOLS = 5;

export type InboxSection = 'needs' | 'review' | 'running' | 'idle';
export type InboxKind = 'permission' | 'plan' | 'question' | 'limit' | 'error' | 'timeLimit' | 'review' | 'running' | 'scheduled' | 'idle';

export const INBOX_SECTIONS: readonly InboxSection[] = ['needs', 'review', 'running', 'idle'];

export const SECTION_LABEL: Record<InboxSection, string> = { needs: 'Needs you', review: 'Ready to review', running: 'Running', idle: 'Idle' };
export const KIND_LABEL: Record<InboxKind, string> = {
  permission: 'Permission', plan: 'Plan', question: 'Question', limit: 'Usage limit', error: 'Error', timeLimit: 'Time limit',
  review: 'Ready to review', running: 'Running', scheduled: 'Resume scheduled', idle: 'Idle',
};

export interface InboxItem {
  conversationId: string;
  section: InboxSection;
  kind: InboxKind;
  /** The summary with `live` replaced by the effective live state. */
  summary: SessionSummary;
  /** liveOverrides[id] ?? summary.live: the session store's fresh state wins over a (debounced) summary. */
  live?: LiveSessionState;
  /** The head request (permission / plan / question). */
  request?: PermissionRequest;
  /** Requests waiting in total. */
  waiting: number;
  /** When it started waiting on the owner (needs items only); undefined = unknown, never guessed. */
  since?: number;
  accountId?: string;
  /** limit / scheduled: when the limit resets (or the resume is due); null = unknown. */
  resetsAt?: number | null;
  /** limit: the block behind it (the session's own, else the account's). */
  block?: LimitBlock;
  /** error (and a stale error in idle): the first line of what failed; errorKey identifies that failure for "Dismiss". */
  errorText?: string;
  errorKey?: string;
  /** timeLimit: the summary's background time limit (SessionSummary.backgroundLimit, read leniently). */
  timeLimit?: SessionBackgroundLimit;
}

export interface InboxInput {
  summaries: readonly SessionSummary[];
  liveOverrides: Readonly<Record<string, LiveSessionState | undefined>>;
  /**
   * Requests this window answered (sessionStore answeredPermissions) of sessions whose own live state it does not hold yet (the open
   * has not returned): they are dropped from the summary's copy, so a debounced summary cannot bring an answered request back.
   */
  answered?: Readonly<Record<string, readonly string[] | undefined>>;
  usage: Readonly<Record<string, AccountUsageState | undefined>>;
  accounts: readonly Account[];
  dismissedErrors: ReadonlySet<string>;
  /**
   * A background command's time limit is a card ("Time limit", after errors): the phone's deck sets it, Mission Control on the Mac does
   * not (it shows the limit on the Agents List and above the composer). Absent: off.
   */
  timeLimitCards?: boolean;
  /** Time limits put away on this client (`limitKey(conversationId, taskId)`): Let it stop, Leave it stopped, asked Claude, ✕. */
  dismissedLimits?: ReadonlySet<string>;
  now: number;
}

export interface InboxModel {
  /** Always four, in order needs, review, running, idle. */
  sections: { id: InboxSection; items: InboxItem[] }[];
  /** Navigation order: the sections concatenated (the view limits idle to what it shows). */
  flat: InboxItem[];
  byId: Map<string, InboxItem>;
  /** Sessions (not requests) that need the owner. */
  needsCount: number;
}

const firstLine = (s: string) => s.split('\n').find((l) => l.trim())?.trim() ?? '';
const RUNNING_PHASES = new Set(['starting', 'running', 'switching']);

interface ClassifyContext {
  usage: InboxInput['usage'];
  accounts: InboxInput['accounts'];
  dismissedErrors: ReadonlySet<string>;
  timeLimitCards?: boolean;
  dismissedLimits?: ReadonlySet<string>;
  now: number;
}

/** How a client remembers a time limit it put away: per session and task, as `errorKey` is per session and failure. */
export function limitKey(conversationId: string, taskId: string): string {
  return `${conversationId}:${taskId}`;
}

/**
 * The summary's time limit when it is a card: the switch is on, it is readable, it still has something to say on this clock (a soon
 * command steps aside LIMIT_OVERDUE_MS past its estimate), and not every command it is about was put away here.
 */
function timeLimitCard(summary: SessionSummary, o: ClassifyContext): SessionBackgroundLimit | undefined {
  if (!o.timeLimitCards) return undefined;
  const limit = readSummaryLimit(summary.backgroundLimit);
  if (!limit || !summaryLimitShown(limit, o.now)) return undefined;
  const dismissed = o.dismissedLimits;
  if (dismissed?.size && summaryLimitTaskIds(limit).every((t) => dismissed.has(limitKey(summary.conversation.id, t)))) return undefined;
  return limit;
}

/**
 * One session's section and kind. First match wins; `live` is the effective live state, so a request this window answered (and
 * removed optimistically) never comes back from a stale summary.
 * 1. a pending request → needs (permission / plan / question, by how it is answered: promptKind)
 * 2. limited (live phase, or main's resting limit: status awaiting with no live, SessionManager.summaries) → needs/limit, or
 *    idle/scheduled when a resume at reset is armed
 * 3. error (live phase, or an error as the latest activity of a session not running) → needs/error while fresh and not dismissed,
 *    else idle (the row still names the failure) — unless a time limit has a card
 * 3b. a background command near or at its time limit (`timeLimitCards` only; SessionSummary.backgroundLimit) → needs/timeLimit. Before
 *    Running on purpose: a session whose only running work is the dev server counts as running, and the heads-up would never come.
 * 4. requires_action with nothing pending → running (main flips it to running once the last request is answered)
 * 5. starting / running / switching, or background agents still running (summary.backgroundTasks, else the live state's) → running.
 *    The summary's own `running` status is not read while a live state exists: it is missionStatus() of an older copy of that same
 *    live state plus the background count, so once this window's fresh live state says the turn ended, a debounced summary must not
 *    hold the session in Running. Without any live state the summary's status is all there is.
 * 6. status review → review; 7. idle.
 */
export function classify(summary: SessionSummary, live: LiveSessionState | undefined, o: ClassifyContext): InboxItem {
  const id = summary.conversation.id;
  const accountId = live?.accountId ?? summary.accountId;
  const base = { conversationId: id, summary: { ...summary, live }, live, accountId, waiting: 0 };
  const pending = live?.pendingPermissions ?? [];
  if (pending.length > 0) {
    const request = pending[0]!;
    const k = promptKind(request);
    // A computer control card is a permission like any other in the Inbox (ARCHITECTURE §5.21); its own card is picked by the view.
    return { ...base, section: 'needs', kind: k === 'tool' || k === 'computer' ? 'permission' : k, request, waiting: pending.length };
  }
  if (live?.phase === 'limited' || (summary.status === 'awaiting' && !live)) {
    const account = o.accounts.find((a) => a.id === accountId);
    const u = accountId ? o.usage[accountId] : undefined;
    const availability = account ? accountAvailability(account, u, undefined, o.now) : undefined;
    if (live?.scheduledResumeAt) return { ...base, section: 'idle', kind: 'scheduled', resetsAt: live.scheduledResumeAt };
    const block = live?.limit ?? u?.block;
    const resetsAt = block?.resetsAt ?? availability?.resetsAt ?? null;
    return { ...base, section: 'needs', kind: 'limit', resetsAt, ...(block ? { block } : {}) };
  }
  const phase = live?.phase;
  // Background counts come from the summary first: main re-summarises whenever the running count changes, while a live state only
  // carries the count as of its last session.state (the same precedence as the running row's "· 2 agents", rowLine).
  const agentsRunning = (summary.backgroundTasks?.running ?? live?.backgroundTasks?.running ?? 0) > 0;
  const running = RUNNING_PHASES.has(phase ?? '') || phase === 'requires_action' || agentsRunning || (!live && summary.status === 'running');
  const errorActivity = summary.activity?.kind === 'error' && !running;
  const timeLimit = timeLimitCard(summary, o);
  if (phase === 'error' || errorActivity) {
    const errorText = firstLine(live?.lastError ?? (summary.activity?.kind === 'error' ? summary.activity.text : '') ?? '') || 'error';
    const at = summary.activity?.kind === 'error' ? summary.activity.at : 0;
    const errorKey = `${id}:${at || 0}:${errorText}`;
    const fresh = !at || o.now - at <= ERROR_FRESH_MS;
    if (fresh && !o.dismissedErrors.has(errorKey)) return { ...base, section: 'needs', kind: 'error', errorText, errorKey };
    // A failure put away (or gone stale) no longer hides the time limit: one card per session, the most urgent first.
    if (!timeLimit) return { ...base, section: 'idle', kind: 'idle', errorText, errorKey };
  }
  if (timeLimit) return { ...base, section: 'needs', kind: 'timeLimit', timeLimit };
  if (running) return { ...base, section: 'running', kind: 'running' };
  if (summary.status === 'review') return { ...base, section: 'review', kind: 'review' };
  return { ...base, section: 'idle', kind: 'idle' };
}

/**
 * When a needs item started waiting (undefined = unknown).
 * - a request: PermissionRequest.createdAt (main stamps it on arrival), else the tool_use timestamp main reports as the question
 *   activity (transcript/mission.ts missionActivity; the phone uses the same).
 * - a limit: when the block was observed (the session's own, then the account's), else the limit item's timestamp.
 * - an error: when it happened.
 * - a time limit: its soon edge (5 min before the estimated stop), or the stop itself.
 */
export function sinceOf(item: InboxItem, usage: InboxInput['usage'] = {}): number | undefined {
  if (item.section !== 'needs') return undefined;
  const a = item.summary.activity;
  const at = (kind: string) => (a?.kind === kind && a.at > 0 ? a.at : undefined);
  switch (item.kind) {
    case 'permission':
    case 'plan':
    case 'question':
      return item.request?.createdAt ?? at('question');
    case 'limit':
      return item.live?.limit?.observedAt ?? (item.accountId ? usage[item.accountId]?.block?.observedAt : undefined) ?? at('limited');
    case 'error':
      return at('error');
    case 'timeLimit':
      return item.timeLimit && item.timeLimit.at > 0 ? item.timeLimit.at : undefined;
    default:
      return undefined;
  }
}

/**
 * "Blocking first": a live turn is literally paused on a request; a limit waits on a choice; an error waits on a reply; a background
 * command's time limit only says a command stops, or stopped, and asks nothing of the turn.
 */
export const NEEDS_TIER: Partial<Record<InboxKind, number>> = { permission: 0, plan: 0, question: 0, limit: 1, error: 2, timeLimit: 3 };

const byId = (a: InboxItem, b: InboxItem) => (a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0);
const updated = (i: InboxItem) => i.summary.conversation.updatedAt;

function compareNeeds(a: InboxItem, b: InboxItem): number {
  const tier = (NEEDS_TIER[a.kind] ?? 9) - (NEEDS_TIER[b.kind] ?? 9);
  if (tier) return tier;
  if (a.since !== undefined && b.since !== undefined && a.since !== b.since) return a.since - b.since;
  if ((a.since === undefined) !== (b.since === undefined)) return a.since === undefined ? 1 : -1;
  return updated(a) - updated(b) || byId(a, b);
}
const newestFirst = (a: InboxItem, b: InboxItem) => updated(b) - updated(a) || byId(a, b);
/** Running: the longest-running step first (its activity started earliest), then newest. */
function compareRunning(a: InboxItem, b: InboxItem): number {
  const x = a.summary.activity?.at || Infinity;
  const y = b.summary.activity?.at || Infinity;
  if (x !== y) return x < y ? -1 : 1;
  return newestFirst(a, b);
}

export function buildInbox(input: InboxInput): InboxModel {
  const ctx: ClassifyContext = {
    usage: input.usage, accounts: input.accounts, dismissedErrors: input.dismissedErrors, now: input.now,
    ...(input.timeLimitCards ? { timeLimitCards: true } : {}), ...(input.dismissedLimits ? { dismissedLimits: input.dismissedLimits } : {}),
  };
  const buckets: Record<InboxSection, InboxItem[]> = { needs: [], review: [], running: [], idle: [] };
  for (const s of input.summaries) {
    const id = s.conversation.id;
    const answered = input.answered?.[id];
    let live = input.liveOverrides[id] ?? s.live;
    if (!input.liveOverrides[id] && live && answered?.length && live.pendingPermissions.some((p) => answered.includes(p.requestId))) {
      live = { ...live, pendingPermissions: live.pendingPermissions.filter((p) => !answered.includes(p.requestId)) };
    }
    const item = classify(s, live, ctx);
    item.since = sinceOf(item, input.usage);
    buckets[item.section].push(item);
  }
  buckets.needs.sort(compareNeeds);
  buckets.review.sort(newestFirst);
  buckets.running.sort(compareRunning);
  buckets.idle.sort(newestFirst);
  const sections = INBOX_SECTIONS.map((id) => ({ id, items: buckets[id] }));
  const flat = sections.flatMap((s) => s.items);
  return { sections, flat, byId: new Map(flat.map((i) => [i.conversationId, i])), needsCount: buckets.needs.length };
}

/** Navigation order with idle limited to what the queue shows (the selected item always counts as shown). */
export function navigationOrder(model: InboxModel, o: { showAllIdle: boolean; selectedId?: string }): InboxItem[] {
  if (o.showAllIdle) return model.flat;
  const idle = model.sections[3]!.items;
  const shown = new Set(idle.slice(0, IDLE_VISIBLE).map((i) => i.conversationId));
  if (o.selectedId) shown.add(o.selectedId);
  return model.flat.filter((i) => i.section !== 'idle' || shown.has(i.conversationId));
}

// ---- text -------------------------------------------------------------------------------------------------------------

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** How long something has waited: "now" under 5 s, then "12s", "6m", "3h", "2d". */
export function formatWaited(since: number, now: number): string {
  const d = Math.max(0, now - since);
  if (d < 5 * SEC) return 'now';
  if (d < MIN) return `${Math.floor(d / SEC)}s`;
  if (d < HOUR) return `${Math.floor(d / MIN)}m`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h`;
  return `${Math.floor(d / DAY)}d`;
}

/** "waiting 6m", "waiting just now"; undefined when the start is unknown (never "waiting 0m"). */
export function waitingLabel(since: number | undefined, now: number): string | undefined {
  if (since === undefined) return undefined;
  const w = formatWaited(since, now);
  return w === 'now' ? 'waiting just now' : `waiting ${w}`;
}

export type RowTone = 'warning' | 'primary' | 'error' | 'purple' | 'success' | 'muted';

export interface RowLine {
  verb?: string;
  tone: RowTone;
  text: string;
  mono: boolean;
  stats?: { add: number; del: number };
  tail?: string;
}

export interface RowContext {
  now: number;
  /** The session's cwd (targets read relative to it). */
  cwd?: string;
  /** The session account's alias. */
  alias?: string;
  /** The best account to continue on (switcherStore bestSwitchTarget on the Mac, `usage.rankFor` on the phone), for a limit. */
  bestAlias?: string;
  /**
   * The line diff behind a proposed edit's "+12 −3". The desktop injects its Myers diff (the npm `diff` package packages/shared may
   * not have); without it the whole-block `replacementDiff` counts the change, as every other dependency-free reader does.
   */
  editHunks?(item: ToolItem): Hunk[];
}

/** The row's second line, from real fields only (DESIGN §6.8 Inbox rows). */
export function rowLine(item: InboxItem, ctx: RowContext): RowLine {
  const s = item.summary;
  const r = item.request;
  switch (item.kind) {
    case 'permission': {
      if (!r) return { verb: 'Permission', tone: 'warning', text: '', mono: true };
      // The proposed edit's size, from the same hunks the card's diff shows (toolMeta reports nothing for a call still running).
      let stats: RowLine['stats'];
      if (EDIT_TOOLS.has(r.toolName)) {
        const { additions, deletions } = patchStats((ctx.editHunks ?? sharedEditHunks)(asToolItem(r)));
        if (additions || deletions) stats = { add: additions, del: deletions };
      }
      return { verb: requestVerb(r), tone: 'warning', text: requestTarget(r, ctx.cwd), mono: true, stats };
    }
    case 'plan':
      return { verb: 'Plan', tone: 'purple', text: r?.title?.trim() || 'Claude has a plan ready', mono: false };
    case 'question': {
      const qs = r ? questionsOf(r) ?? [] : [];
      const more = qs.length > 1 ? ` +${qs.length - 1} more` : '';
      return { verb: 'Question', tone: 'primary', text: `${qs[0]?.question ?? ''}${more}`, mono: false };
    }
    case 'limit': {
      let text = limitName(item.block);
      if (ctx.bestAlias) text += ` · continue on ${ctx.bestAlias}`;
      if (item.resetsAt && item.resetsAt > ctx.now) text += `${ctx.bestAlias ? ', or' : ' ·'} resume at ${formatResetTime(item.resetsAt, ctx.now)}`;
      return { verb: 'Limited', tone: 'warning', text, mono: false };
    }
    case 'error':
      return { verb: 'Error', tone: 'error', text: item.errorText ?? 'error', mono: true };
    case 'timeLimit':
      return { verb: 'Time limit', tone: 'warning', text: item.timeLimit ? summaryLimitLine(item.timeLimit, ctx.now) : '', mono: false };
    case 'review': {
      const files = s.changes?.files ?? 0;
      return {
        verb: 'Finished', tone: 'purple', text: `${files} ${files === 1 ? 'file' : 'files'}`, mono: false,
        stats: s.changes ? { add: s.changes.additions, del: s.changes.deletions } : undefined, tail: '· uncommitted',
      };
    }
    case 'running': {
      const agents = s.backgroundTasks?.running ?? item.live?.backgroundTasks?.running ?? 0;
      const activity = s.activity?.kind === 'tool' ? s.activity.text : 'working…';
      return { tone: 'success', text: `${activity}${agents > 0 ? ` · ${agents} ${agents === 1 ? 'agent' : 'agents'}` : ''}`, mono: true };
    }
    case 'scheduled':
      return {
        verb: 'Scheduled', tone: 'muted', mono: false,
        text: `Resumes at ${item.resetsAt ? formatResetTime(item.resetsAt, ctx.now) : 'reset'}${ctx.alias ? ` on ${ctx.alias}` : ''}`,
      };
    case 'idle':
    default: {
      if (item.errorText) return { tone: 'muted', text: `Last turn failed · ${item.errorText}`, mono: false };
      if (s.activity?.kind === 'finished') return { tone: 'muted', text: `Idle · last turn finished ${formatClock(s.activity.at)}`, mono: false };
      return { tone: 'muted', text: 'Idle', mono: false };
    }
  }
}

/** The row's age: how long a needs item has waited ('' when unknown), else the board's card time. */
export function rowTime(item: InboxItem, now: number): string {
  if (item.section === 'needs') return item.since === undefined ? '' : formatWaited(item.since, now);
  return cardTime(item.summary, now);
}

/** The newest cleared entry for `id` within JUST_CLEARED_MS, as its lowercase verb ("allowed"), or undefined. */
export function justCleared(entries: readonly ClearedEntry[], id: string, now: number): string | undefined {
  const e = entries.find((x) => x.conversationId === id);
  return e && now - e.at <= JUST_CLEARED_MS ? e.verb.toLowerCase() : undefined;
}

/** "Berth allocator overhaul, Harbor. Permission: npm run migrate:berths. waiting 6m. claude-work" */
export function itemAriaLabel(item: InboxItem, o: { projectName: string; accountAlias?: string; now: number } & Omit<RowContext, 'now' | 'alias'>): string {
  const line = rowLine(item, { now: o.now, cwd: o.cwd, alias: o.accountAlias, bestAlias: o.bestAlias, ...(o.editHunks ? { editHunks: o.editHunks } : {}) });
  const waiting = item.section === 'needs' ? waitingLabel(item.since, o.now) : undefined;
  // The tool is part of what is asked ("Bash npm run migrate:berths"); every other verb repeats the kind.
  const detail = (item.kind === 'permission' && line.verb ? `${line.verb} ${line.text}` : line.text).trim();
  return [
    `${item.summary.conversation.title}, ${o.projectName}`, `${KIND_LABEL[item.kind]}${detail ? `: ${detail}` : ''}`, waiting, o.accountAlias ?? 'no account',
  ].filter(Boolean).join('. ');
}

// ---- positions, advance, reconciliation ---------------------------------------------------------------------------------

export function sectionPosition(model: InboxModel, id: string): { index: number; of: number } | undefined {
  const item = model.byId.get(id);
  if (!item) return undefined;
  const items = model.sections.find((s) => s.id === item.section)!.items;
  return { index: items.findIndex((i) => i.conversationId === id) + 1, of: items.length };
}

const sectionItems = (model: InboxModel, id: InboxSection) => model.sections.find((s) => s.id === id)!.items;

/** The next item after `from` in `list`, wrapping, never `from` itself. */
function nextAfter(list: readonly InboxItem[], fromId: string): InboxItem | undefined {
  const i = list.findIndex((x) => x.conversationId === fromId);
  for (let step = 1; step <= list.length; step++) {
    const c = list[(i + step + list.length) % list.length];
    if (c && c.conversationId !== fromId) return c;
  }
  return undefined;
}

/**
 * Where a decision moves to. The actionable order is needs (sorted), then review.
 * - decided in needs: the next needs item after it (wrapping), else the first review item
 * - decided in review: the first needs item, else the next review item (wrapping)
 * - anything else: the first needs item
 */
export function advanceTarget(model: InboxModel, decidedId: string): string | undefined {
  const needs = sectionItems(model, 'needs');
  const review = sectionItems(model, 'review');
  const item = model.byId.get(decidedId);
  if (item?.section === 'needs') return nextAfter(needs, decidedId)?.conversationId ?? review.find((r) => r.conversationId !== decidedId)?.conversationId;
  if (item?.section === 'review') return needs[0]?.conversationId ?? nextAfter(review, decidedId)?.conversationId;
  return needs.find((n) => n.conversationId !== decidedId)?.conversationId;
}

const REQUEST_KINDS = new Set<InboxKind>(['permission', 'plan', 'question']);

/**
 * The selection once the model reflects a decision.
 * - the same session asked again (a different head request): stay on it
 * - the target is still actionable (needs or review): go there
 * - else the first needs item, else the first review item, else none (inbox zero)
 */
export function afterDecision(modelNow: InboxModel, o: { decidedId: string; decidedRequestId?: string; target?: string }): string | undefined {
  const decided = modelNow.byId.get(o.decidedId);
  if (decided && REQUEST_KINDS.has(decided.kind) && decided.request && decided.request.requestId !== o.decidedRequestId && o.decidedRequestId) {
    return o.decidedId;
  }
  const target = o.target ? modelNow.byId.get(o.target) : undefined;
  if (target && target.conversationId !== o.decidedId && (target.section === 'needs' || target.section === 'review')) return target.conversationId;
  const needs = sectionItems(modelNow, 'needs').filter((i) => i.conversationId !== o.decidedId);
  const review = sectionItems(modelNow, 'review').filter((i) => i.conversationId !== o.decidedId);
  return needs[0]?.conversationId ?? review[0]?.conversationId;
}

/**
 * Keep the selection across a model change: the same session while it exists (even in another section); when it is gone (archived,
 * removed) the neighbour at its old position. `lostNeeds`: it was in needs and no longer is (resolved here, or elsewhere).
 */
export function reconcileSelection(prev: InboxModel, next: InboxModel, selectedId: string | undefined): { id?: string; lostNeeds: boolean } {
  if (!selectedId) return { id: undefined, lostNeeds: false };
  const before = prev.byId.get(selectedId);
  const after = next.byId.get(selectedId);
  const lostNeeds = before?.section === 'needs' && after?.section !== 'needs';
  if (after) return { id: selectedId, lostNeeds };
  const index = prev.flat.findIndex((i) => i.conversationId === selectedId);
  if (index < 0 || next.flat.length === 0) return { id: next.flat[0]?.conversationId, lostNeeds };
  return { id: next.flat[Math.min(index, next.flat.length - 1)]!.conversationId, lostNeeds };
}

/** The "Up next" item and whether j also lands on it (the "j" hint shows then). */
export function upNext(model: InboxModel, id: string, nav: readonly InboxItem[] = model.flat): { id?: string; viaJ: boolean } {
  const target = advanceTarget(model, id);
  if (!target) return { viaJ: false };
  const i = nav.findIndex((x) => x.conversationId === id);
  return { id: target, viaJ: i >= 0 && nav[i + 1]?.conversationId === target };
}

export type ProgressSegment = { kind: 'done' | 'just' | 'open' };

/** One segment per decision cleared today and per item still waiting; proportional past PROGRESS_MAX_SEGMENTS. */
export function progressSegments(cleared: number, open: number, justCount: number):
  { segments: ProgressSegment[]; proportional?: undefined } | { segments?: undefined; proportional: { donePct: number; justPct: number } } {
  const total = cleared + open;
  const just = Math.min(justCount, cleared);
  if (total <= PROGRESS_MAX_SEGMENTS) {
    const segments: ProgressSegment[] = [];
    for (let i = 0; i < cleared; i++) segments.push({ kind: i >= cleared - just ? 'just' : 'done' });
    for (let i = 0; i < open; i++) segments.push({ kind: 'open' });
    return { segments };
  }
  return { proportional: { donePct: ((cleared - just) / total) * 100, justPct: (just / total) * 100 } };
}

export type ReplyMode = 'denyNote' | 'planFeedback' | 'other' | 'none' | 'composer';

/** What "Reply" is for each kind: a deny note, plan feedback, the question's Other field, nothing (a limit), or the composer. */
export function replyMode(kind: InboxKind): ReplyMode {
  switch (kind) {
    case 'permission': return 'denyNote';
    case 'plan': return 'planFeedback';
    case 'question': return 'other';
    case 'limit': return 'none';
    default: return 'composer';
  }
}

/** The kinds whose card is a request of the live turn (the arm guard and "no longer waiting" apply to them). */
export function isRequestKind(kind: InboxKind): boolean {
  return REQUEST_KINDS.has(kind);
}

/**
 * Identity of what the card shows: a new request of the same session re-arms the decision keys, and so does a new failure (its
 * errorKey), so `x` meant for the error on screen never dismisses the one that replaced it unseen — and a time limit's command and state,
 * so the stop that takes the heads-up's slot is a card of its own.
 */
export function cardIdentity(item: InboxItem | undefined): string {
  const limit = item?.timeLimit ? `${item.timeLimit.taskId}:${item.timeLimit.state}` : undefined;
  return item ? `${item.conversationId}:${item.kind}:${item.request?.requestId ?? item.errorKey ?? limit ?? ''}` : '';
}
