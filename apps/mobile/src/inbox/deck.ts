// The Inbox deck (docs/REMOTE.md §7, DESIGN §6.18): one decision per screen, oldest first, carrying the desktop detail pane's context.
//
// The deck is the desktop's inbox model and nothing else. `@shared/inbox/model` classifies every session into Needs you / Ready to
// review / Running / Idle, orders the needs by urgency and then by age, words the rows and decides where a decision moves to — the
// same functions Mission Control runs, so the phone and the Mac can never disagree about what needs the owner or in what order. What
// this module adds is only what a deck needs and a list does not: which card is on screen and which comes next, the strip's segments,
// the words around a card, and what a decision leaves in this phone's own "cleared today" record.
//
// The deck holds Needs you and Ready to review. Running and idle sessions stay on the Sessions tab; the queue sheet says how many.
//
// One kind is the phone's alone: a background command near or at its time limit ("Time limit", after errors), from the summary's
// `backgroundLimit` — the deck turns the model's `timeLimitCards` on, Mission Control on the Mac leaves it off (it says so on the
// Agents List row and above the composer instead). Its words are `@shared/agents/backgroundLimit`'s, the Mac's notice's own.
//
// Pure TypeScript: no React, no React Native. Every string is what the tests assert.

import { accountAvailability, accountMonogram, signInLossLine } from '@shared/accounts';
import {
  LIMIT_NOT_REPORTED, indexBashCalls, limitBarTip, limitLeftText, limitTimeoutText, restartMessage, summaryEstimate, summaryLimitTaskIds,
  summaryLimitTitle,
} from '@shared/agents/backgroundLimit';
import type { ChatItem } from '@shared/chat';
import type { ClearedEntry, ClearedVerb } from '@shared/inbox/cleared';
import { digestTools, latestAssistantText } from '@shared/inbox/digest';
import {
  CLEARED_VISIBLE, KIND_LABEL, PROGRESS_MAX_SEGMENTS, advanceTarget, afterDecision, buildInbox, cardIdentity, rowLine, rowTime,
  waitingLabel, type InboxItem, type InboxKind, type InboxModel, type RowLine,
} from '@shared/inbox/model';
import { formatClock, plural, timeAgo } from '@shared/format';
import type { Account, AccountUsageState, LiveSessionState, PermissionMode, Project, SessionSummary } from '@shared/models';
import { MODE_META } from '@shared/permissionModes';
import { EXIT_PLAN_MODE_ANSWERS, canonicalJson, suggestionsLabel } from '@shared/permissions';
import { requestTarget, requestVerb } from '@shared/permissionRequest';
import type { BackgroundTask } from '@shared/transcript/background';
import { EDIT_TOOLS, toolMeta, toolTarget, toolVerb, type ToolItem } from '@shared/transcript/tools';
import { isTaskLive } from '@shared/agents/tasks';
import { effectiveModeFor, latestSegmentOf, runsOnDriver, sessionProvider } from '@shared/providers';
import { formatDuration, formatResetTime, limitName } from '@shared/usage/format';
import { rankAccounts } from '@shared/usage/rank';

import type { PermissionDecision } from '../approvals/decisions';

// ---- the deck -------------------------------------------------------------------------------------------------------------

export interface DeckInput {
  summaries: readonly SessionSummary[];
  accounts: readonly Account[];
  usage: readonly AccountUsageState[];
  /** Requests this phone answered that the Mac's (debounced) summaries may still carry, by conversation. */
  answered: Readonly<Record<string, readonly string[] | undefined>>;
  /** Errors dismissed on this phone (`InboxItem.errorKey`): main keeps no "seen" flag, so this is local, as on the desktop. */
  dismissedErrors: ReadonlySet<string>;
  /** Time limits put away on this phone (`limitKey`): Let it stop, Leave it stopped, asked Claude — here or on the session's notice. */
  dismissedLimits?: ReadonlySet<string>;
  /**
   * Cards acted on here whose change the Mac has not sent yet (`cardIdentity`): a limit continued or scheduled, a review committed or
   * archived. Held out of the deck for a few seconds (memory.ts `SETTLE_MS`), so the card just acted on does not flash back before the
   * summary that retires it arrives. Requests need no such thing: `answered` holds them by request id.
   */
  settling?: ReadonlySet<string>;
  /**
   * The live state of the session on screen, when this phone holds it (the card opened its session): fresher than a summary, which
   * the Mac debounces. Only that one — a session this phone opened earlier and let go of may hold a state from before a reconnect.
   */
  live?: LiveSessionState;
  now: number;
}

export interface Deck {
  model: InboxModel;
  /** One card per session: Needs you (blocking first, then oldest first), then Ready to review. */
  cards: InboxItem[];
  needs: number;
  review: number;
  running: number;
  idle: number;
}

/** Record-by-account, which is what the shared model reads. */
export function usageById(usage: readonly AccountUsageState[]): Record<string, AccountUsageState> {
  const out: Record<string, AccountUsageState> = {};
  for (const u of usage) if (u && typeof u.accountId === 'string') out[u.accountId] = u;
  return out;
}

export function buildDeck(i: DeckInput): Deck {
  const liveOverrides: Record<string, LiveSessionState> = {};
  if (i.live) {
    // The shared model ignores `answered` for a session whose own live state it is given (the desktop's store has already removed an
    // answered request from it). The phone's copy has not, so the answered requests come out here, before it is handed over.
    const answered = i.answered[i.live.conversationId] ?? [];
    liveOverrides[i.live.conversationId] = answered.length
      ? { ...i.live, pendingPermissions: i.live.pendingPermissions.filter((p) => !answered.includes(p.requestId)) }
      : i.live;
  }
  const model = buildInbox({
    summaries: i.summaries, liveOverrides, answered: i.answered, usage: usageById(i.usage), accounts: i.accounts,
    dismissedErrors: i.dismissedErrors, timeLimitCards: true, ...(i.dismissedLimits ? { dismissedLimits: i.dismissedLimits } : {}), now: i.now,
  });
  const settling = i.settling;
  const shown = (items: InboxItem[]) => (settling?.size ? items.filter((item) => !settling.has(cardIdentity(item))) : items);
  const [needs, review, running, idle] = model.sections.map((s) => s.items);
  const needsShown = shown(needs!);
  const reviewShown = shown(review!);
  return {
    model,
    cards: [...needsShown, ...reviewShown],
    needs: needsShown.length,
    review: reviewShown.length,
    running: running!.length,
    idle: idle!.length,
  };
}

/** A decision the owner just made, so the next pick follows the desktop's advance rule rather than position. */
export interface Decided {
  id: string;
  requestId?: string;
  /** `advanceTarget` on the deck the decision was made on. */
  target?: string;
}

/**
 * The card on screen after the deck changed.
 * - after a decision: the desktop's rule (`afterDecision`): the same session when it asked again, else the target while it is still
 *   in the deck, else the first need, else the first review, else none
 * - the card on screen is still in the deck: it stays, wherever it moved to
 * - it left (answered at the Mac, archived, a limit that resumed): whatever took its place, so the owner is not thrown to the top
 */
export function pickCard(prev: Deck | undefined, next: Deck, currentId: string | undefined, decided?: Decided): string | undefined {
  const inDeck = (id: string | undefined) => id !== undefined && next.cards.some((c) => c.conversationId === id);
  if (decided) {
    const picked = afterDecision(next.model, { decidedId: decided.id, ...(decided.requestId ? { decidedRequestId: decided.requestId } : {}), ...(decided.target ? { target: decided.target } : {}) });
    if (picked === decided.id && !inDeck(picked)) return next.cards[0]?.conversationId;
    return picked;
  }
  if (inDeck(currentId)) return currentId;
  if (currentId !== undefined && prev) {
    const at = prev.cards.findIndex((c) => c.conversationId === currentId);
    if (at >= 0 && next.cards.length > 0) return next.cards[Math.min(at, next.cards.length - 1)]!.conversationId;
  }
  return next.cards[0]?.conversationId;
}

/** Where a decision on `id` will move to, read before the decision lands (the desktop computes it the same way). */
export function decisionTarget(deck: Deck, id: string): string | undefined {
  return advanceTarget(deck.model, id);
}

/** The card after `id` in deck order, wrapping, never `id` itself: the footer's "Next", which skips without deciding. */
export function nextCard(deck: Deck, id: string | undefined): InboxItem | undefined {
  const cards = deck.cards;
  if (cards.length < 2) return undefined;
  const at = cards.findIndex((c) => c.conversationId === id);
  return cards[(at + 1 + cards.length) % cards.length];
}

/** "1 of 4 · oldest first" over the needs, and "To review · 1 of 1" on a review card. */
export function positionLine(deck: Deck, id: string | undefined): { lead: string; rest: string } | undefined {
  const at = deck.cards.findIndex((c) => c.conversationId === id);
  if (at < 0) return undefined;
  if (at < deck.needs) return { lead: `${at + 1} of ${deck.needs}`, rest: 'oldest first' };
  return { lead: `${at - deck.needs + 1} of ${deck.review}`, rest: 'ready to review' };
}

export type StripSegment = 'cleared' | 'current' | 'open';

/**
 * The progress strip: one segment per decision this phone cleared today and one per session that needs the owner, the one on screen
 * marked — the desktop's strip (`progressSegments`), which is proportional past PROGRESS_MAX_SEGMENTS; so is this one.
 */
export function stripSegments(cleared: number, deck: Deck, currentId: string | undefined):
  { segments: StripSegment[] } | { proportional: { clearedPct: number } } {
  const open = deck.needs;
  const total = cleared + open;
  if (total > PROGRESS_MAX_SEGMENTS) return { proportional: { clearedPct: total === 0 ? 0 : (cleared / total) * 100 } };
  const current = deck.cards.findIndex((c) => c.conversationId === currentId);
  const segments: StripSegment[] = [];
  for (let i = 0; i < cleared; i++) segments.push('cleared');
  for (let i = 0; i < open; i++) segments.push(i === current ? 'current' : 'open');
  return { segments };
}

// ---- one card's words ---------------------------------------------------------------------------------------------------------

/** The kicker's words and tone: "Needs you · Permission", "Ready to review". */
export function kicker(item: InboxItem): { text: string; tone: 'warning' | 'error' | 'purple' } {
  if (item.section === 'review') return { text: 'Ready to review', tone: 'purple' };
  return { text: `Needs you · ${KIND_LABEL[item.kind]}`, tone: item.kind === 'error' ? 'error' : 'warning' };
}

/**
 * A time limit still ahead — soon, or several with none stopped yet: the kicker counts down to its estimated stop ("≈ 5 min left", with
 * a timer in `warning-text`) rather than up from when it began.
 */
export function isCountdown(item: InboxItem): boolean {
  const l = item.timeLimit;
  return item.kind === 'timeLimit' && !!l && l.stopAt !== undefined && (l.state === 'soon' || (l.state === 'several' && !l.stoppedCount));
}

/**
 * "Waiting 6m", "Waiting just now", or nothing when the start is unknown (never "Waiting 0m"); "Finished 18m ago" for a review; "≈ 5 min
 * left" (or "May stop any moment") for a time limit still ahead.
 */
export function waitedText(item: InboxItem, now: number): string | undefined {
  if (isCountdown(item)) {
    const left = item.timeLimit!.stopAt! - now;
    const text = limitLeftText({ phase: left <= 0 ? 'due' : 'soon', leftMs: Math.max(0, left), fraction: 0 });
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  }
  if (item.section === 'review') {
    const ago = timeAgo(item.summary.conversation.updatedAt, now, 'short');
    return ago === 'now' ? 'Finished just now' : `Finished ${/^\d/.test(ago) ? `${ago} ago` : ago}`;
  }
  const label = waitingLabel(item.since, now);
  return label ? `W${label.slice(1)}` : undefined;
}

export interface CardMeta {
  project?: string;
  branch?: string;
  account?: { id: string; alias: string; monogram: string; account?: Account };
  /** The permission mode's short name ("Ask", "Edits", "Plan"), on the cards that ask because of it. */
  mode?: string;
  /** 'grok', 'copilot' or 'codex' for a session on that provider: the mark beside what it said. Absent for Claude. */
  provider?: 'grok' | 'copilot' | 'codex';
}

/** Harbor · feature/carer-home · CW claude-work · Ask. */
export function cardMeta(item: InboxItem, projects: readonly Project[], accounts: readonly Account[]): CardMeta {
  const c = item.summary.conversation;
  const out: CardMeta = {};
  const project = projects.find((p) => p.id === c.projectId);
  if (project) out.project = project.name;
  const branch = item.summary.branch ?? c.worktree?.branch;
  if (branch) out.branch = branch;
  if (item.accountId) {
    const account = accounts.find((a) => a.id === item.accountId);
    out.account = account
      ? { id: account.id, alias: account.alias, monogram: account.monogram || accountMonogram(account.alias), account }
      : { id: item.accountId, alias: item.accountId, monogram: '··' };
  }
  const provider = sessionProvider(item.live, latestSegmentOf(c.segments), accounts.find((a) => a.id === item.accountId));
  if (runsOnDriver(provider)) out.provider = provider;
  if (item.kind === 'permission' || item.kind === 'plan') {
    // The mode the session runs (DESIGN §6.1, §6.22): a Plan or Accept edits stored from a Claude segment runs, and reads, as Ask on Grok.
    const mode: PermissionMode = effectiveModeFor(provider, item.live?.permissionMode ?? c.permissionMode);
    const meta = MODE_META[mode];
    if (meta) out.mode = meta.short;
  }
  return out;
}

/** Background work still running in the session: the Sessions list's count (`SessionSummary.backgroundTasks`), else the live state's. */
export function runningAgents(item: InboxItem): number {
  return item.summary.backgroundTasks?.running ?? item.live?.backgroundTasks?.running ?? 0;
}

/**
 * The agents at work in a session's task list: a live standalone agent is one, a live workflow is as many as it has run or queued. A
 * shell or a monitor is background work but not an agent, and the Agents wall has nothing to draw for it.
 */
export function liveAgentCount(tasks: readonly BackgroundTask[]): number {
  let n = 0;
  for (const t of tasks) {
    if (!isTaskLive(t.status)) continue;
    if (t.kind === 'agent') n += 1;
    else if (t.kind === 'workflow') n += Math.max(t.workflow?.agents.length ?? 0, t.workflow?.agentCount ?? 0, 1);
  }
  return n;
}

export type FooterAction = { kind: 'agents'; label: string } | { kind: 'open'; label: string };

/**
 * The footer's left: "5 agents · Watch" while the session's agents run, else "Open session". The summary only counts background
 * tasks (a workflow of five agents is one), so the number of agents needs the session's task list, which the card fetches once; until
 * it lands, or when it cannot, the count reads "Background work".
 */
export function footerAction(item: InboxItem, tasks?: readonly BackgroundTask[]): FooterAction {
  // A time limit's session counts its command as running work, and a command is not an agent: the wall would draw nothing.
  if (!tasks && item.kind === 'timeLimit') return { kind: 'open', label: 'Open session' };
  if (tasks) {
    const n = liveAgentCount(tasks);
    return n > 0 ? { kind: 'agents', label: `${plural(n, 'agent')} · Watch` } : { kind: 'open', label: 'Open session' };
  }
  return runningAgents(item) > 0 ? { kind: 'agents', label: 'Background work · Watch' } : { kind: 'open', label: 'Open session' };
}

// ---- the context a card carries ----------------------------------------------------------------------------------------------

/** Tool calls the card lists under "In this session". The desktop shows five in a pane; a phone card has room for three. */
export const DECK_DIGEST_TOOLS = 3;

export interface RecentCall {
  id: string;
  status: ToolItem['status'];
  verb: string;
  target: string;
  stats?: { add: number; del: number };
  at: number;
}

export interface CardContext {
  /** The last thing Claude said in the session (its own words, not an agent's). '' when there is none. */
  said: string;
  /** The plan Claude wrote before ExitPlanMode: the newest assistant text, agents included, as the desktop's plan card reads it. */
  planText: string;
  /** Newest first. */
  recent: RecentCall[];
  /** "12 tool calls", or "latest 12" while older history has not been loaded. Absent when there are none. */
  count?: string;
}

/**
 * What the card shows from the session's own transcript. It costs one `conversations.open` per card (REMOTE.md §2.4 streams items only
 * for the focused conversation and one previous), so until it lands the card shows the summary's one-line activity instead.
 */
export function cardContext(items: readonly ChatItem[], o: { cwd?: string; excludeToolUseId?: string; earlier?: boolean } = {}): CardContext {
  const all = digestTools(items, o.excludeToolUseId);
  const recent = all.slice(-DECK_DIGEST_TOOLS).reverse().map((t): RecentCall => {
    const call: RecentCall = { id: t.id, status: t.status, verb: toolVerb(t), target: toolTarget(t, o.cwd), at: t.ts };
    if (EDIT_TOOLS.has(t.name)) {
      const meta = toolMeta(t);
      if (meta.additions !== undefined) call.stats = { add: meta.additions, del: meta.deletions ?? 0 };
    }
    return call;
  });
  const out: CardContext = { said: latestAssistantText(items, { topLevelOnly: true }), planText: latestAssistantText(items), recent };
  if (all.length > 0) out.count = o.earlier ? `latest ${all.length}` : plural(all.length, 'tool call');
  return out;
}

// ---- the limit card ------------------------------------------------------------------------------------------------------------

/**
 * The account to continue on: the first eligible candidate of `rankAccounts`, run on the same inputs the Mac's `usage.rankFor` gives
 * it (the session's account and model, the project's allowed accounts, whether the Mac runs Grok sessions), so the button names the
 * account the switch sheet will lead with — the session's own provider first, another only when none of its own can take it (§5.7).
 * Undefined when no account is eligible.
 */
export function bestAccount(
  item: InboxItem, accounts: readonly Account[], usage: readonly AccountUsageState[], projects: readonly Project[], now: number, grokSessions = false,
  copilotSessions = false, codexSessions = false,
): Account | undefined {
  const c = item.summary.conversation;
  const allowed = projects.find((p) => p.id === c.projectId)?.allowedAccountIds;
  // As the Mac's: on a Grok session the conversation's own Claude model (what a Claude target runs, D20), never the Grok engine's.
  const onGrok = sessionProvider(item.live, latestSegmentOf(c.segments), accounts.find((a) => a.id === item.accountId)) === 'grok';
  const model = onGrok ? c.model : item.live?.model ?? c.model;
  const ranked = rankAccounts({
    accounts: [...accounts], states: [...usage], currentAccountId: item.accountId ?? '', now,
    ...(model ? { sessionModel: model } : {}), ...(allowed ? { allowedAccountIds: allowed } : {}), ...(grokSessions ? { grokSessions } : {}),
    ...(copilotSessions ? {} : { copilotSessions: false }), ...(codexSessions ? { codexSessions } : {}),
  });
  const best = ranked.find((r) => r.eligible);
  return best ? accounts.find((a) => a.id === best.accountId) : undefined;
}

export interface LimitCardModel {
  /** "claude reached its session limit". */
  title: string;
  detail: string;
  /** "Continue on claude-ops", or "Continue on another account…" when none is eligible (the switch sheet explains why). */
  continueLabel: string;
  /** Present only when the reset is known and still ahead: "Resume at 6:13 PM". */
  resumeLabel?: string;
}

/** The limit card (the desktop's LimitCard, in its words): which limit, when it resets, and the two ways on. */
export function limitCard(item: InboxItem, o: { account?: Account; best?: Account; now: number }): LimitCardModel {
  const name = limitName(item.block);
  const resetsAt = item.resetsAt;
  const known = typeof resetsAt === 'number' && resetsAt > o.now;
  const out: LimitCardModel = {
    title: `${o.account?.alias ?? 'This account'} reached its ${name.toLowerCase()}`,
    detail: known
      ? `${name} resets at ${formatResetTime(resetsAt, o.now)} (in ${formatDuration(resetsAt - o.now)}). Continue on another account now, or pick this session up here when it resets.`
      : 'The reset time is not known yet. Continue this session on another account to keep going.',
    continueLabel: o.best ? `Continue on ${o.best.alias}` : 'Continue on another account…',
  };
  if (known) out.resumeLabel = `Resume at ${formatResetTime(resetsAt, o.now)}`;
  return out;
}

export type ErrorWayOn =
  /** The account is signed out: signing in is never done from a phone (REMOTE.md §1.4), so the card says where. */
  | { kind: 'reconnect'; note: string }
  /** The account is at its limit: a reply would be refused, so the way on is another account. */
  | { kind: 'continue'; label: string }
  /** Anything else: the reply goes through the session's own composer. */
  | { kind: 'reply'; label: string };

export interface ErrorCardModel {
  title: string;
  /** What failed, in the CLI's own words (the live state's full text when this phone holds it, else the summary's first line). */
  text: string;
  wayOn: ErrorWayOn;
}

/** The error card (the desktop's ErrorCard): what failed, the way on that will actually work, and a local Dismiss. */
export function errorCard(item: InboxItem, o: { account?: Account; best?: Account; usage: readonly AccountUsageState[]; now: number }): ErrorCardModel {
  const text = item.live?.lastError?.trim() || item.errorText || 'The last turn failed.';
  const u = o.usage.find((x) => x.accountId === o.account?.id);
  const availability = o.account ? accountAvailability(o.account, u, undefined, o.now) : undefined;
  let wayOn: ErrorWayOn;
  if (availability?.kind === 'disconnected' && o.account) {
    // A lost sign-in (ARCHITECTURE §5.6) says which: "claude-ops's sign-in was revoked."
    const lost = signInLossLine(o.account);
    const why = lost ? `${o.account.alias}'s ${lost.toLowerCase()}.` : `${o.account.alias} is signed out.`;
    wayOn = { kind: 'reconnect', note: `${why} Reconnect it on your Mac, then reply.` };
  } else if (availability?.kind === 'limited') wayOn = { kind: 'continue', label: o.best ? `Continue on ${o.best.alias}` : 'Continue on another account…' };
  else wayOn = { kind: 'reply', label: 'Reply in the session' };
  return { title: 'The last turn failed', text, wayOn };
}

export interface ReviewFile {
  path: string;
  add: number;
  del: number;
}

export interface ReviewCardModel {
  /** "Finished with 6 uncommitted files". */
  title: string;
  /** "6 files +84 −31": the summary's own count, which is all there is until `git.status` answers. */
  counts?: { files: number; add: number; del: number };
  /** The folder's changes once `git.status` answered; undefined while it is in flight. */
  files?: ReviewFile[];
  more: number;
  /** "No uncommitted changes in this folder any more." once the status came back clean. */
  clean: boolean;
}

/** Files the review card lists before "and N more". The desktop lists six; a phone card has room for four. */
export const REVIEW_FILES = 4;

/** The review card: what the session left uncommitted, from the summary until the folder's own git status arrives. */
export function reviewCard(item: InboxItem, status?: { files: readonly { path: string; additions?: number; deletions?: number }[] }): ReviewCardModel {
  const changes = item.summary.changes;
  const files = status?.files;
  const count = files?.length ?? changes?.files ?? 0;
  const out: ReviewCardModel = {
    title: count > 0 ? `Finished with ${plural(count, 'uncommitted file')}` : 'Finished',
    more: files ? Math.max(0, files.length - REVIEW_FILES) : 0,
    clean: !!files && files.length === 0,
  };
  if (changes && changes.files > 0) out.counts = { files: changes.files, add: changes.additions, del: changes.deletions };
  if (files) out.files = files.slice(0, REVIEW_FILES).map((f) => ({ path: f.path, add: f.additions ?? 0, del: f.deletions ?? 0 }));
  return out;
}

// ---- the time-limit card ------------------------------------------------------------------------------------------------------

export interface TimeLimitCardModel {
  state: 'soon' | 'stopped' | 'several';
  /** `warning` while a command is still ahead of its stop; neutral once all of them stopped, as the Mac's stopped notice. */
  tone: 'warning' | 'neutral';
  /** The heading: "The dev server stops in about 5 min", "The dev server stopped at its time limit", "2 background commands …". */
  title: string;
  /** soon: the command, in mono, beside its limit — absent when the name already is the command. */
  command?: string;
  /** soon: "≈ 30 min limit". */
  limitText?: string;
  /** soon: the 4 pt bar — how far along the estimate is, "started 2:02 PM" and "stops ≈ 2:32 PM". */
  bar?: { fraction: number; start: string; stop: string };
  /** soon: why every time on the card is an estimate (the Mac's List bar tooltip, as a sentence). */
  why?: string;
  /** stopped: what "Ask Claude to start it again" sends, word for word (restartMessage). */
  message?: string;
  /** Under the buttons, in meta: the terminal is on the Mac. */
  macLine: string;
  /** "Let it stop" (soon), "Leave it stopped" (stopped), "Dismiss" (several). */
  dismissLabel: string;
  /** What putting it away records in this phone's cleared list. */
  dismissVerb: 'Left stopped' | 'Dismissed';
  /** Every task the card is about: what putting it away, or asking, puts away on this phone. */
  taskIds: string[];
}

/** The command a task's Bash call ran, from the card's opened transcript: the full one, where the summary may carry none. */
export function commandFor(items: readonly ChatItem[] | undefined, taskId: string): string | undefined {
  if (!items?.length) return undefined;
  const command = indexBashCalls(items).byTaskId.get(taskId)?.command.trim();
  return command ? command : undefined;
}

const firstLineOf = (command: string | undefined) => (command ?? '').trim().split(/\r?\n/, 1)[0]?.trim() || undefined;

/**
 * The time-limit card (P3; the Mac's notice above the composer, DESIGN §6.1, in the deck's own parts): a heads-up about 5 minutes
 * before the estimated stop, then the stop in the same slot. Every time on it is an estimate, in the phone's clock format. The terminal
 * is named, never offered: a phone does not open one (`terminal:open` needs `shell`, and the phone has no terminal screen).
 */
export function timeLimitCard(item: InboxItem, o: { now: number; command?: string; clock?: (ms: number) => string }): TimeLimitCardModel | undefined {
  const limit = item.timeLimit;
  if (item.kind !== 'timeLimit' || !limit) return undefined;
  const clock = o.clock ?? formatClock;
  const title = summaryLimitTitle(limit, o.now);
  const taskIds = summaryLimitTaskIds(limit);
  if (limit.state === 'several') {
    return {
      state: 'several', tone: (limit.stoppedCount ?? 0) >= taskIds.length ? 'neutral' : 'warning', title, taskIds, dismissLabel: 'Dismiss', dismissVerb: 'Dismissed',
      macLine: limit.stoppedCount ? 'Terminals have no limit: run them in one on your Mac.' : 'To keep them running, move them to a terminal on your Mac.',
    };
  }
  const command = limit.command ?? o.command;
  if (limit.state === 'stopped') {
    return {
      state: 'stopped', tone: 'neutral', title, taskIds, message: restartMessage(limit.name, command), dismissLabel: 'Leave it stopped', dismissVerb: 'Left stopped',
      macLine: 'Terminals have no limit: run it in one on your Mac.',
    };
  }
  const estimate = summaryEstimate(limit);
  const shown = limit.name.mono ? undefined : firstLineOf(command);
  return {
    state: 'soon', tone: 'warning', title, taskIds, dismissLabel: 'Let it stop', dismissVerb: 'Left stopped',
    macLine: 'To keep it running, move it to a terminal on your Mac.',
    ...(shown ? { command: shown } : {}),
    ...(estimate
      ? {
          limitText: limitTimeoutText(estimate),
          bar: {
            fraction: Math.min(1, Math.max(0, (o.now - estimate.startAt) / estimate.timeoutMs)),
            start: `${estimate.moved ? 'moved to the background' : 'started'} ${clock(estimate.startAt)}`,
            stop: `stops ≈ ${clock(estimate.stopAt)}`,
          },
          why: `${limitBarTip(estimate, clock).text} ${LIMIT_NOT_REPORTED}`,
        }
      : {}),
  };
}

// ---- the queue sheet ---------------------------------------------------------------------------------------------------------

export type TileTone = 'warning' | 'error' | 'purple';

export interface QueueRow {
  id: string;
  kind: InboxKind;
  tone: TileTone;
  title: string;
  project?: string;
  line: RowLine;
  /** "6m" (waited), "18m" (a review's age), or "On screen". */
  time: string;
  current: boolean;
  accountId?: string;
  /** A time limit's state, for its tile: a timer while it is still ahead, a timer struck through once something stopped. */
  limitState?: 'soon' | 'stopped' | 'several';
  /** several: whether any of them has stopped yet. */
  limitStopped?: boolean;
}

export interface QueueModel {
  /** "4 need you · 1 to review · oldest first". */
  subtitle: string;
  needs: QueueRow[];
  review: QueueRow[];
  /** "2 running and 2 idle sessions are on Sessions", or nothing when there are none. */
  elsewhere?: string;
}

export function queueModel(deck: Deck, currentId: string | undefined, o: {
  projects: readonly Project[]; accounts: readonly Account[]; usage: readonly AccountUsageState[]; now: number; grokSessions?: boolean;
  /** Absent is off, as grokSessions is. A live caller passes the catalogue flag (`app.getInfo().copilotBinary` present). */
  copilotSessions?: boolean;
  /** Absent is off, as grokSessions is. A live caller passes the catalogue flag (`app.getInfo().codexBinary` present). */
  codexSessions?: boolean;
}): QueueModel {
  const row = (item: InboxItem): QueueRow => {
    const current = item.conversationId === currentId;
    const best = item.kind === 'limit' ? bestAccount(item, o.accounts, o.usage, o.projects, o.now, o.grokSessions === true, o.copilotSessions === true, o.codexSessions === true) : undefined;
    const alias = o.accounts.find((a) => a.id === item.accountId)?.alias;
    const project = o.projects.find((p) => p.id === item.summary.conversation.projectId)?.name;
    return {
      id: item.conversationId,
      kind: item.kind,
      tone: item.section === 'review' ? 'purple' : item.kind === 'error' ? 'error' : 'warning',
      title: item.summary.conversation.title,
      ...(project ? { project } : {}),
      line: rowLine(item, { now: o.now, cwd: item.summary.conversation.cwd, ...(alias ? { alias } : {}), ...(best ? { bestAlias: best.alias } : {}) }),
      time: current ? 'On screen' : rowTime(item, o.now),
      current,
      ...(item.accountId ? { accountId: item.accountId } : {}),
      ...(item.timeLimit ? { limitState: item.timeLimit.state, limitStopped: item.timeLimit.state === 'stopped' || !!item.timeLimit.stoppedCount } : {}),
    };
  };
  const needs = deck.cards.slice(0, deck.needs).map(row);
  const review = deck.cards.slice(deck.needs).map(row);
  const parts = [deck.needs > 0 ? `${deck.needs} need you` : undefined, deck.review > 0 ? `${deck.review} to review` : undefined, 'oldest first'];
  const out: QueueModel = { subtitle: parts.filter(Boolean).join(' · '), needs, review };
  const elsewhere = elsewhereLine(deck);
  if (elsewhere) out.elsewhere = elsewhere;
  return out;
}

/** Running and idle sessions are not in the deck; this says where they are. */
export function elsewhereLine(deck: Pick<Deck, 'running' | 'idle'>): string | undefined {
  const { running, idle } = deck;
  if (running === 0 && idle === 0) return undefined;
  const bits = [running > 0 ? `${running} running` : '', idle > 0 ? `${idle} idle` : ''].filter(Boolean).join(' and ');
  return `${bits} ${running + idle === 1 ? 'session is' : 'sessions are'} on Sessions`;
}

export interface ClearedRow {
  id: string;
  verb: string;
  what?: string;
  title: string;
  time: string;
}

/** "Cleared on this phone today": the newest CLEARED_VISIBLE rows, and how many earlier ones the sheet folds away. */
export function clearedRows(entries: readonly ClearedEntry[], showAll = false): { rows: ClearedRow[]; earlier: number } {
  const shown = showAll ? entries : entries.slice(0, CLEARED_VISIBLE);
  return {
    rows: shown.map((e) => ({ id: e.id, verb: e.verb, ...(e.target ? { what: e.target } : {}), title: e.title, time: formatClock(e.at) })),
    earlier: entries.length - shown.length,
  };
}

// ---- what a decision leaves behind -------------------------------------------------------------------------------------------

export interface ClearedRecord {
  conversationId: string;
  title: string;
  verb: ClearedVerb;
  tool?: string;
  target?: string;
}

/** A plan's documented answers are session-scoped `setMode`s, not rules: approving a plan is never "always allowed". */
function carriesRule(decision: PermissionDecision): boolean {
  const updates = decision.behavior === 'allow' && Array.isArray(decision.updatedPermissions) ? decision.updatedPermissions : [];
  return updates.length > 0 && !updates.every((u) => EXIT_PLAN_MODE_ANSWERS.has(canonicalJson(u)));
}

/** What a request decision records, in the desktop's verbs (inboxActions.requestRecord): the tool and its target for a permission. */
export function decisionRecord(item: InboxItem, decision: PermissionDecision, denyMessage: string): ClearedRecord {
  const base = { conversationId: item.conversationId, title: item.summary.conversation.title };
  const r = item.request;
  if (item.kind === 'plan') return { ...base, verb: decision.behavior === 'allow' ? 'Approved plan' : 'Kept planning' };
  if (item.kind === 'question') {
    if (decision.behavior === 'deny') return { ...base, verb: 'Denied' };
    const answered = decision.answers && Object.keys(decision.answers).length > 0;
    return { ...base, verb: answered ? 'Answered' : 'Skipped' };
  }
  let verb: ClearedVerb;
  if (decision.behavior === 'deny') verb = decision.message && decision.message !== denyMessage ? 'Denied with note' : 'Denied';
  else if (carriesRule(decision)) verb = /for this session$/.test(suggestionsLabel(r?.suggestions)) ? 'Allowed for this session' : 'Always allowed';
  else verb = 'Allowed';
  return r ? { ...base, verb, tool: requestVerb(r), target: requestTarget(r, item.summary.conversation.cwd) } : { ...base, verb };
}

/** What an action that is not a request answer records: continued, scheduled, dismissed, committed, archived, asked, left stopped. */
export function actionRecord(
  item: InboxItem,
  verb: Extract<ClearedVerb, 'Continued' | 'Resume scheduled' | 'Dismissed' | 'Committed' | 'Archived' | 'Asked Claude' | 'Left stopped'>,
  target?: string,
): ClearedRecord {
  return { conversationId: item.conversationId, title: item.summary.conversation.title, verb, ...(target ? { target } : {}) };
}

/** The confirmation over the next card: "Allowed · Carer home layout pass", and the Mac has it — or, for what stays here, this phone. */
export function confirmation(record: Pick<ClearedRecord, 'verb' | 'title'>): { verb: string; title: string; note: string } {
  const local = record.verb === 'Dismissed' || record.verb === 'Left stopped';
  return { verb: record.verb, title: record.title, note: local ? 'On this phone only' : 'Your Mac has it' };
}
