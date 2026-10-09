// The background time limit as MuxCode shows it (@shared/agents/backgroundLimit; DESIGN §6.1, TF 5.8): the estimate (start, timeout
// clamped to 2 h, the moved-to-background start), the List bar's and the notice's one reading of it, the naming rule, the restart
// message, what may be typed into a terminal, and the notice's state machine. Pure; `now` is passed in. Placeholder data only.
import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_DEFAULT_TIMEOUT_MS, BACKGROUND_MAX_TIMEOUT_MS, LIMIT_ESTIMATE_NOTE, LIMIT_NOT_REPORTED, LIMIT_OVERDUE_MS, LIMIT_SOON_MS, NO_BASH_CALLS,
  TYPE_IN_MAX_CHARS, bashCallOf, hasBackgroundLimit, indexBashCalls, limitBarTip, limitEdges, limitEstimate, limitLeftText, limitName,
  limitNoticeTip, limitNoticeVerb, limitSeveralTitle, limitSpanText, limitStatus, limitStopsAtText, limitTimeoutText, pickLimitNotice,
  readSummaryLimit, restartMessage, summaryEstimate, summaryLimit, summaryLimitLine, summaryLimitShown, summaryLimitTaskIds, summaryLimitTitle,
  typeInRefusal, typeInRefusalText, type BashCall,
} from '@shared/agents/backgroundLimit';
import type { ChatItem } from '@shared/chat';
import { formatClock } from '@shared/format';
import { applyBackgroundFrame, backgroundTasks, createBackgroundState, type BackgroundTask } from '@shared/transcript/background';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const shell = (o: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id: 'bdevsrv01', kind: 'shell', wireType: 'local_bash', status: 'running', background: true, title: 'Start the dev server', source: 'live',
  toolUseId: 'toolu_dev', startedAt: NOW - 25 * MIN, ...o,
});
const call = (o: Partial<BashCall> = {}): BashCall => ({ toolUseId: 'toolu_dev', command: 'npm run dev', description: 'Start the dev server', moved: false, ...o });
const bash = (toolUseId: string, input: Record<string, unknown>, result?: Extract<ChatItem, { kind: 'tool_use' }>['result']): ChatItem => ({
  kind: 'tool_use', id: `i-${toolUseId}`, toolUseId, name: 'Bash', input, status: result ? 'done' : 'running', ts: NOW, segmentIndex: 0, ...(result ? { result } : {}),
});

describe('the estimate', () => {
  it("starts at the task's start and lasts Claude Code's 30-minute default when the call set no timeout", () => {
    expect(limitEstimate(shell(), call())).toEqual({
      startAt: NOW - 25 * MIN, timeoutMs: BACKGROUND_DEFAULT_TIMEOUT_MS, stopAt: NOW + 5 * MIN, fromCall: false, moved: false,
    });
    expect(limitEstimate(shell())?.timeoutMs).toBe(30 * MIN);   // no call known: the default
  });

  it("takes the call's own timeout, clamped to 2 hours (TF 5.8: min(timeout, max))", () => {
    expect(limitEstimate(shell(), call({ timeoutMs: 600_000 }))).toMatchObject({ timeoutMs: 600_000, fromCall: true });
    expect(limitEstimate(shell(), call({ timeoutMs: 7_200_000 }))).toMatchObject({ timeoutMs: BACKGROUND_MAX_TIMEOUT_MS, fromCall: true });
    expect(limitEstimate(shell(), call({ timeoutMs: 86_400_000 }))).toMatchObject({ timeoutMs: BACKGROUND_MAX_TIMEOUT_MS, fromCall: true });
  });

  it('a command moved to the background mid-run starts its clock at the move, with the default whatever its call asked (TF 5.8)', () => {
    const moved = shell({ startedAt: NOW - 50 * MIN, backgroundedAt: NOW - 10 * MIN });
    expect(limitEstimate(moved, call({ timeoutMs: 7_200_000 }))).toMatchObject({ startAt: NOW - 10 * MIN, timeoutMs: 30 * MIN, moved: true, fromCall: false });
    // The call says it moved but no move time is known: its start, which is earlier — an estimate may be early, never late.
    expect(limitEstimate(shell({ startedAt: NOW - 50 * MIN }), call({ moved: true }))).toMatchObject({ startAt: NOW - 50 * MIN, moved: true });
  });

  it("applies only to a chat session's background shell: not a monitor, a terminal session's task, a foreground command or an agent", () => {
    expect(hasBackgroundLimit(shell())).toBe(true);
    expect(limitEstimate(shell({ kind: 'monitor' }))).toBeUndefined();
    expect(limitEstimate(shell({ source: 'disk' }))).toBeUndefined();
    expect(limitEstimate(shell({ source: 'transcript' }))).toBeUndefined();
    expect(limitEstimate(shell({ background: false }))).toBeUndefined();
    expect(limitEstimate(shell({ wireType: 'local_agent', kind: 'agent' }))).toBeUndefined();
    expect(limitEstimate(shell({ startedAt: undefined }))).toBeUndefined();
  });
});

describe('the one reading the List bar and the notice share', () => {
  it('counts down, then is soon in the last 5 minutes, then due — never a negative time', () => {
    expect(limitStatus(shell({ startedAt: NOW - 10 * MIN }), call(), NOW)).toMatchObject({ phase: 'counting', leftMs: 20 * MIN });
    const soon = limitStatus(shell(), call(), NOW)!;
    expect(soon).toMatchObject({ phase: 'soon', leftMs: 5 * MIN });
    expect(soon.fraction).toBeCloseTo(25 / 30);
    const due = limitStatus(shell({ startedAt: NOW - 40 * MIN }), call(), NOW)!;
    expect(due).toMatchObject({ phase: 'due', leftMs: 0, fraction: 1 });
    expect(limitLeftText(due)).toBe('may stop any moment');
    expect(limitLeftText(soon)).toBe('≈ 5 min left');
    // A start in the future (clock skew) is not past the start: nothing filled, and the whole timeout left.
    expect(limitStatus(shell({ startedAt: NOW + MIN }), call(), NOW)).toMatchObject({ fraction: 0, phase: 'counting' });
  });

  it("is `stopped` only for the CLI's time-limit stop, and nothing for any other end", () => {
    expect(limitStatus(shell({ status: 'stopped', stopReason: 'time_limit' }), call(), NOW)).toEqual({ phase: 'stopped', leftMs: 0, fraction: 1 });
    expect(limitStatus(shell({ status: 'stopped' }), call(), NOW)).toBeUndefined();   // MuxCode's own stop_task
    expect(limitStatus(shell({ status: 'completed' }), call(), NOW)).toBeUndefined();
    expect(limitStatus(shell({ status: 'ended' }), call(), NOW)).toBeUndefined();
    expect(limitStatus(shell({ source: 'disk', status: 'stopped', stopReason: 'time_limit' }), undefined, NOW)).toBeUndefined();
  });

  it("times a background Bash the reducer calls a monitor once its Bash call is known, and takes its time-limit stop whatever its kind", () => {
    // `run_in_background` with the description "Monitor the dev server log": mapKind says monitor (TF 5.8 task types).
    const state = createBackgroundState();
    applyBackgroundFrame(state, { type: 'system', subtype: 'task_started', task_id: 'bmonlog01', tool_use_id: 'toolu_tail', description: 'Monitor the dev server log', is_backgrounded: true, task_type: 'local_bash' }, NOW - 26 * MIN);
    const running = backgroundTasks(state, { parentAlive: true })[0]!;
    expect(running.kind).toBe('monitor');
    const tail = call({ toolUseId: 'toolu_tail', command: 'tail -f logs/dev.log', description: 'Monitor the dev server log' });
    expect(hasBackgroundLimit(running)).toBe(false);   // a Monitor tool's task has no Bash call, and no deadline
    expect(hasBackgroundLimit(running, tail)).toBe(true);
    expect(limitStatus(running, tail, NOW)).toMatchObject({ phase: 'soon', leftMs: 4 * MIN });
    expect(limitStatus(running, undefined, NOW)).toBeUndefined();
    // The CLI stops it at the limit: a Monitor has no deadline, so it was a Bash — with its call or without (TF 5.8).
    applyBackgroundFrame(state, { type: 'system', subtype: 'task_notification', task_id: 'bmonlog01', status: 'stopped', summary: 'Background command "Monitor the dev server log" was stopped after reaching its background time limit' }, NOW + 4 * MIN);
    const stopped = backgroundTasks(state, { parentAlive: true })[0]!;
    expect(stopped).toMatchObject({ kind: 'monitor', status: 'stopped', stopReason: 'time_limit' });
    expect(limitStatus(stopped, undefined, NOW)).toEqual({ phase: 'stopped', leftMs: 0, fraction: 1 });
    expect(pickLimitNotice({ tasks: [stopped], calls: NO_BASH_CALLS, now: NOW + 4 * MIN })).toMatchObject({ state: 'stopped', task: { id: 'bmonlog01' } });
  });

  it('words a span in whole minutes, at least one, and hours from 60', () => {
    expect(limitSpanText(5 * MIN)).toBe('5 min');
    expect(limitSpanText(4.4 * MIN)).toBe('4 min');
    expect(limitSpanText(20_000)).toBe('1 min');
    expect(limitSpanText(-3 * MIN)).toBe('1 min');
    expect(limitSpanText(75 * MIN)).toBe('1 h 15 min');
    expect(limitSpanText(119.6 * MIN)).toBe('2 h');
    expect(limitTimeoutText(limitEstimate(shell(), call())!)).toBe('≈ 30 min limit');
  });

  it('says how the estimate was made, and that it is one', () => {
    const at = formatClock(NOW - 25 * MIN);
    expect(limitBarTip(limitEstimate(shell(), call())!)).toEqual({
      text: `An estimate: it started at ${at}, and Claude Code stops a background command after 30 minutes unless Claude set a longer timeout.`,
      detail: "Claude Code doesn't report the deadline. MuxCode's terminals have no limit.",
    });
    expect(limitBarTip(limitEstimate(shell(), call({ timeoutMs: 7_200_000 }))!).text).toBe(
      `An estimate: it started at ${at} with a timeout of 2 hours, and Claude Code stops a background command at its timeout.`,
    );
    expect(limitBarTip(limitEstimate(shell({ backgroundedAt: NOW - 25 * MIN }), call())!).text).toBe(
      `An estimate: it moved to the background at ${at}, and Claude Code stops a command moved there 30 minutes later.`,
    );
    expect(limitNoticeTip(limitEstimate(shell(), call())!)).toEqual({
      text: `Stops at about ${formatClock(NOW + 5 * MIN)}. That's an estimate, not a deadline from Claude Code.`,
      detail: 'Claude Code stops a background command 30 min after it starts, or at the timeout Claude asked for (2 h at most), and doesn\'t say when. Terminals in MuxCode have no limit.',
    });
  });
});

describe('the naming rule', () => {
  it('drops a leading Start / Run / Launch / Serve from the description', () => {
    expect(limitName(shell(), call())).toEqual({ title: 'The dev server', phrase: 'the dev server', mono: false });
    expect(limitName(shell(), call({ description: 'run the preview build' })).title).toBe('The preview build');
    expect(limitName(shell(), call({ description: 'Launch Vite' }))).toEqual({ title: 'Vite', phrase: 'Vite', mono: false });
    expect(limitName(shell(), call({ description: 'Serve the docs in the background.' })).phrase).toBe('the docs');
    // The task's title stands in when the call isn't known.
    expect(limitName(shell({ title: 'Start the storybook' })).title).toBe('The storybook');
  });

  it('else the command in mono (its first line); with no command, the description in quotes', () => {
    expect(limitName(shell(), call({ description: 'Watch the tests' }))).toEqual({ title: 'npm run dev', phrase: 'npm run dev', mono: true });
    expect(limitName(shell(), call({ description: 'Start', command: 'npm run dev -- --host\n# second line' })).title).toBe('npm run dev -- --host');
    expect(limitName(shell({ title: 'Watch the tests' }), call({ description: undefined, command: '' }))).toEqual({ title: '“Watch the tests”', phrase: '“Watch the tests”', mono: false });
  });
});

describe('the restart message', () => {
  it('asks for the 2-hour maximum in words and in ms', () => {
    expect(restartMessage(limitName(shell(), call()), 'npm run dev')).toBe(
      'Start the dev server again: run `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.',
    );
    expect(restartMessage(limitName(shell(), call({ description: 'Watch' })), 'npm run dev')).toBe(
      'Run `npm run dev` again in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.',
    );
    expect(restartMessage(limitName(shell(), call()), undefined)).toBe(
      'Start the dev server again in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.',
    );
  });

  it('keeps a command intact: backticks get a longer fence, several lines a fenced block', () => {
    expect(restartMessage(limitName(shell(), call()), 'echo `date`')).toBe(
      'Start the dev server again: run `` echo `date` `` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.',
    );
    expect(restartMessage(limitName(shell(), call()), 'cd web\nnpm run dev')).toBe(
      'Start the dev server again: run this command in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.\n\n```\ncd web\nnpm run dev\n```',
    );
  });
});

describe('typing it into a terminal', () => {
  it('never types a line break, any other control character, DEL, a C1 control, a Unicode line break or a bidi control', () => {
    expect(typeInRefusal('npm run dev -- --port 5173 && echo "ready"')).toBeUndefined();
    expect(typeInRefusal('echo héllo → ✓')).toBeUndefined();
    for (const c of ['\n', '\r', '\t', '\x1b', '\x03', '\x00', '\x7f', '\x9b', '\u2028', '\u2029', '\u202e', '\u2066', '\u200f']) {
      expect(typeInRefusal(`npm run dev${c}`), JSON.stringify(c)).toBe('control');
    }
    expect(typeInRefusal('x'.repeat(TYPE_IN_MAX_CHARS + 1))).toBe('too-long');
    expect(typeInRefusal('x'.repeat(TYPE_IN_MAX_CHARS))).toBeUndefined();
    expect(typeInRefusal('  ')).toBe('empty');
    expect(typeInRefusal(undefined)).toBe('empty');
    expect(typeInRefusalText('control')).toBe(
      "It has a line break or another control character, so MuxCode won't type it into a terminal, where it could run by itself. Copy it instead.",
    );
  });
});

describe('the Bash calls behind the tasks', () => {
  it("indexes a session's Bash calls by tool_use id and by the task their result names, sub-agents' too", () => {
    const items: ChatItem[] = [
      bash('toolu_dev', { command: 'npm run dev', description: 'Start the dev server', run_in_background: true, timeout: 7_200_000 },
        { text: 'Command running in background with ID: bdevsrv01.', isError: false, structured: { stdout: '', stderr: '', backgroundTaskId: 'bdevsrv01' } }),
      bash('toolu_moved', { command: 'sleep 99', description: 'Run the import', timeout: -5 },
        { text: 'Command was moved to the background (ID: bmoved001).', isError: false, movedToBackground: true, structured: { backgroundTaskId: 'bmoved001', backgroundedToDeliverMessage: true } }),
      { ...bash('toolu_sub', { command: 'npm run build -- --watch', timeout: 'soon' }), parentToolUseId: 'toolu_agent' } as ChatItem,
      { kind: 'tool_use', id: 'i-read', toolUseId: 'toolu_read', name: 'Read', input: { file_path: 'a.ts' }, status: 'done', ts: NOW, segmentIndex: 0 },
    ];
    const index = indexBashCalls(items);
    expect(index.byTaskId.get('bdevsrv01')).toEqual({ toolUseId: 'toolu_dev', command: 'npm run dev', description: 'Start the dev server', timeoutMs: 7_200_000, taskId: 'bdevsrv01', moved: false });
    expect(index.byTaskId.get('bmoved001')).toMatchObject({ moved: true });
    expect(index.byTaskId.get('bmoved001')).not.toHaveProperty('timeoutMs');   // a negative timeout is none
    expect(index.byToolUseId.get('toolu_sub')).toEqual({ toolUseId: 'toolu_sub', command: 'npm run build -- --watch', moved: false });
    expect(index.byToolUseId.has('toolu_read')).toBe(false);
    // A task finds its call by the id the result names, else by the call that launched it.
    expect(bashCallOf(shell({ toolUseId: undefined }), index)?.toolUseId).toBe('toolu_dev');
    expect(bashCallOf(shell({ id: 'bbuild001', toolUseId: 'toolu_sub' }), index)?.command).toBe('npm run build -- --watch');
    expect(bashCallOf(shell({ id: 'bnone0001', toolUseId: 'toolu_none' }), index)).toBeUndefined();
    expect(bashCallOf(shell(), NO_BASH_CALLS)).toBeUndefined();
  });

  it('records when a foreground task moved to the background, from the task_updated that says so', () => {
    const state = createBackgroundState();
    applyBackgroundFrame(state, { type: 'system', subtype: 'task_started', task_id: 'bmoved001', tool_use_id: 'toolu_moved', description: 'Run the import', is_backgrounded: false, task_type: 'local_bash' }, NOW - 9 * MIN);
    expect(backgroundTasks(state, { parentAlive: true })[0]).toMatchObject({ background: false, startedAt: NOW - 9 * MIN });
    expect(backgroundTasks(state, { parentAlive: true })[0]!.backgroundedAt).toBeUndefined();
    applyBackgroundFrame(state, { type: 'system', subtype: 'task_updated', task_id: 'bmoved001', patch: { is_backgrounded: true } }, NOW - 4 * MIN);
    applyBackgroundFrame(state, { type: 'system', subtype: 'task_updated', task_id: 'bmoved001', patch: { is_backgrounded: true } }, NOW - MIN);
    const moved = backgroundTasks(state, { parentAlive: true })[0]!;
    expect(moved).toMatchObject({ background: true, backgroundedAt: NOW - 4 * MIN });
    expect(limitEstimate(moved)).toMatchObject({ startAt: NOW - 4 * MIN, stopAt: NOW + 26 * MIN, moved: true });
    // Launched in the background: no move.
    applyBackgroundFrame(state, { type: 'system', subtype: 'task_started', task_id: 'bdevsrv01', is_backgrounded: true, task_type: 'local_bash' }, NOW);
    applyBackgroundFrame(state, { type: 'system', subtype: 'task_updated', task_id: 'bdevsrv01', patch: { is_backgrounded: true } }, NOW + MIN);
    expect(backgroundTasks(state, { parentAlive: true }).find((t) => t.id === 'bdevsrv01')!.backgroundedAt).toBeUndefined();
  });
});

describe('the notice', () => {
  const calls = indexBashCalls([
    bash('toolu_dev', { command: 'npm run dev', description: 'Start the dev server', run_in_background: true },
      { text: '', isError: false, structured: { stdout: '', stderr: '', backgroundTaskId: 'bdevsrv01' } }),
    bash('toolu_prev', { command: 'npm run preview', description: 'Serve the preview build', run_in_background: true },
      { text: '', isError: false, structured: { stdout: '', stderr: '', backgroundTaskId: 'bpreview1' } }),
  ]);
  const preview = (o: Partial<BackgroundTask> = {}) =>
    shell({ id: 'bpreview1', toolUseId: 'toolu_prev', title: 'Serve the preview build', status: 'stopped', stopReason: 'time_limit', startedAt: NOW - 60 * MIN, endedAt: NOW - 30 * MIN, ...o });

  it('says nothing while a command is far from its estimate', () => {
    expect(pickLimitNotice({ tasks: [shell({ startedAt: NOW - 10 * MIN })], calls, now: NOW })).toBeUndefined();
    expect(pickLimitNotice({ tasks: [], calls, now: NOW })).toBeUndefined();
  });

  it('soon: 5 minutes before the estimate, then "may stop any moment", then steps aside until the stop comes', () => {
    const soon = pickLimitNotice({ tasks: [shell()], calls, now: NOW })!;
    expect(soon).toMatchObject({ state: 'soon', task: { id: 'bdevsrv01' }, name: { title: 'The dev server' }, status: { phase: 'soon' } });
    expect(limitNoticeVerb(soon as Extract<typeof soon, { state: 'soon' }>)).toBe('stops in about 5 min');
    const due = pickLimitNotice({ tasks: [shell({ startedAt: NOW - 32 * MIN })], calls, now: NOW })!;
    expect(limitNoticeVerb(due as Extract<typeof due, { state: 'soon' }>)).toBe('may stop any moment');
    const long = NOW - 30 * MIN - LIMIT_OVERDUE_MS;
    expect(pickLimitNotice({ tasks: [shell({ startedAt: long })], calls, now: NOW })).toBeUndefined();
  });

  it('stopped: the CLI stopped it at its time limit — until Claude starts the same command again', () => {
    const stopped = pickLimitNotice({ tasks: [preview()], calls, now: NOW })!;
    expect(stopped).toMatchObject({ state: 'stopped', task: { id: 'bpreview1' }, name: { title: 'The preview build' }, call: { command: 'npm run preview' } });
    expect(limitNoticeVerb(stopped as Extract<typeof stopped, { state: 'stopped' }>)).toBe('stopped at its time limit');
    // Claude starts `npm run preview` again: the stop clears, and the new task gets its own notice only near its own estimate.
    const again = shell({ id: 'bpreview2', toolUseId: 'toolu_prev2', title: 'Serve the preview build', startedAt: NOW - MIN });
    const withRestart = indexBashCalls([
      bash('toolu_prev', { command: 'npm run preview' }, { text: '', isError: false, structured: { stdout: '', backgroundTaskId: 'bpreview1' } }),
      bash('toolu_prev2', { command: 'npm run preview', run_in_background: true, timeout: 7_200_000 }, { text: '', isError: false, structured: { stdout: '', backgroundTaskId: 'bpreview2' } }),
    ]);
    expect(pickLimitNotice({ tasks: [again, preview()], calls: withRestart, now: NOW })).toBeUndefined();
    expect(pickLimitNotice({ tasks: [again, preview()], calls: withRestart, now: NOW + 116 * MIN })).toMatchObject({ state: 'soon', task: { id: 'bpreview2' } });
    // Another command started later does not clear it.
    const other = shell({ id: 'bother001', toolUseId: 'toolu_dev', startedAt: NOW - MIN });
    expect(pickLimitNotice({ tasks: [other, preview()], calls, now: NOW })).toMatchObject({ state: 'stopped', task: { id: 'bpreview1' } });
  });

  it('in-terminal: a command handed to a terminal tab waits for ↵ there, while no other command needs attention', () => {
    const notice = pickLimitNotice({ tasks: [shell(), preview({ endedAt: NOW - MIN })], calls, now: NOW, inTerminal: new Set(['bdevsrv01']), dismissed: new Set(['bpreview1']) })!;
    expect(notice).toMatchObject({ state: 'in-terminal', task: { id: 'bdevsrv01' }, name: { title: 'The dev server' } });
    expect(limitNoticeVerb(notice as Extract<typeof notice, { state: 'in-terminal' }>)).toBe('is ready in a terminal');
    // ✕ on it: gone.
    expect(pickLimitNotice({ tasks: [shell()], calls, now: NOW, inTerminal: new Set(['bdevsrv01']), dismissed: new Set(['bdevsrv01']) })).toBeUndefined();
  });

  it('in-terminal steps aside while another command is soon or stopped: a tab left unrun hides no warning', () => {
    const waiting = new Set(['bpreview1']);   // the preview waits, typed in, in a tab nobody ran
    expect(pickLimitNotice({ tasks: [shell(), preview()], calls, now: NOW, inTerminal: waiting })).toMatchObject({ state: 'soon', task: { id: 'bdevsrv01' } });
    const devStopped = shell({ status: 'stopped', stopReason: 'time_limit', endedAt: NOW });
    expect(pickLimitNotice({ tasks: [devStopped, preview()], calls, now: NOW, inTerminal: waiting })).toMatchObject({ state: 'stopped', task: { id: 'bdevsrv01' } });
    // That one put away: the one waiting in its tab shows again.
    expect(pickLimitNotice({ tasks: [devStopped, preview()], calls, now: NOW, inTerminal: waiting, dismissed: new Set(['bdevsrv01']) }))
      .toMatchObject({ state: 'in-terminal', task: { id: 'bpreview1' } });
  });

  it('in-terminal clears once Claude starts the same command again: a ↵ in that tab would start a second copy', () => {
    const devStopped = shell({ status: 'stopped', stopReason: 'time_limit', startedAt: NOW - 31 * MIN, endedAt: NOW - MIN });
    const again = shell({ id: 'bdevsrv02', toolUseId: 'toolu_dev2', startedAt: NOW - 10_000 });
    const withRestart = indexBashCalls([
      bash('toolu_dev', { command: 'npm run dev', run_in_background: true }, { text: '', isError: false, structured: { stdout: '', backgroundTaskId: 'bdevsrv01' } }),
      bash('toolu_dev2', { command: 'npm run dev', run_in_background: true, timeout: 7_200_000 }, { text: '', isError: false, structured: { stdout: '', backgroundTaskId: 'bdevsrv02' } }),
    ]);
    const handedOff = new Set(['bdevsrv01']);
    expect(pickLimitNotice({ tasks: [devStopped], calls: withRestart, now: NOW, inTerminal: handedOff })).toMatchObject({ state: 'in-terminal', task: { id: 'bdevsrv01' } });
    expect(pickLimitNotice({ tasks: [again, devStopped], calls: withRestart, now: NOW, inTerminal: handedOff })).toBeUndefined();
  });

  it('dismissed (✕, Let it stop, asked, run in a terminal) never shows again', () => {
    expect(pickLimitNotice({ tasks: [shell()], calls, now: NOW, dismissed: new Set(['bdevsrv01']) })).toBeUndefined();
    expect(pickLimitNotice({ tasks: [preview()], calls, now: NOW, dismissed: new Set(['bpreview1']) })).toBeUndefined();
  });

  it('several at once: one notice that counts them, warning while one is still running', () => {
    const two = [shell(), shell({ id: 'bwatch001', toolUseId: 'toolu_watch', title: 'Watch the build', startedAt: NOW - 27 * MIN })];
    expect(pickLimitNotice({ tasks: two, calls, now: NOW })).toMatchObject({
      state: 'several', tone: 'warning', title: '2 background commands stop in about 3 min', tasks: [{ id: 'bwatch001' }, { id: 'bdevsrv01' }],
    });
    expect(pickLimitNotice({ tasks: [shell({ startedAt: NOW - 31 * MIN }), shell({ id: 'b2', startedAt: NOW - 33 * MIN })], calls, now: NOW }))
      .toMatchObject({ title: '2 background commands may stop any moment' });
    expect(pickLimitNotice({ tasks: [preview(), preview({ id: 'bpreview9', toolUseId: 'toolu_x', title: 'Serve the docs' })], calls, now: NOW }))
      .toMatchObject({ state: 'several', tone: 'info', title: '2 background commands stopped at their time limit' });
    expect(pickLimitNotice({ tasks: [shell(), preview()], calls, now: NOW }))
      .toMatchObject({ state: 'several', tone: 'warning', title: '2 background commands are at or near their time limit', tasks: [{ id: 'bdevsrv01' }, { id: 'bpreview1' }] });
  });

  it("ignores what the limit doesn't apply to: a monitor, a terminal session's tasks, an ambient task, an agent", () => {
    const tasks = [
      shell({ id: 'bmon00001', kind: 'monitor', toolUseId: 'toolu_monitor', title: 'Watch the staging deploy' }),   // a Monitor tool's: no Bash call
      shell({ id: 'bdisk0001', source: 'disk' }),
      shell({ id: 'bamb00001', ambient: true }),
      shell({ id: 'agent-1', kind: 'agent', wireType: 'local_agent' }),
    ];
    expect(pickLimitNotice({ tasks, calls, now: NOW })).toBeUndefined();
  });
});

// ---- the session summary's copy (SessionSummary.backgroundLimit: main's, for the phone's Inbox deck) ----------------------

describe("the summary's copy of the notice", () => {
  const calls = indexBashCalls([
    bash('toolu_dev', { command: 'npm run dev', description: 'Start the dev server', run_in_background: true },
      { text: '', isError: false, structured: { stdout: '', stderr: '', backgroundTaskId: 'bdevsrv01' } }),
    bash('toolu_prev', { command: 'npm run preview', description: 'Serve the preview build', run_in_background: true },
      { text: '', isError: false, structured: { stdout: '', stderr: '', backgroundTaskId: 'bpreview1' } }),
  ]);
  const preview = (o: Partial<BackgroundTask> = {}) =>
    shell({ id: 'bpreview1', toolUseId: 'toolu_prev', title: 'Serve the preview build', status: 'stopped', stopReason: 'time_limit', startedAt: NOW - 60 * MIN, endedAt: NOW - 30 * MIN, ...o });
  const clock = (ms: number) => `@${(ms - NOW) / MIN}`;

  it('soon: the name, the command, the whole estimate, and the soon edge as when it began — and nothing that moves with the clock', () => {
    const soon = summaryLimit([shell()], calls, NOW)!;
    expect(soon).toEqual({
      state: 'soon', taskId: 'bdevsrv01', name: { title: 'The dev server', phrase: 'the dev server', mono: false }, command: 'npm run dev',
      stopAt: NOW + 5 * MIN, startAt: NOW - 25 * MIN, timeoutMs: 30 * MIN, fromCall: false, moved: false, at: NOW + 5 * MIN - LIMIT_SOON_MS,
    });
    // The same summary a minute later: byte-identical, so main sends nothing new until an edge.
    expect(summaryLimit([shell()], calls, NOW + MIN)).toEqual(soon);
    // The words, on the reader's own clock.
    expect(summaryLimitTitle(soon, NOW)).toBe('The dev server stops in about 5 min');
    expect(summaryLimitTitle(soon, NOW + 3 * MIN)).toBe('The dev server stops in about 2 min');
    expect(summaryLimitTitle(soon, NOW + 6 * MIN)).toBe('The dev server may stop any moment');
    expect(summaryLimitLine(soon, NOW)).toBe('The dev server stops in about 5 min');
    expect(summaryEstimate(soon)).toEqual(limitEstimate(shell(), bashCallOf(shell(), calls)));
    // 5 minutes past the estimate it steps aside, as the notice does, even before the summary that says so.
    expect(summaryLimitShown(soon, NOW + 5 * MIN + LIMIT_OVERDUE_MS - 1)).toBe(true);
    expect(summaryLimitShown(soon, NOW + 5 * MIN + LIMIT_OVERDUE_MS)).toBe(false);
    expect(summaryLimit([shell({ startedAt: NOW - 10 * MIN })], calls, NOW)).toBeUndefined();
  });

  it('stopped: no time at all but when it stopped; cleared once Claude starts the same command again', () => {
    const stopped = summaryLimit([preview()], calls, NOW)!;
    expect(stopped).toEqual({
      state: 'stopped', taskId: 'bpreview1', name: { title: 'The preview build', phrase: 'the preview build', mono: false }, command: 'npm run preview', at: NOW - 30 * MIN,
    });
    expect(summaryEstimate(stopped)).toBeUndefined();
    expect(summaryLimitTitle(stopped, NOW)).toBe('The preview build stopped at its time limit');
    expect(summaryLimitLine(stopped, NOW)).toBe('The preview build stopped');
    expect(summaryLimitShown(stopped, NOW + 24 * 60 * MIN)).toBe(true);
    expect(restartMessage(stopped.name, stopped.command)).toBe(restartMessage(limitName(preview(), bashCallOf(preview(), calls)), 'npm run preview'));
    const again = shell({ id: 'bpreview2', toolUseId: 'toolu_prev2', title: 'Serve the preview build', startedAt: NOW - MIN });
    const withAgain = indexBashCalls([
      bash('toolu_prev', { command: 'npm run preview', description: 'Serve the preview build' }, { text: '', isError: false, structured: { backgroundTaskId: 'bpreview1' } }),
      bash('toolu_prev2', { command: 'npm run preview', description: 'Serve the preview build', timeout: 7_200_000 }, { text: '', isError: false, structured: { backgroundTaskId: 'bpreview2' } }),
    ]);
    expect(summaryLimit([preview(), again], withAgain, NOW)).toBeUndefined();
  });

  it('several: every task it counts, how many stopped, the soonest estimate and the oldest wait', () => {
    const both = summaryLimit([shell(), preview()], calls, NOW)!;
    expect(both).toMatchObject({ state: 'several', taskId: 'bdevsrv01', taskIds: ['bdevsrv01', 'bpreview1'], stoppedCount: 1, stopAt: NOW + 5 * MIN, at: NOW - 30 * MIN });
    expect(summaryLimitTaskIds(both)).toEqual(['bdevsrv01', 'bpreview1']);
    expect(summaryLimitTitle(both, NOW)).toBe('2 background commands are at or near their time limit');
    const twoStopped = summaryLimit([preview(), preview({ id: 'bpreview9', toolUseId: 'toolu_x', title: 'Serve the docs', endedAt: NOW - 20 * MIN })], calls, NOW)!;
    expect(twoStopped).toMatchObject({ state: 'several', stoppedCount: 2, taskIds: ['bpreview9', 'bpreview1'] });
    expect(twoStopped.stopAt).toBeUndefined();
    expect(summaryLimitTitle(twoStopped, NOW)).toBe('2 background commands stopped at their time limit');
    // The shared title is the notice's own, word for word.
    expect(limitSeveralTitle(2, 0, { leftMs: 3 * MIN, due: false })).toBe('2 background commands stop in about 3 min');
    expect(limitSeveralTitle(2, 0, { leftMs: 0, due: true })).toBe('2 background commands may stop any moment');
  });

  it('names a command in mono when its description does not fit, and carries no command a terminal would refuse for length', () => {
    const plain = indexBashCalls([bash('toolu_dev', { command: 'npm run dev' }, { text: '', isError: false, structured: { backgroundTaskId: 'bdevsrv01' } })]);
    expect(summaryLimit([shell({ title: '' })], plain, NOW)).toMatchObject({ name: { title: 'npm run dev', mono: true }, command: 'npm run dev' });
    const long = `node scripts/serve.js ${'x'.repeat(TYPE_IN_MAX_CHARS)}`;
    const huge = indexBashCalls([bash('toolu_dev', { command: long, description: 'Start the dev server' }, { text: '', isError: false, structured: { backgroundTaskId: 'bdevsrv01' } })]);
    const limit = summaryLimit([shell()], huge, NOW)!;
    expect(limit.command).toBeUndefined();
    expect(limit.name.title).toBe('The dev server');
  });

  it("the edges main re-summarises at: each live command's soon edge and the end of its overdue window, never one in the past", () => {
    expect(limitEdges([shell({ startedAt: NOW - 10 * MIN })], calls, NOW)).toEqual([NOW + 15 * MIN, NOW + 20 * MIN + LIMIT_OVERDUE_MS]);
    expect(limitEdges([shell()], calls, NOW)).toEqual([NOW + 5 * MIN + LIMIT_OVERDUE_MS]);
    expect(limitEdges([preview(), shell({ id: 'bmon00001', kind: 'monitor', toolUseId: 'toolu_monitor' }), shell({ source: 'disk' })], calls, NOW)).toEqual([]);
    expect(limitEdges([shell({ startedAt: NOW - 10 * MIN })], calls, NOW, new Set(['bdevsrv01']))).toEqual([]);
  });

  it('leaves out a command handed to a terminal on the Mac, whatever its state; the rest are counted as before', () => {
    const handedOff = new Set(['bpreview1']);
    expect(summaryLimit([preview()], calls, NOW)).toMatchObject({ state: 'stopped', taskId: 'bpreview1' });
    expect(summaryLimit([preview()], calls, NOW, handedOff)).toBeUndefined();
    expect(summaryLimit([shell()], calls, NOW, new Set(['bdevsrv01']))).toBeUndefined();
    // Of two, the other alone: no longer several.
    expect(summaryLimit([shell(), preview()], calls, NOW, handedOff)).toEqual(summaryLimit([shell()], calls, NOW));
    expect(summaryLimit([shell(), preview()], calls, NOW, new Set())).toEqual(summaryLimit([shell(), preview()], calls, NOW));
  });

  it('is read leniently: unknown states, missing ids or names give nothing; unreadable optional fields are dropped', () => {
    const soon = summaryLimit([shell()], calls, NOW)!;
    expect(readSummaryLimit(JSON.parse(JSON.stringify(soon)))).toEqual(soon);
    expect(readSummaryLimit({ ...soon, futureField: { x: 1 } })).toEqual(soon);
    expect(readSummaryLimit({ ...soon, state: 'in-terminal' })).toBeUndefined();
    expect(readSummaryLimit({ ...soon, taskId: '' })).toBeUndefined();
    expect(readSummaryLimit({ ...soon, name: 'The dev server' })).toBeUndefined();
    expect(readSummaryLimit(undefined)).toBeUndefined();
    expect(readSummaryLimit([soon])).toBeUndefined();
    expect(readSummaryLimit({ state: 'stopped', taskId: 'b1', name: { title: 'X' }, at: 'soon', stopAt: 'later', taskIds: [1, 'b2'], stoppedCount: -1 }))
      .toEqual({ state: 'stopped', taskId: 'b1', name: { title: 'X', phrase: 'X', mono: false }, at: 0, taskIds: ['b2'] });
  });

  it("the words the phone reuses are the Mac's tooltips, unchanged", () => {
    const e = limitEstimate(shell(), bashCallOf(shell(), calls))!;
    expect(limitStopsAtText(e, clock)).toBe('Stops at about @5');
    expect(limitNoticeTip(e, clock).text).toBe(`Stops at about @5. ${LIMIT_ESTIMATE_NOTE}`);
    expect(limitBarTip(e, clock).detail).toBe(`${LIMIT_NOT_REPORTED} MuxCode's terminals have no limit.`);
  });
});
