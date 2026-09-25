// @vitest-environment jsdom
// The page itself (components/session/browser/BrowserSurface.tsx; ARCHITECTURE §5.19a, DESIGN §6.14 · §7, TF 5.14): sizing reported to
// main (zoom and device pixel ratio included), frames drawn newest-first and never from another tab, and the owner's input — pointer,
// wheel, keys, IME, clipboard — sent to the tab of the last drawn frame, with the keys MuxCode keeps left alone. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserInputEvent, BrowserTab, BrowserView as BrowserViewState } from '@shared/browser';
import { FIRST_SIZE_MAX_WAIT_MS } from '../../../../../src/renderer/src/components/session/browser/BrowserSurface';
import { BrowserView } from '../../../../../src/renderer/src/components/session/browser/BrowserView';
import { api } from '../../../../../src/renderer/src/lib/api';
import { pushBrowserCursor, pushBrowserFrame } from '../../../../../src/renderer/src/lib/browserFrames';
import { runMenuAction } from '../../../../../src/renderer/src/lib/menuActions';
import { parseHash } from '../../../../../src/renderer/src/lib/router';
import { installGlobalShortcuts } from '../../../../../src/renderer/src/lib/shortcuts';
import { useAppStore } from '../../../../../src/renderer/src/state/appStore';
import { useBrowserStore } from '../../../../../src/renderer/src/state/browserStore';
import { useSessionStore } from '../../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../../src/renderer/src/state/uiStore';
import { installDomShims } from '../fixtures';
import { FakeResizeObserver, frame, installDecoder, installRaf } from './harness';

const CONV = 'conv-calendar-import';
const tab = (id: string, o: Partial<BrowserTab> = {}): BrowserTab => ({
  id, index: 0, url: `https://${id}.harbor.example.com/`, title: id, loading: false, canGoBack: true, canGoForward: true, openedBy: 'agent', ...o,
});
const baseView = (): BrowserViewState => ({
  conversationId: CONV, profileId: 'bprof-harbor-tools', chrome: 'running', tabs: [tab('desk'), tab('moorings', { index: 1, openedBy: 'user' })],
  viewedTabId: 'desk', agentTabId: 'desk', agentActive: false, follow: true, streaming: true,
});
/** The stage's content box: the surface gets 2 px less (its border), so the page is 800 × 500. */
const STAGE = { width: 802, height: 502 };
const CANVAS_RECT = { left: 10, top: 20, width: 800, height: 500 };

let restoreDpr: () => void;
beforeAll(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  installDomShims();
  const before = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
  restoreDpr = () => (before ? Object.defineProperty(window, 'devicePixelRatio', before) : undefined);
});
afterAll(() => {
  restoreDpr();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  FakeResizeObserver.defaultSize = STAGE;
  useBrowserStore.setState({ views: {}, favicons: {}, addressErrors: {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ ...CANVAS_RECT, right: 810, bottom: 520, x: 10, y: 20, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  FakeResizeObserver.defaultSize = undefined;
});

async function mount(v: BrowserViewState = baseView()) {
  vi.spyOn(api.browser, 'watch').mockResolvedValue(v);
  vi.spyOn(api.browser, 'unwatch').mockResolvedValue(undefined);
  const spies = {
    setViewport: vi.spyOn(api.browser, 'setViewport').mockResolvedValue(undefined),
    input: vi.spyOn(api.browser, 'input').mockResolvedValue(undefined),
    clipboard: vi.spyOn(api.browser, 'clipboard').mockResolvedValue(undefined),
    navigate: vi.spyOn(api.browser, 'navigate').mockResolvedValue(undefined),
    closeTab: vi.spyOn(api.browser, 'closeTab').mockResolvedValue(undefined),
    selectTab: vi.spyOn(api.browser, 'selectTab').mockImplementation(async (_c, id) => ({ ...v, viewedTabId: id, follow: false })),
  };
  const utils = render(<BrowserView conversationId={CONV} variant="tab" />);
  await waitFor(() => expect(useBrowserStore.getState().views[CONV]).toBeDefined());
  return { ...utils, spies };
}
const canvas = () => screen.getByTestId('browser-canvas') as HTMLCanvasElement;
const sink = () => screen.getByTestId('browser-input') as HTMLTextAreaElement;
type InputSpy = { mock: { calls: unknown[][] } };
const sent = (spy: InputSpy): Array<[string, BrowserInputEvent]> => spy.mock.calls.map((c) => [c[1] as string, c[2] as BrowserInputEvent]);
const settle = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
});

/** Draws one frame of `tabId` (decode, then the animation frame). */
async function draw(raf: ReturnType<typeof installRaf>, tabId: string, seq: number, o: Parameters<typeof frame>[0] extends infer F ? Partial<F> : never = {}) {
  act(() => pushBrowserFrame(frame({ conversationId: CONV, tabId, seq, ...o })));
  await settle();
  act(() => raf.flush());
}

describe('sizing (D3)', () => {
  it('reports the stage minus the border, the UI zoom and the device pixel ratio once settled; resizes after 120 ms; zoom again; null on unmount', async () => {
    const raf = installRaf();
    const { spies, unmount } = await mount();
    // The first size waits for a frame in which the stage kept its size.
    expect(spies.setViewport).not.toHaveBeenCalled();
    act(() => raf.flush());
    expect(spies.setViewport).toHaveBeenCalledTimes(1);
    const [conv, surfaceId, size] = spies.setViewport.mock.calls[0]!;
    expect(conv).toBe(CONV);
    expect(typeof surfaceId).toBe('string');
    expect(size).toEqual({ width: 800, height: 500, zoom: 1, dpr: 2 });

    act(() => FakeResizeObserver.resize(screen.getByTestId('browser-stage'), 1002.6, 702.4));
    expect(spies.setViewport).toHaveBeenCalledTimes(1);
    await act(() => new Promise((r) => setTimeout(r, 160)));
    expect(spies.setViewport).toHaveBeenLastCalledWith(CONV, surfaceId, { width: 1000, height: 700, zoom: 1, dpr: 2 });

    const settings = useAppStore.getState().settings;
    act(() => useAppStore.setState({ settings: { ...settings!, uiScale: 1.2 } }));
    await act(() => new Promise((r) => setTimeout(r, 160)));
    expect(spies.setViewport).toHaveBeenLastCalledWith(CONV, surfaceId, { width: 1000, height: 700, zoom: 1.2, dpr: 2 });
    act(() => useAppStore.setState({ settings }));

    unmount();
    expect(spies.setViewport).toHaveBeenLastCalledWith(CONV, surfaceId, null);
  });

  // R1: on a remount the stage used to be measured before the tab strip mounted (main's view not in yet) and that size went out at once,
  // the real one 12–16 ms later: two sizes, the second behind main's debounce and its 2 s agent hold.
  describe('the first size of a watch: one, and only once the layout has settled', () => {
    /** The stage's content box with no tab strip yet (main's view not in), and with it (36 px shorter). */
    const BARE = { width: 832, height: 738 };
    const WITH_STRIP = { width: 832, height: 702 };
    let computed: Map<Element, { width: number; height: number }>;

    beforeEach(() => {
      FakeResizeObserver.defaultSize = BARE;
      // The session has a profile, so the stage (and the chrome) render while main's view is on its way.
      useSessionStore.setState({ sessions: { [CONV]: { conversation: { id: CONV, browserProfileId: 'bprof-harbor-tools' } } } as never });
      // The layout as a forced read would find it (jsdom lays nothing out): what the stage measures once the strip has mounted.
      computed = new Map();
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
        const box = computed.get(el);
        if (!box) return real(el, pseudo);
        return { width: `${box.width}px`, height: `${box.height}px`, boxSizing: 'border-box', paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px', borderLeftWidth: '0px', borderRightWidth: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' } as CSSStyleDeclaration;
      });
    });
    afterEach(() => {
      useSessionStore.setState({ sessions: {} });
    });

    /** Mounts with main's watch reply held back until `release()`. */
    function mountHeld() {
      let release!: () => void;
      vi.spyOn(api.browser, 'watch').mockImplementation(() => new Promise((resolve) => {
        release = () => resolve(baseView());
      }));
      vi.spyOn(api.browser, 'unwatch').mockResolvedValue(undefined);
      const setViewport = vi.spyOn(api.browser, 'setViewport').mockResolvedValue(undefined);
      render(<BrowserView conversationId={CONV} variant="tab" />);
      return { setViewport, release: () => act(async () => release()) };
    }

    it('waits for main\'s view (the tab strip), then sends the stage as a forced layout finds it: one size, never the bare one', async () => {
      const raf = installRaf();
      const { setViewport, release } = mountHeld();
      const stage = screen.getByTestId('browser-stage');
      act(() => raf.flush());
      await settle();
      // No view yet: the tab strip may still be about to appear above the stage.
      expect(screen.queryByTestId('browser-tab-strip')).toBeNull();
      expect(setViewport).not.toHaveBeenCalled();

      await release();
      expect(screen.getByTestId('browser-tab-strip')).toBeTruthy();
      // React has the strip in the DOM, the ResizeObserver has not reported it yet: the frame's forced layout has the real size.
      computed.set(stage, WITH_STRIP);
      act(() => raf.flush());
      expect(setViewport).not.toHaveBeenCalled();   // it just changed: one more frame to see it hold
      act(() => raf.flush());
      expect(setViewport.mock.calls).toEqual([[CONV, expect.any(String), { width: 830, height: 700, zoom: 1, dpr: 2 }]]);

      // The ResizeObserver catches up with the same size: nothing more goes out.
      act(() => FakeResizeObserver.resize(stage, WITH_STRIP.width, WITH_STRIP.height));
      await act(() => new Promise((r) => setTimeout(r, 160)));
      act(() => raf.flush());
      expect(setViewport).toHaveBeenCalledTimes(1);
    });

    it('a window that gets no animation frames (occluded) still sends its first size, once, after FIRST_SIZE_MAX_WAIT_MS', async () => {
      installRaf();   // frames that never come
      const { setViewport, release } = mountHeld();
      await release();
      expect(setViewport).not.toHaveBeenCalled();
      await act(() => new Promise((r) => setTimeout(r, FIRST_SIZE_MAX_WAIT_MS + 30)));
      expect(setViewport.mock.calls).toEqual([[CONV, expect.any(String), { width: 830, height: 736, zoom: 1, dpr: 2 }]]);
      await act(() => new Promise((r) => setTimeout(r, FIRST_SIZE_MAX_WAIT_MS + 150)));
      expect(setViewport).toHaveBeenCalledTimes(1);
    });

    it('a size that changes before its frame is not sent: only the one that held', async () => {
      const raf = installRaf();
      const { setViewport, release } = mountHeld();
      const stage = screen.getByTestId('browser-stage');
      await release();
      act(() => FakeResizeObserver.resize(stage, 900, 702));   // a panel still settling
      act(() => FakeResizeObserver.resize(stage, 832, 702));
      act(() => raf.flush());
      expect(setViewport.mock.calls).toEqual([[CONV, expect.any(String), { width: 830, height: 700, zoom: 1, dpr: 2 }]]);
    });
  });
});

describe('frames (D4, C12)', () => {
  it('draws at the frame\'s own pixels in a CSS box of the page\'s aspect (1:1 on a Retina stage), and marks what it drew', async () => {
    const raf = installRaf();
    const { drawImage } = installDecoder();
    await mount();
    await draw(raf, 'desk', 1);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect([canvas().width, canvas().height]).toEqual([1600, 1000]);
    expect([canvas().style.width, canvas().style.height]).toEqual(['800px', '500px']);
    expect(canvas().dataset).toMatchObject({ frameSeq: '1', framesDrawn: '1', tabId: 'desk', viewportWidth: '800', viewportHeight: '500' });
    expect(screen.getByTestId('browser-surface').querySelector('.animate-shimmer')).toBeNull();
  });

  it('never draws an older frame or another tab\'s; a frame replaced before it was decoded is dropped', async () => {
    const raf = installRaf();
    const decoder = installDecoder({ manual: true });
    await mount();
    act(() => pushBrowserFrame(frame({ conversationId: CONV, tabId: 'desk', seq: 5 })));
    await settle();
    expect(decoder.waiting()).toBe(1);
    // While 5 decodes: 6 waits, 7 replaces it, another tab's frame and an older one are ignored.
    act(() => {
      pushBrowserFrame(frame({ conversationId: CONV, tabId: 'desk', seq: 6 }));
      pushBrowserFrame(frame({ conversationId: CONV, tabId: 'desk', seq: 7 }));
      pushBrowserFrame(frame({ conversationId: CONV, tabId: 'moorings', seq: 8 }));
    });
    decoder.release();
    await settle();
    act(() => raf.flush());
    expect(canvas().dataset.frameSeq).toBe('5');
    decoder.release();
    await settle();
    act(() => raf.flush());
    expect(canvas().dataset.frameSeq).toBe('7');
    expect(canvas().dataset.framesDropped).toBe('1');
    act(() => pushBrowserFrame(frame({ conversationId: CONV, tabId: 'desk', seq: 4 })));
    await settle();
    expect(decoder.waiting()).toBe(0);
    expect(decoder.bitmaps.every((b) => b.closed)).toBe(true);
  });

  it('a tab switch keeps the old frame, dimmed with a spinner, until the new tab\'s first frame; seq carries on', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 3);
    await act(async () => {
      await useBrowserStore.getState().selectTab(CONV, 'moorings');
    });
    expect(spies.selectTab).toHaveBeenCalledWith(CONV, 'moorings');
    expect(canvas().className).toContain('opacity-60');
    expect(screen.getByLabelText('Loading the tab')).toBeTruthy();
    // The old tab's late frames are no longer drawn; the new tab's is.
    await draw(raf, 'desk', 4);
    expect(canvas().dataset.frameSeq).toBe('3');
    await draw(raf, 'moorings', 5);
    expect(canvas().dataset).toMatchObject({ frameSeq: '5', tabId: 'moorings' });
    expect(canvas().className).not.toContain('opacity-60');
  });

  it('the cursor follows the page for the drawn tab only, from the allowlist', async () => {
    const raf = installRaf();
    installDecoder();
    await mount();
    await draw(raf, 'desk', 1);
    act(() => pushBrowserCursor({ conversationId: CONV, tabId: 'desk', cursor: 'pointer' }));
    expect(canvas().style.cursor).toBe('pointer');
    act(() => pushBrowserCursor({ conversationId: CONV, tabId: 'moorings', cursor: 'text' }));
    expect(canvas().style.cursor).toBe('pointer');
    act(() => pushBrowserCursor({ conversationId: CONV, tabId: 'desk', cursor: 'url(x.png)' as never }));
    expect(canvas().style.cursor).toBe('default');
  });
});

describe('pointer and wheel', () => {
  it('a press focuses the page and sends a mapped down with its click count; following stops at once', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    fireEvent.mouseDown(canvas(), { clientX: 110, clientY: 70, button: 0, buttons: 1, detail: 2 });
    expect(document.activeElement).toBe(sink());
    expect(sent(spies.input)).toEqual([['desk', { kind: 'mouse', type: 'down', x: 100, y: 50, button: 'left', buttons: 1, clickCount: 2, modifiers: 0 }]]);
    expect(useBrowserStore.getState().views[CONV]?.follow).toBe(false);
    fireEvent.mouseUp(canvas(), { clientX: 110, clientY: 70, button: 0, buttons: 0, detail: 2 });
    expect(sent(spies.input).at(-1)).toEqual(['desk', { kind: 'mouse', type: 'up', x: 100, y: 50, button: 'left', buttons: 0, clickCount: 2, modifiers: 0 }]);
    // Right button: sent as such, the context menu of MuxCode never opens.
    const menu = fireEvent.contextMenu(canvas());
    expect(menu).toBe(false);
  });

  it('moves go once per animation frame, the latest, with no button but the held buttons (drag-select, C6)', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    for (const x of [20, 30, 40]) fireEvent.mouseMove(canvas(), { clientX: x, clientY: 30, buttons: 1 });
    expect(spies.input).not.toHaveBeenCalled();
    act(() => raf.flush());
    expect(sent(spies.input)).toEqual([['desk', { kind: 'mouse', type: 'move', x: 30, y: 10, button: 'none', buttons: 1, clickCount: 0, modifiers: 0 }]]);
    // Moving alone never stops following.
    expect(useBrowserStore.getState().views[CONV]?.follow).toBe(true);
    // A pending move goes out before a press, so the page sees them in order.
    fireEvent.mouseMove(canvas(), { clientX: 50, clientY: 30, buttons: 0 });
    fireEvent.mouseDown(canvas(), { clientX: 60, clientY: 30, button: 0, buttons: 1, detail: 1 });
    expect(sent(spies.input).slice(1).map(([, e]) => e.kind === 'mouse' && e.type)).toEqual(['move', 'down']);
  });

  it('without animation frames (a window not being painted) coalesced input still goes out within 32 ms', async () => {
    installRaf();   // frames never flushed
    const decoder = installDecoder();
    const { spies } = await mount();
    act(() => pushBrowserFrame(frame({ conversationId: CONV, tabId: 'desk', seq: 1 })));
    await settle();
    // No frame drawn either: input goes to the viewed tab, mapped in the viewport the stage lays out.
    expect(decoder.drawImage).not.toHaveBeenCalled();
    fireEvent.mouseMove(canvas(), { clientX: 110, clientY: 70, buttons: 0 });
    expect(spies.input).not.toHaveBeenCalled();
    await act(() => new Promise((r) => setTimeout(r, 60)));
    expect(sent(spies.input)).toEqual([['desk', { kind: 'mouse', type: 'move', x: 100, y: 50, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 }]]);
  });

  it('the wheel is prevented (MuxCode never scrolls) and coalesced per frame in page px', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    const wheel = (deltaY: number) => {
      const e = new WheelEvent('wheel', { deltaY, deltaMode: 0, clientX: 110, clientY: 70, bubbles: true, cancelable: true });
      canvas().dispatchEvent(e);
      return e;
    };
    expect(wheel(100).defaultPrevented).toBe(true);
    wheel(20);
    act(() => raf.flush());
    expect(sent(spies.input)).toEqual([['desk', { kind: 'wheel', x: 100, y: 50, deltaX: 0, deltaY: 120, modifiers: 0 }]]);
  });

  it('input names the tab of the last DRAWN frame (C11), and that tab becomes the viewed one', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    // Following jumped to moorings, but its first frame has not arrived: the owner is still looking at desk.
    act(() => useBrowserStore.getState().applyView({ ...baseView(), viewedTabId: 'moorings', agentTabId: 'moorings' }));
    fireEvent.mouseDown(canvas(), { clientX: 110, clientY: 70, button: 0, buttons: 1, detail: 1 });
    expect(sent(spies.input)[0]![0]).toBe('desk');
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ viewedTabId: 'desk', follow: false });
  });

  it('after the OWNER picks another tab, the old tab\'s dimmed frame takes no pointer input until the picked tab draws; keys go to the pick', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    await act(async () => {
      await useBrowserStore.getState().selectTab(CONV, 'moorings');
    });
    // A press, a move and the wheel on the stale picture of desk: nothing is sent, and the pick stands (it used to switch back to desk).
    fireEvent.mouseDown(canvas(), { clientX: 110, clientY: 70, button: 0, buttons: 1, detail: 1 });
    expect(document.activeElement).toBe(sink());   // the page still has the keyboard
    fireEvent.mouseMove(canvas(), { clientX: 120, clientY: 70, buttons: 1 });
    fireEvent.mouseUp(canvas(), { clientX: 120, clientY: 70, button: 0, buttons: 0, detail: 1 });
    canvas().dispatchEvent(new WheelEvent('wheel', { deltaY: 40, deltaMode: 0, clientX: 110, clientY: 70, bubbles: true, cancelable: true }));
    act(() => raf.flush());
    expect(spies.input).not.toHaveBeenCalled();
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ viewedTabId: 'moorings', follow: false });
    // Keys are not aimed at a picture: they go to the tab the owner picked.
    fireEvent.keyDown(sink(), { key: 'a', code: 'KeyA', keyCode: 65 });
    expect(sent(spies.input)).toEqual([['moorings', { kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65, location: 0, repeat: false, modifiers: 0, text: 'a' }]]);
    // Once the picked tab has drawn, the pointer works again, on it.
    await draw(raf, 'moorings', 2);
    fireEvent.mouseDown(canvas(), { clientX: 110, clientY: 70, button: 0, buttons: 1, detail: 1 });
    expect(sent(spies.input).at(-1)).toEqual(['moorings', { kind: 'mouse', type: 'down', x: 100, y: 50, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 }]);
  });
});

describe('keys', () => {
  const key = (el: Element, k: string, o: Partial<KeyboardEventInit> & { keyCode?: number } = {}) =>
    fireEvent.keyDown(el, { key: k, code: k.length === 1 && /[a-z]/i.test(k) ? `Key${k.toUpperCase()}` : k, ...o });

  it('a letter goes to the page, prevented and stopped (no type-to-focus, no permission key)', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    act(() => sink().focus());
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    const notPrevented = key(sink(), 'a', { keyCode: 65 });
    window.removeEventListener('keydown', outside);
    expect(notPrevented).toBe(false);
    expect(outside).not.toHaveBeenCalled();
    expect(sent(spies.input)).toEqual([['desk', { kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65, location: 0, repeat: false, modifiers: 0, text: 'a' }]]);
    fireEvent.keyUp(sink(), { key: 'a', code: 'KeyA', keyCode: 65 });
    expect(sent(spies.input).at(-1)![1]).toMatchObject({ kind: 'key', type: 'up', key: 'a' });
    // Esc is the page's too, and never leaves the surface.
    window.addEventListener('keydown', outside);
    key(sink(), 'Escape');
    window.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
    expect(sent(spies.input).at(-1)![1]).toMatchObject({ kind: 'key', type: 'down', key: 'Escape' });
    // An IME's key is not sent.
    const before = spies.input.mock.calls.length;
    key(sink(), 'Process', { keyCode: 229 });
    expect(spies.input.mock.calls.length).toBe(before);
  });

  it('⌘W closes the viewed tab (never the window); the menu\'s Close Tab right after is deduplicated', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    act(() => sink().focus());
    const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
    key(sink(), 'w', { metaKey: true });
    await settle();
    expect(spies.closeTab).toHaveBeenCalledTimes(1);
    expect(spies.closeTab).toHaveBeenCalledWith(CONV, 'desk');
    runMenuAction('closeTab');
    await settle();
    expect(spies.closeTab).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    // A held ⌘W closes one tab.
    key(sink(), 'w', { metaKey: true, repeat: true });
    expect(spies.closeTab).toHaveBeenCalledTimes(1);
  });

  it('⌘[ is the browser\'s Back, not MuxCode\'s, and its repeats reach the browser (C14); ⌘1 stays MuxCode\'s', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    window.history.replaceState(null, '', `/#/s/${CONV}/browser`);
    act(() => useUiStore.setState({ route: { name: 'session', conversationId: CONV, tab: 'browser' } }));
    const uninstall = installGlobalShortcuts();
    try {
      act(() => sink().focus());
      key(sink(), '[', { code: 'BracketLeft', metaKey: true });
      key(sink(), '[', { code: 'BracketLeft', metaKey: true, repeat: true });
      await settle();
      expect(spies.navigate.mock.calls.map((c) => c[2])).toEqual([{ kind: 'back' }, { kind: 'back' }]);
      expect(parseHash(window.location.hash).route).toEqual({ name: 'session', conversationId: CONV, tab: 'browser' });
      const inputs = spies.input.mock.calls.length;
      key(sink(), '1', { code: 'Digit1', metaKey: true });
      expect(parseHash(window.location.hash).route).toEqual({ name: 'session', conversationId: CONV, tab: 'chat' });
      expect(spies.input.mock.calls.length).toBe(inputs);
    } finally {
      uninstall();
    }
  });

  it('⌘C copies once even when the Edit menu\'s copy event follows; a paste event alone pastes', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    act(() => sink().focus());
    key(sink(), 'c', { metaKey: true });
    fireEvent.copy(sink());
    expect(spies.clipboard.mock.calls).toEqual([[CONV, 'desk', 'copy']]);
    fireEvent.paste(sink());
    expect(spies.clipboard.mock.calls.at(-1)).toEqual([CONV, 'desk', 'paste']);
    // No key reached the page for either.
    expect(spies.input).not.toHaveBeenCalled();
  });

  it('IME: composition updates and the commit go as IME events, the sink stays empty', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    act(() => sink().focus());
    fireEvent.compositionStart(sink(), { data: '' });
    fireEvent.compositionUpdate(sink(), { data: 'に' });
    fireEvent.compositionEnd(sink(), { data: '日本' });
    expect(sent(spies.input).map(([, e]) => e)).toEqual([
      { kind: 'ime', type: 'update', text: 'に', selectionStart: 1, selectionEnd: 1 },
      { kind: 'ime', type: 'commit', text: '日本' },
    ]);
    expect(sink().value).toBe('');
  });

  it('⌘A then ⌘ released without an A keyup (macOS): the A keyup is made first (C13); a blur releases held keys', async () => {
    const raf = installRaf();
    installDecoder();
    const { spies } = await mount();
    await draw(raf, 'desk', 1);
    act(() => sink().focus());
    key(sink(), 'Meta', { code: 'MetaLeft', metaKey: true });
    key(sink(), 'a', { metaKey: true });
    fireEvent.keyUp(sink(), { key: 'Meta', code: 'MetaLeft' });
    expect(sent(spies.input).map(([, e]) => e.kind === 'key' && `${e.type} ${e.key}`)).toEqual(['down Meta', 'down a', 'up a', 'up Meta']);

    key(sink(), 'Shift', { code: 'ShiftLeft', shiftKey: true });
    act(() => sink().blur());
    expect(sent(spies.input).at(-1)![1]).toMatchObject({ kind: 'key', type: 'up', key: 'Shift' });
  });
});
