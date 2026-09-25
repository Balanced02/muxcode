// @vitest-environment jsdom
// Keys typed into the in-app browser stay the browser's (ARCHITECTURE §5.19a, DESIGN §7; B3, B6): the shortcut registry stands down for
// ⌘[ anywhere in a browser surface and for ⌘F / ⌘K inside its page — before the repeat rule, so held keys reach it (C14) — type-to-focus
// treats the whole surface as a text field (the dock sits on the Chat tab), a page's dialog card is not a layer, the native menu's Close
// Tab closes the browser's tab (once), and the Agents monitor's Esc stands down. Plus the store's in-app-browser state and the cursor channel.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEscapeToClose } from '../../../../../src/renderer/src/components/session/agents/useEscapeToClose';
import { api } from '../../../../../src/renderer/src/lib/api';
import { onBrowserCursor, pushBrowserCursor } from '../../../../../src/renderer/src/lib/browserFrames';
import { activeBrowserSurface, registerBrowserSurface } from '../../../../../src/renderer/src/lib/browserSurfaces';
import { runMenuAction } from '../../../../../src/renderer/src/lib/menuActions';
import { parseHash } from '../../../../../src/renderer/src/lib/router';
import { handleShortcutEvent, inBrowserPage, inBrowserSurface, registerShortcutHandler } from '../../../../../src/renderer/src/lib/shortcuts';
import { shouldTypeToFocus, typeToFocusLayerOpen } from '../../../../../src/renderer/src/lib/typeToFocus';
import { fallbackView, useBrowserStore } from '../../../../../src/renderer/src/state/browserStore';
import { useUiStore } from '../../../../../src/renderer/src/state/uiStore';

const key = (k: string, o: Partial<KeyboardEventInit> = {}) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o });

/** A browser section with its address bar and its page sink, like BrowserView renders. */
function surfaceDom() {
  const section = document.createElement('section');
  section.setAttribute('data-browser-surface', '');
  section.innerHTML = '<input id="address" /><button id="back">Back</button><textarea id="sink" data-browser-page=""></textarea>';
  document.body.append(section);
  const $ = (id: string) => section.querySelector(`#${id}`) as HTMLElement;
  return { section, address: $('address'), back: $('back'), sink: $('sink') };
}
/** Dispatches `e` at `target` and reports whether the registry took it (it prevents what it handles). */
function dispatch(target: Element, e: KeyboardEvent): KeyboardEvent {
  Object.defineProperty(e, 'target', { value: target });
  handleShortcutEvent(e, true);
  return e;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/#/s/conv-a/chat');
  useUiStore.setState({ route: { name: 'session', conversationId: 'conv-a', tab: 'chat' } });
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

describe('the shortcut registry stands down for the browser', () => {
  it('⌘[ anywhere in a surface is the browser\'s; ⌘F and ⌘K only inside its page', () => {
    const { address, sink } = surfaceDom();
    expect(inBrowserSurface(address)).toBe(true);
    expect(inBrowserPage(address)).toBe(false);
    expect(inBrowserPage(sink)).toBe(true);

    const back = vi.fn(() => true);
    const offBack = registerShortcutHandler('back', back);
    const palette = vi.fn(() => true);
    const offPalette = registerShortcutHandler('palette', palette);
    try {
      expect(dispatch(address, key('[', { code: 'BracketLeft', metaKey: true })).defaultPrevented).toBe(false);
      expect(dispatch(sink, key('[', { code: 'BracketLeft', metaKey: true })).defaultPrevented).toBe(false);
      expect(back).not.toHaveBeenCalled();
      expect(dispatch(sink, key('k', { metaKey: true })).defaultPrevented).toBe(false);
      expect(palette).not.toHaveBeenCalled();
      // The address bar is not the page: ⌘K is MuxCode's palette there.
      expect(dispatch(address, key('k', { metaKey: true })).defaultPrevented).toBe(true);
      expect(palette).toHaveBeenCalledTimes(1);
      // Outside any surface ⌘[ is MuxCode's Back as always.
      const outside = document.createElement('button');
      document.body.append(outside);
      expect(dispatch(outside, key('[', { code: 'BracketLeft', metaKey: true })).defaultPrevented).toBe(true);
      expect(back).toHaveBeenCalledTimes(1);
    } finally {
      offBack();
      offPalette();
    }
  });

  it('stands down BEFORE the repeat rule: a held ⌘[ or ⌘F in the page is not swallowed (C14); elsewhere repeats still are', () => {
    const { sink } = surfaceDom();
    expect(dispatch(sink, key('[', { code: 'BracketLeft', metaKey: true, repeat: true })).defaultPrevented).toBe(false);
    expect(dispatch(sink, key('f', { metaKey: true, repeat: true })).defaultPrevented).toBe(false);
    const outside = document.createElement('div');
    document.body.append(outside);
    expect(dispatch(outside, key('f', { metaKey: true, repeat: true })).defaultPrevented).toBe(true);
  });

  it('MuxCode keeps its tab keys inside the surface (⌘1 still shows Chat)', () => {
    const { sink } = surfaceDom();
    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-a', tab: 'browser' } });
    const e = dispatch(sink, key('1', { code: 'Digit1', metaKey: true }));
    expect(e.defaultPrevented).toBe(true);
    expect(parseHash(window.location.hash).route).toEqual({ name: 'session', conversationId: 'conv-a', tab: 'chat' });
  });
});

describe('type to focus and layers', () => {
  it('a key typed anywhere in a browser surface is the browser\'s (the dock sits beside the composer)', () => {
    const { sink, back, section } = surfaceDom();
    for (const target of [sink, back, section]) {
      const e = key('a');
      Object.defineProperty(e, 'target', { value: target });
      expect(shouldTypeToFocus(e), target.id || 'section').toBe(false);
    }
    const outside = document.createElement('div');
    document.body.append(outside);
    (document.activeElement as HTMLElement | null)?.blur?.();
    const e = key('a');
    Object.defineProperty(e, 'target', { value: outside });
    expect(shouldTypeToFocus(e)).toBe(true);
  });

  it('a page\'s dialog card inside the surface is not a layer; one anywhere else still is', () => {
    const { section } = surfaceDom();
    const card = document.createElement('div');
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-modal', 'false');
    section.append(card);
    expect(typeToFocusLayerOpen(document)).toBe(false);
    const stray = card.cloneNode() as HTMLElement;
    document.body.append(stray);
    expect(typeToFocusLayerOpen(document)).toBe(true);
  });

  it('the Agents monitor\'s Esc stands down for Esc typed into a browser', () => {
    const close = vi.fn();
    function Monitor() {
      useEscapeToClose(true, close);
      return null;
    }
    render(<Monitor />);
    const { sink } = surfaceDom();
    sink.dispatchEvent(key('Escape'));
    expect(close).not.toHaveBeenCalled();
    document.body.dispatchEvent(key('Escape'));
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('the native menu\'s Close Tab (⌘W)', () => {
  it('goes to the focused browser (never the window), once within 500 ms of the key; elsewhere it closes the window as before', () => {
    const { section, sink } = surfaceDom();
    const run = vi.fn();
    const { handle, unregister } = registerBrowserSurface(section, run);
    const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
    try {
      sink.focus();
      expect(activeBrowserSurface()).toBe(handle);
      runMenuAction('closeTab');
      expect(run).toHaveBeenCalledWith('closeTab');
      handle.noteRan('closeTab');
      runMenuAction('closeTab');
      expect(run).toHaveBeenCalledTimes(1);
      expect(close).not.toHaveBeenCalled();
      sink.blur();
      expect(activeBrowserSurface()).toBeUndefined();
      runMenuAction('closeTab');
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });
});

describe('browserStore: the in-app browser', () => {
  const CONV = 'conv-calendar-import';
  beforeEach(() => useBrowserStore.setState({ views: { [CONV]: { ...fallbackView(CONV), profileId: 'p', tabs: [], viewedTabId: 'a', agentTabId: 'b', follow: true } }, favicons: {}, addressErrors: {}, activities: {} }));

  it('selectTab / setFollow are optimistic, then main\'s reply, unless an event overtook it', async () => {
    let reply!: (v: ReturnType<typeof fallbackView>) => void;
    vi.spyOn(api.browser, 'selectTab').mockImplementation(() => new Promise((r) => {
      reply = r;
    }));
    const pending = useBrowserStore.getState().selectTab(CONV, 'c');
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ viewedTabId: 'c', follow: false });
    // An event lands first (main sends it before replying): the reply does not undo it.
    act(() => useBrowserStore.getState().applyView({ ...fallbackView(CONV), viewedTabId: 'c', follow: false, streaming: true }));
    reply({ ...fallbackView(CONV), viewedTabId: 'c', follow: false });
    await pending;
    expect(useBrowserStore.getState().views[CONV]?.streaming).toBe(true);

    vi.spyOn(api.browser, 'setFollow').mockImplementation(async (_c, follow) => ({ ...fallbackView(CONV), follow, viewedTabId: 'b' }));
    const following = useBrowserStore.getState().setFollow(CONV, true);
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ follow: true });
    await following;
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ follow: true, viewedTabId: 'b' });
  });

  it('navigate / openTab failures go to the address error, and a success clears it', async () => {
    vi.spyOn(api.browser, 'navigate').mockRejectedValueOnce(new Error('Only web pages (http and https) can be opened here.'));
    expect(await useBrowserStore.getState().navigate(CONV, 'a', { kind: 'url', input: 'file:///x' })).toBe(false);
    expect(useBrowserStore.getState().addressErrors[CONV]).toBe('Only web pages (http and https) can be opened here.');
    vi.spyOn(api.browser, 'openTab').mockRejectedValueOnce(new Error('This session has no browser profile.'));
    expect(await useBrowserStore.getState().openTab(CONV, 'harbor.example.com')).toBeUndefined();
    expect(useBrowserStore.getState().addressErrors[CONV]).toBe('This session has no browser profile.');
    vi.spyOn(api.browser, 'navigate').mockResolvedValueOnce(undefined);
    expect(await useBrowserStore.getState().navigate(CONV, 'a', { kind: 'reload' })).toBe(true);
    expect(useBrowserStore.getState().addressErrors[CONV]).toBeUndefined();
  });

  it('owner input stops following and shows the input\'s tab at once', () => {
    useBrowserStore.getState().ownerActed(CONV, 'a');
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ follow: false, viewedTabId: 'a' });
    const before = useBrowserStore.getState().views[CONV];
    useBrowserStore.getState().ownerActed(CONV, 'a');
    expect(useBrowserStore.getState().views[CONV]).toBe(before);   // nothing changed: no re-render
  });

  it('favicons: data:image only, changed only when different, dropped with their tab', () => {
    const s = useBrowserStore.getState();
    s.applyFavicon(CONV, 'a', 'data:image/png;base64,AAAA');
    s.applyFavicon(CONV, 'x', 'data:image/png;base64,BBBB');
    const favicons = useBrowserStore.getState().favicons;
    s.applyFavicon(CONV, 'a', 'data:image/png;base64,AAAA');
    expect(useBrowserStore.getState().favicons).toBe(favicons);
    s.applyFavicon(CONV, 'a', 'javascript:alert(1)');
    expect(useBrowserStore.getState().favicons[`${CONV}:a`]).toBeUndefined();
    s.applyFavicon(CONV, 'a', 'data:image/png;base64,AAAA');
    s.applyView({ ...fallbackView(CONV), tabs: [{ id: 'a', index: 0, url: 'https://harbor.example.com/', title: '', loading: false, canGoBack: false, canGoForward: false, openedBy: 'user' }] });
    expect(Object.keys(useBrowserStore.getState().favicons)).toEqual([`${CONV}:a`]);
  });

  it('activities: load keeps what an event said while the list was in flight; idle sessions are dropped', async () => {
    let resolve!: (list: unknown[]) => void;
    vi.spyOn(api.browser, 'activities').mockImplementation(() => new Promise((r) => {
      resolve = r as (list: unknown[]) => void;
    }));
    vi.spyOn(api.browser, 'profiles').mockResolvedValue([]);
    vi.spyOn(api.browser, 'statuses').mockResolvedValue([]);
    vi.spyOn(api.browser, 'chrome').mockResolvedValue({ found: false });
    const loading = useBrowserStore.getState().load();
    useBrowserStore.getState().applyActivity({ conversationId: 'conv-b', tabs: 0, agentActive: false, waiting: false });
    resolve([
      { conversationId: 'conv-b', tabs: 3, agentActive: true, waiting: false },   // older than the event: the event wins (idle)
      { conversationId: 'conv-c', tabs: 1, agentActive: false, waiting: false },
    ]);
    await loading;
    await act(async () => undefined);
    expect(Object.keys(useBrowserStore.getState().activities)).toEqual(['conv-c']);
  });
});

describe('the cursor channel', () => {
  it('delivers a session\'s cursor to its surfaces only, until they unsubscribe', () => {
    const mine = vi.fn();
    const theirs = vi.fn();
    const off = onBrowserCursor('conv-a', mine);
    onBrowserCursor('conv-b', theirs);
    pushBrowserCursor({ conversationId: 'conv-a', tabId: 't', cursor: 'text' });
    expect(mine).toHaveBeenCalledWith({ conversationId: 'conv-a', tabId: 't', cursor: 'text' });
    expect(theirs).not.toHaveBeenCalled();
    off();
    pushBrowserCursor({ conversationId: 'conv-a', tabId: 't', cursor: 'pointer' });
    expect(mine).toHaveBeenCalledTimes(1);
  });
});
