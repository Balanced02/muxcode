// Limit classification + normalization (pure; TF 4.4, 4.5). docs/ARCHITECTURE.md §5.7
//
// Units (TF 4.4): `rate_limit_event` utilization is a fraction (×100, may exceed 100) and resetsAt is epoch seconds;
// `get_usage` / `cachedUsageUtilization` windows are 0–100 (nullable) with ISO-8601 `resets_at`. Everything leaves here as
// percent + epoch ms. Decode leniently: unknown fields and shapes are ignored, never thrown on.

import type { LimitBlock, LimitWarning, UsageWindow, WindowKey } from '../models';
import type { GetUsageResponse } from '../protocol';

/** SDK `USAGE_LIMIT_ERROR_PREFIXES` (TF 4.2): the same twelve strings from SDK 0.3.273 through 0.3.322 (CLI 2.1.322), checked by the contract test. */
export const USAGE_LIMIT_ERROR_PREFIXES: string[] = [
  "You've hit your",
  "You've reached your",
  "You're out of usage credits",
  'Your org is out of usage · add funds to continue',
  'Your org is out of usage · contact your admin',
  "Your seat type doesn't include usage credits",
  "Your seat type doesn't include usage",
  'Your usage allocation has been disabled by your admin',
  "Your group's usage limit is set to $0",
  'Fable 5 requires usage credits',
  "You're out of extra usage",
  "Your seat type doesn't include extra usage",
];

/** Fixed-name windows in display order; `model:<name>` windows follow them. */
export const WINDOW_KEYS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_overage_included'] as const;
type FixedWindowKey = (typeof WINDOW_KEYS)[number];

const FIXED_LABELS: Record<FixedWindowKey, string> = {
  five_hour: 'Session',
  seven_day: 'Weekly',
  seven_day_opus: 'Opus weekly',
  seven_day_sonnet: 'Sonnet weekly',
  seven_day_overage_included: 'Fable weekly',   // TF 4.2 label map: seven_day_overage_included -> "Fable limit"
};

const isFixedKey = (k: unknown): k is FixedWindowKey => typeof k === 'string' && (WINDOW_KEYS as readonly string[]).includes(k);

/** UI label: Session, Weekly, Opus weekly, Sonnet weekly, Fable weekly, `<display name> weekly` for `model:<display name>`. */
export function windowLabel(key: WindowKey): string {
  if (isFixedKey(key)) return FIXED_LABELS[key];
  return `${key.slice('model:'.length)} weekly`;
}

/** TF 4.5 scope: five_hour/seven_day block the account, every other window only its model; `unknown` is treated as the account. */
export function limitScopeForKind(kind: WindowKey | 'unknown'): LimitBlock['scope'] {
  return kind === 'five_hour' || kind === 'seven_day' || kind === 'unknown' ? 'account' : 'model';
}

// ---------------------------------------------------------------------------------------------------------------
// primitives
// ---------------------------------------------------------------------------------------------------------------

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Fraction -> percent without float noise (0.46 -> 46, not 46.00000000000001). Values above 1 stay above 100. */
const fractionToPct = (v: unknown): number | null => {
  const f = finite(v);
  return f === null ? null : Math.round(f * 1e6) / 1e4;
};

/** Anything above this is already epoch ms (1e11 s is the year 5138), so it is not multiplied again. */
const MAX_EPOCH_SECONDS = 1e11;

/** Epoch seconds -> ms (TF 4.4); missing, zero or negative -> null; a value that is already ms is kept as is. */
const secondsToMs = (v: unknown): number | null => {
  const s = finite(v);
  if (s === null || s <= 0) return null;
  return s > MAX_EPOCH_SECONDS ? Math.round(s) : Math.round(s * 1000);
};

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(?:([Zz])|([+-])(\d{2})(?::?(\d{2}))?)?$/;

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInMonth = (y: number, m: number) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;

/**
 * Tolerant ISO-8601 -> epoch ms (TF 4.3/4.4): `2026-09-16T13:30:00.355841+00:00` (any number of fraction digits, truncated to ms),
 * no fraction, `Z`, `+00:00` / `+0000` / `+00`, a space instead of `T`, date only. No zone designator is read as UTC (the usage API
 * always sends one). Anything else, or an impossible date/time, returns null.
 */
export function parseIsoToMs(s: string | null | undefined): number | null {
  if (typeof s !== 'string') return null;
  const m = ISO_RE.exec(s.trim());
  if (!m) return null;
  const [, ys, mos, ds, hs, mis, ss, frac, z, sign, ohs, oms] = m;
  const y = Number(ys), mo = Number(mos), d = Number(ds);
  const h = hs ? Number(hs) : 0, mi = mis ? Number(mis) : 0, sec = ss ? Number(ss) : 0;
  const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
  const oh = ohs ? Number(ohs) : 0, om = oms ? Number(oms) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo) || h > 23 || mi > 59 || sec > 59 || oh > 23 || om > 59) return null;
  const date = new Date(0);
  date.setUTCFullYear(y, mo - 1, d);          // setUTCFullYear keeps years 0–99 literal (Date.UTC would map them to 19xx)
  date.setUTCHours(h, mi, sec, ms);
  const offsetMin = z || !sign ? 0 : (sign === '-' ? -1 : 1) * (oh * 60 + om);
  const t = date.getTime() - offsetMin * 60_000;
  return Number.isFinite(t) ? t : null;
}

// ---------------------------------------------------------------------------------------------------------------
// windows
// ---------------------------------------------------------------------------------------------------------------

const makeWindow = (key: WindowKey, usedPct: number | null, resetsAt: number | null): UsageWindow =>
  ({ key, label: windowLabel(key), usedPct, resetsAt });

/** Usage that counts at `now` (TF 4.6): a window whose reset has passed is fresh (0); otherwise `usedPct` (null = unknown). */
export function effectiveUsedPct(w: UsageWindow, now: number): number | null {
  if (w.resetsAt !== null && w.resetsAt <= now) return 0;
  return typeof w.usedPct === 'number' && Number.isFinite(w.usedPct) ? w.usedPct : null;
}

/**
 * Windows from a `/api/oauth/usage`-shaped body: `get_usage.rate_limits`, or `cachedUsageUtilization.utilization` from `.claude.json`
 * (TF 4.3). Utilization is already 0–100 and stays null when null. A null window (e.g. `seven_day_opus: null`) is not a window of
 * this plan and is skipped; `model_scoped[]` entries become `model:<display_name>` (first entry per name wins).
 */
export function windowsFromUsageBody(body: unknown): UsageWindow[] {
  if (!isObject(body)) return [];
  const out: UsageWindow[] = [];
  for (const key of WINDOW_KEYS) {
    const w = body[key];
    if (!isObject(w)) continue;
    out.push(makeWindow(key, finite(w.utilization), parseIsoToMs(w.resets_at)));
  }
  if (Array.isArray(body.model_scoped)) {
    const seen = new Set<string>();
    for (const w of body.model_scoped) {
      if (!isObject(w) || typeof w.display_name !== 'string' || !w.display_name.trim()) continue;
      const key: WindowKey = `model:${w.display_name.trim()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(makeWindow(key, finite(w.utilization), parseIsoToMs(w.resets_at)));
    }
  }
  return out;
}

/**
 * Windows from a `get_usage` control response (TF 4.3/4.4). `rate_limits: null` (API key, Bedrock, missing scope) gives [].
 * A bare usage body (no `rate_limits` key, e.g. `cachedUsageUtilization.utilization`) is accepted too.
 */
export function windowsFromGetUsage(r: GetUsageResponse): UsageWindow[] {
  if (!isObject(r)) return [];
  return windowsFromUsageBody('rate_limits' in r ? r.rate_limits : r);
}

/** Unwraps a whole `rate_limit_event` frame to its `rate_limit_info`. */
const rateLimitInfoOf = (info: any): Record<string, any> | null =>
  isObject(info) ? (isObject(info.rate_limit_info) ? info.rate_limit_info : info) : null;

/**
 * Windows from `rate_limit_event.rate_limit_info` (TF 4.2/4.4): `unifiedWindows.*` (fraction ×100, epoch s -> ms), plus the
 * top-level `rateLimitType` window when it carries a `utilization` and is not already listed. Accepts the whole frame as well.
 */
export function windowsFromRateLimitInfo(info: any): UsageWindow[] {
  const i = rateLimitInfoOf(info);
  if (!i) return [];
  const byKey = new Map<WindowKey, UsageWindow>();
  const unified = isObject(i.unifiedWindows) ? i.unifiedWindows : {};
  for (const key of WINDOW_KEYS) {
    const w = unified[key];
    if (!isObject(w)) continue;
    const usedPct = fractionToPct(w.utilization);
    const resetsAt = secondsToMs(w.resetsAt);
    if (usedPct === null && resetsAt === null) continue;
    byKey.set(key, makeWindow(key, usedPct, resetsAt));
  }
  const top = fractionToPct(i.utilization);
  if (isFixedKey(i.rateLimitType) && !byKey.has(i.rateLimitType) && top !== null) {
    byKey.set(i.rateLimitType, makeWindow(i.rateLimitType, top, secondsToMs(i.resetsAt)));
  }
  return WINDOW_KEYS.filter((k) => byKey.has(k)).map((k) => byKey.get(k)!);
}

// ---------------------------------------------------------------------------------------------------------------
// classification
// ---------------------------------------------------------------------------------------------------------------

/** TF 4.2: rejected + extra usage serving requests. Uses `isUsingOverage` when present, else derives it from `overageStatus`. */
function usingOverage(i: Record<string, any>): boolean {
  if (typeof i.isUsingOverage === 'boolean') return i.isUsingOverage;
  return i.overageStatus === 'allowed' || i.overageStatus === 'allowed_warning';
}

/** Block kind + scope from a structured `rateLimitType` (rate_limit_event or JSONL quotaLimits). `overage`/credits -> billing. */
function kindAndScope(i: Record<string, any>): { kind: WindowKey | 'unknown'; scope: LimitBlock['scope'] } {
  const kind: WindowKey | 'unknown' = isFixedKey(i.rateLimitType) ? i.rateLimitType : 'unknown';
  if (i.rateLimitType === 'overage' || i.errorCode === 'credits_required') return { kind, scope: 'billing' };
  return { kind, scope: limitScopeForKind(kind) };
}

function structuredBlock(accountId: string, i: Record<string, any>, now: number, windows: UsageWindow[], message?: string): LimitBlock {
  const { kind, scope } = kindAndScope(i);
  const resetsAt = secondsToMs(i.resetsAt)
    ?? (i.rateLimitType === 'overage' ? secondsToMs(i.overageResetsAt) : null)
    ?? windows.find((w) => w.key === kind)?.resetsAt
    ?? null;
  return { accountId, kind, scope, resetsAt, ...(message ? { message } : {}), observedAt: now };
}

/**
 * TF 4.5 `on rate_limit_event`:
 * - `windows` = windowsFromRateLimitInfo(info)
 * - `rejected` and not using overage -> `block` (kind = rateLimitType ?? unknown; scope account/model/billing; resetsAt epoch ms)
 * - `rejected` while extra usage serves requests -> `billingViaOverage: true`, no block (not a stop)
 * - `allowed_warning`, or `rateLimitGraceActive` -> `warning`
 */
export function classifyRateLimitEvent(accountId: string, info: any, now: number): { windows: UsageWindow[]; block?: LimitBlock; warning?: LimitWarning; billingViaOverage?: boolean } {
  const windows = windowsFromRateLimitInfo(info);
  const i = rateLimitInfoOf(info);
  if (!i) return { windows };
  if (i.status === 'rejected') {
    if (usingOverage(i)) return { windows, billingViaOverage: true };
    return { windows, block: structuredBlock(accountId, i, now, windows) };
  }
  if (i.status === 'allowed_warning' || i.rateLimitGraceActive === true) {
    const kind: WindowKey | 'unknown' = isFixedKey(i.rateLimitType) ? i.rateLimitType : 'unknown';
    const w = windows.find((x) => x.key === kind);
    const warning: LimitWarning = {
      accountId, kind,
      usedPct: fractionToPct(i.utilization) ?? w?.usedPct ?? null,
      resetsAt: secondsToMs(i.resetsAt) ?? w?.resetsAt ?? null,
      observedAt: now,
    };
    return { windows, warning };
  }
  return { windows };
}

/** TF 4.2 false positives ("… (not your usage limit)", "Request rejected (429)", "Usage credits required for 1M context"). */
const isApiErrorText = (text: string) => text.trimStart().startsWith('API Error:');

/** True when `text` is a usage-limit message (TF 4.2): starts with a USAGE_LIMIT_ERROR_PREFIXES entry and is not an `API Error:`. */
export function isUsageLimitText(text: unknown): text is string {
  if (typeof text !== 'string') return false;
  const t = text.trimStart();
  if (isApiErrorText(t)) return false;
  return USAGE_LIMIT_ERROR_PREFIXES.some((p) => t.startsWith(p));
}

/**
 * Label map `o$` (TF 4.2), matched case-insensitively; the earliest mention wins. "Fable 5 requires usage credits" (the SDK prefix;
 * the CLI builds `${model} requires usage credits.`) names the Fable window too, so the block stays limited to Fable sessions.
 */
const TEXT_KINDS: [RegExp, WindowKey][] = [
  [/(?:5-hour|session) limit/i, 'five_hour'],   // "5-hour limit" since 2.1.312; older CLIs and transcripts say "session limit" (TF 4.2)
  [/weekly limit/i, 'seven_day'],
  [/opus limit/i, 'seven_day_opus'],
  [/sonnet limit/i, 'seven_day_sonnet'],
  [/fable limit/i, 'seven_day_overage_included'],
  [/^fable(?: [\d.]+)? requires usage credits/i, 'seven_day_overage_included'],
];

/** Window kind named in a limit text ("5-hour limit" -> five_hour …), else `unknown`. Texts are unreliable (TF 4.2): a hint only. */
export function limitKindFromText(text: string): WindowKey | 'unknown' {
  let best: { at: number; kind: WindowKey } | undefined;
  for (const [re, kind] of TEXT_KINDS) {
    const at = text.search(re);
    if (at >= 0 && (!best || at < best.at)) best = { at, kind };
  }
  return best?.kind ?? 'unknown';
}

/** Prefixes other than the generic "You've hit/reached your" are credit, spend or seat policy denials (TF 4.5 billing/policy). */
const GENERIC_PREFIXES = ["You've hit your", "You've reached your"];
const BILLING_TEXT_RE = /usage credit|credit limit|extra usage|spend limit|out of usage/i;

function textBlock(accountId: string, text: string, now: number): LimitBlock {
  const t = text.trim();
  const kind = limitKindFromText(t);
  let scope: LimitBlock['scope'];
  if (!GENERIC_PREFIXES.some((p) => t.startsWith(p))) scope = 'billing';
  else if (kind !== 'unknown') scope = limitScopeForKind(kind);
  else scope = BILLING_TEXT_RE.test(t) ? 'billing' : 'account';
  return { accountId, kind, scope, resetsAt: null, message: t, observedAt: now };
}

/**
 * TF 4.5 `on result`, for a `result` frame with `is_error: true` (anything else -> `{}`):
 * - text starts with `API Error:` -> never a block, even after a rejected event (TF 4.2 false positives): 429 `transient`, else `{}`
 * - a usage-limit 429 (or a usage-limit text) after a rejected `rate_limit_event` this turn -> `lastEventBlock` (its kind/reset;
 *   a usage-limit result text fills `message` when the block has none)
 * - text starts with a USAGE_LIMIT_ERROR_PREFIXES entry -> block, kind parsed from the text, resetsAt null
 *   (the caller should run get_usage on the account right away)
 * - any other 429 -> `transient: true` (server throttling, overload, …: do not switch)
 * - other errors -> `{}`
 */
export function classifyResultFrame(accountId: string, frame: any, now: number, lastEventBlock?: LimitBlock): { block?: LimitBlock; transient?: boolean } {
  if (!isObject(frame) || frame.is_error !== true) return {};
  const is429 = Number(frame.api_error_status) === 429;
  const text = typeof frame.result === 'string' ? frame.result : '';
  if (isApiErrorText(text)) return is429 ? { transient: true } : {};
  const limitText = isUsageLimitText(text);
  if (lastEventBlock && (is429 || limitText)) {
    const message = text.trim();
    return { block: lastEventBlock.message !== undefined || !limitText ? lastEventBlock : { ...lastEventBlock, message } };
  }
  if (limitText) return { block: textBlock(accountId, text, now) };
  if (is429) return { transient: true };
  return {};
}

/** Text of an assistant message: a string `content`, or its text blocks joined. */
function messageText(message: unknown): string {
  if (!isObject(message)) return '';
  const c = message.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.filter((b) => isObject(b) && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

/**
 * TF 4.5 `on jsonl assistant record` (also accepts a stream `assistant` frame carrying `error`, which has no camelCase `isApiErrorMessage` —
 * the wire's snake_case `is_api_error_message` is not read: `error` is what decides).
 * Only API error messages count; dedupe by uuid is the caller's job.
 * - text starts with "API Error:" -> `{}`, whatever `quotaLimits` says (TF 4.2 false positives, e.g. 1M-context credits)
 * - `quotaLimits.status == rejected` and not using overage -> block(rateLimitType, resetsAt epoch s -> ms); using overage -> `{}`
 * - text starts with "You've reached your Fable" (that variant has no quotaLimits) -> block seven_day_overage_included (model)
 * - text starts with a USAGE_LIMIT_ERROR_PREFIXES entry -> block(kind parsed from text, resetsAt null)
 */
export function classifyTranscriptRecord(accountId: string, record: any, now: number): { block?: LimitBlock } {
  if (!isObject(record)) return {};
  if (record.type !== undefined && record.type !== 'assistant') return {};
  const apiError = record.isApiErrorMessage === true
    || (record.isApiErrorMessage === undefined && typeof record.error === 'string' && record.error !== '');
  if (!apiError) return {};
  const text = messageText(record.message).trim();
  if (isApiErrorText(text)) return {};
  const q = record.quotaLimits;
  if (isObject(q) && q.status === 'rejected') {
    if (usingOverage(q)) return {};
    return { block: structuredBlock(accountId, q, now, [], text || undefined) };
  }
  if (text.startsWith("You've reached your Fable")) {
    return { block: { accountId, kind: 'seven_day_overage_included', scope: 'model', resetsAt: null, message: text, observedAt: now } };
  }
  if (isUsageLimitText(text)) return { block: textBlock(accountId, text, now) };
  return {};
}
