// The Inbox deck's time-limit card (src/inbox/deck.ts; DESIGN §6.17, docs/REMOTE.md §7.1): a background command near or at its time
// limit, from the summary's `backgroundLimit` — the phone's card alone (the Mac's Mission Control keeps it off). The heads-up and the
// stop in one slot, after every request, limit and error; the Mac's words and estimate; the countdown in the kicker; what putting it
// away or asking leaves behind; the queue sheet's row; and the count the badge shows. Placeholder data only.

import { describe, expect, it } from 'vitest';

import { LIMIT_OVERDUE_MS, LIMIT_SOON_MS } from '@shared/agents/backgroundLimit';
import type { ChatItem } from '@shared/chat';
import { formatClock } from '@shared/format';
import { buildInbox, cardIdentity, limitKey } from '@shared/inbox/model';
import type { SessionBackgroundLimit, SessionSummary } from '@shared/models';

import {
  actionRecord, buildDeck, commandFor, confirmation, footerAction, isCountdown, kicker, queueModel, timeLimitCard, usageById, waitedText,
  type DeckInput,
} from '@mobile/inbox/deck';
import { createDeckMemory } from '@mobile/inbox/memory';

import { ACCOUNTS, CL, HARBOR, MIN, NOW, PROJECTS, SUMMARIES, USAGE, conversation, live, summary } from './story';

const NAME = { title: 'The dev server', phrase: 'the dev server', mono: false };
const SOON: SessionBackgroundLimit = {
  state: 'soon', taskId: 'bdevsrv01', name: NAME, command: 'npm run dev', stopAt: NOW + 5 * MIN, startAt: NOW - 25 * MIN, timeoutMs: 30 * MIN,
  fromCall: false, moved: false, at: NOW + 5 * MIN - LIMIT_SOON_MS,
};
const STOPPED: SessionBackgroundLimit = { state: 'stopped', taskId: 'bdevsrv01', name: NAME, command: 'npm run dev', at: NOW - 1 * MIN };
const MESSAGE = 'Start the dev server again: run `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.';

/** "Wire up the berth booking page": its only running work is the dev server, so without the card it would be a Running session. */
function berth(limit: SessionBackgroundLimit | undefined): SessionSummary {
  const s = summary(
    conversation('conv-berth', 'Wire up the berth booking page', HARBOR, { updatedAt: NOW - 5 * MIN }),
    limit?.state === 'stopped' ? 'idle' : 'running', CL.id,
    {
      branch: 'feat/berth-booking', backgroundTasks: { running: limit?.state === 'stopped' ? 0 : 1, total: 1 },
      activity: { kind: 'finished', text: 'finished', at: NOW - 5 * MIN }, live: live('conv-berth', CL.id, { phase: 'idle' }),
    },
  );
  return limit ? { ...s, backgroundLimit: limit } : s;
}

const input = (limit: SessionBackgroundLimit | undefined, o: Partial<DeckInput> = {}): DeckInput => ({
  summaries: [...SUMMARIES, berth(limit)], accounts: ACCOUNTS, usage: USAGE, answered: {}, dismissedErrors: new Set(), now: NOW, ...o,
});
const card = (deck: ReturnType<typeof buildDeck>) => deck.cards.find((c) => c.conversationId === 'conv-berth');

describe('the time-limit card in the deck', () => {
  it('needs the owner after every request, usage limit and error — the deck turns the switch on; the Mac does not', () => {
    const deck = buildDeck(input(SOON));
    expect(deck.cards.map((c) => c.kind)).toEqual(['permission', 'question', 'limit', 'error', 'timeLimit', 'review']);
    expect(deck.needs).toBe(5);
    // The desktop's own model on the same summaries, as Mission Control builds it: the session stays Running, and no card.
    const mac = buildInbox({ summaries: input(SOON).summaries, liveOverrides: {}, usage: usageById(USAGE), accounts: ACCOUNTS, dismissedErrors: new Set(), timeLimitCards: false, now: NOW });
    expect(mac.byId.get('conv-berth')).toMatchObject({ section: 'running', kind: 'running' });
    // With no time limit the session is Running on the phone too.
    expect(card(buildDeck(input(undefined)))).toBeUndefined();
  });

  it('the heads-up: "Needs you · Time limit", a countdown in the kicker, the estimate and its bar, and Let it stop', () => {
    const item = card(buildDeck(input(SOON)))!;
    expect(kicker(item)).toEqual({ text: 'Needs you · Time limit', tone: 'warning' });
    expect(isCountdown(item)).toBe(true);
    expect(waitedText(item, NOW)).toBe('≈ 5 min left');
    expect(waitedText(item, NOW + 6 * MIN)).toBe('May stop any moment');
    expect(timeLimitCard(item, { now: NOW })).toEqual({
      state: 'soon', tone: 'warning', title: 'The dev server stops in about 5 min', taskIds: ['bdevsrv01'], command: 'npm run dev', limitText: '≈ 30 min limit',
      bar: { fraction: 25 / 30, start: `started ${formatClock(NOW - 25 * MIN)}`, stop: `stops ≈ ${formatClock(NOW + 5 * MIN)}` },
      why: `An estimate: it started at ${formatClock(NOW - 25 * MIN)}, and Claude Code stops a background command after 30 minutes unless Claude set a longer timeout. Claude Code doesn't report the deadline.`,
      dismissLabel: 'Let it stop', dismissVerb: 'Left stopped', macLine: 'To keep it running, move it to a terminal on your Mac.',
    });
    // A shell is not an agent: the footer opens the session, never a wall that would draw nothing.
    expect(footerAction(item)).toEqual({ kind: 'open', label: 'Open session' });
    expect(footerAction(item, [])).toEqual({ kind: 'open', label: 'Open session' });
    // 5 minutes past the estimate the heads-up steps aside, on the phone's clock, before the Mac's next summary says so.
    expect(card(buildDeck(input(SOON, { now: NOW + 5 * MIN + LIMIT_OVERDUE_MS })))).toBeUndefined();
  });

  it('the stop takes the same slot: the exact message Ask sends, Leave it stopped, and the terminal named as the Mac\'s', () => {
    const soon = card(buildDeck(input(SOON)))!;
    const stop = card(buildDeck(input(STOPPED)))!;
    expect(cardIdentity(stop)).not.toBe(cardIdentity(soon));
    expect(isCountdown(stop)).toBe(false);
    expect(waitedText(stop, NOW)).toBe('Waiting 1m');
    expect(timeLimitCard(stop, { now: NOW })).toEqual({
      state: 'stopped', tone: 'neutral', title: 'The dev server stopped at its time limit', taskIds: ['bdevsrv01'], message: MESSAGE,
      dismissLabel: 'Leave it stopped', dismissVerb: 'Left stopped', macLine: 'Terminals have no limit: run it in one on your Mac.',
    });
  });

  it("takes the command from the card's own transcript when the summary carries none (one too long to send)", () => {
    const items: ChatItem[] = [{
      kind: 'tool_use', id: 'i-dev', toolUseId: 'toolu_dev', name: 'Bash', input: { command: 'npm run dev -- --port 5173', description: 'Start the dev server' },
      status: 'done', ts: NOW, segmentIndex: 0, result: { text: '', isError: false, structured: { backgroundTaskId: 'bdevsrv01' } },
    }];
    expect(commandFor(items, 'bdevsrv01')).toBe('npm run dev -- --port 5173');
    expect(commandFor(items, 'bother')).toBeUndefined();
    expect(commandFor(undefined, 'bdevsrv01')).toBeUndefined();
    const { command: _none, ...bare } = STOPPED;
    const item = card(buildDeck(input(bare)))!;
    expect(timeLimitCard(item, { now: NOW, command: 'npm run dev -- --port 5173' })?.message).toBe(
      'Start the dev server again: run `npm run dev -- --port 5173` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.',
    );
    expect(timeLimitCard(item, { now: NOW })?.message).toBe('Start the dev server again in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.');
  });

  it('several commands: one card that counts them, with Dismiss and the way to the session', () => {
    const several: SessionBackgroundLimit = { ...STOPPED, state: 'several', taskIds: ['bdevsrv01', 'bpreview1'], stoppedCount: 2 };
    const model = timeLimitCard(card(buildDeck(input(several)))!, { now: NOW })!;
    expect(model).toEqual({
      state: 'several', tone: 'neutral', title: '2 background commands stopped at their time limit', taskIds: ['bdevsrv01', 'bpreview1'],
      dismissLabel: 'Dismiss', dismissVerb: 'Dismissed', macLine: 'Terminals have no limit: run them in one on your Mac.',
    });
    const ahead: SessionBackgroundLimit = { ...SOON, state: 'several', taskIds: ['bdevsrv01', 'bwatch001'], stoppedCount: 0 };
    const aheadItem = card(buildDeck(input(ahead)))!;
    expect(timeLimitCard(aheadItem, { now: NOW })).toMatchObject({ tone: 'warning', title: '2 background commands stop in about 5 min', macLine: 'To keep them running, move them to a terminal on your Mac.' });
    expect(isCountdown(aheadItem)).toBe(true);
  });

  it('putting it away, or asking, is this phone\'s: the card leaves the deck and the badge, and the cleared list says which', () => {
    const memory = createDeckMemory({ now: () => NOW });
    const item = card(buildDeck(input(STOPPED)))!;
    memory.dismissLimits('conv-berth', ['bdevsrv01']);
    const after = buildDeck(input(STOPPED, { dismissedLimits: memory.get().dismissedLimits }));
    expect(card(after)).toBeUndefined();
    expect(after.needs).toBe(4);
    expect(memory.get().dismissedLimits.has(limitKey('conv-berth', 'bdevsrv01'))).toBe(true);
    const left = actionRecord(item, 'Left stopped');
    expect(left).toEqual({ conversationId: 'conv-berth', title: 'Wire up the berth booking page', verb: 'Left stopped' });
    expect(confirmation(left)).toEqual({ verb: 'Left stopped', title: 'Wire up the berth booking page', note: 'On this phone only' });
    expect(confirmation(actionRecord(item, 'Asked Claude'))).toEqual({ verb: 'Asked Claude', title: 'Wire up the berth booking page', note: 'Your Mac has it' });
    memory.record(actionRecord(item, 'Asked Claude'));
    expect(memory.today(NOW).map((e) => e.verb)).toEqual(['Asked Claude']);
  });

  it('the queue sheet lists it with the row words, a timer while it is ahead and a struck-through timer once it stopped', () => {
    const soon = queueModel(buildDeck(input(SOON)), undefined, { projects: PROJECTS, accounts: ACCOUNTS, usage: USAGE, now: NOW });
    const row = soon.needs.find((r) => r.id === 'conv-berth')!;
    expect(row).toMatchObject({
      kind: 'timeLimit', tone: 'warning', project: 'Harbor', limitState: 'soon', limitStopped: false, time: 'now',
      line: { verb: 'Time limit', tone: 'warning', text: 'The dev server stops in about 5 min', mono: false },
    });
    const stopped = queueModel(buildDeck(input(STOPPED)), 'conv-berth', { projects: PROJECTS, accounts: ACCOUNTS, usage: USAGE, now: NOW });
    expect(stopped.needs.find((r) => r.id === 'conv-berth')).toMatchObject({ limitState: 'stopped', limitStopped: true, time: 'On screen', line: { text: 'The dev server stopped' } });
    expect(stopped.subtitle).toBe('5 need you · 1 to review · oldest first');
  });
});
