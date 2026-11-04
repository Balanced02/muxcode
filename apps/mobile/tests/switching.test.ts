// Continuing a session on another account: the states the sheet can be in, and what it refuses to do quietly (DESIGN §6.3).
//
// The sharpest assertion here is the organisation boundary. `continueOn` refuses without `acknowledgeCrossOrg`, so a phone
// that offered Continue before the tick would be a button whose only outcome was an error — and the tick has to name the
// organisation the conversation is about to be sent to, not merely admit that one exists.

import { describe, expect, it } from 'vitest';

import type { Account, AccountUsageState, HandoffPackage, HandoffPreview, SwitchPreview } from '@shared/models';

import { CODEX_SESSIONS_UNAVAILABLE, COPILOT_SESSIONS_UNAVAILABLE, GROK_SESSIONS_UNAVAILABLE, handoffModeUnavailableReason } from '@shared/providers';

import {
  ackLabel, continueBlocker, defaultMode, handoffIntro, handoffTitle, modeOptions, requiresCrossOrgAck, summaryMeta, summaryPreview,
  SUMMARY_ONLY_ROW, SWITCH_FLOW_START, switchFlow, switchRowReason, switchView, visibleWarnings, type SwitchFlow, type SwitchFlowEvent,
} from '@mobile/session/switching';

import { CLAUDE, CLAUDE_WORK } from './fixtures';

const NOW = 2_000_000;

const preview = (o: Partial<SwitchPreview> = {}): SwitchPreview => ({
  fromAccountId: CLAUDE.id,
  toAccountId: CLAUDE_WORK.id,
  crossesOrgBoundary: false,
  blockedByProjectPolicy: false,
  modelAvailable: true,
  configDiffs: [],
  warnings: [],
  ...o,
});

const handoff = (o: Partial<HandoffPreview> = {}): HandoffPreview => ({
  ...preview(),
  mcpBefore: [],
  mcpAfter: [],
  recommendedMode: 'summary',
  package: {
    items: [],
    sections: { project: '', objective: '', decisions: '', next: '' },
    wordCount: 140,
    messageCount: 32,
    generatedBy: 'local',
    generatedAt: 1_000,
  },
  ...o,
});

const org = (a: Account, organizationName: string): Account => ({
  ...a,
  kind: 'organization',
  identity: { ...a.identity, organizationName },
});

describe('continueBlocker', () => {
  it('waits for the preview rather than offering Continue on nothing', () => {
    expect(continueBlocker(undefined, { target: CLAUDE_WORK, now: NOW })).toBe('Working out what changes…');
  });

  it('refuses a target the catalogue no longer has', () => {
    expect(continueBlocker(preview(), { now: NOW })).toBe('That account is no longer connected to MuxCode.');
  });

  it('refuses the account the session already runs on', () => {
    const same = preview({ toAccountId: CLAUDE.id });
    expect(continueBlocker(same, { target: CLAUDE, now: NOW })).toBe('This session already runs on claude.');
  });

  it("refuses an account the project's own policy excludes", () => {
    expect(continueBlocker(preview({ blockedByProjectPolicy: true }), { target: CLAUDE_WORK, now: NOW })).toBe(
      "claude-work isn't allowed in this project.",
    );
  });

  it('refuses a target that is itself limited, in the words the Mac uses for it', () => {
    const usage: AccountUsageState = {
      accountId: CLAUDE_WORK.id,
      probing: false,
      block: { accountId: CLAUDE_WORK.id, kind: 'five_hour', scope: 'account', resetsAt: NOW + 3_600_000, observedAt: NOW },
    };
    expect(continueBlocker(preview(), { target: CLAUDE_WORK, targetUsage: usage, now: NOW })).toMatch(/^claude-work is limited/);
  });

  it('refuses a disconnected target, and points at the Mac for the fix', () => {
    const disconnected: Account = { ...CLAUDE_WORK, status: 'needs_signin' };
    expect(continueBlocker(preview(), { target: disconnected, now: NOW })).toBe(
      'claude-work needs to be connected again, on your Mac.',
    );
  });

  it('refuses an unacknowledged organisation crossing, and allows it once ticked', () => {
    const crossing = preview({ crossesOrgBoundary: true });
    expect(continueBlocker(crossing, { target: CLAUDE_WORK, now: NOW })).toBe('Confirm the organisation notice to continue.');
    expect(continueBlocker(crossing, { target: CLAUDE_WORK, acknowledged: true, now: NOW })).toBeNull();
  });

  it('honours the Mac setting that turns the confirmation off entirely', () => {
    const crossing = preview({ crossesOrgBoundary: true });
    expect(requiresCrossOrgAck(crossing, { confirmCrossOrgSwitch: false })).toBe(false);
    expect(continueBlocker(crossing, { target: CLAUDE_WORK, confirmCrossOrgSwitch: false, now: NOW })).toBeNull();
  });

  it('is null when nothing is in the way', () => {
    expect(continueBlocker(preview(), { target: CLAUDE_WORK, now: NOW })).toBeNull();
  });
});

describe('the organisation notice', () => {
  it('names the target organisation and what each mode actually sends there', () => {
    const acme = org(CLAUDE_WORK, 'Acme Ltd');
    expect(ackLabel('full_history', acme)).toBe("I understand this conversation's history is sent to Acme Ltd");
    expect(ackLabel('summary', acme)).toBe('I understand the handoff summary is sent to Acme Ltd');
    expect(ackLabel('clean', acme)).toBe('I understand this session continues under Acme Ltd');
  });

  it('does not say the crossing twice: the warning row drops out while the tick box spells it out', () => {
    const crossing = preview({
      crossesOrgBoundary: true,
      warnings: ['claude and claude-work are in different organisations', 'Opus is not available on claude-work'],
      warningKinds: ['cross_org', 'model'],
    });
    expect(visibleWarnings(crossing, true)).toEqual(['Opus is not available on claude-work']);
    expect(visibleWarnings(crossing, false)).toHaveLength(2);
  });
});

describe('the ways to continue', () => {
  it('offers a summary only when the preview carries one to show', () => {
    expect(modeOptions(preview()).map((o) => o.value)).toEqual(['full_history', 'clean']);
    expect(modeOptions(handoff()).map((o) => o.value)).toEqual(['full_history', 'summary', 'clean']);
  });

  it("marks the Mac's own recommendation, and defaults to full history when there is none", () => {
    expect(modeOptions(handoff()).find((o) => o.recommended)?.value).toBe('summary');
    expect(modeOptions(preview()).find((o) => o.recommended)?.value).toBe('full_history');
  });

  it('says how much a summary actually condenses, from the package the Mac built', () => {
    expect(modeOptions(handoff()).find((o) => o.value === 'summary')?.description).toBe('32 messages condensed to 140 words.');
  });

  it('warns that a large context is rebuilt on the other account', () => {
    const big = modeOptions(preview({ contextTokens: 180_000 })).find((o) => o.value === 'full_history');
    expect(big?.description).toContain('large part of an allowance');
  });
});

describe('switchView', () => {
  it('assembles the four things the sheet needs from one preview', () => {
    const view = switchView(
      handoff({ crossesOrgBoundary: true, warnings: ['different organisations'], warningKinds: ['cross_org'] }),
      { target: org(CLAUDE_WORK, 'Acme Ltd'), from: CLAUDE, now: NOW },
      'summary',
    );
    expect(view.needsAck).toBe(true);
    expect(view.warnings).toEqual([]);
    expect(view.ackLabel).toContain('Acme Ltd');
    expect(view.ackDetail).toBe('claude and claude-work belong to different organisations. Required before continuing.');
    expect(view.blocker).toBe('Confirm the organisation notice to continue.');
    expect(view.recommended).toBe('summary');
  });
});

// The handoff screen's own strings. The summary box is the reason these are asserted: it shows what the *other* account will be
// given, so a block the Mac switched off must not appear in it — a monospace paragraph nobody receives is still a lie.
describe('the handoff screen', () => {
  const pkg = (o: Partial<HandoffPackage> = {}): HandoffPackage => ({
    ...handoff().package,
    sections: {
      project: 'harbor — Branch fix/auth-redirect, 2 files modified.',
      objective: 'Fix the auth redirect loop on login.',
      decisions: 'Guarded against slow cookie writes.',
      next: 'Add a regression test.',
    },
    ...o,
  });

  it('names the account the new requests will run as', () => {
    expect(handoffTitle('claude')).toBe('Continue with claude');
    expect(handoffIntro('claude')).toContain('New requests will run as claude.');
  });

  it('falls back to a name rather than an empty title when the account record has gone', () => {
    expect(handoffTitle(undefined)).toBe('Continue with another account');
    expect(handoffIntro(undefined)).toContain('the other account');
  });

  it('shows the summary as four labelled blocks, and drops the empty ones', () => {
    expect(summaryPreview(pkg({ sections: { project: 'harbor', objective: '', decisions: '', next: 'Add a test.' } }))).toBe(
      'Project\nharbor\n\nNext steps\nAdd a test.',
    );
  });

  it('drops a block whose context item the Mac switched off', () => {
    const items: HandoffPackage['items'] = [{ key: 'decisions', label: 'Decisions', detail: '', included: false }];
    expect(summaryPreview(pkg({ items }))).not.toContain('Guarded against slow cookie writes.');
    expect(summaryPreview(pkg({ items }))).toContain('Fix the auth redirect loop on login.');
  });

  it('counts the summary and says who wrote it, rather than inventing a ceiling to count against', () => {
    expect(summaryMeta(pkg())).toBe('140 words · built on your Mac');
    expect(summaryMeta(pkg({ generatedBy: 'claude' }))).toBe('140 words · written by Claude');
  });
});

describe('a handoff to or from Grok (ARCHITECTURE §2e, DESIGN §6.17)', () => {
  const GROK: Account = { ...CLAUDE_WORK, id: 'acc-grok', alias: 'grok-team', provider: 'grok', configDir: '/Users/alex/.grok-team' };
  const fullHistory = handoffModeUnavailableReason('full_history', 'claude', 'grok', 'grok-team')!;
  const toGrok = (o: Partial<HandoffPreview> = {}) => handoff({
    toAccountId: GROK.id, crossesOrgBoundary: true, crossesProvider: true, modelAvailable: false, recommendedMode: 'summary',
    unavailableModes: { full_history: fullHistory }, regenerateUnavailable: 'grok-team is a Grok account, and only a Claude account can rewrite the summary',
    ...o,
  });
  const ctx = { target: GROK, from: CLAUDE, grokSessions: true, now: NOW };

  it('lists full history with why it can\'t be taken, and never starts on it', () => {
    const modes = modeOptions(toGrok(), ctx);
    expect(modes.map((m) => [m.value, m.unavailable ?? null, m.recommended])).toEqual([
      ['full_history', fullHistory, false], ['summary', null, true], ['clean', null, false],
    ]);
    expect(modes.find((m) => m.value === 'clean')!.description).toBe('Keep the project open; Grok starts without this conversation.');
    // A Mac whose preview carries no unavailableModes, or a plain preview (no package): the shared rule still holds, and a plain preview
    // without a summary to send starts clean.
    expect(defaultMode(toGrok({ unavailableModes: undefined, recommendedMode: 'full_history' }), ctx)).toBe('summary');
    expect(defaultMode(preview({ toAccountId: GROK.id, crossesProvider: true }), ctx)).toBe('clean');
    expect(modeOptions(preview({ toAccountId: GROK.id }), ctx)[0]!.unavailable).toBe(fullHistory);
  });

  it('a stale full_history pick is a blocker before anything is sent; the Mac refuses it too', () => {
    expect(continueBlocker(toGrok(), { ...ctx, acknowledged: true }, 'full_history')).toBe(fullHistory);
    expect(continueBlocker(toGrok(), { ...ctx, acknowledged: true }, 'summary')).toBeNull();
  });

  it('always needs the tick, which names the other company, even with the organisation confirmation off', () => {
    const off = { ...ctx, confirmCrossOrgSwitch: false };
    expect(requiresCrossOrgAck(toGrok({ crossesOrgBoundary: false }), off)).toBe(true);
    expect(continueBlocker(toGrok(), off, 'summary')).toBe('Confirm the provider notice to continue.');
    const view = switchView(toGrok(), off, 'summary');
    expect(view.needsAck).toBe(true);
    expect(view.ackLabel).toBe('I understand the handoff summary is sent to xAI');
    expect(view.ackDetail).toBe('claude runs Claude and grok-team runs Grok, at xAI. Required before continuing.');
    expect(view.recommended).toBe('summary');
    // Grok → Claude names Anthropic first.
    expect(ackLabel('clean', CLAUDE, GROK)).toBe('I understand this session continues under Anthropic (claude, personal account)');
  });

  it('without Grok sessions on the Mac a Grok side is no choice', () => {
    expect(continueBlocker(toGrok(), { ...ctx, grokSessions: false, acknowledged: true }, 'summary')).toBe(GROK_SESSIONS_UNAVAILABLE);
    expect(continueBlocker(toGrok(), { ...ctx, target: CLAUDE_WORK, from: GROK, grokSessions: false, acknowledged: true }, 'summary')).toBe(GROK_SESSIONS_UNAVAILABLE);
  });

  it('a tick given for one target never reaches the next: Back, then a Grok target, opens unticked and Continue waits for the provider notice', () => {
    const from = (start: SwitchFlow, ...events: SwitchFlowEvent[]): SwitchFlow => events.reduce(switchFlow, start);
    const run = (...events: SwitchFlowEvent[]): SwitchFlow => from(SWITCH_FLOW_START, ...events);
    const toWork = handoff({ crossesOrgBoundary: true });   // claude → claude-work: the organisation notice, ticked
    const ticked = run({ type: 'open' }, { type: 'choose', toAccountId: CLAUDE_WORK.id },
      { type: 'previewed', toAccountId: CLAUDE_WORK.id, preview: toWork }, { type: 'acknowledge', on: true });
    expect(ticked.acknowledged).toBe(true);
    const flow = from(ticked, { type: 'back' }, { type: 'choose', toAccountId: GROK.id }, { type: 'previewed', toAccountId: GROK.id, preview: toGrok() });
    expect(flow).toEqual({ stage: { kind: 'ready', toAccountId: GROK.id, preview: toGrok() }, acknowledged: false });
    expect(switchView(toGrok(), { ...ctx, acknowledged: flow.acknowledged }, 'summary').blocker).toBe('Confirm the provider notice to continue.');
    // Another pick without Back (Retry, a second tap) starts unticked too; a tick needs a preview on screen.
    expect(switchFlow(ticked, { type: 'choose', toAccountId: CLAUDE_WORK.id }).acknowledged).toBe(false);
    expect(switchFlow(run({ type: 'choose', toAccountId: GROK.id }), { type: 'acknowledge', on: true }).acknowledged).toBe(false);
    // A preview that arrives for a target the owner has left changes nothing.
    const left = switchFlow(run({ type: 'choose', toAccountId: CLAUDE_WORK.id }), { type: 'back' });
    expect(switchFlow(left, { type: 'previewed', toAccountId: CLAUDE_WORK.id, preview: toWork })).toBe(left);
    expect(switchFlow(run({ type: 'choose', toAccountId: GROK.id }), { type: 'previewed', toAccountId: CLAUDE_WORK.id, preview: toWork }).stage)
      .toEqual({ kind: 'loading', toAccountId: GROK.id });
    // A Continue the Mac refused comes back to the same screen with the tick the owner gave on it; one that went ends unticked.
    const going = run({ type: 'choose', toAccountId: GROK.id }, { type: 'previewed', toAccountId: GROK.id, preview: toGrok() },
      { type: 'acknowledge', on: true }, { type: 'continuing' });
    expect(going).toEqual({ stage: { kind: 'continuing', toAccountId: GROK.id }, acknowledged: true });
    expect(switchFlow(going, { type: 'refused', toAccountId: GROK.id, preview: toGrok() })).toEqual({ stage: { kind: 'ready', toAccountId: GROK.id, preview: toGrok() }, acknowledged: true });
    expect(switchFlow(going, { type: 'done', toAccountId: GROK.id })).toEqual({ stage: { kind: 'done', toAccountId: GROK.id }, acknowledged: false });
  });

  it('the sheet\'s rows: a Grok side is no choice without Grok sessions; with them a ranked refusal is said, else that it carries a summary', () => {
    expect(SUMMARY_ONLY_ROW).toBe("Summary only: the whole conversation can't move to this account");
    expect(switchRowReason(GROK, { from: CLAUDE, current: false, grokSessions: false })).toEqual({ reason: GROK_SESSIONS_UNAVAILABLE, unavailable: true });
    expect(switchRowReason(GROK, { from: CLAUDE, current: false, grokSessions: true })).toEqual({ reason: SUMMARY_ONLY_ROW });
    expect(switchRowReason(CLAUDE, { from: GROK, current: false, grokSessions: true })).toEqual({ reason: SUMMARY_ONLY_ROW });
    const refused = { accountId: GROK.id, eligible: false, headroomPct: null, score: 0, reason: 'no usage data — refresh', summaryOnly: true as const };
    expect(switchRowReason(GROK, { from: CLAUDE, current: false, grokSessions: true, rank: refused })).toEqual({ reason: 'no usage data — refresh' });
    // A good candidate's reason is the row's hint, not a line; Claude → Claude keeps every mode; the current account says nothing.
    expect(switchRowReason(GROK, { from: CLAUDE, current: false, grokSessions: true, rank: { ...refused, eligible: true, reason: 'most weekly headroom' } }))
      .toEqual({ reason: SUMMARY_ONLY_ROW });
    expect(switchRowReason(CLAUDE_WORK, { from: CLAUDE, current: false, grokSessions: true })).toEqual({});
    expect(switchRowReason(GROK, { from: GROK, current: true, grokSessions: false })).toEqual({});
  });
});

describe('a handoff to or from Copilot', () => {
  const COPILOT: Account = { ...CLAUDE_WORK, id: 'acc-copilot', alias: 'copilot', provider: 'copilot', configDir: '/Users/alex/.copilot-work' };
  const ctx = { target: COPILOT, from: CLAUDE, grokSessions: true, copilotSessions: true, now: NOW, acknowledged: true };

  it('refuses a Copilot side while the Mac has no copilot, and offers a summary once it does', () => {
    expect(continueBlocker(handoff({ toAccountId: COPILOT.id, crossesProvider: true, recommendedMode: 'summary' }), { ...ctx, copilotSessions: false }, 'summary'))
      .toBe(COPILOT_SESSIONS_UNAVAILABLE);
    expect(continueBlocker(handoff({ toAccountId: CLAUDE_WORK.id }), { ...ctx, target: CLAUDE_WORK, from: COPILOT, copilotSessions: false }, 'summary'))
      .toBe(COPILOT_SESSIONS_UNAVAILABLE);
    expect(continueBlocker(handoff({ toAccountId: COPILOT.id, crossesProvider: true, recommendedMode: 'summary' }), ctx, 'summary')).toBeNull();
    expect(switchRowReason(COPILOT, { from: CLAUDE, current: false, grokSessions: true, copilotSessions: false }))
      .toEqual({ reason: COPILOT_SESSIONS_UNAVAILABLE, unavailable: true });
    expect(switchRowReason(COPILOT, { from: CLAUDE, current: false, grokSessions: true, copilotSessions: true })).toEqual({ reason: SUMMARY_ONLY_ROW });
    expect(switchView(handoff({ toAccountId: COPILOT.id, crossesProvider: true, recommendedMode: 'summary' }), ctx, 'summary').ackLabel)
      .toBe('I understand the handoff summary is sent to GitHub');
  });
});

describe('a handoff to or from Codex', () => {
  const CODEX: Account = { ...CLAUDE_WORK, id: 'acc-codex', alias: 'codex', provider: 'codex', configDir: '/Users/alex/.codex-work' };
  const ctx = { target: CODEX, from: CLAUDE, grokSessions: true, copilotSessions: true, codexSessions: true, now: NOW, acknowledged: true };

  it('refuses a Codex side while the Mac has no codex, and offers a summary once it does', () => {
    const toCodex = handoff({ toAccountId: CODEX.id, crossesProvider: true, recommendedMode: 'summary' });
    expect(continueBlocker(toCodex, { ...ctx, codexSessions: false }, 'summary')).toBe(CODEX_SESSIONS_UNAVAILABLE);
    expect(continueBlocker(handoff({ toAccountId: CLAUDE_WORK.id }), { ...ctx, target: CLAUDE_WORK, from: CODEX, codexSessions: false }, 'summary'))
      .toBe(CODEX_SESSIONS_UNAVAILABLE);
    expect(continueBlocker(toCodex, ctx, 'summary')).toBeNull();
    // Absent is off, unlike a caller that has not said about Copilot.
    expect(switchRowReason(CODEX, { from: CLAUDE, current: false, grokSessions: true }))
      .toEqual({ reason: CODEX_SESSIONS_UNAVAILABLE, unavailable: true });
    expect(switchRowReason(CODEX, { from: CLAUDE, current: false, grokSessions: true, codexSessions: true })).toEqual({ reason: SUMMARY_ONLY_ROW });
    expect(switchView(toCodex, ctx, 'summary').ackLabel).toBe('I understand the handoff summary is sent to OpenAI');
  });
});
