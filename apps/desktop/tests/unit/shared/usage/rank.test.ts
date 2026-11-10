import { describe, expect, it } from 'vitest';
import type { Account, AccountUsageState, LimitBlock, RankedCandidate, SignInLoss, UsageWindow } from '@shared/models';
import { ACCOUNT_COLORS } from '@shared/accounts';
import { GROK_SESSIONS_UNAVAILABLE } from '@shared/providers';
import { GROK_MIN_POLL_MS, GROK_STALE_USAGE_MS } from '@shared/usage/grokUsage';
import {
  MIN_HEADROOM_PCT, STALE_USAGE_MS, TIE_POINTS, activeBlockFor, blockAppliesToModel, modelFamily, modelOffered, rankAccounts, rankAccountsWith,
  windowAppliesToModel,
} from '@shared/usage/rank';

const MIN = 60_000;
const HOUR = 60 * MIN;
// 2026-09-16 is a Wednesday. NOW = Wed 12:00 UTC.
const at = (d: number, h: number, mi = 0) => Date.UTC(2026, 8, d, h, mi);
const NOW = at(16, 12);
const UTC = { timeZone: 'UTC' };

function account(id: string, alias: string, o: Partial<Account> = {}): Account {
  return {
    id, alias, monogram: alias.slice(0, 2).toUpperCase(), color: ACCOUNT_COLORS[0]!, configDir: `/Users/alex/.${alias}`,
    origins: [{ kind: 'discoveredDir' }], appOwned: false, identity: {}, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
    tierWeight: 1, addedAt: NOW - 1000, ...o,
  };
}

const CLAUDE = account('acc-claude', 'claude', { configDir: null, planLabel: 'Max 20x', identity: { email: 'alex@example.com', subscriptionType: 'max' } });
const WORK = account('acc-claude-work', 'claude-work', {
  planLabel: 'Team', kind: 'organization', identity: { email: 'work@example.com', organizationName: 'Acme Ltd', subscriptionType: 'team' },
});
const CLIENT = account('acc-claude-client', 'claude-client', { planLabel: 'Pro', identity: { email: 'client@example.com' } });
const OPS = account('acc-claude-ops', 'claude-ops', { status: 'needs_signin', identity: { email: 'ops@example.com' } });

const w = (key: UsageWindow['key'], usedPct: number | null, resetsAt: number | null): UsageWindow => ({ key, label: key, usedPct, resetsAt });

function state(accountId: string, windows: UsageWindow[], o: { observedAt?: number; block?: Partial<LimitBlock>; extraUsageEnabled?: boolean } = {}): AccountUsageState {
  return {
    accountId, probing: false,
    snapshot: { accountId, windows, observedAt: o.observedAt ?? NOW - MIN, source: 'probe', extraUsageEnabled: o.extraUsageEnabled },
    ...(o.block ? { block: { accountId, kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: NOW - MIN, ...o.block } } : {}),
  };
}

// TF 4.3 numbers: claude (Max) 5h 3 %, week 70 %; claude-work (Team) 5h 0 % not started, week 46 %.
const claudeWindows = [w('five_hour', 3, at(16, 13, 30)), w('seven_day', 70, at(17, 9))];
const workWindows = [w('five_hour', 0, null), w('seven_day', 46, at(19, 1))];
const CLAUDE_STATE = state(CLAUDE.id, claudeWindows);
const WORK_STATE = state(WORK.id, workWindows);

type Input = Parameters<typeof rankAccounts>[0];
const rank = (o: Partial<Input> = {}, fmt = UTC) =>
  rankAccountsWith({ accounts: [CLAUDE, WORK, CLIENT, OPS], states: [CLAUDE_STATE, WORK_STATE], currentAccountId: CLIENT.id, now: NOW, ...o }, fmt);
const ids = (r: RankedCandidate[]) => r.map((c) => c.accountId);
const byId = (r: RankedCandidate[], id: string) => r.find((c) => c.accountId === id)!;

describe('rankAccounts (TF 4.6)', () => {
  it('constants', () => {
    expect(MIN_HEADROOM_PCT).toBe(5);
    expect(STALE_USAGE_MS).toBe(15 * MIN);
    expect(TIE_POINTS).toBe(3);
  });

  it('ranks by weekly headroom: claude-work (54) before claude (30); ineligible after', () => {
    const r = rank();
    expect(ids(r)).toEqual([WORK.id, CLAUDE.id, OPS.id, CLIENT.id]);
    expect(r[0]).toEqual<RankedCandidate>({ accountId: WORK.id, eligible: true, headroomPct: 54, score: 54, reason: 'most weekly headroom', dataAgeMs: MIN });
    expect(r[1]).toEqual<RankedCandidate>({ accountId: CLAUDE.id, eligible: true, headroomPct: 30, score: 30, reason: '30% weekly headroom', dataAgeMs: MIN });
    expect(r[2]).toEqual<RankedCandidate>({ accountId: OPS.id, eligible: false, headroomPct: null, score: 0, reason: 'needs sign-in' });
    expect(r[3]).toEqual<RankedCandidate>({ accountId: CLIENT.id, eligible: false, headroomPct: null, score: 0, reason: 'current account' });
  });

  it('the current account is never eligible and sorts last', () => {
    const r = rank({ currentAccountId: WORK.id });
    expect(ids(r)).toEqual([CLAUDE.id, CLIENT.id, OPS.id, WORK.id]);
    expect(r[0]).toMatchObject({ eligible: true, reason: 'most weekly headroom' });
    expect(r[1]).toMatchObject({ eligible: false, reason: 'no usage data — refresh', headroomPct: null });
    expect(r[3]).toMatchObject({ eligible: false, reason: 'current account', headroomPct: 54, score: 54, dataAgeMs: MIN });
  });

  it('returns [] for no accounts and ignores states of unknown accounts', () => {
    expect(rankAccountsWith({ accounts: [], states: [CLAUDE_STATE], currentAccountId: CLAUDE.id, now: NOW }, UTC)).toEqual([]);
    const r = rank({ accounts: [CLAUDE], states: [state('acc-gone', []), CLAUDE_STATE, state(CLAUDE.id, [w('seven_day', 99, at(17, 9))])] });
    expect(r).toEqual([{ accountId: CLAUDE.id, eligible: true, headroomPct: 30, score: 30, reason: 'most weekly headroom', dataAgeMs: MIN }]);
  });

  describe('tierWeight', () => {
    it('scales the score (percentages are not comparable across tiers)', () => {
      const r = rank({ accounts: [account(CLAUDE.id, 'claude', { tierWeight: 2 }), WORK] });
      expect(r.map((c) => [c.accountId, c.score, c.headroomPct, c.reason])).toEqual([
        [CLAUDE.id, 60, 30, 'most weekly headroom'], [WORK.id, 54, 54, '54% weekly headroom'],
      ]);
    });

    it('a weighted score within 3 points ties with the other account', () => {
      // 30 × 1.75 = 52.5 vs 54: a tie, claude's weekly window resets sooner (Thu vs Sat)
      const tie = rank({ accounts: [account(CLAUDE.id, 'claude', { tierWeight: 1.75 }), WORK] });
      expect(ids(tie)).toEqual([CLAUDE.id, WORK.id]);
      expect(tie[0]!.reason).toBe('weekly limit resets sooner');
      expect(tie[1]!.reason).toBe('54% weekly headroom');
      // 30 × 1.7 = 51 vs 54: exactly 3 points apart is not a tie
      expect(ids(rank({ accounts: [account(CLAUDE.id, 'claude', { tierWeight: 1.7 }), WORK] }))).toEqual([WORK.id, CLAUDE.id]);
    });

    it('0 keeps an account eligible but last; invalid weights count as 1', () => {
      const zero = rank({ accounts: [WORK, account(CLAUDE.id, 'claude', { tierWeight: 0 })], states: [CLAUDE_STATE, state(WORK.id, [w('seven_day', 90, at(19, 1))])] });
      expect(zero.map((c) => [c.accountId, c.eligible, c.score])).toEqual([[WORK.id, true, 10], [CLAUDE.id, true, 0]]);
      for (const tierWeight of [Number.NaN, -1, Infinity]) {
        expect(byId(rank({ accounts: [account(CLAUDE.id, 'claude', { tierWeight }), WORK] }), CLAUDE.id).score).toBe(30);
      }
    });
  });

  describe('ties (|Δscore| < 3)', () => {
    const a = account('acc-a', 'claude'), b = account('acc-b', 'claude-work'), c = account('acc-c', 'claude-client');
    const tie = (states: AccountUsageState[], accounts = [a, b, c]) => rankAccountsWith({ accounts, states, currentAccountId: OPS.id, now: NOW }, UTC);

    it('sooner seven_day reset first', () => {
      const r = tie([state(a.id, [w('seven_day', 46, at(21, 9))]), state(b.id, [w('seven_day', 47, at(18, 9))])], [a, b]);
      expect(ids(r)).toEqual([b.id, a.id]);
      expect(r.map((x) => x.reason)).toEqual(['weekly limit resets sooner', '54% weekly headroom']);
    });

    it('a weekly window without a reset (or already reset) counts as the latest', () => {
      const r = tie([state(a.id, [w('seven_day', 0, null)]), state(b.id, [w('seven_day', 1, at(22, 9))]), state(c.id, [w('seven_day', 2, NOW - 1)])]);
      // c's window already reset: 100 % headroom, but no future reset; b has the only upcoming reset
      expect(ids(r)).toEqual([b.id, a.id, c.id]);
    });

    it('then fresher data, then extra usage disabled, then input order', () => {
      const same = [w('seven_day', 46, at(19, 1))];
      const fresher = tie([state(a.id, same, { observedAt: NOW - 5 * MIN }), state(b.id, same, { observedAt: NOW - MIN })], [a, b]);
      expect(ids(fresher)).toEqual([b.id, a.id]);
      expect(fresher[0]!.reason).toBe('fresher usage data');

      const extra = tie([state(a.id, same, { extraUsageEnabled: true }), state(b.id, same, { extraUsageEnabled: false })], [a, b]);
      expect(ids(extra)).toEqual([b.id, a.id]);
      expect(extra[0]!.reason).toBe('extra usage off');

      const equal = tie([state(a.id, same), state(b.id, same)], [a, b]);
      expect(ids(equal)).toEqual([a.id, b.id]);
      expect(equal.map((x) => x.reason)).toEqual(['most weekly headroom', '54% weekly headroom']);
    });

    it('a higher score that also wins the tie-break keeps the headroom reason', () => {
      const r = tie([state(a.id, [w('seven_day', 45, at(17, 9))]), state(b.id, [w('seven_day', 46, at(19, 9))])], [a, b]);
      expect(ids(r)).toEqual([a.id, b.id]);
      expect(r[0]!.reason).toBe('most weekly headroom');
    });

    it('groups ties from the leader, so scores never chain past 3 points', () => {
      // 90, 88, 86: [a, b] tie (b resets sooner), c is 4 below a and stays last although it resets soonest
      const r = tie([
        state(a.id, [w('seven_day', 10, at(22, 9))]), state(b.id, [w('seven_day', 12, at(20, 9))]), state(c.id, [w('seven_day', 14, at(17, 9))]),
      ]);
      expect(ids(r)).toEqual([b.id, a.id, c.id]);
      expect(r.map((x) => x.reason)).toEqual(['weekly limit resets sooner', '90% weekly headroom', '86% weekly headroom']);
    });
  });

  describe('data age', () => {
    it('older than 15 min is ineligible (refresh first), 15 min exactly is fine', () => {
      const stale = rank({ states: [CLAUDE_STATE, state(WORK.id, workWindows, { observedAt: NOW - 16 * MIN })] });
      expect(ids(stale)).toEqual([CLAUDE.id, WORK.id, OPS.id, CLIENT.id]);
      expect(stale[1]).toEqual<RankedCandidate>({
        accountId: WORK.id, eligible: false, headroomPct: 54, score: 54, reason: 'usage data stale — refresh', dataAgeMs: 16 * MIN,
      });
      expect(byId(rank({ states: [CLAUDE_STATE, state(WORK.id, workWindows, { observedAt: NOW - 15 * MIN })] }), WORK.id).eligible).toBe(true);
    });

    it("a Grok account's data is stale only after 40 min: it is polled every 30 min at most (D14), so 20 min old is fresh", () => {
      const GROK = account('acc-grok', 'grok', { configDir: null, provider: 'grok' });
      const grokState = (age: number) => state(GROK.id, [w('seven_day', 30, at(19, 1))], { observedAt: NOW - age });
      const r = (age: number) => byId(rank({ accounts: [CLAUDE, GROK], states: [CLAUDE_STATE, grokState(age)], grokSessions: true }), GROK.id);
      expect(STALE_USAGE_MS).toBeLessThan(GROK_MIN_POLL_MS);
      expect(GROK_STALE_USAGE_MS).toBe(40 * MIN);
      expect(r(20 * MIN)).toMatchObject({ eligible: true, summaryOnly: true, dataAgeMs: 20 * MIN });
      expect(r(40 * MIN)).toMatchObject({ eligible: true });
      expect(r(41 * MIN)).toMatchObject({ eligible: false, reason: 'usage data stale — refresh' });
      // A Claude account keeps its 15 min.
      expect(byId(rank({ states: [CLAUDE_STATE, state(WORK.id, workWindows, { observedAt: NOW - 20 * MIN })] }), WORK.id).eligible).toBe(false);
    });

    it('future observedAt (clock skew) is age 0', () => {
      expect(byId(rank({ states: [state(WORK.id, workWindows, { observedAt: NOW + MIN })] }), WORK.id)).toMatchObject({ eligible: true, dataAgeMs: 0 });
    });

    it('no snapshot or only unknown usage -> no usage data', () => {
      const r = rank({ states: [{ accountId: CLAUDE.id, probing: true }, state(WORK.id, [w('five_hour', null, null), w('seven_day', null, at(19, 1))])] });
      expect(byId(r, CLAUDE.id)).toEqual<RankedCandidate>({ accountId: CLAUDE.id, eligible: false, headroomPct: null, score: 0, reason: 'no usage data — refresh' });
      expect(byId(r, WORK.id)).toMatchObject({ eligible: false, headroomPct: null, reason: 'no usage data — refresh', dataAgeMs: MIN });
    });

    it('unknown usage on one window is skipped', () => {
      const r = rank({ states: [state(WORK.id, [w('five_hour', 10, at(16, 15)), w('seven_day', null, null)])] });
      expect(byId(r, WORK.id)).toMatchObject({ eligible: true, headroomPct: 90, reason: 'most session headroom' });
    });
  });

  describe('blocks and exhausted windows', () => {
    const blocked = (block: Partial<LimitBlock>, windows = workWindows, o: Partial<Input> = {}, fmt = UTC) =>
      byId(rank({ states: [CLAUDE_STATE, state(WORK.id, windows, { block })], ...o }, fmt), WORK.id);

    it('an account block -> "limited until 3:45 PM" with availableAt', () => {
      expect(blocked({ kind: 'five_hour', resetsAt: at(16, 15, 45) })).toEqual<RankedCandidate>({
        accountId: WORK.id, eligible: false, headroomPct: 54, score: 54, reason: 'limited until 3:45 PM', availableAt: at(16, 15, 45), dataAgeMs: MIN,
      });
      expect(blocked({ kind: 'seven_day', resetsAt: at(19, 1) }).reason).toBe('limited until Sat 1:00 AM');
    });

    it('formats the reason in the injected zone; rankAccounts uses the local zone', () => {
      expect(blocked({ resetsAt: at(16, 15, 45) }, workWindows, {}, { timeZone: 'America/New_York' }).reason).toBe('limited until 11:45 AM');
      const input: Input = { accounts: [CLAUDE, WORK, CLIENT, OPS], states: [CLAUDE_STATE, state(WORK.id, workWindows, { block: { resetsAt: at(16, 15, 45) } })], currentAccountId: CLIENT.id, now: NOW };
      expect(rankAccounts(input)).toEqual(rankAccountsWith(input, {}));
      expect(byId(rankAccounts(input), WORK.id).reason).toMatch(/^limited until (\w{3} )?\d{1,2}:\d{2} [AP]M$/);
    });

    it('a block without a reset time -> "limited", availableAt null', () => {
      expect(blocked({ resetsAt: null })).toMatchObject({ eligible: false, reason: 'limited', availableAt: null });
    });

    it('an expired block no longer counts (TF 4.5: cleared at resetsAt)', () => {
      expect(blocked({ resetsAt: NOW })).toMatchObject({ eligible: true, reason: 'most weekly headroom' });
      expect(blocked({ resetsAt: NOW - HOUR })).not.toHaveProperty('availableAt');
    });

    it('a model block only applies to that model family', () => {
      const opus = { kind: 'seven_day_opus' as const, scope: 'model' as const, resetsAt: at(18, 21) };
      expect(blocked(opus, workWindows, { sessionModel: 'claude-sonnet-4-6' })).toMatchObject({ eligible: true });
      expect(blocked(opus, workWindows)).toMatchObject({ eligible: true });
      expect(blocked(opus, workWindows, { sessionModel: 'claude-opus-4-5[1m]' })).toMatchObject({
        eligible: false, reason: 'Opus limited until Fri 9:00 PM', availableAt: at(18, 21),
      });
      expect(blocked({ kind: 'model:Fable', scope: 'model', resetsAt: null }, workWindows, { sessionModel: 'fable' }).reason).toBe('Fable limited');
    });

    it('a billing block', () => {
      expect(blocked({ kind: 'unknown', scope: 'billing', resetsAt: Date.UTC(2026, 9, 1) }, workWindows, { sessionModel: 'opus' })).toMatchObject({
        eligible: false, reason: 'billing limit until Oct 1 12:00 AM', availableAt: Date.UTC(2026, 9, 1),
      });
    });

    it('headroom under 5 on a relevant window is limited until that window resets; 5 is enough', () => {
      expect(blocked({}, [w('five_hour', 0, null), w('seven_day', 96, at(19, 1))]).reason).toBe('limited'); // block with null reset wins
      const low = byId(rank({ states: [state(WORK.id, [w('five_hour', 0, null), w('seven_day', 96, at(19, 1))])] }), WORK.id);
      expect(low).toMatchObject({ eligible: false, headroomPct: 4, reason: 'limited until Sat 1:00 AM', availableAt: at(19, 1) });
      expect(byId(rank({ states: [state(WORK.id, [w('seven_day', 95, at(19, 1))])] }), WORK.id)).toMatchObject({ eligible: true, headroomPct: 5 });
    });

    it('utilization above 100 (rate_limit_event) clamps headroom to 0', () => {
      const r = byId(rank({ states: [state(WORK.id, [w('five_hour', 107, at(16, 15, 45)), w('seven_day', 46, at(19, 1))])] }), WORK.id);
      expect(r).toMatchObject({ eligible: false, headroomPct: 0, score: 0, reason: 'limited until 3:45 PM', availableAt: at(16, 15, 45) });
    });

    it('availableAt is the latest reset of everything that blocks; unknown if any is unknown', () => {
      const both = blocked({ kind: 'five_hour', resetsAt: at(16, 15, 45) }, [w('five_hour', 100, at(16, 15, 45)), w('seven_day', 99, at(19, 1))]);
      expect(both).toMatchObject({ reason: 'limited until Sat 1:00 AM', availableAt: at(19, 1) });
      const unknown = byId(rank({ states: [state(WORK.id, [w('five_hour', 100, null), w('seven_day', 99, at(19, 1))])] }), WORK.id);
      expect(unknown).toMatchObject({ reason: 'limited', availableAt: null });
    });

    it('stale data that shows an exhausted window is still "limited" (usage only grows until the reset)', () => {
      const r = byId(rank({ states: [state(WORK.id, [w('seven_day', 100, at(19, 1))], { observedAt: NOW - 3 * HOUR })] }), WORK.id);
      expect(r).toMatchObject({ eligible: false, reason: 'limited until Sat 1:00 AM', dataAgeMs: 3 * HOUR });
    });

    it('an exhausted window whose reset has passed counts as fresh', () => {
      const r = byId(rank({ states: [state(CLAUDE.id, [w('five_hour', 100, NOW - 1), w('seven_day', 70, at(17, 9))])] }), CLAUDE.id);
      expect(r).toMatchObject({ eligible: true, headroomPct: 30 });
      const allFresh = byId(rank({ states: [state(CLAUDE.id, [w('five_hour', 100, NOW), w('seven_day', 100, NOW - HOUR)])] }), CLAUDE.id);
      expect(allFresh).toMatchObject({ eligible: true, headroomPct: 100, reason: 'most headroom' });
    });
  });

  describe('model windows', () => {
    const withModel = (extra: UsageWindow[], sessionModel?: string) =>
      rank({ states: [state(CLAUDE.id, [...claudeWindows, ...extra]), WORK_STATE], sessionModel });

    it('the model window of the session family counts', () => {
      const fable = withModel([w('model:Fable', 90, at(18, 18))], 'claude-fable-5');
      expect(byId(fable, CLAUDE.id)).toMatchObject({ eligible: true, headroomPct: 10, reason: '10% Fable weekly headroom' });
      expect(byId(withModel([w('model:Fable', 90, at(18, 18))], 'claude-sonnet-4-6'), CLAUDE.id).headroomPct).toBe(30);
      expect(byId(withModel([w('model:Fable', 90, at(18, 18))]), CLAUDE.id).headroomPct).toBe(30);
      expect(byId(withModel([w('seven_day_overage_included', 80, at(18, 18))], 'fable'), CLAUDE.id).headroomPct).toBe(20);
      expect(byId(withModel([w('seven_day_sonnet', 60, at(18, 18))], 'sonnet'), CLAUDE.id).reason).toBe('30% weekly headroom');
    });

    it('an exhausted model window limits only sessions on that model', () => {
      const opus = [w('seven_day_opus', 99, at(18, 21))];
      expect(byId(withModel(opus, 'opus'), CLAUDE.id)).toMatchObject({ eligible: false, reason: 'Opus limited until Fri 9:00 PM', availableAt: at(18, 21) });
      expect(byId(withModel(opus, 'haiku'), CLAUDE.id)).toMatchObject({ eligible: true });
      // an account window under the floor wins the wording
      const both = rank({ states: [state(CLAUDE.id, [w('five_hour', 99, at(16, 13, 30)), w('seven_day_opus', 99, at(18, 21))])], sessionModel: 'opus' });
      expect(byId(both, CLAUDE.id)).toMatchObject({ reason: 'limited until Fri 9:00 PM', availableAt: at(18, 21) });
    });

    it('the best candidate names its binding window', () => {
      const r = rank({ accounts: [WORK], states: [state(WORK.id, [w('five_hour', 60, at(16, 15)), w('seven_day', 46, at(19, 1))])] });
      expect(r[0]!.reason).toBe('most session headroom');
    });
  });

  describe('eligibility gates', () => {
    it('allowedAccountIds restricts the workspace', () => {
      const r = rank({ allowedAccountIds: [CLAUDE.id, CLIENT.id] });
      expect(ids(r)).toEqual([CLAUDE.id, WORK.id, OPS.id, CLIENT.id]);   // not-allowed check comes before the status check
      expect(byId(r, WORK.id)).toMatchObject({ eligible: false, reason: 'not allowed for this workspace', headroomPct: 54 });
      expect(byId(r, OPS.id).reason).toBe('not allowed for this workspace');
      expect(rank({ allowedAccountIds: [] }).every((c) => !c.eligible)).toBe(true);
      expect(rank({ allowedAccountIds: undefined })[0]!.eligible).toBe(true);
    });

    it.each<[Account['status'], string]>([
      ['needs_signin', 'needs sign-in'], ['error', 'account error'], ['subscription_overridden', 'API key override'],
      ['plaintext_credentials', 'plaintext credentials'], ['duplicate', 'duplicate profile'],
    ])('status %s -> %s', (status, reason) => {
      const r = byId(rank({ accounts: [account(WORK.id, 'claude-work', { status })] }), WORK.id);
      expect(r).toMatchObject({ eligible: false, reason, headroomPct: 54 });
    });

    it.each<[SignInLoss, string]>([['revoked', 'sign-in was revoked'], ['expired', 'sign-in expired'], ['failed', 'sign-in failed']])(
      'a lost sign-in (%s) is never the target, however much headroom it has, and says which: %s',
      (lossReason, reason) => {
        expect(rank({ accounts: [CLAUDE, WORK], currentAccountId: CLAUDE.id })[0]).toMatchObject({ accountId: WORK.id, eligible: true });
        // Main reads it needs_signin while signInLost is set (§5.6), so the target it would have been is not offered.
        const lost = account(WORK.id, 'claude-work', { status: 'needs_signin', signInLost: { reason: lossReason, at: NOW - MIN } });
        const r = rank({ accounts: [CLAUDE, lost], currentAccountId: CLAUDE.id });
        expect(byId(r, WORK.id)).toMatchObject({ eligible: false, reason, headroomPct: 54 });
        expect(r.some((c) => c.eligible)).toBe(false);
      },
    );

    it('with Grok sessions on, a Grok account is a summary-only candidate after every eligible Claude one, however much headroom it has', () => {
      const GROK = account('acc-grok', 'grok', { configDir: null, provider: 'grok' });
      const GROK_STATE = state(GROK.id, [w('seven_day', 0, at(19, 1))]);   // 100 % headroom: still behind claude (30) and claude-work (54)
      const r = rank({ accounts: [CLAUDE, WORK, GROK, CLIENT], states: [CLAUDE_STATE, WORK_STATE, GROK_STATE], grokSessions: true });
      expect(r.map((c) => [c.accountId, c.eligible, c.reason, c.summaryOnly])).toEqual([
        [WORK.id, true, 'most weekly headroom', undefined], [CLAUDE.id, true, '30% weekly headroom', undefined],
        [GROK.id, true, '100% weekly headroom', true], [CLIENT.id, false, 'current account', undefined],
      ]);
      // With no Claude account able to take it, the Grok one leads — a suggestion the owner picks, with a summary (§0 rule 7).
      const alone = rank({ accounts: [GROK, CLIENT], states: [GROK_STATE], grokSessions: true });
      expect(alone[0]).toMatchObject({ accountId: GROK.id, eligible: true, summaryOnly: true, reason: 'most weekly headroom' });
      // Ineligible ones carry the marker too, and the provider check never hides a status or a limit.
      const limited = rank({ accounts: [CLAUDE, GROK], states: [CLAUDE_STATE, state(GROK.id, [w('seven_day', 100, at(19, 1))])], grokSessions: true });
      expect(byId(limited, GROK.id)).toMatchObject({ eligible: false, summaryOnly: true, reason: 'limited until Sat 1:00 AM' });
    });

    it('with Grok sessions on, a session on Grok ranks another Grok account first; every Claude one is summary only', () => {
      const GROK = account('acc-grok', 'grok', { configDir: null, provider: 'grok' });
      const GROK_B = account('acc-grok-b', 'grok-b', { provider: 'grok' });
      const states = [CLAUDE_STATE, WORK_STATE, state(GROK_B.id, [w('seven_day', 90, at(19, 1))])];
      const r = rank({ accounts: [CLAUDE, WORK, GROK, GROK_B], states, currentAccountId: GROK.id, grokSessions: true });
      expect(r.map((c) => [c.accountId, c.eligible, c.summaryOnly])).toEqual([
        [GROK_B.id, true, true], [WORK.id, true, true], [CLAUDE.id, true, true], [GROK.id, false, undefined],
      ]);
      expect(byId(r, GROK_B.id).reason).toBe('most weekly headroom');   // 10 % beats nothing of its own provider: no tie with claude-work
    });

    it('a Grok account is never a target, and a session on one has none, without Grok sessions (§2e); it sorts before current', () => {
      const GROK = account('acc-grok', 'grok', { configDir: null, provider: 'grok' });
      const GROK_STATE = state(GROK.id, [w('seven_day', 0, at(19, 1))]);   // all the headroom there is: still not offered
      const r = rank({ accounts: [CLAUDE, WORK, GROK, CLIENT], states: [CLAUDE_STATE, WORK_STATE, GROK_STATE] });
      expect(ids(r)).toEqual([WORK.id, CLAUDE.id, GROK.id, CLIENT.id]);
      expect(byId(r, GROK.id)).toMatchObject({ eligible: false, reason: GROK_SESSIONS_UNAVAILABLE, headroomPct: 100 });
      // A Grok source (a hand-made Grok segment): nothing is offered, not even a Claude account.
      const fromGrok = rank({ accounts: [CLAUDE, WORK, GROK], states: [CLAUDE_STATE, WORK_STATE, GROK_STATE], currentAccountId: GROK.id });
      expect(fromGrok.map((c) => [c.accountId, c.eligible, c.reason])).toEqual([
        [CLAUDE.id, false, GROK_SESSIONS_UNAVAILABLE], [WORK.id, false, GROK_SESSIONS_UNAVAILABLE], [GROK.id, false, 'current account'],
      ]);
      // The provider check comes before the workspace policy, so the reason names what can never change in this build.
      expect(byId(rank({ accounts: [CLAUDE, GROK], allowedAccountIds: [CLAUDE.id] }), GROK.id).reason).toBe(GROK_SESSIONS_UNAVAILABLE);
    });

    it('sorts ineligible accounts: refreshable, limited (soonest first), status, not allowed, current', () => {
      const accounts = [
        account('acc-current', 'claude'), account('acc-denied', 'claude-denied'), account('acc-signin', 'claude-ops', { status: 'needs_signin' }),
        account('acc-late', 'claude-late'), account('acc-unknown-reset', 'claude-unknown'), account('acc-soon', 'claude-soon'),
        account('acc-stale-low', 'claude-stale-low'), account('acc-stale-high', 'claude-stale-high'), account('acc-ok', 'claude-ok'),
      ];
      const stale = NOW - HOUR;
      const r = rankAccountsWith({
        accounts, currentAccountId: 'acc-current', now: NOW, allowedAccountIds: accounts.map((a) => a.id).filter((id) => id !== 'acc-denied'),
        states: [
          state('acc-late', [w('seven_day', 100, at(19, 1))]),
          state('acc-unknown-reset', [w('seven_day', 50, at(19, 1))], { block: { resetsAt: null } }),
          state('acc-soon', [w('five_hour', 100, at(16, 13))]),
          state('acc-stale-low', [w('seven_day', 80, at(19, 1))], { observedAt: stale }),
          state('acc-stale-high', [w('seven_day', 10, at(19, 1))], { observedAt: stale }),
          state('acc-ok', [w('seven_day', 50, at(19, 1))]),
        ],
      }, UTC);
      expect(ids(r)).toEqual(['acc-ok', 'acc-stale-high', 'acc-stale-low', 'acc-soon', 'acc-late', 'acc-unknown-reset', 'acc-signin', 'acc-denied', 'acc-current']);
      expect(r.map((c) => c.eligible)).toEqual([true, false, false, false, false, false, false, false, false]);
    });
  });
});

describe('modelFamily / windowAppliesToModel', () => {
  it.each<[string | undefined | null, string | undefined]>([
    ['opus', 'opus'], ['claude-opus-4-5-20251101', 'opus'], ['opus[1m]', 'opus'], ['us.anthropic.claude-sonnet-4-6', 'sonnet'],
    ['Claude Haiku 4.5', 'haiku'], ['fable', 'fable'], ['claude-fable-5', 'fable'], ['default', undefined], ['', undefined],
    [undefined, undefined], [null, undefined],
  ])('%s -> %s', (model, family) => {
    expect(modelFamily(model)).toBe(family);
  });

  it.each<[UsageWindow['key'] | 'unknown', string | undefined, boolean]>([
    ['five_hour', undefined, true], ['seven_day', 'haiku', true], ['unknown', undefined, true],
    ['seven_day_opus', 'claude-opus-4-5', true], ['seven_day_opus', 'sonnet', false], ['seven_day_opus', undefined, false],
    ['seven_day_sonnet', 'claude-sonnet-4-6', true], ['seven_day_overage_included', 'fable', true], ['seven_day_overage_included', 'opus', false],
    ['model:Fable', 'claude-fable-5', true], ['model:Fable', 'claude-opus-4-5', false], ['model:Claude Opus 4.5', 'opus', true],
    ['model:Nova', 'nova-2', true], ['model:Nova', 'claude-sonnet-4-6', false], ['model:Nova', undefined, false], ['model:', 'opus', false],
  ])('%s with %s -> %s', (key, model, applies) => {
    expect(windowAppliesToModel(key, model)).toBe(applies);
  });
});

describe('blockAppliesToModel / activeBlockFor / modelOffered (continueOn and terminal switchAccount rules)', () => {
  const block = (o: Partial<LimitBlock> = {}): LimitBlock => ({ accountId: WORK.id, kind: 'five_hour', scope: 'account', resetsAt: NOW + HOUR, observedAt: NOW - MIN, ...o });
  const withBlock = (b: LimitBlock): AccountUsageState[] => [{ accountId: b.accountId, probing: false, block: b }, { accountId: CLAUDE.id, probing: false }];

  it('account and billing blocks always apply; a model block only to its model; expired or other accounts never', () => {
    expect(blockAppliesToModel(block(), 'claude-sonnet-4-6')).toBe(true);
    expect(blockAppliesToModel(block({ scope: 'billing', kind: 'seven_day_overage_included' }), 'claude-sonnet-4-6')).toBe(true);
    expect(blockAppliesToModel(block({ scope: 'model', kind: 'seven_day_opus' }), 'claude-sonnet-4-6')).toBe(false);
    expect(blockAppliesToModel(block({ scope: 'model', kind: 'seven_day_opus' }), 'claude-opus-4-5')).toBe(true);

    expect(activeBlockFor(withBlock(block()), WORK.id, undefined, NOW)).toMatchObject({ kind: 'five_hour' });
    expect(activeBlockFor(withBlock(block({ resetsAt: null })), WORK.id, undefined, NOW)).toMatchObject({ resetsAt: null });
    expect(activeBlockFor(withBlock(block({ resetsAt: NOW })), WORK.id, undefined, NOW)).toBeUndefined();
    expect(activeBlockFor(withBlock(block()), CLAUDE.id, undefined, NOW)).toBeUndefined();
    expect(activeBlockFor(withBlock(block({ scope: 'model', kind: 'seven_day_opus' })), WORK.id, 'opus', NOW)).toBeDefined();
    expect(activeBlockFor(withBlock(block({ scope: 'model', kind: 'seven_day_opus' })), WORK.id, 'sonnet', NOW)).toBeUndefined();
    expect(activeBlockFor([], WORK.id, 'opus', NOW)).toBeUndefined();
  });

  it('modelOffered: same value or family; null when the model or the model list is unknown', () => {
    const team = { models: [{ value: 'default' }, { value: 'sonnet' }, { value: 'opus[1m]' }] };
    expect(modelOffered(team, 'claude-opus-4-5')).toBe(true);
    expect(modelOffered(team, 'default')).toBe(true);
    expect(modelOffered(team, 'claude-fable-1')).toBe(false);
    expect(modelOffered(team, undefined)).toBeNull();
    expect(modelOffered({}, 'claude-opus-4-5')).toBeNull();
    expect(modelOffered({ models: [] }, 'claude-opus-4-5')).toBeNull();
  });
});

describe("rankAccounts: an account whose sign-in ends (signInEndsAt, §5.7, TF 1.6)", () => {
  const endsIn = (ms: number) => ({ signInEndsAt: NOW + ms });
  const work = (o: Partial<Account>) => account(WORK.id, 'claude-work', { ...WORK, ...o });

  it('ends within a day: still eligible, but after every other eligible account of its provider, whatever its headroom', () => {
    const r = rank({ accounts: [CLAUDE, work(endsIn(12 * HOUR)), CLIENT, OPS] });
    expect(r.map((c) => [c.accountId, c.eligible, c.reason])).toEqual([
      [CLAUDE.id, true, '30% weekly headroom'],                           // first by the sign-in rule alone: no "most" claimed
      [WORK.id, true, '54% weekly headroom · sign-in ends within a day'],
      [OPS.id, false, 'needs sign-in'], [CLIENT.id, false, 'current account'],
    ]);
    // Past the date the CLI gave it: probably ended (the CLI does not ask the server), still not refused.
    expect(byId(rank({ accounts: [CLAUDE, work(endsIn(-HOUR)), CLIENT] }), WORK.id))
      .toMatchObject({ eligible: true, reason: '54% weekly headroom · sign-in probably ended' });
  });

  it('two days out changes nothing; alone, or with every account ending, the order is the headroom one and the reason says it', () => {
    expect(rank({ accounts: [CLAUDE, work(endsIn(48 * HOUR)), CLIENT] })[0]).toMatchObject({ accountId: WORK.id, reason: 'most weekly headroom' });
    const both = rank({ accounts: [account(CLAUDE.id, 'claude', { ...CLAUDE, ...endsIn(-HOUR) }), work(endsIn(HOUR)), CLIENT] });
    expect(both.map((c) => [c.accountId, c.reason])).toEqual([
      [WORK.id, 'most weekly headroom · sign-in ends within a day'], [CLAUDE.id, '30% weekly headroom · sign-in probably ended'],
      [CLIENT.id, 'current account'],
    ]);
    expect(rank({ accounts: [work(endsIn(HOUR)), CLIENT] })[0]).toMatchObject({ accountId: WORK.id, eligible: true, reason: 'most weekly headroom · sign-in ends within a day' });
  });

  it('needs_signin stays the only refusal, and the provider tier comes first: a Claude account that ends still leads a Grok one', () => {
    expect(byId(rank({ accounts: [CLAUDE, account(OPS.id, 'claude-ops', { ...OPS, ...endsIn(HOUR) }), CLIENT] }), OPS.id))
      .toMatchObject({ eligible: false, reason: 'needs sign-in' });
    const GROK = account('acc-grok', 'grok', { configDir: null, provider: 'grok' });
    const r = rank({ accounts: [work(endsIn(HOUR)), GROK, CLIENT], states: [WORK_STATE, state(GROK.id, [w('seven_day', 0, at(19, 1))])], grokSessions: true });
    expect(r.map((c) => [c.accountId, c.eligible, c.reason, c.summaryOnly])).toEqual([
      [WORK.id, true, 'most weekly headroom · sign-in ends within a day', undefined], [GROK.id, true, '100% weekly headroom', true],
      [CLIENT.id, false, 'current account', undefined],
    ]);
  });
});
