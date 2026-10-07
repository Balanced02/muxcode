// What the composer's one button does, and what happens to the message queue (ARCHITECTURE §5.8).
//
// The desktop expresses these as keystrokes; on a phone they are visible controls, so the rules are values rather than key
// handlers — and these are the assertions that keep "Send" from queueing when nothing is running, "Send now" from offering to send
// into a turn that has already ended (or a slash command, which the CLI never sends now), and Stop from sliding under a thumb.

import { describe, expect, it } from 'vitest';

import type { QueuedMessage } from '@shared/models';

import {
  ARCHIVED_MESSAGE, canInterrupt, canSend, canSendNow, canSendQueuedNow, composerPlaceholder, hasContent, isRunning, isSlashCommand,
  queueLine, queuedLabel, sendAction, sendBlocker, showsStop, takeBackDraft, turnControls, type ComposerConditions,
} from '@mobile/composer/queue';

const base: ComposerConditions = { connected: true, phase: 'idle', draft: '', attachments: [], queued: [] };
const queued = (o: Partial<QueuedMessage> = {}): QueuedMessage => ({ id: 'q1', text: 'Add the tests', ts: 1_000, ...o });

describe('sendBlocker', () => {
  it('names the connection first: everything else is a fact about a Mac the phone cannot reach', () => {
    expect(sendBlocker({ ...base, connected: false, phase: 'limited' })).toBe('Not connected to your Mac.');
  });

  it('names a limit, a switch and a start, and nothing else', () => {
    expect(sendBlocker({ ...base, phase: 'limited' })).toBe('This account has hit its limit. Continue on another account to carry on.');
    expect(sendBlocker({ ...base, phase: 'switching' })).toBe('Moving this session to another account…');
    expect(sendBlocker({ ...base, phase: 'starting' })).toBe('The session is starting…');
    expect(sendBlocker({ ...base, phase: 'running' })).toBeUndefined();
    expect(sendBlocker({ ...base, phase: 'requires_action' })).toBeUndefined();
    // A session with no process at all: sending is what starts one.
    expect(sendBlocker({ connected: true, draft: 'x' })).toBeUndefined();
  });

  it('refuses an archived session in the Mac\'s own words, before any round trip', () => {
    expect(sendBlocker({ ...base, archived: true })).toBe(ARCHIVED_MESSAGE);
    expect(ARCHIVED_MESSAGE).toBe('This session is archived. Restore it before using it again.');
  });

  it('puts the archive before the phase: a limited archived session must not be pointed at a switch that refuses too', () => {
    expect(sendBlocker({ ...base, archived: true, phase: 'limited' })).toBe(ARCHIVED_MESSAGE);
  });
});

describe('sendAction and canSend', () => {
  it('queues while a turn runs and sends otherwise', () => {
    expect(sendAction({ ...base, phase: 'running' })).toBe('queue');
    expect(sendAction(base)).toBe('send');
    expect(isRunning({ ...base, phase: 'running' })).toBe(true);
  });

  it('needs something to send: text, or at least one chip', () => {
    expect(hasContent({ ...base, draft: '   ' })).toBe(false);
    expect(hasContent({ ...base, draft: '   ', attachments: [{ path: 'src/app.ts', kind: 'file' }] })).toBe(true);
    expect(canSend({ ...base, draft: 'Fix the header' })).toBe(true);
    expect(canSend({ ...base, draft: '  ' })).toBe(false);
  });

  it('is off while a call is in flight, and while anything blocks it', () => {
    expect(canSend({ ...base, draft: 'x', busy: true })).toBe(false);
    expect(canSend({ ...base, draft: 'x', phase: 'limited' })).toBe(false);
    expect(canSend({ ...base, draft: 'x', connected: false })).toBe(false);
    expect(canSend({ ...base, draft: 'hi', archived: true })).toBe(false);
  });

  it('offers "send now" only with a running turn and something to send, and never for a slash command', () => {
    expect(canSendNow({ ...base, phase: 'running', draft: 'now please' })).toBe(true);
    expect(canSendNow({ ...base, phase: 'running', draft: '' })).toBe(false);
    expect(canSendNow({ ...base, phase: 'idle', draft: 'now please' })).toBe(false);
    expect(canSendNow({ ...base, phase: 'running', draft: '/compact keep the notes' })).toBe(false);
    expect(canSendNow({ ...base, phase: 'running', draft: '  /compact' })).toBe(false);
    expect(isSlashCommand('fix /etc/hosts')).toBe(false);
  });

  it('offers a plain stop whatever is typed — the owner may just want it to stop', () => {
    expect(canInterrupt({ ...base, phase: 'running', draft: '' })).toBe(true);
    expect(canInterrupt({ ...base, phase: 'idle', draft: '' })).toBe(false);
    expect(canInterrupt({ ...base, phase: 'running', connected: false })).toBe(false);
  });

  it('keeps Stop on the row (dimmed) while a send is in flight, next to Send, with Send now left of it', () => {
    const running: ComposerConditions = { ...base, phase: 'running' };
    expect(turnControls({ ...running, draft: 'now please' })).toEqual(['sendNow', 'stop']);
    expect(turnControls(running)).toEqual(['stop']);
    // In flight: Send now goes (nothing more to send), Stop stays where it was, only unpressable.
    expect(turnControls({ ...running, draft: 'now please', busy: true })).toEqual(['stop']);
    expect(showsStop({ ...running, busy: true })).toBe(true);
    expect(canInterrupt({ ...running, busy: true })).toBe(false);
    expect(turnControls(base)).toEqual([]);
    expect(turnControls({ ...running, connected: false })).toEqual([]);
  });
});

describe('the queue', () => {
  it('labels the message an older CLI\'s send now is already sending ahead of the rest', () => {
    expect(queuedLabel(queued())).toBe('Queued');
    expect(queuedLabel(queued({ interrupt: true }))).toBe('Next');
  });

  it('counts what is waiting, and says nothing when nothing is', () => {
    expect(queueLine([])).toBeUndefined();
    expect(queueLine(undefined)).toBeUndefined();
    expect(queueLine([queued()])).toBe('1 message waiting for this turn');
    expect(queueLine([queued(), queued({ id: 'q2' })])).toBe('2 messages waiting for this turn');
  });

  it('will not send a queued message ahead of itself, or once the turn has ended', () => {
    const running: ComposerConditions = { ...base, phase: 'running' };
    expect(canSendQueuedNow(running, queued())).toBe(true);
    expect(canSendQueuedNow(running, queued({ interrupt: true }))).toBe(false);
    expect(canSendQueuedNow(base, queued())).toBe(false);
    expect(canSendQueuedNow({ ...running, busy: true }, queued())).toBe(false);
    expect(canSendQueuedNow(running, queued({ text: '/compact' }))).toBe(false);   // a slash command waits for the turn
  });

  it('takes messages back after what is already typed, blank lines between, blanks dropped', () => {
    expect(takeBackDraft('', ['Add the tests'])).toBe('Add the tests');
    expect(takeBackDraft('and also', ['Add the tests', 'Then run them'])).toBe('and also\n\nAdd the tests\n\nThen run them');
    expect(takeBackDraft('  ', ['  ', 'Add the tests'])).toBe('Add the tests');
    expect(takeBackDraft('', [])).toBe('');
  });
});

describe('composerPlaceholder', () => {
  it('is where a blocked composer explains itself', () => {
    expect(composerPlaceholder({ ...base, connected: false })).toBe('Not connected to your Mac.');
    expect(composerPlaceholder({ ...base, phase: 'running' })).toBe('Claude is working — your message is queued…');
    expect(composerPlaceholder({ ...base, awaitingPermission: true })).toBe('Answer the request above, or send a message anyway…');
    expect(composerPlaceholder(base)).toBe('Ask Claude to change something…');
  });

  it('puts the block before the permission: a limited session cannot send either answer', () => {
    expect(composerPlaceholder({ ...base, phase: 'limited', awaitingPermission: true })).toContain('hit its limit');
  });

  // The whole point of the gate: the field is read-only and already says why, rather than taking a whole message and losing it
  // to a refusal on the round trip (docs/REMOTE.md §3.3).
  it('tells an archived session what to do about it instead of taking a message', () => {
    expect(composerPlaceholder({ ...base, archived: true })).toBe(ARCHIVED_MESSAGE);
  });
});
