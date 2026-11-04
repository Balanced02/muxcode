// Codex frames as ACP updates, windows, models and failures (TF §13). Pure.
import { describe, expect, it } from 'vitest';
import { codexCommandText, codexFailureKind, codexFrameToUpdates, codexLimitBlock, codexModels, codexStopReason, codexWindows } from '@shared/codex/wire';
import { codexMessageRefusal } from '@shared/providers';

describe('codexFrameToUpdates', () => {
  it('text and thought deltas are chunks; a finished message closes the response', () => {
    expect(codexFrameToUpdates('item/agentMessage/delta', { delta: 'hi' })).toEqual([{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }]);
    expect(codexFrameToUpdates('item/reasoning/summaryTextDelta', { delta: 'why' })[0]!.sessionUpdate).toBe('agent_thought_chunk');
    expect(codexFrameToUpdates('item/completed', { item: { type: 'agentMessage', id: 'm' } })).toEqual([{ sessionUpdate: 'response_completed' }]);
  });
  it('a command opens with its inner text and closes with its output; declined and non-zero are failures', () => {
    const [open] = codexFrameToUpdates('item/started', { item: { type: 'commandExecution', id: 'e', command: "/bin/zsh -lc 'ls -la'" } });
    expect(open).toMatchObject({ sessionUpdate: 'tool_call', toolCallId: 'e', title: 'ls -la', kind: 'execute', rawInput: { command: 'ls -la' } });
    const close = (item: object) => codexFrameToUpdates('item/completed', { item: { type: 'commandExecution', id: 'e', ...item } })[0];
    expect(close({ status: 'completed', exitCode: 0, aggregatedOutput: 'ok' })).toMatchObject({ status: 'completed', content: [{ content: { text: 'ok' } }] });
    expect(close({ status: 'completed', exitCode: 2 })).toMatchObject({ status: 'failed' });
    expect(close({ status: 'declined', exitCode: null })).toMatchObject({ status: 'failed', content: [{ content: { text: 'Declined' } }] });
  });
  it('an edit names its file and carries its diff', () => {
    const changes = [{ path: '/x/a.txt', kind: { type: 'add' }, diff: 'hi\n' }];
    expect(codexFrameToUpdates('item/started', { item: { type: 'fileChange', id: 'f', changes } })[0]).toMatchObject({ title: 'Edit /x/a.txt', kind: 'edit', locations: [{ path: '/x/a.txt' }] });
    expect(codexFrameToUpdates('item/completed', { item: { type: 'fileChange', id: 'f', changes, status: 'completed' } })[0]).toMatchObject({ status: 'completed', content: [{ content: { text: 'hi\n' } }] });
  });
  it('a turn ends; a failed one adds no note of its own', () => {
    expect(codexFrameToUpdates('turn/completed', { turn: { status: 'completed', durationMs: 9 } })).toEqual([{ sessionUpdate: 'turn_completed', stopReason: 'end_turn', elapsed_ms: 9 }]);
    expect(codexFrameToUpdates('turn/completed', { turn: { status: 'interrupted' } })[0]).toMatchObject({ stopReason: 'cancelled' });
    expect(codexFrameToUpdates('turn/completed', { turn: { status: 'failed' } })[0]).toMatchObject({ stopReason: 'end_turn' });
    expect(codexStopReason('failed')).toBe('error');
  });
  it('ignores what it does not know', () => {
    expect(codexFrameToUpdates('thread/realtime/started', {})).toEqual([]);
    expect(codexFrameToUpdates('item/started', { item: { type: 'somethingNew', id: 'n' } })).toEqual([]);
    expect(codexFrameToUpdates('item/agentMessage/delta', null)).toEqual([]);
  });
});

describe('codexCommandText', () => {
  it('unwraps the login shell, quotes included, and leaves anything else', () => {
    expect(codexCommandText("/bin/zsh -lc 'echo hi'")).toBe('echo hi');
    expect(codexCommandText("/bin/bash -lc 'echo '\\''x'\\'''")).toBe("echo 'x'");
    expect(codexCommandText('git status')).toBe('git status');
    expect(codexCommandText(undefined)).toBe('');
  });
});

describe('codexWindows', () => {
  it('maps by length, seconds to ms; a null window is left out so a merge keeps the last value (TF 13.11)', () => {
    expect(codexWindows({ primary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: 100 }, secondary: null }))
      .toEqual([{ key: 'seven_day', label: 'Weekly limit', usedPct: 11, resetsAt: 100_000 }]);
    expect(codexWindows({ primary: { usedPercent: 140, windowDurationMins: 300 }, secondary: { usedPercent: 1, windowDurationMins: 10080 } }).map((w) => [w.key, w.usedPct, w.resetsAt]))
      .toEqual([['five_hour', 100, null], ['seven_day', 1, null]]);
    expect(codexWindows({ primary: { usedPercent: 1, windowDurationMins: 1440 } })).toEqual([]);
    expect(codexWindows(null)).toEqual([]);
  });
  it('a limit blocks the fullest window', () => {
    const windows = [{ key: 'five_hour', label: '', usedPct: 30, resetsAt: 1 }, { key: 'seven_day', label: '', usedPct: 100, resetsAt: 2 }] as const;
    expect(codexLimitBlock('a', [...windows], 'hit', 9)).toEqual({ accountId: 'a', kind: 'seven_day', scope: 'account', resetsAt: 2, observedAt: 9, message: 'hit' });
    expect(codexLimitBlock('a', [], undefined, 9)).toMatchObject({ kind: 'unknown', resetsAt: null });
  });
});

describe('codexFailureKind', () => {
  it.each([
    ['unauthorized', 'auth'], [{ responseStreamDisconnected: { httpStatusCode: 401 } }, 'auth'], ['usageLimitExceeded', 'limit'], ['rateLimitExceeded', 'transient'],
    ['serverOverloaded', 'transient'], [{ httpConnectionFailed: { httpStatusCode: 503 } }, 'transient'], ['contextWindowExceeded', 'other'], [null, 'other'],
  ])('%j is %s', (info, kind) => expect(codexFailureKind({ codexErrorInfo: info })).toBe(kind));
});

describe('codexModels', () => {
  it('leaves out hidden rows and efforts MuxCode has no level for', () => {
    expect(codexModels({ data: [
      { id: 'a', displayName: 'A', isDefault: true, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }] },
      { id: 'b', hidden: true }, null, { hidden: false },
    ] })).toEqual([{ value: 'a', displayName: 'A', isDefault: true, supportedEffortLevels: ['low'] }]);
    expect(codexModels(undefined)).toEqual([]);
  });
});

describe('codexMessageRefusal', () => {
  it('fences what reads as approvals or the sign-in, not a path or a plain word', () => {
    expect(codexMessageRefusal('/approvals never')).toMatch(/\/approvals/);
    expect(codexMessageRefusal('/logout')).toBeDefined();
    expect(codexMessageRefusal('/Users/alex/auth.ts is broken')).toBeUndefined();
    expect(codexMessageRefusal('please /review this')).toBeUndefined();
  });
});
