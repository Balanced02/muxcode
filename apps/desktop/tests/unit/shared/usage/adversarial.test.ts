// Adversarial review of the pure usage logic (risk checklist: units, false positives, model families, malformed input, clocks).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountUsageState, LimitBlock, UsageWindow } from '@shared/models';
import {
  classifyRateLimitEvent, classifyResultFrame, classifyTranscriptRecord, limitKindFromText, parseIsoToMs, windowsFromGetUsage, windowsFromRateLimitInfo,
} from '@shared/usage/classify';
import { rankAccounts, rankAccountsWith, windowAppliesToModel } from '@shared/usage/rank';
import {
  formatAge, formatCompactUsage, formatResetTime, formatResetsIn, formatResetsInWith, formatWindowReset, usageBand,
} from '@shared/usage/format';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 8, 16, 12);   // Wed 12:00 UTC
const UTC = { timeZone: 'UTC' };
const ACC = 'acc-claude';

function account(id: string, alias: string, o: Partial<Account> = {}): Account {
  return {
    id, alias, monogram: 'CL', color: '#D97757', configDir: `/Users/alex/.${alias}`, origins: [{ kind: 'discoveredDir' }], appOwned: false,
    identity: {}, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 0, ...o,
  };
}
const win = (key: UsageWindow['key'], usedPct: number | null, resetsAt: number | null): UsageWindow => ({ key, label: key, usedPct, resetsAt });
const state = (accountId: string, windows: UsageWindow[], o: { observedAt?: number; block?: Partial<LimitBlock> } = {}): AccountUsageState => ({
  accountId, probing: false,
  snapshot: { accountId, windows, observedAt: o.observedAt ?? NOW - MIN, source: 'probe' },
  ...(o.block ? { block: { accountId, kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: NOW, ...o.block } } : {}),
});

describe('units (TF 4.4)', () => {
  it('fraction -> percent: 0.46 -> 46, 1.02 -> 102 (may exceed 100)', () => {
    const w = windowsFromRateLimitInfo({ unifiedWindows: { five_hour: { utilization: 1.02, resetsAt: 1789566000 }, seven_day: { utilization: 0.46, resetsAt: 1789754400 } } });
    expect(w.map((x) => [x.key, x.usedPct])).toEqual([['five_hour', 102], ['seven_day', 46]]);
    const ev = classifyRateLimitEvent(ACC, { status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.58, resetsAt: 1789754400 }, NOW);
    expect(ev.warning?.usedPct).toBe(58);
    expect(ev.windows[0]).toMatchObject({ usedPct: 58 });
  });

  it('get_usage stays 0–100 (never ×100)', () => {
    const w = windowsFromGetUsage({ subscription_type: 'max', rate_limits_available: true, rate_limits: { five_hour: { utilization: 1, resets_at: null }, seven_day: { utilization: 0.5, resets_at: null } } });
    expect(w.map((x) => x.usedPct)).toEqual([1, 0.5]);
  });

  it('epoch seconds -> ms; a value that is already ms is not multiplied again', () => {
    expect(windowsFromRateLimitInfo({ unifiedWindows: { five_hour: { utilization: 0, resetsAt: 1789566000 } } })[0]!.resetsAt).toBe(1789566000_000);
    expect(windowsFromRateLimitInfo({ unifiedWindows: { five_hour: { utilization: 0, resetsAt: 1789566000_000 } } })[0]!.resetsAt).toBe(1789566000_000);
    const block = classifyRateLimitEvent(ACC, { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1789566000_000 }, NOW).block;
    expect(block?.resetsAt).toBe(1789566000_000);
    const rec = classifyTranscriptRecord(ACC, {
      type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your session limit" }] },
      quotaLimits: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1789477200 },
    }, NOW);
    expect(rec.block?.resetsAt).toBe(1789477200_000);
  });

  it('ISO variants (6-digit fraction, none, +00:00, Z) agree to the ms', () => {
    const base = Date.UTC(2026, 8, 18, 18);
    for (const s of ['2026-09-18T18:00:00.000000+00:00', '2026-09-18T18:00:00+00:00', '2026-09-18T18:00:00Z', '2026-09-18T18:00:00.000Z', '2026-09-18T20:00:00+02:00']) {
      expect(parseIsoToMs(s)).toBe(base);
    }
  });
});

describe("'API Error:' texts never block (TF 4.2)", () => {
  const last: LimitBlock = { accountId: ACC, kind: 'five_hour', scope: 'account', resetsAt: NOW + HOUR, observedAt: NOW };
  const API_ERRORS = [
    'API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited',
    'API Error: Request rejected (429) · this may be a temporary capacity issue',
    'API Error: Usage credits required for 1M context · run /extra-usage to enable',
    "  API Error: You've hit your session limit",
  ];

  it.each(API_ERRORS)('result frame, even after a rejected event: %j', (text) => {
    expect(classifyResultFrame(ACC, { type: 'result', is_error: true, api_error_status: 429, result: text }, NOW, last)).toEqual({ transient: true });
    expect(classifyResultFrame(ACC, { type: 'result', is_error: true, api_error_status: 400, result: text }, NOW, last)).toEqual({});
  });

  it.each(API_ERRORS)('transcript record, even with a rejected quotaLimits: %j', (text) => {
    const rec = {
      type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', apiErrorStatus: 429, message: { content: [{ type: 'text', text }] },
      quotaLimits: { status: 'rejected', rateLimitType: 'seven_day', errorCode: 'credits_required', resetsAt: 1789754400, isUsingOverage: false },
    };
    expect(classifyTranscriptRecord(ACC, rec, NOW)).toEqual({});
  });

  it('other non-limit texts after a rejected event keep the event block without borrowing their text', () => {
    for (const text of ['', 'No response requested.', 'Opus is experiencing high load, please use /model to switch to Sonnet']) {
      expect(classifyResultFrame(ACC, { type: 'result', is_error: true, api_error_status: 429, result: text }, NOW, last).block).toBe(last);
    }
  });

  it('isUsingOverage is billing, not a block, on every path', () => {
    const info = { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1789754400, overageStatus: 'allowed', isUsingOverage: true };
    expect(classifyRateLimitEvent(ACC, info, NOW)).toEqual({ windows: [], billingViaOverage: true });
    const rec = { type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: 'x' }] }, quotaLimits: info };
    expect(classifyTranscriptRecord(ACC, rec, NOW)).toEqual({});
  });
});

describe('model families', () => {
  it('a model:<name> without a family never matches a known family by substring', () => {
    expect(windowAppliesToModel('model:Claude', 'claude-opus-4-5')).toBe(false);
    expect(windowAppliesToModel('model:4', 'claude-sonnet-4-6')).toBe(false);
    expect(windowAppliesToModel('model:Nova', 'nova-2')).toBe(true);
  });

  it('a Fable credits block (billing, Fable kind) limits only Fable sessions; an unknown-kind billing block limits all', () => {
    const fableCredits = classifyResultFrame(ACC, { type: 'result', is_error: true, api_error_status: 429, result: 'Fable 5 requires usage credits.' }, NOW).block!;
    expect(fableCredits).toMatchObject({ kind: 'seven_day_overage_included', scope: 'billing' });
    expect(limitKindFromText('Fable requires usage credits.')).toBe('seven_day_overage_included');
    expect(limitKindFromText('Opus 4.5 requires usage credits.')).toBe('unknown');
    const a = account('acc-claude-work', 'claude-work');
    const run = (block: Partial<LimitBlock>, sessionModel?: string) => rankAccountsWith({
      accounts: [a], states: [state(a.id, [win('five_hour', 10, NOW + HOUR), win('seven_day', 20, NOW + 50 * HOUR)], { block })],
      currentAccountId: 'acc-claude', now: NOW, sessionModel,
    }, UTC)[0]!;
    expect(run(fableCredits, 'claude-sonnet-4-6')).toMatchObject({ eligible: true });
    expect(run(fableCredits, 'claude-fable-5')).toMatchObject({ eligible: false, reason: 'billing limit', availableAt: null });
    expect(run({ kind: 'unknown', scope: 'billing' }, 'claude-sonnet-4-6')).toMatchObject({ eligible: false, reason: 'billing limit' });
    // a rate_limit_event credits_required on the Fable window behaves the same
    const evBlock = classifyRateLimitEvent(ACC, { status: 'rejected', rateLimitType: 'seven_day_overage_included', errorCode: 'credits_required' }, NOW).block!;
    expect(run(evBlock, 'haiku')).toMatchObject({ eligible: true });
  });

  it('an exhausted Opus window does not limit a Sonnet session, and vice versa', () => {
    const a = account('acc-claude-work', 'claude-work');
    const windows = [win('five_hour', 10, NOW + HOUR), win('seven_day', 20, NOW + 50 * HOUR), win('seven_day_opus', 100, NOW + 30 * HOUR), win('seven_day_sonnet', 10, NOW + 30 * HOUR)];
    const r = (sessionModel: string) => rankAccountsWith({ accounts: [a], states: [state(a.id, windows)], currentAccountId: 'x', now: NOW, sessionModel }, UTC)[0]!;
    expect(r('claude-sonnet-4-6')).toMatchObject({ eligible: true, headroomPct: 80 });
    expect(r('claude-opus-4-5')).toMatchObject({ eligible: false, headroomPct: 0, reason: 'Opus limited until Thu 6:00 PM' });
  });

  it('Sonnet 5.5 counts against the Sonnet weekly window, as the CLI maps the whole family to it (CLI 2.1.284, TF 4.2)', () => {
    const a = account('acc-claude-work', 'claude-work');
    const windows = [win('five_hour', 10, NOW + HOUR), win('seven_day', 20, NOW + 50 * HOUR), win('seven_day_sonnet', 100, NOW + 30 * HOUR)];
    const r = (sessionModel: string) => rankAccountsWith({ accounts: [a], states: [state(a.id, windows)], currentAccountId: 'x', now: NOW, sessionModel }, UTC)[0]!;
    // system/init names the id (`claude-sonnet-5-5`); a stored conversation names the alias (`sonnet`, `sonnet[1m]`)
    for (const model of ['claude-sonnet-5-5', 'claude-sonnet-5-5[1m]', 'sonnet', 'sonnet[1m]']) {
      expect(r(model)).toMatchObject({ eligible: false, headroomPct: 0, reason: 'Sonnet limited until Thu 6:00 PM' });
    }
    expect(r('claude-opus-5-5')).toMatchObject({ eligible: true });
  });
});

describe('malformed input never throws', () => {
  const a = account('acc-claude-work', 'claude-work');
  const rank = (s: AccountUsageState) => rankAccountsWith({ accounts: [a], states: [s], currentAccountId: 'x', now: NOW }, UTC)[0]!;

  it('non-finite reset on an exhausted window -> limited, unknown availableAt', () => {
    for (const bad of [Number.NaN, Infinity]) {
      expect(rank(state(a.id, [win('five_hour', 99, bad), win('seven_day', 10, NOW + HOUR)]))).toMatchObject({ eligible: false, reason: 'limited', availableAt: null });
    }
  });

  it('non-finite block reset -> the block stays, with an unknown reset', () => {
    expect(rank(state(a.id, [win('seven_day', 10, NOW + HOUR)], { block: { resetsAt: Number.NaN } }))).toMatchObject({ eligible: false, reason: 'limited', availableAt: null });
  });

  it('a snapshot without a valid observedAt is stale, not fresh', () => {
    for (const observedAt of [Number.NaN, undefined as unknown as number]) {
      const s = state(a.id, [win('seven_day', 10, NOW + HOUR)]);
      s.snapshot!.observedAt = observedAt;
      const c = rank(s);
      expect(c).toMatchObject({ eligible: false, reason: 'usage data stale — refresh', headroomPct: 90 });
      expect(c).not.toHaveProperty('dataAgeMs');
    }
  });

  it('headroom has no float noise', () => {
    expect(rank(state(a.id, [win('seven_day', 70.1, NOW + HOUR)]))).toMatchObject({ headroomPct: 29.9, score: 29.9 });
  });

  it('formatters tolerate NaN / Infinity instants', () => {
    expect(formatResetTime(Number.NaN, NOW, UTC)).toBe('');
    expect(formatResetTime(Infinity, NOW, UTC)).toBe('');
    expect(formatResetTime(NOW + HOUR, Number.NaN, UTC)).toBe('Sep 16 1:00 PM');
    expect(formatResetsInWith(NOW + HOUR, Number.NaN, UTC)).toBe('resets Sep 16 1:00 PM');
    expect(formatResetsInWith(Infinity, NOW, UTC)).toBe('window not started');
    expect(formatWindowReset(win('five_hour', 12, Number.NaN), NOW, UTC)).toBe('');
    expect(formatWindowReset(win('five_hour', 0, Infinity), NOW, UTC)).toBe('window not started');
    expect(formatAge(Number.NaN)).toBe('not checked');
    expect(usageBand(Infinity)).toBe('none');
    expect(formatCompactUsage([win('five_hour', Number.NaN, null)], NOW)).toBe('5h —');
  });
});

describe('formatResetsIn boundaries are time-zone independent', () => {
  const ZONES = ['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Australia/Lord_Howe'];
  it.each<[string, number, RegExp]>([
    ['59m 59s', 59 * MIN + 59_000, /^resets in 59m · /],
    ['exactly 1h', HOUR, /^resets in 1h · /],
    ['23h 59m', 23 * HOUR + 59 * MIN, /^resets in 23h 59m · /],
    ['23h 59m 59.999s', 24 * HOUR - 1, /^resets in 23h 59m · /],
    ['exactly 24h', 24 * HOUR, /^resets (Thu|Fri) \d{1,2}:\d{2} [AP]M$/],
    ['59s', 59_000, /^resets now$/],
    ['now', 0, /^resets now$/],
    ['past', -5 * HOUR, /^resets now$/],
  ])('%s', (_name, left, re) => {
    for (const timeZone of ZONES) expect(formatResetsInWith(NOW + left, NOW, { timeZone })).toMatch(re);
  });

  it('the clock follows the runtime zone when it changes (no stale cached formatter)', () => {
    const prev = process.env.TZ;
    try {
      process.env.TZ = 'UTC';
      expect(formatResetTime(NOW + HOUR, NOW)).toBe('1:00 PM');
      expect(formatResetsIn(NOW + HOUR, NOW)).toBe('resets in 1h · 1:00 PM');
      process.env.TZ = 'America/New_York';
      expect(formatResetTime(NOW + HOUR, NOW)).toBe('9:00 AM');
      expect(formatResetsIn(NOW + HOUR, NOW)).toBe('resets in 1h · 9:00 AM');
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });
});

describe('determinism', () => {
  const accounts = ['a', 'b', 'c', 'd', 'e'].map((x) => account(`acc-${x}`, `claude-${x}`));
  const states = [
    state('acc-a', [win('seven_day', 40, NOW + 70 * HOUR)], { observedAt: NOW - 2 * MIN }),
    state('acc-b', [win('seven_day', 41, NOW + 30 * HOUR)], { observedAt: NOW - 2 * MIN }),
    state('acc-c', [win('seven_day', 41, NOW + 30 * HOUR)], { observedAt: NOW - MIN }),
    state('acc-d', [win('seven_day', 100, NOW + 5 * HOUR)]),
    state('acc-e', [win('seven_day', 10, NOW + 70 * HOUR)], { observedAt: NOW - HOUR }),
  ];
  const run = (acc: Account[], st: AccountUsageState[]) => rankAccountsWith({ accounts: acc, states: st, currentAccountId: 'acc-none', now: NOW }, UTC);

  it('input order does not change the ranking when rows differ', () => {
    const expected = run(accounts, states);
    expect(expected.map((c) => c.accountId)).toEqual(['acc-c', 'acc-b', 'acc-a', 'acc-e', 'acc-d']);
    // c and b tie with a (59/59/60) and reset sooner; c beats b on fresher data
    expect(expected.map((c) => c.reason)).toEqual(['fresher usage data', '59% weekly headroom', '60% weekly headroom', 'usage data stale — refresh', 'limited until 5:00 PM']);
    for (const perm of [[4, 3, 2, 1, 0], [2, 0, 4, 1, 3], [1, 4, 0, 3, 2]]) {
      expect(run(perm.map((i) => accounts[i]!), [...states].reverse())).toEqual(expected);
    }
  });

  it('never reads the clock', () => {
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => { throw new Error('Date.now used'); });
    try {
      rankAccounts({ accounts, states, currentAccountId: 'acc-a', now: NOW, sessionModel: 'opus' });
      formatResetsIn(NOW + HOUR, NOW);
      formatCompactUsage(states[0]!.snapshot!.windows, NOW);
      classifyResultFrame(ACC, { is_error: true, api_error_status: 429, result: "You've hit your weekly limit" }, NOW);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('source hygiene', () => {
  const files = ['classify.ts', 'rank.ts', 'format.ts'].map((f) => [f, readFileSync(resolve(__dirname, '../../../../../../packages/shared/src/usage', f), 'utf8')] as const);
  it.each(files)('%s: only relative shared imports, no hidden clock', (_f, src) => {
    const imports = [...src.matchAll(/^import\s[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
    // '../accounts' (pure; rank.ts reads a lost sign-in's line from it, §5.6) imports only './usage/format' back: no cycle, no clock.
    // '../providers' (pure; rank.ts leaves Grok accounts out, §2e) imports only types from '../models'.
    // './grokUsage' (pure; rank.ts reads a Grok account's staleness from it, D14) imports '../models' types and '../grok/wire' (pure).
    for (const spec of imports) expect(['../models', '../protocol', '../accounts', '../providers', './classify', './format', './grokUsage']).toContain(spec);
    expect(src).not.toMatch(/\brequire\(|\bprocess\.|Date\.now\(|new Date\(\s*\)|performance\.now/);
  });
  afterEach(() => vi.restoreAllMocks());
});
