// @vitest-environment jsdom
// DESIGN §0 R2: SplitPane / ResizeHandle (clamping, collapse, keyboard, persistence, double-click reset) and the shell fitting math.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { paneRange, SplitPane, type SplitPaneProps } from '../../../../src/renderer/src/components/layout/ResizablePanes';
import { computeShellLayout } from '../../../../src/renderer/src/components/layout/shellLayout';
import { MAIN_MIN_WIDTH, PANE_SIZES, paneStorageKey } from '../../../../src/renderer/src/state/uiStore';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

// Animation frames run only when the test flushes them, so throttling is observable.
let frames: FrameRequestCallback[] = [];
const realRaf = window.requestAnimationFrame;
const realCancel = window.cancelAnimationFrame;
const flushFrames = () =>
  act(() => {
    const pending = frames;
    frames = [];
    for (const cb of pending) cb(performance.now());
  });

beforeEach(() => {
  window.localStorage.clear();
  frames = [];
  window.requestAnimationFrame = (cb) => frames.push(cb);
  window.cancelAnimationFrame = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.requestAnimationFrame = realRaf;
  window.cancelAnimationFrame = realCancel;
  document.body.removeAttribute('style');
});

const KEY = 'test.list';

function Split(props: Partial<SplitPaneProps> & { first?: React.ReactNode; second?: React.ReactNode }) {
  const { first = <div>list</div>, second = <div>preview</div>, ...rest } = props;
  return (
    <SplitPane direction="horizontal" side="start" storageKey={KEY} defaultSize={300} minSize={220} maxSize={520} label="Resize list" {...rest}>
      {first}
      {second}
    </SplitPane>
  );
}

const handle = (name = 'Resize list') => screen.getByRole('separator', { name });
const sizedPane = (name = 'Resize list') => document.getElementById(handle(name).getAttribute('aria-controls')!)!;
const width = (name?: string) => sizedPane(name).style.width;
const stored = (key = KEY) => window.localStorage.getItem(paneStorageKey(key));

const drag = (el: HTMLElement, from: { x?: number; y?: number }, ...moves: { x?: number; y?: number }[]) => {
  fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: from.x ?? 0, clientY: from.y ?? 0 });
  for (const m of moves) fireEvent.pointerMove(window, { pointerId: 1, clientX: m.x ?? 0, clientY: m.y ?? 0 });
};
const release = () => act(() => {
  fireEvent.pointerUp(window, { pointerId: 1 });
});

describe('paneRange', () => {
  it('uses px or a percentage of the measured container, capped so the other pane keeps its minimum', () => {
    expect(paneRange({ minSize: 220, maxSize: 520, container: 0 })).toEqual({ min: 220, max: 520 });
    expect(paneRange({ minSize: 120, maxSize: '75%', container: 0 })).toEqual({ min: 120, max: Infinity });   // not measured yet
    expect(paneRange({ minSize: 120, maxSize: '75%', container: 800 })).toEqual({ min: 120, max: 600 });
    expect(paneRange({ minSize: 220, maxSize: 520, container: 700, minOtherSize: 240 })).toEqual({ min: 220, max: 459 });
    // Not enough room for the minimum: the other pane wins.
    expect(paneRange({ minSize: 220, maxSize: 520, container: 400, minOtherSize: 240 })).toEqual({ min: 159, max: 159 });
    expect(paneRange({ minSize: 220, maxSize: 520, container: 100, minOtherSize: 240 })).toEqual({ min: 0, max: 0 });
  });
});

describe('computeShellLayout (main column >= 520; right panel shrinks and hides first, then the sidebar)', () => {
  it('keeps the preferred widths when they fit', () => {
    expect(computeShellLayout({ width: 1440, sidebar: 248, right: 360 })).toEqual({ sidebar: 248, right: 360, sidebarMax: 420, rightMax: 640 });
    expect(computeShellLayout({ width: 1440, sidebar: null, right: 360 })).toMatchObject({ sidebar: null, right: 360 });
    expect(computeShellLayout({ width: 1440, sidebar: 248, right: null })).toMatchObject({ sidebar: 248, right: null, sidebarMax: 420 });
  });

  it('shrinks the right panel to its minimum before the sidebar', () => {
    expect(computeShellLayout({ width: 1440, sidebar: 420, right: 640 })).toMatchObject({ sidebar: 420, right: 498 });
    expect(computeShellLayout({ width: 1180, sidebar: 420, right: 640 })).toMatchObject({ sidebar: 378, right: 280 });
  });

  it('hides the right panel, then the sidebar, when even the minimums do not fit', () => {
    expect(computeShellLayout({ width: 1000, sidebar: 248, right: 360 })).toMatchObject({ sidebar: 248, right: null });
    expect(computeShellLayout({ width: 1000, sidebar: null, right: 640 })).toMatchObject({ sidebar: null, right: 479 });
    expect(computeShellLayout({ width: 700, sidebar: 248, right: 360 })).toMatchObject({ sidebar: null, right: null });
  });

  it('never lets main drop below 520 or a pane below its minimum or above its preference', () => {
    for (let width = 640; width <= 2000; width += 37) {
      for (const sidebar of [null, 200, 248, 420]) {
        for (const right of [null, 280, 360, 640]) {
          const l = computeShellLayout({ width, sidebar, right });
          const used = (l.sidebar === null ? 0 : l.sidebar + 1) + (l.right === null ? 0 : l.right + 1);
          if (l.sidebar !== null || l.right !== null) expect(width - used, JSON.stringify({ width, sidebar, right, l })).toBeGreaterThanOrEqual(MAIN_MIN_WIDTH);
          if (l.sidebar !== null) expect(l.sidebar).toBeGreaterThanOrEqual(PANE_SIZES.sidebar.min);
          if (l.sidebar !== null) expect(l.sidebar).toBeLessThanOrEqual(sidebar!);
          if (l.right !== null) expect(l.right).toBeGreaterThanOrEqual(PANE_SIZES.rightPanel.min);
          if (l.right !== null) expect(l.right).toBeLessThanOrEqual(right!);
          if (sidebar === null) expect(l.sidebar).toBeNull();
          if (right === null) expect(l.right).toBeNull();
          // A drag to the maximum still fits.
          if (l.sidebar !== null) {
            const grown = computeShellLayout({ width, sidebar: l.sidebarMax, right: l.right });
            expect(grown.sidebar).toBe(l.sidebarMax);
            expect(grown.right === null).toBe(l.right === null);
          }
        }
      }
    }
  });
});

describe('SplitPane', () => {
  it('renders the default size with separator semantics', () => {
    render(<Split />);
    const h = handle();
    expect(width()).toBe('300px');
    expect(h.tabIndex).toBe(0);
    expect(h.getAttribute('aria-orientation')).toBe('vertical');
    expect([h.getAttribute('aria-valuenow'), h.getAttribute('aria-valuemin'), h.getAttribute('aria-valuemax')]).toEqual(['300', '220', '520']);
    expect(sizedPane().textContent).toBe('list');
    expect(h.className).toContain('cursor-col-resize');
  });

  it('resizes with the arrow keys (±10 px), Home/End, clamped to min/max, and persists', () => {
    const onSizeChange = vi.fn();
    render(<Split onSizeChange={onSizeChange} />);
    const h = handle();
    fireEvent.keyDown(h, { key: 'ArrowRight' });
    expect(width()).toBe('310px');
    expect(onSizeChange).toHaveBeenLastCalledWith(310, true);
    expect(stored()).toBe('310');
    fireEvent.keyDown(h, { key: 'ArrowLeft' });
    fireEvent.keyDown(h, { key: 'ArrowLeft' });
    expect(width()).toBe('290px');
    fireEvent.keyDown(h, { key: 'End' });
    fireEvent.keyDown(h, { key: 'ArrowRight' });
    expect(width()).toBe('520px');
    fireEvent.keyDown(h, { key: 'Home' });
    fireEvent.keyDown(h, { key: 'ArrowLeft' });
    expect(width()).toBe('220px');
    expect(stored()).toBe('220');
    fireEvent.keyDown(h, { key: 'ArrowUp' });   // not this axis
    expect(width()).toBe('220px');
  });

  it('inverts the arrows for an end pane and uses up/down for a vertical split', () => {
    const { unmount } = render(<Split side="end" first={<div>main</div>} second={<div>panel</div>} />);
    fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
    expect(width()).toBe('310px');
    expect(sizedPane().textContent).toBe('panel');
    unmount();

    render(<Split direction="vertical" side="end" storageKey="test.dock" defaultSize={336} minSize={120} maxSize="75%" label="Resize terminal" />);
    const h = handle('Resize terminal');
    expect(h.getAttribute('aria-orientation')).toBe('horizontal');
    expect(h.className).toContain('cursor-row-resize');
    fireEvent.keyDown(h, { key: 'ArrowUp' });
    expect(sizedPane('Resize terminal').style.height).toBe('346px');
    fireEvent.keyDown(h, { key: 'ArrowDown' });
    fireEvent.keyDown(h, { key: 'ArrowDown' });
    expect(sizedPane('Resize terminal').style.height).toBe('326px');
    expect(stored('test.dock')).toBe('326');
  });

  it('drags once per animation frame, clamps, blocks text selection, and persists on release', () => {
    const onSizeChange = vi.fn();
    render(<Split onSizeChange={onSizeChange} />);
    const h = handle();
    drag(h, { x: 300 }, { x: 350 }, { x: 380 });
    expect(onSizeChange).not.toHaveBeenCalled();   // throttled until the frame
    expect(document.body.style.cursor).toBe('col-resize');
    expect(document.body.style.userSelect).toBe('none');
    expect(h.hasAttribute('data-dragging')).toBe(true);
    flushFrames();
    expect(onSizeChange).toHaveBeenCalledTimes(1);
    expect(onSizeChange).toHaveBeenLastCalledWith(380, false);
    expect(width()).toBe('380px');
    expect(stored()).toBeNull();   // not persisted mid-drag

    fireEvent.pointerMove(window, { pointerId: 1, clientX: 1200 });
    flushFrames();
    expect(width()).toBe('520px');
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 0 });   // another pointer is ignored
    expect(frames).toHaveLength(0);
    release();
    expect(onSizeChange).toHaveBeenLastCalledWith(520, true);
    expect(stored()).toBe('520');
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(handle().hasAttribute('data-dragging')).toBe(false);

    // Releasing before the frame still applies the last position.
    drag(handle(), { x: 520 }, { x: 400 });
    release();
    expect(width()).toBe('400px');
    expect(stored()).toBe('400');
  });

  it('collapses once when dragged below collapseBelow and keeps the size from before the drag', () => {
    const onCollapse = vi.fn();
    const onSizeChange = vi.fn();
    render(<Split collapseBelow={160} onCollapse={onCollapse} onSizeChange={onSizeChange} />);
    drag(handle(), { x: 300 }, { x: 180 });   // 180 px: above the threshold, clamps to the minimum
    flushFrames();
    expect(width()).toBe('220px');
    expect(onCollapse).not.toHaveBeenCalled();

    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150 });   // 150 px < 160
    flushFrames();
    expect(onCollapse).toHaveBeenCalledTimes(1);
    expect(width()).toBe('300px');
    expect(onSizeChange).toHaveBeenLastCalledWith(300, true);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100 });
    flushFrames();
    release();
    expect(onCollapse).toHaveBeenCalledTimes(1);
    expect(stored()).toBe('300');
  });

  it('resets to the default size on double-click', () => {
    render(<Split />);
    fireEvent.keyDown(handle(), { key: 'End' });
    expect(width()).toBe('520px');
    fireEvent.doubleClick(handle());
    expect(width()).toBe('300px');
    expect(stored()).toBe('300');
  });

  it('restores a persisted size per storageKey and ignores invalid values', () => {
    window.localStorage.setItem(paneStorageKey(KEY), '410');
    window.localStorage.setItem(paneStorageKey('test.other'), 'wide');
    window.localStorage.setItem(paneStorageKey('test.big'), '9000');
    render(
      <>
        <Split />
        <Split storageKey="test.other" label="Resize other" />
        <Split storageKey="test.big" label="Resize big" />
      </>,
    );
    expect(width()).toBe('410px');
    expect(width('Resize other')).toBe('300px');
    expect(width('Resize big')).toBe('300px');
  });

  it('keeps working when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    render(<Split />);
    expect(width()).toBe('300px');
    expect(() => fireEvent.keyDown(handle(), { key: 'ArrowRight' })).not.toThrow();
    expect(width()).toBe('310px');
    drag(handle(), { x: 310 }, { x: 350 });
    flushFrames();
    expect(() => release()).not.toThrow();
    expect(width()).toBe('350px');
    expect(setItem).toHaveBeenCalled();
    fireEvent.doubleClick(handle());
    expect(width()).toBe('300px');
  });

  it('follows a controlled size and reports changes without persisting itself', () => {
    const onSizeChange = vi.fn();
    const { rerender } = render(<Split size={260} onSizeChange={onSizeChange} />);
    expect(width()).toBe('260px');
    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(onSizeChange).toHaveBeenLastCalledWith(270, true);
    expect(width()).toBe('260px');   // the owner decides
    expect(stored()).toBeNull();
    rerender(<Split size={900} onSizeChange={onSizeChange} />);
    expect(width()).toBe('520px');   // rendering still clamps
  });

  it('clamps to the measured container (percent max, minOtherSize) and re-clamps when it resizes', () => {
    let containerWidth = 800;
    let observed: (() => void) | undefined;
    class FakeResizeObserver {
      constructor(cb: () => void) {
        observed = cb;
      }
      observe() {}
      disconnect() {
        observed = undefined;
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const rect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.split ? ({ width: containerWidth, height: 400 } as DOMRect) : rect.call(this);
    });

    const { unmount } = render(<Split defaultSize={450} maxSize="50%" />);
    expect(width()).toBe('400px');
    expect(handle().getAttribute('aria-valuemax')).toBe('400');
    unmount();

    render(<Split defaultSize={450} minOtherSize={500} />);
    expect(width()).toBe('299px');   // 800 - 1 (handle) - 500
    containerWidth = 600;
    act(() => observed?.());
    expect(width()).toBe('99px');   // the other pane keeps its minimum
    expect(handle().getAttribute('aria-valuemin')).toBe('99');
    containerWidth = 1400;
    act(() => observed?.());
    expect(width()).toBe('450px');   // the preference comes back
    vi.unstubAllGlobals();
  });

  it('omits the handle when the sized child is missing, without remounting the fill pane', () => {
    let mounts = 0;
    function Fill() {
      useEffect(() => {
        mounts += 1;
      }, []);
      return <div>preview</div>;
    }
    const { rerender } = render(<Split second={<Fill />} />);
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    rerender(<Split first={null} second={<Fill />} />);
    expect(screen.queryByRole('separator')).toBeNull();
    rerender(<Split first={false} second={<Fill />} />);
    rerender(<Split second={<Fill />} />);
    expect(handle()).toBeTruthy();
    expect(width()).toBe('300px');
    expect(mounts).toBe(1);
  });

  it('restores the cursor and text selection when unmounted mid-drag', () => {
    const { unmount } = render(<Split />);
    drag(handle(), { x: 300 }, { x: 320 });
    expect(document.body.style.userSelect).toBe('none');
    unmount();
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(() => {
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 400 });
      flushFrames();
    }).not.toThrow();
  });
});
