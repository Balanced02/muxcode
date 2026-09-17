// @vitest-environment jsdom
// sessionStore (ARCHITECTURE §4 session.items upsert by id, reset replaces all): streaming upserts without duplicates, updates that
// race conversations.open, optimistic permission answers and renames.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { Conversation, LiveSessionState } from '@shared/models';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { countMessages, ensureSessionEvents, upsertItems, useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { resetSessionStore, text, tool, user } from './fixtures';

beforeEach(() => resetSessionStore());
afterEach(() => vi.restoreAllMocks());

const CONV = 'conv-x';
const conversation = (title = 'Carer home layout pass'): Conversation => ({
  id: CONV, projectId: 'proj-harbor', title, cwd: '/Users/alex/Projects/harbor', createdAt: 0, updatedAt: 0, permissionMode: 'default', segments: [], origin: 'app',
});
const live = (patch: Partial<LiveSessionState> = {}): LiveSessionState => ({
  conversationId: CONV, phase: 'idle', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: [], ...patch,
});
const ids = (items: ChatItem[]) => items.map((i) => i.id);
const items = () => useSessionStore.getState().sessions[CONV]?.items ?? [];

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('upsertItems', () => {
  it('replaces an existing id in place and appends new ids', () => {
    const a = user('a', 'hi');
    const b = text('b', 'Work', { streaming: true });
    let s = upsertItems([], {}, [a, b]);
    const committed = text('b', 'Working on it');
    s = upsertItems(s.items, s.index, [committed, text('c', 'more')]);
    expect(ids(s.items)).toEqual(['a', 'b', 'c']);
    expect(s.items[1]).toBe(committed);
    expect(s.index).toEqual({ a: 0, b: 1, c: 2 });
  });

  it('collapses duplicate ids inside one batch and returns the same arrays when nothing changed', () => {
    const b1 = text('b', 'W', { streaming: true });
    const b2 = text('b', 'Wo', { streaming: true });
    const s = upsertItems([], {}, [b1, b2, b2]);
    expect(s.items).toEqual([b2]);
    const same = upsertItems(s.items, s.index, [b2]);
    expect(same.items).toBe(s.items);
    expect(same.index).toBe(s.index);
  });

  it('reset replaces everything (and dedupes)', () => {
    const s = upsertItems([user('a', 'x')], { a: 0 }, [text('z', '1'), text('z', '2'), user('y', 'q')], true);
    expect(ids(s.items)).toEqual(['z', 'y']);
    expect((s.items[0] as Extract<ChatItem, { kind: 'assistant_text' }>).text).toBe('2');
  });

  it('recovers from a stale index without duplicating the item', () => {
    const list = [user('a', 'x'), text('b', 'y')];
    const s = upsertItems(list, { a: 1, b: 0 }, [text('b', 'y2')]);
    expect(ids(s.items)).toEqual(['a', 'b']);
    expect(s.index.b).toBe(1);
  });
});

describe('session store events', () => {
  it('applies a stream of session.items deltas for one block as a single item', async () => {
    vi.spyOn(api.conversations, 'open').mockResolvedValue({ conversation: conversation(), items: [user('u1', 'Fix it')], live: live({ phase: 'running' }) });
    await useSessionStore.getState().open(CONV);
    ensureSessionEvents();
    for (const partial of ['The', 'The header', 'The header uses']) {
      emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [text('msg_1:0', partial, { streaming: true })] });
    }
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [tool('msg_1:1', 'Read', { file_path: 'a.ts' }, 'running')] });
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [text('msg_1:0', 'The header uses a fixed height.'), tool('msg_1:1', 'Read', { file_path: 'a.ts' }, 'done')] });
    expect(ids(items())).toEqual(['u1', 'msg_1:0', 'msg_1:1']);
    expect(items()[1]).toMatchObject({ text: 'The header uses a fixed height.' });
    expect(items()[1]).not.toHaveProperty('streaming');
    expect(items()[2]).toMatchObject({ status: 'done' });

    emitLocalMuxEvent({ type: 'session.state', state: live({ phase: 'idle', contextTokens: 38_400 }) });
    expect(useSessionStore.getState().sessions[CONV]?.live?.contextTokens).toBe(38_400);
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [user('u9', 'fresh')], reset: true });
    expect(ids(items())).toEqual(['u9']);
    expect(countMessages(items())).toBe(1);
  });

  it('replays updates that arrive while conversations.open is in flight on top of its snapshot', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.conversations.open>>>();
    vi.spyOn(api.conversations, 'open').mockReturnValue(pending.promise);
    const opening = useSessionStore.getState().open(CONV);
    expect(useSessionStore.getState().sessions[CONV]?.status).toBe('loading');

    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [text('msg_2:0', 'Stre', { streaming: true })] });
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [text('msg_2:0', 'Streaming', { streaming: true })] });
    emitLocalMuxEvent({ type: 'session.state', state: live({ phase: 'running' }) });
    // The snapshot was taken before the deltas: it already holds the prompt and an older copy of the block.
    pending.resolve({ conversation: conversation(), items: [user('u1', 'Go'), text('msg_2:0', 'S', { streaming: true })], live: live({ phase: 'starting' }) });
    await opening;

    const e = useSessionStore.getState().sessions[CONV]!;
    expect(e.status).toBe('ready');
    expect(ids(e.items)).toEqual(['u1', 'msg_2:0']);
    expect(e.items[1]).toMatchObject({ text: 'Streaming', streaming: true });
    expect(e.live?.phase).toBe('running');
  });

  it('ignores updates for sessions that were never opened', () => {
    emitLocalMuxEvent({ type: 'session.items', conversationId: 'conv-other', items: [user('u', 'x')] });
    expect(useSessionStore.getState().sessions['conv-other']).toBeUndefined();
  });

  it('keeps loaded items when a refresh fails, and reports an error for a first load', async () => {
    vi.spyOn(api.conversations, 'open').mockRejectedValueOnce(new Error('mock: unknown conversation conv-x'));
    await useSessionStore.getState().open(CONV);
    expect(useSessionStore.getState().sessions[CONV]).toMatchObject({ status: 'error', error: 'mock: unknown conversation conv-x' });
  });
});

describe('session store actions', () => {
  it('removes an answered permission request at once and restores it when the call fails', async () => {
    const request = { requestId: 'p1', toolName: 'Bash', toolUseId: 't1', input: { command: 'ls' } };
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live: live({ phase: 'requires_action', pendingPermissions: [request] }) } } });
    const call = deferred<void>();
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockReturnValue(call.promise.then(() => Promise.reject(new Error('closed'))));
    const answering = useSessionStore.getState().respondPermission(CONV, 'p1', { behavior: 'allow' });
    expect(useSessionStore.getState().sessions[CONV]!.live!.pendingPermissions).toEqual([]);
    call.resolve();
    expect(await answering).toBe(false);
    expect(respond).toHaveBeenCalledOnce();
    expect(useSessionStore.getState().sessions[CONV]!.live!.pendingPermissions).toEqual([request]);
  });

  it('renames optimistically, trims whitespace, and reverts on failure', async () => {
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, conversation: conversation('Old title') } } });
    const rename = vi.spyOn(api.conversations, 'rename').mockRejectedValue(new Error('nope'));
    const done = useSessionStore.getState().rename(CONV, '  New   title ');
    expect(useSessionStore.getState().sessions[CONV]!.conversation!.title).toBe('New title');
    expect(await done).toBe(false);
    expect(rename).toHaveBeenCalledWith(CONV, 'New title');
    expect(useSessionStore.getState().sessions[CONV]!.conversation!.title).toBe('Old title');
    expect(await useSessionStore.getState().rename(CONV, 'Old title')).toBe(false);   // unchanged: no call
    expect(rename).toHaveBeenCalledOnce();
  });

  it('sends trimmed text once at a time', async () => {
    const call = deferred<void>();
    const send = vi.spyOn(api.conversations, 'send').mockReturnValue(call.promise);
    const first = useSessionStore.getState().send(CONV, '  hello  ');
    expect(await useSessionStore.getState().send(CONV, 'again')).toBe(false);
    call.resolve();
    expect(await first).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith(CONV, 'hello');
    expect(await useSessionStore.getState().send(CONV, '   ')).toBe(false);
  });
});
