// @vitest-environment jsdom
// Long conversations load newest page first (conversations.open `limit`, loadEarlier, "Load earlier messages") and retracted output
// leaves the transcript (session.items removedIds). ARCHITECTURE §3, §4. Placeholder data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { EarlierHistory } from '@shared/ipc';
import type { Conversation, LiveSessionState } from '@shared/models';
import { HISTORY_PAGE_ITEMS } from '@shared/transcript/window';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { Transcript } from '../../../../src/renderer/src/components/session/chat/Transcript';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import {
  countMessages, ensureSessionEvents, removeItems, sessionTasks, useSessionStore,
} from '../../../../src/renderer/src/state/sessionStore';
import { HARBOR, installDomShims, resetSessionStore, seedAccounts, text, tool, user } from './fixtures';

beforeAll(installDomShims);
beforeEach(() => {
  resetSessionStore();
  seedAccounts();
  ensureSessionEvents();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CONV = 'conv-long';
const conversation: Conversation = {
  id: CONV, projectId: 'proj-harbor', title: 'Long session', cwd: HARBOR, createdAt: 0, updatedAt: 0, permissionMode: 'default', segments: [], origin: 'app',
};
const live: LiveSessionState = { conversationId: CONV, phase: 'idle', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: [] };
const ids = (items: ChatItem[]) => items.map((i) => i.id);
const entry = () => useSessionStore.getState().sessions[CONV]!;

const todo = tool('todo', 'TodoWrite', { todos: [{ content: 'Plan the layout', status: 'completed' }, { content: 'Build it', status: 'in_progress' }] });
const earlier: EarlierHistory = { count: 40, messages: 25, taskItems: [todo] };

describe('sessionStore: history windows', () => {
  it('opens the newest page with a limit, counts earlier messages and keeps their task state', async () => {
    const page = [user('p1', 'Next step'), text('p2', 'On it.')];
    const open = vi.spyOn(api.conversations, 'open').mockResolvedValue({ conversation, items: page, live, earlier });
    await useSessionStore.getState().open(CONV);
    expect(open).toHaveBeenCalledWith(CONV, { limit: HISTORY_PAGE_ITEMS });
    expect(entry()).toMatchObject({ status: 'ready', earlier, loadingEarlier: false });
    expect(countMessages(entry().items, entry().earlier)).toBe(27);
    expect(sessionTasks(entry().items, entry().earlier).map((t) => t.content)).toEqual(['Plan the layout', 'Build it']);
    expect(sessionTasks(entry().items, undefined)).toEqual([]);
  });

  it('while older history is not loaded, an update for an unknown older item is not appended; new items are', async () => {
    const page = [user('p1', 'Next step'), text('p2', 'On it.')];
    vi.spyOn(api.conversations, 'open').mockResolvedValue({ conversation, items: page, live, earlier });
    await useSessionStore.getState().open(CONV);
    const old = { ...tool('old', 'Bash', { command: 'npm test' }, 'error'), ts: 1 };
    const fresh = text('p3', 'Done.');
    act(() => emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [old, fresh] }));
    expect(ids(entry().items)).toEqual(['p1', 'p2', 'p3']);
  });

  it('loadEarlier prepends the page before the first item, drops duplicates and updates what is left', async () => {
    const page = [user('p1', 'Next step'), text('p2', 'On it.')];
    vi.spyOn(api.conversations, 'open').mockResolvedValue({ conversation, items: page, live, earlier });
    await useSessionStore.getState().open(CONV);
    const older = [user('o1', 'First'), text('o2', 'Hello.'), page[0]!];
    const load = vi.spyOn(api.conversations, 'loadEarlier').mockResolvedValueOnce({ items: older, earlier: { count: 10, messages: 5, taskItems: [] } });
    expect(await useSessionStore.getState().loadEarlier(CONV)).toBe(true);
    expect(load).toHaveBeenCalledWith(CONV, 'p1', HISTORY_PAGE_ITEMS);
    expect(ids(entry().items)).toEqual(['o1', 'o2', 'p1', 'p2']);
    expect(entry().index).toEqual({ o1: 0, o2: 1, p1: 2, p2: 3 });
    expect(entry().earlier).toEqual({ count: 10, messages: 5, taskItems: [] });

    load.mockResolvedValueOnce({ items: [user('z', 'Start')] });
    expect(await useSessionStore.getState().loadEarlier(CONV)).toBe(true);
    expect(entry().earlier).toBeUndefined();
    expect(await useSessionStore.getState().loadEarlier(CONV)).toBe(false);   // nothing left
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a reset from main (history re-read after a Claude terminal) replaces the items and takes its own earlier, also while open is in flight', async () => {
    vi.spyOn(api.conversations, 'open').mockResolvedValue({ conversation, items: [user('p1', 'Next step'), text('p2', 'On it.')], live });
    await useSessionStore.getState().open(CONV);
    expect(entry().earlier).toBeUndefined();
    const reread: EarlierHistory = { count: 120, messages: 60, taskItems: [todo] };
    act(() => emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [user('t1', 'Typed in the terminal'), text('t2', 'Done.')], reset: true, earlier: reread }));
    expect(ids(entry().items)).toEqual(['t1', 't2']);
    expect(entry().earlier).toEqual(reread);
    expect(countMessages(entry().items, entry().earlier)).toBe(62);
    act(() => emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [user('t3', 'All of it')], reset: true }));
    expect(ids(entry().items)).toEqual(['t3']);
    expect(entry().earlier).toBeUndefined();

    let resolve!: (v: Awaited<ReturnType<typeof api.conversations.open>>) => void;
    vi.spyOn(api.conversations, 'open').mockReturnValue(new Promise((r) => (resolve = r)));
    const opening = useSessionStore.getState().open(CONV, { force: true });
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [user('r1', 'Newest page')], reset: true, earlier: reread });
    resolve({ conversation, items: [user('old', 'Stale snapshot')], live });
    await opening;
    expect(ids(entry().items)).toEqual(['r1']);
    expect(entry().earlier).toEqual(reread);
  });

  it('a failed loadEarlier reports it and reopens the newest page', async () => {
    const open = vi.spyOn(api.conversations, 'open').mockResolvedValue({ conversation, items: [user('p1', 'x')], live, earlier });
    await useSessionStore.getState().open(CONV);
    vi.spyOn(api.conversations, 'loadEarlier').mockRejectedValue(new Error('This part of the conversation changed.'));
    const notice = vi.spyOn(useAppStore.getState(), 'pushNotice');
    expect(await useSessionStore.getState().loadEarlier(CONV)).toBe(false);
    expect(notice).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', message: "Couldn't load earlier messages" }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(entry().loadingEarlier).toBe(false);
  });
});

describe('sessionStore: retracted output (removedIds)', () => {
  it('removes items before applying the upsert, also for events that race conversations.open', async () => {
    expect(removeItems([user('a', 'x')], { a: 0 }, ['nope']).items).toHaveLength(1);
    let resolve!: (v: Awaited<ReturnType<typeof api.conversations.open>>) => void;
    vi.spyOn(api.conversations, 'open').mockReturnValue(new Promise((r) => (resolve = r)));
    const opening = useSessionStore.getState().open(CONV);
    // arrives while open is in flight: the refused text is replaced by the fallback's answer
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [text('msg_retry:0', 'The answer.')], removedIds: ['msg_refused:0', 'msg_refused:1'] });
    resolve({ conversation, items: [user('u1', 'Question'), text('msg_refused:0', 'Let me'), tool('msg_refused:1', 'Read', {})], live });
    await opening;
    expect(ids(entry().items)).toEqual(['u1', 'msg_retry:0']);
    expect(entry().index).toEqual({ u1: 0, 'msg_retry:0': 1 });

    act(() => emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [], removedIds: ['msg_retry:0'] }));
    expect(ids(entry().items)).toEqual(['u1']);
  });
});

describe('Transcript: Load earlier messages', () => {
  const withContext = (ui: React.ReactElement) => (
    <SessionChatProvider value={{ conversationId: CONV, cwd: HARBOR, userInitial: 'A', focusBanner: () => true }}>{ui}</SessionChatProvider>
  );
  function fakeLayout(scroller: HTMLElement) {
    let top = 0;
    const content = scroller.firstElementChild as HTMLElement;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => content.children.length * 100 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = Math.max(0, Math.min(v, content.children.length * 100 - 500))) });
  }
  const users = (n: number, from = 0): ChatItem[] => Array.from({ length: n }, (_, i) => user(`m${from + i}`, `Message ${from + i}`));

  it('shows once every loaded block is on screen, loads the older page and keeps the reader on the same message', async () => {
    let items = users(10, 100);
    let resolve!: (added: boolean) => void;
    const onLoadEarlier = vi.fn(() => new Promise<boolean>((r) => (resolve = r)));
    const { rerender } = render(withContext(<Transcript items={items} earlier={{ messages: 100, taskItems: [] }} onLoadEarlier={onLoadEarlier} />));
    const scroller = screen.getByTestId('transcript-scroll');
    fakeLayout(scroller);
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(screen.queryByRole('button', { name: /Show \d+ earlier/ })).toBeNull();
    const button = screen.getByTestId('load-earlier');
    expect(button.textContent).toBe('Load 100 earlier messages');
    await act(async () => fireEvent.click(button));
    expect(onLoadEarlier).toHaveBeenCalledOnce();
    rerender(withContext(<Transcript items={items} earlier={{ messages: 100, taskItems: [] }} onLoadEarlier={onLoadEarlier} loadingEarlier />));
    expect(screen.getByTestId('load-earlier').textContent).toBe('Loading earlier messages…');
    fireEvent.click(screen.getByTestId('load-earlier'));
    expect(onLoadEarlier).toHaveBeenCalledOnce();               // disabled while loading

    const before = scroller.scrollHeight;
    items = [...users(20, 80), ...items];
    await act(async () => {
      rerender(withContext(<Transcript items={items} earlier={{ messages: 80, taskItems: [] }} onLoadEarlier={onLoadEarlier} />));
      resolve(true);
    });
    expect(screen.getByText('Message 80')).toBeTruthy();
    expect(screen.getByText('Message 109')).toBeTruthy();
    expect(scroller.scrollHeight - before).toBe(20 * 100);
    expect(scroller.scrollTop).toBe(20 * 100);                 // the message that was at the top stays there
    expect(screen.getByTestId('load-earlier').textContent).toBe('Load 80 earlier messages');
  });

  it('is absent without older history (or without a loader)', () => {
    render(withContext(<Transcript items={users(3)} />));
    expect(screen.queryByTestId('load-earlier')).toBeNull();
    cleanup();
    render(withContext(<Transcript items={users(3)} earlier={{ messages: 4, taskItems: [] }} />));
    expect(screen.queryByTestId('load-earlier')).toBeNull();
  });
});
