import { describe, expect, it } from 'vitest';
import type { Account, AccountUsageState, LimitBlock, UsageWindow } from '@shared/models';
import {
  ACCOUNT_COLORS, ALIAS_RE, NEAR_LIMIT_PCT, accountAvailability, accountMonogram, crossesOrgBoundary, notConnectedText, orgLabel, signInLossFromText,
  signInLossLine, withSignInLoss,
} from '@shared/accounts';
import { ACCOUNT_PALETTE } from '../../../src/main/accounts/naming';

// Local noon, so "same local day" expectations hold in every time zone.
const NOW = new Date(2026, 8, 16, 12, 0, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;

function account(o: Partial<Account> = {}): Account {
  return {
    id: 'acc-work', alias: 'claude-work', monogram: 'CW', color: ACCOUNT_COLORS[1]!, configDir: '/Users/alex/.claude-work',
    origins: [{ kind: 'discoveredDir' }], appOwned: false, identity: { email: 'work@example.com' }, kind: 'organization',
    status: 'ready', flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
    tierWeight: 1, addedAt: NOW - 1000, ...o,
  };
}

function usage(windows: Partial<UsageWindow>[], extra: Partial<AccountUsageState> = {}): AccountUsageState {
  return {
    accountId: 'acc-work', probing: false,
    snapshot: {
      accountId: 'acc-work', observedAt: NOW - MIN, source: 'probe',
      windows: windows.map((w) => ({ key: 'five_hour', label: '5-hour', usedPct: 0, resetsAt: null, ...w })),
    },
    ...extra,
  };
}

const block = (o: Partial<LimitBlock>): LimitBlock => ({ accountId: 'acc-work', kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: NOW - MIN, ...o });
const clock = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const weekday = (at: number) => new Date(at).toLocaleDateString('en-US', { weekday: 'short' });

describe('accountMonogram (DESIGN §2)', () => {
  it('maps the design aliases', () => {
    expect(accountMonogram('claude')).toBe('CL');
    expect(accountMonogram('claude-work')).toBe('CW');
    expect(accountMonogram('claude-client')).toBe('CC');
    expect(accountMonogram('claude-ops')).toBe('CO');
  });

  it('uses the first letters of two words, or two letters of one word', () => {
    expect(accountMonogram('my-team-acct')).toBe('MT');
    expect(accountMonogram('claude-personal')).toBe('CP');
    expect(accountMonogram('side project')).toBe('SP');
    expect(accountMonogram('work_laptop')).toBe('WL');
    expect(accountMonogram('Work')).toBe('WO');
    expect(accountMonogram('acme.team.two')).toBe('AT');
    expect(accountMonogram('clients/acme')).toBe('CA');
    expect(accountMonogram('claude-2')).toBe('C2');
    expect(accountMonogram('2nd')).toBe('2N');
  });

  it('handles degenerate and non-ASCII aliases', () => {
    expect(accountMonogram('x')).toBe('X');                 // one character -> one letter (never padded)
    expect(accountMonogram('x-')).toBe('X');
    expect(accountMonogram('  -claude-  ')).toBe('CL');
    expect(accountMonogram('\tclaude\n')).toBe('CL');
    expect(accountMonogram('')).toBe('?');
    expect(accountMonogram('   ')).toBe('?');
    expect(accountMonogram('---')).toBe('?');
    expect(accountMonogram('émile')).toBe('ÉM');
    expect(accountMonogram('émile')).toBe('ÉM');       // decomposed accent is composed first (NFC)
    expect(accountMonogram('ßx')).toBe('SX');                // 'ß'.toUpperCase() is 'SS': still two letters
    expect(accountMonogram('straße-team')).toBe('ST');
    expect(accountMonogram('😀-work')).toBe('😀W');           // astral code points are not split
  });

  it('always returns at most two letters, uppercase, for any ALIAS_RE alias', () => {
    for (const alias of ['a', 'ab', 'abc', 'a-b-c', 'claude-9', '0', 'a'.repeat(32), 'z-'.repeat(15) + 'z']) {
      expect(ALIAS_RE.test(alias)).toBe(true);
      const m = accountMonogram(alias);
      expect(Array.from(m).length).toBeGreaterThanOrEqual(1);
      expect(Array.from(m).length).toBeLessThanOrEqual(2);
      expect(m).toBe(m.toUpperCase());
    }
  });
});

describe('ALIAS_RE / ACCOUNT_COLORS', () => {
  it('accepts the alias style and rejects the rest', () => {
    for (const ok of ['claude', 'claude-work', 'claude-client', 'claude-2', '2nd', 'a', 'a'.repeat(32), 'claude-']) expect(ALIAS_RE.test(ok)).toBe(true);
    for (const bad of ['', 'Claude', '-claude', 'claude work', 'claude_work', 'a'.repeat(33), 'clau/de', 'claude.work', 'claude\n', 'clàude', ' claude']) {
      expect(ALIAS_RE.test(bad)).toBe(false);
    }
  });

  it('has the design colours in order, shared with naming.ACCOUNT_PALETTE', () => {
    expect(ACCOUNT_COLORS).toEqual(['#D97757', '#8C7AE6', '#4E9F72', '#5B8DEF', '#C99A45', '#D66BA0']);
    expect(ACCOUNT_PALETTE).toEqual([...ACCOUNT_COLORS]);
    expect(ACCOUNT_PALETTE).not.toBe(ACCOUNT_COLORS);        // a copy: mutating the palette cannot change the shared list
  });
});

describe('accountAvailability', () => {
  it('reports disconnected first', () => {
    expect(accountAvailability(account({ status: 'needs_signin' }), usage([{ usedPct: 100, resetsAt: NOW + MIN }]), 'acc-work', NOW))
      .toEqual({ kind: 'disconnected', label: 'Disconnected' });
    expect(accountAvailability(account({ status: 'error' }), undefined, undefined, NOW).kind).toBe('disconnected');
    expect(accountAvailability(account({ status: 'needs_signin' }), undefined, 'acc-work', NOW).kind).toBe('disconnected');
  });

  it('reports an unexpired account block as limited, even for the current account', () => {
    const resetsAt = NOW + 72 * MIN;
    const u = usage([{ usedPct: 40 }], { block: block({ resetsAt }) });
    expect(accountAvailability(account(), u, 'acc-work', NOW)).toEqual({ kind: 'limited', label: `Limited · resets ${clock(resetsAt)}`, resetsAt });
    const noReset = usage([], { block: block({ kind: 'unknown', resetsAt: null }) });
    expect(accountAvailability(account(), noReset, undefined, NOW)).toEqual({ kind: 'limited', label: 'Limited', resetsAt: null });
    const billing = { accountId: 'acc-work', probing: false, block: block({ kind: 'unknown', scope: 'billing', resetsAt: null }) } satisfies AccountUsageState;
    expect(accountAvailability(account(), billing, 'other', NOW).kind).toBe('limited');   // no snapshot at all
  });

  it('adds the weekday when the reset is not on the same local day', () => {
    const later = NOW + 30 * HOUR;
    const u = usage([], { block: block({ kind: 'seven_day', resetsAt: later }) });
    expect(accountAvailability(account(), u, undefined, NOW).label).toBe(`Limited · resets ${weekday(later)} ${clock(later)}`);
    // 11:59 PM today: bare time. 12:01 AM tomorrow (13 min later): weekday, although it is only minutes away.
    const endOfDay = new Date(2026, 8, 16, 23, 59).getTime();
    const afterMidnight = new Date(2026, 8, 17, 0, 1).getTime();
    expect(accountAvailability(account(), usage([], { block: block({ resetsAt: endOfDay }) }), undefined, NOW).label).toBe(`Limited · resets ${clock(endOfDay)}`);
    const lateNow = new Date(2026, 8, 16, 23, 48).getTime();
    expect(accountAvailability(account(), usage([], { block: block({ resetsAt: afterMidnight }) }), undefined, lateNow).label)
      .toBe(`Limited · resets ${weekday(afterMidnight)} ${clock(afterMidnight)}`);
    // 8 PM now, resets 3:45 PM tomorrow (under 20 h away): must not read as a time that already passed today.
    const evening = new Date(2026, 8, 16, 20, 0).getTime();
    const tomorrow = new Date(2026, 8, 17, 15, 45).getTime();
    expect(accountAvailability(account(), usage([], { block: block({ resetsAt: tomorrow }) }), undefined, evening).label)
      .toBe(`Limited · resets ${weekday(tomorrow)} ${clock(tomorrow)}`);
  });

  it('ignores expired blocks and treats an exhausted five_hour / seven_day window as limited', () => {
    const expired = usage([{ usedPct: 10 }], { block: block({ resetsAt: NOW - MIN, observedAt: NOW - 5 * MIN }) });
    expect(accountAvailability(account(), expired, undefined, NOW).kind).toBe('available');
    expect(accountAvailability(account(), usage([], { block: block({ resetsAt: NOW }) }), undefined, NOW).kind).toBe('available');   // resetsAt == now: reset
    const resetsAt = NOW + 5 * MIN;
    expect(accountAvailability(account(), usage([{ key: 'seven_day', usedPct: 100, resetsAt }]), undefined, NOW))
      .toEqual({ kind: 'limited', label: `Limited · resets ${clock(resetsAt)}`, resetsAt });
    expect(accountAvailability(account(), usage([{ usedPct: 100, resetsAt: NOW - MIN }]), undefined, NOW).kind).toBe('available');
    expect(accountAvailability(account(), usage([{ usedPct: 131, resetsAt: null }]), undefined, NOW)).toEqual({ kind: 'limited', label: 'Limited', resetsAt: null });
  });

  it('treats model-scoped limits as near_limit, not limited (TF 4.5: other models still run)', () => {
    const resetsAt = NOW + 30 * HOUR;
    const opusBlock = usage([{ usedPct: 20 }], { block: block({ kind: 'seven_day_opus', scope: 'model', resetsAt }) });
    expect(accountAvailability(account(), opusBlock, 'other', NOW))
      .toEqual({ kind: 'near_limit', label: `Opus limited · resets ${weekday(resetsAt)} ${clock(resetsAt)}`, resetsAt });
    expect(accountAvailability(account(), opusBlock, 'acc-work', NOW).kind).toBe('current');
    const sonnetWindow = usage([{ usedPct: 30 }, { key: 'seven_day_sonnet', label: 'Sonnet weekly', usedPct: 100, resetsAt }]);
    expect(accountAvailability(account(), sonnetWindow, undefined, NOW).label).toBe(`Sonnet limited · resets ${weekday(resetsAt)} ${clock(resetsAt)}`);
    const modelWindow = usage([{ key: 'model:Fable 5', label: 'Fable 5', usedPct: 104, resetsAt: null }]);
    expect(accountAvailability(account(), modelWindow, undefined, NOW)).toEqual({ kind: 'near_limit', label: 'Fable 5 limited', resetsAt: null });
    const overage = usage([{ key: 'seven_day_overage_included', label: 'Included extra usage', usedPct: 100, resetsAt: null }]);
    expect(accountAvailability(account(), overage, undefined, NOW).label).toBe('Included extra usage limited');
    // a billing block on a model window (TF 4.5 "Fable 5 requires usage credits") only blocks that model, as in rankAccounts
    const credits = usage([{ key: 'seven_day_overage_included', label: 'Fable weekly', usedPct: 40, resetsAt }],
      { block: block({ kind: 'seven_day_overage_included', scope: 'billing', resetsAt: null }) });
    expect(accountAvailability(account(), credits, undefined, NOW)).toEqual({ kind: 'near_limit', label: 'Fable weekly limited', resetsAt: null });
    // …while an account-kind billing block still limits the whole account
    const orgCredits = usage([], { block: block({ kind: 'unknown', scope: 'billing', resetsAt: null }) });
    expect(accountAvailability(account(), orgCredits, undefined, NOW).kind).toBe('limited');
    const unlabelled = usage([], { block: block({ kind: 'unknown', scope: 'model', resetsAt: null }) });
    expect(accountAvailability(account(), unlabelled, undefined, NOW).label).toBe('Model limited');
    // an account window at 100 % still wins over a model block
    const both = usage([{ usedPct: 100, resetsAt: NOW + HOUR }], { block: block({ kind: 'seven_day_opus', scope: 'model', resetsAt }) });
    expect(accountAvailability(account(), both, undefined, NOW).kind).toBe('limited');
    // an expired model block falls through to the percentages
    const expiredModel = usage([{ usedPct: 90, resetsAt: NOW + HOUR }], { block: block({ kind: 'seven_day_opus', scope: 'model', resetsAt: NOW - 1 }) });
    expect(accountAvailability(account(), expiredModel, undefined, NOW).label).toBe('Near limit · 5h 90%');
  });

  it('shows a reset a week or more away as a date (formatResetTime)', () => {
    const resetsAt = NOW + 9 * 24 * HOUR;
    const label = accountAvailability(account(), usage([], { block: block({ kind: 'seven_day', resetsAt }) }), undefined, NOW).label;
    const date = new Date(resetsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    expect(label).toBe(`Limited · resets ${date} ${clock(resetsAt)}`);
  });

  it('crossesOrgBoundary: only a known, equal kind and organizationUuid stay inside one organization', () => {
    const org = account({ kind: 'organization', identity: { organizationUuid: '00000000-0000-4000-8000-00000000b002' } });
    expect(crossesOrgBoundary(org, { ...org, id: 'other' })).toBe(false);
    expect(crossesOrgBoundary(undefined, org)).toBe(true);
    expect(crossesOrgBoundary(org, { ...org, kind: 'personal' })).toBe(true);
    expect(crossesOrgBoundary(org, { ...org, kind: 'unknown' })).toBe(true);
    expect(crossesOrgBoundary(org, { ...org, identity: {} })).toBe(true);
    expect(crossesOrgBoundary(org, { ...org, identity: { organizationUuid: '00000000-0000-4000-8000-00000000b003' } })).toBe(true);
  });

  it('crossesOrgBoundary: a change of provider always crosses (Claude ↔ Grok, ARCHITECTURE §2e), the same organisation id or not', () => {
    const org = account({ kind: 'organization', identity: { organizationUuid: '00000000-0000-4000-8000-00000000b002' } });
    const grokOrg = { ...org, id: 'acc-grok', provider: 'grok' as const };
    expect(crossesOrgBoundary(org, grokOrg)).toBe(true);
    expect(crossesOrgBoundary(grokOrg, org)).toBe(true);
    expect(crossesOrgBoundary(grokOrg, { ...grokOrg, id: 'acc-grok-b' })).toBe(false);   // two Grok accounts of one team stay inside it
  });

  it('orgLabel: a Grok account is xAI (its team); a Claude account a Grok session moves to names Anthropic first', () => {
    const grok = account({ provider: 'grok', kind: 'personal', alias: 'grok', identity: { email: 'alex@example.com' } });
    expect(orgLabel(grok)).toBe('xAI');
    expect(orgLabel({ ...grok, kind: 'organization', identity: { organizationName: 'Harbor' } })).toBe('xAI (Harbor)');
    const personal = account({ kind: 'personal', alias: 'claude' });
    const team = account({ kind: 'organization', alias: 'claude-work', identity: { organizationName: 'Acme Ltd' } });
    // From Claude (or an unknown source) the label is what it always was.
    expect(orgLabel(personal)).toBe('claude (personal account)');
    expect(orgLabel(team, personal)).toBe('Acme Ltd');
    expect(orgLabel(personal, grok)).toBe('Anthropic (claude, personal account)');
    expect(orgLabel(team, grok)).toBe('Anthropic (Acme Ltd)');
    expect(orgLabel({ ...team, identity: {} }, { provider: 'grok' })).toBe("Anthropic (claude-work's organisation)");
    expect(orgLabel({ ...personal, kind: 'unknown' }, grok)).toBe('Anthropic (claude, organisation unknown)');
  });

  it('marks the current account before overridden / near-limit / available', () => {
    const hot = usage([{ usedPct: 95, resetsAt: NOW + MIN }]);
    expect(accountAvailability(account({ status: 'subscription_overridden' }), hot, 'acc-work', NOW)).toEqual({ kind: 'current', label: 'Current' });
    expect(accountAvailability(account({ status: 'subscription_overridden' }), hot, 'other', NOW)).toEqual({ kind: 'overridden', label: 'API key override' });
    expect(accountAvailability(account(), undefined, '', NOW)).toEqual({ kind: 'available', label: 'Available' });   // '' is a session context, not a match
  });

  it('reports near_limit from the highest unexpired window at or above the threshold', () => {
    const resetsAt = NOW + 40 * MIN;
    const u = usage([{ key: 'five_hour', usedPct: 12 }, { key: 'seven_day', label: 'Weekly', usedPct: NEAR_LIMIT_PCT + 6.6, resetsAt }]);
    expect(accountAvailability(account(), u, 'other', NOW)).toEqual({ kind: 'near_limit', label: 'Near limit · wk 92%', resetsAt });
    expect(accountAvailability(account(), usage([{ key: 'model:Opus', label: 'Opus weekly', usedPct: 85 }]), undefined, NOW).label).toBe('Near limit · Opus 85%');
    expect(accountAvailability(account(), usage([{ usedPct: 84.9 }]), undefined, NOW).kind).toBe('available');
    // a 99 % window that already reset does not count; the unexpired 86 % one does
    const mixed = usage([{ usedPct: 99, resetsAt: NOW - MIN }, { key: 'seven_day', usedPct: 86, resetsAt: NOW + HOUR }]);
    expect(accountAvailability(account(), mixed, undefined, NOW).label).toBe('Near limit · wk 86%');
    expect(accountAvailability(account(), usage([{ usedPct: Number.NaN }]), undefined, NOW).kind).toBe('available');
    const warned = usage([{ usedPct: 50 }], { warning: { accountId: 'acc-work', kind: 'five_hour', usedPct: 80, resetsAt: NOW + MIN, observedAt: NOW } });
    expect(accountAvailability(account(), warned, undefined, NOW)).toEqual({ kind: 'near_limit', label: 'Near limit · 80%', resetsAt: NOW + MIN });
    const warnedNoPct = usage([], { warning: { accountId: 'acc-work', kind: 'unknown', usedPct: null, resetsAt: null, observedAt: NOW } });
    expect(accountAvailability(account(), warnedNoPct, undefined, NOW)).toEqual({ kind: 'near_limit', label: 'Near limit', resetsAt: null });
    const staleWarning = usage([], { warning: { accountId: 'acc-work', kind: 'five_hour', usedPct: 80, resetsAt: NOW - MIN, observedAt: NOW - HOUR } });
    expect(accountAvailability(account(), staleWarning, undefined, NOW).kind).toBe('available');
  });

  it('labels available accounts by context and ignores other statuses', () => {
    expect(accountAvailability(account(), undefined, 'other', NOW)).toEqual({ kind: 'available', label: 'Available' });
    expect(accountAvailability(account(), undefined, undefined, NOW)).toEqual({ kind: 'available', label: 'Connected' });
    expect(accountAvailability(account({ status: 'plaintext_credentials' }), usage([{ usedPct: null }]), undefined, NOW).kind).toBe('available');
    expect(accountAvailability(account({ status: 'duplicate' }), { accountId: 'acc-work', probing: true }, undefined, NOW).kind).toBe('available');
  });

  it('defaults now to Date.now() and never mutates its inputs', () => {
    const u = usage([{ usedPct: 100, resetsAt: Date.now() + HOUR }], { block: block({ resetsAt: Date.now() - HOUR }) });
    const a = account();
    const before = structuredClone({ a, u });
    expect(accountAvailability(a, u).kind).toBe('limited');
    expect({ a, u }).toEqual(before);
  });
});

describe('a lost sign-in (§5.6, TF 1.6)', () => {
  it("reads the reason from the CLI's text only: revoked and expired as 2.1.287+ word them, anything else a plain failure", () => {
    // 2.1.292, a session that is not interactive (MuxCode's), then the terminal's wording.
    expect(signInLossFromText('Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.')).toBe('revoked');
    expect(signInLossFromText('OAuth token revoked · Please run /login')).toBe('revoked');
    expect(signInLossFromText('Failed to authenticate: OAuth session expired and could not be refreshed')).toBe('expired');
    expect(signInLossFromText('Login expired · Please run /login')).toBe('expired');
    // A plain 401 (TF 1.6), no usable credential, an API key's, an older CLI's text that does not say which, nothing at all.
    expect(signInLossFromText('Failed to authenticate. API Error: 401 Invalid bearer token')).toBe('failed');
    expect(signInLossFromText('Please run /login · API Error: 401 Invalid bearer token')).toBe('failed');
    expect(signInLossFromText('Not logged in · Please run /login')).toBe('failed');
    expect(signInLossFromText('Invalid API key · Fix external API key')).toBe('failed');
    expect(signInLossFromText('Authentication required · Sign in again to continue')).toBe('failed');
    expect(signInLossFromText('OAuth token has expired or been revoked · Please run /login')).toBe('failed');
    expect(signInLossFromText('')).toBe('failed');
    expect(signInLossFromText(undefined)).toBe('failed');
    expect(signInLossFromText({ text: 'OAuth token revoked' })).toBe('failed');
  });

  it('gives one line per reason, only while the account reads needs_signin because of it', () => {
    const lost = (reason: string, status: Account['status'] = 'needs_signin') =>
      account({ status, signInLost: { reason: reason as 'revoked', at: NOW - HOUR } });
    expect(signInLossLine(lost('revoked'))).toBe('Sign-in was revoked');
    expect(signInLossLine(lost('expired'))).toBe('Sign-in expired');
    expect(signInLossLine(lost('failed'))).toBe('Sign-in failed');
    expect(signInLossLine(lost('stolen'))).toBe('Sign-in failed');            // a newer Mac's reason, read leniently
    expect(signInLossLine(lost('revoked', 'error'))).toBeUndefined();         // `error` keeps its own wording
    expect(signInLossLine(account({ status: 'needs_signin' }))).toBeUndefined();
    expect(signInLossLine(account())).toBeUndefined();
    expect(signInLossLine(undefined)).toBeUndefined();
    // Still "Disconnected" to every availability rule: the reason is said beside it, never instead of the state.
    expect(accountAvailability(lost('revoked'), undefined, undefined, NOW)).toEqual({ kind: 'disconnected', label: 'Disconnected' });
    expect(withSignInLoss(lost('expired'), 'Disconnected')).toBe('Disconnected · Sign-in expired');
    expect(withSignInLoss(account({ status: 'needs_signin' }), 'Disconnected')).toBe('Disconnected');
    expect(notConnectedText(lost('revoked'))).toBe('claude-work needs to be connected again: its sign-in was revoked');
    expect(notConnectedText(lost('failed'))).toBe('claude-work needs to be connected again: its sign-in failed');
    expect(notConnectedText(account({ status: 'needs_signin' }))).toBe('claude-work needs to be connected again');
  });
});
