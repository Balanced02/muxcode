// @vitest-environment jsdom
// The in-app browser while MuxCode's window is hidden or minimised (state/browserStore.ts HIDDEN_RELEASE_MS, BrowserSurface
// useSurfaceSize; ARCHITECTURE §5.19a): after a short grace the watch is released — the screencast stops — while the surfaces, the view
// and the last frame stay; when the window shows again each surface says its size again and then the session is watched again, so the
// tabs are laid out before their first frame and follow and the viewed tab (main's, per conversation) carry on. Placeholder data only.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserTab, BrowserView as BrowserViewState } from '@shared/browser';
import { BrowserView } from '../../../../../src/renderer/src/components/session/browser/BrowserView';
import { api } from '../../../../../src/renderer/src/lib/api';
import { pushBrowserFrame } from '../../../../../src/renderer/src/lib/browserFrames';
import { HIDDEN_RELEASE_MS, useBrowserStore } from '../../../../../src/renderer/src/state/browserStore';
import { installDomShims } from '../fixtures';
import { FakeResizeObserver, frame, installDecoder, installRaf } from './harness';

const CONV = 'conv-calendar-import';
const tab = (id: string, o: Partial<BrowserTab> = {}): BrowserTab => ({
  id, index: 0, url: `https://${id}.harbor.example.com/`, title: id, loading: false, canGoBack: false, canGoForward: false, openedBy: 'agent', ...o,
});
/** The owner picked Moorings and stopped following: main keeps that across the release. */
const ownersView = (): BrowserViewState => ({
  conversationId: CONV, profileId: 'bprof-harbor-tools', chrome: 'running', tabs: [tab('desk'), tab('moorings', { index: 1, openedBy: 'user' })],
  viewedTabId: 'moorings', agentTabId: 'desk', agentActive: true, agentTool: 'click', follow: false, streaming: true,
});
const STAGE = { width: 802, height: 502 };
const SIZE = { width: 800, height: 500, zoom: 1, dpr: 1 };

let visibility: 'visible' | 'hidden' = 'visible';
/** What the window does: Electron reports a hidden or minimised window as document.visibilityState 'hidden'. */
function setWindow(v: 'visible' | 'hidden') {
  visibility = v;
  document.dispatchEvent(new Event('visibilitychange'));
}
const settle = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  installDomShims();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});
afterAll(() => {
  delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  vi.unstubAllGlobals();
});
beforeEach(() => {
  FakeResizeObserver.defaultSize = STAGE;
  useBrowserStore.setState({ views: {}, favicons: {}, addressErrors: {} });
});
afterEach(async () => {
  // Back to a shown window before anything else, so the next case starts released of nothing.
  setWindow('visible');
  cleanup();
  vi.useRealTimers();
  await new Promise((r) => setTimeout(r, 300));   // the store's stop grace after the last unmount
  vi.restoreAllMocks();
  FakeResizeObserver.defaultSize = undefined;
});

async function mount(variants: Array<'tab' | 'dock'> = ['tab']) {
  const raf = installRaf();
  const spies = {
    watch: vi.spyOn(api.browser, 'watch').mockResolvedValue(ownersView()),
    unwatch: vi.spyOn(api.browser, 'unwatch').mockResolvedValue(undefined),
    setViewport: vi.spyOn(api.browser, 'setViewport').mockResolvedValue(undefined),
  };
  const utils = render(<>{variants.map((v) => <BrowserView key={v} conversationId={CONV} variant={v} />)}</>);
  await waitFor(() => expect(useBrowserStore.getState().views[CONV]).toBeDefined());
  act(() => raf.flush());   // the first size, once settled
  expect(spies.setViewport).toHaveBeenCalledTimes(variants.length);
  return { ...utils, spies, raf };
}

describe('the window hidden or minimised (R2)', () => {
  it('releases the watch after the grace — the page, follow and the viewed tab stay — and on return says the size, then watches again', async () => {
    installDecoder();
    const { spies, raf } = await mount();
    // A frame on screen: it must still be there when the window comes back (no skeleton, no "No page open").
    act(() => pushBrowserFrame(frame({ conversationId: CONV, tabId: 'moorings', seq: 1, width: 800, height: 500 })));
    await settle();
    await act(() => new Promise((r) => setTimeout(r, 0)));
    act(() => raf.flush());
    expect(screen.getByTestId('browser-canvas').dataset.frameSeq).toBe('1');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => setWindow('hidden'));
    act(() => vi.advanceTimersByTime(HIDDEN_RELEASE_MS - 1));
    expect(spies.unwatch).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(spies.unwatch.mock.calls).toEqual([[CONV]]);
    // Released, not closed: the view and the page stay as they were.
    act(() => vi.advanceTimersByTime(5_000));
    expect(spies.unwatch).toHaveBeenCalledTimes(1);
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ viewedTabId: 'moorings', follow: false });
    expect(screen.getByTestId('browser-canvas').dataset.frameSeq).toBe('1');
    expect(spies.watch).toHaveBeenCalledTimes(1);

    const setBefore = spies.setViewport.mock.calls.length;
    act(() => setWindow('visible'));
    await settle();
    // Main forgot the size when it let go: the surface says it again BEFORE the watch (IPC order), so the tabs are laid out first.
    expect(spies.setViewport.mock.calls.slice(setBefore)).toEqual([[CONV, expect.any(String), SIZE]]);
    expect(spies.watch).toHaveBeenCalledTimes(2);
    expect(spies.setViewport.mock.invocationCallOrder.at(-1)!).toBeLessThan(spies.watch.mock.invocationCallOrder.at(-1)!);
    // Main's follow and viewed tab carry on.
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ viewedTabId: 'moorings', follow: false });
    expect(screen.getByTestId('browser-canvas').dataset.frameSeq).toBe('1');
  });

  it('a quick ⌘Tab away and back (shorter than the grace) releases nothing', async () => {
    const { spies } = await mount();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => setWindow('hidden'));
    act(() => vi.advanceTimersByTime(HIDDEN_RELEASE_MS - 200));
    act(() => setWindow('visible'));
    act(() => vi.advanceTimersByTime(HIDDEN_RELEASE_MS * 2));
    expect(spies.unwatch).not.toHaveBeenCalled();
    expect(spies.watch).toHaveBeenCalledTimes(1);
  });

  it('the Browser tab and the dock on one session: one release, one watch again, and each surface says its own size', async () => {
    const { spies } = await mount(['tab', 'dock']);
    const ids = spies.setViewport.mock.calls.map((c) => c[1]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => setWindow('hidden'));
    act(() => vi.advanceTimersByTime(HIDDEN_RELEASE_MS));
    expect(spies.unwatch).toHaveBeenCalledTimes(1);
    const setBefore = spies.setViewport.mock.calls.length;
    const watchBefore = spies.watch.mock.calls.length;   // each surface's mount asked (a second one re-primes a frame)
    act(() => setWindow('visible'));
    await settle();
    expect(spies.watch).toHaveBeenCalledTimes(watchBefore + 1);
    expect(spies.setViewport.mock.calls.slice(setBefore).map((c) => c[1]).sort()).toEqual([...ids].sort());
  });

  it('a surface closed while hidden stops nothing more (main already let go) and its view goes', async () => {
    const { spies, unmount } = await mount();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => setWindow('hidden'));
    act(() => vi.advanceTimersByTime(HIDDEN_RELEASE_MS));
    unmount();
    act(() => vi.advanceTimersByTime(1_000));
    expect(spies.unwatch).toHaveBeenCalledTimes(1);
    expect(useBrowserStore.getState().views[CONV]).toBeUndefined();
    act(() => setWindow('visible'));
    await settle();
    expect(spies.watch).toHaveBeenCalledTimes(1);
  });
});
