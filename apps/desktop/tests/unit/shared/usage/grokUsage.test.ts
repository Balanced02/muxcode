// windowsFromGrokBilling (ARCHITECTURE §5.7; grok design D9; TF 10.8): a weekly credit period is the `seven_day` window labelled
// "Weekly credits", its percentage clamped to 0–100 and its reset `currentPeriod.end` as epoch ms; any other period, or none, gives no
// window and says why. Shapes from TF 10.8 with placeholder values.
import { describe, expect, it } from 'vitest';
import { GROK_WEEKLY_CREDITS_LABEL, windowsFromGrokBilling } from '@shared/usage/grokUsage';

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
