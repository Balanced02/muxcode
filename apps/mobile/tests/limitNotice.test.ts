// The session screen's background time-limit notice (src/session/limitNotice.ts; DESIGN §6.17, the Mac's notice of DESIGN §6.1, TF 5.8):
// its states from the session's task list and Bash calls, over what main's summary names (its verdict over the whole transcript, also
// when the phone's 60-item window has lost the call), the estimate sheet's facts in the phone's clock format, what this phone put
// away, and the one thing it can do — ask Claude to start the command again with one ordinary send, "Queue it" while a turn runs and
// "Send" when none does, off with the composer's own reason when the session cannot send. Placeholder data only.

import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { indexBashCalls, readSummaryLimit, restartMessage, summaryLimit, type BashCallIndex } from '@shared/agents/backgroundLimit';
import type { ChatItem } from '@shared/chat';
import { formatClock } from '@shared/format';
import type { BackgroundTask } from '@shared/transcript/background';
import { historyWindow } from '@shared/transcript/window';
import { ARCHIVED_MESSAGE, type SessionBackgroundLimit } from '@shared/models';

import { buildDeck, timeLimitCard } from '@mobile/inbox/deck';
import { createDeckMemory, dismissedTaskIds } from '@mobile/inbox/memory';
import { OPEN_LIMIT } from '@mobile/session/dataStore';
import {
  MAC_MOVE_LINE, MAC_RUN_LINE, askBlocker, askSheetModel, createAskFlow, limitNoticeModel as noticeOf, summaryCall, turnHoldsMessage,
  type AskApi, type AskFlowState, type LimitNoticeInput,
} from '@mobile/session/limitNotice';

import { ACCOUNTS, CL, HARBOR, MIN, NOW, conversation, live, summary } from './story';

const OK = { enabled: true } as const;
const dev = (o: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id: 'bdevsrv01', kind: 'shell', wireType: 'local_bash', status: 'running', background: true, title: 'Start the dev server', source: 'live',
  toolUseId: 'toolu_dev', startedAt: NOW - 25 * MIN, ...o,
});
const stoppedDev = (o: Partial<BackgroundTask> = {}) => dev({ status: 'stopped', stopReason: 'time_limit', startedAt: NOW - 30 * MIN, endedAt: NOW, ...o });
const bash = (toolUseId: string, input: Record<string, unknown>, taskId: string): ChatItem => ({
  kind: 'tool_use', id: `i-${toolUseId}`, toolUseId, name: 'Bash', input, status: 'done', ts: NOW, segmentIndex: 0,
  result: { text: '', isError: false, structured: { stdout: '', stderr: '', backgroundTaskId: taskId } },
});
const ITEMS = [bash('toolu_dev', { command: 'npm run dev', description: 'Start the dev server', run_in_background: true }, 'bdevsrv01')];
const calls = indexBashCalls(ITEMS);
const none: ReadonlySet<string> = new Set();
const MESSAGE = 'Start the dev server again: run `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.';

/** What main's summary says, over every item it holds (`summaryLimit`, SessionManager's backgroundLimitOf), read as the phone reads it. */
const mainSays = (tasks: readonly BackgroundTask[], all: BashCallIndex, now: number, handedOff?: ReadonlySet<string>) =>
  readSummaryLimit(JSON.parse(JSON.stringify(summaryLimit(tasks, all, now, handedOff) ?? null)));

/** The notice where the phone's window holds every call main does, and the summary is main's at the same moment. */
const limitNoticeModel = (i: Omit<LimitNoticeInput, 'limit'> & { limit?: SessionBackgroundLimit }) =>
  noticeOf({ ...i, limit: 'limit' in i ? i.limit : i.tasks ? mainSays(i.tasks, i.calls, i.now) : undefined });

/** The phone's deck card for the same session, built from the same summary (src/inbox/deck.ts). */
function deckCard(limit: SessionBackgroundLimit | undefined, now: number) {
  const s = summary(conversation('conv-berth', 'Wire up the berth booking page', HARBOR), 'running', CL.id, {
    live: live('conv-berth', CL.id), backgroundTasks: { running: 1, total: 1 }, ...(limit ? { backgroundLimit: limit } : {}),
  });
  const item = buildDeck({ summaries: [s], accounts: ACCOUNTS, usage: [], answered: {}, dismissedErrors: new Set(), now }).cards.find((c) => c.kind === 'timeLimit');
  return item ? timeLimitCard(item, { now }) : undefined;
}

describe('the notice', () => {
  it('says nothing without a task list, or while the command is far from its estimate', () => {
    expect(limitNoticeModel({ tasks: undefined, calls, now: NOW, dismissed: none })).toBeUndefined();
    expect(limitNoticeModel({ tasks: [], calls, now: NOW, dismissed: none })).toBeUndefined();
    expect(limitNoticeModel({ tasks: [dev({ startedAt: NOW - 10 * MIN })], calls, now: NOW, dismissed: none })).toBeUndefined();
  });

  it("soon: the Mac's words, the command and its limit on the second line, and the ⓘ sheet with the times in the phone's clock format", () => {
    const n = limitNoticeModel({ tasks: [dev()], calls, now: NOW, dismissed: none })!;
    expect(n).toMatchObject({
      state: 'soon', tone: 'warning', taskIds: ['bdevsrv01'], title: 'The dev server stops in about 5 min', command: 'npm run dev', limitText: '≈ 30 min limit',
    });
    if (n.state !== 'soon') throw new Error('soon');
    expect(n.sheet).toEqual({
      title: `Stops at about ${formatClock(NOW + 5 * MIN)}`,
      subtitle: 'The dev server',
      note: "That's an estimate, not a deadline from Claude Code.",
      facts: [
        { key: 'Command', value: 'npm run dev', mono: true },
        { key: 'Started', value: formatClock(NOW - 25 * MIN) },
        { key: 'Limit', value: '≈ 30 min', note: 'Claude set no timeout' },
        { key: 'Stops', value: `≈ ${formatClock(NOW + 5 * MIN)}`, note: 'about 5 min from now' },
      ],
      detail: "Claude Code stops a background command 30 min after it starts, or at the timeout Claude asked for (2 h at most), and doesn't say when. Terminals in MuxCode have no limit.",
      mac: MAC_MOVE_LINE,
    });
    // The countdown follows the screen's own clock; past the estimate it may stop any moment, then steps aside until the stop.
    expect(limitNoticeModel({ tasks: [dev()], calls, now: NOW + 3 * MIN, dismissed: none })?.title).toBe('The dev server stops in about 2 min');
    const due = limitNoticeModel({ tasks: [dev()], calls, now: NOW + 6 * MIN, dismissed: none })!;
    expect(due.title).toBe('The dev server may stop any moment');
    if (due.state === 'soon') expect(due.sheet.facts.at(-1)).toMatchObject({ note: 'may stop any moment' });
    expect(limitNoticeModel({ tasks: [dev()], calls, now: NOW + 11 * MIN, dismissed: none })).toBeUndefined();
    // Also before the Mac's next summary says so: the summary from the heads-up still names it.
    expect(limitNoticeModel({ tasks: [dev()], calls, now: NOW + 11 * MIN, dismissed: none, limit: mainSays([dev()], calls, NOW) })).toBeUndefined();
  });

  it("names the Mac's terminal buttons as the Mac's, and draws none: a phone never opens a terminal", () => {
    expect(MAC_MOVE_LINE.strong).toBe('Move it to a terminal');
    expect(`${MAC_MOVE_LINE.lead}${MAC_MOVE_LINE.strong}${MAC_MOVE_LINE.tail}`).toBe("To keep it running with no limit, use Move it to a terminal on your Mac. This phone doesn't open terminals.");
    expect(MAC_RUN_LINE).toBe('Run it in a terminal on your Mac: no time limit there.');
  });

  it('stopped: neutral, no time at all, the exact restart message — and cleared when Claude starts the same command again', () => {
    const n = limitNoticeModel({ tasks: [stoppedDev()], calls, now: NOW, dismissed: none })!;
    expect(n).toMatchObject({ state: 'stopped', tone: 'neutral', title: 'The dev server stopped at its time limit', command: 'npm run dev', macLine: MAC_RUN_LINE });
    if (n.state !== 'stopped') throw new Error('stopped');
    expect(n.message).toBe(MESSAGE);
    expect(n.message).toBe(restartMessage(n.name, 'npm run dev'));
    const again = dev({ id: 'bdevsrv02', toolUseId: 'toolu_dev2', startedAt: NOW + MIN });
    const both = indexBashCalls([...ITEMS, bash('toolu_dev2', { command: 'npm run dev', description: 'Start the dev server', timeout: 7_200_000 }, 'bdevsrv02')]);
    expect(limitNoticeModel({ tasks: [stoppedDev(), again], calls: both, now: NOW + 2 * MIN, dismissed: none })).toBeUndefined();
    // Also while the summary that still names the stop is the latest the phone has.
    const stale = mainSays([stoppedDev()], calls, NOW);
    expect(limitNoticeModel({ tasks: [stoppedDev(), again], calls: both, now: NOW + 2 * MIN, dismissed: none, limit: stale })).toBeUndefined();
  });

  it('a command named by its own text is drawn in mono in the title and not repeated under it', () => {
    const plain = indexBashCalls([bash('toolu_dev', { command: 'npm run dev' }, 'bdevsrv01')]);
    const n = limitNoticeModel({ tasks: [dev({ title: '' })], calls: plain, now: NOW, dismissed: none })!;
    expect(n).toMatchObject({ state: 'soon', name: { title: 'npm run dev', mono: true }, verb: 'stops in about 5 min' });
    expect('command' in n ? n.command : undefined).toBeUndefined();
  });

  it('several at once: one line that counts them, ✕ only', () => {
    const build = dev({ id: 'bwatch001', toolUseId: 'toolu_watch', title: 'Watch the build', startedAt: NOW - 27 * MIN });
    const n = limitNoticeModel({ tasks: [dev(), build], calls, now: NOW, dismissed: none })!;
    expect(n).toEqual({ state: 'several', key: 'several:bwatch001,bdevsrv01', tone: 'warning', taskIds: ['bwatch001', 'bdevsrv01'], title: '2 background commands stop in about 3 min' });
  });

  it('a notice put away on this phone stays away, and only for that session; the deck shares the same set', () => {
    const memory = createDeckMemory({ now: () => NOW });
    memory.dismissLimits('conv-berth', ['bdevsrv01']);
    memory.dismissLimits('conv-berth', ['bdevsrv01']);
    expect([...memory.get().dismissedLimits]).toEqual(['conv-berth:bdevsrv01']);
    expect(limitNoticeModel({ tasks: [stoppedDev()], calls, now: NOW, dismissed: dismissedTaskIds(memory.get().dismissedLimits, 'conv-berth') })).toBeUndefined();
    expect(limitNoticeModel({ tasks: [stoppedDev()], calls, now: NOW, dismissed: dismissedTaskIds(memory.get().dismissedLimits, 'conv-tide') })?.state).toBe('stopped');
    // Let it stop puts away that command's stop too: one task id for both.
    expect(limitNoticeModel({ tasks: [dev()], calls, now: NOW, dismissed: new Set(['bdevsrv01']) })).toBeUndefined();
  });
});

describe("main's summary decides what there is to say", () => {
  const filler = (n: number): ChatItem[] =>
    Array.from({ length: n }, (_, k) => ({ kind: 'assistant_text', id: `a-${k}`, text: `Step ${k + 1}`, ts: NOW, segmentIndex: 0 }) as ChatItem);
  const T0 = NOW - 25 * MIN;
  const TWO_HOURS = bash('toolu_dev', { command: 'npm run dev', description: 'Start the dev server', run_in_background: true, timeout: 7_200_000 }, 'bdevsrv01');
  // Claude started the dev server with a 2-hour timeout of its own and went on working: 120 items later, the phone opens the session.
  const all = [TWO_HOURS, ...filler(120)];
  const window = historyWindow(all, all.length, OPEN_LIMIT).items;
  const devAt = (o: Partial<BackgroundTask> = {}) => dev({ startedAt: T0, ...o });

  it('a call older than the 60-item window: no false heads-up at 25 minutes, and the real one, from the call, at 1 h 55', () => {
    expect(window).toHaveLength(OPEN_LIMIT);
    const phone = indexBashCalls(window);
    expect(phone.byTaskId.size).toBe(0);
    const full = indexBashCalls(all);
    // 25 minutes in: main counts towards T0 + 2 h, so it says nothing — and nor does the phone, whose window alone would say 30 min.
    expect(mainSays([devAt()], full, NOW)).toBeUndefined();
    expect(noticeOf({ tasks: [devAt()], calls: phone, limit: mainSays([devAt()], full, NOW), now: NOW, dismissed: none })).toBeUndefined();

    // 1 h 55 in: main's heads-up, and the phone's notice reads the call main read — the command, the 2-hour limit Claude set.
    const at = T0 + 115 * MIN;
    const limit = mainSays([devAt()], full, at);
    expect(limit).toMatchObject({ state: 'soon', taskId: 'bdevsrv01', command: 'npm run dev', timeoutMs: 7_200_000, fromCall: true });
    const n = noticeOf({ tasks: [devAt()], calls: phone, limit, now: at, dismissed: none })!;
    expect(n).toMatchObject({ state: 'soon', title: 'The dev server stops in about 5 min', command: 'npm run dev', limitText: '≈ 2 h limit' });
    if (n.state !== 'soon') throw new Error('soon');
    expect(n.sheet.facts).toContainEqual({ key: 'Limit', value: '≈ 2 h', note: 'the timeout Claude set' });
    expect(n.sheet.title).toBe(`Stops at about ${formatClock(T0 + 120 * MIN)}`);
    // The deck's card for the same session says the same thing.
    expect(deckCard(limit, at)).toMatchObject({ state: 'soon', title: n.title, command: 'npm run dev', limitText: '≈ 2 h limit' });
  });

  it("the stop: the restart message names the command, as the deck card's does; Claude starting it again under another description clears it", () => {
    const stopped = devAt({ status: 'stopped', stopReason: 'time_limit', endedAt: T0 + 120 * MIN });
    const at = T0 + 121 * MIN;
    const limit = mainSays([stopped], indexBashCalls(all), at);
    const n = noticeOf({ tasks: [stopped], calls: indexBashCalls(window), limit, now: at, dismissed: none })!;
    expect(n).toMatchObject({ state: 'stopped', title: 'The dev server stopped at its time limit', command: 'npm run dev', message: MESSAGE });
    expect(deckCard(limit, at)?.message).toBe(MESSAGE);

    // Claude starts it again as "Restart the dev server with a 2 h timeout": main matches the command, and so does the phone — also
    // while it still holds the summary that named the stop.
    const again = dev({ id: 'bdevsrv02', toolUseId: 'toolu_dev2', title: 'Restart the dev server with a 2 h timeout', startedAt: at + MIN });
    const restart = bash('toolu_dev2', { command: 'npm run dev', description: 'Restart the dev server with a 2 h timeout', timeout: 7_200_000 }, 'bdevsrv02');
    const later = at + 2 * MIN;
    expect(mainSays([stopped, again], indexBashCalls([...all, restart]), later)).toBeUndefined();
    expect(noticeOf({ tasks: [stopped, again], calls: indexBashCalls([...window, restart]), limit, now: later, dismissed: none })).toBeUndefined();
  });

  it("names the command as main does when only the summary has its call, and says nothing of a command main does not name", () => {
    // The CLI's task title is only "Shell" here: without the call's description the phone alone would name it by its command.
    const shell = devAt({ title: 'Shell', status: 'stopped', stopReason: 'time_limit', endedAt: T0 + 120 * MIN });
    const limit = mainSays([shell], indexBashCalls(all), T0 + 121 * MIN)!;
    expect(limit.name).toEqual({ title: 'The dev server', phrase: 'the dev server', mono: false });
    const n = noticeOf({ tasks: [shell], calls: indexBashCalls(window), limit, now: T0 + 121 * MIN, dismissed: none })!;
    expect(n).toMatchObject({ name: limit.name, title: 'The dev server stopped at its time limit', message: MESSAGE });
    expect(summaryCall(shell, limit)).toEqual({ toolUseId: 'toolu_dev', command: 'npm run dev', taskId: 'bdevsrv01', moved: false });
    // A second stopped command the summary does not name (an older summary, or one main has nothing to say about): left out.
    const other = devAt({ id: 'bwatch001', toolUseId: 'toolu_watch', title: 'Watch the build', status: 'stopped', stopReason: 'time_limit', endedAt: T0 + 119 * MIN });
    expect(noticeOf({ tasks: [shell, other], calls: indexBashCalls(window), limit, now: T0 + 121 * MIN, dismissed: none })).toMatchObject({ state: 'stopped', taskIds: ['bdevsrv01'] });
    // No summary at all, or none with a time limit: nothing, whatever the phone's own list would say.
    expect(noticeOf({ tasks: [stoppedDev()], calls, limit: undefined, now: NOW, dismissed: none })).toBeUndefined();
  });

  it('a command the owner handed to a terminal on the Mac: main leaves it out, so neither the card nor the notice offers to start it again', () => {
    expect(limitNoticeModel({ tasks: [stoppedDev()], calls, now: NOW, dismissed: none })?.state).toBe('stopped');
    const limit = mainSays([stoppedDev()], calls, NOW, new Set(['bdevsrv01']));
    expect(limit).toBeUndefined();
    expect(deckCard(limit, NOW)).toBeUndefined();
    expect(noticeOf({ tasks: [stoppedDev()], calls, limit, now: NOW, dismissed: none })).toBeUndefined();
  });

  it('is announced once per state, by the key, and is no live region: the soon title changes every minute under the same key', () => {
    const titles = new Set<string>();
    const keys = new Set<string>();
    for (let t = NOW; t < NOW + 10 * MIN; t += 10_000) {
      const n = limitNoticeModel({ tasks: [dev()], calls, now: t, dismissed: none, limit: mainSays([dev()], calls, NOW) });
      if (!n) continue;
      titles.add(n.title);
      keys.add(n.key);
    }
    expect([...keys]).toEqual(['soon:bdevsrv01']);
    expect(titles.size).toBeGreaterThan(5);
    // TalkBack reads a polite live region again whenever text inside it changes: the notice announces itself by its key alone.
    const source = readFileSync(new URL('../src/session/BackgroundLimitNotice.tsx', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    expect(source).not.toMatch(/accessibilityLiveRegion/);
    expect(source.match(/announceForAccessibility\(/g)).toHaveLength(1);
  });
});

describe('asking Claude to start it again', () => {
  const sendOk = { enabled: true };

  it('reads Queue it while a turn holds the message — running, or paused on a permission request — and Send otherwise', () => {
    expect(turnHoldsMessage('running')).toBe(true);
    expect(turnHoldsMessage('requires_action')).toBe(true);
    expect(turnHoldsMessage('idle')).toBe(false);
    expect(turnHoldsMessage(undefined)).toBe(false);
    const queued = askSheetModel(MESSAGE, { connected: true, phase: 'running', send: sendOk });
    expect(queued).toEqual({
      title: 'Ask Claude to start it again', subtitle: 'Sends one message in this session.', section: 'Sends Claude this message', message: MESSAGE,
      sentence: 'Claude is working, so it waits in the queue and goes when this turn ends. Until then you can edit it or remove it from the queue.',
      confirmLabel: 'Queue it', enabled: true,
    });
    expect(askSheetModel(MESSAGE, { connected: true, phase: 'requires_action', send: sendOk }).confirmLabel).toBe('Queue it');
    const now = askSheetModel(MESSAGE, { connected: true, phase: 'idle', send: sendOk });
    expect(now).toMatchObject({ confirmLabel: 'Send', sentence: "Claude isn't working, so it goes now, as if you had typed it.", enabled: true });
    expect(askSheetModel(MESSAGE, { connected: true, send: sendOk }).confirmLabel).toBe('Send');
  });

  it("is off with the composer's own reason when the session cannot send, and with the Mac's policy sentence after those", () => {
    expect(askBlocker({ connected: false, phase: 'idle', send: sendOk })).toBe('Not connected to your Mac.');
    expect(askBlocker({ connected: true, archived: true, phase: 'limited', send: sendOk })).toBe(ARCHIVED_MESSAGE);
    expect(askBlocker({ connected: true, phase: 'limited', send: sendOk })).toBe('This account has hit its limit. Continue on another account to carry on.');
    expect(askBlocker({ connected: true, phase: 'switching', send: sendOk })).toBe('Moving this session to another account…');
    expect(askBlocker({ connected: true, phase: 'starting', send: sendOk })).toBe('The session is starting…');
    expect(askBlocker({ connected: true, phase: 'idle', send: { enabled: false, reason: 'A newer Mac refuses this.' } })).toBe('A newer Mac refuses this.');
    expect(askBlocker({ connected: true, phase: 'running', send: sendOk })).toBeUndefined();
    const off = askSheetModel(MESSAGE, { connected: true, phase: 'limited', send: OK });
    expect(off).toMatchObject({ enabled: false, reason: 'This account has hit its limit. Continue on another account to carry on.' });
  });

  function flowWith(send: AskApi['conversations']['send'], connected = true) {
    const asked: string[] = [];
    const states: AskFlowState[] = [];
    const flow = createAskFlow({
      api: () => (connected ? { conversations: { send } } : null),
      onAsked: (id, taskIds) => asked.push(`${id}:${taskIds.join(',')}`),
      onChange: (s) => states.push(s),
    });
    return { flow, asked, states };
  }

  it('sends one ordinary message — the session and the text, nothing else: never send-now — and puts the notice away on this phone', async () => {
    const send = vi.fn(async () => undefined);
    const { flow, asked } = flowWith(send);
    flow.open({ conversationId: 'conv-berth', taskIds: ['bdevsrv01'], message: MESSAGE });
    expect(send).not.toHaveBeenCalled();
    const call = flow.confirm();
    expect(flow.state().busy).toBe(true);
    await flow.confirm();   // a second tap while the first is in flight sends nothing
    expect(await call).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toEqual(['conv-berth', MESSAGE]);
    expect(asked).toEqual(['conv-berth:bdevsrv01']);
    expect(flow.state()).toEqual({ busy: false });
  });

  it('a refusal stays on the open sheet with its sentence, and the notice stays; with a blocker or no link nothing is sent', async () => {
    const send = vi.fn(async () => {
      throw new Error('This session is switching accounts');
    });
    const { flow, asked } = flowWith(send);
    flow.open({ conversationId: 'conv-berth', taskIds: ['bdevsrv01'], message: MESSAGE });
    expect(await flow.confirm()).toBe(false);
    expect(flow.state()).toMatchObject({ busy: false, problem: 'This session is switching accounts', open: { message: MESSAGE } });
    expect(asked).toEqual([]);
    expect(await flow.confirm('Not connected to your Mac.')).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    flow.close();
    expect(flow.state()).toEqual({ busy: false });

    const offline = flowWith(vi.fn(async () => undefined), false);
    offline.flow.open({ conversationId: 'conv-berth', taskIds: ['bdevsrv01'], message: MESSAGE });
    expect(await offline.flow.confirm()).toBe(false);
    expect(offline.flow.state().problem).toBe('Not connected to your Mac. Nothing was sent.');
  });

  it('the sheet cannot be closed out from under a send in flight, and keeps the message it opened with', async () => {
    let release!: () => void;
    const send = vi.fn(() => new Promise<void>((r) => (release = r)));
    const { flow } = flowWith(send);
    flow.open({ conversationId: 'conv-berth', taskIds: ['bdevsrv01'], message: MESSAGE });
    const call = flow.confirm();
    flow.close();
    flow.open({ conversationId: 'conv-berth', taskIds: ['bother'], message: 'something else' });
    expect(flow.state().open?.message).toBe(MESSAGE);
    release();
    await call;
    expect(send.mock.calls[0]).toEqual(['conv-berth', MESSAGE]);
  });
});
