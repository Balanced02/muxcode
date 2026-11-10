import { describe, expect, it } from 'vitest';
import type { Account, AccountUsageState, LimitBlock, UsageWindow } from '@shared/models';
import {
  ACCOUNT_COLORS, ALIAS_RE, NEAR_LIMIT_PCT, SIGN_IN_END_EARLY_MS, SIGN_IN_END_SOON_MS, SIGN_IN_END_WARN_MS, accountAvailability, accountMonogram,
  authFailureNoteText, crossesOrgBoundary, notConnectedText, orgLabel, signInEndFromCli, signInEndInfo, signInEndsSoon, signInLossFromText,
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

  // 2.1.318 (TF 1.6, read in the 2.1.321 binary): a login whose refresh chain ended, as each host is told.
  const SDK_TIME_LIMIT = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in '
    + 'again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs';
  const HOST_TIME_LIMIT = 'Failed to authenticate: this login reached its time limit · Sign in again to continue';
  const TERMINAL_TIME_LIMIT = 'Login reached its time limit · Please run /login';

  it("reads 2.1.318's time-limit texts as expired, for an SDK host (MuxCode's), other hosts and the terminal", () => {
    expect(signInLossFromText(SDK_TIME_LIMIT)).toBe('expired');
    expect(signInLossFromText(HOST_TIME_LIMIT)).toBe('expired');
    expect(signInLossFromText(TERMINAL_TIME_LIMIT)).toBe('expired');
    // A background command's own limit never reaches this function, and would not match anyway.
    expect(signInLossFromText('The command stopped on reaching its background time limit')).toBe('failed');
  });

  it("drops the SDK time-limit text's terminal advice from the chat's note, and keeps every other text as the CLI wrote it", () => {
    expect(authFailureNoteText(SDK_TIME_LIMIT)).toBe('Failed to authenticate: this login reached its time limit and cannot be renewed.');
    for (const text of [
      HOST_TIME_LIMIT, TERMINAL_TIME_LIMIT, 'Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.',
      'Failed to authenticate: OAuth session expired and could not be refreshed', 'Not logged in · Please run /login',
      'Your login ended. Run `claude auth login` to sign in again.',   // a sign-in command without the setup-token advice stays
      'Run `claude auth login`, or use `claude setup-token`',          // nothing before the advice: nothing would be left
      '',
    ]) expect(authFailureNoteText(text)).toBe(text);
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

describe("the sign-in's end (Account.signInEndsAt, §5.6, TF 1.6)", () => {
  const UTC = { timeZone: 'UTC' };
  const DAY = 24 * HOUR;
  const T0 = Date.UTC(2026, 10, 10, 12);   // Tue Nov 10 2026, 12:00 UTC
  const ending = (at: number | undefined, o: Partial<Account> = {}) => account({ ...(at === undefined ? {} : { signInEndsAt: at }), ...o });
  const info = (at: number, now = T0) => signInEndInfo(ending(at), now, UTC);

  it('reads the CLI\'s ISO instant as epoch ms; anything else is no date', () => {
    expect(signInEndFromCli('2026-12-09T15:45:00.000Z')).toBe(Date.UTC(2026, 11, 9, 15, 45));
    expect(signInEndFromCli('2026-12-09T16:45:00+01:00')).toBe(Date.UTC(2026, 11, 9, 15, 45));
    for (const v of [null, undefined, '', 'soon', 1_800_000_000_000, {}]) expect(signInEndFromCli(v)).toBeUndefined();
  });

  it('constants: the date can be 3 days late, the warning starts 10 days out, a day out it ranks last', () => {
    expect([SIGN_IN_END_EARLY_MS, SIGN_IN_END_WARN_MS, SIGN_IN_END_SOON_MS]).toEqual([3 * DAY, 10 * DAY, DAY]);
  });

  it('says the 3 days before the date as a range, the year only when it is not this one', () => {
    expect(info(Date.UTC(2026, 11, 9, 15, 45))).toEqual({
      label: 'Sign-in ends Dec 6–9', tone: 'neutral',
      detail: 'Claude Code dates this sign-in to end by Dec 9 3:45 PM; it can end up to 3 days sooner. Reconnect before then to sign in again.',
    });
    expect(info(Date.UTC(2026, 11, 2, 9))?.label).toBe('Sign-in ends Nov 29–Dec 2');
    expect(info(Date.UTC(2027, 0, 2, 12))?.label).toBe('Sign-in ends Dec 30–Jan 2, 2027');
    expect(info(Date.UTC(2027, 0, 20, 12))?.label).toBe('Sign-in ends Jan 17–20, 2027');
    expect(info(Date.parse('2099-06-15T12:00:00.000Z'))?.label).toBe('Sign-in ends Jun 12–15, 2099');   // the fake CLI's placeholder
    // The calendar is the reader's: the same instant is a day later east of UTC.
    expect(signInEndInfo(ending(Date.UTC(2026, 11, 9, 20)), T0, { timeZone: 'Asia/Tokyo' })?.label).toBe('Sign-in ends Dec 7–10');
  });

  it('turns amber 10 days before the date, inside the last 3 days says "by", and past it "probably ended"', () => {
    expect(info(T0 + 10 * DAY + 1)?.tone).toBe('neutral');
    expect(info(T0 + 10 * DAY)).toMatchObject({ label: 'Sign-in ends Nov 17–20', tone: 'warning' });
    expect(info(T0 + 2 * DAY)).toEqual({
      label: 'Sign-in ends by Nov 12', tone: 'warning',
      detail: 'Claude Code dates this sign-in to end by Thu 12:00 PM, and it can end any time before then. Reconnect to sign in again.',
    });
    expect(info(T0 + SIGN_IN_END_EARLY_MS)?.label).toBe('Sign-in ends by Nov 13');
    expect(info(Date.UTC(2027, 0, 1, 12), Date.UTC(2026, 11, 30, 12))?.label).toBe('Sign-in ends by Jan 1, 2027');
    expect(info(T0 - HOUR)).toEqual({
      label: 'Sign-in probably ended', tone: 'warning', detail: 'Claude Code dated this sign-in to end by 11:00 AM. Reconnect to sign in again.',
    });
    expect(info(T0)?.label).toBe('Sign-in probably ended');
  });

  it('says nothing with no date, or while the account is disconnected or overridden; a plaintext or duplicate profile still says it', () => {
    expect(signInEndInfo(ending(undefined), T0, UTC)).toBeUndefined();
    expect(signInEndInfo(ending(Number.NaN), T0, UTC)).toBeUndefined();
    expect(signInEndInfo(ending(T0 + DAY), Number.NaN, UTC)).toBeUndefined();
    for (const status of ['needs_signin', 'error', 'subscription_overridden'] as const) {
      expect(signInEndInfo(ending(T0 + DAY, { status }), T0, UTC), status).toBeUndefined();
    }
    for (const status of ['plaintext_credentials', 'duplicate'] as const) {
      expect(signInEndInfo(ending(T0 + DAY, { status }), T0, UTC)?.label, status).toBe('Sign-in ends by Nov 11');
    }
  });

  it('ends soon: past the date, or less than a day before it (§5.7); unknown never is', () => {
    expect(signInEndsSoon(ending(T0 - DAY), T0)).toBe(true);
    expect(signInEndsSoon(ending(T0 + DAY), T0)).toBe(true);
    expect(signInEndsSoon(ending(T0 + DAY + 1), T0)).toBe(false);
    expect(signInEndsSoon(ending(undefined), T0)).toBe(false);
    expect(signInEndsSoon(ending(Number.NaN), T0)).toBe(false);
  });
});
