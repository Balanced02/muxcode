// Per-account usage state, polling policy (TF 4.7), rate-limit ingest (docs/ARCHITECTURE.md §5.7).
//
// Sources: `get_usage` probes (source 'probe'), `cachedUsageUtilization` read at start (via `readCached`), and `rate_limit_event`s from
// live sessions (source 'live'). Blocks come from events and from SessionManager/TerminalManager (`ingestBlock`).
// Polling (TF 4.7): idle accounts every `idlePollMinutes` (+ jitter), never less than 3 min apart per account; active accounts are not
// polled; boosted candidates every 3 min for 30 min; failures back off exponentially up to 30 min; re-poll at `resetsAt + 60 s`.
// A fresh, trusted reading (a probe, or a live session's own windows) that shows a blocked Claude account's window below 100 % lifts its
// account or model block early: the owner spent a usage-limit reset (TF 4.5, liftBlocksByReading). A blocked account is probed on the
// idle interval even while a session holds it (a limited session gets no live events), so an early reset shows without a refresh.
// A Grok account (§2e) is probed by `probe` too (services dispatches to grok/probe.ts: weekly credits as the `seven_day` window, D9) when
// `grokProbes()` says Grok is on (a grok was found to run), but sparingly: every grok start rotates the home's sign-in file
// (TF 10.3), so its idle poll is at least GROK_MIN_POLL_MS (D14), it is never cache-read or boosted, and a probe is put off while
// `homeBusy` says something holds the home (a sign-in, an engine starting). A live session's credits come in through ingestLiveWindows.
// Every timer goes through the injected `setTimer`, every clock read through `now`.

import { EventEmitter } from 'node:events';
import type {
  Account, AccountUsageState, AppSettings, LimitBlock, LimitWarning, UsageSnapshot, UsageSource, UsageWindow, WindowKey,
} from '@shared/models';
import type { GetUsageResponse } from '@shared/protocol';
import { NEAR_LIMIT_PCT } from '@shared/accounts';
import {
  classifyRateLimitEvent, effectiveUsedPct, limitScopeForKind, WINDOW_KEYS, windowLabel, windowsFromGetUsage, windowsFromUsageBody,
} from '@shared/usage/classify';
import { providerOf } from '@shared/providers';
import { GROK_MIN_POLL_MS } from '@shared/usage/grokUsage';
import { blockAppliesToModel } from '@shared/usage/rank';
import type { ProbeResult } from '../claude/probe';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Automatic probes of one account start at least this far apart (TF 4.7). */
export const MIN_PROBE_SPACING_MS = 3 * MINUTE;
/** `settings.idlePollMinutes` when it is missing or invalid. */
export const DEFAULT_IDLE_POLL_MINUTES = 10;
/** Idle polls are delayed by up to this fraction of the interval (re-rolled after every probe; never applied to boost or backoff). */
export const IDLE_JITTER_FRACTION = 0.1;
/** Boosted candidates (near-limit active account, TF 4.7) are polled this often ... */
export const BOOST_INTERVAL_MS = 3 * MINUTE;
/** ... until this long after the last `boostCandidates` call that named them. */
export const BOOST_DURATION_MS = 30 * MINUTE;
/** Backoff after failed probes doubles the interval up to this (TF 4.7). */
export const MAX_BACKOFF_MS = 30 * MINUTE;
/** `refresh()` does not start a new probe of an account whose last probe started less than this ago. */
export const MANUAL_REFRESH_SPACING_MS = 30_000;
/** A block (or an exhausted window) is re-polled this long after its reset (TF 4.5, 4.7). */
export const RESET_PROBE_DELAY_MS = 60_000;
/**
 * A block a reading lifted that the server sets again (a live rejection, a limit text) within this long was lifted wrongly (seeded data,
 * TF 4.3): readings no longer lift that kind until its block ends otherwise (its reset, or a live `allowed` event).
 */
export const READING_LIFT_GUARD_MS = 30 * MINUTE;
/**
 * How much older than the probe that returned it a reading may be (TF 4.3). The CLI answers get_usage from its saved copy of the usage
 * endpoint's last reply while that copy is under 60 s old, without asking the endpoint, and any process of the profile may have written it.
 * The copy is stamped when the CLI writes it, after the reply, so the request (5 s at most) and the wait for the config file's lock (about
 * 20 s at most, read in the 2.1.322 binary) come on top of the 60 s.
 */
export const USAGE_SNAPSHOT_MAX_AGE_MS = 90_000;
/** 'changed' is emitted at most this often; the final state is never dropped. */
export const EMIT_THROTTLE_MS = 250;
/** Identical probe results in a row, with a reset already in the past, before the data counts as possibly stale (TF 4.7). */
export const STALE_IDENTICAL_PROBES = 5;
/** A probe that has not settled after this counts as failed (probeAccount has its own 20 s timeout; this guards injected probes). */
export const PROBE_WATCHDOG_MS = 60_000;
/** First automatic probe after start(): START_DELAY_MS + index × START_STAGGER_MS (accounts added later: START_DELAY_MS). */
export const START_DELAY_MS = 2_000;
export const START_STAGGER_MS = 1_000;
/**
 * No wake-up timer is armed further ahead than this; a wake-up before its deadline only re-reads the clock. Timers do not run while
 * the Mac sleeps (nor follow wall-clock changes), so deadlines are wall-clock instants re-checked at least this often.
 */
export const MAX_WAKE_DELAY_MS = 5 * 60_000;
/** TF 4.7 trigger for `boostCandidates`: the active account's five_hour / seven_day window at or above these. */
export const BOOST_FIVE_HOUR_PCT = 80;
export const BOOST_SEVEN_DAY_PCT = 90;
/** A Grok account's idle poll, at the least (grok design D14: every grok start rewrites the home's auth.json, TF 10.3); in @shared, beside
 *  the staleness rank.ts reads from it. */
export { GROK_MIN_POLL_MS };
/** `UsageSnapshot.error` while the data is suspected stale. */
export const STALE_USAGE_ERROR = 'usage data may be stale: unchanged across several checks with reset times in the past';

const MAX_TIMER_MS = 2 ** 31 - 1;
const MAX_BACKOFF_LEVEL = 16;

const DISCONNECTED_STATUSES: ReadonlySet<Account['status']> = new Set(['needs_signin', 'error']);
/** Block kinds that stop every model (TF 4.5); an event whose requests were served clears them. */
const ALL_MODEL_KINDS: readonly string[] = ['five_hour', 'seven_day', 'unknown'];
const SOURCES: readonly UsageSource[] = ['live', 'probe', 'cache', 'transcript'];
const SCOPES: readonly LimitBlock['scope'][] = ['account', 'model', 'billing'];

type TimerHandle = unknown;
type SetTimer = (callback: () => void, ms: number) => TimerHandle;

interface Flight {
  startedAt: number;
  promise: Promise<void>;
  done: boolean;
  finish: (result: ProbeResult | undefined, error: string | undefined) => void;
  watchdog?: TimerHandle;
}

interface Entry {
  id: string;
  account: Account;
  snapshot?: UsageSnapshot;
  blocks: Map<string, LimitBlock>;           // by kind; kept past resetsAt until the post-reset probe started (hidden from getAll)
  eventWarning?: LimitWarning;               // allowed_warning / grace from a live event
  lastProbeError?: string;
  nextProbeAt?: number;
  active: boolean;
  boostedUntil?: number;
  backoffLevel: number;
  jitterFrac: number;                        // [0, 1)
  notBefore: number;                         // no automatic probe before this (start stagger)
  busyRetryAt?: number;                      // a Grok probe came due while its home was held: none before this (3 min on)
  lastProbeStartedAt?: number;
  lastProbeEndedAt?: number;
  infoProbeWantedAt?: number;                // a block without a reset time arrived: probe from then on until one succeeds (TF 4.5)
  /** Block kinds a reading lifted, and when (pruned after READING_LIFT_GUARD_MS). */
  readingLifts: Map<string, number>;
  /** Block kinds a reading lifted and the server set again within READING_LIFT_GUARD_MS: no reading lifts them while that block stands. */
  readingDistrusted: Set<string>;
  fingerprint?: string;
  identicalCount: number;
  identicalSince?: number;
  /**
   * The windows of the last successful probe, and since when a probe has read them unchanged (the earliest such probe's start). Only
   * applyProbe sets these: live data never resets them, so a reading equal to one made before a block arrived still dates from then
   * (liftBlocksByReading's `readAt`) and does not lift that block.
   */
  probeFp?: string;
  probeFpSince?: number;
  /** The window keys the last successful probe reported (liftableBlock: a model block whose window no probe shows is not polled for). */
  probeWindowKeys?: Set<string>;
  cacheRequested: boolean;
  /**
   * Added while running (onboarding import, a new sign-in): its first probe runs at `notBefore` even when a fresh cache arrived, because
   * only a probe fills Account.models and identity (§5.7 "New accounts load their cache and probe after 2 s"). Moot once a probe started.
   */
  addedAtRuntime: boolean;
  flight?: Flight;
  timer?: { token: object; handle: TimerHandle; target: number };   // target: the wall-clock deadline (the timer may fire earlier)
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isGrok = (e: Entry): boolean => providerOf(e.account) === 'grok';
/** Grok and Codex: a probe starts the CLI in the home, so both keep Grok's floor, no cache and no boost (D14, TF 13.2). */
const isSparse = (e: Entry): boolean => providerOf(e.account) === 'grok' || providerOf(e.account) === 'codex';
const finiteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function clearHandle(handle: TimerHandle): void {
  // Only a Node timer (or a fake one standing in for it) goes to clearTimeout: a custom scheduler's handle could be a number that
  // names an unrelated Node timer. Every callback is ignored through its token anyway.
  if (typeof handle !== 'object' || handle === null || typeof (handle as { hasRef?: unknown }).hasRef !== 'function') return;
  try {
    clearTimeout(handle as NodeJS.Timeout);
  } catch {
    /* ignored: the token check drops the callback */
  }
}

// ---------------------------------------------------------------------------------------------------------------
// pure helpers (exported for wiring and tests)
// ---------------------------------------------------------------------------------------------------------------

/** Snapshot of a `get_usage` response (TF 4.3): windowsFromGetUsage + `extra_usage.is_enabled` + `subscription_type` (else the fallback). */
export function snapshotFromGetUsage(accountId: string, usage: GetUsageResponse, observedAt: number,
  o?: { source?: UsageSource; subscriptionType?: string }): UsageSnapshot {
  const snapshot: UsageSnapshot = { accountId, windows: windowsFromGetUsage(usage), observedAt, source: o?.source ?? 'probe' };
  const limits = isObject(usage) && isObject(usage.rate_limits) ? usage.rate_limits : undefined;
  const extra = limits && isObject(limits.extra_usage) ? limits.extra_usage.is_enabled : undefined;
  if (typeof extra === 'boolean') snapshot.extraUsageEnabled = extra;
  const sub = isObject(usage) && typeof usage.subscription_type === 'string' && usage.subscription_type
    ? usage.subscription_type : o?.subscriptionType;
  if (sub) snapshot.subscriptionType = sub;
  return snapshot;
}

/** A probe's own snapshot (a Grok probe's weekly credits, §2e) as this account's: its windows sanitised, observed now, source 'probe'. */
function snapshotOf(accountId: string, raw: UsageSnapshot, now: number): UsageSnapshot {
  const snapshot = sanitizeSnapshot(accountId, { ...raw, observedAt: now, source: 'probe' }, now)!;
  if (raw.provider === 'grok' || raw.provider === 'codex') snapshot.provider = raw.provider;
  return snapshot;
}

/**
 * Snapshot (source 'cache') of a profile's `cachedUsageUtilization` (TF 4.3). Used only when its `accountUuid` equals the account's
 * `oauthAccount.accountUuid` (both must be known), otherwise undefined.
 */
export function snapshotFromCachedUsage(accountId: string,
  cached: { fetchedAtMs: number; accountUuid?: string; utilization: unknown } | undefined, expectedAccountUuid: string | undefined): UsageSnapshot | undefined {
  if (!isObject(cached) || !finiteNum(cached.fetchedAtMs) || !isObject(cached.utilization)) return undefined;
  if (!expectedAccountUuid || cached.accountUuid !== expectedAccountUuid) return undefined;
  const body = cached.utilization;
  const snapshot: UsageSnapshot = { accountId, windows: windowsFromUsageBody(body), observedAt: cached.fetchedAtMs, source: 'cache' };
  if (isObject(body.extra_usage) && typeof body.extra_usage.is_enabled === 'boolean') snapshot.extraUsageEnabled = body.extra_usage.is_enabled;
  return snapshot;
}

/**
 * TF 4.7 trigger for `boostCandidates` on the ACTIVE account's state: an unexpired warning (a live `allowed_warning`, or a window at
 * ≥ `warnThresholdPct`), five_hour ≥ 80 %, or seven_day ≥ 90 % (windows that have not reset).
 */
export function needsCandidateBoost(state: AccountUsageState | undefined, now: number): boolean {
  if (!state) return false;
  const w = state.warning;
  if (w && (w.resetsAt === null || !finiteNum(w.resetsAt) || w.resetsAt > now)) return true;
  for (const win of state.snapshot?.windows ?? []) {
    const used = effectiveUsedPct(win, now);
    if (used === null) continue;
    if (win.key === 'five_hour' && used >= BOOST_FIVE_HOUR_PCT) return true;
    if (win.key === 'seven_day' && used >= BOOST_SEVEN_DAY_PCT) return true;
  }
  return false;
}

function isBlockKind(k: unknown): k is WindowKey | 'unknown' {
  return typeof k === 'string' && (k === 'unknown' || (WINDOW_KEYS as readonly string[]).includes(k) || (k.startsWith('model:') && k.length > 6));
}

function sanitizeBlock(raw: unknown, now: number): LimitBlock | undefined {
  if (!isObject(raw) || typeof raw.accountId !== 'string' || !raw.accountId) return undefined;
  const kind: WindowKey | 'unknown' = isBlockKind(raw.kind) ? raw.kind : 'unknown';
  const scope = (SCOPES as readonly unknown[]).includes(raw.scope) ? raw.scope as LimitBlock['scope'] : limitScopeForKind(kind);
  const block: LimitBlock = { accountId: raw.accountId, kind, scope, resetsAt: finiteNum(raw.resetsAt) ? raw.resetsAt : null,
    observedAt: finiteNum(raw.observedAt) ? Math.min(raw.observedAt, now) : now };
  if (typeof raw.message === 'string' && raw.message) block.message = raw.message;
  return block;
}

function sanitizeSnapshot(accountId: string, raw: unknown, now: number): UsageSnapshot | undefined {
  if (!isObject(raw) || !Array.isArray(raw.windows) || !finiteNum(raw.observedAt)) return undefined;
  const windows: UsageWindow[] = [];
  for (const w of raw.windows) {
    if (!isObject(w) || !isBlockKind(w.key) || w.key === 'unknown') continue;
    const usedPct = finiteNum(w.usedPct) ? w.usedPct : null;
    const resetsAt = finiteNum(w.resetsAt) ? w.resetsAt : null;
    windows.push({ key: w.key, label: typeof w.label === 'string' && w.label ? w.label : windowLabel(w.key), usedPct, resetsAt });
  }
  const source = (SOURCES as readonly unknown[]).includes(raw.source) ? raw.source as UsageSource : 'cache';
  const snapshot: UsageSnapshot = { accountId, windows, observedAt: Math.min(raw.observedAt, now), source };
  if (typeof raw.extraUsageEnabled === 'boolean') snapshot.extraUsageEnabled = raw.extraUsageEnabled;
  if (typeof raw.subscriptionType === 'string' && raw.subscriptionType) snapshot.subscriptionType = raw.subscriptionType;
  if (typeof raw.error === 'string' && raw.error) snapshot.error = raw.error;
  return snapshot;
}

function probeFailure(r: ProbeResult | undefined): string | undefined {
  if (!isObject(r)) return 'usage probe returned nothing';
  if (r.ok !== true) return typeof r.error === 'string' && r.error ? r.error : 'usage probe failed';
  // A provider-neutral snapshot (a Grok probe's weekly credits, §2e) stands on its own.
  if (isObject(r.snapshot) && Array.isArray(r.snapshot.windows)) return undefined;
  // ok without usage: a Grok probe whose billing meter was down for a while (TF 10.12) says so in `error` (a Claude probe never does).
  if (!isObject(r.usage)) return typeof r.error === 'string' && r.error ? r.error : 'usage probe returned no usage data';
  if (!isObject(r.usage.rate_limits)) return 'usage limits are not available for this account';   // API key / Bedrock / scope (TF 4.3)
  return undefined;
}

const fingerprint = (windows: UsageWindow[]): string =>
  JSON.stringify([...windows].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((w) => [w.key, w.usedPct, w.resetsAt]));

/** Live windows replace same-key windows and keep the rest (events only carry five_hour / seven_day / seven_day_overage_included). */
function mergeLiveWindows(accountId: string, prev: UsageSnapshot | undefined, windows: UsageWindow[], now: number, provider?: 'grok' | 'codex'): UsageSnapshot {
  const byKey = new Map(windows.map((w) => [w.key, w] as const));
  const merged = (prev?.windows ?? []).map((w) => byKey.get(w.key) ?? w);
  for (const w of windows) if (!merged.some((m) => m.key === w.key)) merged.push(w);
  const snapshot: UsageSnapshot = { accountId, windows: merged, observedAt: now, source: 'live' };
  if (provider) snapshot.provider = provider;
  if (prev?.extraUsageEnabled !== undefined) snapshot.extraUsageEnabled = prev.extraUsageEnabled;
  if (prev?.subscriptionType !== undefined) snapshot.subscriptionType = prev.subscriptionType;
  return snapshot;
}

/** A block without a reset time is assumed for at most its window length (5 h / 7 d), or a day for unknown kinds and billing blocks. */
function blockExpiry(b: LimitBlock): number {
  if (b.resetsAt !== null) return b.resetsAt;
  if (b.scope === 'billing' || b.kind === 'unknown') return b.observedAt + DAY;
  return b.observedAt + (b.kind === 'five_hour' ? 5 * HOUR : 7 * DAY);
}

function warningExpiry(w: LimitWarning): number {
  if (w.resetsAt !== null) return w.resetsAt;
  return w.observedAt + (w.kind === 'five_hour' ? 5 * HOUR : DAY);
}

/** Which of two unexpired blocks describes the account better: all-model kinds first, then the later (unknown = latest) reset. */
function moreSevere(a: LimitBlock, b: LimitBlock): boolean {
  const allA = ALL_MODEL_KINDS.includes(a.kind), allB = ALL_MODEL_KINDS.includes(b.kind);
  if (allA !== allB) return allA;
  const ra = a.resetsAt ?? Infinity, rb = b.resetsAt ?? Infinity;
  if (ra !== rb) return ra > rb;
  return a.observedAt > b.observedAt;
}

// ---------------------------------------------------------------------------------------------------------------

export class UsageMonitor extends EventEmitter {    // emits 'changed' (AccountUsageState[])
  private readonly o: { accounts: () => Account[]; probe: (a: Account) => Promise<ProbeResult>;
    readCached: (a: Account) => Promise<UsageSnapshot | undefined>; settings: () => AppSettings;
    grokProbes?: () => boolean; codexProbes?: () => boolean; homeBusy?: (a: Account) => boolean };
  private readonly clock: () => number;
  private readonly setTimer: SetTimer;
  private readonly entries = new Map<string, Entry>();
  /** Probes still running for accounts that were removed; a re-added account joins its probe instead of starting a second one. */
  private readonly orphanFlights = new Map<string, Flight>();
  /** When removed accounts last started a probe: the 3 min spacing still holds if the same account id is added again. */
  private readonly removedProbeStarts = new Map<string, number>();
  private order: string[] = [];
  private running = false;
  private stopped = false;
  private dirty = false;
  private emitTimer?: { token: object; handle: TimerHandle };
  private lastEmitAt = -Infinity;
  private lastEmittedJson?: string;

  constructor(o: { accounts: () => Account[]; probe: (a: Account) => Promise<ProbeResult>; readCached: (a: Account) => Promise<UsageSnapshot | undefined>;
    settings: () => AppSettings; now?: () => number; setTimer?: typeof setTimeout;
    /** Whether Grok accounts are probed at all (services: a grok was found, `grokBinary().path`). Default: never. */
    grokProbes?: () => boolean;
    /** The same for Codex accounts: a codex was found. Default: never. */
    codexProbes?: () => boolean;
    /** True while something holds this Grok home (homeMutex: a sign-in, a session engine starting): its probe waits (D14). */
    homeBusy?: (a: Account) => boolean }) {
    super();
    this.o = o;
    this.clock = o.now ?? (() => Date.now());
    const injected = o.setTimer;
    // Looked up at call time, so fake timers installed after construction still apply.
    this.setTimer = injected ? (cb, ms) => injected(cb, ms) : (cb, ms) => setTimeout(cb, ms);
  }

  /** Loads cached snapshots and schedules probes. Idempotent; start() after stop() resumes. */
  start(): void {
    if (this.running) return;
    this.stopped = false;
    this.sync();
    this.running = true;
    const now = this.clock();
    this.order.forEach((id, i) => {
      const e = this.entries.get(id)!;
      e.notBefore = now + START_DELAY_MS + i * START_STAGGER_MS;
      this.loadCached(e);
    });
    for (const e of this.entries.values()) this.reschedule(e);
    this.markChanged();
  }

  /**
   * Clears every poll and emit timer. Probes already running still update the state, silently; each keeps its watchdog (≤ 60 s,
   * cleared when the probe settles) so a `refresh()` waiting on it still resolves.
   */
  stop(): void {
    this.running = false;
    this.stopped = true;
    for (const e of this.entries.values()) {
      this.clearWake(e);
      e.nextProbeAt = undefined;
    }
    if (this.emitTimer) {
      clearHandle(this.emitTimer.handle);
      this.emitTimer = undefined;
    }
  }

  getAll(): AccountUsageState[] {
    this.sync();
    const now = this.clock();
    for (const e of this.entries.values()) this.housekeep(e, now);
    return this.collect(now);
  }

  /**
   * Probes now (one account, or every account that is not disconnected), joining a probe already running; an account whose last probe
   * started less than 30 s ago is not probed again. Resolves with getAll() once those probes settled; never rejects.
   */
  async refresh(accountId?: string): Promise<AccountUsageState[]> {
    this.sync();
    const targets: Entry[] = [];
    if (accountId !== undefined) {
      const e = this.entries.get(accountId);
      if (e && this.probed(e)) targets.push(e);
    } else {
      for (const id of this.order) {
        const e = this.entries.get(id)!;
        if (this.probed(e) && !DISCONNECTED_STATUSES.has(e.account.status)) targets.push(e);
      }
    }
    const now = this.clock();
    const flights: Promise<void>[] = [];
    for (const e of targets) {
      if (e.flight) flights.push(e.flight.promise);
      else if (this.busy(e)) continue;
      else if (e.lastProbeStartedAt !== undefined && now >= e.lastProbeStartedAt && now - e.lastProbeStartedAt < MANUAL_REFRESH_SPACING_MS) continue;
      else flights.push(this.startProbe(e));
    }
    await Promise.all(flights);
    return this.getAll();
  }

  ingestRateLimitEvent(accountId: string, info: any): void {       // from live sessions
    this.sync();
    const e = this.entries.get(accountId);
    if (!e) return;
    const i = isObject(info) ? (isObject(info.rate_limit_info) ? info.rate_limit_info : info) : undefined;
    if (!i) return;
    const now = this.clock();
    const r = classifyRateLimitEvent(accountId, info, now);
    let changed = false;
    if (r.windows.length > 0) {
      e.snapshot = mergeLiveWindows(e.id, e.snapshot, r.windows, now);
      e.fingerprint = undefined;                 // live data breaks a run of identical probes
      e.identicalCount = 0;
      changed = true;
    }
    if (r.billingViaOverage && e.snapshot && e.snapshot.extraUsageEnabled !== true) {
      e.snapshot = { ...e.snapshot, extraUsageEnabled: true };
      changed = true;
    }
    // Requests are being served (TF 4.5): no limit that stops every model applies any more.
    if (i.status === 'allowed' || i.status === 'allowed_warning' || r.billingViaOverage) {
      for (const kind of ALL_MODEL_KINDS) {
        if (e.blocks.delete(kind)) changed = true;
        e.readingDistrusted.delete(kind);
      }
    }
    if (r.block) {
      this.addBlock(e, r.block, now);
      changed = true;
    }
    if (r.warning) {
      e.eventWarning = r.warning;
      changed = true;
    } else if ((i.status === 'allowed' || i.status === 'rejected') && e.eventWarning) {
      e.eventWarning = undefined;
      changed = true;
    }
    if (changed) {
      this.reschedule(e);
      this.markChanged();
    }
  }

  ingestBlock(block: LimitBlock): void {
    this.sync();
    const now = this.clock();
    const b = sanitizeBlock(block, now);
    if (!b) return;
    const e = this.entries.get(b.accountId);
    if (!e || blockExpiry(b) <= now) return;
    this.addBlock(e, b, now);
    this.reschedule(e);
    this.markChanged();
  }

  /**
   * Windows a live session read itself (a Grok session's `_x.ai/billing` after a turn, grok design §7.1): merged like a rate-limit
   * event's (same-key windows replaced, the rest kept; source 'live'), so an active account's meter moves without a probe. An empty list
   * or an unknown id changes nothing.
   */
  ingestLiveWindows(accountId: string, windows: UsageWindow[], o?: { subscriptionType?: string }): void {
    this.sync();
    const e = this.entries.get(accountId);
    if (!e || !Array.isArray(windows)) return;
    const now = this.clock();
    const clean = sanitizeSnapshot(e.id, { windows, observedAt: now, source: 'live' }, now)?.windows ?? [];
    if (clean.length === 0) return;
    const snapshot = mergeLiveWindows(e.id, e.snapshot, clean, now, isSparse(e) ? (isGrok(e) ? 'grok' : 'codex') : undefined);
    if (o?.subscriptionType) snapshot.subscriptionType = o.subscriptionType;
    e.snapshot = snapshot;
    e.fingerprint = undefined;
    e.identicalCount = 0;
    this.fillBlockResets(e, snapshot, now);
    this.clearGrokCreditsBlock(e, snapshot);
    this.liftBlocksByReading(e, snapshot, now, now);   // a session's own server reading, just now
    this.reschedule(e);
    this.markChanged();
  }

  /**
   * A probe someone else ran for this account (AccountService's Grok import, sign-in or refresh): applied as if this monitor had run it
   * just now, so the next automatic one waits a full interval instead of starting another grok in the home seconds later (D14). Ignored
   * while this monitor's own probe of the account runs, and for an unknown id.
   */
  ingestProbeResult(accountId: string, result: ProbeResult): void {
    this.sync();
    const e = this.entries.get(accountId);
    if (!e || e.flight) return;
    const now = this.clock();
    e.lastProbeStartedAt = now;
    this.applyProbe(e, result, undefined);
  }

  markActive(accountId: string, active: boolean): void {            // active accounts are not polled (TF 4.7)
    this.sync();
    const e = this.entries.get(accountId);
    if (!e || e.active === (active === true)) return;
    e.active = active === true;
    this.reschedule(e);
    this.markChanged();
  }

  /**
   * Polls these accounts every 3 min for the next 30 min (each call renews the named ones). Additive: accounts boosted by an earlier
   * call stay boosted until their own 30 min pass, so several sessions near their limits can boost their candidates independently.
   * Active and disconnected accounts are not polled even when boosted.
   */
  boostCandidates(accountIds: string[]): void {                     // near-limit: poll top candidates every 3 min
    this.sync();
    const now = this.clock();
    const ids = new Set(Array.isArray(accountIds) ? accountIds.filter((x) => typeof x === 'string') : []);
    let changed = false;
    for (const id of ids) {
      const e = this.entries.get(id);
      // A Grok account is never boosted (D14): every probe rotates its home's sign-in file, so it waits for its own interval.
      if (!e || !this.probed(e) || isSparse(e)) continue;
      e.boostedUntil = now + BOOST_DURATION_MS;
      this.reschedule(e);
      changed = true;
    }
    if (changed) this.markChanged();
  }

  /**
   * Re-reads `accounts()` and `settings()`: adds/removes accounts, picks up status and settings changes (idle interval, warn
   * threshold) and re-arms every wake-up. Call on AccountService 'changed', after a settings change, and on system resume.
   */
  syncAccounts(): void {
    this.sync();
    for (const e of this.entries.values()) {
      this.clearWake(e);
      this.reschedule(e);
    }
    this.markChanged();                          // e.g. a new warn threshold; nothing is emitted when no state changed
  }

  // ---- accounts ------------------------------------------------------------------------------------------------

  private sync(): void {
    let list: Account[];
    try {
      list = this.o.accounts();
    } catch (err) {
      console.error('UsageMonitor: accounts() failed:', describe(err));
      return;
    }
    if (!Array.isArray(list)) return;
    const now = this.clock();
    const order: string[] = [];
    const seen = new Set<string>();
    let changed = false;
    for (const a of list) {
      if (!isObject(a) || typeof a.id !== 'string' || !a.id || seen.has(a.id)) continue;
      seen.add(a.id);
      order.push(a.id);
      const e = this.entries.get(a.id);
      if (!e) {
        const created = this.newEntry(a, this.running ? now + START_DELAY_MS : now);
        created.lastProbeStartedAt = this.removedProbeStarts.get(a.id);
        this.removedProbeStarts.delete(a.id);
        const orphan = this.orphanFlights.get(a.id);
        if (orphan) {                            // removed and re-added while its probe runs: join it (single flight)
          this.orphanFlights.delete(a.id);
          created.flight = orphan;
          created.lastProbeStartedAt = orphan.startedAt;
        }
        this.entries.set(a.id, created);
        changed = true;
        if (this.running) this.loadCached(created);
      } else {
        if (e.account.status !== a.status) {
          changed = true;
          if (DISCONNECTED_STATUSES.has(e.account.status) && !DISCONNECTED_STATUSES.has(a.status)) {
            // Signed in again: failures while disconnected say nothing about the account now. Probe as soon as spacing allows.
            e.backoffLevel = 0;
            e.lastProbeEndedAt = undefined;
          }
        }
        e.account = a;
      }
    }
    for (const [id, e] of this.entries) {
      if (seen.has(id)) continue;
      this.clearWake(e);
      if (e.flight) this.orphanFlights.set(id, e.flight);   // settles on its own; its result is dropped unless the account returns
      if (e.lastProbeStartedAt !== undefined) this.removedProbeStarts.set(id, e.lastProbeStartedAt);
      this.entries.delete(id);
      changed = true;
    }
    if (order.length !== this.order.length || order.some((id, i) => id !== this.order[i])) changed = true;
    this.order = order;
    if (this.running) for (const e of this.entries.values()) this.reschedule(e);
    if (changed) this.markChanged();
  }

  private newEntry(account: Account, notBefore: number): Entry {
    return { id: account.id, account, blocks: new Map(), readingLifts: new Map(), readingDistrusted: new Set(), active: false, backoffLevel: 0,
      jitterFrac: Math.random(), notBefore, identicalCount: 0, cacheRequested: false, addedAtRuntime: this.running };
  }

  /** Whether this monitor probes the account at all: every Claude account, a Grok one only with `grokProbes()` (header). Copilot is never probed. */
  private probed(e: Entry): boolean {
    if (providerOf(e.account) === 'copilot') return false;
    if (!isSparse(e)) return true;
    try {
      return isGrok(e) ? this.o.grokProbes?.() === true : this.o.codexProbes?.() === true;
    } catch {
      return false;
    }
  }

  /** A Grok home something else holds right now (a sign-in, an engine starting): its probe waits rather than queue behind it (D14). */
  private busy(e: Entry): boolean {
    if (!isSparse(e) || !this.o.homeBusy) return false;
    try {
      return this.o.homeBusy(e.account) === true;
    } catch {
      return false;
    }
  }

  private loadCached(e: Entry): void {
    // No cache for a Grok home: its usage lives at xAI, and nothing in the home is read for it (§0 rule 1).
    if (e.cacheRequested || !this.probed(e) || isSparse(e)) return;
    e.cacheRequested = true;
    let pending: Promise<UsageSnapshot | undefined>;
    try {
      pending = Promise.resolve(this.o.readCached(e.account));
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then((raw) => {
      if (this.entries.get(e.id) !== e) return;
      const snapshot = sanitizeSnapshot(e.id, raw, this.clock());
      if (!snapshot || (e.snapshot && snapshot.observedAt <= e.snapshot.observedAt)) return;   // never replaces newer data
      e.snapshot = snapshot;
      this.reschedule(e);
      this.markChanged();
    }, () => { /* no readable cache: probes fill in */ });
  }

  // ---- probes --------------------------------------------------------------------------------------------------

  private startProbe(e: Entry): Promise<void> {
    if (e.flight) return e.flight.promise;
    if (!this.probed(e)) return Promise.resolve();
    const id = e.id;
    const startedAt = this.clock();
    e.lastProbeStartedAt = startedAt;
    e.busyRetryAt = undefined;
    let settle!: () => void;
    const flight: Flight = {
      startedAt,
      promise: new Promise<void>((resolve) => { settle = resolve; }),
      done: false,
      finish: (result, error) => {
        if (flight.done) return;
        flight.done = true;
        if (flight.watchdog !== undefined) clearHandle(flight.watchdog);
        flight.watchdog = undefined;
        try {
          const current = this.entries.get(id);
          if (current?.flight === flight) {
            current.flight = undefined;
            this.applyProbe(current, result, error);
          } else if (this.orphanFlights.get(id) === flight) {
            this.orphanFlights.delete(id);
          }
        } catch (err) {
          console.error('UsageMonitor: applying a probe result failed:', describe(err));
        } finally {
          settle();                              // refresh() never hangs on a result it could not apply
        }
      },
    };
    e.flight = flight;
    this.armWatchdog(flight);
    let pending: Promise<ProbeResult>;
    try {
      pending = Promise.resolve(this.o.probe(e.account));
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then((r) => flight.finish(r, undefined), (err) => flight.finish(undefined, describe(err) || 'usage probe failed'));
    this.reschedule(e);
    this.markChanged();
    return flight.promise;
  }

  private armWatchdog(flight: Flight): void {
    flight.watchdog = this.schedule(() => {
      flight.watchdog = undefined;
      flight.finish(undefined, `usage probe timed out after ${PROBE_WATCHDOG_MS / 1000} s`);
    }, PROBE_WATCHDOG_MS);
  }

  private applyProbe(e: Entry, result: ProbeResult | undefined, error: string | undefined): void {
    const now = this.clock();
    e.lastProbeEndedAt = now;
    e.jitterFrac = Math.random();
    const failure = error ?? probeFailure(result);
    if (failure !== undefined) {
      // TF 4.7: keep serving the last snapshot (with its age) and back off. A wanted missing-reset probe is retried on the same backoff
      // (from 3 min; a Grok account's from its idle interval, D14), also for an active account, which has no other probes.
      e.backoffLevel = Math.min(e.backoffLevel + 1, MAX_BACKOFF_LEVEL);
      e.lastProbeError = failure;
      if (e.infoProbeWantedAt !== undefined) e.infoProbeWantedAt = now + this.backoffMs(isSparse(e) ? this.idleIntervalMs(e) : MIN_PROBE_SPACING_MS, e.backoffLevel);
    } else {
      e.infoProbeWantedAt = undefined;
      const snapshot = result!.snapshot
        ? snapshotOf(e.id, result!.snapshot, now)
        : snapshotFromGetUsage(e.id, result!.usage!, now, { subscriptionType: result!.account?.subscriptionType });
      const fp = fingerprint(snapshot.windows);
      const startedAt = Math.min(e.lastProbeStartedAt ?? now, now);
      if (fp !== e.probeFp || e.probeFpSince === undefined) {
        e.probeFp = fp;
        e.probeFpSince = startedAt;
      }
      e.probeWindowKeys = new Set(snapshot.windows.map((w) => w.key));
      if (fp === e.fingerprint) e.identicalCount += 1;
      else {
        e.fingerprint = fp;
        e.identicalCount = 1;
        e.identicalSince = now;
      }
      // TF 4.3/4.7: get_usage silently serves seeded data when the usage endpoint fails. The same numbers again and again with a reset
      // that already passed are not live: keep the age of the first of them (ranking then calls it stale) and back off.
      const stale = e.identicalCount >= STALE_IDENTICAL_PROBES && snapshot.windows.some((w) => w.resetsAt !== null && w.resetsAt <= now);
      if (stale) {
        snapshot.observedAt = e.identicalSince ?? now;
        snapshot.error = STALE_USAGE_ERROR;
        e.backoffLevel = Math.min(e.backoffLevel + 1, MAX_BACKOFF_LEVEL);
      } else {
        e.backoffLevel = 0;
        this.fillBlockResets(e, snapshot, now);
        this.clearGrokCreditsBlock(e, snapshot);
        // Only a reply of the usage endpoint carries the server's `limits` rows, an array even when empty. A seeded answer (the fetch
        // failed: the profile's cachedUsageUtilization up to 1 h old, or this process's rate-limit headers) has no `limits` key. A reply
        // without the key cannot be told from one, and one whose `limits` is null (which no seeded answer has) is refused too, to be safe (TF 4.3). The reading dates from USAGE_SNAPSHOT_MAX_AGE_MS before the probe's
        // start (the CLI may have answered from its saved copy of a reply about that old), or from the start of the first probe that read these same
        // numbers when that is earlier (an unchanged reading says nothing new, even with live data in between: probeFpSince).
        const fromEndpoint = Array.isArray(result!.usage?.rate_limits?.limits);
        if (fromEndpoint) this.liftBlocksByReading(e, snapshot, Math.min(e.probeFpSince ?? startedAt, startedAt - USAGE_SNAPSHOT_MAX_AGE_MS), now);
      }
      e.lastProbeError = undefined;
      e.snapshot = snapshot;
    }
    this.reschedule(e);
    this.markChanged();
  }

  /**
   * A block without a reset time takes the reset of its own window when a probe shows that window exhausted. An `unknown` account block
   * (a limit text without a known window) takes the latest reset of an exhausted five_hour / seven_day window.
   */
  private fillBlockResets(e: Entry, snapshot: UsageSnapshot, now: number): void {
    const exhausted = (w: UsageWindow): w is UsageWindow & { resetsAt: number } =>
      w.resetsAt !== null && w.resetsAt > now && w.usedPct !== null && w.usedPct >= 100;
    for (const [kind, b] of e.blocks) {
      if (b.resetsAt !== null) continue;
      let reset: number | undefined;
      for (const w of snapshot.windows) {
        if (!exhausted(w)) continue;
        const matches = kind === 'unknown' ? b.scope === 'account' && (w.key === 'five_hour' || w.key === 'seven_day') : w.key === kind;
        if (matches) reset = Math.max(reset ?? -Infinity, w.resetsAt);
      }
      if (reset !== undefined) e.blocks.set(kind, { ...b, resetsAt: reset });
    }
  }

  /**
   * A Grok account's credits block (classifyGrokTurn: account-scoped `seven_day`, or `unknown` for a period that is not weekly; R3) stands
   * only while the credits are used up: a fresh read (a probe's, or a session's after a turn) of the weekly credits below 100 % — a top-up,
   * an upgrade, a new period — clears it, as a served request's `allowed` event clears a Claude block (TF 4.5). Grok sends no such event.
   */
  private clearGrokCreditsBlock(e: Entry, snapshot: UsageSnapshot): void {
    if (!isSparse(e)) return;
    const week = snapshot.windows.find((w) => w.key === 'seven_day');
    if (!week || week.usedPct === null || week.usedPct >= 100) return;
    for (const kind of ['seven_day', 'unknown'] as const) if (e.blocks.get(kind)?.scope === 'account') e.blocks.delete(kind);
  }

  /**
   * TF 4.5 (2026-11-11): an early reset (the owner spent a usage-limit reset credit) shows only in the windows; no event says so to an
   * account that runs nothing. A fresh, trusted reading of a Claude account lifts its account- and model-scoped blocks whose window it
   * shows below 100 %: five_hour, seven_day and each model window by its own key (a `seven_day_overage_included` block by that window
   * only, never a `model:Fable` one); `unknown` (account) when every five_hour / seven_day window present is below 100 % and one is.
   * A missing or null window keeps the block, as do billing/policy blocks (no usage window), a reading older than the block (`readAt`:
   * when the server's numbers were read), and a kind distrusted after a lift the server contradicted (READING_LIFT_GUARD_MS).
   * Grok and Codex keep clearGrokCreditsBlock.
   */
  private liftBlocksByReading(e: Entry, snapshot: UsageSnapshot, readAt: number, now: number): void {
    if (isSparse(e)) return;
    const below = (w: UsageWindow | undefined): boolean => !!w && w.usedPct !== null && w.usedPct < 100;
    for (const [kind, b] of e.blocks) {
      if (b.scope === 'billing' || e.readingDistrusted.has(kind) || readAt < b.observedAt) continue;
      let clear: boolean;
      if (kind === 'unknown') {
        const all = snapshot.windows.filter((w) => w.key === 'five_hour' || w.key === 'seven_day');
        clear = b.scope === 'account' && all.length > 0 && all.every(below);
      } else {
        clear = below(snapshot.windows.find((w) => w.key === kind));
      }
      if (!clear) continue;
      e.blocks.delete(kind);
      e.readingLifts.set(kind, now);
    }
  }

  /**
   * Whether a fresh reading could lift one of the account's blocks (liftBlocksByReading): it is then probed while active too. It matches
   * as liftBlocksByReading does: five_hour / seven_day always (get_usage reports both), `unknown` only account-scoped, and any other kind
   * only when the last probe (before any, the snapshot) showed a window of that very key — get_usage reports Fable as `model:Fable`, never
   * `seven_day_overage_included` (TF 4.3), so polling for that block could never lift it (TF 4.7: an active account is not polled).
   */
  private liftableBlock(e: Entry, now: number): boolean {
    if (isSparse(e)) return false;
    for (const [kind, b] of e.blocks) {
      if (b.scope === 'billing' || e.readingDistrusted.has(kind) || blockExpiry(b) <= now) continue;
      if (kind === 'five_hour' || kind === 'seven_day') return true;
      if (kind === 'unknown') {
        if (b.scope === 'account') return true;
        continue;
      }
      if (e.probeWindowKeys ? e.probeWindowKeys.has(kind) : !!e.snapshot?.windows.some((w) => w.key === kind)) return true;
    }
    return false;
  }

  /**
   * The unexpired block of `accountId` that limits a session on `model`, among all the account's blocks (getAll exposes only the most
   * severe one: an Opus block can hide a Fable block), else undefined (also for an unknown account). The most severe of several.
   */
  blockFor(accountId: string, model: string | undefined): LimitBlock | undefined {
    this.sync();
    const e = this.entries.get(accountId);
    if (!e) return undefined;
    const now = this.clock();
    let best: LimitBlock | undefined;
    for (const b of e.blocks.values()) {
      if (blockExpiry(b) <= now || !blockAppliesToModel(b, model)) continue;
      if (!best || moreSevere(b, best)) best = b;
    }
    return best ? { ...best } : undefined;
  }

  private addBlock(e: Entry, b: LimitBlock, now: number): void {
    const lifted = e.readingLifts.get(b.kind);
    if (lifted !== undefined) {
      // The server stops the account again soon after a reading lifted this kind: that reading was not current (TF 4.3 seeded data).
      if (now - lifted < READING_LIFT_GUARD_MS && b.scope !== 'billing') e.readingDistrusted.add(b.kind);
      e.readingLifts.delete(b.kind);
    }
    const prev = e.blocks.get(b.kind);
    let next = b;
    if (b.resetsAt === null && prev && prev.resetsAt !== null && prev.resetsAt > now) {
      // e.g. a result text after a rejected event of the same kind: keep the known reset.
      next = { ...b, resetsAt: prev.resetsAt };
      if (next.message === undefined && prev.message !== undefined) next.message = prev.message;
    }
    e.blocks.set(b.kind, next);
    if (next.resetsAt === null) e.infoProbeWantedAt ??= now;   // TF 4.5: no reset time -> run get_usage on this account
    e.eventWarning = undefined;
  }

  // ---- scheduling ----------------------------------------------------------------------------------------------

  private settingsSafe(): Partial<AppSettings> {
    try {
      const s = this.o.settings();
      return isObject(s) ? s : {};
    } catch {
      return {};
    }
  }

  private idleIntervalMs(e?: Entry): number {
    const m = this.settingsSafe().idlePollMinutes;
    const minutes = finiteNum(m) && m > 0 ? m : DEFAULT_IDLE_POLL_MINUTES;
    const ms = Math.max(MIN_PROBE_SPACING_MS, minutes * MINUTE);
    return e && isSparse(e) ? Math.max(GROK_MIN_POLL_MS, ms) : ms;
  }

  private warnThresholdPct(): number {
    const t = this.settingsSafe().warnThresholdPct;
    return finiteNum(t) && t > 0 && t <= 100 ? t : NEAR_LIMIT_PCT;
  }

  /** TF 4.7: the interval doubles per backoff level up to 30 min (never below `base`). */
  private backoffMs(base: number, level: number): number {
    return level > 0 ? Math.max(base, Math.min(MAX_BACKOFF_MS, base * 2 ** level)) : base;
  }

  private intervalMs(e: Entry, boosted: boolean): number {
    const base = boosted ? BOOST_INTERVAL_MS : this.idleIntervalMs(e);
    if (e.backoffLevel > 0) return this.backoffMs(base, e.backoffLevel);
    return boosted ? base : base + Math.floor(e.jitterFrac * IDLE_JITTER_FRACTION * base);
  }

  /** Post-reset and missing-reset follow-ups (TF 4.5, 4.7). They also run for active accounts: a limited session gets no live events. */
  private followUpDueAt(e: Entry): number {
    const last = e.lastProbeStartedAt ?? -Infinity;
    let due = Infinity;
    for (const b of e.blocks.values()) {
      if (b.resetsAt === null) {
        // A Grok home is probed sparingly (D14: every grok start rewrites its sign-in file, TF 10.3): its missing-reset follow-ups keep
        // GROK_MIN_POLL_MS from the last probe. The single probe after a known reset (below) is exempt.
        if (e.infoProbeWantedAt !== undefined) due = Math.min(due, isSparse(e) ? Math.max(e.infoProbeWantedAt, last + GROK_MIN_POLL_MS) : e.infoProbeWantedAt);
        continue;
      }
      const t = b.resetsAt + RESET_PROBE_DELAY_MS;
      if (last < t) due = Math.min(due, t);
    }
    for (const w of e.snapshot?.windows ?? []) {
      if (w.usedPct === null || w.usedPct < 100 || w.resetsAt === null) continue;
      const t = w.resetsAt + RESET_PROBE_DELAY_MS;
      if (last < t) due = Math.min(due, t);
    }
    return due;
  }

  /** When the next automatic probe may start, or undefined (disconnected; active without follow-ups; a Grok account). */
  private probeDueAt(e: Entry, now: number): number | undefined {
    if (!this.probed(e) || DISCONNECTED_STATUSES.has(e.account.status)) return undefined;
    let due = Infinity;
    // A limited session gets no live events: an account a reading could free is polled as if idle, so an early reset shows (TF 4.5).
    if (!e.active || this.liftableBlock(e, now)) {
      const boosted = e.boostedUntil !== undefined && e.boostedUntil > now;
      const observed = e.snapshot ? Math.min(e.snapshot.observedAt, now) : -Infinity;
      // A fresh cache defers the first probe only at start(); an account added at runtime has never been probed by this monitor.
      const firstRuntimeProbe = e.addedAtRuntime && e.lastProbeStartedAt === undefined && e.lastProbeEndedAt === undefined;
      const anchor = firstRuntimeProbe ? -Infinity : Math.max(e.lastProbeEndedAt ?? -Infinity, observed);
      due = anchor === -Infinity ? e.notBefore : anchor + this.intervalMs(e, boosted);
    }
    due = Math.min(due, this.followUpDueAt(e));
    if (due === Infinity) return undefined;
    return Math.max(due, e.notBefore, e.busyRetryAt ?? -Infinity, (e.lastProbeStartedAt ?? -Infinity) + MIN_PROBE_SPACING_MS);
  }

  /** Future instants at which the visible state changes without new data (block/warning expiry). */
  private expiryTimes(e: Entry): number[] {
    const times: number[] = [];
    for (const b of e.blocks.values()) times.push(blockExpiry(b));
    if (e.eventWarning) times.push(warningExpiry(e.eventWarning));
    const threshold = this.warnThresholdPct();
    for (const w of e.snapshot?.windows ?? []) if (w.resetsAt !== null && w.usedPct !== null && w.usedPct >= threshold) times.push(w.resetsAt);
    return times;
  }

  private reschedule(e: Entry): void {
    const now = this.clock();
    const due = this.running && !e.flight ? this.probeDueAt(e, now) : undefined;
    if (e.nextProbeAt !== due) {
      e.nextProbeAt = due;
      this.markChanged();
    }
    if (!this.running || this.entries.get(e.id) !== e) {
      this.clearWake(e);
      return;
    }
    let target = due ?? Infinity;
    for (const t of this.expiryTimes(e)) if (t > now && t < target) target = t;
    if (e.boostedUntil !== undefined && e.boostedUntil > now) target = Math.min(target, e.boostedUntil);
    if (target === Infinity) {
      this.clearWake(e);
      return;
    }
    if (e.timer && e.timer.target === target) return;
    this.clearWake(e);
    const token = {};
    const delay = Math.min(target - now, MAX_WAKE_DELAY_MS);
    e.timer = { token, target, handle: this.schedule(() => this.onWake(e, token), delay) };
  }

  private onWake(e: Entry, token: object): void {
    if (e.timer?.token !== token) return;
    const target = e.timer.target;
    e.timer = undefined;
    if (!this.running) return;
    this.sync();
    if (this.entries.get(e.id) !== e) return;
    const now = this.clock();
    this.housekeep(e, now);
    if (now >= target) this.markChanged();       // a block or warning may just have expired (deduped at emit)
    if (!e.flight) {
      const due = this.probeDueAt(e, now);
      if (due !== undefined && due <= now) {
        if (!this.busy(e)) {
          void this.startProbe(e);
          return;
        }
        e.busyRetryAt = now + MIN_PROBE_SPACING_MS;   // the home is held: look again in 3 min
      }
    }
    this.reschedule(e);
  }

  /** Drops expired blocks/warnings/boosts and guards against a clock that went backwards. */
  private housekeep(e: Entry, now: number): void {
    let changed = false;
    // A wall clock set back: nothing started, observed or scheduled "in the future" may hold polling back until the clock catches up.
    if (e.lastProbeStartedAt !== undefined && e.lastProbeStartedAt > now) {
      e.lastProbeStartedAt = now;
      changed = true;
    }
    if (e.lastProbeEndedAt !== undefined && e.lastProbeEndedAt > now) {
      e.lastProbeEndedAt = now;
      changed = true;
    }
    if (e.snapshot && e.snapshot.observedAt > now) {
      e.snapshot = { ...e.snapshot, observedAt: now };
      changed = true;
    }
    const latestStart = now + START_DELAY_MS + this.order.length * START_STAGGER_MS;
    if (e.notBefore > latestStart) {
      e.notBefore = now + START_DELAY_MS;
      changed = true;
    }
    // Its own bound: the start stagger's above would undo a held home's 3 min on the next getAll().
    if (e.busyRetryAt !== undefined && e.busyRetryAt > now + MIN_PROBE_SPACING_MS) {
      e.busyRetryAt = now + MIN_PROBE_SPACING_MS;
      changed = true;
    }
    if (e.boostedUntil !== undefined && e.boostedUntil > now + BOOST_DURATION_MS) {
      e.boostedUntil = now + BOOST_DURATION_MS;
      changed = true;
    }
    if (e.infoProbeWantedAt !== undefined && e.infoProbeWantedAt > now + MAX_BACKOFF_MS) {
      e.infoProbeWantedAt = now + MAX_BACKOFF_MS;
      changed = true;
    }
    for (const [kind, b] of e.blocks) {
      if (blockExpiry(b) > now) continue;
      // Hidden from getAll() from its reset on; kept until the post-reset probe has started so that probe stays scheduled.
      const followedUp = b.resetsAt === null
        || (e.lastProbeStartedAt !== undefined && e.lastProbeStartedAt >= b.resetsAt + RESET_PROBE_DELAY_MS)
        || now >= b.resetsAt + DAY;
      if (followedUp) {
        e.blocks.delete(kind);
        changed = true;
      }
    }
    for (const kind of e.readingDistrusted) if (!e.blocks.has(kind)) e.readingDistrusted.delete(kind);   // its block ended
    for (const [kind, at] of e.readingLifts) if (now - at >= READING_LIFT_GUARD_MS || at > now) e.readingLifts.delete(kind);
    if (e.infoProbeWantedAt !== undefined && ![...e.blocks.values()].some((b) => b.resetsAt === null)) {
      e.infoProbeWantedAt = undefined;
      changed = true;
    }
    if (e.eventWarning && warningExpiry(e.eventWarning) <= now) {
      e.eventWarning = undefined;
      changed = true;
    }
    if (e.boostedUntil !== undefined && e.boostedUntil <= now) {
      e.boostedUntil = undefined;
      changed = true;
    }
    if (changed) {
      this.reschedule(e);
      this.markChanged();
    }
  }

  private schedule(cb: () => void, delayMs: number): TimerHandle {
    const ms = Math.max(0, Math.min(MAX_TIMER_MS, Number.isFinite(delayMs) ? delayMs : 0));
    const handle = this.setTimer(cb, ms);
    try {
      (handle as { unref?: () => void } | undefined)?.unref?.();
    } catch {
      /* not a Node timer */
    }
    return handle;
  }

  private clearWake(e: Entry): void {
    if (!e.timer) return;
    clearHandle(e.timer.handle);
    e.timer = undefined;
  }

  // ---- state + emit --------------------------------------------------------------------------------------------

  private exposedBlock(e: Entry, now: number): LimitBlock | undefined {
    let best: LimitBlock | undefined;
    for (const b of e.blocks.values()) {
      if (blockExpiry(b) <= now) continue;
      if (!best || moreSevere(b, best)) best = b;
    }
    return best;
  }

  /** The live event warning, or a window at ≥ settings.warnThresholdPct that has not reset, whichever reports more usage. */
  private exposedWarning(e: Entry, now: number): LimitWarning | undefined {
    const event = e.eventWarning && warningExpiry(e.eventWarning) > now ? e.eventWarning : undefined;
    let derived: LimitWarning | undefined;
    const s = e.snapshot;
    if (s) {
      const threshold = this.warnThresholdPct();
      let top: UsageWindow | undefined;
      for (const w of s.windows) {
        if (w.usedPct === null || (w.resetsAt !== null && w.resetsAt <= now) || w.usedPct < threshold) continue;
        if (!top || w.usedPct > (top.usedPct ?? -Infinity)) top = w;
      }
      if (top) derived = { accountId: e.id, kind: top.key, usedPct: top.usedPct, resetsAt: top.resetsAt, observedAt: s.observedAt };
    }
    if (event && derived) return (derived.usedPct ?? 0) > (event.usedPct ?? 0) ? derived : event;
    return event ?? derived;
  }

  private stateOf(e: Entry, now: number): AccountUsageState {
    const state: AccountUsageState = { accountId: e.id, probing: e.flight !== undefined };
    if (e.snapshot) state.snapshot = { ...e.snapshot, windows: e.snapshot.windows.map((w) => ({ ...w })) };
    const block = this.exposedBlock(e, now);
    if (block) state.block = { ...block };
    const warning = this.exposedWarning(e, now);
    if (warning) state.warning = { ...warning };
    if (e.lastProbeError !== undefined) state.lastProbeError = e.lastProbeError;
    if (e.nextProbeAt !== undefined) state.nextProbeAt = e.nextProbeAt;
    return state;
  }

  private collect(now: number): AccountUsageState[] {
    const out: AccountUsageState[] = [];
    for (const id of this.order) {
      const e = this.entries.get(id);
      if (e) out.push(this.stateOf(e, now));
    }
    return out;
  }

  private markChanged(): void {
    this.dirty = true;
    if (this.stopped || this.emitTimer) return;
    const delay = Math.max(0, Math.min(EMIT_THROTTLE_MS, this.lastEmitAt + EMIT_THROTTLE_MS - this.clock()));
    const token = {};
    this.emitTimer = { token, handle: this.schedule(() => this.flushEmit(token), delay) };
  }

  private flushEmit(token: object): void {
    if (this.emitTimer?.token !== token) return;
    this.emitTimer = undefined;
    if (this.stopped || !this.dirty) return;
    this.dirty = false;
    const now = this.clock();
    const states = this.collect(now);
    const json = JSON.stringify(states);
    if (json === this.lastEmittedJson) return;   // nothing visible changed
    this.lastEmittedJson = json;
    this.lastEmitAt = now;
    try {
      this.emit('changed', states);
    } catch (err) {
      console.error('UsageMonitor: a changed listener threw:', err);
    }
  }
}
