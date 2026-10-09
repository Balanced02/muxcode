// The inbox model (DESIGN §6.8 Inbox), shared by Mission Control and the phone's Inbox deck: classification, the real "waiting" ages,
// urgency order, row text, auto-advance and selection reconciliation. Pure: `now` is always passed in.
import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '@shared/models';
import {
  ERROR_FRESH_MS, KIND_LABEL, NEEDS_TIER, PROGRESS_MAX_SEGMENTS, advanceTarget, afterDecision, buildInbox, cardIdentity, classify, formatWaited,
  itemAriaLabel, justCleared, limitKey, navigationOrder, progressSegments, reconcileSelection, replyMode, rowLine, rowTime, sectionPosition,
  sinceOf, upNext, waitingLabel, type InboxInput,
} from '@shared/inbox/model';
import { LIMIT_OVERDUE_MS, LIMIT_SOON_MS } from '@shared/agents/backgroundLimit';
import type { SessionBackgroundLimit } from '@shared/models';
import { ACCOUNTS, MIN, NOW, USAGE, limitedUsage, live, question, request, sampleSummaries, summary } from './builders';

const input = (summaries: SessionSummary[], o: Partial<InboxInput> = {}): InboxInput => ({
  summaries, liveOverrides: {}, usage: USAGE, accounts: ACCOUNTS, dismissedErrors: new Set(), now: NOW, ...o,
});
const ctx = { usage: USAGE, accounts: ACCOUNTS, dismissedErrors: new Set<string>(), now: NOW };
const ids = (items: { conversationId: string }[]) => items.map((i) => i.conversationId);

describe('classify', () => {
  it('a pending request needs the owner: Bash → permission, ExitPlanMode → plan, a parseable question → question, garbage → permission', () => {
    const at = (r: ReturnType<typeof request>) => classify(summary('s', 'p', 'awaiting'), live('s', { phase: 'requires_action', pendingPermissions: [r] }), ctx);
    expect(at(request('a'))).toMatchObject({ section: 'needs', kind: 'permission', waiting: 1 });
    expect(at(request('b', { toolName: 'ExitPlanMode', input: {} })).kind).toBe('plan');
    expect(at(question('c')).kind).toBe('question');
    expect(at(request('d', { toolName: 'AskUserQuestion', input: { questions: 'nope' } })).kind).toBe('permission');
  });

  it('limits: live limited → limit; with a scheduled resume → idle/scheduled; main\'s resting limit (awaiting, no live) → limit', () => {
    const limited = live('s', { phase: 'limited', accountId: 'acc-claude-work', limit: limitedUsage('acc-claude-work').block });
    expect(classify(summary('s', 'p', 'awaiting', { accountId: 'acc-claude-work' }), limited, ctx)).toMatchObject({ section: 'needs', kind: 'limit', resetsAt: NOW + 48 * MIN });
    expect(classify(summary('s', 'p', 'awaiting'), { ...limited, scheduledResumeAt: NOW + 48 * MIN }, ctx)).toMatchObject({ section: 'idle', kind: 'scheduled', resetsAt: NOW + 48 * MIN });
    const resting = classify(summary('s', 'p', 'awaiting', { accountId: 'acc-claude-work' }), undefined, ctx);
    expect(resting).toMatchObject({ section: 'needs', kind: 'limit', resetsAt: NOW + 48 * MIN });
    expect(resting.block?.kind).toBe('five_hour');
  });

  it('errors: phase error or a fresh error activity → needs; stale or dismissed → idle (the text is kept); a newer error comes back', () => {
    const fresh = summary('s', 'p', 'idle', { activity: { kind: 'error', text: 'Claude Code exited (code 1)\nmore', at: NOW - 25 * MIN } });
    const item = classify(fresh, undefined, ctx);
    expect(item).toMatchObject({ section: 'needs', kind: 'error', errorText: 'Claude Code exited (code 1)' });
    expect(classify(summary('s', 'p', 'idle'), live('s', { phase: 'error', lastError: 'boom' }), ctx)).toMatchObject({ section: 'needs', kind: 'error', errorText: 'boom' });
    const stale = summary('s', 'p', 'idle', { activity: { kind: 'error', text: 'old', at: NOW - ERROR_FRESH_MS - 1 } });
    expect(classify(stale, undefined, ctx)).toMatchObject({ section: 'idle', kind: 'idle', errorText: 'old' });
    const dismissed = classify(fresh, undefined, { ...ctx, dismissedErrors: new Set([item.errorKey!]) });
    expect(dismissed).toMatchObject({ section: 'idle', kind: 'idle' });
    const newer = summary('s', 'p', 'idle', { activity: { kind: 'error', text: 'Claude Code exited (code 1)', at: NOW - 1 * MIN } });
    expect(classify(newer, undefined, { ...ctx, dismissedErrors: new Set([item.errorKey!]) }).section).toBe('needs');
    // An error while the session runs again is not a decision.
    expect(classify(summary('s', 'p', 'running', { activity: { kind: 'error', text: 'x', at: NOW } }), live('s', { phase: 'running' }), ctx).kind).toBe('running');
  });

  it('requires_action with nothing pending → running; running / review / idle', () => {
    expect(classify(summary('s', 'p', 'awaiting'), live('s', { phase: 'requires_action' }), ctx).kind).toBe('running');
    expect(classify(summary('s', 'p', 'running'), live('s', { phase: 'starting' }), ctx).kind).toBe('running');
    expect(classify(summary('s', 'p', 'running', { backgroundTasks: { running: 2, total: 2 } }), live('s', { phase: 'idle' }), ctx).kind).toBe('running');
    expect(classify(summary('s', 'p', 'review'), live('s'), ctx)).toMatchObject({ section: 'review', kind: 'review' });
    expect(classify(summary('s', 'p', 'idle'), undefined, ctx)).toMatchObject({ section: 'idle', kind: 'idle' });
  });

  it('the fresher live state decides Running: a summary still saying running does not hold a finished turn there (L2)', () => {
    // The debounced summary was taken mid-turn; this window's live state already says the turn ended.
    const stale = summary('s', 'p', 'running', { live: { phase: 'running' }, activity: { kind: 'tool', text: 'bash npm test', at: NOW - MIN } });
    expect(classify(stale, live('s', { phase: 'idle' }), ctx)).toMatchObject({ section: 'idle', kind: 'idle' });
    // A turn that ended in an error is a decision at once, not a Running row until the summary catches up.
    const failed = summary('s', 'p', 'running', { live: { phase: 'running' }, activity: { kind: 'error', text: 'Claude Code exited (code 1)', at: NOW - MIN } });
    expect(classify(failed, live('s', { phase: 'idle' }), ctx)).toMatchObject({ section: 'needs', kind: 'error' });
    // Background agents still keep it running: the summary's count first, else the live state's.
    expect(classify(summary('s', 'p', 'running', { backgroundTasks: { running: 1, total: 1 } }), live('s', { phase: 'idle' }), ctx).kind).toBe('running');
    expect(classify(summary('s', 'p', 'running'), live('s', { phase: 'idle', backgroundTasks: { running: 2, total: 2 } }), ctx).kind).toBe('running');
    // ...and main's fresher count of none wins over a live state's older count.
    expect(classify(summary('s', 'p', 'idle', { backgroundTasks: { running: 0, total: 2 } }), live('s', { phase: 'idle', backgroundTasks: { running: 2, total: 2 } }), ctx).kind).toBe('idle');
    // With no live state at all, the summary's status is all there is.
    expect(classify(summary('s', 'p', 'running'), undefined, ctx).kind).toBe('running');
  });
});

describe('buildInbox', () => {
  it('the sample: needs [berth, pontoon, tide, invoice, schedule], review, running, idle; counts sessions, not requests', () => {
    const model = buildInbox(input(sampleSummaries()));
    expect(model.sections.map((s) => s.id)).toEqual(['needs', 'review', 'running', 'idle']);
    expect(model.sections.map((s) => ids(s.items))).toEqual([
      ['berth', 'pontoon', 'tide', 'invoice', 'schedule'], ['onboarding'], ['rate', 'dues'], ['docs'],
    ]);
    expect(model.needsCount).toBe(5);
    expect(ids(model.flat)).toHaveLength(9);
    const three = summary('three', 'p', 'awaiting', { live: { phase: 'requires_action', pendingPermissions: [request('x'), request('y'), request('z')] } });
    const m = buildInbox(input([three]));
    expect(m.needsCount).toBe(1);
    expect(m.flat[0]!.waiting).toBe(3);
  });

  it('the session store\'s live state beats a stale summary: an answered request leaves needs at once', () => {
    const [berth] = sampleSummaries();
    const before = buildInbox(input([berth!]));
    expect(before.needsCount).toBe(1);
    const after = buildInbox(input([berth!], { liveOverrides: { berth: live('berth', { phase: 'running', accountId: 'acc-claude-work' }) } }));
    expect(after.needsCount).toBe(0);
    expect(after.flat[0]!.kind).toBe('running');
  });

  it('a turn this window saw end leaves Running at once, whatever the debounced summary still says (L2)', () => {
    const running = summary('run', 'p', 'running', { live: { phase: 'running' }, activity: { kind: 'tool', text: 'bash npm test', at: NOW - MIN } });
    expect(buildInbox(input([running])).flat[0]!.section).toBe('running');
    const ended = buildInbox(input([running], { liveOverrides: { run: live('run', { phase: 'idle' }) } }));
    expect(ids(ended.sections[2]!.items)).toEqual([]);
    expect(ended.flat[0]).toMatchObject({ section: 'idle', kind: 'idle' });
  });

  it('a request this window answered before it held the session\'s live state is dropped from the summary; the next one still shows', () => {
    const two = summary('two', 'p', 'awaiting', { live: { phase: 'requires_action', pendingPermissions: [request('x'), request('y')] } });
    const m = buildInbox(input([two], { answered: { two: ['req-x'] } }));
    expect(m.needsCount).toBe(1);
    expect(m.flat[0]!.request?.requestId).toBe('req-y');
    expect(m.flat[0]!.waiting).toBe(1);
    const done = buildInbox(input([two], { answered: { two: ['req-x', 'req-y'] } }));
    expect(done.needsCount).toBe(0);
    expect(done.flat[0]!.section).toBe('running');
    // A live state from the session store already hides what was answered: `answered` never applies on top of it.
    const own = buildInbox(input([two], { answered: { two: ['req-x'] }, liveOverrides: { two: live('two', { phase: 'requires_action', pendingPermissions: [request('x')] }) } }));
    expect(own.flat[0]!.request?.requestId).toBe('req-x');
  });

  it('sorts needs blocking first, then oldest first; an unknown age after the known ones; ties by last update then id', () => {
    const s = (id: string, createdAt: number | undefined, updatedAt = NOW) => summary(id, 'p', 'awaiting', {
      updatedAt, live: { phase: 'requires_action', pendingPermissions: [request(id, createdAt === undefined ? {} : { createdAt })] },
    });
    const err = summary('err', 'p', 'idle', { activity: { kind: 'error', text: 'x', at: NOW - 90 * MIN } });
    const lim = summary('lim', 'p', 'awaiting', { accountId: 'acc-claude-work', live: { phase: 'limited', accountId: 'acc-claude-work' } });
    const model = buildInbox(input([err, lim, s('new', NOW - MIN), s('unknown', undefined, NOW - 99 * MIN), s('old', NOW - 9 * MIN), s('tie-b', NOW - 5 * MIN, NOW - 2 * MIN), s('tie-a', NOW - 5 * MIN, NOW - 2 * MIN)]));
    expect(ids(model.sections[0]!.items)).toEqual(['old', 'tie-a', 'tie-b', 'new', 'unknown', 'lim', 'err']);
  });

  it('review newest first; running by the longest-running step; idle newest first', () => {
    const model = buildInbox(input([
      summary('r1', 'p', 'review', { updatedAt: NOW - 30 * MIN, live: {} }),
      summary('r2', 'p', 'review', { updatedAt: NOW - 5 * MIN, live: {} }),
      summary('run1', 'p', 'running', { live: { phase: 'running' }, activity: { kind: 'tool', text: 'a', at: NOW - MIN } }),
      summary('run2', 'p', 'running', { live: { phase: 'running' }, activity: { kind: 'tool', text: 'b', at: NOW - 9 * MIN } }),
      summary('i1', 'p', 'idle', { updatedAt: NOW - 90 * MIN }),
      summary('i2', 'p', 'idle', { updatedAt: NOW - 10 * MIN }),
    ]));
    expect(model.sections.slice(1).map((s) => ids(s.items))).toEqual([['r2', 'r1'], ['run2', 'run1'], ['i2', 'i1']]);
  });

  it('navigation order shows eight idle rows (plus the selected one) unless all are shown', () => {
    const idle = Array.from({ length: 11 }, (_, i) => summary(`idle-${i}`, 'p', 'idle', { updatedAt: NOW - i * MIN }));
    const model = buildInbox(input(idle));
    expect(navigationOrder(model, { showAllIdle: false })).toHaveLength(8);
    expect(navigationOrder(model, { showAllIdle: false, selectedId: 'idle-10' })).toHaveLength(9);
    expect(navigationOrder(model, { showAllIdle: true })).toHaveLength(11);
  });
});

describe('since and waiting', () => {
  it('createdAt wins; the question activity is the fallback; limits use the block observation; errors their time; else unknown', () => {
    const model = buildInbox(input(sampleSummaries()));
    const since = (id: string) => model.byId.get(id)!.since;
    expect([since('berth'), since('pontoon'), since('tide'), since('invoice'), since('schedule')]).toEqual([
      NOW - 6 * MIN, NOW - 3 * MIN, NOW - MIN, NOW - 12 * MIN, NOW - 25 * MIN,
    ]);
    expect(since('rate')).toBeUndefined();
    const fallback = summary('f', 'p', 'awaiting', { live: { phase: 'requires_action', pendingPermissions: [request('f')] }, activity: { kind: 'question', text: 'Bash', at: NOW - 4 * MIN } });
    expect(buildInbox(input([fallback])).flat[0]!.since).toBe(NOW - 4 * MIN);
    const unknown = summary('u', 'p', 'awaiting', { live: { phase: 'requires_action', pendingPermissions: [request('u')] } });
    const item = buildInbox(input([unknown])).flat[0]!;
    expect(item.since).toBeUndefined();
    expect(waitingLabel(item.since, NOW)).toBeUndefined();
    expect(rowTime(item, NOW)).toBe('');
    // A resting limit (no live) takes the account's block observation.
    const resting = buildInbox(input([summary('r', 'p', 'awaiting', { accountId: 'acc-claude-work' })])).flat[0]!;
    expect(sinceOf(resting, USAGE)).toBe(NOW - 12 * MIN);
  });

  it('formats waits at the boundaries', () => {
    const w = (ms: number) => formatWaited(NOW - ms, NOW);
    expect([w(4_000), w(59_000), w(60_000), w(59 * MIN), w(60 * MIN), w(23 * 60 * MIN), w(24 * 60 * MIN)]).toEqual(['now', '59s', '1m', '59m', '1h', '23h', '1d']);
    expect(waitingLabel(NOW - 2_000, NOW)).toBe('waiting just now');
    expect(waitingLabel(NOW - 6 * MIN, NOW)).toBe('waiting 6m');
  });
});

describe('rowLine', () => {
  const model = buildInbox(input(sampleSummaries()));
  const line = (id: string, bestAlias?: string) => {
    const item = model.byId.get(id)!;
    return rowLine(item, { now: NOW, cwd: item.summary.conversation.cwd, bestAlias, alias: 'claude-work' });
  };

  it('says what each kind asks, from real fields', () => {
    expect(line('berth')).toMatchObject({ verb: 'Bash', text: 'npm run migrate', mono: true, tone: 'warning' });
    expect(line('pontoon')).toMatchObject({ verb: 'Edit', text: 'src/forms/pontoon.tsx', stats: { add: 12, del: 3 } });
    expect(line('tide')).toMatchObject({ verb: 'Question', text: 'Which CSV format should the importer accept?', mono: false, tone: 'primary' });
    expect(line('invoice', 'claude').text).toMatch(/^Session limit · continue on claude, or resume at /);
    expect(line('invoice').text).toMatch(/^Session limit · resume at /);
    expect(line('schedule')).toMatchObject({ verb: 'Error', text: 'Claude Code exited (code 1)', mono: true });
    expect(line('onboarding')).toMatchObject({ verb: 'Finished', text: '6 files', stats: { add: 84, del: 31 }, tail: '· uncommitted' });
    expect(line('rate')).toMatchObject({ text: 'workflow Verify · 4 agents', tone: 'success' });
    expect(line('rate').verb).toBeUndefined();
    expect(line('docs').text).toMatch(/^Idle · last turn finished \d{1,2}:\d{2} [AP]M$/);
  });

  it('questions with more than one question say how many more; a limit without a known reset says only its name', () => {
    const two = question('two', {
      input: { questions: [{ question: 'First?', options: [{ label: 'a' }], multiSelect: false }, { question: 'Second?', options: [{ label: 'b' }], multiSelect: false }] },
    });
    const m = buildInbox(input([summary('q', 'p', 'awaiting', { live: { phase: 'requires_action', pendingPermissions: [two] } })]));
    expect(rowLine(m.flat[0]!, { now: NOW }).text).toBe('First? +1 more');
    const noReset = buildInbox(input([summary('l', 'p', 'awaiting', { accountId: 'acc-x', live: { phase: 'limited', accountId: 'acc-x' } })], { usage: {} }));
    expect(rowLine(noReset.flat[0]!, { now: NOW }).text).toBe('Usage limit');
    const scheduled = buildInbox(input([summary('s', 'p', 'awaiting', { live: { phase: 'limited', scheduledResumeAt: NOW + 30 * MIN } })]));
    expect(rowLine(scheduled.flat[0]!, { now: NOW, alias: 'claude' }).text).toMatch(/^Resumes at .+ on claude$/);
    const staleError = buildInbox(input([summary('e', 'p', 'idle', { activity: { kind: 'error', text: 'old failure', at: NOW - ERROR_FRESH_MS - MIN } })]));
    expect(rowLine(staleError.flat[0]!, { now: NOW }).text).toBe('Last turn failed · old failure');
  });

  it('labels a row for screen readers', () => {
    const item = model.byId.get('berth')!;
    expect(itemAriaLabel(item, { projectName: 'Harbor', accountAlias: 'claude-work', now: NOW, cwd: item.summary.conversation.cwd }))
      .toBe('Berth allocator overhaul, Harbor. Permission: Bash npm run migrate. waiting 6m. claude-work');
    const docs = model.byId.get('docs')!;
    expect(itemAriaLabel(docs, { projectName: 'Tempo', now: NOW })).toMatch(/^Docs cleanup, Tempo\. Idle: Idle · last turn finished .+\. no account$/);
  });
});

describe('advance and reconciliation', () => {
  const model = buildInbox(input(sampleSummaries()));

  it('advanceTarget: the next needs item (wrapping), then review; from review the first needs item', () => {
    expect(advanceTarget(model, 'berth')).toBe('pontoon');
    expect(advanceTarget(model, 'schedule')).toBe('berth');
    expect(advanceTarget(model, 'onboarding')).toBe('berth');
    expect(advanceTarget(model, 'docs')).toBe('berth');
    const only = buildInbox(input([sampleSummaries()[0]!, sampleSummaries()[6]!]));
    expect(advanceTarget(only, 'berth')).toBe('onboarding');
    expect(advanceTarget(buildInbox(input([sampleSummaries()[0]!])), 'berth')).toBeUndefined();
    const reviews = buildInbox(input([summary('r1', 'p', 'review', { live: {} }), summary('r2', 'p', 'review', { updatedAt: NOW - 90 * MIN, live: {} })]));
    expect(advanceTarget(reviews, 'r1')).toBe('r2');
  });

  it('afterDecision: stay when the same session asked again; else the target while actionable; else the first needs; else none', () => {
    const [berth] = sampleSummaries();
    const askedAgain = buildInbox(input([{ ...berth!, live: live('berth', { phase: 'requires_action', pendingPermissions: [request('again')] }) }, ...sampleSummaries().slice(1)]));
    expect(afterDecision(askedAgain, { decidedId: 'berth', decidedRequestId: 'req-migrate', target: 'pontoon' })).toBe('berth');
    const answered = buildInbox(input(sampleSummaries(), { liveOverrides: { berth: live('berth', { phase: 'running' }) } }));
    expect(afterDecision(answered, { decidedId: 'berth', decidedRequestId: 'req-migrate', target: 'pontoon' })).toBe('pontoon');
    const targetGone = buildInbox(input(sampleSummaries(), { liveOverrides: { berth: live('berth', { phase: 'running' }), pontoon: live('pontoon', { phase: 'running' }) } }));
    expect(afterDecision(targetGone, { decidedId: 'berth', decidedRequestId: 'req-migrate', target: 'pontoon' })).toBe('tide');
    const empty = buildInbox(input([summary('berth', 'p', 'running', { live: { phase: 'running' } })]));
    expect(afterDecision(empty, { decidedId: 'berth', decidedRequestId: 'req-migrate', target: 'pontoon' })).toBeUndefined();
  });

  it('reconcileSelection keeps a session that moved (lostNeeds) and takes the neighbour of one that is gone', () => {
    const moved = buildInbox(input(sampleSummaries(), { liveOverrides: { berth: live('berth', { phase: 'running' }) } }));
    expect(reconcileSelection(model, moved, 'berth')).toEqual({ id: 'berth', lostNeeds: true });
    const archived = buildInbox(input(sampleSummaries().filter((s) => s.conversation.id !== 'tide')));
    expect(reconcileSelection(model, archived, 'tide')).toEqual({ id: 'invoice', lostNeeds: true });
    expect(reconcileSelection(model, model, 'rate')).toEqual({ id: 'rate', lostNeeds: false });
    expect(reconcileSelection(model, model, undefined)).toEqual({ id: undefined, lostNeeds: false });
  });

  it('positions, up next, progress segments and reply modes', () => {
    expect(sectionPosition(model, 'berth')).toEqual({ index: 1, of: 5 });
    expect(sectionPosition(model, 'dues')).toEqual({ index: 2, of: 2 });
    expect(upNext(model, 'berth')).toEqual({ id: 'pontoon', viaJ: true });
    expect(upNext(model, 'schedule')).toEqual({ id: 'berth', viaJ: false });
    const discrete = progressSegments(11, 5, 2);
    expect(discrete.segments!.map((s) => s.kind)).toEqual([...Array(9).fill('done'), 'just', 'just', ...Array(5).fill('open')]);
    const proportional = progressSegments(PROGRESS_MAX_SEGMENTS, 6, 3);
    expect(proportional.proportional).toEqual({ donePct: (21 / 30) * 100, justPct: (3 / 30) * 100 });
    expect(['permission', 'plan', 'question', 'limit', 'error', 'review', 'running'].map((k) => replyMode(k as never)))
      .toEqual(['denyNote', 'planFeedback', 'other', 'none', 'composer', 'composer', 'composer']);
  });

  it('justCleared tags a row for a minute', () => {
    const entries = [{ id: '1', at: NOW - 30_000, conversationId: 'berth', title: 'B', verb: 'Allowed' as const }];
    expect(justCleared(entries, 'berth', NOW)).toBe('allowed');
    expect(justCleared(entries, 'berth', NOW + 60_000)).toBeUndefined();
    expect(justCleared(entries, 'pontoon', NOW)).toBeUndefined();
  });
});

// ---- a background command's time limit (the phone's deck only: timeLimitCards; ARCHITECTURE §9.72 keeps the Mac's at B + C) ---------

describe('time limits', () => {
  const name = { title: 'The dev server', phrase: 'the dev server', mono: false };
  const soon: SessionBackgroundLimit = {
    state: 'soon', taskId: 'bdevsrv01', name, command: 'npm run dev', stopAt: NOW + 4 * MIN, startAt: NOW - 26 * MIN, timeoutMs: 30 * MIN,
    fromCall: false, moved: false, at: NOW + 4 * MIN - LIMIT_SOON_MS,
  };
  const stopped: SessionBackgroundLimit = { state: 'stopped', taskId: 'bdevsrv01', name, command: 'npm run dev', at: NOW - 2 * MIN };
  // The dev server is the session's only running work: the summary counts it, so without the card the session would be Running.
  const devSession = (limit: SessionBackgroundLimit | undefined, o: Parameters<typeof summary>[3] = {}) => {
    // After the stop nothing runs any more: main's status is idle, and its count says none run.
    const stoppedOnly = limit?.state === 'stopped';
    const s = summary('dev', 'harbor', stoppedOnly ? 'idle' : 'running', { backgroundTasks: { running: stoppedOnly ? 0 : 1, total: 1 }, live: { phase: 'idle' }, ...o });
    return limit ? { ...s, backgroundLimit: limit } : s;
  };
  const phone = { ...ctx, timeLimitCards: true };

  it("is the phone's card only: with the switch off (Mission Control) the session stays where it was", () => {
    expect(classify(devSession(soon), live('dev', { phase: 'idle' }), ctx)).toMatchObject({ section: 'running', kind: 'running' });
    expect(classify(devSession(stopped, { live: null }), undefined, { ...ctx, timeLimitCards: false })).toMatchObject({ kind: 'idle' });
    const mac = buildInbox(input([devSession(soon), devSession(stopped, { title: 'stopped' })].map((x, i) => ({ ...x, conversation: { ...x.conversation, id: `dev-${i}` } }))));
    expect(mac.flat.some((i) => i.kind === 'timeLimit')).toBe(false);
    expect(mac.needsCount).toBe(0);
  });

  it('with the switch on it needs the owner, tested before Running — or the heads-up would never come', () => {
    const item = classify(devSession(soon), live('dev', { phase: 'idle' }), phone);
    expect(item).toMatchObject({ section: 'needs', kind: 'timeLimit', timeLimit: soon });
    expect(KIND_LABEL.timeLimit).toBe('Time limit');
    expect(classify(devSession(stopped), live('dev', { phase: 'idle' }), phone)).toMatchObject({ section: 'needs', kind: 'timeLimit' });
    // After the stop it outranks the session's own "Ready to review".
    expect(classify(devSession(stopped, { live: null }), undefined, phone).kind).toBe('timeLimit');
    const review = { ...summary('dev', 'harbor', 'review', { changes: { files: 2, additions: 3, deletions: 1 } }), backgroundLimit: stopped };
    expect(classify(review, undefined, phone).kind).toBe('timeLimit');
  });

  it('comes after a request, a usage limit and a fresh error of the same session; a dismissed error no longer hides it', () => {
    expect(classify(devSession(soon), live('dev', { phase: 'requires_action', pendingPermissions: [request('a')] }), phone).kind).toBe('permission');
    expect(classify(devSession(soon), live('dev', { phase: 'limited', limit: limitedUsage('acc-claude').block }), phone).kind).toBe('limit');
    const failed = devSession(stopped, { activity: { kind: 'error', text: 'Claude Code exited (code 1)', at: NOW - MIN }, backgroundTasks: { running: 0, total: 1 }, live: null });
    const error = classify(failed, undefined, phone);
    expect(error.kind).toBe('error');
    expect(classify(failed, undefined, { ...phone, dismissedErrors: new Set([error.errorKey!]) }).kind).toBe('timeLimit');
    expect(NEEDS_TIER.timeLimit).toBeGreaterThan(NEEDS_TIER.error!);
    const model = buildInbox(input([
      summary('err', 'p', 'idle', { activity: { kind: 'error', text: 'boom', at: NOW - 1 * MIN } }),
      { ...devSession(stopped, { live: null }), backgroundLimit: { ...stopped, at: NOW - 90 * MIN } },
    ], { timeLimitCards: true }));
    expect(model.sections[0]!.items.map((i) => i.kind)).toEqual(['error', 'timeLimit']);
  });

  it('waits since its soon edge or its stop; the row says what stopped; a soon command steps aside past its overdue window', () => {
    const soonItem = buildInbox(input([devSession(soon)], { timeLimitCards: true })).flat[0]!;
    expect(soonItem.since).toBe(soon.at);
    expect(sinceOf(classify(devSession(stopped), undefined, phone))).toBe(NOW - 2 * MIN);
    expect(rowLine(soonItem, { now: NOW })).toEqual({ verb: 'Time limit', tone: 'warning', text: 'The dev server stops in about 4 min', mono: false });
    expect(rowLine(classify(devSession(stopped), undefined, phone), { now: NOW }).text).toBe('The dev server stopped');
    expect(itemAriaLabel(soonItem, { projectName: 'Harbor', accountAlias: 'claude', now: NOW })).toBe('dev, Harbor. Time limit: The dev server stops in about 4 min. waiting 1m. claude');
    const late = { ...phone, now: NOW + 4 * MIN + LIMIT_OVERDUE_MS };
    expect(classify(devSession(soon), live('dev', { phase: 'idle' }), late).kind).toBe('running');
    expect(classify(devSession(stopped), live('dev', { phase: 'idle' }), { ...late, now: NOW + 600 * MIN }).kind).toBe('timeLimit');
  });

  it('a time limit put away on this client leaves; several leave only once every one of them is put away', () => {
    expect(classify(devSession(stopped), undefined, { ...phone, dismissedLimits: new Set([limitKey('dev', 'bdevsrv01')]) }).kind).not.toBe('timeLimit');
    expect(classify(devSession(stopped), undefined, { ...phone, dismissedLimits: new Set([limitKey('other', 'bdevsrv01')]) }).kind).toBe('timeLimit');
    const several: SessionBackgroundLimit = { ...stopped, state: 'several', taskIds: ['bdevsrv01', 'bpreview1'], stoppedCount: 2 };
    expect(classify(devSession(several), undefined, { ...phone, dismissedLimits: new Set([limitKey('dev', 'bdevsrv01')]) }).kind).toBe('timeLimit');
    expect(classify(devSession(several), undefined, { ...phone, dismissedLimits: new Set([limitKey('dev', 'bdevsrv01'), limitKey('dev', 'bpreview1')]) }).kind).not.toBe('timeLimit');
  });

  it('a heads-up and its stop are two cards in one slot; a summary field this build cannot read is no card', () => {
    const a = cardIdentity(classify(devSession(soon), undefined, phone));
    const b = cardIdentity(classify(devSession(stopped), undefined, phone));
    expect(a).toBe('dev:timeLimit:bdevsrv01:soon');
    expect(b).toBe('dev:timeLimit:bdevsrv01:stopped');
    const odd = { ...devSession(undefined), backgroundLimit: { state: 'boiling', taskId: 'x' } as unknown as SessionBackgroundLimit };
    expect(classify(odd, live('dev', { phase: 'idle' }), phone).kind).toBe('running');
    expect(replyMode('timeLimit')).toBe('composer');
  });
});
