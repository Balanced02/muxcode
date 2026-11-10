// Headroom ranking (pure; TF 4.6). docs/ARCHITECTURE.md §5.7

import type { Account, AccountUsageState, LimitBlock, RankedCandidate, UsageWindow, WindowKey } from '../models';
import { signInEndsSoon, signInLossLine } from '../accounts';
import { handoffUnavailable, providerOf, summaryOnlyHandoff } from '../providers';
import { effectiveUsedPct, windowLabel } from './classify';
import { formatResetTime, type UsageFormatOptions } from './format';
import { GROK_STALE_USAGE_MS } from './grokUsage';

/** An account needs at least this much headroom (percent) on every relevant window to be eligible. */
export const MIN_HEADROOM_PCT = 5;
/** Usage data older than this is not trusted for a switch (refresh via get_usage, then re-rank). A Grok account's: GROK_STALE_USAGE_MS. */
export const STALE_USAGE_MS = 15 * 60_000;

/** How old an account's usage may be before a switch calls it stale: a Grok account is polled every 30 min at most (D14). */
export function staleUsageMsFor(a: Pick<Account, 'provider'>): number {
  return providerOf(a) === 'grok' ? GROK_STALE_USAGE_MS : STALE_USAGE_MS;
}
/** Scores closer than this are ties, broken by sooner weekly reset, then fresher data, then extra usage disabled. */
export const TIE_POINTS = 3;

const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'] as const;

/** Model family named in a model id or alias ("claude-opus-4-5", "opus[1m]", "Fable" -> opus / fable); undefined when none. */
export function modelFamily(model: string | null | undefined): string | undefined {
  if (typeof model !== 'string') return undefined;
  const m = model.toLowerCase();
  let best: { at: number; family: string } | undefined;
  for (const family of FAMILIES) {
    const at = m.indexOf(family);
    if (at >= 0 && (!best || at < best.at)) best = { at, family };
  }
  return best?.family;
}

const MODEL_WINDOW_FAMILY: Partial<Record<string, string>> = {
  seven_day_opus: 'opus', seven_day_sonnet: 'sonnet', seven_day_overage_included: 'fable',   // TF 4.2 label map
};

const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Whether a window (or block kind) limits a session running `sessionModel` (TF 4.6 relevant windows): five_hour and seven_day always;
 * seven_day_opus / _sonnet / _overage_included (Fable) and `model:<name>` only for that model family. With no session model a
 * model window is not relevant; a block of kind `unknown` always is. A `model:<name>` without a known family ("Nova") matches only a
 * session model outside the known families whose id contains the name, so "Claude" never matches "claude-opus-4-5".
 */
export function windowAppliesToModel(key: WindowKey | 'unknown', sessionModel?: string): boolean {
  if (key === 'five_hour' || key === 'seven_day' || key === 'unknown') return true;
  const family = modelFamily(sessionModel);
  const fixed = MODEL_WINDOW_FAMILY[key];
  if (fixed) return family === fixed;
  if (!key.startsWith('model:')) return false;
  const name = key.slice('model:'.length);
  const nameFamily = modelFamily(name);
  if (nameFamily) return family === nameFamily;
  if (family) return false;
  const n = alnum(name);
  return n !== '' && typeof sessionModel === 'string' && alnum(sessionModel).includes(n);
}

/** A block limits a session: account and billing blocks always, a model-scoped block only for the model it names (TF 4.5). */
export function blockAppliesToModel(block: LimitBlock, sessionModel?: string): boolean {
  return block.scope !== 'model' || windowAppliesToModel(block.kind, sessionModel);
}

/**
 * The unexpired block the usage monitor holds for `accountId` that limits a session on `sessionModel`, else undefined. The one rule for a
 * chat continueOn target, a scheduled resume and a terminal switchAccount target (§5.8, §5.9).
 */
export function activeBlockFor(states: readonly AccountUsageState[], accountId: string, sessionModel: string | undefined, now: number): LimitBlock | undefined {
  const block = states.find((s) => s.accountId === accountId)?.block;
  if (!block || !blockAppliesToModel(block, sessionModel) || (block.resetsAt !== null && block.resetsAt <= now)) return undefined;
  return block;
}

/**
 * Whether `account`'s CLI model list (initialize) offers `model` (same value, or the same family: `claude-opus-5[1m]` ~ `opus[1m]`);
 * null when unknown (no model, or the account was never probed). SwitchPreview.modelAvailable; a continuation does not pass a model
 * the target lacks (§5.8 continueOn, §5.9 switchAccount).
 */
export function modelOffered(account: Pick<Account, 'models'>, model: string | undefined): boolean | null {
  if (!model || !account.models?.length) return null;
  return account.models.some((m) => m.value === model || (!!modelFamily(m.value) && modelFamily(m.value) === modelFamily(model)));
}

const modelName = (key: WindowKey | 'unknown'): string =>
  key === 'seven_day_opus' ? 'Opus' : key === 'seven_day_sonnet' ? 'Sonnet' : key === 'seven_day_overage_included' ? 'Fable'
    : key.startsWith('model:') ? key.slice('model:'.length) : 'Model';

const isAccountKey = (key: WindowKey | 'unknown') => key === 'five_hour' || key === 'seven_day' || key === 'unknown';

/** Malformed (NaN / ±Infinity) instants count as unknown instead of reaching Intl, which throws on them. */
const finiteOrNull = (t: number | null | undefined): number | null => (typeof t === 'number' && Number.isFinite(t) ? t : null);

/** "weekly", "session", "Opus weekly", "Fable weekly" for reason text. */
const reasonLabel = (key: WindowKey) => (key === 'five_hour' || key === 'seven_day' ? windowLabel(key).toLowerCase() : windowLabel(key));

const STATUS_REASONS: Record<Exclude<Account['status'], 'ready'>, string> = {
  needs_signin: 'needs sign-in',
  error: 'account error',
  subscription_overridden: 'API key override',
  plaintext_credentials: 'plaintext credentials',
  duplicate: 'duplicate profile',
};

/** Ineligible accounts sort by category (eligible first); a refresh can make NeedsRefresh eligible. */
const Category = { Eligible: 0, NeedsRefresh: 1, Limited: 2, Status: 3, NotAllowed: 4, Provider: 5, Current: 6 } as const;
type Category = (typeof Category)[keyof typeof Category];

interface Row {
  c: RankedCandidate;
  category: Category;
  index: number;
  /** Another provider than the session's (Claude ↔ Grok): ranked after every eligible same-provider account, never ahead of one. */
  crossProvider: boolean;
  /**
   * "sign-in probably ended" / "sign-in ends within a day": the CLI's date for the account's sign-in has passed or is a day away
   * (signInEndsSoon, TF 1.6). Still eligible (needs_signin is the hard gate), but after every other eligible account of its provider
   * tier, whatever its headroom, and its reason says so.
   */
  signInEnding?: string;
  bindingKey?: WindowKey;          // the unique window with the least headroom
  weeklyResetAt: number;           // seven_day reset still ahead, else +Infinity
  observedAt: number;              // -Infinity without data
  extraUsageEnabled: boolean;
}

function evaluate(a: Account, index: number, state: AccountUsageState | undefined, i: RankInput, o: UsageFormatOptions, current: Account | undefined): Row {
  const { now, sessionModel } = i;
  const snapshot = state?.snapshot;
  const weight = Number.isFinite(a.tierWeight) && a.tierWeight >= 0 ? a.tierWeight : 1;

  // Headroom over the relevant windows (TF 4.6). Expired windows count as fresh; unknown usage is skipped.
  let headroom: number | null = null;
  let bindingKeys: WindowKey[] = [];
  const low: UsageWindow[] = [];
  for (const w of snapshot?.windows ?? []) {
    if (!windowAppliesToModel(w.key, sessionModel)) continue;
    const used = effectiveUsedPct(w, now);
    if (used === null) continue;
    const h = Math.round(Math.min(100, Math.max(0, 100 - used)) * 1e4) / 1e4;   // 100 - 70.1 is 29.900000000000006
    if (h < MIN_HEADROOM_PCT) low.push(w);
    if (headroom === null || h < headroom) { headroom = h; bindingKeys = [w.key]; }
    else if (h === headroom) bindingKeys.push(w.key);
  }
  const weekly = snapshot?.windows.find((w) => w.key === 'seven_day');
  const weeklyReset = finiteOrNull(weekly?.resetsAt);
  // A snapshot without a valid observedAt has an unknown age: kept out of dataAgeMs and treated as stale below.
  const observedAt = finiteOrNull(snapshot?.observedAt);
  const row: Row = {
    c: { accountId: a.id, eligible: false, headroomPct: headroom, score: headroom === null ? 0 : Math.round(headroom * weight * 1e4) / 1e4, reason: '' },
    category: Category.Eligible, index, crossProvider: providerOf(a) !== providerOf(current),
    ...(signInEndsSoon(a, now) ? { signInEnding: a.signInEndsAt! <= now ? 'sign-in probably ended' : 'sign-in ends within a day' } : {}),
    bindingKey: bindingKeys.length === 1 ? bindingKeys[0] : undefined,
    weeklyResetAt: weeklyReset !== null && weeklyReset > now ? weeklyReset : Infinity,
    observedAt: observedAt ?? -Infinity,
    extraUsageEnabled: snapshot?.extraUsageEnabled === true,
  };
  if (observedAt !== null) row.c.dataAgeMs = Math.max(0, now - observedAt);

  const reject = (category: Category, reason: string) => { row.category = category; row.c.reason = reason; return row; };

  if (a.id === i.currentAccountId) return reject(Category.Current, 'current account');
  // No Grok on either side while the Mac runs no Grok sessions (§2e handoffUnavailable). With them, a move that can't carry the whole
  // conversation (any pair involving Grok) is marked: the owner picks it, with a summary or a clean start, never MuxCode (§0 rule 7).
  const provider = handoffUnavailable(current, a, i.grokSessions === true, i.copilotSessions === true, i.codexSessions === true);
  if (provider) return reject(Category.Provider, provider);
  if (summaryOnlyHandoff(providerOf(current), providerOf(a))) row.c.summaryOnly = true;
  if (i.allowedAccountIds && !i.allowedAccountIds.includes(a.id)) return reject(Category.NotAllowed, 'not allowed for this workspace');
  // A lost sign-in (§5.6 signInLost) says which: "sign-in was revoked", "sign-in expired", "sign-in failed".
  if (a.status !== 'ready') return reject(Category.Status, signInLossLine(a)?.toLowerCase() ?? STATUS_REASONS[a.status] ?? a.status);
  // Copilot has no usage snapshot (MuxCode does not invent credit windows). After the provider, workspace and sign-in checks it is
  // eligible at score 0, so it sorts after a metered account and can still be picked.
  if (providerOf(a) === 'copilot') {
    row.c.headroomPct = null;
    row.c.score = 0;
    row.c.eligible = true;
    return row;
  }

  // Blocked: an unexpired block (TF 4.5: cleared once now >= resetsAt) that applies to this session, or a relevant window under the
  // headroom floor. Usage only grows until a reset, so even stale data showing an exhausted window still means "limited".
  // The block's kind decides whether it applies (a model window, billing or not, only limits that model family); scope only words it.
  const stateBlock = state?.block;
  const blockReset = stateBlock ? finiteOrNull(stateBlock.resetsAt) : null;
  const block: LimitBlock | undefined = stateBlock && (blockReset === null || blockReset > now)
    && windowAppliesToModel(stateBlock.kind, sessionModel) ? stateBlock : undefined;
  if (block || low.length > 0) {
    const resets = [...(block ? [blockReset] : []), ...low.map((w) => finiteOrNull(w.resetsAt))];
    const availableAt = resets.includes(null) ? null : Math.max(...(resets as number[]));
    let prefix: string;
    if (block?.scope === 'billing') prefix = 'billing limit';
    else if (block?.scope === 'account' || low.some((w) => isAccountKey(w.key))) prefix = 'limited';
    else prefix = `${modelName(block?.kind ?? low[0]!.key)} limited`;
    row.c.availableAt = availableAt;
    return reject(Category.Limited, availableAt === null ? prefix : `${prefix} until ${formatResetTime(availableAt, now, o)}`);
  }

  if (headroom === null) return reject(Category.NeedsRefresh, 'no usage data — refresh');
  if (row.c.dataAgeMs === undefined || row.c.dataAgeMs > staleUsageMsFor(a)) return reject(Category.NeedsRefresh, 'usage data stale — refresh');

  row.c.eligible = true;
  return row;
}

type RankInput = {
  accounts: Account[]; states: AccountUsageState[]; currentAccountId: string; sessionModel?: string; now: number; allowedAccountIds?: string[];
  /** The Mac runs Grok sessions (AppInfo.grokBinary present): a Grok account, or any account for a session on one, may be a target. */
  grokSessions?: boolean;
  /** The Mac runs Copilot sessions (AppInfo.copilotBinary present). Absent or true leaves them on; false refuses a Copilot side. */
  copilotSessions?: boolean;
  /** The Mac runs Codex sessions (AppInfo.codexBinary present). Absent means off, as for Grok. */
  codexSessions?: boolean;
};

const asc = (x: number, y: number) => (x === y ? 0 : x < y ? -1 : 1);

/** Tie-break inside a group of near-equal scores (TF 4.6): sooner weekly reset, fresher data, extra usage disabled, score, input order. */
const tieBreak = (a: Row, b: Row) =>
  asc(a.weeklyResetAt, b.weeklyResetAt) || asc(b.observedAt, a.observedAt) || asc(Number(a.extraUsageEnabled), Number(b.extraUsageEnabled))
  || asc(b.c.score, a.c.score) || a.index - b.index;

/** rankAccounts with explicit locale / time zone for the "limited until 3:45 PM" reasons. */
export function rankAccountsWith(i: RankInput, o: UsageFormatOptions): RankedCandidate[] {
  const states = new Map<string, AccountUsageState>();
  for (const s of i.states) if (!states.has(s.accountId)) states.set(s.accountId, s);
  const current = i.accounts.find((a) => a.id === i.currentAccountId);
  const rows = i.accounts.map((a, index) => evaluate(a, index, states.get(a.id), i, o, current));

  // Eligible: the session's own provider first, then another provider's (never preferred over a same-provider account, however much
  // headroom it has); within each, an account whose sign-in ends within a day or has ended after the rest (soft: §5.7); within each of
  // those, score desc, and each run of scores within TIE_POINTS of its leader re-ordered by the tie-breaks.
  const ordered: Row[] = [];
  for (const cross of [false, true]) {
    for (const ending of [false, true]) {
      const eligible = rows.filter((r) => r.category === Category.Eligible && r.crossProvider === cross && !!r.signInEnding === ending)
        .sort((a, b) => asc(b.c.score, a.c.score) || a.index - b.index);
      for (let k = 0; k < eligible.length;) {
        let end = k + 1;
        while (end < eligible.length && eligible[k]!.c.score - eligible[end]!.c.score < TIE_POINTS) end++;
        ordered.push(...eligible.slice(k, end).sort(tieBreak));
        k = end;
      }
    }
  }
  ordered.forEach((r, n) => {
    const label = r.bindingKey ? `${reasonLabel(r.bindingKey)} headroom` : 'headroom';
    const ending = r.signInEnding ? ` · ${r.signInEnding}` : '';
    if (n > 0) { r.c.reason = `${Math.round(r.c.headroomPct!)}% ${label}${ending}`; return; }
    const next = ordered[1];
    // Only a tie-break can put a lower or equal score first (a same-provider account ahead of another provider's is no tie, nor one
    // ahead of an account whose sign-in ends: that one is behind by the sign-in rule, so the leader does not claim the most headroom).
    const sameTier = next !== undefined && next.crossProvider === r.crossProvider;
    const wonTie = sameTier && !!next.signInEnding === !!r.signInEnding && next.c.score >= r.c.score;
    let why: string;
    if (wonTie && r.weeklyResetAt !== next.weeklyResetAt) why = 'weekly limit resets sooner';
    else if (wonTie && r.observedAt !== next.observedAt) why = 'fresher usage data';
    else if (wonTie && r.extraUsageEnabled !== next.extraUsageEnabled) why = 'extra usage off';
    else if (sameTier && !wonTie && next.c.score >= r.c.score) why = `${Math.round(r.c.headroomPct!)}% ${label}`;
    else why = `most ${label}`;
    r.c.reason = `${why}${ending}`;
  });

  // Ineligible after: by category, limited ones by availableAt (unknown last), refreshable ones by score.
  const ineligible = rows.filter((r) => r.category !== Category.Eligible).sort((a, b) => asc(a.category, b.category)
    || (a.category === Category.Limited ? asc(a.c.availableAt ?? Infinity, b.c.availableAt ?? Infinity) : 0)
    || (a.category === Category.NeedsRefresh ? asc(b.c.score, a.c.score) : 0)
    || a.index - b.index);

  return [...ordered, ...ineligible].map((r) => r.c);
}

/**
 * TF 4.6. One candidate per account, eligible ones first (best first), then the ineligible ones with a reason.
 * - relevant windows: five_hour, seven_day, plus the model windows of the session's model family (windowAppliesToModel); a window
 *   whose reset has passed counts as 0 %, unknown usage is skipped; headroomPct = min(100 − used), clamped to 0–100, null with no data
 * - eligible: not the current account, no Grok account on either side unless `grokSessions`, allowed by `allowedAccountIds`, status
 *   `ready`, no unexpired applicable block, headroom ≥ 5 on every relevant window, data age ≤ 15 min
 * - `summaryOnly` on every candidate the session can reach only with a summary or a clean start (a pair involving Grok, §2e)
 * - order: the eligible accounts of the session's own provider, then another provider's (never ahead of a same-provider one); within
 *   each, an account whose sign-in the CLI dates to end within a day, or to have ended (signInEndsSoon, TF 1.6), after the others —
 *   still eligible, as only needs_signin refuses; within each of those, score = headroomPct × tierWeight, scores within 3 points tie and
 *   are ordered by sooner seven_day reset, then fresher data, then extra usage disabled
 * - reasons: "most weekly headroom" (best), "54% weekly headroom", with " · sign-in ends within a day" or " · sign-in probably ended"
 *   after it on such an account (a leader ahead of one by that rule alone gives its plain headroom); ineligible "limited until 3:45 PM"
 *   / "Opus limited until Thu 9:00 PM" / "billing limit" (with `availableAt`, null when unknown), "no usage data — refresh", "usage data stale — refresh",
 *   "needs sign-in", "not allowed for this workspace", GROK_SESSIONS_UNAVAILABLE (without `grokSessions`: a Grok account, or any account
 *   for a session on a Grok one, §2e), "current account" (sorted last)
 */
export function rankAccounts(i: RankInput): RankedCandidate[] {
  return rankAccountsWith(i, {});
}
