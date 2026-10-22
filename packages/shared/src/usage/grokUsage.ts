// Grok usage (pure; docs/ARCHITECTURE.md §2e, §5.7; TF 10.8, TF 10.12). Weekly credits are the `seven_day` window, labelled "Weekly
// credits", on a snapshot tagged `provider: 'grok'` (grok design D9): `seven_day` is already account-wide in ranking, availability and
// classification, so every consumer and an older phone read it unchanged. Only a USAGE_PERIOD_TYPE_WEEKLY period becomes that window;
// any other period (`monthlyLimit` exists in the binary, TF 10.8, never seen) gives no window and a note, rather than a monthly number
// shown as a week. Everything leaves here as percent (0–100) and epoch ms.
//
// A Grok limit has never been observed (TF 10.8, 10.11 q1): the texts, error kinds and retry flags below are only candidates, and a 503 or
// 529 overload looks the same. classifyGrokTurn makes a candidate the account's limit only when the credits answer says 100 %; anything
// else is transient (grok design R3).

import type { LimitBlock, UsageWindow } from '../models';
import { decodeBilling, GROK_WEEKLY_PERIOD } from '../grok/wire';

/** A Grok account's idle usage poll, at the least (grok design D14: every grok start rewrites the home's auth.json, TF 10.3). */
export const GROK_MIN_POLL_MS = 30 * 60_000;
/**
 * A Grok account's usage counts as stale for a switch after this (rank.ts): its poll floor, the idle poll's 10 % jitter and some slack,
 * so an idle Grok account's data is not called stale between two of its own polls (Claude's 15 min is under that floor).
 */
export const GROK_STALE_USAGE_MS = 40 * 60_000;

/** The label of a Grok account's one window (DESIGN §6.7: the Usage column and the usage popover read it as is). */
export const GROK_WEEKLY_CREDITS_LABEL = 'Weekly credits';

/** What MuxCode keeps of one `_x.ai/billing` answer (TF 10.8). Epoch ms. */
export interface GrokBilling {
  /** 0–100 as far as seen (TF 10.8: integer-valued after light use); null when absent. Not clamped here. */
  creditUsagePercent: number | null;
  periodType?: string;
  /** `config.currentPeriod.end`: the reset time, and the only one anywhere (TF 10.8). */
  periodEnd: number | null;
  /** A display name ("SuperGrok", …), not an enum code (TF 10.3). */
  subscriptionTier?: string;
}

/** `USAGE_PERIOD_TYPE_MONTHLY` -> `monthly`; anything that is not that shape is shown as given. */
function periodName(type: string): string {
  const m = /^USAGE_PERIOD_TYPE_([A-Z_]+)$/.exec(type);
  return m ? m[1]!.toLowerCase().replace(/_/g, ' ') : type;
}

/**
 * The windows of one `_x.ai/billing` answer: a weekly period is one `seven_day` window labelled "Weekly credits", its `usedPct` the
 * credit percentage clamped to 0–100 (null when absent) and its `resetsAt` `currentPeriod.end` as epoch ms (ISO with `+00:00`, TF 10.8;
 * null when unreadable). Any other period, or none, gives no window and an `error` saying why. Something that is not a billing answer
 * at all gives no `billing` either. Lenient: unknown fields are ignored, never thrown on.
 */
export function windowsFromGrokBilling(raw: unknown): { billing?: GrokBilling; windows: UsageWindow[]; error?: string } {
  const b = decodeBilling(raw);
  if (!b) return { windows: [], error: 'Grok answered the credits check with nothing MuxCode can read' };
  const billing: GrokBilling = { creditUsagePercent: b.creditUsagePercent, periodEnd: b.periodEnd };
  if (b.periodType !== undefined) billing.periodType = b.periodType;
  if (b.subscriptionTier !== undefined) billing.subscriptionTier = b.subscriptionTier;
  if (b.periodType !== GROK_WEEKLY_PERIOD) {
    const error = b.periodType === undefined
      ? 'Grok reports no credit period'
      : `Grok reports a ${periodName(b.periodType)} credit period MuxCode does not show yet`;
    return { billing, windows: [], error };
  }
  const pct = b.creditUsagePercent;
  const usedPct = pct === null ? null : Math.min(100, Math.max(0, pct));
  return { billing, windows: [{ key: 'seven_day', label: GROK_WEEKLY_CREDITS_LABEL, usedPct, resetsAt: b.periodEnd }] };
}

// ---- limits (TF 10.8: never observed on 1.0.62, so only a credits answer of 100 % makes one; grok design R3) ----

/**
 * The limit and capacity texts TF 10.8 found in the 1.0.62 binary: the sampling path's messages (what an ACP client would see) and the
 * TUI's cards, with Grok's own U+2019 apostrophes. Any of them makes a turn a limit candidate; none of them says whose limit it is (a 503 or
 * 529 overload reads as a rate limit too, TF 10.8 hooks), so a candidate is the account's limit only when `_x.ai/billing` confirms it.
 */
export const GROK_LIMIT_TEXTS: readonly string[] = [
  'You’ve hit the rate limit for your plan.',
  'You’ve hit your team’s API rate limit.',
  'You’ve reached your free Grok Build usage limit for now.',
  'Rate limited',
  'Model is temporarily overloaded. Try again in a moment.',
  'Grok is temporarily overloaded. Please try again in a moment.',
  'You hit your weekly limit.',
  'You’ve hit the credit limit for your plan.',
  'You’ve hit your spending cap.',
  'You hit your free usage limit.',
  'out of credits or over your spending limit. Add credits and retry.',
  'subscription:free-usage-exhausted',
];

/** The binary's limit classifier keywords (TF 10.8), matched inside an error's text only: never in the model's own reply. */
export const GROK_LIMIT_KEYWORDS: readonly string[] = [
  'spending-limit', 'out of credits', 'usage balance exhausted', 'usage limit reached', 'insufficient_quota', 'status 429', 'too many requests',
];

/** `_x.ai/session/prompt_complete.errorKind` values (and the tool error kinds) that are limit-shaped (TF 10.8). */
export const GROK_LIMIT_ERROR_KINDS: ReadonlySet<string> = new Set([
  'rate_limited', 'usage_pool_exhausted', 'usage_limit_reached', 'global_rate_limit', 'concurrency_limit', 'service_unavailable',
]);

/** What `classifyGrokTurn` says about a used-up account (LimitBlock.message; DESIGN §6.1 shows it on the limit item). */
export const GROK_CREDITS_USED_UP = 'Weekly Grok credits used up';

/**
 * What a turn showed that could be a limit: `retry_state.is_rate_limited` / `rate_limit`, prompt_complete's errorKind, a text, an error.
 * `endedNormally`: the turn ended `end_turn` or `cancelled`, with no JSON-RPC error and no errorKind.
 */
export interface GrokTurnSignals {
  rateLimited?: boolean; errorKind?: string; errorText?: string; rpcError?: { code: number; message: string }; endedNormally?: boolean;
}

/** Lower case, one space, every apostrophe (U+2019, U+2018, `) as `'`: Grok's texts and a retyped copy compare equal. */
function folded(text: string): string {
  return text.replace(/[‘’`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}
const FOLDED_TEXTS = GROK_LIMIT_TEXTS.map(folded);
const FOLDED_KEYWORDS = GROK_LIMIT_KEYWORDS.map(folded);

/** True when an error text (a JSON-RPC error's message or data, a prompt_complete text) holds one of the texts or keywords. */
export function hasGrokLimitText(text: unknown): boolean {
  if (typeof text !== 'string' || !text.trim()) return false;
  const t = folded(text);
  return FOLDED_TEXTS.some((s) => t.includes(s)) || FOLDED_KEYWORDS.some((k) => t.includes(k));
}

/** The texts that are whole sentences, which a reply may open with (Grok adds its own advice after one, TF 10.8). */
const FOLDED_SENTENCES = FOLDED_TEXTS.filter((s) => s.endsWith('.'));
/** The short labels (`Rate limited`, `subscription:free-usage-exhausted`): a reply is one only when its first line is the label. */
const FOLDED_LABELS = FOLDED_TEXTS.filter((s) => !s.endsWith('.'));

/**
 * True when the model's reply of a turn is one of GROK_LIMIT_TEXTS (the sampling path's message shown as the reply). Only the opening
 * counts, and no keyword: a reply that explains rate limits is not one. A sentence may open the reply; a short label counts only as
 * the whole first line (a trailing full stop, colon or `(HTTP 429)` aside), so "Rate limited endpoints should back off…" is a reply.
 */
export function isGrokLimitReply(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const t = folded(text);
  if (t === '') return false;
  if (FOLDED_SENTENCES.some((s) => t.startsWith(s))) return true;
  const firstLine = folded(text.trim().split('\n', 1)[0] ?? '').replace(/\s*\([^()]*\)\s*$/, '').replace(/[.:!]+$/, '').trim();
  return FOLDED_LABELS.includes(firstLine);
}

/**
 * Whether a turn's signals make it a limit candidate (TF 10.8's suggested detector, step 1). The retry flag alone is not one on a turn
 * that ended normally: grok sends `retry_state` on every retry attempt (`Retrying`, up to `max_retries` 8) and retries 503/529 overloads
 * too (TF 10.8), so a retry it recovered from leaves an answered turn, which is no limit.
 */
export function grokLimitCandidate(s: GrokTurnSignals): boolean {
  return (s.rateLimited === true && s.endedNormally !== true)
    || (typeof s.errorKind === 'string' && GROK_LIMIT_ERROR_KINDS.has(s.errorKind))
    || hasGrokLimitText(s.errorText)
    || hasGrokLimitText(s.rpcError?.message);
}

/**
 * A limit candidate's verdict (TF 10.8 steps 2–3; grok design R3). The account's limit only when the credits answer confirms it
 * (`creditUsagePercent` ≥ 100): a `seven_day` block (`unknown` for a period that is not weekly, D9) for the whole account, reset at
 * `currentPeriod.end`, the only reset time Grok gives. Any other candidate — billing below 100, unreadable or unanswered, a spending-cap
 * text included — is `transient`: a capacity error, or a limit MuxCode cannot confirm, worth a note and a retry rather than a switch.
 * Not a candidate: `{}`.
 */
export function classifyGrokTurn(accountId: string, s: GrokTurnSignals, b: GrokBilling | undefined, now: number): { block?: LimitBlock; transient?: boolean } {
  if (!grokLimitCandidate(s)) return {};
  const pct = b?.creditUsagePercent;
  if (typeof pct === 'number' && Number.isFinite(pct) && pct >= 100) {
    const weekly = b!.periodType === GROK_WEEKLY_PERIOD;
    return {
      block: {
        accountId, kind: weekly ? 'seven_day' : 'unknown', scope: 'account', resetsAt: b!.periodEnd,
        message: weekly ? GROK_CREDITS_USED_UP : 'Grok credits used up', observedAt: now,
      },
    };
  }
  return { transient: true };
}
