// windowsFromGrokBilling (ARCHITECTURE §5.7; grok design D9; TF 10.8): a weekly credit period is the `seven_day` window labelled
// "Weekly credits", its percentage clamped to 0–100 and its reset `currentPeriod.end` as epoch ms; any other period, or none, gives no
// window and says why. classifyGrokTurn (grok design R3): a limit candidate blocks the account only when the credits say 100 %. Shapes
// from TF 10.8 with placeholder values.
import { describe, expect, it } from 'vitest';
import {
  classifyGrokTurn, GROK_CREDITS_USED_UP, GROK_LIMIT_TEXTS, GROK_WEEKLY_CREDITS_LABEL, grokLimitCandidate, hasGrokLimitText, isGrokLimitReply,
  windowsFromGrokBilling, type GrokBilling,
} from '@shared/usage/grokUsage';

const END = Date.UTC(2026, 9, 27, 0, 0, 0);
const billing = (o: { pct?: unknown; type?: unknown; end?: unknown; tier?: unknown } = {}) => ({
  config: {
    creditUsagePercent: 'pct' in o ? o.pct : 1,
    currentPeriod: { type: 'type' in o ? o.type : 'USAGE_PERIOD_TYPE_WEEKLY', start: '2026-10-20T00:00:00+00:00', end: 'end' in o ? o.end : '2026-10-27T00:00:00+00:00' },
    prepaidBalance: { val: 0 }, isUnifiedBillingUser: true, billingPeriodStart: '2026-10-01T00:00:00+00:00', billingPeriodEnd: '2026-11-01T00:00:00+00:00',
  },
  subscription_tier: 'tier' in o ? o.tier : 'SuperGrok',
});
const week = (usedPct: number | null, resetsAt: number | null = END) => [{ key: 'seven_day', label: 'Weekly credits', usedPct, resetsAt }];

describe('windowsFromGrokBilling', () => {
  it.each([
    ['the TF 10.8 shape (+00:00)', billing(), week(1)],
    ['a float percentage', billing({ pct: 37.5 }), week(37.5)],
    ['a numeric string percentage', billing({ pct: '12' }), week(12)],
    ['over 100 is clamped', billing({ pct: 140 }), week(100)],
    ['under 0 is clamped', billing({ pct: -3 }), week(0)],
    ['no percentage is null', billing({ pct: null }), week(null)],
    ['a non-number percentage is null', billing({ pct: 'lots' }), week(null)],
    ['a Z reset', billing({ end: '2026-10-27T00:00:00Z' }), week(1)],
    ['a +00:00 reset with microseconds', billing({ end: '2026-10-27T00:00:00.123456+00:00' }), week(1, END + 123)],
    ['another offset', billing({ end: '2026-10-26T19:00:00-05:00' }), week(1)],
    ['an unreadable reset is null', billing({ end: 'next week' }), week(1, null)],
  ])('%s', (_name, raw, windows) => {
    const r = windowsFromGrokBilling(raw);
    expect(r.windows).toEqual(windows);
    expect(r.error).toBeUndefined();
  });

  it('keeps what MuxCode reads of the answer', () => {
    expect(windowsFromGrokBilling(billing({ pct: 140 })).billing).toEqual({
      creditUsagePercent: 140, periodType: 'USAGE_PERIOD_TYPE_WEEKLY', periodEnd: END, subscriptionTier: 'SuperGrok',
    });
    expect(GROK_WEEKLY_CREDITS_LABEL).toBe('Weekly credits');
  });

  it('a period that is not weekly gives no window and a note; so does none', () => {
    expect(windowsFromGrokBilling(billing({ type: 'USAGE_PERIOD_TYPE_MONTHLY', pct: 50 }))).toEqual({
      billing: { creditUsagePercent: 50, periodType: 'USAGE_PERIOD_TYPE_MONTHLY', periodEnd: END, subscriptionTier: 'SuperGrok' },
      windows: [], error: 'Grok reports a monthly credit period MuxCode does not show yet',
    });
    expect(windowsFromGrokBilling(billing({ type: 'BIWEEKLY' })).error).toBe('Grok reports a BIWEEKLY credit period MuxCode does not show yet');
    expect(windowsFromGrokBilling(billing({ type: null }))).toMatchObject({ windows: [], error: 'Grok reports no credit period' });
    expect(windowsFromGrokBilling({ config: {} })).toMatchObject({ windows: [], error: 'Grok reports no credit period' });
  });

  it('something that is not a billing answer gives nothing, never a throw', () => {
    for (const raw of [null, undefined, 'x', 42, [], [billing()]]) {
      const r = windowsFromGrokBilling(raw);
      expect(r.windows).toEqual([]);
      expect(r.billing).toBeUndefined();
      expect(r.error).toBeTruthy();
    }
  });
});

describe('Grok limits', () => {
  const NOW = Date.UTC(2026, 9, 21, 12, 0, 0);
  const weekly = (pct: number | null): GrokBilling => ({ creditUsagePercent: pct, periodType: 'USAGE_PERIOD_TYPE_WEEKLY', periodEnd: END, subscriptionTier: 'SuperGrok' });

  it('the texts are TF 10.8\'s, with U+2019 apostrophes and no ASCII one', () => {
    expect(GROK_LIMIT_TEXTS).toContain('You\u2019ve hit the rate limit for your plan.');
    expect(GROK_LIMIT_TEXTS).toContain('You\u2019ve hit your team\u2019s API rate limit.');
    expect(GROK_LIMIT_TEXTS).toContain('Grok is temporarily overloaded. Please try again in a moment.');
    expect(GROK_LIMIT_TEXTS.some((t) => t.includes("'"))).toBe(false);
  });

  it('hasGrokLimitText: a text or a keyword anywhere in an error, either apostrophe, any case', () => {
    expect(hasGrokLimitText('Error: You\u2019ve hit the rate limit for your plan. Upgrade your account or try again later.')).toBe(true);
    expect(hasGrokLimitText("you've hit your spending cap.")).toBe(true);
    expect(hasGrokLimitText('upstream: status 429 Too Many Requests')).toBe(true);
    expect(hasGrokLimitText('insufficient_quota')).toBe(true);
    expect(hasGrokLimitText('Internal error')).toBe(false);
    expect(hasGrokLimitText(undefined)).toBe(false);
    expect(hasGrokLimitText(42)).toBe(false);
  });

  it('isGrokLimitReply: only a reply that opens with one of the texts, never a keyword', () => {
    expect(isGrokLimitReply('  You\u2019ve hit the rate limit for your plan. Upgrade your account or try again later.')).toBe(true);
    expect(isGrokLimitReply('Model is temporarily overloaded. Try again in a moment.')).toBe(true);
    expect(isGrokLimitReply('HTTP 429 means too many requests; you\u2019ve hit the rate limit for your plan.')).toBe(false);
    expect(isGrokLimitReply('status 429')).toBe(false);
    expect(isGrokLimitReply('')).toBe(false);
  });

  it('isGrokLimitReply: a short label counts only as the whole first line, so a reply that opens with it in prose is not one', () => {
    expect(isGrokLimitReply('Rate limited')).toBe(true);
    expect(isGrokLimitReply('  Rate limited.\nTry again later.')).toBe(true);
    expect(isGrokLimitReply('Rate limited (HTTP 429)')).toBe(true);
    expect(isGrokLimitReply('subscription:free-usage-exhausted')).toBe(true);
    expect(isGrokLimitReply('Rate limited endpoints should back off with jitter.\nHere is how.')).toBe(false);
    expect(isGrokLimitReply('Rate limited: here is how to handle a 429.')).toBe(false);
    expect(isGrokLimitReply('subscription:free-usage-exhausted is the code your client sees')).toBe(false);
    // A sentence still opens a reply that goes on (Grok adds its advice after it, TF 10.8).
    expect(isGrokLimitReply('You\u2019ve hit the rate limit for your plan. Upgrade your account or try again later.')).toBe(true);
  });

  it('grokLimitCandidate: the retry flag, a limit-shaped errorKind, a text, a JSON-RPC error', () => {
    expect(grokLimitCandidate({ rateLimited: true })).toBe(true);
    expect(grokLimitCandidate({ errorKind: 'rate_limited' })).toBe(true);
    expect(grokLimitCandidate({ errorKind: 'usage_limit_reached' })).toBe(true);
    expect(grokLimitCandidate({ errorKind: 'api' })).toBe(false);
    expect(grokLimitCandidate({ errorText: 'You hit your weekly limit.' })).toBe(true);
    expect(grokLimitCandidate({ rpcError: { code: -32603, message: 'Rate limited' } })).toBe(true);
    expect(grokLimitCandidate({ rpcError: { code: -32603, message: 'Internal error' } })).toBe(false);
    expect(grokLimitCandidate({})).toBe(false);
  });

  it('grokLimitCandidate: the retry flag alone is no candidate on a turn that ended normally (a retry grok recovered from, TF 10.8)', () => {
    expect(grokLimitCandidate({ rateLimited: true, endedNormally: true })).toBe(false);
    expect(grokLimitCandidate({ rateLimited: true, endedNormally: false })).toBe(true);
    expect(grokLimitCandidate({ rateLimited: true, errorKind: 'rate_limited', endedNormally: true })).toBe(true);
    expect(grokLimitCandidate({ rateLimited: true, errorText: 'You hit your weekly limit.', endedNormally: true })).toBe(true);
    expect(classifyGrokTurn('g1', { rateLimited: true, endedNormally: true }, weekly(100), NOW)).toEqual({});
  });

  it('classifyGrokTurn: 100 % blocks the account until the period ends; a monthly period is unknown', () => {
    expect(classifyGrokTurn('g1', { rateLimited: true }, weekly(100), NOW)).toEqual({
      block: { accountId: 'g1', kind: 'seven_day', scope: 'account', resetsAt: END, message: GROK_CREDITS_USED_UP, observedAt: NOW },
    });
    expect(classifyGrokTurn('g1', { errorKind: 'rate_limited' }, { ...weekly(120), periodType: 'USAGE_PERIOD_TYPE_MONTHLY' }, NOW)).toEqual({
      block: { accountId: 'g1', kind: 'unknown', scope: 'account', resetsAt: END, message: 'Grok credits used up', observedAt: NOW },
    });
  });

  it('classifyGrokTurn: below 100, no percentage or no credits read is transient, a spending-cap text included (R3)', () => {
    expect(classifyGrokTurn('g1', { rateLimited: true }, weekly(40), NOW)).toEqual({ transient: true });
    expect(classifyGrokTurn('g1', { rateLimited: true }, weekly(null), NOW)).toEqual({ transient: true });
    expect(classifyGrokTurn('g1', { errorText: 'You\u2019ve hit your spending cap.' }, undefined, NOW)).toEqual({ transient: true });
  });

  it('classifyGrokTurn: not a candidate is nothing, whatever the credits say', () => {
    expect(classifyGrokTurn('g1', {}, weekly(100), NOW)).toEqual({});
    expect(classifyGrokTurn('g1', { errorKind: 'api', errorText: 'Internal error' }, weekly(100), NOW)).toEqual({});
  });
});
