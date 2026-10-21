// The filter and the two coalescers (docs/REMOTE.md §2.4 steps 1-2).

import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import type { LiveSessionState } from '@shared/models';
import {
  EventCoalescer, FLUSH_BACKOFF_MS, FLUSH_FOCUSED_MS, FLUSH_LIVE_MS, FLUSH_OTHER_MS, FLUSH_PAUSED_MS, ItemsCoalescer,
  coalesceKey, filterEvent, flushIntervalFor,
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
  it('drops the events that mean nothing remotely: a menu click, a notification clicked on the Mac, a sign-in URL', () => {
    expect(filterEvent({ type: 'menu', action: 'settings' }, sub)).toBeUndefined();
    expect(filterEvent({ type: 'session.open', conversationId: 'conv-1' }, sub)).toBeUndefined();
    expect(filterEvent({ type: 'routines.open' }, sub)).toBeUndefined();
    expect(filterEvent({ type: 'login.changed', attempt: { attemptId: 'a1', configDir: '/Users/alex/.claude-tempo', state: 'awaiting_browser', url: 'https://claude.ai/x' } }, sub)).toBeUndefined();
  });

  it("keeps the session windows' arrangement and one window's word to the others on the Mac (ARCHITECTURE §5.10)", () => {
    const events: MuxEvent[] = [
      { type: 'windows.changed', popped: ['conv-1'], handover: [], projects: [] },
      { type: 'window.navigate', hash: '#/s/conv-1/git' },
      { type: 'window.quitRefused', conversationId: 'conv-1' },
      { type: 'settings.changed', settings: {} as Extract<MuxEvent, { type: 'settings.changed' }>['settings'] },
    ];
    for (const e of events) {
      expect(filterEvent(e, sub), e.type).toBeUndefined();
      expect(filterEvent(e, { ...sub, lowData: true }), e.type).toBeUndefined();
    }
  });

  it('keeps computer control\'s helper, permissions and lock on the Mac (ARCHITECTURE §5.21)', () => {
    const e: MuxEvent = {
      type: 'computer.state',
      state: {
        included: true, enabled: true, setupDone: true, helper: { phase: 'ready' }, screenRecording: 'granted', accessibility: 'denied',
        muxcodeHolds: { screen: false, accessibility: false }, fuses: 'open',
      },
    };
    expect(filterEvent(e, sub)).toBeUndefined();
    expect(filterEvent(e, { ...sub, lowData: true })).toBeUndefined();
  });

  it('keeps the in-app browser on the Mac: its view, frames, cursor, favicons and activity never reach a device, lowData or not', () => {
    const browserEvents: MuxEvent[] = [
      { type: 'browser.view', view: { conversationId: 'conv-1', chrome: 'running', tabs: [], agentActive: false, follow: true, streaming: false } },
      { type: 'browser.frame', frame: { conversationId: 'conv-1', tabId: 't1', seq: 1, width: 2, height: 2, viewportWidth: 1, viewportHeight: 1, data: new Uint8Array(4) } },
      { type: 'browser.cursor', conversationId: 'conv-1', tabId: 't1', cursor: 'pointer' },
      { type: 'browser.favicon', conversationId: 'conv-1', tabId: 't1', favicon: 'data:image/png;base64,AAAA' },
      { type: 'browser.activity', activity: { conversationId: 'conv-1', tabs: 2, agentActive: true, agentTool: 'click', agentUrl: 'https://harbor.example.com/', waiting: false } },
    ];
    for (const e of browserEvents) {
      expect(filterEvent(e, sub), e.type).toBeUndefined();
      expect(filterEvent(e, { ...sub, lowData: true }), e.type).toBeUndefined();
      expect(filterEvent(e, { focus: 'conv-1', agents: ['conv-1'] }), e.type).toBeUndefined();
    }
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
    expect(filterEvent({ type: 'terminal.typedIn', terminalId: 'term-mine', typed: true }, sub)).toBeDefined();
    expect(filterEvent({ type: 'terminal.typedIn', terminalId: 'term-theirs', typed: true }, sub)).toBeUndefined();
    expect(filterEvent({ type: 'git.changed', cwd: '/Users/alex/Projects/harbor' }, sub)).toBeDefined();
    expect(filterEvent({ type: 'git.changed', cwd: '/Users/alex/Projects/tempo' }, sub)).toBeUndefined();
  });

  it("sends a summary's background time limit to every device, in low-data mode too: it is the deck's heads-up (REMOTE.md §7.1)", () => {
    const summaries = [{
      conversation: { id: 'conv-9', projectId: 'p', title: 'Harbor dev', cwd: '/Users/alex/Projects/harbor', createdAt: 1, updatedAt: 2, permissionMode: 'default', segments: [], origin: 'app' },
      status: 'running', backgroundLimit: { state: 'stopped', taskId: 'bdevsrv01', name: { title: 'The dev server', phrase: 'the dev server', mono: false }, at: 5 },
    }] as unknown as Extract<MuxEvent, { type: 'summaries.changed' }>['summaries'];
    const e: MuxEvent = { type: 'summaries.changed', summaries };
    expect(filterEvent(e, { focus: null })).toEqual(e);
    expect(filterEvent(e, { focus: null, lowData: true })).toEqual(e);
    const c = new EventCoalescer();
    c.add({ type: 'summaries.changed', summaries: [] });
    c.add(e);
    expect(c.flush()).toEqual([e]);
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

  it('sends live agent activity only for the conversations a device names in `agents`, never under lowData', () => {
    const activity = (conversationId: string): MuxEvent => ({ type: 'session.agentActivity', conversationId, agents: [] });
    // Focused or warm is not asking for it: a Mac window's Agents tab is what produces it, and the phone may be on the transcript.
    expect(filterEvent(activity('conv-1'), sub)).toBeUndefined();
    expect(filterEvent(activity('conv-2'), sub)).toBeUndefined();
    const watching: Subscription = { ...sub, agents: ['conv-1'] };
    expect(filterEvent(activity('conv-1'), watching)).toBeDefined();
    expect(filterEvent(activity('conv-2'), watching)).toBeUndefined();
    expect(filterEvent(activity('conv-9'), { focus: null, agents: ['conv-9'] })).toBeDefined();
    expect(filterEvent(activity('conv-1'), { ...watching, lowData: true })).toBeUndefined();
    // Replace semantics: the newest list for a conversation is all a device needs, on the bulk lane beside the task list.
    expect(coalesceKey(activity('conv-1'), 1)).toBe(coalesceKey(activity('conv-1'), 2));
    expect(coalesceKey(activity('conv-1'), 1)).not.toBe(coalesceKey(activity('conv-2'), 1));
    const c = new EventCoalescer();
    const first: MuxEvent = { type: 'session.agentActivity', conversationId: 'conv-1', agents: [] };
    const second: MuxEvent = { type: 'session.agentActivity', conversationId: 'conv-1', agents: [{ agentId: 'a1', state: 'thinking', recent: [], updatedAt: 1 }] };
    c.add(first);
    c.add(second);
    expect(c.flush(['bulk'])).toEqual([second]);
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

  it('a merged terminal chunk carries the later offset: it ends where the later chunk ends (ARCHITECTURE §4)', () => {
    const c = new EventCoalescer();
    c.add({ type: 'terminal.data', terminalId: 'term-mine', data: 'ls', offset: 102 });
    c.add({ type: 'terminal.data', terminalId: 'term-mine', data: ' -la\r\n', offset: 108 });
    c.add({ type: 'terminal.data', terminalId: 'term-other', data: 'htop', offset: 4 });
    expect(c.flush()).toEqual([
      { type: 'terminal.data', terminalId: 'term-mine', data: 'ls -la\r\n', offset: 108 },
      { type: 'terminal.data', terminalId: 'term-other', data: 'htop', offset: 4 },
    ]);
    // A chunk with no offset never passes off the earlier chunk's as its own end.
    c.add({ type: 'terminal.data', terminalId: 'term-mine', data: 'a', offset: 1 });
    c.add({ type: 'terminal.data', terminalId: 'term-mine', data: 'b' });
    const [merged] = c.flush();
    expect(merged).toEqual({ type: 'terminal.data', terminalId: 'term-mine', data: 'ab' });
    expect(merged && 'offset' in merged).toBe(false);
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
  it('paces the stream lanes by the focus: 8 fps on the focused conversation, a second elsewhere, nothing while backgrounded', () => {
    expect(flushIntervalFor('bulk', { focused: true })).toBe(FLUSH_FOCUSED_MS);
    expect(flushIntervalFor('bulk', { focused: false })).toBe(FLUSH_OTHER_MS);
    expect(flushIntervalFor('term', { focused: false })).toBe(FLUSH_OTHER_MS);
    expect(flushIntervalFor('bulk', { focused: true, backgrounded: true })).toBe(FLUSH_PAUSED_MS);
  });

  it('gives the live lane its own clock, whatever is on screen — the Sessions list is the screen with no focus', () => {
    expect(flushIntervalFor('live', { focused: false })).toBe(FLUSH_LIVE_MS);
    expect(flushIntervalFor('live', { focused: true })).toBe(FLUSH_LIVE_MS);
    // A backgrounded phone still gets its badges and lists: only bulk and term stop.
    expect(flushIntervalFor('live', { focused: false, backgrounded: true })).toBe(FLUSH_LIVE_MS);
    // A resync must not wait behind the transcript it invalidates.
    expect(flushIntervalFor('ctrl', { focused: false })).toBe(FLUSH_LIVE_MS);
    expect(flushIntervalFor('rpc', { focused: false })).toBe(FLUSH_LIVE_MS);
  });

  it('treats strain as a floor, never a speed-up', () => {
    // The bug this replaced: applied as an override, 500 ms made a congested link update the Sessions list twice as fast (1000 -> 500)
    // as an idle one, so the branch named "backoff" was the fastest cadence a list-watching phone could obtain.
    expect(flushIntervalFor('bulk', { focused: false, strained: true })).toBe(FLUSH_OTHER_MS);
    expect(flushIntervalFor('bulk', { focused: true, strained: true })).toBe(FLUSH_BACKOFF_MS);
    expect(flushIntervalFor('live', { focused: false, strained: true })).toBe(FLUSH_BACKOFF_MS);
    // Backgrounded still wins outright for the stream lanes: a floor cannot restart a lane that must not flush.
    expect(flushIntervalFor('bulk', { focused: true, backgrounded: true, strained: true })).toBe(FLUSH_PAUSED_MS);
  });
});

describe('a lane-filtered flush', () => {
  const state = (conversationId: string): MuxEvent =>
    ({ type: 'session.state', state: { conversationId, phase: 'running' } as unknown as LiveSessionState });
  const items = (conversationId: string): MuxEvent =>
    ({ type: 'session.items', conversationId, items: [text('i1', 'hello')] } as SessionItemsEvent);

  it('returns only the lanes asked for and leaves the rest pending', () => {
    const c = new EventCoalescer();
    c.add(state('conv-1'));
    c.add(items('conv-1'));

    const live = c.flush(['live']);
    expect(live.map((e) => e.type)).toEqual(['session.state']);
    // The transcript is untouched, not re-queued: taking it out and putting it back would re-run the overflow test against the
    // merged set and ask for a resync nothing needed.
    const bulk = c.flush(['bulk', 'term']);
    expect(bulk.map((e) => e.type)).toEqual(['session.items']);
    expect(c.flush()).toEqual([]);
  });

  it('with no argument it still drains everything, in lane order', () => {
    const c = new EventCoalescer();
    c.add(items('conv-1'));
    c.add(state('conv-1'));
    expect(c.flush().map((e) => e.type)).toEqual(['session.state', 'session.items']);
  });

  it('resyncsPending answers without walking a map', () => {
    const c = new EventCoalescer(1);
    expect(c.resyncsPending).toBe(false);
    c.add(items('conv-1'));
    c.add({ type: 'session.items', conversationId: 'conv-1', items: [text('i2', 'b'), text('i3', 'c')] } as SessionItemsEvent);
    expect(c.resyncsPending).toBe(true);
    expect(c.takeResyncs()).toEqual(['conv-1']);
    expect(c.resyncsPending).toBe(false);
  });
});
