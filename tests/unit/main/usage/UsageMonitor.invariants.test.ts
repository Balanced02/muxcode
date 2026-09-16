// Seeded random operation sequences against UsageMonitor (fake timers, fake probe). Checks the polling invariants of TF 4.7 that
// every scenario test relies on: per-account spacing, single flight, no automatic probes of disconnected accounts, no timer leaks,
// emits at least 250 ms apart and never while stopped, nextProbeAt never inside the 3 min spacing, and a final 'changed' that matches
// getAll(). Some steps move the wall clock ahead without running timers, as a sleeping Mac does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountStatus, AccountUsageState, LimitBlock } from '@shared/models';
import type { ProbeResult } from '../../../../src/main/claude/probe';
import { defaultSettings } from '../../../../src/main/settings';
import {
  EMIT_THROTTLE_MS, MANUAL_REFRESH_SPACING_MS, MAX_WAKE_DELAY_MS, MIN_PROBE_SPACING_MS, PROBE_WATCHDOG_MS, UsageMonitor,
} from '../../../../src/main/usage/UsageMonitor';

const T0 = Date.UTC(2026, 8, 16, 12, 0, 0);
const SEC = 1_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const IDS = ['claude', 'claude-work', 'claude-client', 'claude-ops'];

function account(id: string, status: AccountStatus = 'ready'): Account {
  return {
    id, alias: id, color: '#D97757', configDir: id === 'claude' ? null : `/Users/alex/.${id}`, origins: [{ kind: 'discoveredDir' }],
    appOwned: false, identity: { email: 'alex@example.com' }, kind: 'personal', status,
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: T0, monogram: 'CL',
  };
}

/** Park–Miller LCG: deterministic per seed, independent of the mocked Math.random. */
function rng(seed: number) {
  let s = seed % 2147483647 || 1;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
}

const iso = (ms: number) => new Date(ms).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('UsageMonitor invariants under random operations', () => {
  for (const seed of [1, 7, 42, 1234, 99991]) {
    it(`seed ${seed}`, async () => {
      const r = rng(seed);
      vi.spyOn(Math, 'random').mockImplementation(() => r.next());
      const accounts = IDS.map((id) => account(id));
      const settings = defaultSettings('/Users/alex', () => false);
      let manual = false;
      let hangNext = false;
      const starts = new Map<string, { at: number; manual: boolean }[]>();
      const inFlight = new Map<string, number>();
      /** Hanging probes still running, by account: their start on the monotonic timeline (wall time minus slept time). */
      const hanging = new Map<string, number[]>();
      let slept = 0;
      const mono = () => Date.now() - slept;
      const violations: string[] = [];

      const probe = async (a: Account): Promise<ProbeResult> => {
        const now = Date.now();
        const list = starts.get(a.id) ?? [];
        list.push({ at: now, manual });
        starts.set(a.id, list);
        if (!manual && (a.status === 'needs_signin' || a.status === 'error')) violations.push(`auto probe of ${a.status} ${a.id} at ${now - T0}`);
        // Single flight: no second probe while one runs, except beside a hanging probe the 60 s watchdog already gave up on
        // (documented: the monitor cannot stop an injected probe; probeAccount's own 20 s timeout keeps real probes under it).
        const abandoned = (hanging.get(a.id) ?? []).filter((t) => mono() - t >= PROBE_WATCHDOG_MS).length;
        const running = (inFlight.get(a.id) ?? 0) + 1;
        inFlight.set(a.id, running);
        if (running - abandoned > 1) violations.push(`${running} probes of ${a.id} at ${now - T0}`);
        const outcome = r.next();
        const hang = hangNext;
        hangNext = false;
        return new Promise<ProbeResult>((resolve, reject) => {
          const done = () => inFlight.set(a.id, inFlight.get(a.id)! - 1);
          if (hang) {                                                   // settles only long after the watchdog gave up
            const startedAt = mono();
            hanging.set(a.id, [...(hanging.get(a.id) ?? []), startedAt]);
            setTimeout(() => {
              done();
              hanging.set(a.id, hanging.get(a.id)!.filter((t) => t !== startedAt));
              resolve({ ok: false, durationMs: 1 });
            }, PROBE_WATCHDOG_MS + 30 * SEC);
            return;
          }
          setTimeout(() => {
            done();
            if (outcome < 0.15) resolve({ ok: false, durationMs: 1, error: 'offline' });
            else if (outcome < 0.2) reject(new Error('spawn failed'));
            else {
              const t = Date.now();
              resolve({ ok: true, durationMs: 1, usage: { subscription_type: 'max', rate_limits_available: true, rate_limits: {
                five_hour: { utilization: r.int(101), resets_at: r.next() < 0.2 ? null : iso(t + r.int(6 * HOUR) - HOUR) },
                seven_day: { utilization: r.int(101), resets_at: iso(t + r.int(7 * 24 * HOUR)) },
              } } });
            }
          }, r.int(3 * SEC));
        });
      };

      const m = new UsageMonitor({ accounts: () => accounts, probe, readCached: async () => undefined, settings: () => settings });
      const emits: AccountUsageState[][] = [];
      const emitTimes: number[] = [];
      let stopped = false;
      m.on('changed', (s: AccountUsageState[]) => {
        emits.push(s);
        emitTimes.push(Date.now());
        if (stopped) violations.push(`emit while stopped at ${Date.now() - T0}`);
      });
      m.start();
      const flightsNow = () => [...inFlight.values()].reduce((a, b) => a + b, 0);

      for (let step = 0; step < 400; step++) {
        const op = r.next();
        const id = r.pick(IDS);
        if (op < 0.3) {
          await vi.advanceTimersByTimeAsync(r.int(12 * MIN));
        } else if (op < 0.4) {
          m.markActive(id, r.next() < 0.5);
        } else if (op < 0.46) {
          m.boostCandidates(IDS.filter(() => r.next() < 0.4));
        } else if (op < 0.54) {
          const kind = r.pick(['five_hour', 'seven_day', 'unknown', 'seven_day_opus'] as const);
          const resetsAt = r.next() < 0.3 ? null : Date.now() + r.int(3 * HOUR) - 10 * MIN;
          m.ingestBlock({ accountId: id, kind, scope: kind === 'seven_day_opus' ? 'model' : 'account', resetsAt, observedAt: Date.now() } as LimitBlock);
        } else if (op < 0.62) {
          const status = r.pick(['allowed', 'allowed_warning', 'rejected']);
          const reset = Math.round((Date.now() + r.int(4 * HOUR)) / 1000);
          m.ingestRateLimitEvent(id, { type: 'rate_limit_event', rate_limit_info: { status, rateLimitType: 'five_hour', resetsAt: reset,
            utilization: r.next(), isUsingOverage: false, unifiedWindows: { five_hour: { utilization: r.next(), resetsAt: reset } } } });
        } else if (op < 0.7) {
          manual = true;
          void m.refresh(r.next() < 0.5 ? id : undefined);
          manual = false;
        } else if (op < 0.78) {
          const i = IDS.indexOf(id);
          const at = accounts.findIndex((a) => a.id === id);
          if (at >= 0) accounts[at] = account(id, r.pick(['ready', 'ready', 'needs_signin', 'error', 'plaintext_credentials'] as const));
          else accounts.splice(Math.min(i, accounts.length), 0, account(id));
          if (r.next() < 0.5) m.syncAccounts();                          // otherwise the next call or wake-up notices
        } else if (op < 0.83) {
          const at = accounts.findIndex((a) => a.id === id);
          if (at >= 0 && accounts.length > 1) accounts.splice(at, 1);
          if (r.next() < 0.5) m.syncAccounts();
        } else if (op < 0.88) {
          settings.idlePollMinutes = r.pick([1, 3, 10, 25, Number.NaN, -5]);
          m.syncAccounts();
        } else if (op < 0.9) {
          hangNext = true;
        } else if (op < 0.92) {
          m.getAll();                                                    // status changes made so far are known (AccountService 'changed')
          const sleep = r.int(10 * HOUR);
          vi.setSystemTime(Date.now() + sleep);                          // the Mac sleeps: wall time passes, no timer runs
          slept += sleep;
          if (r.next() < 0.5) m.syncAccounts();                          // powerMonitor 'resume'
          await vi.advanceTimersByTimeAsync(MAX_WAKE_DELAY_MS + 1);
          for (const s of m.getAll()) {                                  // every overdue deadline was noticed after waking
            if (!stopped && s.nextProbeAt !== undefined && s.nextProbeAt < Date.now() - MAX_WAKE_DELAY_MS) {
              violations.push(`${s.accountId}: probe overdue by ${Date.now() - s.nextProbeAt} ms after waking`);
            }
          }
        } else if (op < 0.95) {
          for (const s of m.getAll()) {
            const last = starts.get(s.accountId)?.at(-1);
            if (s.nextProbeAt !== undefined && last && s.nextProbeAt < last.at + MIN_PROBE_SPACING_MS) {
              violations.push(`${s.accountId}: nextProbeAt ${s.nextProbeAt - last.at} ms after the last probe start`);
            }
          }
        } else {
          m.stop();
          stopped = true;
          if (r.next() < 0.8) {
            m.start();
            stopped = false;
          }
        }
        // Wake-ups: one per account; watchdogs and fake probe timers: one each per flight; plus one pending emit.
        const bound = IDS.length + 2 * flightsNow() + 1;
        if (vi.getTimerCount() > bound) violations.push(`${vi.getTimerCount()} timers > ${bound} at step ${step}`);
      }

      for (const [id, list] of starts) {
        for (let i = 1; i < list.length; i++) {
          const gap = list[i]!.at - list[i - 1]!.at;
          const min = list[i]!.manual ? MANUAL_REFRESH_SPACING_MS : MIN_PROBE_SPACING_MS;
          if (gap < min) violations.push(`${id}: ${list[i]!.manual ? 'manual' : 'auto'} probe ${gap} ms after the previous one`);
        }
      }
      const emitGaps = emitTimes.slice(1).map((t, i) => t - emitTimes[i]!);
      if (emitGaps.some((g) => g < EMIT_THROTTLE_MS)) violations.push(`emits ${Math.min(...emitGaps)} ms apart`);
      expect(violations).toEqual([]);
      expect([...starts.values()].flat().length).toBeGreaterThan(20);

      m.start();
      stopped = false;
      await vi.advanceTimersByTimeAsync(PROBE_WATCHDOG_MS + 30 * SEC + EMIT_THROTTLE_MS);   // every probe settles
      m.stop();                                                          // nothing is scheduled any more …
      stopped = true;
      await vi.advanceTimersByTimeAsync(PROBE_WATCHDOG_MS + 30 * SEC);   // … except running probes (fake timers + watchdogs), which run out
      expect(vi.getTimerCount()).toBe(0);
      stopped = false;
      m.start();
      m.getAll();
      await vi.advanceTimersByTimeAsync(EMIT_THROTTLE_MS);
      expect(emits[emits.length - 1]).toEqual(m.getAll());
      m.stop();
    });
  }
});
