// The Inbox deck's pure half (src/inbox/deck.ts; docs/REMOTE.md §7): the desktop's inbox model laid out one card at a time. What
// matters is that the deck and the Mac agree — the same sessions, the same order, the same words — and that everything the deck adds
// (which card is on screen, the strip, a card's context, what a decision leaves behind) is right.

import { describe, expect, it } from 'vitest';

import type { ChatItem } from '@shared/chat';
import { buildInbox, cardIdentity } from '@shared/inbox/model';
import type { AccountUsageState, PermissionRequest, SessionSummary } from '@shared/models';
import { formatResetTime } from '@shared/usage/format';

import { DENY_MESSAGE } from '@mobile/approvals/decisions';
import {
  actionRecord, bestAccount, buildDeck, cardContext, cardMeta, clearedRows, confirmation, decisionRecord, decisionTarget, elsewhereLine,
  errorCard, footerAction, kicker, limitCard, liveAgentCount, nextCard, pickCard, positionLine, queueModel, reviewCard, stripSegments,
  usageById, waitedText, type Deck, type DeckInput,
} from '@mobile/inbox/deck';

import {
  ACCOUNTS, CARER, CARER_COMMAND, CARER_REQUEST, CC, CL, CLEARED, CO, COPY, CW, HOUSEHOLD, INVOICE, MIN, NOW, PROJECTS, RESETS_AT, REPEAT,
  SUMMARIES, TASKS, USAGE, WORKFLOW, live,
} from './story';

const input = (o: Partial<DeckInput> = {}): DeckInput => ({
  summaries: SUMMARIES, accounts: ACCOUNTS, usage: USAGE, answered: {}, dismissedErrors: new Set(), now: NOW, ...o,
});
const ids = (deck: Deck) => deck.cards.map((c) => c.conversationId);
const card = (deck: Deck, id: string) => deck.cards.find((c) => c.conversationId === id)!;
const STORY = buildDeck(input());

describe('the deck', () => {
  it('holds what needs the owner, blocking first then oldest first, then what is ready to review — the desktop model\'s order', () => {
    expect(ids(STORY)).toEqual(['conv-carer', 'conv-copy', 'conv-invoice', 'conv-household', 'conv-repeat']);
    expect(STORY.cards.map((c) => c.kind)).toEqual(['permission', 'question', 'limit', 'error', 'review']);
    expect({ needs: STORY.needs, review: STORY.review, running: STORY.running, idle: STORY.idle }).toEqual({ needs: 4, review: 1, running: 2, idle: 2 });
    // One model: the desktop's own buildInbox, run on the same input, orders the same sessions the same way.
    const desktop = buildInbox({ summaries: SUMMARIES, liveOverrides: {}, usage: usageById(USAGE), accounts: ACCOUNTS, dismissedErrors: new Set(), now: NOW });
    expect(desktop.flat.filter((i) => i.section === 'needs' || i.section === 'review').map((i) => i.conversationId)).toEqual(ids(STORY));
  });

  it('drops a request this phone answered, whether it comes from a debounced summary or from the session it holds open', () => {
    const answered = { 'conv-carer': [CARER_REQUEST.requestId] };
    expect(ids(buildDeck(input({ answered })))).not.toContain('conv-carer');
    // The live state the phone holds for the card on screen still lists it too (the Mac has not re-sent it yet).
    const held = live('conv-carer', CW.id, { phase: 'requires_action', pendingPermissions: [CARER_REQUEST] });
    expect(ids(buildDeck(input({ answered, live: held })))).not.toContain('conv-carer');
    expect(ids(buildDeck(input({ live: held })))).toContain('conv-carer');
  });

  it('a dismissed error leaves; a card acted on here waits out of the deck until the Mac retires it', () => {
    const errorKey = card(STORY, 'conv-household').errorKey!;
    expect(ids(buildDeck(input({ dismissedErrors: new Set([errorKey]) })))).not.toContain('conv-household');
    const settled = buildDeck(input({ settling: new Set([cardIdentity(card(STORY, 'conv-invoice'))]) }));
    expect(ids(settled)).not.toContain('conv-invoice');
    expect(settled.needs).toBe(3);
  });
});

describe('the card on screen', () => {
  it('after a decision: the desktop\'s rule — where the decision was headed, the same session when it asked again', () => {
    const target = decisionTarget(STORY, 'conv-carer');
    expect(target).toBe('conv-copy');
    const after = buildDeck(input({ answered: { 'conv-carer': [CARER_REQUEST.requestId] } }));
    expect(pickCard(STORY, after, 'conv-carer', { id: 'conv-carer', requestId: CARER_REQUEST.requestId, target })).toBe('conv-copy');

    const second: PermissionRequest = { ...CARER_REQUEST, requestId: 'perm-carer-2', toolUseId: 'toolu_carer_2', input: { command: 'npm run lint' } };
    const again = buildDeck(input({
      summaries: SUMMARIES.map((s) => (s === CARER ? { ...CARER, live: { ...CARER.live!, pendingPermissions: [CARER_REQUEST, second] } } : s)),
      answered: { 'conv-carer': [CARER_REQUEST.requestId] },
    }));
    expect(pickCard(STORY, again, 'conv-carer', { id: 'conv-carer', requestId: CARER_REQUEST.requestId, target })).toBe('conv-carer');

    // Deciding a card further down moves on to the one after it, not back to the top of the deck.
    const invoice = card(STORY, 'conv-invoice');
    const settled = buildDeck(input({ settling: new Set([cardIdentity(invoice)]) }));
    expect(pickCard(STORY, settled, 'conv-invoice', { id: 'conv-invoice', target: decisionTarget(STORY, 'conv-invoice') })).toBe('conv-household');
  });

  it('without a decision: the card stays wherever it moved; one answered at the Mac gives way to what took its place', () => {
    expect(pickCard(STORY, STORY, 'conv-invoice')).toBe('conv-invoice');
    const gone = buildDeck(input({ summaries: SUMMARIES.filter((s) => s !== COPY) }));
    expect(pickCard(STORY, gone, 'conv-copy')).toBe('conv-invoice');
    expect(pickCard(undefined, STORY, undefined)).toBe('conv-carer');
    expect(pickCard(STORY, buildDeck(input({ summaries: [] })), 'conv-carer')).toBeUndefined();
  });

  it('"Next" skips without deciding, wrapping, and never names the card itself', () => {
    expect(nextCard(STORY, 'conv-carer')?.conversationId).toBe('conv-copy');
    expect(nextCard(STORY, 'conv-repeat')?.conversationId).toBe('conv-carer');
    expect(nextCard(buildDeck(input({ summaries: [CARER] })), 'conv-carer')).toBeUndefined();
  });

  it('says where it is: "1 of 4 · oldest first", and a review card counts the reviews', () => {
    expect(positionLine(STORY, 'conv-carer')).toEqual({ lead: '1 of 4', rest: 'oldest first' });
    expect(positionLine(STORY, 'conv-household')).toEqual({ lead: '4 of 4', rest: 'oldest first' });
    expect(positionLine(STORY, 'conv-repeat')).toEqual({ lead: '1 of 1', rest: 'ready to review' });
    expect(positionLine(STORY, 'conv-nope')).toBeUndefined();
  });

  it('the strip: what this phone cleared, then one segment per need with the one on screen marked', () => {
    expect(stripSegments(3, STORY, 'conv-carer')).toEqual({ segments: ['cleared', 'cleared', 'cleared', 'current', 'open', 'open', 'open'] });
    expect(stripSegments(0, STORY, 'conv-invoice')).toEqual({ segments: ['open', 'open', 'current', 'open'] });
    expect(stripSegments(0, STORY, 'conv-repeat')).toEqual({ segments: ['open', 'open', 'open', 'open'] });
    expect(stripSegments(21, STORY, 'conv-carer')).toEqual({ proportional: { clearedPct: (21 / 25) * 100 } });
  });
});

describe('one card\'s words', () => {
  it('the kicker, and how long it has waited — never "Waiting 0m" for an age nobody knows', () => {
    expect(kicker(card(STORY, 'conv-carer'))).toEqual({ text: 'Needs you · Permission', tone: 'warning' });
    expect(kicker(card(STORY, 'conv-household'))).toEqual({ text: 'Needs you · Error', tone: 'error' });
    expect(kicker(card(STORY, 'conv-repeat'))).toEqual({ text: 'Ready to review', tone: 'purple' });
    expect(waitedText(card(STORY, 'conv-carer'), NOW)).toBe('Waiting 6m');
    expect(waitedText(card(STORY, 'conv-copy'), NOW)).toBe('Waiting 3m');
    expect(waitedText(card(STORY, 'conv-repeat'), NOW)).toBe('Finished 18m ago');
    const unknown = buildDeck(input({ summaries: [{ ...CARER, activity: undefined, live: { ...CARER.live!, pendingPermissions: [{ ...CARER_REQUEST, createdAt: undefined }] } }] }));
    expect(waitedText(unknown.cards[0]!, NOW)).toBeUndefined();
  });

  it('the meta line: project, branch, the account, and the mode only where it is why the card asks', () => {
    expect(cardMeta(card(STORY, 'conv-carer'), PROJECTS, ACCOUNTS)).toMatchObject({
      project: 'Harbor', branch: 'feature/carer-home', mode: 'Ask', account: { id: CW.id, alias: 'claude-work', monogram: 'CW' },
    });
    expect(cardMeta(card(STORY, 'conv-copy'), PROJECTS, ACCOUNTS).mode).toBeUndefined();
    expect(cardMeta(card(STORY, 'conv-invoice'), PROJECTS, []).account).toEqual({ id: CL.id, alias: CL.id, monogram: '··' });
    // A Grok session still storing a Claude segment's Accept edits runs (and reads) as Ask, as the Mac's header and the session chip say.
    const carer = card(STORY, 'conv-carer');
    const onGrok = { ...carer, live: { ...carer.live!, provider: 'grok' as const, permissionMode: 'acceptEdits' as const } };
    expect(cardMeta(onGrok, PROJECTS, ACCOUNTS)).toMatchObject({ mode: 'Ask', provider: 'grok' });   // its words carry the Grok mark
    const onCopilot = { ...carer, live: { ...carer.live!, provider: 'copilot' as const } };
    expect(cardMeta(onCopilot, PROJECTS, ACCOUNTS)).toMatchObject({ provider: 'copilot' });
    const onCodex = { ...carer, live: { ...carer.live!, provider: 'codex' as const } };
    expect(cardMeta(onCodex, PROJECTS, ACCOUNTS)).toMatchObject({ provider: 'codex' });
    expect(cardMeta(carer, PROJECTS, ACCOUNTS)).not.toHaveProperty('provider');
    expect(cardMeta({ ...carer, live: { ...carer.live!, permissionMode: 'acceptEdits' as const } }, PROJECTS, ACCOUNTS).mode).toBe('Edits');
  });

  it('the footer counts agents from the task list — a workflow is as many agents as it runs — and never a shell', () => {
    const carer = card(STORY, 'conv-carer');
    expect(liveAgentCount(TASKS)).toBe(5);
    expect(footerAction(carer, TASKS)).toEqual({ kind: 'agents', label: '5 agents · Watch' });
    // Before the list lands, only the summary's task count is known, and a workflow of five is one task.
    expect(footerAction(carer)).toEqual({ kind: 'agents', label: 'Background work · Watch' });
    const shell = { ...WORKFLOW, id: 'sh', kind: 'shell' as const, workflow: undefined };
    expect(footerAction(carer, [shell])).toEqual({ kind: 'open', label: 'Open session' });
    expect(footerAction(card(STORY, 'conv-copy'))).toEqual({ kind: 'open', label: 'Open session' });
  });
});

describe('the context a card carries', () => {
  const t = (id: string, name: string, input: unknown, o: Partial<Extract<ChatItem, { kind: 'tool_use' }>> = {}): ChatItem =>
    ({ kind: 'tool_use', id, toolUseId: `tu_${id}`, name, input, status: 'done', ts: NOW - 5 * MIN, segmentIndex: 0, ...o });
  const text = (id: string, s: string, o: Partial<Extract<ChatItem, { kind: 'assistant_text' }>> = {}): ChatItem =>
    ({ kind: 'assistant_text', id, text: s, ts: NOW - 4 * MIN, segmentIndex: 0, ...o });
  const cwd = '/Users/alex/Projects/harbor';
  const items: ChatItem[] = [
    t('a', 'Read', { file_path: `${cwd}/src/theme/spacing.ts` }),
    t('todo', 'TodoWrite', { todos: [] }),
    t('b', 'Edit', { file_path: `${cwd}/src/screens/CarerHome.tsx`, old_string: 'a', new_string: 'b\nc' }),
    text('said', 'The layout pass is in.'),
    text('agent', 'An agent is reading.', { parentToolUseId: 'tu_task' }),
    t('c', 'Grep', { pattern: 'CarerHome' }),
    t('asked', 'Bash', { command: CARER_COMMAND }, { status: 'running' }),
  ];

  it('what Claude last said (its own words, not an agent\'s), and the newest calls without the one being asked about', () => {
    const ctx = cardContext(items, { cwd, excludeToolUseId: 'tu_asked' });
    expect(ctx.said).toBe('The layout pass is in.');
    expect(ctx.planText).toBe('An agent is reading.');
    expect(ctx.recent.map((r) => [r.verb, r.target])).toEqual([['Grep', 'CarerHome'], ['Edit', 'src/screens/CarerHome.tsx'], ['Read', 'src/theme/spacing.ts']]);
    expect(ctx.recent[1]!.stats).toEqual({ add: 2, del: 1 });
    expect(ctx.count).toBe('3 tool calls');
    expect(cardContext(items, { cwd, excludeToolUseId: 'tu_asked', earlier: true }).count).toBe('latest 3');
    expect(cardContext([], {})).toEqual({ said: '', planText: '', recent: [] });
  });
});

describe('the limit, error and review cards', () => {
  it('a limit names the account and the window, and the best account to go on, as the switch sheet would lead with it', () => {
    const invoice = card(STORY, 'conv-invoice');
    const best = bestAccount(invoice, ACCOUNTS, USAGE, PROJECTS, NOW);
    expect(best?.alias).toBe('claude-ops');
    const model = limitCard(invoice, { account: CL, best, now: NOW });
    expect(model).toEqual({
      title: 'claude reached its session limit',
      detail: `Session limit resets at ${formatResetTime(RESETS_AT, NOW)} (in 1h 6m). Continue on another account now, or pick this session up here when it resets.`,
      continueLabel: 'Continue on claude-ops',
      resumeLabel: `Resume at ${formatResetTime(RESETS_AT, NOW)}`,
    });
    expect(limitCard({ ...invoice, resetsAt: null }, { now: NOW })).toEqual({
      title: 'This account reached its session limit',
      detail: 'The reset time is not known yet. Continue this session on another account to keep going.',
      continueLabel: 'Continue on another account…',
    });
    // Nobody eligible: the project allows only the limited account.
    expect(bestAccount(invoice, ACCOUNTS, USAGE, PROJECTS.map((p) => ({ ...p, allowedAccountIds: [CL.id] })), NOW)).toBeUndefined();
  });

  it('a Grok session ranks a Claude account against the conversation\'s Claude model, the one it would run there, never the Grok engine\'s', () => {
    const invoice = card(STORY, 'conv-invoice');
    const GR = { ...CO, id: 'acc-gr', alias: 'grok', provider: 'grok' as const };
    // claude-work's Opus week is spent: an Opus session can't run there (the Mac's continueOn refuses it as limited).
    const opusSpent: AccountUsageState = {
      ...USAGE[1]!,
      snapshot: { ...USAGE[1]!.snapshot!, windows: [...USAGE[1]!.snapshot!.windows, { key: 'seven_day_opus', label: 'Opus', usedPct: 100, resetsAt: NOW + 90 * MIN }] },
      block: { accountId: CW.id, kind: 'seven_day_opus', scope: 'model', resetsAt: NOW + 90 * MIN, observedAt: NOW },
    };
    const onGrok = {
      ...invoice, accountId: GR.id,
      summary: { ...invoice.summary, accountId: GR.id, conversation: { ...invoice.summary.conversation, model: 'opus' } },
      live: live('conv-invoice', GR.id, { provider: 'grok', model: 'grok-4.7', phase: 'limited' }),
    };
    expect(bestAccount(onGrok, [GR, CW], [opusSpent], PROJECTS, NOW, true)).toBeUndefined();
    // The same account takes a session whose Claude model is not Opus.
    const sonnet = { ...onGrok, summary: { ...onGrok.summary, conversation: { ...onGrok.summary.conversation, model: 'sonnet' } } };
    expect(bestAccount(sonnet, [GR, CW], [opusSpent], PROJECTS, NOW, true)?.alias).toBe('claude-work');
  });

  it('an error offers the way on that will work: a reply, another account at a limit, or the Mac for a signed-out account', () => {
    const household = card(STORY, 'conv-household');
    expect(errorCard(household, { account: CO, usage: USAGE, now: NOW })).toEqual({
      title: 'The last turn failed', text: 'Claude Code exited (code 1)', wayOn: { kind: 'reply', label: 'Reply in the session' },
    });
    expect(errorCard(household, { account: CL, best: CO, usage: USAGE, now: NOW }).wayOn).toEqual({ kind: 'continue', label: 'Continue on claude-ops' });
    expect(errorCard(household, { account: { ...CO, status: 'needs_signin' }, usage: USAGE, now: NOW }).wayOn)
      .toEqual({ kind: 'reconnect', note: 'claude-ops is signed out. Reconnect it on your Mac, then reply.' });
    // A turn on the Mac found the sign-in dead (ARCHITECTURE §5.6): the note says which, in the Mac's words.
    const lost = (reason: 'revoked' | 'expired' | 'failed') => ({ ...CO, status: 'needs_signin' as const, signInLost: { reason, at: NOW } });
    expect(errorCard(household, { account: lost('revoked'), usage: USAGE, now: NOW }).wayOn)
      .toEqual({ kind: 'reconnect', note: "claude-ops's sign-in was revoked. Reconnect it on your Mac, then reply." });
    expect(errorCard(household, { account: lost('expired'), usage: USAGE, now: NOW }).wayOn)
      .toEqual({ kind: 'reconnect', note: "claude-ops's sign-in expired. Reconnect it on your Mac, then reply." });
    expect(errorCard(household, { account: lost('failed'), usage: USAGE, now: NOW }).wayOn)
      .toEqual({ kind: 'reconnect', note: "claude-ops's sign-in failed. Reconnect it on your Mac, then reply." });
  });

  it('a review counts from the summary until the folder\'s status lands, then lists it', () => {
    const repeat = card(STORY, 'conv-repeat');
    expect(reviewCard(repeat)).toEqual({ title: 'Finished with 6 uncommitted files', counts: { files: 6, add: 84, del: 31 }, more: 0, clean: false });
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'].map((path, i) => ({ path, additions: i, deletions: 1 }));
    const listed = reviewCard(repeat, { files });
    expect(listed.files).toEqual([{ path: 'a.ts', add: 0, del: 1 }, { path: 'b.ts', add: 1, del: 1 }, { path: 'c.ts', add: 2, del: 1 }, { path: 'd.ts', add: 3, del: 1 }]);
    expect(listed.more).toBe(2);
    expect(reviewCard(repeat, { files: [] })).toMatchObject({ title: 'Finished', clean: true, files: [] });
  });
});

describe('the queue sheet', () => {
  it('everything in the deck, the desktop\'s row words, the card on screen marked, and where the rest are', () => {
    const q = queueModel(STORY, 'conv-carer', { projects: PROJECTS, accounts: ACCOUNTS, usage: USAGE, now: NOW });
    expect(q.subtitle).toBe('4 need you · 1 to review · oldest first');
    expect(q.needs.map((r) => [r.title, r.project, r.time, r.tone])).toEqual([
      ['Carer home layout pass', 'Harbor', 'On screen', 'warning'],
      ['Onboarding copy pass', 'Tempo', '3m', 'warning'],
      ['Invoice export fixes', 'Tempo', '12m', 'warning'],
      ['Household service split', 'Acme', '25m', 'error'],
    ]);
    expect(q.needs[0]!.line).toMatchObject({ verb: 'Bash', text: CARER_COMMAND, mono: true });
    expect(q.needs[2]!.line.text).toContain('continue on claude-ops');
    expect(q.review.map((r) => [r.title, r.tone, r.accountId])).toEqual([['Weekly repeat rules', 'purple', CO.id]]);
    expect(q.elsewhere).toBe('2 running and 2 idle sessions are on Sessions');
    expect(elsewhereLine({ running: 0, idle: 1 })).toBe('1 idle session is on Sessions');
    expect(elsewhereLine({ running: 0, idle: 0 })).toBeUndefined();
    expect(queueModel(buildDeck(input({ summaries: [REPEAT] })), undefined, { projects: PROJECTS, accounts: ACCOUNTS, usage: USAGE, now: NOW }).subtitle)
      .toBe('1 to review · oldest first');
  });

  it('cleared on this phone: the newest two, and how many earlier ones fold away', () => {
    const folded = clearedRows(CLEARED);
    expect(folded.rows.map((r) => [r.verb, r.what, r.title])).toEqual([['Allowed', 'npm run lint', 'Design tokens sweep'], ['Answered', undefined, 'Routine editor work']]);
    expect(folded.earlier).toBe(1);
    expect(clearedRows(CLEARED, true)).toMatchObject({ earlier: 0 });
    expect(clearedRows(CLEARED, true).rows).toHaveLength(3);
  });
});

describe('what a decision leaves behind', () => {
  const carer = card(STORY, 'conv-carer');
  const copy = card(STORY, 'conv-copy');
  const plan: SessionSummary = { ...CARER, live: { ...CARER.live!, pendingPermissions: [{ ...CARER_REQUEST, toolName: 'ExitPlanMode', input: {} }] } };
  const planCard = buildDeck(input({ summaries: [plan] })).cards[0]!;

  it('records the desktop\'s verbs, with the tool and its target for a permission', () => {
    expect(decisionRecord(carer, { behavior: 'allow' }, DENY_MESSAGE)).toEqual({
      conversationId: 'conv-carer', title: 'Carer home layout pass', verb: 'Allowed', tool: 'Bash', target: CARER_COMMAND,
    });
    expect(decisionRecord(carer, { behavior: 'deny', message: DENY_MESSAGE }, DENY_MESSAGE).verb).toBe('Denied');
    expect(decisionRecord(carer, { behavior: 'deny', message: 'Run only the CarerHome suite.' }, DENY_MESSAGE).verb).toBe('Denied with note');
    const rule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' };
    expect(decisionRecord(carer, { behavior: 'allow', updatedPermissions: [rule] }, DENY_MESSAGE).verb).toBe('Always allowed');
    const withSession = { ...carer, request: { ...CARER_REQUEST, suggestions: [{ ...rule, destination: 'session' }] } };
    expect(decisionRecord(withSession, { behavior: 'allow', updatedPermissions: [{ ...rule, destination: 'session' }] }, DENY_MESSAGE).verb).toBe('Allowed for this session');
    expect(decisionRecord(planCard, { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] }, DENY_MESSAGE).verb).toBe('Approved plan');
    expect(decisionRecord(planCard, { behavior: 'deny', message: 'Keep planning.' }, DENY_MESSAGE).verb).toBe('Kept planning');
    expect(decisionRecord(copy, { behavior: 'allow', answers: { q: 'Warm and plain' } }, DENY_MESSAGE).verb).toBe('Answered');
    expect(decisionRecord(copy, { behavior: 'allow', answers: {} }, DENY_MESSAGE).verb).toBe('Skipped');
  });

  it('an action that is not an answer, and the confirmation: the Mac has it, except a dismiss, which is this phone\'s alone', () => {
    const invoice = card(STORY, 'conv-invoice');
    expect(actionRecord(invoice, 'Continued', 'claude-ops')).toEqual({ conversationId: 'conv-invoice', title: 'Invoice export fixes', verb: 'Continued', target: 'claude-ops' });
    expect(confirmation({ verb: 'Allowed', title: 'Carer home layout pass' })).toEqual({ verb: 'Allowed', title: 'Carer home layout pass', note: 'Your Mac has it' });
    expect(confirmation(actionRecord(card(STORY, 'conv-household'), 'Dismissed')).note).toBe('On this phone only');
  });
});

describe('fixtures sanity', () => {
  it('the story is what the samples drew', () => {
    expect([CC.alias, HOUSEHOLD.accountId, INVOICE.live?.phase, MIN]).toEqual(['claude-client', CO.id, 'limited', 60_000]);
  });
});
