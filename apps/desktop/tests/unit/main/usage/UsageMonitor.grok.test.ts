// UsageMonitor with Grok turned on (ARCHITECTURE §5.7; grok design D9, D14; TF 10.3, 10.8, 10.12): a Grok account is probed through the
// same `probe` (services dispatches it to grok/probe.ts), its snapshot is the probe's own (weekly credits as `seven_day`), its idle poll is
// never under 30 min, it is never cache-read or boosted, a held home puts its probe off, a meter that is down keeps the last window, and
// live windows and probes run elsewhere land without another grok start.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountUsageState, UsageSnapshot, UsageWindow } from '@shared/models';
import type { ProbeResult } from '../../../../src/main/claude/probe';
import type { GrokProbeResult } from '../../../../src/main/grok/probe';
import { defaultSettings } from '../../../../src/main/settings';
import { EMIT_THROTTLE_MS, GROK_MIN_POLL_MS, MIN_PROBE_SPACING_MS, UsageMonitor } from '../../../../src/main/usage/UsageMonitor';

const T0 = Date.UTC(2026, 8, 16, 12, 0, 0);
const SEC = 1_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const RESET = T0 + 5 * DAY;

function account(id: string, over: Partial<Account> = {}): Account {
  return {
    id, alias: id, color: '#4E9F72', configDir: `/Users/alex/.${id}`, origins: [{ kind: 'createdByApp' }], appOwned: true,
    identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    tierWeight: 1, addedAt: T0 - DAY, monogram: 'GR', provider: 'grok', ...over,
  };
}

const credits = (pct: number | null, resetsAt: number | null = RESET): UsageWindow => ({ key: 'seven_day', label: 'Weekly credits', usedPct: pct, resetsAt });
const grokOk = (pct: number, o: Partial<GrokProbeResult> = {}): GrokProbeResult => ({
  provider: 'grok', ok: true, durationMs: 5, signedIn: true, status: 'ready',
  snapshot: { provider: 'grok', accountId: '', windows: [credits(pct)], observedAt: T0 - HOUR, source: 'probe', subscriptionType: 'SuperGrok' },
  ...o,
});

const monitors: UsageMonitor[] = [];

function setup(o: { accounts: Account[]; grokProbes?: boolean; busy?: Set<string> }) {
  const settings = defaultSettings('/Users/alex', () => false);
  let impl: (a: Account) => ProbeResult | Promise<ProbeResult> = () => grokOk(12);
  const probe = vi.fn(async (a: Account) => impl(a));
  const readCached = vi.fn(async (): Promise<UsageSnapshot | undefined> => undefined);
  const busy = o.busy ?? new Set<string>();
  const m = new UsageMonitor({
    accounts: () => o.accounts, probe, readCached, settings: () => settings,
    grokProbes: () => o.grokProbes ?? true, homeBusy: (a) => busy.has(a.id),
  });
  monitors.push(m);
  const emits: AccountUsageState[][] = [];
  m.on('changed', (s: AccountUsageState[]) => emits.push(s));
  return {
    m, probe, readCached, settings, busy, emits,
    setProbe: (fn: typeof impl) => { impl = fn; },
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

describe('Grok accounts with Grok on', () => {
  it("are probed, take the probe's own snapshot (weekly credits, tagged grok), and are never cache-read", async () => {
    const h = setup({ accounts: [account('grok-work')] });
    h.m.start();
    await advance(2 * SEC);
    expect(h.calls('grok-work')).toBe(1);
    expect(h.readCached).not.toHaveBeenCalled();
    expect(h.state('grok-work')!.snapshot).toEqual({
      provider: 'grok', accountId: 'grok-work', windows: [credits(12)], observedAt: T0 + 2 * SEC, source: 'probe', subscriptionType: 'SuperGrok',
    });
  });

  it('poll at least every 30 min, whatever idlePollMinutes says, and are never boosted', async () => {
    const h = setup({ accounts: [account('grok-work')] });
    h.settings.idlePollMinutes = 5;
    h.m.start();
    await advance(2 * SEC);
    expect(h.state('grok-work')!.nextProbeAt).toBe(T0 + 2 * SEC + GROK_MIN_POLL_MS);
    h.m.boostCandidates(['grok-work']);
    await advance(29 * MIN);
    expect(h.calls('grok-work')).toBe(1);
    await advance(MIN);
    expect(h.calls('grok-work')).toBe(2);
    h.settings.idlePollMinutes = 60;
    h.m.syncAccounts();
    expect(h.state('grok-work')!.nextProbeAt).toBe(T0 + 2 * SEC + GROK_MIN_POLL_MS + HOUR);
  });

  it('a probe is put off while the home is held, and refresh skips it', async () => {
    const busy = new Set(['grok-work']);
    const h = setup({ accounts: [account('grok-work')], busy });
    h.m.start();
    await advance(2 * SEC);
    expect(h.calls('grok-work')).toBe(0);
    await h.m.refresh('grok-work');
    expect(h.calls('grok-work')).toBe(0);
    busy.clear();
    await advance(MIN_PROBE_SPACING_MS);
    expect(h.calls('grok-work')).toBe(1);
  });

  it('the 3 min put-off holds however often the usage is read meanwhile (the clock-back guard leaves it be)', async () => {
    const busy = new Set(['grok-work']);
    const h = setup({ accounts: [account('grok-work')], busy });
    h.m.start();
    await advance(2 * SEC);
    const retry = T0 + 2 * SEC + MIN_PROBE_SPACING_MS;
    expect(h.state('grok-work')!.nextProbeAt).toBe(retry);
    await advance(EMIT_THROTTLE_MS);
    const emitted = h.emits.length;
    // The renderer's reads, a session's, refresh: each runs housekeep, and none may pull the retry in or wake the entry.
    for (let i = 0; i < 30; i++) {
      expect(h.state('grok-work')!.nextProbeAt).toBe(retry);
      await h.m.refresh('grok-work');
      await advance(3 * SEC);
    }
    expect(h.emits.length).toBe(emitted);
    busy.clear();
    await advance(retry - Date.now() - 1);
    expect(h.calls('grok-work')).toBe(0);
    await advance(1);
    expect(h.calls('grok-work')).toBe(1);
  });

  it("a meter that is down (TF 10.12) keeps the last window, records why and backs off; signed out is the probe's own failure", async () => {
    const h = setup({ accounts: [account('grok-work')] });
    h.m.start();
    await advance(2 * SEC);
    const first = h.state('grok-work')!.snapshot;
    h.setProbe(() => grokOk(0, { snapshot: undefined, error: "Grok's credits meter is unavailable for now (-32603 Billing service error)" }));
    await h.m.refresh('grok-work').then(() => undefined, () => undefined);
    await advance(GROK_MIN_POLL_MS);
    const s = h.state('grok-work')!;
    expect(s.snapshot).toEqual(first);
    expect(s.lastProbeError).toBe("Grok's credits meter is unavailable for now (-32603 Billing service error)");
    h.setProbe(() => ({ provider: 'grok', ok: false, durationMs: 1, signedIn: false, status: 'needs_signin', error: 'Not signed in to Grok' }) as GrokProbeResult);
    await advance(GROK_MIN_POLL_MS);
    expect(h.state('grok-work')!.lastProbeError).toBe('Not signed in to Grok');
  });

  it('ingestLiveWindows moves an active account\'s meter without a probe, tagged grok and source live', async () => {
    const h = setup({ accounts: [account('grok-work')] });
    h.m.start();
    h.m.markActive('grok-work', true);
    await advance(MIN);
    expect(h.calls('grok-work')).toBe(0);
    h.m.ingestLiveWindows('grok-work', [credits(41)], { subscriptionType: 'SuperGrok' });
    await advance(EMIT_THROTTLE_MS);
    expect(h.state('grok-work')!.snapshot).toEqual({
      provider: 'grok', accountId: 'grok-work', windows: [credits(41)], observedAt: T0 + MIN, source: 'live', subscriptionType: 'SuperGrok',
    });
    h.m.ingestLiveWindows('grok-work', []);
    h.m.ingestLiveWindows('nobody', [credits(1)]);
    expect(h.state('grok-work')!.snapshot!.windows).toEqual([credits(41)]);
  });

  it("ingestProbeResult (an import's or a sign-in's probe) counts as the last probe: the next one waits a full interval", async () => {
    const accounts: Account[] = [];
    const h = setup({ accounts });
    h.m.start();
    accounts.push(account('grok-new'));
    h.m.syncAccounts();
    h.m.ingestProbeResult('grok-new', grokOk(7));
    await advance(10 * SEC);
    expect(h.calls('grok-new')).toBe(0);
    expect(h.state('grok-new')).toMatchObject({ snapshot: { windows: [credits(7)], source: 'probe', provider: 'grok' }, nextProbeAt: T0 + GROK_MIN_POLL_MS });
  });

  it('missing-reset follow-ups of a Grok block keep the 30 min floor, through a meter outage too (D14)', async () => {
    const h = setup({ accounts: [account('grok-work')] });
    const started: number[] = [];
    h.setProbe(() => {
      started.push(Date.now() - T0);
      return started.length === 1 ? grokOk(37) : grokOk(0, { snapshot: undefined, error: "Grok's credits meter is unavailable for now (-32603 Billing service error)" });
    });
    h.m.start();
    await advance(10 * MIN);
    // A confirmed limit whose period end Grok left out: a block with no reset, which asks for a follow-up probe.
    h.m.ingestBlock({ accountId: 'grok-work', kind: 'seven_day', scope: 'account', resetsAt: null, message: 'Weekly Grok credits used up', observedAt: Date.now() });
    await advance(3 * HOUR);
    const gaps = started.slice(1).map((t, i) => t - started[i]!);
    expect(started.length).toBeGreaterThan(2);
    expect(gaps.every((g) => g >= GROK_MIN_POLL_MS), gaps.map((g) => g / MIN).join(', ')).toBe(true);
  });

  it("a credits block clears once a fresh read of the weekly credits is below 100 % (a top-up or an upgrade); a read at 100 % keeps it", async () => {
    const h = setup({ accounts: [account('grok-work')] });
    h.m.start();
    h.m.markActive('grok-work', true);
    await advance(MIN);
    // The turn's own read at 100 %, then its block (GrokDriver emits the usage first).
    h.m.ingestLiveWindows('grok-work', [credits(100)]);
    h.m.ingestBlock({ accountId: 'grok-work', kind: 'seven_day', scope: 'account', resetsAt: RESET, message: 'Weekly Grok credits used up', observedAt: Date.now() });
    expect(h.state('grok-work')!.block).toMatchObject({ kind: 'seven_day', resetsAt: RESET });
    h.m.ingestLiveWindows('grok-work', [credits(100)]);
    expect(h.state('grok-work')!.block).toBeDefined();
    h.m.ingestLiveWindows('grok-work', [credits(20)]);   // another session's turn on the account, served after a top-up
    expect(h.state('grok-work')!.block).toBeUndefined();

    // The same through a probe of an idle account.
    h.m.markActive('grok-work', false);
    h.m.ingestBlock({ accountId: 'grok-work', kind: 'seven_day', scope: 'account', resetsAt: RESET, observedAt: Date.now() });
    h.setProbe(() => grokOk(35));
    await advance(GROK_MIN_POLL_MS + MIN);
    expect(h.calls('grok-work')).toBeGreaterThan(0);
    expect(h.state('grok-work')!.block).toBeUndefined();
  });

  it('with Grok off nothing changes: listed, never probed', async () => {
    const h = setup({ accounts: [account('grok-work')], grokProbes: false });
    h.m.start();
    await advance(HOUR);
    expect(h.calls('grok-work')).toBe(0);
    expect(h.state('grok-work')).toEqual({ accountId: 'grok-work', probing: false });
  });
});
