import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountUsageState, AppSettings, LimitBlock, UsageSnapshot } from '@shared/models';
import type { GetUsageResponse } from '@shared/protocol';
import type { ProbeResult } from '../../../../src/main/claude/probe';
import { defaultSettings } from '../../../../src/main/settings';
import {
  BOOST_DURATION_MS, EMIT_THROTTLE_MS, MANUAL_REFRESH_SPACING_MS, MAX_BACKOFF_MS, MIN_PROBE_SPACING_MS, PROBE_WATCHDOG_MS, READING_LIFT_GUARD_MS,
  STALE_USAGE_ERROR, USAGE_SNAPSHOT_MAX_AGE_MS,
  UsageMonitor, needsCandidateBoost, snapshotFromCachedUsage, snapshotFromGetUsage,
} from '../../../../src/main/usage/UsageMonitor';

const T0 = Date.UTC(2026, 8, 16, 12, 0, 0);
const SEC = 1_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const iso = (ms: number) => new Date(ms).toISOString().replace('Z', '+00:00');
const epochS = (ms: number) => Math.round(ms / 1000);

function account(id: string, over: Partial<Account> = {}): Account {
  return {
    id, alias: id, color: '#D97757', configDir: id === 'claude' ? null : `/Users/alex/.${id}`,
    origins: id === 'claude' ? [{ kind: 'default' }] : [{ kind: 'discoveredDir' }], appOwned: false,
    identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
    tierWeight: 1, addedAt: T0 - DAY, monogram: 'CL', ...over,
  };
}

type Win = [number | null, number | null];   // [utilization 0–100, resetsAt ms]
function usageResponse(o: { five?: Win | null; week?: Win | null; fable?: Win; extra?: boolean; sub?: string | null } = {}): GetUsageResponse {
  const win = (w: Win) => ({ utilization: w[0], resets_at: w[1] === null ? null : iso(w[1]), limit_dollars: null, used_dollars: null });
  const rateLimits: Record<string, unknown> = {
    seven_day_opus: null, seven_day_sonnet: null, seven_day_oauth_apps: null,
    limits: [],   // the usage endpoint's own rows: only an answer that carries them is the server's reply (TF 4.3)
    extra_usage: { is_enabled: o.extra ?? false, monthly_limit: null, used_credits: null, utilization: null },
  };
  const five = o.five === undefined ? [12, T0 + 4 * HOUR] as Win : o.five;
  const week = o.week === undefined ? [40, T0 + 3 * DAY] as Win : o.week;
  if (five) rateLimits.five_hour = win(five);
  if (week) rateLimits.seven_day = win(week);
  if (o.fable) rateLimits.model_scoped = [{ display_name: 'Fable', utilization: o.fable[0], resets_at: o.fable[1] === null ? null : iso(o.fable[1]) }];
  return { subscription_type: o.sub === undefined ? 'max' : o.sub, rate_limits_available: true, rate_limits: rateLimits as GetUsageResponse['rate_limits'] };
}

const ok = (usage: GetUsageResponse = usageResponse(), subscriptionType = 'Claude Max'): ProbeResult =>
  ({ ok: true, durationMs: 5, account: { email: 'alex@example.com', subscriptionType }, usage });

/** The same answer as the CLI gives it when its usage fetch failed (TF 4.3): seeded from its cache, and without the `limits` key. */
function seeded(u: GetUsageResponse): GetUsageResponse {
  const { limits: _rows, ...rest } = u.rate_limits as Record<string, unknown>;
  return { ...u, rate_limits: rest as GetUsageResponse['rate_limits'] };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

interface Harness {
  m: UsageMonitor;
  accounts: Account[];
  settings: AppSettings;
  probe: ReturnType<typeof vi.fn<(a: Account) => Promise<ProbeResult>>>;
  readCached: ReturnType<typeof vi.fn<(a: Account) => Promise<UsageSnapshot | undefined>>>;
  emits: AccountUsageState[][];
  setProbe(fn: (a: Account) => ProbeResult | Promise<ProbeResult>): void;
  calls(id: string): number;
  state(id: string): AccountUsageState | undefined;
}

const monitors: UsageMonitor[] = [];

function setup(o: { accounts?: Account[]; cached?: Record<string, unknown> } = {}): Harness {
  const accounts = o.accounts ?? [account('claude'), account('claude-work')];
  const settings = defaultSettings('/Users/alex', () => false);
  let impl: (a: Account) => ProbeResult | Promise<ProbeResult> = () => ok();
  const probe = vi.fn(async (a: Account) => impl(a));
  const readCached = vi.fn(async (a: Account) => o.cached?.[a.id] as UsageSnapshot | undefined);
  const m = new UsageMonitor({ accounts: () => accounts, probe, readCached, settings: () => settings });
  monitors.push(m);
  const emits: AccountUsageState[][] = [];
  m.on('changed', (s: AccountUsageState[]) => emits.push(s));
  return {
    m, accounts, settings, probe, readCached, emits,
    setProbe: (fn) => { impl = fn; },
    calls: (id) => probe.mock.calls.filter(([a]) => a.id === id).length,
    state: (id) => m.getAll().find((s) => s.accountId === id),
  };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/**
 * Lets a pending 'changed' emit fire. A 0 ms timer created inside a timer callback runs 1 ms later under fake timers (as in Node),
 * so `advance(0)` right after a wake-up is not enough.
 */
const flushEmits = () => advance(EMIT_THROTTLE_MS);
const lastEmit = (h: Harness) => h.emits[h.emits.length - 1];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(T0);
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => {
  for (const m of monitors.splice(0)) m.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------------

describe('start and cached snapshots', () => {
  it('loads cached snapshots first, then schedules staggered probes; a fresh cache defers the probe', async () => {
    const accounts = [account('claude'), account('claude-work'), account('claude-client')];
    const cache = (id: string, observedAt: number): UsageSnapshot => ({ accountId: id, source: 'cache', observedAt,
      windows: [{ key: 'seven_day', label: 'Weekly', usedPct: 55, resetsAt: T0 + 2 * DAY }] });
    const h = setup({ accounts, cached: { 'claude-work': cache('claude-work', T0 - 30 * MIN), 'claude-client': cache('claude-client', T0 - 2 * MIN) } });

    h.m.start();
    await advance(0);
    expect(h.readCached).toHaveBeenCalledTimes(3);
    expect(h.probe).not.toHaveBeenCalled();
    const states = lastEmit(h)!;
    expect(states.map((s) => s.accountId)).toEqual(['claude', 'claude-work', 'claude-client']);
    expect(states[0]).toEqual({ accountId: 'claude', probing: false, nextProbeAt: T0 + 2 * SEC });
    expect(states[1]).toMatchObject({ snapshot: { source: 'cache', observedAt: T0 - 30 * MIN }, nextProbeAt: T0 + 3 * SEC });
    expect(states[2]).toMatchObject({ snapshot: { source: 'cache' }, nextProbeAt: T0 - 2 * MIN + 10 * MIN });

    await advance(3 * SEC);
    expect([h.calls('claude'), h.calls('claude-work'), h.calls('claude-client')]).toEqual([1, 1, 0]);
    expect(h.state('claude-work')!.snapshot).toMatchObject({ source: 'probe', observedAt: T0 + 3 * SEC });
    await advance(8 * MIN - 3 * SEC);
    expect(h.calls('claude-client')).toBe(1);
  });

  it('ignores a throwing, rejecting or malformed cache and never lets an older cache replace newer data', async () => {
    const accounts = [account('claude'), account('claude-work'), account('claude-client'), account('claude-ops')];
    const h = setup({ accounts });
    h.readCached.mockImplementation(async (a) => {
      if (a.id === 'claude-work') throw new Error('unreadable');
      if (a.id === 'claude-client') return { windows: 'nope', observedAt: 'x' } as unknown as UsageSnapshot;
      if (a.id === 'claude-ops') return { accountId: 'someone-else', source: 'cache', observedAt: T0 - HOUR, windows: [] };
      return undefined;
    });
    const sync = vi.fn(() => { throw new Error('sync throw'); });
    h.readCached.mockImplementationOnce(sync as never);

    await h.m.refresh('claude-ops');                                   // probe data before start
    expect(h.state('claude-ops')!.snapshot).toMatchObject({ source: 'probe', observedAt: T0 });
    h.m.start();
    await advance(0);
    const all = h.m.getAll();
    expect(all.map((s) => s.snapshot?.source)).toEqual([undefined, undefined, undefined, 'probe']);
    expect(all[3]!.snapshot!.accountId).toBe('claude-ops');
  });
});

describe('idle polling', () => {
  it('polls an idle account every idlePollMinutes, measured from the end of its last probe', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(35 * MIN);
    expect(h.calls('claude')).toBe(4);                                 // 0:02, 10:02, 20:02, 30:02
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 40 * MIN + 2 * SEC);
  });

  it('adds up to 10 % jitter, re-rolled after each probe', async () => {
    const h = setup({ accounts: [account('claude')] });
    vi.mocked(Math.random).mockReturnValue(0.999);
    h.m.start();
    await advance(2 * SEC);
    expect(h.calls('claude')).toBe(1);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 2 * SEC + 10 * MIN + Math.floor(0.999 * 0.1 * 10 * MIN));
  });

  it('never polls one account more often than every 3 minutes, and falls back to 10 minutes for invalid settings', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.settings.idlePollMinutes = 1;
    h.m.start();
    await advance(10 * MIN);
    expect(h.calls('claude')).toBe(4);                                 // 0:02, 3:02, 6:02, 9:02
    h.settings.idlePollMinutes = Number.NaN;
    h.m.syncAccounts();
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 9 * MIN + 2 * SEC + 10 * MIN);
  });

  it('picks up a longer idlePollMinutes on syncAccounts()', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(2 * SEC);
    h.settings.idlePollMinutes = 25;
    h.m.syncAccounts();
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 2 * SEC + 25 * MIN);
    await advance(24 * MIN);
    expect(h.calls('claude')).toBe(1);
  });
});

describe('active accounts', () => {
  const event = (five: number, week: number, status = 'allowed') => ({
    type: 'rate_limit_event',
    rate_limit_info: { status, rateLimitType: 'five_hour', resetsAt: epochS(T0 + 3 * HOUR), overageStatus: 'rejected', isUsingOverage: false,
      unifiedWindows: { five_hour: { utilization: five, resetsAt: epochS(T0 + 3 * HOUR) }, seven_day: { utilization: week, resetsAt: epochS(T0 + 2 * DAY) } } },
  });

  it('never polls an active account; rate_limit_event feeds it (source live)', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.markActive('claude', true);
    h.m.start();
    await advance(3 * HOUR);
    expect(h.probe).not.toHaveBeenCalled();
    h.m.ingestRateLimitEvent('claude', event(0.2, 0.46));
    const s = h.state('claude')!;
    expect(s.nextProbeAt).toBeUndefined();
    expect(s.snapshot).toEqual({ accountId: 'claude', source: 'live', observedAt: T0 + 3 * HOUR, windows: [
      { key: 'five_hour', label: 'Session', usedPct: 20, resetsAt: epochS(T0 + 3 * HOUR) * 1000 },
      { key: 'seven_day', label: 'Weekly', usedPct: 46, resetsAt: epochS(T0 + 2 * DAY) * 1000 },
    ] });
    await advance(0);
    expect(lastEmit(h)![0]!.snapshot!.source).toBe('live');
  });

  it('merges live windows into the probe snapshot, keeping model windows, extra usage and the plan', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.setProbe(() => ok(usageResponse({ fable: [23, T0 + 4 * DAY], extra: true, sub: 'max' })));
    await h.m.refresh('claude');
    h.m.markActive('claude', true);
    vi.setSystemTime(T0 + MIN);
    h.m.ingestRateLimitEvent('claude', event(0.5, 0.7));
    expect(h.state('claude')!.snapshot).toEqual({
      accountId: 'claude', source: 'live', observedAt: T0 + MIN, extraUsageEnabled: true, subscriptionType: 'max',
      windows: [
        { key: 'five_hour', label: 'Session', usedPct: 50, resetsAt: epochS(T0 + 3 * HOUR) * 1000 },
        { key: 'seven_day', label: 'Weekly', usedPct: 70, resetsAt: epochS(T0 + 2 * DAY) * 1000 },
        { key: 'model:Fable', label: 'Fable weekly', usedPct: 23, resetsAt: T0 + 4 * DAY },
      ],
    });
  });

  it('live data on an idle account defers its next poll', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(2 * SEC);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 2 * SEC + 10 * MIN);
    await advance(5 * MIN);
    h.m.ingestRateLimitEvent('claude', event(0.3, 0.5));
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 5 * MIN + 2 * SEC + 10 * MIN);
  });

  it('resumes polling when the account goes idle, anchored at the last observation', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.markActive('claude', true);
    h.m.start();
    await advance(HOUR);
    h.m.ingestRateLimitEvent('claude', event(0.3, 0.5));
    await advance(4 * MIN);
    h.m.markActive('claude', false);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + HOUR + 10 * MIN);
    await advance(6 * MIN);
    expect(h.calls('claude')).toBe(1);
    h.m.markActive('claude', true);
    h.m.markActive('claude', true);                                  // idempotent
    await advance(HOUR);
    expect(h.calls('claude')).toBe(1);
  });
});

describe('boostCandidates', () => {
  it('polls boosted candidates every 3 minutes and returns to the idle interval after 30 minutes', async () => {
    const h = setup({ accounts: [account('claude'), account('claude-work')] });
    h.m.start();
    await advance(3 * SEC);                                            // both probed once
    await advance(3 * MIN);
    h.m.boostCandidates(['claude-work']);
    await advance(0);
    expect(h.calls('claude-work')).toBe(2);                            // last probe >= 3 min ago -> now
    await advance(9 * MIN);
    expect(h.calls('claude-work')).toBe(5);                            // 3:03, 6:03, 9:03, 12:03
    expect(h.calls('claude')).toBe(2);                                 // idle: 0:02, 10:02
    const boostedAt = T0 + 3 * SEC + 3 * MIN;
    await advance(boostedAt + BOOST_DURATION_MS - Date.now());
    const afterBoost = h.calls('claude-work');
    expect(afterBoost).toBe(11);                                       // last boosted probe at 30:03; the boost ends at 33:03
    expect(h.state('claude-work')!.nextProbeAt).toBe(boostedAt + 27 * MIN + 10 * MIN);
    await advance(7 * MIN - 1);
    expect(h.calls('claude-work')).toBe(afterBoost);
    await advance(1);
    expect(h.calls('claude-work')).toBe(afterBoost + 1);
  });

  it('boosts are additive and expire independently; active and disconnected candidates are not polled', async () => {
    const accounts = [account('claude'), account('claude-work'), account('claude-client', { status: 'needs_signin' }), account('claude-ops')];
    const h = setup({ accounts });
    h.m.start();
    await advance(4 * MIN);                                            // claude 0:02, claude-work 0:03, claude-ops 0:05
    h.m.markActive('claude', true);
    h.m.boostCandidates(['claude', 'claude-work', 'claude-client']);
    await advance(10 * MIN);
    expect([h.calls('claude'), h.calls('claude-work'), h.calls('claude-client'), h.calls('claude-ops')]).toEqual([1, 5, 0, 2]);

    h.m.boostCandidates(['claude-ops']);                               // does not un-boost claude-work
    await advance(0);
    expect(h.calls('claude-ops')).toBe(3);
    expect(h.state('claude-work')!.nextProbeAt).toBe(T0 + 16 * MIN);
    expect(h.state('claude-ops')!.nextProbeAt).toBe(T0 + 17 * MIN);

    await advance(20 * MIN);                                           // T0+34:00: claude-work's boost (from 4:00) just ended
    expect(h.state('claude-work')!.nextProbeAt).toBe(T0 + 31 * MIN + 10 * MIN);
    expect(h.state('claude-ops')!.nextProbeAt).toBe(T0 + 35 * MIN);   // boosted until 44:00
    expect(h.calls('claude')).toBe(1);
    expect(h.calls('claude-client')).toBe(0);
  });

  it('a new call renews the 30 minutes; garbage and unknown ids are ignored', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(2 * SEC);
    h.m.boostCandidates(['claude']);
    await advance(20 * MIN);                                           // 3:02 … 18:02
    h.m.boostCandidates(['claude', 'acc-gone', 42 as never]);
    h.m.boostCandidates(null as never);
    await advance(25 * MIN);                                           // still boosted: 21:02 … 45:02
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 48 * MIN + 2 * SEC);
    expect(h.calls('claude')).toBe(1 + 15);
  });

  it('boosting right after a probe still waits 3 minutes', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(2 * SEC + 30 * SEC);
    h.m.boostCandidates(['claude']);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 2 * SEC + 3 * MIN);
  });
});

describe('refresh', () => {
  it('probes at once and resolves with the new states', async () => {
    const h = setup();
    h.m.start();
    const states = await h.m.refresh('claude-work');
    expect(h.calls('claude-work')).toBe(1);
    expect(h.calls('claude')).toBe(0);
    expect(states.find((s) => s.accountId === 'claude-work')).toMatchObject({ probing: false, snapshot: { source: 'probe', observedAt: T0 } });
  });

  it('joins a running probe (single flight) and starts no new probe within 30 s', async () => {
    const h = setup({ accounts: [account('claude')] });
    const d = deferred<ProbeResult>();
    h.setProbe(() => d.promise);
    h.m.start();
    const r1 = h.m.refresh('claude');
    const r2 = h.m.refresh('claude');
    const r3 = h.m.refresh();
    await advance(5 * SEC);                                            // the scheduled probe finds it running
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.state('claude')!.probing).toBe(true);
    expect(h.state('claude')!.nextProbeAt).toBeUndefined();
    d.resolve(ok());
    const [s1, s2, s3] = await Promise.all([r1, r2, r3]);
    expect(s1).toEqual(s2);
    expect(s3[0]!.probing).toBe(false);
    h.setProbe(() => ok());
    await advance(20 * SEC);
    await h.m.refresh('claude');
    expect(h.probe).toHaveBeenCalledTimes(1);
    await advance(5 * SEC);
    await h.m.refresh('claude');
    expect(h.probe).toHaveBeenCalledTimes(2);
  });

  it('refresh() probes every account that is not disconnected, in parallel, even active ones', async () => {
    const accounts = [account('claude'), account('claude-work', { status: 'error' }), account('claude-client'), account('claude-ops', { status: 'needs_signin' })];
    const h = setup({ accounts });
    const pending: ReturnType<typeof deferred<ProbeResult>>[] = [];
    h.setProbe(() => { const d = deferred<ProbeResult>(); pending.push(d); return d.promise; });
    h.m.markActive('claude', true);
    const all = h.m.refresh();
    await advance(0);
    expect(h.probe.mock.calls.map(([a]) => a.id)).toEqual(['claude', 'claude-client']);
    for (const d of pending) d.resolve(ok());
    const states = await all;
    expect(states.map((s) => s.snapshot?.source)).toEqual(['probe', undefined, 'probe', undefined]);
    h.setProbe(() => ok());
    await h.m.refresh('claude-ops');                                   // explicit: probes even a disconnected account
    expect(h.calls('claude-ops')).toBe(1);
    await advance(MANUAL_REFRESH_SPACING_MS - 1);
    await h.m.refresh();                                               // within 30 s of the last probes: nothing new
    expect(h.probe).toHaveBeenCalledTimes(3);
    await advance(1);
    await h.m.refresh();
    expect(h.probe).toHaveBeenCalledTimes(5);
  });

  it('resolves the current states for an unknown account without probing', async () => {
    const h = setup();
    const states = await h.m.refresh('acc-gone');
    expect(h.probe).not.toHaveBeenCalled();
    expect(states.map((s) => s.accountId)).toEqual(['claude', 'claude-work']);
  });
});

describe('probe failures', () => {
  it('backs off exponentially up to 30 minutes, keeps the last snapshot and reports lastProbeError; success resets', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(2 * SEC);
    const good = h.state('claude')!.snapshot;
    h.setProbe(() => ({ ok: false, durationMs: 3, error: 'probe timed out after 20000 ms' }));

    await advance(10 * MIN);                                           // probe 2 fails at 10:02
    let s = h.state('claude')!;
    expect(s.snapshot).toEqual(good);
    expect(s.lastProbeError).toBe('probe timed out after 20000 ms');
    expect(s.nextProbeAt).toBe(T0 + 10 * MIN + 2 * SEC + 20 * MIN);
    await advance(20 * MIN);                                           // probe 3 fails at 30:02
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 30 * MIN + 2 * SEC + MAX_BACKOFF_MS);
    await advance(30 * MIN);                                           // probe 4 fails at 60:02, still capped
    expect(h.calls('claude')).toBe(4);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 60 * MIN + 2 * SEC + MAX_BACKOFF_MS);

    h.setProbe(() => ok(usageResponse({ five: [33, T0 + 4 * HOUR] })));
    await advance(30 * MIN);
    s = h.state('claude')!;
    expect(s.lastProbeError).toBeUndefined();
    expect(s.snapshot!.windows[0]!.usedPct).toBe(33);
    expect(s.nextProbeAt).toBe(T0 + 90 * MIN + 2 * SEC + 10 * MIN);
  });

  it('counts thrown, rejected, not-ok, usage-less and rate_limits:null probes as failures', async () => {
    const cases: [string, () => ProbeResult | Promise<ProbeResult>][] = [
      ['boom', () => { throw new Error('boom'); }],
      ['nope', () => Promise.reject(new Error('nope'))],
      ['usage probe failed', () => ({ ok: false, durationMs: 1 })],
      ['usage probe returned no usage data', () => ({ ok: true, durationMs: 1 })],
      ['usage limits are not available for this account', () => ok({ subscription_type: null, rate_limits_available: false, rate_limits: null })],
      ['usage probe returned nothing', () => undefined as unknown as ProbeResult],
    ];
    for (const [message, impl] of cases) {
      const h = setup({ accounts: [account('claude')] });
      h.setProbe(impl);
      const [s] = await h.m.refresh('claude');
      expect(s).toEqual({ accountId: 'claude', probing: false, lastProbeError: message });
    }
  });

  it('a probe that never settles fails after the watchdog and does not block later probes', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.setProbe(() => new Promise<ProbeResult>(() => { /* hangs */ }));
    h.m.start();
    const r = h.m.refresh('claude');
    await advance(PROBE_WATCHDOG_MS);
    const [s] = await r;
    expect(s).toMatchObject({ probing: false, lastProbeError: 'usage probe timed out after 60 s' });
    h.setProbe(() => ok());
    await advance(20 * MIN);
    expect(h.calls('claude')).toBe(2);
    expect(h.state('claude')!.lastProbeError).toBeUndefined();
  });
});

describe('blocks', () => {
  const block = (over: Partial<LimitBlock> = {}): LimitBlock =>
    ({ accountId: 'claude', kind: 'five_hour', scope: 'account', resetsAt: T0 + 30 * MIN, observedAt: Date.now(), ...over });

  it('exposes a block, clears it at resetsAt and probes at resetsAt + 60 s, even for an active account', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(2 * SEC);
    h.setProbe(() => ok(usageResponse({ five: [100, T0 + 30 * MIN] })));   // the server agrees: the window is used up
    h.m.markActive('claude', true);
    h.m.ingestBlock(block({ message: "You've hit your session limit · resets 12:30pm (UTC)" }));
    let s = h.state('claude')!;
    expect(s.block).toEqual(block({ message: "You've hit your session limit · resets 12:30pm (UTC)", observedAt: T0 + 2 * SEC }));
    // A limited session gets no live events: a block a reading could lift keeps the idle interval while active (TF 4.5, early reset).
    expect(s.nextProbeAt).toBe(T0 + 2 * SEC + 10 * MIN);
    await flushEmits();
    expect(lastEmit(h)![0]!.block).toMatchObject({ kind: 'five_hour' });
    await advance(30 * MIN - 2 * SEC - EMIT_THROTTLE_MS);
    expect(h.state('claude')!.block).toBeUndefined();                 // hidden from resetsAt on
    await flushEmits();
    expect(lastEmit(h)![0]!.block).toBeUndefined();                    // and emitted without new data
    expect(h.calls('claude')).toBe(3);                                 // 0:02, 10:02, 20:02
    await advance(MIN - EMIT_THROTTLE_MS);
    expect(h.calls('claude')).toBe(4);
    s = h.state('claude')!;
    expect(s.nextProbeAt).toBeUndefined();                             // active again, nothing left to lift: no follow-up left
  });

  it('a block without a reset time on an active account: the probe is retried with backoff until it succeeds', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.markActive('claude', true);
    h.m.start();
    await advance(10 * SEC);
    h.setProbe(() => ({ ok: false, durationMs: 1, error: 'offline' }));
    h.m.ingestBlock(block({ resetsAt: null }));
    await advance(0);
    expect(h.calls('claude')).toBe(1);
    expect(h.state('claude')!).toMatchObject({ lastProbeError: 'offline', nextProbeAt: T0 + 10 * SEC + 6 * MIN });
    await advance(6 * MIN);
    expect(h.calls('claude')).toBe(2);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 6 * MIN + 10 * SEC + 12 * MIN);
    h.setProbe(() => ok(usageResponse({ five: [100, T0 + 2 * HOUR] })));
    await advance(12 * MIN);
    expect(h.calls('claude')).toBe(3);
    // Reset filled; the block stands (100 %), and the account keeps the idle interval while a reading could lift it (TF 4.5).
    expect(h.state('claude')!).toMatchObject({ block: { resetsAt: T0 + 2 * HOUR }, nextProbeAt: T0 + 10 * SEC + 18 * MIN + 10 * MIN });
    expect(h.state('claude')!.lastProbeError).toBeUndefined();

    const h2 = setup({ accounts: [account('claude-work')] });
    h2.setProbe(() => ({ ok: false, durationMs: 1 }));
    h2.m.markActive('claude-work', true);
    h2.m.start();
    await advance(10 * SEC);
    h2.m.ingestBlock(block({ accountId: 'claude-work', resetsAt: null }));
    await advance(0);
    expect(h2.state('claude-work')!.nextProbeAt).toBe(Date.now() + 6 * MIN);
    h2.m.ingestRateLimitEvent('claude-work', { status: 'allowed' });   // requests are served again: no block, nothing to find out
    expect(h2.state('claude-work')!).toMatchObject({ probing: false });
    expect(h2.state('claude-work')!.block).toBeUndefined();
    expect(h2.state('claude-work')!.nextProbeAt).toBeUndefined();
  });

  it('an unknown account block takes the latest exhausted all-model reset; billing blocks are not filled', async () => {
    const h = setup({ accounts: [account('claude'), account('claude-work')] });
    h.m.markActive('claude', true);
    h.m.markActive('claude-work', true);
    h.m.start();
    await advance(10 * SEC);
    h.setProbe(() => ok(usageResponse({ five: [100, T0 + 2 * HOUR], week: [100, T0 + 3 * DAY] })));
    h.m.ingestBlock(block({ kind: 'unknown', resetsAt: null, message: "You've hit your limit" }));
    h.m.ingestBlock(block({ accountId: 'claude-work', kind: 'unknown', scope: 'billing', resetsAt: null, message: "You're out of usage credits" }));
    await advance(0);
    expect(h.probe).toHaveBeenCalledTimes(2);
    expect(h.state('claude')!.block).toMatchObject({ kind: 'unknown', resetsAt: T0 + 3 * DAY, message: "You've hit your limit" });
    expect(h.state('claude-work')!.block).toMatchObject({ kind: 'unknown', scope: 'billing', resetsAt: null });
    expect(h.state('claude-work')!.nextProbeAt).toBe(T0 + 2 * HOUR + MIN);   // only the exhausted-window follow-up is left
  });

  it('a reset weeks away never fires early or loops (timer delays are clamped)', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.markActive('claude', true);
    h.m.start();
    // A billing block: no reading lifts it, so an active account gets no idle polls before its reset (an account block would, TF 4.5).
    h.m.ingestBlock(block({ kind: 'unknown', scope: 'billing', resetsAt: T0 + 40 * DAY }));
    await advance(40 * DAY);
    expect(h.probe).not.toHaveBeenCalled();
    expect(h.state('claude')!.block).toBeUndefined();
    await advance(MIN);
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
  });

  it('a block without a reset time triggers one probe, which fills the reset from the exhausted window', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.markActive('claude', true);
    h.m.start();
    await advance(10 * SEC);
    h.setProbe(() => ok(usageResponse({ five: [100, T0 + 2 * HOUR] })));
    h.m.ingestBlock(block({ resetsAt: null }));
    await advance(0);
    expect(h.calls('claude')).toBe(1);
    expect(h.state('claude')!.block).toMatchObject({ kind: 'five_hour', resetsAt: T0 + 2 * HOUR });
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 10 * SEC + 10 * MIN);   // then the idle interval: a reading could lift it
    await advance(10 * MIN - 1);
    expect(h.calls('claude')).toBe(1);
  });

  it('a missing-reset follow-up still honours the 3 minute spacing', async () => {
    const h = setup({ accounts: [account('claude')] });
    await h.m.refresh('claude');
    h.m.markActive('claude', true);
    h.m.start();
    await advance(MIN);
    h.m.ingestBlock(block({ resetsAt: null, kind: 'unknown' }));
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 3 * MIN);
  });

  it('a block without a reset time expires after its window length; expired and malformed blocks are ignored', async () => {
    const accounts = [account('claude'), account('claude-work')];
    const h = setup({ accounts });
    h.setProbe(() => ok(usageResponse({ five: null })));                // no five_hour window: nothing to fill in, nothing to lift
    h.m.markActive('claude', true);
    h.m.start();
    h.m.ingestBlock(block({ resetsAt: null }));
    h.m.ingestBlock(block({ accountId: 'claude-work', kind: 'unknown', scope: 'billing', resetsAt: null, message: "You're out of usage credits" }));
    await advance(3 * SEC);
    expect(h.state('claude')!.block).toMatchObject({ resetsAt: null });   // no window: nothing to fill in
    await advance(5 * HOUR - 3 * SEC);
    expect(h.state('claude')!.block).toBeUndefined();
    expect(h.state('claude-work')!.block).toMatchObject({ scope: 'billing' });
    await advance(19 * HOUR);
    expect(h.state('claude-work')!.block).toBeUndefined();

    h.m.ingestBlock(block({ resetsAt: Date.now() - 1 }));
    h.m.ingestBlock(block({ resetsAt: null, observedAt: Date.now() - 6 * HOUR }));
    h.m.ingestBlock(block({ accountId: 'acc-gone' }));
    h.m.ingestBlock(null as unknown as LimitBlock);
    h.m.ingestBlock({ kind: 'five_hour' } as unknown as LimitBlock);
    h.m.ingestBlock(block({ resetsAt: Number.NaN, kind: 'bogus' as never, scope: 'weird' as never }));
    expect(h.state('claude')!.block).toEqual({ accountId: 'claude', kind: 'unknown', scope: 'account', resetsAt: null, observedAt: Date.now() });
  });

  it('exposes the most severe block: all-model kinds first, then the later reset', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.markActive('claude', true);
    h.m.start();
    h.m.ingestBlock(block({ kind: 'seven_day_opus', scope: 'model', resetsAt: T0 + 2 * DAY }));
    expect(h.state('claude')!.block!.kind).toBe('seven_day_opus');
    h.m.ingestBlock(block({ kind: 'five_hour', resetsAt: T0 + HOUR }));
    expect(h.state('claude')!.block!.kind).toBe('five_hour');
    h.m.ingestBlock(block({ kind: 'seven_day', resetsAt: T0 + DAY }));
    expect(h.state('claude')!.block!.kind).toBe('seven_day');
    await advance(DAY);
    expect(h.state('claude')!.block!.kind).toBe('seven_day_opus');
  });

  it('a later block of the same kind without a reset keeps the known reset', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.markActive('claude', true);
    h.m.ingestBlock(block({ resetsAt: T0 + HOUR }));
    h.m.ingestBlock(block({ resetsAt: null, message: "You've hit your session limit" }));
    expect(h.state('claude')!.block).toMatchObject({ resetsAt: T0 + HOUR, message: "You've hit your session limit" });
  });
});

describe('rate_limit_event', () => {
  const info = (o: Record<string, unknown>) => ({ type: 'rate_limit_event', rate_limit_info: { overageStatus: 'rejected', isUsingOverage: false, ...o } });

  it('rejected -> block; allowed clears all-model blocks and the warning but keeps model blocks', () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.ingestBlock({ accountId: 'claude', kind: 'seven_day_opus', scope: 'model', resetsAt: T0 + 2 * DAY, observedAt: T0 });
    h.m.ingestRateLimitEvent('claude', info({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.9, resetsAt: epochS(T0 + HOUR) }));
    h.m.ingestRateLimitEvent('claude', info({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: epochS(T0 + HOUR),
      unifiedWindows: { five_hour: { utilization: 1, resetsAt: epochS(T0 + HOUR) } } }));
    let s = h.state('claude')!;
    expect(s.block).toEqual({ accountId: 'claude', kind: 'five_hour', scope: 'account', resetsAt: epochS(T0 + HOUR) * 1000, observedAt: T0 });
    expect(s.warning).toMatchObject({ kind: 'five_hour', usedPct: 100 });   // derived from the 100 % window, not the event
    h.m.ingestRateLimitEvent('claude', info({ status: 'allowed', rateLimitType: 'five_hour', resetsAt: epochS(T0 + HOUR),
      unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: epochS(T0 + HOUR) } } }));
    s = h.state('claude')!;
    expect(s.block!.kind).toBe('seven_day_opus');
    expect(s.warning).toBeUndefined();
  });

  it('allowed_warning -> warning, which expires at its reset', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.markActive('claude', true);
    h.m.start();
    h.m.ingestRateLimitEvent('claude', info({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.76, resetsAt: epochS(T0 + HOUR) }));
    expect(h.state('claude')!.warning).toEqual({ accountId: 'claude', kind: 'seven_day', usedPct: 76, resetsAt: T0 + HOUR, observedAt: T0 });
    await flushEmits();
    expect(lastEmit(h)![0]!.warning).toMatchObject({ usedPct: 76 });
    await advance(HOUR - EMIT_THROTTLE_MS);
    await flushEmits();
    expect(lastEmit(h)![0]!.warning).toBeUndefined();
  });

  it('rejected while extra usage serves requests is no block and marks extra usage enabled', () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.ingestBlock({ accountId: 'claude', kind: 'five_hour', scope: 'account', resetsAt: T0 + HOUR, observedAt: T0 });
    h.m.ingestRateLimitEvent('claude', info({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: epochS(T0 + HOUR),
      overageStatus: 'allowed', isUsingOverage: true, unifiedWindows: { five_hour: { utilization: 1.02, resetsAt: epochS(T0 + HOUR) } } }));
    const s = h.state('claude')!;
    expect(s.block).toBeUndefined();
    expect(s.snapshot).toMatchObject({ extraUsageEnabled: true, windows: [{ key: 'five_hour', usedPct: 102 }] });
  });

  it('ignores garbage and unknown accounts', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(5 * SEC);
    const before = h.m.getAll();
    for (const bad of [null, undefined, 42, 'x', [], {}, { rate_limit_info: null }, { status: 'weird' }]) h.m.ingestRateLimitEvent('claude', bad);
    h.m.ingestRateLimitEvent('acc-gone', info({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: epochS(T0 + HOUR) }));
    expect(h.m.getAll()).toEqual(before);
  });
});

describe('warnings from windows', () => {
  it('derives a warning from a window at or above warnThresholdPct that disappears when the window resets', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.setProbe(() => ok(usageResponse({ five: [90, T0 + HOUR], week: [50, T0 + 3 * DAY] })));
    h.m.start();
    await advance(2 * SEC);
    expect(h.state('claude')!.warning).toEqual({ accountId: 'claude', kind: 'five_hour', usedPct: 90, resetsAt: T0 + HOUR, observedAt: T0 + 2 * SEC });
    h.settings.warnThresholdPct = 95;
    expect(h.state('claude')!.warning).toBeUndefined();
    h.settings.warnThresholdPct = 85;
    h.m.markActive('claude', true);
    await flushEmits();
    expect(lastEmit(h)![0]!.warning).toMatchObject({ usedPct: 90 });
    await advance(HOUR - 2 * SEC - EMIT_THROTTLE_MS);
    await flushEmits();
    expect(lastEmit(h)![0]!.warning).toBeUndefined();
  });
});

describe('probe snapshot', () => {
  it('uses windowsFromGetUsage plus extraUsageEnabled and subscriptionType (initialize as fallback)', async () => {
    const h = setup({ accounts: [account('claude'), account('claude-work')] });
    h.setProbe((a) => a.id === 'claude'
      ? ok(usageResponse({ five: [3, null], week: [70, T0 + DAY], fable: [23, T0 + 2 * DAY], extra: false, sub: 'team' }))
      : ok(usageResponse({ sub: null, extra: true }), 'Claude Max'));
    const states = await h.m.refresh();
    expect(states[0]!.snapshot).toEqual({ accountId: 'claude', source: 'probe', observedAt: T0, extraUsageEnabled: false, subscriptionType: 'team',
      windows: [
        { key: 'five_hour', label: 'Session', usedPct: 3, resetsAt: null },
        { key: 'seven_day', label: 'Weekly', usedPct: 70, resetsAt: T0 + DAY },
        { key: 'model:Fable', label: 'Fable weekly', usedPct: 23, resetsAt: T0 + 2 * DAY },
      ] });
    expect(states[1]!.snapshot).toMatchObject({ extraUsageEnabled: true, subscriptionType: 'Claude Max' });
  });
});

describe('an early reset (a reading lifts a block, TF 4.5)', () => {
  const blockOf = (over: Partial<LimitBlock> = {}): LimitBlock =>
    ({ accountId: 'claude', kind: 'seven_day', scope: 'account', resetsAt: T0 + 4 * DAY, observedAt: Date.now(), ...over });
  /** A get_usage answer with extra windows (opus, the Fable included window) and, when given, `limits`. */
  function withWindows(u: GetUsageResponse, extra: Record<string, unknown>): GetUsageResponse {
    return { ...u, rate_limits: { ...u.rate_limits!, ...extra } as GetUsageResponse['rate_limits'] };
  }
  const win = (pct: number, at: number) => ({ utilization: pct, resets_at: iso(at) });

  it('a probe that shows the seven_day window below 100 % lifts a seven_day block (the owner spent a reset)', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.setProbe(() => ok(usageResponse({ week: [100, T0 + 4 * DAY] })));
    h.m.start();
    await advance(2 * SEC);
    h.m.ingestBlock(blockOf());
    await advance(10 * MIN);
    expect(h.calls('claude')).toBe(2);
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });   // the server still says 100 %
    h.setProbe(() => ok(usageResponse({ week: [3, T0 + 7 * DAY] })));
    await advance(10 * MIN);
    expect(h.calls('claude')).toBe(3);                                       // the blocked idle account is polled on its interval
    expect(h.state('claude')!.block).toBeUndefined();
    await flushEmits();
    expect(lastEmit(h)![0]!.block).toBeUndefined();                          // and the change goes out through 'changed'
  });

  it('a five_hour block lifts on a five_hour window below 100 %, not on the seven_day one', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.ingestBlock(blockOf({ kind: 'five_hour', resetsAt: T0 + 3 * HOUR }));
    h.setProbe(() => ok(usageResponse({ five: [100, T0 + 3 * HOUR], week: [10, T0 + 3 * DAY] })));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toMatchObject({ kind: 'five_hour' });
    vi.setSystemTime(T0 + USAGE_SNAPSHOT_MAX_AGE_MS);                          // a reading may be that much older than its probe (TF 4.3)
    h.setProbe(() => ok(usageResponse({ five: [0, null], week: [10, T0 + 3 * DAY] })));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toBeUndefined();
  });

  it('a model block lifts only on its own window: opus by seven_day_opus; the Fable included block never by a model:Fable window', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.ingestBlock(blockOf({ kind: 'seven_day_opus', scope: 'model' }));
    h.m.ingestBlock(blockOf({ kind: 'seven_day_overage_included', scope: 'model' }));
    vi.setSystemTime(T0 + USAGE_SNAPSHOT_MAX_AGE_MS);
    h.setProbe(() => ok(withWindows(usageResponse({ fable: [5, T0 + 6 * DAY] }), { seven_day_opus: win(20, T0 + 6 * DAY) })));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day_overage_included' });   // opus lifted; Fable kept (no exact window)
    vi.setSystemTime(T0 + USAGE_SNAPSHOT_MAX_AGE_MS + MANUAL_REFRESH_SPACING_MS);
    h.setProbe(() => ok(withWindows(usageResponse(), { seven_day_overage_included: win(100, T0 + 4 * DAY) })));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day_overage_included' });   // its window, still at 100 %
    vi.setSystemTime(T0 + USAGE_SNAPSHOT_MAX_AGE_MS + 2 * MANUAL_REFRESH_SPACING_MS);
    h.setProbe(() => ok(withWindows(usageResponse(), { seven_day_overage_included: win(12, T0 + 7 * DAY) })));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toBeUndefined();
  });

  it('an unknown account block lifts only when every five_hour / seven_day window present is below 100 % and one is present', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.ingestBlock(blockOf({ kind: 'unknown', resetsAt: null, message: "You've hit your limit" }));
    let t = T0;
    const probeWith = async (u: GetUsageResponse) => {
      t += MANUAL_REFRESH_SPACING_MS;
      vi.setSystemTime(t);
      h.setProbe(() => ok(u));
      await h.m.refresh('claude');
    };
    await probeWith(usageResponse({ five: [10, T0 + HOUR], week: [100, T0 + 2 * DAY] }));
    expect(h.state('claude')!.block).toMatchObject({ kind: 'unknown' });
    await probeWith(usageResponse({ five: null, week: null }));
    expect(h.state('claude')!.block).toMatchObject({ kind: 'unknown' });         // no window: nothing says it is over
    await probeWith(usageResponse({ five: [null, null], week: [20, T0 + 2 * DAY] }));
    expect(h.state('claude')!.block).toMatchObject({ kind: 'unknown' });         // a window with no reading keeps it
    await probeWith(usageResponse({ five: null, week: [20, T0 + 2 * DAY] }));
    expect(h.state('claude')!.block).toBeUndefined();
  });

  it('a billing block is never lifted by a reading, nor is a missing window', async () => {
    const h = setup({ accounts: [account('claude'), account('claude-work')] });
    h.m.ingestBlock(blockOf({ kind: 'unknown', scope: 'billing', resetsAt: null, message: "You're out of usage credits" }));
    h.m.ingestBlock(blockOf({ accountId: 'claude-work', kind: 'seven_day_sonnet', scope: 'model' }));
    h.setProbe(() => ok(usageResponse({ five: [0, null], week: [1, T0 + 6 * DAY] })));
    await h.m.refresh();
    expect(h.state('claude')!.block).toMatchObject({ scope: 'billing' });
    expect(h.state('claude-work')!.block).toMatchObject({ kind: 'seven_day_sonnet' });
  });

  it('seeded or unchanged data does not lift: no limits rows (the key missing, or null), the numbers read before the block, a stale run', async () => {
    const h = setup({ accounts: [account('claude')] });
    let t = T0;
    const tick = () => { t += MANUAL_REFRESH_SPACING_MS; vi.setSystemTime(t); };
    // The same numbers, read before the block, with a five_hour reset already past (the stale case of TF 4.7 after 5 of them).
    const same = usageResponse({ five: [40, T0 - HOUR], week: [60, T0 + 4 * DAY] });
    h.setProbe(() => ok(same));
    for (let i = 0; i < 4; i++) { await h.m.refresh('claude'); tick(); }
    h.m.ingestBlock(blockOf());
    tick();
    await h.m.refresh('claude');
    expect(h.state('claude')!.snapshot!.error).toBe(STALE_USAGE_ERROR);
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });
    tick();
    h.setProbe(() => ok(withWindows(usageResponse({ five: [41, T0 + 4 * HOUR], week: [5, T0 + 7 * DAY] }), { limits: null })));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });       // limits: null: not the endpoint's rows, so not trusted
    tick();
    h.setProbe(() => ok(seeded(usageResponse({ five: [42, T0 + 4 * HOUR], week: [6, T0 + 7 * DAY] }))));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });       // no limits key: the usage fetch failed (TF 4.3)
    tick();
    h.setProbe(() => ok(withWindows(usageResponse({ five: [41, T0 + 4 * HOUR], week: [5, T0 + 7 * DAY] }), { limits: [] })));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toBeUndefined();
  });

  it('numbers a probe read before a block do not lift it, even after a live rejection with windows in between', async () => {
    const h = setup({ accounts: [account('claude')] });
    let t = T0;
    const tick = () => { t += MANUAL_REFRESH_SPACING_MS; vi.setSystemTime(t); };
    // Two identical probes below 100 %, no reset in the past (so never stale).
    const same = usageResponse({ five: [40, T0 + 4 * HOUR], week: [98, T0 + 4 * DAY] });
    h.setProbe(() => ok(same));
    await h.m.refresh('claude');
    tick();
    await h.m.refresh('claude');
    tick();
    // A session is rejected: the event carries its windows (TF 4.2) and adds the seven_day block.
    h.m.ingestRateLimitEvent('claude', { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day',
      resetsAt: epochS(T0 + 4 * DAY), overageStatus: 'rejected', isUsingOverage: false,
      unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: epochS(T0 + 4 * HOUR) }, seven_day: { utilization: 1, resetsAt: epochS(T0 + 4 * DAY) } } } });
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });
    const blockAt = t;
    tick();
    await h.m.refresh('claude');                                             // the same 98 % again (served from the CLI's cache, TF 4.3)
    expect(h.state('claude')!.snapshot!.error).toBeUndefined();               // not stale
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });   // read before the block: it stands
    t = blockAt + USAGE_SNAPSHOT_MAX_AGE_MS; vi.setSystemTime(t);             // a probe whose reading cannot predate the block (TF 4.3)
    h.setProbe(() => ok(usageResponse({ five: [40, T0 + 4 * HOUR], week: [2, T0 + 7 * DAY] })));
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toBeUndefined();                        // new numbers: the early reset shows
  });

  it('an active account holding only a block no reading can lift (Fable included, no such window) gets no idle polls', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.setProbe(() => ok(usageResponse({ five: [10, T0 + 4 * HOUR], week: [20, T0 + 4 * DAY], fable: [100, T0 + 4 * DAY] })));
    h.m.start();
    await advance(2 * SEC);
    expect(h.calls('claude')).toBe(1);
    h.m.markActive('claude', true);
    h.m.ingestBlock(blockOf({ kind: 'seven_day_overage_included', scope: 'model', observedAt: T0 + 2 * SEC }));
    h.m.ingestBlock(blockOf({ kind: 'unknown', scope: 'model', resetsAt: T0 + 4 * DAY, observedAt: T0 + 2 * SEC }));
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 4 * DAY + MIN);         // only the post-reset follow-up
    await advance(3 * HOUR);
    expect(h.calls('claude')).toBe(1);
  });

  it('blockFor finds a block of the model even when getAll exposes another (an Opus block hiding a Fable one)', () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.ingestBlock(blockOf({ kind: 'seven_day_overage_included', scope: 'model', resetsAt: T0 + 2 * DAY }));
    h.m.ingestBlock(blockOf({ kind: 'seven_day_opus', scope: 'model', resetsAt: T0 + 3 * DAY }));
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day_opus' });
    expect(h.m.blockFor('claude', 'fable')).toMatchObject({ kind: 'seven_day_overage_included' });
    expect(h.m.blockFor('claude', 'opus')).toMatchObject({ kind: 'seven_day_opus' });
    expect(h.m.blockFor('claude', 'sonnet')).toBeUndefined();
    expect(h.m.blockFor('nobody', 'fable')).toBeUndefined();
  });

  it('a reading that started before the block was observed does not lift it', async () => {
    const h = setup({ accounts: [account('claude')] });
    const d = deferred<ProbeResult>();
    h.setProbe(() => d.promise);
    const pending = h.m.refresh('claude');
    vi.setSystemTime(T0 + 5 * SEC);
    h.m.ingestBlock(blockOf());                                              // observed while the probe ran
    d.resolve(ok(usageResponse({ week: [3, T0 + 7 * DAY] })));
    await pending;
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });
  });

  it('flip-flop guard: a lifted kind the server blocks again within 30 min is not lifted by readings until a live allowed event', async () => {
    const h = setup({ accounts: [account('claude')] });
    const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day',
      resetsAt: epochS(T0 + 4 * DAY), overageStatus: 'rejected', isUsingOverage: false } };
    let t = T0;
    const tick = (ms = MANUAL_REFRESH_SPACING_MS) => { t += ms; vi.setSystemTime(t); };
    h.m.ingestBlock(blockOf());
    tick(USAGE_SNAPSHOT_MAX_AGE_MS);
    let week = 3;
    h.setProbe(() => ok(usageResponse({ week: [week++, T0 + 7 * DAY] })));       // a new number each time
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toBeUndefined();
    tick(10 * MIN);
    h.m.ingestRateLimitEvent('claude', rejected);                                // the server disagrees
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });
    tick(USAGE_SNAPSHOT_MAX_AGE_MS);
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });       // readings no longer lift it
    tick(2 * HOUR);
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day' });
    h.m.ingestRateLimitEvent('claude', { status: 'allowed' });                   // a live allowed event lifts it and ends the guard
    expect(h.state('claude')!.block).toBeUndefined();
    tick();
    h.m.ingestBlock(blockOf({ observedAt: t }));
    tick(USAGE_SNAPSHOT_MAX_AGE_MS);
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toBeUndefined();                            // readings count again
    tick(READING_LIFT_GUARD_MS);
    h.m.ingestRateLimitEvent('claude', rejected);                                // 30 min after the lift: a new limit, not a contradiction
    tick(USAGE_SNAPSHOT_MAX_AGE_MS);
    await h.m.refresh('claude');
    expect(h.state('claude')!.block).toBeUndefined();
  });

  it('a limited active account is polled on the idle interval, so an early reset shows without a refresh', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.setProbe(() => ok(usageResponse({ week: [100, T0 + 4 * DAY] })));
    h.m.start();
    await advance(2 * SEC);
    h.m.markActive('claude', true);                                              // a session still holds the account
    h.m.ingestBlock(blockOf());
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 2 * SEC + 10 * MIN);
    await advance(10 * MIN);
    expect(h.calls('claude')).toBe(2);
    h.setProbe(() => ok(usageResponse({ week: [0, T0 + 7 * DAY] })));
    await advance(10 * MIN);
    expect(h.calls('claude')).toBe(3);
    expect(h.state('claude')!.block).toBeUndefined();
    expect(h.state('claude')!.nextProbeAt).toBeUndefined();                      // active, nothing to lift: no more polls
  });

  it("a manual refresh of a limited account probes it at once and lifts the block (the owner's refresh button)", async () => {
    const h = setup({ accounts: [account('claude')] });
    h.setProbe(() => ok(usageResponse({ week: [100, T0 + 4 * DAY] })));
    h.m.markActive('claude', true);
    h.m.start();
    await advance(2 * SEC);
    h.m.ingestBlock(blockOf());
    await advance(USAGE_SNAPSHOT_MAX_AGE_MS);                                    // a probe whose reading cannot predate the block (TF 4.3)
    h.setProbe(() => ok(usageResponse({ week: [2, T0 + 7 * DAY] })));
    const states = await h.m.refresh('claude');
    expect(h.calls('claude')).toBe(2);
    expect(states[0]!.block).toBeUndefined();
    const all = await h.m.refresh();                                             // the Settings "refresh all" button: spacing holds
    expect(h.calls('claude')).toBe(2);
    expect(all[0]!.block).toBeUndefined();
  });

  // [E] 2026-11-11, the owner's accounts right after spending reset credits (TF 4.5): the seven_day window reads 0 % / 5 % with the
  // very `resets_at` of the stored block (one with microseconds). A reset credit zeroes usage and keeps the window's reset: an unchanged
  // reset time must not keep the block.
  const sevenDayRejected = (resetsAtMs: number) => ({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected',
    rateLimitType: 'seven_day', resetsAt: epochS(resetsAtMs), overageStatus: 'rejected', isUsingOverage: false,
    unifiedWindows: { five_hour: { utilization: 0.12, resetsAt: epochS(T0 + 4 * HOUR) }, seven_day: { utilization: 1, resetsAt: epochS(resetsAtMs) } } } });
  const realWeek = (pct: number, resetsAt: string) =>
    withWindows(usageResponse({ five: [12, T0 + 4 * HOUR] }), { seven_day: { utilization: pct, resets_at: resetsAt, limit_dollars: null, used_dollars: null } });

  it.each([
    [0, '2026-09-20T20:00:00+00:00'],
    [5, '2026-09-20T13:00:00.111541+00:00'],
  ])('a spent reset credit: seven_day %i %% with the block\'s own resets_at (%s) lifts the block', async (pct, resetIso) => {
    const R = Date.parse(resetIso);
    const h = setup({ accounts: [account('claude')] });
    h.m.ingestRateLimitEvent('claude', sevenDayRejected(R));
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day', scope: 'account', resetsAt: epochS(R) * 1000 });
    vi.setSystemTime(T0 + USAGE_SNAPSHOT_MAX_AGE_MS);
    h.setProbe(() => ok(realWeek(pct, resetIso)));
    await h.m.refresh('claude');
    const s = h.state('claude')!;
    expect(s.snapshot!.windows.find((w) => w.key === 'seven_day')).toMatchObject({ usedPct: pct, resetsAt: R });   // same reset as the block
    expect(s.block).toBeUndefined();
    expect(h.m.blockFor('claude', 'sonnet')).toBeUndefined();
    await flushEmits();
    expect(lastEmit(h)![0]!.block).toBeUndefined();
  });

  it('a probe repeating figures read before the block (85 %, reset R) keeps it; 0 % with the same reset R then lifts it', async () => {
    const resetIso = '2026-09-20T20:00:00+00:00';
    const R = Date.parse(resetIso);
    const h = setup({ accounts: [account('claude')] });
    let t = T0;
    const tick = () => { t += MANUAL_REFRESH_SPACING_MS; vi.setSystemTime(t); };
    h.setProbe(() => ok(realWeek(85, resetIso)));
    await h.m.refresh('claude');                                             // read before the block
    tick();
    h.m.ingestRateLimitEvent('claude', sevenDayRejected(R));
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day', resetsAt: R });
    const blockAt = t;
    tick();
    await h.m.refresh('claude');                                             // the same 85 % / R again: dates from before the block
    expect(h.state('claude')!.snapshot!.error).toBeUndefined();
    expect(h.state('claude')!.block).toMatchObject({ kind: 'seven_day', resetsAt: R });
    t = blockAt + USAGE_SNAPSHOT_MAX_AGE_MS; vi.setSystemTime(t);             // a probe whose reading cannot predate the block (TF 4.3)
    h.setProbe(() => ok(realWeek(0, resetIso)));
    await h.m.refresh('claude');                                             // the reset credit: 0 %, reset unchanged
    expect(h.state('claude')!.block).toBeUndefined();
  });

  it('a Grok account keeps its own rule: a five_hour-style lift never applies there', async () => {
    const grok = account('grok-team', { provider: 'grok', configDir: '/Users/alex/.grok-team' } as Partial<Account>);
    const m = new UsageMonitor({ accounts: () => [grok], probe: async () => ok(usageResponse({ five: [1, T0 + HOUR] })),
      readCached: async () => undefined, settings: () => defaultSettings('/Users/alex', () => false), grokProbes: () => true });
    monitors.push(m);
    m.ingestBlock({ accountId: 'grok-team', kind: 'five_hour', scope: 'account', resetsAt: T0 + HOUR, observedAt: T0 });
    await m.refresh('grok-team');
    expect(m.getAll()[0]!.block).toMatchObject({ kind: 'five_hour' });
  });
});

describe('stale suspicion (TF 4.7)', () => {
  it('5 identical probes with a past reset: error, the first observation time, backoff; new data clears it', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.setProbe(() => ok(usageResponse({ five: [100, T0 - HOUR], week: [60, T0 + 3 * DAY] })));
    h.m.start();
    await advance(30 * MIN + 2 * SEC);                                 // probes 1–4
    expect(h.calls('claude')).toBe(4);
    expect(h.state('claude')!.snapshot).toMatchObject({ observedAt: T0 + 30 * MIN + 2 * SEC });
    expect(h.state('claude')!.snapshot!.error).toBeUndefined();
    await advance(10 * MIN);                                           // probe 5
    let s = h.state('claude')!;
    expect(s.snapshot).toMatchObject({ error: STALE_USAGE_ERROR, observedAt: T0 + 2 * SEC });
    expect(s.lastProbeError).toBeUndefined();
    expect(s.nextProbeAt).toBe(T0 + 40 * MIN + 2 * SEC + 20 * MIN);

    h.setProbe(() => ok(usageResponse({ five: [5, T0 + 5 * HOUR], week: [61, T0 + 3 * DAY] })));
    await advance(20 * MIN);
    s = h.state('claude')!;
    expect(s.snapshot!.error).toBeUndefined();
    expect(s.snapshot!.observedAt).toBe(T0 + 60 * MIN + 2 * SEC);
    expect(s.nextProbeAt).toBe(T0 + 70 * MIN + 2 * SEC);
  });

  it('identical probes with future resets are not suspicious, and live data breaks a run', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(60 * MIN);
    expect(h.calls('claude')).toBe(6);
    expect(h.state('claude')!.snapshot!.error).toBeUndefined();

    const h2 = setup({ accounts: [account('claude-work')] });
    h2.setProbe(() => ok(usageResponse({ five: [100, T0 - HOUR] })));
    for (let i = 0; i < 4; i++) {
      await h2.m.refresh('claude-work');
      await advance(31 * SEC);
    }
    h2.m.ingestRateLimitEvent('claude-work', { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.4, resetsAt: epochS(T0 + 3 * DAY) } } });
    await h2.m.refresh('claude-work');
    expect(h2.state('claude-work')!.snapshot!.error).toBeUndefined();
  });
});

describe('disconnected accounts', () => {
  it('does not poll needs_signin / error accounts; becoming ready starts polling', async () => {
    const accounts = [account('claude', { status: 'needs_signin' }), account('claude-work', { status: 'error' }), account('claude-client')];
    const h = setup({ accounts });
    h.m.start();
    await advance(HOUR);
    expect([h.calls('claude'), h.calls('claude-work'), h.calls('claude-client')]).toEqual([0, 0, 6]);   // 0:04, 10:04 … 50:04
    expect(h.state('claude')!.nextProbeAt).toBeUndefined();
    accounts[0] = { ...accounts[0]!, status: 'ready' };
    h.m.syncAccounts();
    await advance(0);
    expect(h.calls('claude')).toBe(1);
  });
});

describe("'changed' emission", () => {
  it('emits at most once per 250 ms and always delivers the final state', async () => {
    const h = setup({ accounts: [account('claude')] });
    const ev = (u: number) => ({ status: 'allowed', unifiedWindows: { five_hour: { utilization: u, resetsAt: epochS(T0 + HOUR) } } });
    const emitTimes: number[] = [];
    h.m.on('changed', () => emitTimes.push(Date.now()));
    h.m.markActive('claude', true);
    await advance(0);
    await flushEmits();
    h.emits.length = 0;
    emitTimes.length = 0;
    h.m.ingestRateLimitEvent('claude', ev(0.1));
    await advance(0);
    expect(h.emits).toHaveLength(1);                                   // leading edge: the first change goes out at once
    for (const u of [0.2, 0.3, 0.4, 0.5]) {
      await advance(40);
      h.m.ingestRateLimitEvent('claude', ev(u));
      expect(h.emits).toHaveLength(1);
    }
    await advance(EMIT_THROTTLE_MS);
    expect(h.emits).toHaveLength(2);                                   // trailing edge: exactly one more, with the final state
    expect(emitTimes[1]! - emitTimes[0]!).toBe(EMIT_THROTTLE_MS);
    expect(lastEmit(h)![0]!.snapshot!.windows[0]!.usedPct).toBe(50);
    expect(lastEmit(h)).toEqual(h.m.getAll());
    await advance(10 * EMIT_THROTTLE_MS);
    expect(h.emits).toHaveLength(2);
  });

  it('emits probing: true while a probe runs', async () => {
    const h = setup({ accounts: [account('claude')] });
    const d = deferred<ProbeResult>();
    h.setProbe(() => d.promise);
    h.m.start();
    await advance(2 * SEC);
    await flushEmits();
    expect(lastEmit(h)).toEqual([{ accountId: 'claude', probing: true }]);
    d.resolve(ok());                                                   // settles at T0 + 2.25 s
    await flushEmits();
    const endedAt = T0 + 2 * SEC + EMIT_THROTTLE_MS;
    expect(lastEmit(h)![0]).toMatchObject({ probing: false, snapshot: { source: 'probe', observedAt: endedAt }, nextProbeAt: endedAt + 10 * MIN });
  });

  it('does not emit when nothing visible changed, and survives a throwing listener', async () => {
    const h = setup({ accounts: [account('claude')] });
    h.m.start();
    await advance(5 * SEC);
    const n = h.emits.length;
    h.m.boostCandidates([]);
    h.m.getAll();
    h.m.syncAccounts();
    h.m.markActive('claude', false);
    h.m.ingestRateLimitEvent('claude', { status: 'allowed' });
    await advance(SEC);
    expect(h.emits).toHaveLength(n);

    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.m.on('changed', () => { throw new Error('listener'); });
    await advance(MANUAL_REFRESH_SPACING_MS);
    await h.m.refresh('claude');
    await advance(SEC);
    expect(err).toHaveBeenCalled();
    expect(h.emits.length).toBeGreaterThan(n);
    await advance(10 * MIN);
    expect(h.calls('claude')).toBe(3);
  });
});

describe('stop / start', () => {
  it('stop() clears every timer; nothing is probed or emitted afterwards; start() resumes', async () => {
    const h = setup();
    h.m.start();
    h.m.boostCandidates(['claude-work']);
    await advance(5 * SEC);
    h.m.stop();
    expect(vi.getTimerCount()).toBe(0);
    const calls = h.probe.mock.calls.length;
    const emits = h.emits.length;
    await advance(2 * HOUR);
    h.m.ingestRateLimitEvent('claude', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: epochS(T0 + 3 * HOUR) } } });
    await advance(SEC);
    expect(h.probe.mock.calls.length).toBe(calls);
    expect(h.emits.length).toBe(emits);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.state('claude')!).toMatchObject({ snapshot: { source: 'live' } });
    expect(h.m.getAll().every((s) => s.nextProbeAt === undefined)).toBe(true);

    h.m.start();
    h.m.start();
    await advance(5 * SEC);
    expect(h.probe.mock.calls.length).toBe(calls + 1);                // claude-work; claude has live data from a second ago
    expect(h.calls('claude-work')).toBe(2);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 2 * HOUR + 5 * SEC + 10 * MIN);
    expect(h.emits.length).toBeGreaterThan(emits);
  });

  it('a probe that finishes after stop() updates the state silently', async () => {
    const h = setup({ accounts: [account('claude')] });
    const d = deferred<ProbeResult>();
    h.setProbe(() => d.promise);
    h.m.start();
    await advance(2 * SEC);
    h.m.stop();
    const emits = h.emits.length;
    d.resolve(ok());
    await advance(0);
    await advance(HOUR);
    expect(h.state('claude')!).toMatchObject({ probing: false, snapshot: { source: 'probe' } });
    expect(h.emits.length).toBe(emits);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('accounts added and removed at runtime', () => {
  it('a new account gets its cache and a probe; a removed account drops out and is no longer probed', async () => {
    const accounts = [account('claude'), account('claude-work')];
    const h = setup({ accounts });
    h.m.start();
    await advance(5 * SEC);
    accounts.push(account('claude-ops'));
    h.m.syncAccounts();
    expect(h.readCached).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'claude-ops' }));
    expect(h.state('claude-ops')!.nextProbeAt).toBe(T0 + 7 * SEC);
    await advance(2 * SEC);
    expect(h.calls('claude-ops')).toBe(1);

    accounts.splice(1, 1);                                             // claude-work removed, nobody tells the monitor
    await advance(10 * MIN);                                           // claude-work's own timer finds it gone
    expect(h.calls('claude-work')).toBe(1);
    expect(h.m.getAll().map((s) => s.accountId)).toEqual(['claude', 'claude-ops']);
    await flushEmits();
    expect(lastEmit(h)!.map((s) => s.accountId)).toEqual(['claude', 'claude-ops']);
    expect(vi.getTimerCount()).toBe(2);                                // one wake-up per remaining account
  });

  it('a new account with a fresh cache is still probed after 2 s (only a probe fills its models and identity)', async () => {
    const accounts = [account('claude')];
    const fresh: UsageSnapshot = { accountId: 'claude-work', source: 'cache', observedAt: T0 - MIN,
      windows: [{ key: 'seven_day', label: 'Weekly', usedPct: 40, resetsAt: T0 + 2 * DAY }] };
    const h = setup({ accounts, cached: { claude: { ...fresh, accountId: 'claude' }, 'claude-work': fresh } });
    h.m.start();
    await advance(0);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 - MIN + 10 * MIN);        // at start a fresh cache still defers the probe
    accounts.push(account('claude-work'));                                   // e.g. imported during onboarding
    h.m.syncAccounts();
    await advance(0);
    expect(h.state('claude-work')).toMatchObject({ snapshot: { source: 'cache' }, nextProbeAt: T0 + 2 * SEC });
    await advance(2 * SEC);
    expect(h.calls('claude-work')).toBe(1);
    expect(h.calls('claude')).toBe(0);
    expect(h.state('claude-work')!.nextProbeAt).toBe(T0 + 2 * SEC + 10 * MIN);   // later probes follow the idle interval again
  });

  it('an account removed and added back joins its running probe and keeps the 3 minute spacing', async () => {
    const accounts = [account('claude')];
    const h = setup({ accounts });
    const d = deferred<ProbeResult>();
    h.setProbe(() => d.promise);
    h.m.start();
    await advance(2 * SEC);
    expect(h.calls('claude')).toBe(1);
    accounts.length = 0;
    h.m.syncAccounts();
    accounts.push(account('claude'));
    h.m.syncAccounts();
    expect(h.state('claude')!.probing).toBe(true);
    const r = h.m.refresh('claude');
    await advance(10 * SEC);
    expect(h.calls('claude')).toBe(1);
    d.resolve(ok());
    const [s] = await r;
    expect(s).toMatchObject({ probing: false, snapshot: { source: 'probe', observedAt: T0 + 12 * SEC } });

    h.setProbe(() => ok());
    accounts.length = 0;
    h.m.syncAccounts();
    accounts.push(account('claude'));
    h.m.syncAccounts();
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 2 * SEC + MIN_PROBE_SPACING_MS);
  });

  it('drops the result of a probe for an account removed meanwhile', async () => {
    const accounts = [account('claude')];
    const h = setup({ accounts });
    const d = deferred<ProbeResult>();
    h.setProbe(() => d.promise);
    const r = h.m.refresh('claude');
    accounts.length = 0;
    h.m.syncAccounts();
    d.resolve(ok());
    expect(await r).toEqual([]);
    accounts.push(account('claude'));
    expect(h.m.getAll()).toEqual([{ accountId: 'claude', probing: false }]);
  });
});

describe('injected clock and scheduler', () => {
  it('uses now() and setTimer() instead of the globals', async () => {
    vi.useRealTimers();
    let clock = T0 + 5 * DAY;
    const queue: { cb: () => void; at: number; done: boolean }[] = [];
    const setTimer = ((cb: () => void, ms: number) => {
      const t = { cb, at: clock + ms, done: false };
      queue.push(t);
      return t;
    }) as unknown as typeof setTimeout;
    const flush = () => new Promise<void>((r) => setImmediate(r));
    const runUntil = async (t: number) => {
      for (;;) {
        const next = queue.filter((q) => !q.done && q.at <= t).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        clock = Math.max(clock, next.at);
        next.done = true;
        next.cb();                                                     // cancelled timers fire too: tokens must ignore them
        await flush();
      }
      clock = t;
    };
    const probe = vi.fn(async () => ok(usageResponse({ five: [10, clock + HOUR] })));
    const emits: AccountUsageState[][] = [];
    const settings = defaultSettings('/Users/alex', () => false);
    const m = new UsageMonitor({ accounts: () => [account('claude')], probe, readCached: async () => undefined,
      settings: () => settings, now: () => clock, setTimer });
    monitors.push(m);
    m.on('changed', (s: AccountUsageState[]) => emits.push(s));
    m.start();
    await flush();
    await runUntil(T0 + 5 * DAY + 25 * MIN);
    expect(probe).toHaveBeenCalledTimes(3);
    expect(m.getAll()[0]!.nextProbeAt).toBe(T0 + 5 * DAY + 2 * SEC + 30 * MIN);
    expect(m.getAll()[0]!.snapshot!.observedAt).toBe(T0 + 5 * DAY + 2 * SEC + 20 * MIN);
    expect(emits.length).toBeGreaterThan(0);
    m.stop();
  });
});

describe('helpers', () => {
  it('needsCandidateBoost: warning, five_hour >= 80 %, seven_day >= 90 % (windows not reset)', () => {
    const win = (key: 'five_hour' | 'seven_day' | 'seven_day_opus', usedPct: number, resetsAt: number | null = T0 + HOUR) =>
      ({ key, label: '', usedPct, resetsAt });
    const st = (windows: ReturnType<typeof win>[], warning?: AccountUsageState['warning']): AccountUsageState =>
      ({ accountId: 'claude', probing: false, snapshot: { accountId: 'claude', windows, observedAt: T0, source: 'live' }, ...(warning ? { warning } : {}) });
    expect(needsCandidateBoost(undefined, T0)).toBe(false);
    expect(needsCandidateBoost(st([win('five_hour', 79.9), win('seven_day', 89)]), T0)).toBe(false);
    expect(needsCandidateBoost(st([win('five_hour', 80)]), T0)).toBe(true);
    expect(needsCandidateBoost(st([win('seven_day', 90)]), T0)).toBe(true);
    expect(needsCandidateBoost(st([win('seven_day_opus', 99)]), T0)).toBe(false);
    expect(needsCandidateBoost(st([win('five_hour', 95, T0 - 1)]), T0)).toBe(false);
    const warning = { accountId: 'claude', kind: 'seven_day' as const, usedPct: 60, resetsAt: T0 + DAY, observedAt: T0 };
    expect(needsCandidateBoost(st([], warning), T0)).toBe(true);
    expect(needsCandidateBoost(st([], warning), T0 + DAY)).toBe(false);
  });

  it('snapshotFromCachedUsage requires a matching accountUuid (TF 4.3)', () => {
    const cached = { fetchedAtMs: T0 - 7 * MIN, accountUuid: 'uuid-a', utilization: usageResponse({ extra: true }).rate_limits };
    expect(snapshotFromCachedUsage('claude', cached, 'uuid-a')).toMatchObject({
      accountId: 'claude', source: 'cache', observedAt: T0 - 7 * MIN, extraUsageEnabled: true,
      windows: [{ key: 'five_hour', usedPct: 12 }, { key: 'seven_day', usedPct: 40 }],
    });
    expect(snapshotFromCachedUsage('claude', cached, 'uuid-b')).toBeUndefined();
    expect(snapshotFromCachedUsage('claude', cached, undefined)).toBeUndefined();
    expect(snapshotFromCachedUsage('claude', undefined, 'uuid-a')).toBeUndefined();
    expect(snapshotFromCachedUsage('claude', { ...cached, fetchedAtMs: Number.NaN }, 'uuid-a')).toBeUndefined();
  });

  it('snapshotFromGetUsage tolerates rate_limits:null and odd bodies', () => {
    expect(snapshotFromGetUsage('claude', { subscription_type: null, rate_limits_available: false, rate_limits: null }, T0))
      .toEqual({ accountId: 'claude', windows: [], observedAt: T0, source: 'probe' });
    expect(snapshotFromGetUsage('claude', null as unknown as GetUsageResponse, T0, { subscriptionType: 'pro', source: 'cache' }))
      .toEqual({ accountId: 'claude', windows: [], observedAt: T0, source: 'cache', subscriptionType: 'pro' });
  });
});

describe('Grok accounts with Grok off (ARCHITECTURE §2e, §5.7; no grokProbes: no grok found): listed, never probed', () => {
  it('a Grok account keeps an entry and takes blocks, but is never cache-read, probed, refreshed or boosted', async () => {
    const grok = account('grok-team', { provider: 'grok' });
    const grokDefault = account('grok', { provider: 'grok', configDir: null });
    const h = setup({ accounts: [account('claude'), grok, grokDefault] });
    h.m.start();
    await advance(0);
    expect(h.readCached.mock.calls.map(([a]) => a.id)).toEqual(['claude']);
    expect(lastEmit(h)!.map((s) => s.accountId)).toEqual(['claude', 'grok-team', 'grok']);
    expect(h.state('grok-team')).toEqual({ accountId: 'grok-team', probing: false });   // no nextProbeAt: nothing scheduled

    await advance(HOUR);
    expect(h.calls('claude')).toBeGreaterThan(0);
    expect([h.calls('grok-team'), h.calls('grok')]).toEqual([0, 0]);

    await h.m.refresh('grok-team');
    await h.m.refresh();
    h.m.boostCandidates(['grok-team', 'grok']);
    await advance(HOUR);
    expect([h.calls('grok-team'), h.calls('grok')]).toEqual([0, 0]);
    expect(h.readCached.mock.calls.map(([a]) => a.id)).toEqual(['claude']);

    const block: LimitBlock = { accountId: 'grok-team', kind: 'seven_day', scope: 'account', resetsAt: Date.now() + DAY, observedAt: Date.now() };
    h.m.ingestBlock(block);
    expect(h.state('grok-team')!.block).toEqual(block);
    expect(h.calls('grok-team')).toBe(0);
  });
});
