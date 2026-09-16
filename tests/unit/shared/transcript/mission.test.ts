import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { LiveSessionState, PermissionRequest, SessionPhase } from '@shared/models';
import { activityFromItems, missionActivity, missionStatus, toolActivityText } from '@shared/transcript/mission';

const live = (phase: SessionPhase, o: Partial<LiveSessionState> = {}): LiveSessionState => ({
  conversationId: 'conv-carer-home', phase, mode: 'chat', accountId: 'acc-claude-work', permissionMode: 'default', pendingPermissions: [], ...o,
});
const permission = (o: Partial<PermissionRequest> = {}): PermissionRequest => ({
  requestId: 'req-1', toolName: 'Write', input: { file_path: '/Users/alex/Projects/harbor/out.txt' }, toolUseId: 'toolu_w', ...o,
});
const tool = (id: string, name: string, input: unknown, status: 'running' | 'done' | 'error' | 'denied', ts: number, parent?: string): ChatItem =>
  ({ kind: 'tool_use', id, toolUseId: `toolu_${id}`, name, input, status, ts, segmentIndex: 0, ...(parent ? { parentToolUseId: parent } : {}) });
const turn = (id: string, isError: boolean, ts: number): ChatItem => ({ kind: 'turn_result', id, isError, ts, segmentIndex: 0 });
const note = (id: string, level: 'info' | 'warn' | 'error', text: string, ts: number): ChatItem => ({ kind: 'system_note', id, level, text, ts, segmentIndex: 0 });
const user = (id: string, ts: number): ChatItem => ({ kind: 'user', id, text: 'go', ts, segmentIndex: 0 });

describe('missionStatus (ARCHITECTURE §3)', () => {
  const ok = { lastTurnOk: true, hasUncommittedChanges: true };
  const phases: [SessionPhase, string][] = [
    ['requires_action', 'awaiting'], ['limited', 'awaiting'], ['starting', 'running'], ['running', 'running'], ['switching', 'running'],
    ['idle', 'review'], ['closed', 'idle'], ['error', 'idle'],
  ];
  it.each(phases)('phase %s with a good turn and changes -> %s', (phase, expected) => {
    expect(missionStatus(live(phase), ok)).toBe(expected);
  });

  it('pending permissions win over every phase', () => {
    for (const phase of ['running', 'idle', 'closed'] as SessionPhase[]) {
      expect(missionStatus(live(phase, { pendingPermissions: [permission()] }), ok)).toBe('awaiting');
    }
  });

  it('review needs idle + lastTurnOk + uncommitted changes; no live state is idle', () => {
    expect(missionStatus(live('idle'), { lastTurnOk: false, hasUncommittedChanges: true })).toBe('idle');
    expect(missionStatus(live('idle'), { lastTurnOk: true, hasUncommittedChanges: false })).toBe('idle');
    expect(missionStatus(undefined, ok)).toBe('idle');
  });

  // Background-task rule (owner feedback, AGENTS_SPEC §B): any running background task keeps the session `running`.
  describe('running background tasks', () => {
    it('an idle main turn with a running background task is running, not review/idle', () => {
      expect(missionStatus(live('idle'), { ...ok, backgroundTasks: { running: 1 } })).toBe('running');
      // even with no changes to review
      expect(missionStatus(live('idle'), { lastTurnOk: true, hasUncommittedChanges: false, backgroundTasks: { running: 2 } })).toBe('running');
    });
    it('a disk-only (no live state) session with a running background task is running', () => {
      // terminal / external session: SessionManager passes diskBackgroundCounts here with no live state.
      expect(missionStatus(undefined, { lastTurnOk: false, hasUncommittedChanges: false, backgroundTasks: { running: 1 } })).toBe('running');
      expect(missionStatus(undefined, { lastTurnOk: false, hasUncommittedChanges: false, backgroundTasks: { running: 0 } })).toBe('idle');
    });
    it('a pending permission still wins over running background work', () => {
      expect(missionStatus(live('requires_action', { pendingPermissions: [permission()] }), { ...ok, backgroundTasks: { running: 3 } })).toBe('awaiting');
      expect(missionStatus(live('limited'), { ...ok, backgroundTasks: { running: 1 } })).toBe('awaiting');
    });
    it('running===0 (a present-but-empty counts object) does not change any existing outcome', () => {
      expect(missionStatus(live('idle'), { ...ok, backgroundTasks: { running: 0 } })).toBe('review');
      expect(missionStatus(live('idle'), { lastTurnOk: true, hasUncommittedChanges: false, backgroundTasks: { running: 0 } })).toBe('idle');
    });
  });
});

describe('missionActivity', () => {
  it('a pending permission wins: title ?? displayName ?? toolName, at = its tool item ts', () => {
    const items = [tool('w', 'Write', {}, 'running', 500), turn('r', false, 900)];
    expect(missionActivity(items, live('requires_action', { pendingPermissions: [permission({ title: 'Claude wants to create out.txt', displayName: 'Write' })] })))
      .toEqual({ kind: 'question', text: 'Claude wants to create out.txt', at: 500 });
    expect(missionActivity(items, live('requires_action', { pendingPermissions: [permission({ displayName: 'Write file' })] })))
      .toEqual({ kind: 'question', text: 'Write file', at: 500 });
    expect(missionActivity([user('u', 42)], live('requires_action', { pendingPermissions: [permission({ toolUseId: 'unknown' })] })))
      .toEqual({ kind: 'question', text: 'Write', at: 42 });
    expect(missionActivity([], live('requires_action', { pendingPermissions: [permission()] }))).toEqual({ kind: 'question', text: 'Write', at: 0 });
  });

  it('question text is one line and falls back past blank labels', () => {
    const at = missionActivity([], live('requires_action', { pendingPermissions: [permission({ title: '  Claude wants to\n  run   npm test\t', displayName: 'Bash' })] }));
    expect(at).toEqual({ kind: 'question', text: 'Claude wants to run npm test', at: 0 });
    expect(missionActivity([], live('requires_action', { pendingPermissions: [permission({ title: ' \n ', displayName: '' })] }))?.text).toBe('Write');
    const long = missionActivity([], live('requires_action', { pendingPermissions: [permission({ title: 'x'.repeat(500) })] }))!;
    expect(Array.from(long.text)).toHaveLength(120);
  });

  it('a pending permission is awaiting in every phase, including error and closed', () => {
    for (const phase of ['error', 'closed', 'limited', 'switching', 'starting'] as SessionPhase[]) {
      expect(missionStatus(live(phase, { pendingPermissions: [permission()] }), { lastTurnOk: false, hasUncommittedChanges: false })).toBe('awaiting');
    }
    expect(missionStatus(live('limited'), { lastTurnOk: true, hasUncommittedChanges: true })).toBe('awaiting');
    expect(missionStatus(live('running'), { lastTurnOk: false, hasUncommittedChanges: true })).toBe('running');
  });

  it('newest relevant item: running tool, limit, error, finished', () => {
    const base: ChatItem[] = [user('u', 1), tool('a', 'Bash', { command: 'npm test -- CarerHome' }, 'done', 2)];
    expect(missionActivity([...base, turn('r1', false, 3)], live('idle'))).toEqual({ kind: 'finished', text: 'finished', at: 3 });
    expect(missionActivity([...base, tool('b', 'Bash', { command: 'npm test -- CarerHome\n--watch' }, 'running', 4)], live('running')))
      .toEqual({ kind: 'tool', text: 'bash npm test -- CarerHome', at: 4 });
    expect(missionActivity([...base, note('e', 'error', "You've hit your session limit · resets 2pm (UTC)", 5), turn('r2', true, 6),
      { kind: 'limit', id: 'l', ts: 7, segmentIndex: 0, block: { accountId: 'acc-claude-work', kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: 7 } }], live('limited')))
      .toEqual({ kind: 'limited', text: 'session limit reached', at: 7 });
    expect(missionActivity([...base, note('e', 'error', 'API Error: 500\nstack', 5), turn('r2', true, 6)], live('idle')))
      .toEqual({ kind: 'error', text: 'API Error: 500', at: 6 });
    expect(missionActivity([...base, turn('r0', false, 3), user('u2', 4), turn('r2', true, 6)], live('idle')))
      .toEqual({ kind: 'error', text: 'error', at: 6 });
    expect(missionActivity([...base, note('e', 'error', 'Not logged in · Please run /login', 8)], undefined))
      .toEqual({ kind: 'error', text: 'Not logged in · Please run /login', at: 8 });
  });

  it('skips irrelevant items (text, done tools, info/warn notes) and returns undefined when nothing is relevant', () => {
    const items: ChatItem[] = [
      turn('r', false, 1), { kind: 'assistant_text', id: 't', text: 'hi', ts: 2, segmentIndex: 0 }, note('w', 'warn', 'Retrying', 3),
      tool('d', 'Read', {}, 'done', 4), { kind: 'account_switch', id: 's', fromAccountId: 'a', toAccountId: 'b', ts: 5, segmentIndex: 1 },
    ];
    expect(missionActivity(items, live('idle'))).toEqual({ kind: 'finished', text: 'finished', at: 1 });
    expect(missionActivity(items.slice(1), live('idle'))).toBeUndefined();
    expect(activityFromItems([tool('x', 'Edit', { file_path: '/Users/alex/Projects/harbor/src/app.tsx' }, 'running', 9)]))
      .toEqual({ kind: 'tool', text: 'edit src/app.tsx', at: 9 });
  });

  it('limit labels follow TF 4.2', () => {
    const limit = (kind: string): ChatItem => ({ kind: 'limit', id: kind, ts: 1, segmentIndex: 0,
      block: { accountId: 'a', kind: kind as never, scope: 'model', resetsAt: null, observedAt: 1 } });
    expect(activityFromItems([limit('seven_day')])?.text).toBe('weekly limit reached');
    expect(activityFromItems([limit('seven_day_opus')])?.text).toBe('Opus limit reached');
    expect(activityFromItems([limit('model:Fable')])?.text).toBe('Fable limit reached');
    expect(activityFromItems([limit('unknown')])?.text).toBe('usage limit reached');
    expect(activityFromItems([limit('model:')])?.text).toBe('usage limit reached');
    expect(activityFromItems([limit('five_hour')])?.text).toBe('session limit reached');
    expect(activityFromItems([limit('seven_day_overage_included')])?.text).toBe('Fable limit reached');
  });
});

describe('toolActivityText', () => {
  it('summarises common tools', () => {
    expect(toolActivityText('Bash', { command: 'npm test -- CarerHome' })).toBe('bash npm test -- CarerHome');
    expect(toolActivityText('Edit', { file_path: '/Users/alex/Projects/harbor/src/app.tsx' })).toBe('edit src/app.tsx');
    expect(toolActivityText('Read', { file_path: 'README.md' })).toBe('read README.md');
    expect(toolActivityText('Write', { file_path: '/Users/alex/Projects/harbor/src/screens/CarerHome.tsx' })).toBe('write screens/CarerHome.tsx');
    expect(toolActivityText('Grep', { pattern: 'styles.header' })).toBe('grep styles.header');
    expect(toolActivityText('Glob', { pattern: '**/*.tsx' })).toBe('glob **/*.tsx');
    expect(toolActivityText('WebFetch', { url: 'https://docs.example.com/guide?x=1' })).toBe('fetch docs.example.com');
    expect(toolActivityText('WebSearch', { query: 'react native flex gap' })).toBe('search react native flex gap');
    expect(toolActivityText('Task', { description: 'Find usages', subagent_type: 'Explore' })).toBe('agent Find usages');
    expect(toolActivityText('TodoWrite', { todos: [] })).toBe('update tasks');
    expect(toolActivityText('mcp__github__create_issue', {})).toBe('github create_issue');
    expect(toolActivityText('SomethingNew', null)).toBe('somethingnew');
    expect(toolActivityText('Bash', {})).toBe('bash');
  });

  it('clips long text to one line of 120 characters', () => {
    const t = toolActivityText('Bash', { command: `echo ${'x'.repeat(300)}` });
    expect(Array.from(t)).toHaveLength(120);
    expect(t.endsWith('…')).toBe(true);
  });
});
