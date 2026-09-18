// The filter and the two coalescers (docs/REMOTE.md §2.4 steps 1-2).

import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import type { LiveSessionState } from '@shared/models';
import {
  EventCoalescer, FLUSH_BACKOFF_MS, FLUSH_FOCUSED_MS, FLUSH_OTHER_MS, FLUSH_PAUSED_MS, ItemsCoalescer,
  coalesceKey, filterEvent, flushIntervalMs,
} from '@protocol/coalesce';
import type { SessionItemsEvent, Subscription } from '@protocol/coalesce';

const sub: Subscription = { focus: 'conv-1', also: ['conv-2'], cwds: ['/Users/alex/Projects/harbor'], terminals: ['term-mine'] };

const text = (id: string, body: string, streaming = true): ChatItem => ({
  kind: 'assistant_text', id, messageId: 'm1', text: body, streaming, ts: 1_000, segmentIndex: 0, parentToolUseId: null,
});
const items = (conversationId: string, list: ChatItem[], extra: Partial<SessionItemsEvent> = {}): SessionItemsEvent =>
  ({ type: 'session.items', conversationId, items: list, ...extra });
const live = (conversationId: string, phase: LiveSessionState['phase']): MuxEvent => ({
  type: 'session.state',
  state: { conversationId, phase, mode: 'chat', accountId: 'acct-1', permissionMode: 'default', pendingPermissions: [] },
});

describe('filterEvent', () => {
  it('drops the two events that mean nothing remotely', () => {
    expect(filterEvent({ type: 'menu', action: 'settings' }, sub)).toBeUndefined();
    expect(filterEvent({ type: 'login.changed', attempt: { attemptId: 'a1', configDir: '/Users/alex/.claude-tempo', state: 'awaiting_browser', url: 'https://claude.ai/x' } }, sub)).toBeUndefined();
  });

  it('scopes transcripts to the conversations this device asked for', () => {
    expect(filterEvent(items('conv-1', []), sub)).toBeDefined();
    expect(filterEvent(items('conv-2', []), sub)).toBeDefined();
    expect(filterEvent(items('conv-9', []), sub)).toBeUndefined();
    expect(filterEvent({ type: 'session.background', conversationId: 'conv-9', tasks: [] }, sub)).toBeUndefined();
  });

  it('scopes terminals to the ids this device opened and git to the cwds it watches', () => {
    expect(filterEvent({ type: 'terminal.data', terminalId: 'term-mine', data: 'x' }, sub)).toBeDefined();
    expect(filterEvent({ type: 'terminal.data', terminalId: 'term-theirs', data: 'x' }, sub)).toBeUndefined();
    expect(filterEvent({ type: 'terminal.exit', terminalId: 'term-theirs', exitCode: 0 }, sub)).toBeUndefined();
    expect(filterEvent({ type: 'git.changed', cwd: '/Users/alex/Projects/harbor' }, sub)).toBeDefined();
    expect(filterEvent({ type: 'git.changed', cwd: '/Users/alex/Projects/tempo' }, sub)).toBeUndefined();
  });

  it('always sends session state and notices, whatever the subscription', () => {
    const none: Subscription = { focus: null };
    expect(filterEvent(live('conv-1', 'requires_action'), none)).toBeDefined();
    expect(filterEvent({ type: 'notice', level: 'error', message: 'A session stopped' }, none)).toBeDefined();
    expect(filterEvent({ type: 'summaries.changed', summaries: [] }, none)).toBeDefined();
  });

  it('under lowData keeps state and the focused transcript, and drops the bulk of it', () => {
    const low: Subscription = { ...sub, lowData: true };
    expect(filterEvent(live('conv-1', 'running'), low)).toBeDefined();
    expect(filterEvent(items('conv-1', []), low)).toBeDefined();
    expect(filterEvent(items('conv-2', []), low)).toBeUndefined();
    expect(filterEvent({ type: 'terminal.data', terminalId: 'term-mine', data: 'x' }, low)).toBeUndefined();
    expect(filterEvent({ type: 'session.background', conversationId: 'conv-1', tasks: [] }, low)).toBeUndefined();
  });
});

describe('ItemsCoalescer', () => {
  it('upserts by id and keeps the order items first appeared in', () => {
    const c = new ItemsCoalescer('conv-1');
    c.add(items('conv-1', [text('a', 'one'), text('b', 'two')]));
    c.add(items('conv-1', [text('a', 'one and a half')]));
    const flushed = c.flush();
    expect(flushed?.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(flushed?.items[0]).toEqual(text('a', 'one and a half'));
    expect(c.flush()).toBeUndefined();
  });

  it('folds removals in first and never reorders', () => {
    const c = new ItemsCoalescer('conv-1');
    c.add(items('conv-1', [text('a', 'one'), text('b', 'two')]));
    c.add(items('conv-1', [], { removedIds: ['a'] }));
    const flushed = c.flush();
    expect(flushed?.items.map((i) => i.id)).toEqual(['b']);
    expect(flushed?.removedIds).toEqual(['a']);
  });

  it('treats a re-added item as an item, not a removal', () => {
    const c = new ItemsCoalescer('conv-1');
    c.add(items('conv-1', [], { removedIds: ['a'] }));
    c.add(items('conv-1', [text('a', 'back')]));
    const flushed = c.flush();
    expect(flushed?.removedIds).toBeUndefined();
    expect(flushed?.items.map((i) => i.id)).toEqual(['a']);
  });

  it('treats a reset as a barrier: pending items go, its own earlier stays', () => {
    const c = new ItemsCoalescer('conv-1');
    c.add(items('conv-1', [text('a', 'one')], { removedIds: ['old'] }));
    c.add(items('conv-1', [text('z', 'fresh')], { reset: true, earlier: { count: 12, messages: 3, taskItems: [] } }));
    const flushed = c.flush();
    expect(flushed).toEqual(items('conv-1', [text('z', 'fresh')], { reset: true, earlier: { count: 12, messages: 3, taskItems: [] } }));
    expect(flushed?.removedIds).toBeUndefined();
  });

  it('gives up rather than grow without bound', () => {
    const c = new ItemsCoalescer('conv-1', 3);
    for (let i = 0; i < 4; i += 1) c.add(items('conv-1', [text(`i${i}`, 'x')]));
    expect(c.overflowed).toBe(true);
  });
});

describe('EventCoalescer', () => {
  it('keeps the newest state per conversation and replaces list events by type', () => {
    const c = new EventCoalescer();
    c.add(live('conv-1', 'running'));
    c.add(live('conv-1', 'requires_action'));
    c.add(live('conv-2', 'idle'));
    c.add({ type: 'summaries.changed', summaries: [] });
    c.add({ type: 'summaries.changed', summaries: [] });
    const out = c.flush();
    expect(out).toHaveLength(3);
    const states = out.filter((e): e is Extract<MuxEvent, { type: 'session.state' }> => e.type === 'session.state');
    expect(states.map((e) => `${e.state.conversationId}:${e.state.phase}`)).toEqual(['conv-1:requires_action', 'conv-2:idle']);
  });

  it('concatenates terminal bytes per terminal', () => {
    const c = new EventCoalescer();
    c.add({ type: 'terminal.data', terminalId: 'term-mine', data: 'ls' });
    c.add({ type: 'terminal.data', terminalId: 'term-mine', data: ' -la\r\n' });
    c.add({ type: 'terminal.data', terminalId: 'term-other', data: 'htop' });
    const out = c.flush();
    expect(out).toEqual([
      { type: 'terminal.data', terminalId: 'term-mine', data: 'ls -la\r\n' },
      { type: 'terminal.data', terminalId: 'term-other', data: 'htop' },
    ]);
  });

  it('never merges a notice or an activity entry away', () => {
    const c = new EventCoalescer();
    c.add({ type: 'notice', level: 'warn', message: 'first' });
    c.add({ type: 'notice', level: 'warn', message: 'second' });
    expect(c.flush()).toHaveLength(2);
  });

  it('flushes the lanes that may not wait before the ones that may', () => {
    const c = new EventCoalescer();
    c.add(items('conv-1', [text('a', 'streaming text')]));
    c.add({ type: 'terminal.data', terminalId: 'term-mine', data: 'x' });
    c.add(live('conv-1', 'requires_action'));
    expect(c.flush().map((e) => e.type)).toEqual(['session.state', 'session.items', 'terminal.data']);
  });

  it('merges session.items through one coalescer per conversation', () => {
    const c = new EventCoalescer();
    c.add(items('conv-1', [text('a', 'one')]));
    c.add(items('conv-1', [text('a', 'one two')]));
    c.add(items('conv-2', [text('b', 'other')]));
    const out = c.flush();
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual(items('conv-1', [text('a', 'one two')]));
  });

  it('asks for a resync instead of holding an unbounded queue, and stops merging until it is sent', () => {
    const c = new EventCoalescer(2);
    for (let i = 0; i < 5; i += 1) c.add(items('conv-1', [text(`i${i}`, 'x')]));
    expect(c.flush()).toEqual([]);
    expect(c.takeResyncs()).toEqual(['conv-1']);
    expect(c.takeResyncs()).toEqual([]);
    // Once the resync is on its way, the conversation streams again; the phone's re-open is what is authoritative.
    c.add(items('conv-1', [text('after', 'again')]));
    expect(c.flush()).toEqual([items('conv-1', [text('after', 'again')])]);
  });

  it('keys events the way a caller can predict', () => {
    expect(coalesceKey(items('conv-1', []), 0)).toBe('session.items:conv-1');
    expect(coalesceKey(live('conv-1', 'idle'), 0)).toBe('session.state:conv-1');
    expect(coalesceKey({ type: 'git.changed', cwd: '/Users/alex/Projects/harbor' }, 0)).toBe('git.changed:/Users/alex/Projects/harbor');
    expect(coalesceKey({ type: 'notice', level: 'info', message: 'x' }, 7)).toBe('notice#7');
    expect(coalesceKey({ type: 'accounts.changed', accounts: [] }, 0)).toBe('accounts.changed');
  });
});

describe('flush cadence', () => {
  it('is 8 fps on the focused conversation, a second elsewhere, and nothing while backgrounded', () => {
    expect(flushIntervalMs({ focused: true })).toBe(FLUSH_FOCUSED_MS);
    expect(flushIntervalMs({ focused: false })).toBe(FLUSH_OTHER_MS);
    expect(flushIntervalMs({ focused: true, strained: true })).toBe(FLUSH_BACKOFF_MS);
    expect(flushIntervalMs({ focused: true, backgrounded: true })).toBe(FLUSH_PAUSED_MS);
  });
});
