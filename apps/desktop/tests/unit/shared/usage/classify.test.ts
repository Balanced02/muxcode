import { describe, expect, it } from 'vitest';
import type { LimitBlock, UsageWindow } from '@shared/models';
import type { GetUsageResponse } from '@shared/protocol';
import {
  USAGE_LIMIT_ERROR_PREFIXES, classifyRateLimitEvent, classifyResultFrame, classifyTranscriptRecord, effectiveUsedPct, isUsageLimitText,
  limitKindFromText, limitScopeForKind, parseIsoToMs, windowLabel, windowsFromGetUsage, windowsFromRateLimitInfo, windowsFromUsageBody,
} from '@shared/usage/classify';

const NOW = Date.UTC(2026, 8, 16, 12, 0, 0);
const ACC = 'acc-claude-work';

// ---- TF example payloads (placeholders for ids) ----

/** TF 4.2: stream rate_limit_event, work profile, allowed. */
const RATE_LIMIT_EVENT = {
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed', resetsAt: 1789566000, rateLimitType: 'five_hour',
    overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false,
    unifiedWindows: { five_hour: { utilization: 0, resetsAt: 1789566000 }, seven_day: { utilization: 0.46, resetsAt: 1789754400 } },
  },
  uuid: '<uuid>', session_id: '<uuid>',
};

/** TF 4.2: stream result on a limit hit. */
const LIMIT_RESULT = {
  type: 'result', subtype: 'success', is_error: true, api_error_status: 429,
  result: "You've hit your session limit · resets 2:10pm (UTC)", stop_reason: 'stop_sequence', terminal_reason: 'api_error',
};

/** TF 4.2: JSONL limit record (redacted). */
const JSONL_RECORD = {
  type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', apiErrorStatus: 429, requestId: 'req_placeholder',
  message: {
    model: '<synthetic>', stop_reason: 'stop_sequence', usage: { input_tokens: 0, output_tokens: 0 },
    content: [{ type: 'text', text: "You've hit your monthly spend limit · raise it at claude.ai/settings/usage?from=cc_cli_limit_message · your session limit resets 2pm (UTC)" }],
  },
  quotaLimits: {
    status: 'rejected', resetsAt: 1789477200, unifiedRateLimitFallbackAvailable: false, rateLimitType: 'five_hour',
    overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled_until', isUsingOverage: false,
  },
  entrypoint: 'claude-desktop', sessionId: '<uuid>', version: '2.1.270', cwd: '<REDACTED>',
};

const win = (utilization: number | null, resets_at: string | null) =>
  ({ utilization, resets_at, limit_dollars: null, used_dollars: null, remaining_dollars: null, locked_reason: null });

/** TF 4.3: get_usage, default profile (trimmed). */
const GET_USAGE_DEFAULT: GetUsageResponse = {
  subscription_type: 'max', rate_limits_available: true,
  rate_limits: {
    five_hour: win(3, '2026-09-16T13:30:00.355841+00:00'),
    seven_day: win(70, '2026-09-17T09:00:00.355860+00:00'),
    seven_day_oauth_apps: null, seven_day_opus: null, seven_day_sonnet: null,
    model_scoped: [{ display_name: 'Fable', utilization: 23, resets_at: '2026-09-18T18:00:00+00:00' }],
    limits: [
      { kind: 'session', group: 'session', percent: 3, severity: 'normal', resets_at: '2026-09-16T13:30:00.355841+00:00', scope: null, is_active: false },
      { kind: 'weekly_all', group: 'weekly', percent: 70, severity: 'normal', resets_at: '2026-09-17T09:00:00.355860+00:00', scope: null, is_active: true },
    ],
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null, currency: null },
    member_dashboard_available: false, nimbus_quill: null, tangelo: null,
  },
  session: { total_cost_usd: 0, model_usage: {} }, behaviors: null,
};

/** TF 4.3: work profile at the same time (team, 5h not started). */
const GET_USAGE_WORK: GetUsageResponse = {
  subscription_type: 'team', rate_limits_available: true,
  rate_limits: { five_hour: win(0, null), seven_day: win(46, '2026-09-19T01:00:00.123456+00:00'), seven_day_opus: null, seven_day_sonnet: null, model_scoped: [] },
  session: { total_cost_usd: 0, model_usage: {} }, behaviors: null,
};

const utc = (mo: number, d: number, h: number, mi = 0, s = 0, ms = 0) => Date.UTC(2026, mo - 1, d, h, mi, s, ms);

describe('parseIsoToMs (TF 4.3/4.4)', () => {
  it.each<[string, number]>([
    ['2026-09-16T13:30:00.355841+00:00', utc(9, 16, 13, 30, 0, 355)],     // 6-digit fraction, truncated
    ['2026-09-17T09:00:00.355860+00:00', utc(9, 17, 9, 0, 0, 355)],
    ['2026-09-16T13:30:00.999999+00:00', utc(9, 16, 13, 30, 0, 999)],     // never rounds into the next second
    ['2026-09-18T18:00:00+00:00', utc(9, 18, 18)],                        // no fraction
    ['2026-09-16T13:30:00Z', utc(9, 16, 13, 30)],
    ['2026-09-16T13:30:00z', utc(9, 16, 13, 30)],
    ['2026-09-16T13:30:00.355Z', utc(9, 16, 13, 30, 0, 355)],
    ['2026-09-16T13:30:00.3Z', utc(9, 16, 13, 30, 0, 300)],
    ['2026-09-16T13:30:00,5Z', utc(9, 16, 13, 30, 0, 500)],
    ['2026-09-16T15:30:00+02:00', utc(9, 16, 13, 30)],
    ['2026-09-16T09:30:00-04:00', utc(9, 16, 13, 30)],
    ['2026-09-16T19:00:00+05:30', utc(9, 16, 13, 30)],
    ['2026-09-16T13:30:00+0000', utc(9, 16, 13, 30)],
    ['2026-09-16T15:30:00+02', utc(9, 16, 13, 30)],
    ['2026-09-16 13:30:00+00:00', utc(9, 16, 13, 30)],
    ['2026-09-16T13:30:00', utc(9, 16, 13, 30)],                          // no zone -> UTC
    ['2026-09-16T13:30Z', utc(9, 16, 13, 30)],
    ['2026-09-16', utc(9, 16, 0)],
    ['  2026-09-16T13:30:00Z\n', utc(9, 16, 13, 30)],
    ['2024-02-29T00:00:00Z', Date.UTC(2024, 1, 29)],
    ['2000-02-29T00:00:00Z', Date.UTC(2000, 1, 29)],
  ])('%s', (s, ms) => {
    expect(parseIsoToMs(s)).toBe(ms);
  });

  it.each<unknown>([
    null, undefined, '', 'soon', '1789566000', '2026-02-30T00:00:00Z', '2025-02-29T00:00:00Z', '1900-02-29T00:00:00Z', '2026-13-01T00:00:00Z',
    '2026-00-10T00:00:00Z', '2026-09-16T24:00:00Z', '2026-09-16T13:60:00Z', '2026-09-16T13:30:61Z', '2026-09-16T13:30:00+24:00',
    '2026-09-16T13:30:00 PST', '16/09/2026', 1789566000, {},
  ])('rejects %j', (s) => {
    expect(parseIsoToMs(s as string)).toBeNull();
  });
});

describe('windowLabel / limitScopeForKind', () => {
  it.each<[UsageWindow['key'], string]>([
    ['five_hour', 'Session'], ['seven_day', 'Weekly'], ['seven_day_opus', 'Opus weekly'], ['seven_day_sonnet', 'Sonnet weekly'],
    ['seven_day_overage_included', 'Fable weekly'], ['model:Fable', 'Fable weekly'],
  ])('%s -> %s', (key, label) => {
    expect(windowLabel(key)).toBe(label);
  });

  it('scopes account vs model windows (TF 4.5)', () => {
    expect(limitScopeForKind('five_hour')).toBe('account');
    expect(limitScopeForKind('seven_day')).toBe('account');
    expect(limitScopeForKind('unknown')).toBe('account');
    for (const k of ['seven_day_opus', 'seven_day_sonnet', 'seven_day_overage_included', 'model:Fable'] as const) {
      expect(limitScopeForKind(k)).toBe('model');
    }
  });
});

describe('windowsFromGetUsage (TF 4.3, 0–100 + ISO)', () => {
  it('normalizes the default-profile example', () => {
    expect(windowsFromGetUsage(GET_USAGE_DEFAULT)).toEqual<UsageWindow[]>([
      { key: 'five_hour', label: 'Session', usedPct: 3, resetsAt: utc(9, 16, 13, 30, 0, 355) },
      { key: 'seven_day', label: 'Weekly', usedPct: 70, resetsAt: utc(9, 17, 9, 0, 0, 355) },
      { key: 'model:Fable', label: 'Fable weekly', usedPct: 23, resetsAt: utc(9, 18, 18) },
    ]);
  });

  it('keeps a 0 % window without a reset ("window not started")', () => {
    expect(windowsFromGetUsage(GET_USAGE_WORK)).toEqual<UsageWindow[]>([
      { key: 'five_hour', label: 'Session', usedPct: 0, resetsAt: null },
      { key: 'seven_day', label: 'Weekly', usedPct: 46, resetsAt: utc(9, 19, 1, 0, 0, 123) },
    ]);
  });

  it('keeps null utilization null and reads every fixed window', () => {
    const r: GetUsageResponse = {
      subscription_type: 'max', rate_limits_available: true,
      rate_limits: {
        seven_day_overage_included: win(12, '2026-09-20T00:00:00Z'), five_hour: win(null, null), seven_day: win(101, 'garbage'),
        seven_day_sonnet: win(55, null), seven_day_opus: win(99.5, '2026-09-18T21:00:00.000001+00:00'),
      },
    };
    expect(windowsFromGetUsage(r)).toEqual<UsageWindow[]>([
      { key: 'five_hour', label: 'Session', usedPct: null, resetsAt: null },
      { key: 'seven_day', label: 'Weekly', usedPct: 101, resetsAt: null },
      { key: 'seven_day_opus', label: 'Opus weekly', usedPct: 99.5, resetsAt: utc(9, 18, 21) },
      { key: 'seven_day_sonnet', label: 'Sonnet weekly', usedPct: 55, resetsAt: null },
      { key: 'seven_day_overage_included', label: 'Fable weekly', usedPct: 12, resetsAt: utc(9, 20, 0) },
    ]);
  });

  it('returns [] without rate limits (API key, Bedrock, missing scope)', () => {
    expect(windowsFromGetUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null })).toEqual([]);
    expect(windowsFromGetUsage(null as unknown as GetUsageResponse)).toEqual([]);
    expect(windowsFromGetUsage({} as GetUsageResponse)).toEqual([]);
  });

  it('decodes leniently: bad entries skipped, first model_scoped name wins, non-number utilization -> null', () => {
    const r = {
      subscription_type: 'max', rate_limits_available: true,
      rate_limits: {
        five_hour: 'nope', seven_day: { utilization: '70', resets_at: 12 },
        model_scoped: [null, { display_name: '' }, { utilization: 5 }, { display_name: ' Fable ', utilization: 23, resets_at: null },
          { display_name: 'Fable', utilization: 99, resets_at: null }, { display_name: 'Nova', utilization: 1, resets_at: '2026-09-18T18:00:00Z' }],
      },
    } as unknown as GetUsageResponse;
    expect(windowsFromGetUsage(r)).toEqual<UsageWindow[]>([
      { key: 'seven_day', label: 'Weekly', usedPct: null, resetsAt: null },
      { key: 'model:Fable', label: 'Fable weekly', usedPct: 23, resetsAt: null },
      { key: 'model:Nova', label: 'Nova weekly', usedPct: 1, resetsAt: utc(9, 18, 18) },
    ]);
  });

  it('accepts a bare usage body (cachedUsageUtilization.utilization)', () => {
    const body = GET_USAGE_DEFAULT.rate_limits!;
    const expected = windowsFromGetUsage(GET_USAGE_DEFAULT);
    expect(windowsFromUsageBody(body)).toEqual(expected);
    expect(windowsFromGetUsage(body as unknown as GetUsageResponse)).toEqual(expected);
    expect(windowsFromUsageBody(undefined)).toEqual([]);
    expect(windowsFromUsageBody([1, 2])).toEqual([]);
  });
});

describe('windowsFromRateLimitInfo (TF 4.2/4.4, fraction ×100 + epoch s)', () => {
  const expected: UsageWindow[] = [
    { key: 'five_hour', label: 'Session', usedPct: 0, resetsAt: 1789566000_000 },
    { key: 'seven_day', label: 'Weekly', usedPct: 46, resetsAt: 1789754400_000 },
  ];

  it('normalizes the TF example (info or whole frame)', () => {
    expect(windowsFromRateLimitInfo(RATE_LIMIT_EVENT.rate_limit_info)).toEqual(expected);
    expect(windowsFromRateLimitInfo(RATE_LIMIT_EVENT)).toEqual(expected);
  });

  it('keeps utilization above 1 above 100 and avoids float noise', () => {
    const w = windowsFromRateLimitInfo({
      status: 'rejected',
      unifiedWindows: { seven_day_overage_included: { utilization: 1.07, resetsAt: 1789754400 }, five_hour: { utilization: 0.29, resetsAt: 1789566000.5 } },
    });
    expect(w).toEqual<UsageWindow[]>([
      { key: 'five_hour', label: 'Session', usedPct: 29, resetsAt: 1789566000_500 },
      { key: 'seven_day_overage_included', label: 'Fable weekly', usedPct: 107, resetsAt: 1789754400_000 },
    ]);
  });

  it('adds the top-level rateLimitType window when unifiedWindows lacks it', () => {
    expect(windowsFromRateLimitInfo({ status: 'allowed_warning', rateLimitType: 'seven_day_opus', utilization: 0.92, resetsAt: 1789754400 }))
      .toEqual([{ key: 'seven_day_opus', label: 'Opus weekly', usedPct: 92, resetsAt: 1789754400_000 }]);
    // unifiedWindows wins over the top-level copy; no utilization or 'overage' -> nothing added
    expect(windowsFromRateLimitInfo({ ...RATE_LIMIT_EVENT.rate_limit_info, utilization: 0.99 })).toEqual(expected);
    expect(windowsFromRateLimitInfo({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1789754400 })).toEqual([]);
    expect(windowsFromRateLimitInfo({ status: 'rejected', rateLimitType: 'overage', utilization: 1, resetsAt: 1789754400 })).toEqual([]);
  });

  it('ignores garbage', () => {
    for (const bad of [null, undefined, 42, 'x', [], {}, { unifiedWindows: { five_hour: null, seven_day: {}, cinder_cove: { utilization: 1 } } }]) {
      expect(windowsFromRateLimitInfo(bad)).toEqual([]);
    }
    expect(windowsFromRateLimitInfo({ unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 0 } } }))
      .toEqual([{ key: 'five_hour', label: 'Session', usedPct: 50, resetsAt: null }]);
  });
});

describe('classifyRateLimitEvent (TF 4.5)', () => {
  const rejected = (o: Record<string, unknown>) => ({ status: 'rejected', overageStatus: 'rejected', isUsingOverage: false, ...o });

  it('allowed: windows only', () => {
    const r = classifyRateLimitEvent(ACC, RATE_LIMIT_EVENT.rate_limit_info, NOW);
    expect(r).toEqual({ windows: windowsFromRateLimitInfo(RATE_LIMIT_EVENT.rate_limit_info) });
    expect(classifyRateLimitEvent(ACC, RATE_LIMIT_EVENT, NOW)).toEqual(r);
  });

  it.each<[string, Record<string, unknown>, Omit<LimitBlock, 'accountId' | 'observedAt'>]>([
    ['five_hour', { rateLimitType: 'five_hour', resetsAt: 1789566000 }, { kind: 'five_hour', scope: 'account', resetsAt: 1789566000_000 }],
    ['seven_day', { rateLimitType: 'seven_day', resetsAt: 1789754400 }, { kind: 'seven_day', scope: 'account', resetsAt: 1789754400_000 }],
    ['opus', { rateLimitType: 'seven_day_opus', resetsAt: 1789754400 }, { kind: 'seven_day_opus', scope: 'model', resetsAt: 1789754400_000 }],
    ['sonnet', { rateLimitType: 'seven_day_sonnet', resetsAt: 1789754400 }, { kind: 'seven_day_sonnet', scope: 'model', resetsAt: 1789754400_000 }],
    ['fable', { rateLimitType: 'seven_day_overage_included', resetsAt: 1789754400 }, { kind: 'seven_day_overage_included', scope: 'model', resetsAt: 1789754400_000 }],
    ['overage', { rateLimitType: 'overage', overageResetsAt: 1790812800 }, { kind: 'unknown', scope: 'billing', resetsAt: 1790812800_000 }],
    ['credits_required', { rateLimitType: 'seven_day_overage_included', errorCode: 'credits_required' }, { kind: 'seven_day_overage_included', scope: 'billing', resetsAt: null }],
    ['no type', {}, { kind: 'unknown', scope: 'account', resetsAt: null }],
    ['reset from unifiedWindows', { rateLimitType: 'seven_day', unifiedWindows: { seven_day: { utilization: 1, resetsAt: 1789754400 } } },
      { kind: 'seven_day', scope: 'account', resetsAt: 1789754400_000 }],
  ])('rejected %s -> block', (_name, info, block) => {
    const r = classifyRateLimitEvent(ACC, rejected(info), NOW);
    expect(r.block).toEqual({ accountId: ACC, observedAt: NOW, ...block });
    expect(r.warning).toBeUndefined();
    expect(r.billingViaOverage).toBeUndefined();
  });

  it('rejected while extra usage serves requests -> billing flag, no block', () => {
    const r = classifyRateLimitEvent(ACC, rejected({ rateLimitType: 'five_hour', resetsAt: 1789566000, overageStatus: 'allowed', isUsingOverage: true }), NOW);
    expect(r).toEqual({ windows: [], billingViaOverage: true });
    // isUsingOverage absent: derived from overageStatus (TF 4.2)
    const derived = { status: 'rejected', rateLimitType: 'five_hour', overageStatus: 'allowed_warning' };
    expect(classifyRateLimitEvent(ACC, derived, NOW)).toEqual({ windows: [], billingViaOverage: true });
    expect(classifyRateLimitEvent(ACC, { ...derived, overageStatus: 'rejected' }, NOW).block?.kind).toBe('five_hour');
  });

  it('allowed_warning -> warning', () => {
    const info = {
      status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.92, resetsAt: 1789566000, isUsingOverage: false,
      unifiedWindows: { five_hour: { utilization: 0.92, resetsAt: 1789566000 }, seven_day: { utilization: 0.46, resetsAt: 1789754400 } },
    };
    const r = classifyRateLimitEvent(ACC, info, NOW);
    expect(r.warning).toEqual({ accountId: ACC, kind: 'five_hour', usedPct: 92, resetsAt: 1789566000_000, observedAt: NOW });
    expect(r.block).toBeUndefined();
    expect(r.windows.map((w) => w.usedPct)).toEqual([92, 46]);
    // missing top-level utilization/reset: taken from the matching window
    const fallback = classifyRateLimitEvent(ACC, { ...info, utilization: undefined, resetsAt: undefined, rateLimitType: 'seven_day' }, NOW);
    expect(fallback.warning).toEqual({ accountId: ACC, kind: 'seven_day', usedPct: 46, resetsAt: 1789754400_000, observedAt: NOW });
  });

  it('grace latch -> warning; rejected wins over grace', () => {
    const grace = classifyRateLimitEvent(ACC, { status: 'allowed', rateLimitGraceActive: true }, NOW);
    expect(grace.warning).toEqual({ accountId: ACC, kind: 'unknown', usedPct: null, resetsAt: null, observedAt: NOW });
    const both = classifyRateLimitEvent(ACC, rejected({ rateLimitType: 'five_hour', rateLimitGraceActive: true }), NOW);
    expect(both.block?.kind).toBe('five_hour');
    expect(both.warning).toBeUndefined();
  });

  it('ignores garbage', () => {
    for (const bad of [null, undefined, 'rejected', 7, { status: 'nope' }]) {
      expect(classifyRateLimitEvent(ACC, bad, NOW)).toEqual({ windows: [] });
    }
  });
});

/** TF 4.2 false positives: `error:"rate_limit"` that is not a usage limit. */
const FALSE_POSITIVES = [
  'API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited',
  'API Error: Request rejected (429) · this may be a temporary capacity issue',
  'Opus is experiencing high load, please use /model to switch to Sonnet',
  'Fable is experiencing high load, please use /model to switch to another model',
  'API Error: Usage credits required for 1M context · run /extra-usage to enable',
  'No response requested.',
  '',
  "API Error: You've hit your session limit",
  '429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limited"}}',
];

/** Limit texts (TF 4.2 seen variants + fake CLI texts) -> kind + scope. */
const LIMIT_TEXTS: [string, LimitBlock['kind'], LimitBlock['scope']][] = [
  ["You've hit your session limit · resets 3pm (UTC)", 'five_hour', 'account'],
  ["You've hit your 5-hour limit · resets 3pm (UTC)", 'five_hour', 'account'],   // the wording since 2.1.312
  ["You've hit your weekly limit · resets Aug 10 at 9pm (UTC)", 'seven_day', 'account'],
  ["You've hit your monthly spend limit · raise it at claude.ai/settings/usage · your weekly limit resets Sep 14 at 9pm (UTC)", 'seven_day', 'account'],
  ["You've hit your monthly spend limit · raise it at claude.ai/settings/usage · your session limit resets 2pm (UTC)", 'five_hour', 'account'],
  ["You've hit your Opus limit · resets Sep 18 at 9pm (UTC)", 'seven_day_opus', 'model'],
  ["You've hit your Sonnet limit · resets Sep 18 at 9pm (UTC)", 'seven_day_sonnet', 'model'],
  ["You've reached your Fable limit. Switch to another model, or manage usage credits at claude.ai/settings/usage", 'seven_day_overage_included', 'model'],
  ["You've hit your usage credit limit · resets Oct 1 (UTC)", 'unknown', 'billing'],
  ["You've hit your monthly spend limit · raise it at claude.ai/settings/usage", 'unknown', 'billing'],
  ["You've hit your limit", 'unknown', 'account'],
  ["You're out of extra usage · resets Oct 1 (UTC)", 'unknown', 'billing'],
  ["You're out of usage credits · add more at claude.ai/settings/usage", 'unknown', 'billing'],
  ['Your org is out of usage · add funds to continue', 'unknown', 'billing'],
  ['Your org is out of usage · contact your admin', 'unknown', 'billing'],
  ["Your seat type doesn't include usage credits", 'unknown', 'billing'],
  ["Your seat type doesn't include extra usage", 'unknown', 'billing'],
  ['Your usage allocation has been disabled by your admin', 'unknown', 'billing'],
  ["Your group's usage limit is set to $0", 'unknown', 'billing'],
  ['Fable 5 requires usage credits. Turn on extra usage to continue.', 'seven_day_overage_included', 'billing'],
  // CLI 2.1.292's https:// links (TF 4.2): only the tail changed, so each classifies as its bare form does.
  ["You've hit your monthly spend limit · raise it at https://claude.ai/settings/usage?from=cc_cli_limit_message · your session limit resets 2pm (UTC)", 'five_hour', 'account'],
  ["You've hit your monthly spend limit · raise it at https://claude.ai/settings/usage?from=cc_cli_limit_message", 'unknown', 'billing'],
  ["You've reached your Fable limit. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.", 'seven_day_overage_included', 'model'],
  ["You've reached your Fable limit. Switch to another model, or manage usage credits at https://claude.ai/admin-settings/usage, to continue.", 'seven_day_overage_included', 'model'],
  ["You're out of usage credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.", 'unknown', 'billing'],
  ["You've hit your team's shared budget. Switch to another model, or manage usage credits at https://claude.ai/admin-settings/usage, to continue.", 'unknown', 'billing'],
];

describe('isUsageLimitText / limitKindFromText', () => {
  it('matches every SDK prefix (TF 4.2)', () => {
    expect(USAGE_LIMIT_ERROR_PREFIXES).toHaveLength(12);
    for (const p of USAGE_LIMIT_ERROR_PREFIXES) expect(isUsageLimitText(`${p} · details`)).toBe(true);
    expect(isUsageLimitText("  You've hit your session limit")).toBe(true);
  });

  it.each(FALSE_POSITIVES)('false positive: %j', (text) => {
    expect(isUsageLimitText(text)).toBe(false);
  });

  it("2.1.292's credits-only wording for a model other than Fable matches no SDK prefix, so it is no limit text (TF 4.2)", () => {
    expect(isUsageLimitText('Opus 5.5 requires usage credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.')).toBe(false);
  });

  it('rejects non-strings and warnings/transitions', () => {
    for (const t of [null, undefined, 3, {}, "You've used 90% of your session limit", "You're close to your weekly limit", "You're now using extra usage"]) {
      expect(isUsageLimitText(t)).toBe(false);
    }
  });

  it('earliest label wins, case-insensitive', () => {
    expect(limitKindFromText("You've hit your weekly limit · your session limit resets 2pm")).toBe('seven_day');
    expect(limitKindFromText("you've hit your SESSION LIMIT")).toBe('five_hour');
    expect(limitKindFromText('Opus is experiencing high load')).toBe('unknown');
  });
});

describe('classifyResultFrame (TF 4.5)', () => {
  it('TF example without a prior event -> block parsed from the text, resetsAt null', () => {
    expect(classifyResultFrame(ACC, LIMIT_RESULT, NOW)).toEqual({
      block: { accountId: ACC, kind: 'five_hour', scope: 'account', resetsAt: null, message: LIMIT_RESULT.result, observedAt: NOW },
    });
  });

  it.each(LIMIT_TEXTS)('%s', (text, kind, scope) => {
    const r = classifyResultFrame(ACC, { ...LIMIT_RESULT, result: text }, NOW);
    expect(r).toEqual({ block: { accountId: ACC, kind, scope, resetsAt: null, message: text, observedAt: NOW } });
  });

  it('uses the rejected rate_limit_event block of this turn (its kind and reset)', () => {
    const last: LimitBlock = { accountId: ACC, kind: 'seven_day', scope: 'account', resetsAt: 1789754400_000, observedAt: NOW - 1000 };
    expect(classifyResultFrame(ACC, LIMIT_RESULT, NOW, last)).toEqual({ block: { ...last, message: LIMIT_RESULT.result } });
    const withMessage = { ...last, message: 'from event' };
    expect(classifyResultFrame(ACC, LIMIT_RESULT, NOW, withMessage).block).toBe(withMessage);
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, result: '' }, NOW, last).block).toBe(last);
    // a non-limit text after a rejected event still uses the event block, but never becomes its message
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, result: 'No response requested.' }, NOW, last).block).toBe(last);
    // an 'API Error:' text never blocks, even after a rejected event (TF 4.2 false positives)
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, result: FALSE_POSITIVES[0] }, NOW, last)).toEqual({ transient: true });
  });

  it.each(FALSE_POSITIVES)('429 false positive -> transient: %j', (text) => {
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, result: text }, NOW)).toEqual({ transient: true });
  });

  it('only errors count', () => {
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, is_error: false }, NOW)).toEqual({});
    expect(classifyResultFrame(ACC, { type: 'result', subtype: 'success', is_error: false, result: "You've hit your session limit" }, NOW)).toEqual({});
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, api_error_status: 500, result: 'API Error: 500 Internal server error' }, NOW)).toEqual({});
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, api_error_status: 400, result: 'Prompt is too long' }, NOW, { accountId: ACC, kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: NOW })).toEqual({});
    for (const bad of [null, undefined, 'result', 429]) expect(classifyResultFrame(ACC, bad, NOW)).toEqual({});
  });

  it('a usage-limit text blocks without api_error_status; a string "429" counts as 429', () => {
    const { api_error_status: _drop, ...noStatus } = LIMIT_RESULT;
    expect(classifyResultFrame(ACC, noStatus, NOW).block?.kind).toBe('five_hour');
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, api_error_status: '429', result: 'No response requested.' }, NOW)).toEqual({ transient: true });
    expect(classifyResultFrame(ACC, { ...LIMIT_RESULT, result: undefined }, NOW)).toEqual({ transient: true });
  });
});

describe('classifyTranscriptRecord (TF 4.5)', () => {
  const text = JSONL_RECORD.message.content[0]!.text;
  const record = (t: string, extra: Record<string, unknown> = {}) => ({
    type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', apiErrorStatus: 429,
    message: { model: '<synthetic>', content: [{ type: 'text', text: t }] }, ...extra,
  });

  it('TF JSONL example -> block from quotaLimits (epoch s -> ms)', () => {
    expect(classifyTranscriptRecord(ACC, JSONL_RECORD, NOW)).toEqual({
      block: { accountId: ACC, kind: 'five_hour', scope: 'account', resetsAt: 1789477200_000, message: text, observedAt: NOW },
    });
  });

  it('quotaLimits kinds and scopes', () => {
    const q = (o: Record<string, unknown>) => classifyTranscriptRecord(ACC, { ...JSONL_RECORD, quotaLimits: { ...JSONL_RECORD.quotaLimits, ...o } }, NOW).block;
    expect(q({ rateLimitType: 'seven_day', resetsAt: 1789754400 })).toMatchObject({ kind: 'seven_day', scope: 'account', resetsAt: 1789754400_000 });
    expect(q({ rateLimitType: 'seven_day_opus' })).toMatchObject({ kind: 'seven_day_opus', scope: 'model' });
    expect(q({ rateLimitType: 'overage', resetsAt: undefined, overageResetsAt: 1790812800 })).toMatchObject({ kind: 'unknown', scope: 'billing', resetsAt: 1790812800_000 });
    expect(q({ isUsingOverage: true, overageStatus: 'allowed' })).toBeUndefined();
  });

  it('Fable variant without quotaLimits (errorDetails instead)', () => {
    const fable = record("You've reached your Fable limit. Switch to another model, or manage usage credits at claude.ai/settings/usage", {
      errorDetails: '429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limited"}}',
    });
    expect(classifyTranscriptRecord(ACC, fable, NOW)).toEqual({
      block: { accountId: ACC, kind: 'seven_day_overage_included', scope: 'model', resetsAt: null, message: fable.message.content[0]!.text, observedAt: NOW },
    });
  });

  it.each(LIMIT_TEXTS)('text only (pre-2.1.247 records): %s', (t, kind, scope) => {
    expect(classifyTranscriptRecord(ACC, record(t), NOW)).toEqual({ block: { accountId: ACC, kind, scope, resetsAt: null, message: t, observedAt: NOW } });
  });

  it.each(FALSE_POSITIVES)('false positive -> no block: %j', (t) => {
    expect(classifyTranscriptRecord(ACC, record(t), NOW)).toEqual({});
  });

  it('accepts a stream assistant frame with error (no isApiErrorMessage on the wire, TF 4.2)', () => {
    const frame = { type: 'assistant', error: 'rate_limit', parent_tool_use_id: null, session_id: '<uuid>', uuid: '<uuid>',
      message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your session limit · resets 2:10pm (UTC)" }] } };
    expect(classifyTranscriptRecord(ACC, frame, NOW).block).toMatchObject({ kind: 'five_hour', scope: 'account', resetsAt: null });
  });

  it('ignores model output, other records and garbage', () => {
    const modelText = { type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your session limit, so I stopped." }] } };
    expect(classifyTranscriptRecord(ACC, modelText, NOW)).toEqual({});
    expect(classifyTranscriptRecord(ACC, { ...record("You've hit your session limit"), isApiErrorMessage: false }, NOW)).toEqual({});
    expect(classifyTranscriptRecord(ACC, { ...record("You've hit your session limit"), type: 'user' }, NOW)).toEqual({});
    expect(classifyTranscriptRecord(ACC, record('OAuth token has expired or been revoked · Please run /login', { error: 'authentication_failed', apiErrorStatus: 401 }), NOW)).toEqual({});
    expect(classifyTranscriptRecord(ACC, { ...record(''), quotaLimits: { status: 'allowed' } }, NOW)).toEqual({});
    for (const bad of [null, undefined, 'x', 1, [], { type: 'assistant', isApiErrorMessage: true }]) expect(classifyTranscriptRecord(ACC, bad, NOW)).toEqual({});
  });

  it('reads string content and multiple text blocks', () => {
    const r = { type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { content: "You've hit your weekly limit · resets Sep 18" } };
    expect(classifyTranscriptRecord(ACC, r, NOW).block?.kind).toBe('seven_day');
    const multi = { ...r, message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: "You've hit your Opus limit" }] } };
    expect(classifyTranscriptRecord(ACC, multi, NOW).block?.kind).toBe('seven_day_opus');
  });
});

describe('effectiveUsedPct (TF 4.6)', () => {
  const w = (usedPct: number | null, resetsAt: number | null): UsageWindow => ({ key: 'five_hour', label: 'Session', usedPct, resetsAt });
  it('expired windows are fresh; unknown stays null', () => {
    expect(effectiveUsedPct(w(80, NOW + 1), NOW)).toBe(80);
    expect(effectiveUsedPct(w(80, NOW), NOW)).toBe(0);
    expect(effectiveUsedPct(w(null, NOW - 1), NOW)).toBe(0);
    expect(effectiveUsedPct(w(null, NOW + 1), NOW)).toBeNull();
    expect(effectiveUsedPct(w(0, null), NOW)).toBe(0);
    expect(effectiveUsedPct(w(Number.NaN, null), NOW)).toBeNull();
  });
});
