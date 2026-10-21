// @shared/grok/wire: the `_x.ai` decoders (ARCHITECTURE §5.3b; TF 10.3, 10.5, 10.8, 10.12). Shapes as captured, placeholders only.
import { describe, expect, it } from 'vitest';
import {
  GROK_BILLING_SIGNED_OUT_CODE, GROK_SESSION_UPDATE_METHODS, GROK_WEEKLY_PERIOD, billingErrorKind, decodeAuthInfo, decodeBilling,
  decodeCheckSubscription, decodeSessionsChanged, isReplayUpdate, xaiUpdateMeta, xaiUpdateOf,
} from '@shared/grok/wire';

describe('decodeCheckSubscription', () => {
  it('signed in (TF 10.3)', () => {
    const raw = {
      authenticated: true,
      meta: {
        email: 'alex@example.com', auth_mode: 'Oidc', team_id: '00000000-0000-7000-8000-00000000aaaa', is_team_principal: true, team_name: 'Acme Ltd',
        is_zdr: false, team_role: 'member', coding_data_retention_opt_out: false, can_administer_team: false, show_resolved_model: false,
        gate: null, subscription_tier: 'SuperGrok', feedback_trace_offer: false, backend_billed: false, future_key: 1,
      },
    };
    expect(decodeCheckSubscription(raw)).toEqual({
      authenticated: true, email: 'alex@example.com', authMode: 'Oidc', teamId: '00000000-0000-7000-8000-00000000aaaa', teamName: 'Acme Ltd',
      teamRole: 'member', isTeamPrincipal: true, subscriptionTier: 'SuperGrok', isZdr: false, backendBilled: false,
    });
  });

  it('signed out is {authenticated:false, meta:null}; a set gate is kept as is', () => {
    expect(decodeCheckSubscription({ authenticated: false, meta: null })).toEqual({ authenticated: false });
    expect(decodeCheckSubscription({ authenticated: 'yes', meta: { gate: { kind: 'paywall' } } })).toEqual({ authenticated: false, gate: { kind: 'paywall' } });
    expect(decodeCheckSubscription(null)).toBeUndefined();
    expect(decodeCheckSubscription([])).toBeUndefined();
  });
});

describe('decodeAuthInfo', () => {
  it('signed in (TF 10.3)', () => {
    expect(decodeAuthInfo({
      methodId: 'cached_token', email: 'alex@example.com', firstName: 'Alex', lastName: 'Example', profileImageUrl: null, teamId: null, teamName: null,
      teamRole: null, organizationId: null, organizationName: null, organizationRole: null, principalType: 'User',
      principalId: '00000000-0000-7000-8000-000000000001', userBlockedReason: null, teamBlockedReasons: [], codingDataRetentionOptOut: false,
    })).toEqual({
      methodId: 'cached_token', email: 'alex@example.com', firstName: 'Alex', lastName: 'Example', principalType: 'User',
      principalId: '00000000-0000-7000-8000-000000000001', teamBlockedReasons: [],
    });
  });

  it('signed out: every key null', () => {
    const keys = ['methodId', 'email', 'firstName', 'lastName', 'teamId', 'principalId', 'userBlockedReason', 'teamBlockedReasons'];
    expect(decodeAuthInfo(Object.fromEntries(keys.map((k) => [k, null])))).toEqual({ teamBlockedReasons: [] });
  });

  it('blocked reasons, read leniently', () => {
    expect(decodeAuthInfo({ userBlockedReason: 'policy', teamBlockedReasons: ['billing', { code: 'x' }, 3] })).toEqual({
      userBlockedReason: 'policy', teamBlockedReasons: ['billing', '{"code":"x"}'],
    });
    expect(decodeAuthInfo('x')).toBeUndefined();
  });
});

describe('decodeBilling', () => {
  it('the weekly credit period, ISO with +00:00 to epoch ms (TF 10.8)', () => {
    const b = decodeBilling({
      config: {
        creditUsagePercent: 1.0, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: '2026-10-19T00:00:00+00:00', end: '2026-10-26T00:00:00.000000+00:00' },
        prepaidBalance: { val: 0 }, isUnifiedBillingUser: true, billingPeriodStart: '2026-10-01T00:00:00+00:00', billingPeriodEnd: '2026-11-01T00:00:00+00:00',
      },
      subscription_tier: 'SuperGrok',
    });
    expect(b).toEqual({
      creditUsagePercent: 1, periodType: GROK_WEEKLY_PERIOD, periodStart: Date.UTC(2026, 9, 19), periodEnd: Date.UTC(2026, 9, 26),
      prepaidBalance: 0, isUnifiedBillingUser: true, subscriptionTier: 'SuperGrok',
    });
  });

  it('missing or unreadable fields read as absent; nothing is clamped', () => {
    expect(decodeBilling({})).toEqual({ creditUsagePercent: null, periodStart: null, periodEnd: null });
    expect(decodeBilling({ config: { creditUsagePercent: '42.5', currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY', end: 'soon' } } }))
      .toEqual({ creditUsagePercent: 42.5, periodType: 'USAGE_PERIOD_TYPE_MONTHLY', periodStart: null, periodEnd: null });
    expect(decodeBilling({ config: { creditUsagePercent: 130 } })?.creditUsagePercent).toBe(130);
    expect(decodeBilling({ config: { creditUsagePercent: Number.NaN } })?.creditUsagePercent).toBeNull();
    expect(decodeBilling(undefined)).toBeUndefined();
  });

  it('a failed billing call: -32000 is signed out, anything else the meter being unavailable (TF 10.12)', () => {
    expect(billingErrorKind(GROK_BILLING_SIGNED_OUT_CODE)).toBe('signed_out');
    expect(billingErrorKind(-32603)).toBe('unavailable');
    expect(billingErrorKind(undefined)).toBe('unavailable');
  });
});

describe('decodeSessionsChanged', () => {
  it('upserts with yolo, and close\'s removal (TF 10.5, TF 10.12)', () => {
    expect(decodeSessionsChanged({
      upserted: [{
        sessionId: '0190a000-0000-7000-8000-000000000000', title: 'Berths', cwd: '/Users/alex/Harbor', isWorktree: false, modelId: 'grok-4.5',
        reasoningEffort: 'low', yolo: false, activity: 'working', resident: true, lastChangeUnixMs: 1_790_000_000_000, origin: 'acp',
      }],
      removed: [],
    })).toEqual({
      upserted: [{
        sessionId: '0190a000-0000-7000-8000-000000000000', title: 'Berths', cwd: '/Users/alex/Harbor', isWorktree: false, modelId: 'grok-4.5',
        reasoningEffort: 'low', yolo: false, activity: 'working', resident: true, lastChangeUnixMs: 1_790_000_000_000, origin: 'acp',
      }],
      removed: [],
    });
    expect(decodeSessionsChanged({ upserted: [], removed: ['0190a000-0000-7000-8000-000000000000'] }))
      .toEqual({ upserted: [], removed: ['0190a000-0000-7000-8000-000000000000'] });
  });

  it('a yolo that is not a boolean is absent (the watch never reads a string as a mode); bad entries are skipped', () => {
    expect(decodeSessionsChanged({ upserted: [{ sessionId: 's', yolo: 'true' }, { yolo: true }, null, 'x'], removed: [1, '', 's2'] }))
      .toEqual({ upserted: [{ sessionId: 's' }], removed: ['s2'] });
    expect(decodeSessionsChanged(undefined)).toEqual({ upserted: [], removed: [] });
  });
});

describe('xaiUpdateOf', () => {
  it('reads params.update.sessionUpdate, the nesting of every captured frame (TF 10.12)', () => {
    const params = { sessionId: 's', update: { sessionUpdate: 'pending_interaction', tool_call_id: 'call-x-0', kind: 'permission' }, _meta: { eventId: 'e' } };
    expect(xaiUpdateOf(params)).toEqual({ sessionUpdate: 'pending_interaction', tool_call_id: 'call-x-0', kind: 'permission' });
    expect(xaiUpdateMeta(params)).toEqual({ eventId: 'e' });
  });

  it('also reads a flat payload, should a later CLI send one', () => {
    expect(xaiUpdateOf({ sessionId: 's', sessionUpdate: 'turn_completed', stop_reason: 'end_turn' }))
      .toEqual({ sessionId: 's', sessionUpdate: 'turn_completed', stop_reason: 'end_turn' });
  });

  it('the nested form wins; anything without a string kind is undefined', () => {
    expect(xaiUpdateOf({ sessionUpdate: 'flat', update: { sessionUpdate: 'nested' } })).toEqual({ sessionUpdate: 'nested' });
    expect(xaiUpdateOf({ update: { sessionUpdate: 3 } })).toBeUndefined();
    expect(xaiUpdateOf({ update: 'x' })).toBeUndefined();
    expect(xaiUpdateOf(null)).toBeUndefined();
  });

  it('isReplay and the three update methods', () => {
    expect(isReplayUpdate({ update: { sessionUpdate: 'x' }, _meta: { isReplay: true } })).toBe(true);
    expect(isReplayUpdate({ update: { sessionUpdate: 'x' }, _meta: { isReplay: 'true' } })).toBe(false);
    expect(isReplayUpdate({})).toBe(false);
    expect([...GROK_SESSION_UPDATE_METHODS].sort()).toEqual(['_x.ai/session/update', '_x.ai/session_notification', 'session/update']);
  });
});
