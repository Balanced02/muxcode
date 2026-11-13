// Which get_usage answers may lift a limit block (TF 4.5), on the shapes the CLI really answers with on the subscriber route (TF 4.3):
// captured from CLI 2.1.321 and 2.1.322 on 2026-11-12, with a made-up login against a loopback stand-in for the usage endpoint.
//  - the endpoint's own reply: every key of its body, the server's `limits` rows among them (an array, even when empty);
//  - the same from the CLI's saved copy of that reply, when the copy is under 60 s old: the endpoint is not asked, the answer is the same;
//  - seeded, when the fetch failed (HTTP 500, 429, no route, no answer in 5 s, an error inside a 200): the profile's
//    cachedUsageUtilization up to 1 h old WITHOUT its `limits` key, or in a session after a served turn the two windows of its
//    rate-limit headers and nothing else;
//  - `rate_limits: null` when there is nothing to seed from (a probe failure, tested in UsageMonitor.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, LimitBlock } from '@shared/models';
import type { GetUsageResponse } from '@shared/protocol';
import type { ProbeResult } from '../../../../src/main/claude/probe';
import { defaultSettings } from '../../../../src/main/settings';
import { MANUAL_REFRESH_SPACING_MS, USAGE_SNAPSHOT_MAX_AGE_MS, UsageMonitor } from '../../../../src/main/usage/UsageMonitor';

const T0 = Date.UTC(2026, 10, 12, 12, 0, 0);
const SEC = 1_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString().replace('Z', '+00:00');
const FIVE_RESET = iso(T0 + 2 * HOUR);
const WEEK_RESET = iso(T0 + 3 * DAY);

const win = (utilization: number, resets_at: string) =>
  ({ utilization, resets_at, limit_dollars: null, used_dollars: null, remaining_dollars: null, locked_reason: null });
const row = (kind: string, group: string, percent: number, resets_at: string, model?: string) =>
  ({ kind, group, percent, severity: 'normal', resets_at, scope: model ? { model: { id: null, display_name: model }, surface: null } : null, is_active: kind === 'weekly_all' });

/** The usage endpoint's reply as get_usage passes it on. `limits`: the rows by default; pass a value (`[]`, `null`) or `'absent'`. */
function endpointReply(five: number, week: number, o: { limits?: unknown; fable?: number } = {}): GetUsageResponse {
  const rows = [row('session', 'session', five, FIVE_RESET), row('weekly_all', 'weekly', week, WEEK_RESET),
    ...(o.fable === undefined ? [] : [row('weekly_scoped', 'weekly', o.fable, WEEK_RESET, 'Fable')])];
  const limits = 'limits' in o ? o.limits : rows;
  return { subscription_type: 'max', rate_limits_available: true, behaviors: null, rate_limits: {
    five_hour: win(five, FIVE_RESET), seven_day: win(week, WEEK_RESET), seven_day_oauth_apps: null, seven_day_opus: null, seven_day_sonnet: null,
    ...(limits === 'absent' ? {} : { limits }),
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null, currency: null },
    spend: {}, member_dashboard_available: false,
    ...(o.fable === undefined ? {} : { model_scoped: [{ display_name: 'Fable', utilization: o.fable, resets_at: WEEK_RESET }] }),
  } as GetUsageResponse['rate_limits'] };
}

/** The answer when the fetch failed and the profile's cachedUsageUtilization is under an hour old: that body without its `limits` key. */
function seededFromCache(five: number, week: number, o: { fable?: number } = {}): GetUsageResponse {
  return endpointReply(five, week, { ...o, limits: 'absent' });
}

/** The answer when the fetch failed in a session that has had a served turn: the two windows of its rate-limit headers, nothing else. */
function seededFromHeaders(five: number, week: number): GetUsageResponse {
  return { subscription_type: 'max', rate_limits_available: true, behaviors: null, rate_limits: {
    five_hour: { utilization: five, resets_at: new Date(T0 + 2 * HOUR).toISOString() },
    seven_day: { utilization: week, resets_at: new Date(T0 + 3 * DAY).toISOString() },
  } as GetUsageResponse['rate_limits'] };
}

const account: Account = {
  id: 'claude', alias: 'claude', color: '#D97757', configDir: null, origins: [{ kind: 'default' }], appOwned: false,
  identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready',
  flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
  tierWeight: 1, addedAt: T0 - DAY, monogram: 'CL',
};
const blockOf = (over: Partial<LimitBlock> = {}): LimitBlock =>
  ({ accountId: 'claude', kind: 'seven_day', scope: 'account', resetsAt: T0 + 3 * DAY, observedAt: Date.now(), ...over });

let m: UsageMonitor;
let answer: GetUsageResponse;
/** One probe that starts at `t` and gets `usage`. */
async function probeAt(t: number, usage: GetUsageResponse): Promise<void> {
  vi.setSystemTime(t);
  answer = usage;
  await m.refresh('claude');
}
const kinds = () => { const s = m.getAll()[0]!; return (s.block ? [s.block.kind] : []) as string[]; };
const week = () => m.getAll()[0]!.snapshot?.windows.find((w) => w.key === 'seven_day')?.usedPct;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(T0);
  vi.spyOn(Math, 'random').mockReturnValue(0);
  m = new UsageMonitor({
    accounts: () => [account],
    probe: async (): Promise<ProbeResult> => ({ ok: true, durationMs: 900, account: { email: 'alex@example.com', subscriptionType: 'Claude Max' }, usage: answer }),
    readCached: async () => undefined,
    settings: () => defaultSettings('/Users/alex', () => false),
  });
});
afterEach(() => {
  m.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('which get_usage answers may lift a block (TF 4.3, TF 4.5)', () => {
  it.each([
    ['the cache, no limits key (HTTP 500, 429, no route, no answer in 5 s)', seededFromCache(37, 73)],
    ['the cache with a per-model row: model_scoped is there, limits is not', seededFromCache(37, 73, { fable: 55 })],
    ["a session's rate-limit headers: five_hour and seven_day, nothing else", seededFromHeaders(42, 87)],
  ])('a seeded answer lifts nothing, though its windows are below 100 %%: %s', async (_name, usage) => {
    m.ingestBlock(blockOf());
    await probeAt(T0 + 5 * MIN, usage);
    expect(kinds()).toEqual(['seven_day']);
    expect(week()).toBe((usage.rate_limits as { seven_day: { utilization: number } }).seven_day.utilization);   // the meter still shows it
    await probeAt(T0 + 10 * MIN, endpointReply(12, 41));       // the endpoint answers again: its reply does lift
    expect(kinds()).toEqual([]);
  });

  it.each([
    ['its rows', endpointReply(12, 41, { fable: 9 })],
    ['an empty list of rows', endpointReply(12, 41, { limits: [] })],
  ])("the endpoint's reply lifts a block whose window it shows below 100 %%: %s", async (_name, usage) => {
    m.ingestBlock(blockOf());
    await probeAt(T0 + 5 * MIN, usage);
    expect(kinds()).toEqual([]);
  });

  it.each([
    ['null', endpointReply(12, 41, { limits: null })],
    ['missing', endpointReply(12, 41, { limits: 'absent' })],
  ])('a reply whose limits is %s lifts nothing: a missing key cannot be told from a seeded answer, and null is refused to be safe', async (_name, usage) => {
    m.ingestBlock(blockOf());
    await probeAt(T0 + 5 * MIN, usage);
    expect(kinds()).toEqual(['seven_day']);
  });

  it('a seeded answer of figures the app never saw, from before the block, keeps it (the cache another process wrote)', async () => {
    await probeAt(T0 - 20 * MIN, endpointReply(12, 41));       // the app's own last reading
    vi.setSystemTime(T0);
    m.ingestBlock(blockOf());                                  // the account meets its weekly limit
    await probeAt(T0 + 5 * MIN, seededFromCache(37, 73));      // the fetch fails: a cache written 5 min before the block
    expect(kinds()).toEqual(['seven_day']);
  });

  it('a reading can be USAGE_SNAPSHOT_MAX_AGE_MS (90 s) older than its probe: a block seen less than that before the probe started stays until a probe starts that long after it', async () => {
    m.ingestBlock(blockOf());                                  // seen at T0
    await probeAt(T0 + 10 * SEC, endpointReply(12, 41));       // may be the CLI's saved copy of a reply from before T0
    expect(kinds()).toEqual(['seven_day']);
    await probeAt(T0 + 10 * SEC + MANUAL_REFRESH_SPACING_MS, endpointReply(13, 42));
    expect(kinds()).toEqual(['seven_day']);
    await probeAt(T0 + USAGE_SNAPSHOT_MAX_AGE_MS + 10 * SEC, endpointReply(14, 43));
    expect(kinds()).toEqual([]);
  });

  it('the very same figures, read again 90 s after the block, lift it: the allowance does not date them back', async () => {
    m.ingestBlock(blockOf());
    const reply = endpointReply(0, 0);                         // an idle account after a reset: nothing changes between probes
    await probeAt(T0 + 10 * SEC, reply);
    await probeAt(T0 + 10 * SEC + MANUAL_REFRESH_SPACING_MS, reply);
    expect(kinds()).toEqual(['seven_day']);
    await probeAt(T0 + USAGE_SNAPSHOT_MAX_AGE_MS + 10 * SEC, reply);
    expect(kinds()).toEqual([]);
  });

  it("figures a probe read before the block never lift it, even as the endpoint's reply; new ones do", async () => {
    await probeAt(T0 - 20 * MIN, endpointReply(12, 97));
    vi.setSystemTime(T0);
    m.ingestBlock(blockOf());
    await probeAt(T0 + 5 * MIN, endpointReply(12, 97));        // the server showed these while it refused the account
    expect(kinds()).toEqual(['seven_day']);
    await probeAt(T0 + 10 * MIN, endpointReply(12, 3));
    expect(kinds()).toEqual([]);
  });
});
