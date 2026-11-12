// Adversarial cases for UsageMonitor (review pass): stop() with hanging probes, refresh spam, active accounts under every trigger,
// backoff on boosted accounts, block expiry follow-ups, runtime removal, settings re-reads, and a clock that sleeps or jumps
// (macOS timers do not run while the machine sleeps, so wall-clock deadlines must be re-checked).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountUsageState, AppSettings, UsageSnapshot } from '@shared/models';
import type { GetUsageResponse } from '@shared/protocol';
import type { ProbeResult } from '../../../../src/main/claude/probe';
import { defaultSettings } from '../../../../src/main/settings';
import {
  BOOST_INTERVAL_MS, EMIT_THROTTLE_MS, MANUAL_REFRESH_SPACING_MS, MAX_BACKOFF_MS, MAX_WAKE_DELAY_MS, MIN_PROBE_SPACING_MS,
  PROBE_WATCHDOG_MS, RESET_PROBE_DELAY_MS, UsageMonitor,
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
    origins: [{ kind: 'discoveredDir' }], appOwned: false, identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
    tierWeight: 1, addedAt: T0 - DAY, monogram: 'CL', ...over,
  };
}

function usage(five: [number, number | null], week: [number, number | null] = [40, T0 + 3 * DAY]): GetUsageResponse {
  const win = (w: [number, number | null]) => ({ utilization: w[0], resets_at: w[1] === null ? null : iso(w[1]) });
  return { subscription_type: 'max', rate_limits_available: true,
    rate_limits: { five_hour: win(five), seven_day: win(week) } as GetUsageResponse['rate_limits'] };
}
const ok = (u: GetUsageResponse = usage([12, T0 + 4 * HOUR])): ProbeResult => ({ ok: true, durationMs: 5, usage: u });
const fail: ProbeResult = { ok: false, durationMs: 1, error: 'offline' };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const monitors: UsageMonitor[] = [];

function setup(accounts: Account[] = [account('claude')]) {
  const settings = defaultSettings('/Users/alex', () => false);
  let impl: (a: Account) => ProbeResult | Promise<ProbeResult> = () => ok();
  const probe = vi.fn(async (a: Account) => impl(a));
  const m = new UsageMonitor({ accounts: () => accounts, probe, readCached: async () => undefined, settings: () => settings });
  monitors.push(m);
  const emits: AccountUsageState[][] = [];
  const emitTimes: number[] = [];
  m.on('changed', (s: AccountUsageState[]) => { emits.push(s); emitTimes.push(Date.now()); });
  return {
    m, accounts, settings, probe, emits, emitTimes,
    setProbe: (fn: (a: Account) => ProbeResult | Promise<ProbeResult>) => { impl = fn; },
    calls: (id: string) => probe.mock.calls.filter(([a]) => a.id === id).length,
    state: (id: string) => m.getAll().find((s) => s.accountId === id),
  };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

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

describe('stop() and hanging probes', () => {
  it('a refresh pending across stop(), and one made after stop(), still settle through the watchdog; no timer outlives it', async () => {
    const h = setup();
    h.setProbe(() => new Promise<ProbeResult>(() => { /* never settles */ }));
    h.m.start();
    await advance(2 * SEC);                                            // the scheduled probe hangs
    expect(h.calls('claude')).toBe(1);
    let before: AccountUsageState[] | undefined;
    void h.m.refresh('claude').then((s) => { before = s; });          // joins the hanging probe
    h.m.stop();
    let after: AccountUsageState[] | undefined;
    void h.m.refresh('claude').then((s) => { after = s; });           // joins it too
    expect(vi.getTimerCount()).toBe(1);                                // only the probe's watchdog
    await advance(PROBE_WATCHDOG_MS);
    expect(before).toEqual([{ accountId: 'claude', probing: false, lastProbeError: 'usage probe timed out after 60 s' }]);
    expect(after).toEqual(before);
    expect(h.calls('claude')).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refresh() after stop() arms only a watchdog that ends with the probe', async () => {
    const h = setup();
    h.m.start();
    await advance(5 * SEC);
    h.m.stop();
    const d = deferred<ProbeResult>();
    h.setProbe(() => d.promise);
    await advance(MANUAL_REFRESH_SPACING_MS);
    const r = h.m.refresh('claude');
    expect(vi.getTimerCount()).toBe(1);
    d.resolve(ok());
    await r;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('refresh spam', () => {
  it('50 refresh calls in a burst start one probe per account and resolve with the same states', async () => {
    const h = setup([account('claude'), account('claude-work')]);
    const d = deferred<ProbeResult>();
    h.setProbe(() => d.promise);
    const all = Array.from({ length: 50 }, (_, i) => (i % 2 ? h.m.refresh('claude') : h.m.refresh()));
    expect(h.probe).toHaveBeenCalledTimes(2);
    d.resolve(ok());
    const results = await Promise.all(all);
    for (const r of results) expect(r).toEqual(results[0]);
    for (let i = 0; i < 29; i++) {
      await advance(SEC);
      await h.m.refresh();
    }
    expect(h.probe).toHaveBeenCalledTimes(2);
    await advance(SEC);
    await h.m.refresh();
    expect(h.probe).toHaveBeenCalledTimes(4);
  });
});

describe('active accounts', () => {
  it('are never polled automatically, whatever else happens, until a follow-up is due', async () => {
    const h = setup([account('claude')]);
    h.setProbe(() => fail);
    h.m.markActive('claude', true);
    h.m.start();
    for (let i = 0; i < 48; i++) {
      h.m.boostCandidates(['claude']);
      h.settings.idlePollMinutes = [1, 3, 10][i % 3]!;
      h.m.syncAccounts();
      h.m.ingestRateLimitEvent('claude', { status: i % 2 ? 'allowed' : 'allowed_warning', rateLimitType: 'five_hour',
        utilization: 0.9, resetsAt: epochS(Date.now() + 2 * HOUR),
        unifiedWindows: { five_hour: { utilization: 0.9, resetsAt: epochS(Date.now() + 2 * HOUR) } } });
      h.m.getAll();
      await advance(15 * MIN);
    }
    expect(h.probe).not.toHaveBeenCalled();
    expect(h.state('claude')!.nextProbeAt).toBeUndefined();
    // A billing block (credits): no reading lifts it, so only its follow-up is due. (An account block a reading could lift is polled
    // on the idle interval even while active: 'a limited active account is polled on the idle interval' below.)
    h.m.ingestRateLimitEvent('claude', { status: 'rejected', rateLimitType: 'overage', resetsAt: epochS(Date.now() + HOUR),
      isUsingOverage: false });
    const reset = epochS(Date.now() + HOUR) * 1000;
    expect(h.state('claude')!.nextProbeAt).toBe(reset + RESET_PROBE_DELAY_MS);
    await advance(reset + RESET_PROBE_DELAY_MS - Date.now());
    expect(h.probe).toHaveBeenCalledTimes(1);                          // the post-reset follow-up; it fails ...
    await advance(6 * HOUR);
    expect(h.probe).toHaveBeenCalledTimes(1);                          // ... and an active account is not retried
  });
});

describe('backoff', () => {
  it('a failing boosted account backs off 6, 12, 24, 30, 30 min; one success returns to every 3 min', async () => {
    const h = setup();
    h.m.start();
    await advance(2 * SEC);
    h.setProbe(() => fail);
    const starts: number[] = [];
    h.probe.mockImplementation(async () => { starts.push(Date.now()); return fail; });
    for (let i = 0; i < 6; i++) {
      h.m.boostCandidates(['claude']);
      await advance(20 * MIN);
    }
    const gaps = starts.slice(1).map((t, i) => t - starts[i]!);
    expect(gaps.slice(0, 5)).toEqual([6 * MIN, 12 * MIN, 24 * MIN, MAX_BACKOFF_MS, MAX_BACKOFF_MS]);
    h.probe.mockImplementation(async () => { starts.push(Date.now()); return ok(); });
    const n = starts.length;
    h.m.boostCandidates(['claude']);
    await advance(MAX_BACKOFF_MS);                                     // first success still waits out the 30 min backoff ...
    const after = starts.slice(n);
    expect(after[0]! - starts[n - 1]!).toBe(MAX_BACKOFF_MS);
    expect(after.length).toBeGreaterThanOrEqual(4);
    expect(after.slice(1).map((t, i) => t - after[i]!)).toEqual(after.slice(1).map(() => BOOST_INTERVAL_MS));   // ... then every 3 min
    expect(h.state('claude')!.lastProbeError).toBeUndefined();
  });

  it('idlePollMinutes above the 30 minute cap is never shortened by backoff', async () => {
    const h = setup();
    h.settings.idlePollMinutes = 45;
    h.setProbe(() => fail);
    h.m.start();
    await advance(2 * SEC);
    expect(h.state('claude')!.nextProbeAt).toBe(T0 + 2 * SEC + 45 * MIN);
  });
});

describe('block expiry and re-poll', () => {
  it('idle polls before the reset do not cancel the resetsAt + 60 s probe, and the block clears exactly at resetsAt', async () => {
    const h = setup();
    const resetsAt = T0 + 25 * MIN;
    h.setProbe(() => ok(usage([100, resetsAt])));                      // the polls agree: the window is used up
    h.m.start();
    await advance(2 * SEC);
    h.m.ingestBlock({ accountId: 'claude', kind: 'five_hour', scope: 'account', resetsAt, observedAt: Date.now() });
    await advance(resetsAt - 1 - Date.now());
    expect(h.calls('claude')).toBe(3);                                 // 0:02, 10:02, 20:02
    expect(h.state('claude')!.block).toBeDefined();
    await advance(1);
    expect(h.state('claude')!.block).toBeUndefined();
    await advance(EMIT_THROTTLE_MS);
    expect(h.emits.at(-1)![0]!.block).toBeUndefined();
    await advance(RESET_PROBE_DELAY_MS - EMIT_THROTTLE_MS - 1);
    expect(h.calls('claude')).toBe(3);
    await advance(1);
    expect(h.calls('claude')).toBe(4);
    expect(h.state('claude')!.nextProbeAt).toBe(resetsAt + RESET_PROBE_DELAY_MS + 10 * MIN);
  });

  it('a cached 100 % window whose reset passed is followed up once; the same stale answer does not loop', async () => {
    const settings = defaultSettings('/Users/alex', () => false);
    const cached: UsageSnapshot = { accountId: 'claude', source: 'cache', observedAt: T0 - 2 * HOUR,
      windows: [{ key: 'five_hour', label: 'Session', usedPct: 100, resetsAt: T0 - HOUR }] };
    const probe = vi.fn(async () => ok(usage([100, T0 - HOUR])));
    const m = new UsageMonitor({ accounts: () => [account('claude')], probe, readCached: async () => cached, settings: () => settings });
    monitors.push(m);
    m.markActive('claude', true);
    m.start();
    await advance(2 * SEC);
    expect(probe).toHaveBeenCalledTimes(1);                            // the post-reset follow-up of the cached window
    await advance(6 * HOUR);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(m.getAll()[0]!.nextProbeAt).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('disconnected accounts', () => {
  it('an account signed in again is probed soon, not after the backoff its failed manual refreshes built up', async () => {
    const accounts = [account('claude', { status: 'needs_signin' })];
    const h = setup(accounts);
    h.setProbe(() => ({ ok: false, durationMs: 1, error: 'Not logged in' }));
    h.m.start();
    for (let i = 0; i < 4; i++) {
      await h.m.refresh('claude');                                     // the user clicks refresh on a disconnected account
      await advance(MANUAL_REFRESH_SPACING_MS);
    }
    expect(h.calls('claude')).toBe(4);                                 // the last one at 1:30, now backing off 30 min
    await advance(MIN);
    expect(h.calls('claude')).toBe(4);                                 // never polled while disconnected
    let startedAt = 0;
    h.setProbe(() => { startedAt = Date.now(); return ok(); });
    accounts[0] = account('claude');                                   // signed in again at 3:00
    h.m.syncAccounts();
    await advance(MIN_PROBE_SPACING_MS);
    expect(h.calls('claude')).toBe(5);
    expect(startedAt).toBe(T0 + 90 * SEC + MIN_PROBE_SPACING_MS);      // as soon as the 3 min spacing allows
    expect(h.state('claude')!.lastProbeError).toBeUndefined();
    expect(h.state('claude')!.nextProbeAt).toBe(startedAt + 10 * MIN);
  });
});

describe('runtime add / remove', () => {
  it('removing every account leaves no wake-up timers; adding one back schedules exactly one', async () => {
    const accounts = [account('claude'), account('claude-work'), account('claude-client')];
    const h = setup(accounts);
    h.m.start();
    await advance(10 * SEC);
    accounts.length = 0;
    h.m.syncAccounts();
    await advance(EMIT_THROTTLE_MS);
    expect(h.emits.at(-1)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    await advance(DAY);
    expect(h.probe).toHaveBeenCalledTimes(3);
    accounts.push(account('claude-work'));
    h.m.syncAccounts();
    await advance(EMIT_THROTTLE_MS);
    expect(vi.getTimerCount()).toBe(1);
    await advance(3 * SEC);
    expect(h.calls('claude-work')).toBe(2);
  });
});

describe('settings and emits', () => {
  it('syncAccounts() after a warnThresholdPct change emits the new warning state', async () => {
    const h = setup();
    h.setProbe(() => ok(usage([80, T0 + 2 * HOUR])));
    h.m.start();
    await advance(2 * SEC + EMIT_THROTTLE_MS);
    expect(h.emits.at(-1)![0]!.warning).toBeUndefined();
    h.settings.warnThresholdPct = 75;
    h.m.syncAccounts();
    await advance(EMIT_THROTTLE_MS);
    expect(h.emits.at(-1)![0]!.warning).toMatchObject({ kind: 'five_hour', usedPct: 80 });
    expect(h.emits.at(-1)).toEqual(h.m.getAll());
  });

  it('consecutive emits are at least 250 ms apart across bursts on several accounts', async () => {
    const h = setup([account('claude'), account('claude-work')]);
    h.m.start();
    for (let i = 0; i < 200; i++) {
      h.m.ingestRateLimitEvent(i % 2 ? 'claude' : 'claude-work', { status: 'allowed',
        unifiedWindows: { five_hour: { utilization: (i % 100) / 100, resetsAt: epochS(T0 + 3 * HOUR) } } });
      await advance(i % 7 === 0 ? 300 : 37);
    }
    await advance(EMIT_THROTTLE_MS);
    const gaps = h.emitTimes.slice(1).map((t, i) => t - h.emitTimes[i]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(EMIT_THROTTLE_MS);
    expect(h.emits.at(-1)).toEqual(h.m.getAll());
  });
});

describe('re-entrancy (the index.ts wiring loops back into the monitor)', () => {
  it('a probe callback that syncs accounts (AccountService.applyProbeResult -> changed -> syncAccounts) keeps a single flight', async () => {
    const accounts = [account('claude'), account('claude-work')];
    const h = setup(accounts);
    let inFlight = 0;
    let maxInFlight = 0;
    h.setProbe(async (a) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      h.m.syncAccounts();                                              // synchronously, while the monitor starts this probe
      void h.m.refresh(a.id);                                          // joins itself
      await Promise.resolve();
      h.m.syncAccounts();                                              // and again when the result is merged
      inFlight -= 1;
      return ok();
    });
    h.m.start();
    await advance(2 * HOUR);
    expect(maxInFlight).toBe(1);
    expect(h.calls('claude')).toBe(12);                                // 0:02, 10:02 … 1:50:02
    expect(h.calls('claude-work')).toBe(12);
  });

  it("a 'changed' listener that calls getAll() / syncAccounts() does not start an emit loop", async () => {
    const h = setup([account('claude'), account('claude-work')]);
    h.m.on('changed', () => { h.m.getAll(); h.m.syncAccounts(); });
    h.m.start();
    await advance(10 * SEC);
    const n = h.emits.length;
    await advance(9 * MIN);                                            // nothing happens in between polls
    expect(h.emits.length).toBe(n);
    expect(h.emits.at(-1)).toEqual(h.m.getAll());
  });

  it('an account removed and re-added from inside its own probe keeps one flight and applies the result', async () => {
    const accounts = [account('claude')];
    const h = setup(accounts);
    h.setProbe(async () => {
      accounts.length = 0;
      h.m.syncAccounts();
      accounts.push(account('claude'));
      h.m.syncAccounts();
      return ok(usage([55, T0 + 2 * HOUR]));
    });
    const [s] = await h.m.refresh('claude');
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(s).toMatchObject({ probing: false, snapshot: { source: 'probe', windows: [{ key: 'five_hour', usedPct: 55 }, { key: 'seven_day' }] } });
  });
});

// ---- injected clock + scheduler: sleep and clock jumps -----------------------------------------------------------

/** A scheduler on a monotonic timeline that, like macOS timers, does not advance while the machine sleeps. */
function sleepyWorld(start: number) {
  let wall = start;
  let mono = 0;
  const queue: { cb: () => void; at: number; done: boolean }[] = [];
  const setTimer = ((cb: () => void, ms: number) => {
    const t = { cb, at: mono + ms, done: false };
    queue.push(t);
    return t;
  }) as unknown as typeof setTimeout;
  const flush = () => new Promise<void>((r) => setImmediate(r));
  return {
    now: () => wall,
    setTimer,
    pending: () => queue.filter((q) => !q.done).length,
    /** The machine sleeps: wall time passes, no timer runs and the monotonic clock stands still. */
    sleep: (ms: number) => { wall += ms; },
    /** The wall clock is set back or forward without time passing. */
    jump: (ms: number) => { wall += ms; },
    /** Awake time passes: timers run in order. */
    run: async (ms: number) => {
      const end = mono + ms;
      for (;;) {
        const next = queue.filter((q) => !q.done && q.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        wall += next.at - mono;
        mono = next.at;
        next.done = true;
        next.cb();
        await flush();
      }
      wall += end - mono;
      mono = end;
    },
  };
}

describe('clock that sleeps or jumps (injected now + setTimer)', () => {
  function sleepySetup(w: ReturnType<typeof sleepyWorld>, accounts = [account('claude')]) {
    const settings: AppSettings = defaultSettings('/Users/alex', () => false);
    const probe = vi.fn(async (_a: Account) => ok(usage([10, w.now() + 4 * HOUR])));
    const emits: AccountUsageState[][] = [];
    const m = new UsageMonitor({ accounts: () => accounts, probe, readCached: async () => undefined as UsageSnapshot | undefined,
      settings: () => settings, now: w.now, setTimer: w.setTimer });
    monitors.push(m);
    m.on('changed', (s: AccountUsageState[]) => emits.push(s));
    return { m, probe, emits };
  }

  beforeEach(() => { vi.useRealTimers(); });

  it('after a long sleep, the block clears and the post-reset probe runs within MAX_WAKE_DELAY_MS of waking', async () => {
    const w = sleepyWorld(T0);
    const { m, probe, emits } = sleepySetup(w);
    m.markActive('claude', true);
    m.start();
    await w.run(10 * SEC);
    const resetsAt = T0 + 5 * HOUR;
    // A billing block: no reading lifts it, so the active account gets no idle polls before it (an account block would, TF 4.5).
    m.ingestBlock({ accountId: 'claude', kind: 'unknown', scope: 'billing', resetsAt, observedAt: w.now() });
    await w.run(HOUR);
    expect(emits.at(-1)![0]!.block).toMatchObject({ resetsAt });
    w.sleep(10 * HOUR);                                                // lid closed past the reset
    await w.run(MAX_WAKE_DELAY_MS + RESET_PROBE_DELAY_MS + EMIT_THROTTLE_MS);
    expect(emits.at(-1)![0]!.block).toBeUndefined();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('after a long sleep, an idle account is probed within MAX_WAKE_DELAY_MS of waking', async () => {
    const w = sleepyWorld(T0);
    const { m, probe } = sleepySetup(w);
    m.start();
    await w.run(10 * SEC);
    expect(probe).toHaveBeenCalledTimes(1);
    w.sleep(8 * HOUR);
    await w.run(MAX_WAKE_DELAY_MS);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(w.pending()).toBeLessThanOrEqual(2);                        // one wake-up (+ at most one emit)
  });

  it('a wall clock set back an hour does not stall polling for that hour', async () => {
    const w = sleepyWorld(T0);
    const { m, probe } = sleepySetup(w);
    m.start();
    await w.run(10 * SEC);
    expect(probe).toHaveBeenCalledTimes(1);
    w.jump(-HOUR);
    await w.run(10 * MIN + 2 * MAX_WAKE_DELAY_MS);
    expect(probe).toHaveBeenCalledTimes(2);                            // not an hour later, when the wall clock is back at T0
    await w.run(HOUR - 20 * MIN);
    expect(probe.mock.calls.length).toBeGreaterThanOrEqual(5);         // every 10 min again
  });

  it('never touches the global clock or timers when both are injected', async () => {
    const w = sleepyWorld(T0);
    const used: string[] = [];
    const spies = [
      vi.spyOn(Date, 'now').mockImplementation(() => { used.push('Date.now'); return T0; }),
      vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => { used.push('setTimeout'); return undefined; }) as never),
      vi.spyOn(globalThis, 'clearTimeout').mockImplementation((() => { used.push('clearTimeout'); }) as never),
    ];
    const { m, probe, emits } = sleepySetup(w, [account('claude'), account('claude-work')]);
    m.start();
    m.boostCandidates(['claude-work']);
    m.ingestBlock({ accountId: 'claude', kind: 'five_hour', scope: 'account', resetsAt: T0 + 20 * MIN, observedAt: T0 });
    m.markActive('claude', true);
    await w.run(HOUR);
    m.syncAccounts();
    await m.refresh();
    m.stop();
    for (const s of spies) s.mockRestore();
    expect(used).toEqual([]);
    expect(probe.mock.calls.length).toBeGreaterThan(5);
    expect(emits.length).toBeGreaterThan(0);
    for (const s of m.getAll()) expect(s.snapshot!.observedAt).toBeGreaterThan(T0);
    expect(MIN_PROBE_SPACING_MS).toBe(3 * MIN);
  });
});
