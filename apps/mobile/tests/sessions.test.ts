// The Sessions screen's two pure halves: what a session is doing, in words, and how the list is grouped.

import { beforeEach, describe, expect, it } from 'vitest';

import type { SessionSummary } from '@shared/models';

import { AWAITING, awaitingGroup, awaitsYou, groupSessions, sessionListRows, sessionsLine } from '@mobile/session/groups';
import { accountOf, changesLine, limitLine, movedAt, movedAgo, permissionLine, sessionStatus } from '@mobile/session/status';

import { CLAUDE, CLAUDE_WORK, HARBOR, TEMPO, conversation, live, resetIds, summary } from './fixtures';

beforeEach(resetIds);

const ACCOUNTS = [CLAUDE, CLAUDE_WORK];
const NOW = 2_000_000;

describe('sessionStatus', () => {
  it('says "Needs you" for a pending permission, and names what is waiting', () => {
    const s = summary({
      conversation: conversation('c1', 'Carer home layout pass'),
      status: 'awaiting',
      live: live('c1', {
        phase: 'requires_action',
        pendingPermissions: [{ requestId: 'r1', toolName: 'Bash', displayName: 'Bash', input: {}, toolUseId: 'tu1', title: 'npm test -- CarerHome' }],
      }),
    });
    expect(sessionStatus(s, { accounts: ACCOUNTS, now: NOW })).toEqual({
      tone: 'needs-you',
      label: 'Needs you',
      detail: 'Bash · npm test -- CarerHome',
    });
  });

  it('says "Needs you" for a question with no permission card of its own', () => {
    const s = summary({ conversation: conversation('c1', 'x'), status: 'awaiting', live: live('c1', { phase: 'requires_action' }) });
    expect(sessionStatus(s).label).toBe('Needs you');
    expect(sessionStatus(s).detail).toBe('Claude is waiting for an answer');
    // A Grok session's wait names Grok, as the Mac's Inbox does (DESIGN §6.22).
    const g = summary({ conversation: conversation('c2', 'x'), status: 'awaiting', live: live('c2', { phase: 'requires_action', provider: 'grok' }) });
    expect(sessionStatus(g).detail).toBe('Grok is waiting for an answer');
  });

  it('says which account is limited and when it comes back', () => {
    const s = summary({
      conversation: conversation('c1', 'x'),
      status: 'awaiting',
      accountId: CLAUDE_WORK.id,
      live: live('c1', {
        phase: 'limited',
        limit: { accountId: CLAUDE_WORK.id, kind: 'five_hour', scope: 'account', resetsAt: NOW + 3_600_000, observedAt: NOW },
      }),
    });
    const status = sessionStatus(s, { accounts: ACCOUNTS, now: NOW });
    expect(status.tone).toBe('limited');
    expect(status.label).toBe('Limited');
    expect(status.detail).toMatch(/^claude-work · resets /);
  });

  it('prefers a permission over a limit: it is the one the owner can act on now', () => {
    const s = summary({
      conversation: conversation('c1', 'x'),
      status: 'awaiting',
      live: live('c1', {
        phase: 'limited',
        limit: { accountId: CLAUDE_WORK.id, kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: NOW },
        pendingPermissions: [{ requestId: 'r1', toolName: 'Write', input: {}, toolUseId: 'tu1' }],
      }),
    });
    expect(sessionStatus(s, { accounts: ACCOUNTS, now: NOW }).tone).toBe('needs-you');
  });

  it('reports a stopped session, and a running one by what it is doing', () => {
    const stopped = summary({ conversation: conversation('c1', 'x'), status: 'idle', live: live('c1', { phase: 'error', lastError: 'spawn failed\nat line 2' }) });
    expect(sessionStatus(stopped)).toEqual({ tone: 'error', label: 'Stopped', detail: 'spawn failed at line 2' });

    const running = summary({
      conversation: conversation('c1', 'x'),
      status: 'running',
      activity: { kind: 'tool', text: 'bash npm test', at: NOW - 8_000 },
      live: live('c1', { phase: 'running' }),
    });
    expect(sessionStatus(running)).toEqual({ tone: 'running', label: 'Running', detail: 'bash npm test' });
  });

  it('prefers the background count on a running session, because that is why it is still running', () => {
    const s = summary({
      conversation: conversation('c1', 'x'),
      status: 'running',
      backgroundTasks: { running: 3, total: 5 },
      activity: { kind: 'finished', text: 'finished', at: NOW },
      live: live('c1', { phase: 'idle' }),
    });
    expect(sessionStatus(s).detail).toBe('3 agents running');
  });

  it('reads "Ready to review" with the change counts, and falls through to idle', () => {
    const review = summary({ conversation: conversation('c1', 'x'), status: 'review', changes: { files: 9, additions: 126, deletions: 14 } });
    expect(sessionStatus(review)).toEqual({ tone: 'review', label: 'Ready to review', detail: '9 files · +126 −14' });
    expect(sessionStatus(summary({ conversation: conversation('c1', 'x') }))).toEqual({ tone: 'idle', label: 'Idle', detail: undefined });
  });
});

describe('the small formatters', () => {
  it('names a permission by its display name and its title, without repeating itself', () => {
    expect(permissionLine({ requestId: 'r', toolName: 'Bash', displayName: 'Bash', input: {}, toolUseId: 't', title: 'rm -rf build' })).toBe('Bash · rm -rf build');
    expect(permissionLine({ requestId: 'r', toolName: 'Bash', displayName: 'Bash', input: {}, toolUseId: 't', title: 'Bash' })).toBe('Bash');
    expect(permissionLine({ requestId: 'r', toolName: 'Write', input: {}, toolUseId: 't' })).toBe('Write');
  });

  it('falls back sensibly when the phone has no account record yet', () => {
    const s = summary({ conversation: conversation('c1', 'x'), live: live('c1', { limit: { accountId: 'acc-work', kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: 0 } }) });
    expect(limitLine(s, { accounts: [], now: NOW })).toBe('Waiting for the limit to reset');
    expect(accountOf(s, ACCOUNTS)).toBe(CLAUDE_WORK);
  });

  it('omits a change line when there is nothing uncommitted', () => {
    expect(changesLine(summary({ conversation: conversation('c1', 'x') }))).toBeUndefined();
    expect(changesLine(summary({ conversation: conversation('c1', 'x'), changes: { files: 1, additions: 0, deletions: 0 } }))).toBe('1 file');
  });

  it('measures a running session from its current step, and everything else from its last update', () => {
    const running = summary({
      conversation: conversation('c1', 'x', HARBOR.id, NOW - 7_200_000),
      status: 'running',
      activity: { kind: 'tool', text: 'bash', at: NOW - 12_000 },
    });
    expect(movedAt(running)).toBe(NOW - 12_000);
    expect(movedAgo(running, NOW)).toBe('12s');

    const idle = summary({ conversation: conversation('c2', 'y', HARBOR.id, NOW - 7_200_000) });
    expect(movedAgo(idle, NOW)).toBe('2h');
  });
});

describe('groupSessions', () => {
  const harbourOld = summary({ conversation: conversation('c1', 'Routine editor work', HARBOR.id, 1_000) });
  const harbourNew = summary({ conversation: conversation('c2', 'Carer home layout pass', HARBOR.id, 9_000) });
  const tempo = summary({ conversation: conversation('c3', 'PR review', TEMPO.id, 5_000) });
  const orphan = summary({ conversation: conversation('c4', 'Imported session', 'p-gone', 8_000) });

  it('groups by project, newest session first inside a group and newest group first outside', () => {
    const groups = groupSessions([harbourOld, tempo, harbourNew], [TEMPO, HARBOR]);
    expect(groups.map((g) => g.name)).toEqual(['Harbor', 'Tempo']);
    expect(groups[0]!.sessions.map((s) => s.conversation.id)).toEqual(['c2', 'c1']);
  });

  it('drops a project with no sessions: the phone cannot start one there', () => {
    expect(groupSessions([tempo], [HARBOR, TEMPO]).map((g) => g.name)).toEqual(['Tempo']);
  });

  it('puts a session whose project it does not know in a trailing group, however recent', () => {
    const groups = groupSessions([tempo, orphan], [TEMPO]);
    expect(groups.map((g) => g.name)).toEqual(['Tempo', 'Other']);
    expect(groups[1]!.path).toBeUndefined();
  });

  it('flattens to rows a list can recycle, closing each group on its last session', () => {
    const rows = sessionListRows(groupSessions([harbourOld, harbourNew, tempo], [HARBOR, TEMPO]));
    expect(rows.map((r) => r.kind)).toEqual(['group', 'session', 'session', 'group', 'session']);
    const sessions = rows.filter((r) => r.kind === 'session') as { first: boolean; last: boolean }[];
    expect(sessions.map((r) => r.first)).toEqual([true, false, true]);
    expect(sessions.map((r) => r.last)).toEqual([false, true, true]);
    // Keys are the conversation ids, so a row keeps its cell across a refresh.
    expect(rows[1]!.key).toBe('c2');
  });

  it('counts the line under the title', () => {
    const list: SessionSummary[] = [harbourOld, harbourNew, tempo];
    expect(sessionsLine(list, groupSessions(list, [HARBOR, TEMPO]))).toBe('3 sessions across 2 projects');
    expect(sessionsLine([tempo], groupSessions([tempo], [TEMPO]))).toBe('1 session across 1 project');
  });
});

describe('the awaiting block', () => {
  const waiting = summary({
    conversation: conversation('c1', 'Fix auth redirect loop', HARBOR.id, 9_000),
    status: 'awaiting',
    live: live('c1', { phase: 'requires_action', pendingPermissions: [{ requestId: 'r1', toolName: 'Bash', input: {}, toolUseId: 'tu1' }] }),
  });
  const limited = summary({
    conversation: conversation('c2', 'Migrate billing to Stripe v2', TEMPO.id, 4_000),
    status: 'awaiting',
    accountId: CLAUDE_WORK.id,
    live: live('c2', { phase: 'limited', limit: { accountId: CLAUDE_WORK.id, kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: 0 } }),
  });
  const quiet = summary({ conversation: conversation('c3', 'Refactor session cache layer', HARBOR.id, 7_000) });

  it('counts a permission and a spent account as waiting, and nothing else', () => {
    expect([waiting, limited, quiet].filter(awaitsYou).map((s) => s.conversation.id)).toEqual(['c1', 'c2']);
    expect(awaitingGroup([quiet])).toBeUndefined();
  });

  it('gathers them newest first, whatever project they came from', () => {
    const group = awaitingGroup([limited, quiet, waiting])!;
    expect(group.key).toBe(AWAITING);
    expect(group.name).toBe('Awaiting you');
    expect(group.sessions.map((s) => s.conversation.id)).toEqual(['c1', 'c2']);
    expect(group.movedAt).toBe(9_000);
  });

  it('lifts them out of their projects: the block leads, and no row is said twice', () => {
    const all = [waiting, limited, quiet];
    const rows = sessionListRows(groupSessions(all, [HARBOR, TEMPO]), awaitingGroup(all));
    expect(rows.map((r) => r.key)).toEqual(['group:awaiting', 'c1', 'c2', `group:${HARBOR.id}`, 'c3']);
    // Tempo's only session is waiting, so its heading goes with it rather than standing over nothing.
    expect(rows.filter((r) => r.kind === 'group').map((r) => r.group.name)).toEqual(['Awaiting you', 'Harbor']);
    // Neither of these headings adds space above itself: the first sits under the title gutter, and the one after it sits on
    // the 16 pt the awaiting block already leaves below the block. A *second* project heading would.
    expect(rows.filter((r) => r.kind === 'group').map((r) => r.first)).toEqual([true, true]);
    // sessionsLine still counts the project a lifted session came from: the session is shown, not dropped.
    expect(sessionsLine(all, groupSessions(all, [HARBOR, TEMPO]))).toBe('3 sessions across 2 projects');
  });

  it('draws no block at all on a quiet day', () => {
    const rows = sessionListRows(groupSessions([quiet], [HARBOR]), awaitingGroup([quiet]));
    expect(rows.map((r) => r.kind)).toEqual(['group', 'session']);
    expect(rows[0]!.key).toBe(`group:${HARBOR.id}`);
  });
});
