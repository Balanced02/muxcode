// Small pure account helpers shared by main and renderer (docs/ARCHITECTURE.md §2, DESIGN.md §2). Pure TS.

import type {
  Account, AccountAvailability, AccountAvailabilityInfo, AccountUsageState, LimitBlock, SignInLoss, UsageWindow, WindowKey,
} from './models';
import { PROVIDER_COMPANY, providerOf, type ProviderTagged } from './providers';
import { parseIsoToMs } from './usage/classify';
import { formatResetTime, type UsageFormatOptions } from './usage/format';

export type { AccountAvailability, AccountAvailabilityInfo };

/**
 * Alias style (DESIGN §2, B GFAXV): lowercase letters, digits and '-', 1–32 chars, starting with a letter or digit.
 * The default profile is `claude`, a shell alias keeps its name (`claude-work`), others are `claude-<slug>`.
 */
export const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Account colours in assignment order (DESIGN §2): primary (CL), purple (CW), success (CC), blue (CO), then amber, pink. */
export const ACCOUNT_COLORS: readonly string[] = ['#D97757', '#8C7AE6', '#4E9F72', '#5B8DEF', '#C99A45', '#D66BA0'];

/** Usage at or above this percentage (any window) counts as near the limit. Matches the AppSettings.warnThresholdPct default. */
export const NEAR_LIMIT_PCT = 85;

/**
 * 2-letter uppercase badge text for an alias (DESIGN §2): first letters of the first two words, or the first two letters
 * of a single word (a one-character alias gives one letter: `x` → X). Words are split on '-', '_', '.', '/' and whitespace;
 * `?` when no word is left. `claude` → CL, `claude-work` → CW, `claude-ops` → CO, `my-team-acct` → MT.
 */
export function accountMonogram(alias: string): string {
  const words = alias.normalize('NFC').trim().split(/[-_.\/\s]+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = Array.from(words[0]!);
  const letters = words.length >= 2 ? [first[0]!, Array.from(words[1]!)[0]!] : first.slice(0, 2);
  // Upper-case letter by letter and keep one code point each, so expansions like 'ß' -> 'SS' never exceed two letters.
  return letters.map((ch) => Array.from(ch.toLocaleUpperCase('en-US'))[0]!).join('');
}

const DISCONNECTED_STATUSES: ReadonlySet<Account['status']> = new Set(['needs_signin', 'error']);

/** Windows whose exhaustion blocks the whole account (TF 4.5). Every other window only blocks a model. */
function isAccountWindow(key: WindowKey | 'unknown'): boolean {
  return key === 'five_hour' || key === 'seven_day';
}

function windowShortLabel(w: UsageWindow): string {
  if (w.key === 'five_hour') return '5h';
  if (w.key === 'seven_day') return 'wk';
  if (w.key.startsWith('model:')) return w.key.slice('model:'.length);
  return w.label;
}

/** Name of the model a model-scoped window/block limits ("Opus", "Sonnet", a model display name, else the window label). */
function modelScopeLabel(key: WindowKey | 'unknown', windows: UsageWindow[]): string {
  if (key === 'seven_day_opus') return 'Opus';
  if (key === 'seven_day_sonnet') return 'Sonnet';
  if (key.startsWith('model:')) return key.slice('model:'.length);
  return windows.find((w) => w.key === key)?.label ?? 'Model';
}

/**
 * `shared/usage/format` formatResetTime: "3:45 PM" when the reset falls on today's local date, "Thu 9:00 PM" within the next 6 days,
 * else "Sep 23 9:00 PM" (a bare time that already passed today, or a weekday a week away, would mislead).
 */
const resetsSuffix = (resetsAt: number | null, now: number) => {
  const text = resetsAt === null ? '' : formatResetTime(resetsAt, now);
  return text ? ` · resets ${text}` : '';
};

/**
 * Whether a block stops the whole account. A block applies by its kind (as in rankAccounts, TF 4.5): five_hour / seven_day /
 * unknown block every model; a model window kind (Opus, Sonnet, the Fable credits window, `model:*`) only that model, even when its
 * scope is `billing` ("Fable 5 requires usage credits").
 */
function blocksWholeAccount(block: LimitBlock): boolean {
  if (block.scope === 'model') return false;
  return block.kind === 'unknown' || isAccountWindow(block.kind);
}

/**
 * Personal <-> organization, or a different organizationUuid (§0 rule 7). What cannot be shown to be the same organization counts
 * as crossing: an unknown source account, kind 'unknown' on either side, or a missing organizationUuid on either side. A change of
 * provider (Claude ↔ Grok, §2e) always crosses: the two accounts are at different companies (grok design §8).
 * One rule for SessionManager (previewSwitch / continueOn), TerminalManager.switchAccount and the renderer.
 */
export function crossesOrgBoundary(from: Account | undefined, to: Account): boolean {
  if (!from || from.kind === 'unknown' || to.kind === 'unknown') return true;
  if (providerOf(from) !== providerOf(to)) return true;
  const a = from.identity?.organizationUuid;
  const b = to.identity?.organizationUuid;
  return from.kind !== to.kind || !a || !b || a !== b;
}

/**
 * The one label for the organisation side of an account, used by SessionManager's cross-org warning and the handoff screen's
 * organisation notice: the organisation name (else "<alias>'s organisation"), "<alias> (personal account)", or "<alias> (organisation unknown)".
 * The company comes first wherever it changes (grok design §8, R6): a Grok account is "xAI (<team>)", else "xAI"; a Claude account a
 * session on `from`, a Grok account, moves to is "Anthropic (<organisation>)", "Anthropic (<alias>, personal account)".
 */
export function orgLabel(a: Pick<Account, 'kind' | 'alias' | 'identity' | 'provider'>, from?: ProviderTagged | null): string {
  if (providerOf(a) === 'grok') {
    const team = a.identity?.organizationName;
    return team ? `${PROVIDER_COMPANY.grok} (${team})` : PROVIDER_COMPANY.grok;
  }
  if (providerOf(a) === 'copilot') {
    const org = a.identity?.organizationName;
    return org ? `${PROVIDER_COMPANY.copilot} (${org})` : PROVIDER_COMPANY.copilot;
  }
  if (providerOf(a) === 'codex') {
    const org = a.identity?.organizationName;
    return org ? `${PROVIDER_COMPANY.codex} (${org})` : PROVIDER_COMPANY.codex;
  }
  if (from && providerOf(from) !== 'claude') {
    const org = a.kind === 'organization' ? a.identity?.organizationName ?? `${a.alias}'s organisation`
      : `${a.alias}, ${a.kind === 'personal' ? 'personal account' : 'organisation unknown'}`;
    return `${PROVIDER_COMPANY.claude} (${org})`;
  }
  if (a.kind === 'organization') return a.identity?.organizationName ?? `${a.alias}'s organisation`;
  if (a.kind === 'personal') return `${a.alias} (personal account)`;
  return `${a.alias} (organisation unknown)`;
}

/**
 * What an `authentication_failed` turn's text says happened to the sign-in (TF 1.6). CLI 2.1.287+ words two cases apart: a revoked
 * token ("Failed to authenticate: OAuth token revoked. …", "OAuth token revoked · Please run /login" in a terminal) and a session it
 * could not refresh ("Failed to authenticate: OAuth session expired and could not be refreshed", "Login expired · Please run /login").
 * 2.1.318 adds a login whose refresh chain ended (about 30 days in), also `expired`: "Failed to authenticate: this login reached its time
 * limit and cannot be renewed. …" for an SDK host such as MuxCode, "… reached its time limit · Sign in again to continue" for other hosts,
 * "Login reached its time limit · Please run /login" in a terminal. Anything else — a plain 401's "Failed to authenticate. API Error:
 * 401 …", no usable credential's "Not logged in · Please run /login", an older CLI's "OAuth token has expired or been revoked" — is a
 * plain failure. The text never decides THAT a sign-in failed: only `error: 'authentication_failed'` does.
 */
export function signInLossFromText(text: unknown): SignInLoss {
  if (typeof text !== 'string') return 'failed';
  if (/\bOAuth token revoked\b/i.test(text)) return 'revoked';
  if (/\bOAuth session expired\b|\bLogin expired\b|\blogin reached its time limit\b/i.test(text)) return 'expired';
  return 'failed';
}

/**
 * An `authentication_failed` turn's text as the chat shows it (TF 1.6), and as a handoff summary's failed regenerate says it (§5.16).
 * 2.1.318's time-limit text for an SDK host ends with advice that cannot work here: `claude auth login` in a terminal signs in whichever
 * profile that shell names, and a `claude setup-token` token in CLAUDE_CODE_OAUTH_TOKEN never reaches a session (buildChildEnv drops
 * every CLAUDE* variable, §0 rule 3, TF 1.5). That sentence goes, and the session's notice ("Reconnect it in Accounts") is the way on.
 * Every other text stays as the CLI wrote it.
 */
export function authFailureNoteText(text: string): string {
  const at = text.search(/\s*\bRun `claude auth login`/);
  if (at <= 0 || !/setup-token|CLAUDE_CODE_OAUTH_TOKEN/.test(text.slice(at))) return text;
  return text.slice(0, at).trimEnd();
}

const SIGN_IN_LOSS_LINES: Record<SignInLoss, string> = {
  revoked: 'Sign-in was revoked',
  expired: 'Sign-in expired',
  failed: 'Sign-in failed',
};

/**
 * The one-line reason a lost sign-in gives under "Disconnected" (DESIGN §6.7): "Sign-in was revoked", "Sign-in expired", "Sign-in
 * failed" (also for a reason this build does not know). Undefined unless the account reads `needs_signin` because of `signInLost`.
 */
export function signInLossLine(a: Pick<Account, 'status' | 'signInLost'> | undefined): string | undefined {
  const reason = a?.status === 'needs_signin' ? a.signInLost?.reason : undefined;
  if (reason === undefined) return undefined;
  return SIGN_IN_LOSS_LINES[reason] ?? SIGN_IN_LOSS_LINES.failed;
}

/** An account's state label with a lost sign-in's reason after it: "Disconnected · Sign-in was revoked"; the label alone otherwise. */
export function withSignInLoss(a: Pick<Account, 'status' | 'signInLost'>, label: string): string {
  const lost = signInLossLine(a);
  return lost ? `${label} · ${lost}` : label;
}

/**
 * Why an account cannot run sessions, as main's errors and skip reasons say it: "claude-work needs to be connected again", and, for a
 * lost sign-in, which: "claude-work needs to be connected again: its sign-in was revoked".
 */
export function notConnectedText(a: Pick<Account, 'alias' | 'status' | 'signInLost'>): string {
  const lost = signInLossLine(a);
  return `${a.alias} needs to be connected again${lost ? `: its ${lost.toLowerCase()}` : ''}`;
}

// ---- the sign-in's end (Account.signInEndsAt, CLI 2.1.318+, TF 1.6) ----

const DAY_MS = 86_400_000;
/** How much sooner than the CLI's date a claude.ai sign-in can end (TF 1.6): the date is the server's, or a 30-day estimate. */
export const SIGN_IN_END_EARLY_MS = 3 * DAY_MS;
/** From this long before the CLI's date the end is a warning (DESIGN §6.7), as the CLI's own `-p` text warning starts (TF 1.6). */
export const SIGN_IN_END_WARN_MS = 10 * DAY_MS;
/** A sign-in that ends within this, or has ended, puts its account after the others for a limit move (§5.7). Never a refusal. */
export const SIGN_IN_END_SOON_MS = DAY_MS;

/**
 * A sign-in's end as the CLI writes it (TF 1.6): `auth status`'s `loginExpiresAt` and a result's `credential_expires_at`, an ISO instant,
 * as epoch ms. Undefined for anything else (null, absent, not an instant): no date is known, which never clears a stored one (§5.6).
 */
export function signInEndFromCli(v: unknown): number | undefined {
  return (typeof v === 'string' ? parseIsoToMs(v) : null) ?? undefined;
}

/** The CLI's date for the account's sign-in has passed, or is less than SIGN_IN_END_SOON_MS away (§5.7: ranked last, still eligible). */
export function signInEndsSoon(a: Pick<Account, 'signInEndsAt'>, now: number): boolean {
  const at = a.signInEndsAt;
  return typeof at === 'number' && Number.isFinite(at) && at - now <= SIGN_IN_END_SOON_MS;
}

export interface SignInEndInfo {
  /** "Sign-in ends Dec 6–9", "Sign-in ends by Dec 9", "Sign-in probably ended". */
  label: string;
  /** The CLI's own instant and what to do, for a tooltip. */
  detail: string;
  /** `warning` (amber) from SIGN_IN_END_WARN_MS before the CLI's date on. */
  tone: 'neutral' | 'warning';
}

/** An instant's local calendar day as text parts (en-US by default; an unknown locale or zone falls back, never throws in a render). */
function calendarDay(at: number, o: UsageFormatOptions): { month: string; day: string; year: string } {
  const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat(o.locale ?? 'en-US', { ...opts, timeZone: o.timeZone });
  } catch {
    f = new Intl.DateTimeFormat('en-US', opts);
  }
  const parts = f.formatToParts(at);
  const part = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
  return { month: part('month'), day: part('day'), year: part('year') };
}

/** "Dec 9", with the year when it is not `now`'s ("Jan 2, 2028"). */
function dayText(at: number, now: number, o: UsageFormatOptions): string {
  const d = calendarDay(at, o);
  return `${d.month} ${d.day}${d.year !== calendarDay(now, o).year ? `, ${d.year}` : ''}`;
}

/** "Dec 6–9", "Nov 29–Dec 2", "Dec 30–Jan 2, 2028": the end's year when it is not `now`'s, the start's too when it differs from both. */
function dayRange(from: number, to: number, now: number, o: UsageFormatOptions): string {
  const a = calendarDay(from, o), b = calendarDay(to, o), year = calendarDay(now, o).year;
  const end = a.month === b.month && a.year === b.year ? b.day : `${b.month} ${b.day}`;
  return `${a.month} ${a.day}${a.year !== b.year && a.year !== year ? `, ${a.year}` : ''}–${end}${b.year !== year ? `, ${b.year}` : ''}`;
}

/**
 * What the Accounts row and the switcher say about a known sign-in end (DESIGN §6.2, §6.7). The real end lies in the 3 days before the
 * CLI's date (SIGN_IN_END_EARLY_MS), so: "Sign-in ends Dec 6–9"; inside those days "Sign-in ends by Dec 9"; past the date "Sign-in
 * probably ended" (the CLI does not ask the server, so a past date is likely, not certain, TF 1.6). Tone `warning` from 10 days before the
 * date. Undefined with no date, while the account is disconnected (its own line says why), or while an API key or token overrides the
 * subscription (the claude.ai sign-in is not what runs).
 */
export function signInEndInfo(
  a: Pick<Account, 'signInEndsAt' | 'status'>, now: number = Date.now(), o: UsageFormatOptions = {},
): SignInEndInfo | undefined {
  const at = a.signInEndsAt;
  if (typeof at !== 'number' || !Number.isFinite(at) || !Number.isFinite(now)) return undefined;
  if (DISCONNECTED_STATUSES.has(a.status) || a.status === 'subscription_overridden') return undefined;
  const tone = at - now <= SIGN_IN_END_WARN_MS ? 'warning' : 'neutral';
  const by = formatResetTime(at, now, o);
  if (at <= now) {
    return { label: 'Sign-in probably ended', detail: `Claude Code dated this sign-in to end by ${by}. Reconnect to sign in again.`, tone };
  }
  if (at - SIGN_IN_END_EARLY_MS <= now) {
    return {
      label: `Sign-in ends by ${dayText(at, now, o)}`,
      detail: `Claude Code dates this sign-in to end by ${by}, and it can end any time before then. Reconnect to sign in again.`,
      tone,
    };
  }
  return {
    label: `Sign-in ends ${dayRange(at - SIGN_IN_END_EARLY_MS, at, now, o)}`,
    detail: `Claude Code dates this sign-in to end by ${by}; it can end up to 3 days sooner. Reconnect before then to sign in again.`,
    tone,
  };
}

/**
 * UI status for an account (DESIGN §6.2, §6.7). Precedence, first match wins:
 * 1. `disconnected` — status needs_signin / error. Label "Disconnected".
 * 2. `limited` — an unexpired account or billing block (resetsAt null or in the future; scope ≠ 'model') whose kind is five_hour /
 *    seven_day / unknown, or a five_hour / seven_day window at ≥100 % that has not reset. Label "Limited · resets 3:45 PM" (or
 *    "Limited" when the reset time is unknown).
 * 3. `current` — `a.id === currentAccountId`. Label "Current".
 * 4. `overridden` — status subscription_overridden (an API key or helper wins over the subscription). Label "API key override".
 * 5. `near_limit` — a model-scoped limit (an unexpired block of a model window kind, billing included, or a model window at ≥100 %; TF 4.5: the account still
 *    runs other models) labelled "Opus limited · resets Thu 9:00 PM"; else any window that has not reset at ≥ NEAR_LIMIT_PCT
 *    (label "Near limit · 5h 92%"); else an unexpired usage warning.
 * 6. `available` — label "Available" when a session context is given (`currentAccountId` defined), else "Connected".
 */
export function accountAvailability(
  a: Account, u: AccountUsageState | undefined, currentAccountId?: string, now: number = Date.now(),
): AccountAvailabilityInfo {
  if (DISCONNECTED_STATUSES.has(a.status)) return { kind: 'disconnected', label: 'Disconnected' };

  const unexpired = (resetsAt: number | null) => resetsAt === null || resetsAt > now;
  const windows = u?.snapshot?.windows ?? [];
  const block = u?.block && unexpired(u.block.resetsAt) ? u.block : undefined;
  if (block && blocksWholeAccount(block)) {
    return { kind: 'limited', label: `Limited${resetsSuffix(block.resetsAt, now)}`, resetsAt: block.resetsAt };
  }
  const exhausted = windows.filter((w) => w.usedPct !== null && w.usedPct >= 100 && unexpired(w.resetsAt));
  const accountExhausted = exhausted.find((w) => isAccountWindow(w.key));
  if (accountExhausted) {
    return { kind: 'limited', label: `Limited${resetsSuffix(accountExhausted.resetsAt, now)}`, resetsAt: accountExhausted.resetsAt };
  }

  if (currentAccountId !== undefined && a.id === currentAccountId) return { kind: 'current', label: 'Current' };
  if (a.status === 'subscription_overridden') return { kind: 'overridden', label: 'API key override' };

  const modelLimit = block ? { key: block.kind, resetsAt: block.resetsAt } : exhausted[0];
  if (modelLimit) {
    return { kind: 'near_limit', label: `${modelScopeLabel(modelLimit.key, windows)} limited${resetsSuffix(modelLimit.resetsAt, now)}`, resetsAt: modelLimit.resetsAt };
  }

  let top: UsageWindow | undefined;
  for (const w of windows) {
    if (w.usedPct === null || !unexpired(w.resetsAt)) continue;   // unknown, or the window already reset
    if (!top || w.usedPct > (top.usedPct ?? -1)) top = w;
  }
  if (top && top.usedPct !== null && top.usedPct >= NEAR_LIMIT_PCT) {
    return { kind: 'near_limit', label: `Near limit · ${windowShortLabel(top)} ${Math.round(top.usedPct)}%`, resetsAt: top.resetsAt };
  }
  const warning = u?.warning;
  if (warning && unexpired(warning.resetsAt)) {
    const pct = warning.usedPct === null ? '' : ` ${Math.round(warning.usedPct)}%`;
    return { kind: 'near_limit', label: `Near limit${pct ? ` ·${pct}` : ''}`, resetsAt: warning.resetsAt };
  }

  return { kind: 'available', label: currentAccountId !== undefined ? 'Available' : 'Connected' };
}
