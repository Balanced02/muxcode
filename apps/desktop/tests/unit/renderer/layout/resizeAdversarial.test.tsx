// @vitest-environment jsdom
// Adversarial checks for DESIGN §0 R1/R2 (renderer-layout review): pointer capture and selection guards, drag lifecycle edge cases,
// preferences surviving narrow-window collapses/resets, main column >= 520 while resizing, persistence across a reload,
// storage failures in uiStore, and no project selector / connection status left in the renderer sources.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Project, SessionSummary } from '@shared/models';
import { AppShell } from '../../../../src/renderer/src/components/layout/AppShell';
import { SplitPane, type SplitPaneProps } from '../../../../src/renderer/src/components/layout/ResizablePanes';
import { computeShellLayout } from '../../../../src/renderer/src/components/layout/shellLayout';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import {
  MAIN_MIN_WIDTH, PANE_SIZES, paneStorageKey, readPaneSize, useUiStore, writePaneSize,
} from '../../../../src/renderer/src/state/uiStore';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let frames: FrameRequestCallback[] = [];
const realRaf = window.requestAnimationFrame;
const realCancel = window.cancelAnimationFrame;
const flushFrames = () =>
  act(() => {
    const pending = frames;
    frames = [];
    for (const cb of pending) cb(0);
  });

const ui = useUiStore.getState;
const initialUi = useUiStore.getState();
const initialProjects = useProjectsStore.getState();

beforeEach(() => {
  window.localStorage.clear();
  frames = [];
  window.requestAnimationFrame = (cb) => frames.push(cb);
  window.cancelAnimationFrame = () => undefined;
  useUiStore.setState(
    {
      ...initialUi, route: { name: 'home' }, windowWidth: 1440, sidebarOpen: true, rightPanelOpen: true, rightPanelForced: false,
      sidebarWidth: PANE_SIZES.sidebar.default, rightPanelWidth: PANE_SIZES.rightPanel.default, paletteOpen: false,
    },
    true,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.requestAnimationFrame = realRaf;
  window.cancelAnimationFrame = realCancel;
  document.body.removeAttribute('style');
});

const handle = (name: string) => screen.getByRole('separator', { name });
const paneEl = (name: string) => document.getElementById(handle(name).getAttribute('aria-controls')!)!;
const px = (name: string) => Number.parseFloat(paneEl(name).style.width);
const up = () =>
  act(() => {
    fireEvent.pointerUp(window, { pointerId: 1 });
  });
const dragTo = (name: string, fromX: number, toX: number) => {
  fireEvent.pointerDown(handle(name), { button: 0, pointerId: 1, clientX: fromX });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: toX });
  flushFrames();
  up();
};

function Shell({ right = true }: { right?: boolean }) {
  return (
    <AppShell sidebar={<div>sidebar body</div>} rightPanel={right ? <div>changes body</div> : undefined}>
      <div>main body <span className="selectable">selectable transcript text</span></div>
    </AppShell>
  );
}

function Split(props: Partial<SplitPaneProps>) {
  return (
    <SplitPane direction="horizontal" side="start" storageKey="adv.list" defaultSize={300} minSize={220} maxSize={520} label="Resize list" {...props}>
      <div>list</div>
      <div>preview</div>
    </SplitPane>
  );
}

/** Rendered main width = window − rendered side panes − their 1 px handles. */
const mainWidth = () => {
  const w = ui().windowWidth;
  const s = screen.queryByRole('separator', { name: 'Resize sidebar' }) ? px('Resize sidebar') + 1 : 0;
  const r = screen.queryByRole('separator', { name: 'Resize right panel' }) ? px('Resize right panel') + 1 : 0;
  return w - s - r;
};

describe('ResizeHandle pointer lifecycle', () => {
  it('captures the pointer, prevents the default (no text selection or focus steal) and releases on pointerup', () => {
    render(<Split />);
    const h = handle('Resize list');
    let captured: number | null = null;
    const set = vi.fn((id: number) => {
      captured = id;
    });
    const release = vi.fn(() => {
      captured = null;
    });
    Object.assign(h, { setPointerCapture: set, hasPointerCapture: (id: number) => captured === id, releasePointerCapture: release });

    const notCancelled = fireEvent.pointerDown(h, { button: 0, pointerId: 7, clientX: 300 });
    expect(notCancelled).toBe(false);   // default prevented
    expect(set).toHaveBeenCalledWith(7);
    expect(document.body.style.userSelect).toBe('none');
    expect(document.body.style.getPropertyValue('-webkit-user-select')).toBe('none');
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 340 });
    flushFrames();
    expect(px('Resize list')).toBe(340);
    act(() => {
      fireEvent.pointerUp(window, { pointerId: 7 });
    });
    expect(release).toHaveBeenCalledWith(7);
    expect(document.body.style.userSelect).toBe('');
    expect(window.localStorage.getItem(paneStorageKey('adv.list'))).toBe('340');
  });

  it('ignores secondary buttons and a second pointerdown during a drag', () => {
    const onSizeChange = vi.fn();
    render(<Split onSizeChange={onSizeChange} />);
    const h = handle('Resize list');
    fireEvent.pointerDown(h, { button: 2, pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 400 });
    flushFrames();
    expect(onSizeChange).not.toHaveBeenCalled();
    expect(document.body.style.cursor).toBe('');

    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: 300 });
    fireEvent.pointerDown(h, { button: 0, pointerId: 2, clientX: 0 });   // ignored: the first drag owns the handle
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 320 });
    flushFrames();
    expect(onSizeChange).toHaveBeenLastCalledWith(320, false);
    up();
    expect(onSizeChange).toHaveBeenLastCalledWith(320, true);
  });

  it('ends the drag (and persists) on window blur and on pointercancel', () => {
    render(<Split />);
    fireEvent.pointerDown(handle('Resize list'), { button: 0, pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 360 });
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(px('Resize list')).toBe(360);   // the pending frame is applied before ending
    expect(window.localStorage.getItem(paneStorageKey('adv.list'))).toBe('360');
    expect(document.body.style.cursor).toBe('');
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 500 });
    flushFrames();
    expect(px('Resize list')).toBe(360);   // listeners are gone

    fireEvent.pointerDown(handle('Resize list'), { button: 0, pointerId: 3, clientX: 360 });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 380 });
    flushFrames();
    act(() => {
      fireEvent.pointerCancel(window, { pointerId: 3 });
    });
    expect(handle('Resize list').hasAttribute('data-dragging')).toBe(false);
    expect(window.localStorage.getItem(paneStorageKey('adv.list'))).toBe('380');
  });

  it('a click without movement or a stale animation frame never writes a size', () => {
    const onSizeChange = vi.fn();
    render(<Split onSizeChange={onSizeChange} />);
    fireEvent.pointerDown(handle('Resize list'), { button: 0, pointerId: 1, clientX: 300 });
    up();
    expect(onSizeChange).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(paneStorageKey('adv.list'))).toBeNull();

    // Frame requested, drag released (cancel is a no-op here), then the stale frame fires after a new drag started elsewhere.
    fireEvent.pointerDown(handle('Resize list'), { button: 0, pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 330 });
    up();
    expect(onSizeChange).toHaveBeenLastCalledWith(330, true);
    const calls = onSizeChange.mock.calls.length;
    flushFrames();
    expect(onSizeChange.mock.calls.length).toBe(calls);
  });

  it('adopts the size stored under a new storageKey', () => {
    window.localStorage.setItem(paneStorageKey('adv.files'), '410');
    window.localStorage.setItem(paneStorageKey('adv.git'), '260');
    const { rerender } = render(<Split storageKey="adv.files" />);
    expect(px('Resize list')).toBe(410);
    rerender(<Split storageKey="adv.git" />);
    expect(px('Resize list')).toBe(260);
    fireEvent.keyDown(handle('Resize list'), { key: 'ArrowRight' });
    expect(window.localStorage.getItem(paneStorageKey('adv.git'))).toBe('270');
    expect(window.localStorage.getItem(paneStorageKey('adv.files'))).toBe('410');
  });

  it('double-click reset stores the default even when the container clamps the rendered size', () => {
    class FakeResizeObserver {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const rect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.split ? ({ width: 500, height: 400 } as DOMRect) : rect.call(this);
    });
    window.localStorage.setItem(paneStorageKey('adv.list'), '480');
    render(<Split minOtherSize={240} />);
    expect(px('Resize list')).toBe(259);   // 500 − 1 − 240
    fireEvent.doubleClick(handle('Resize list'));
    expect(window.localStorage.getItem(paneStorageKey('adv.list'))).toBe('300');
    expect(px('Resize list')).toBe(259);
  });
});

describe('AppShell preferences at narrow widths (R2: toggles restore the last size; widening restores preferences)', () => {
  it('rendered widths equal the store preference clamped to the fitted maximum (so drags never jump)', () => {
    for (let width = 1000; width <= 1700; width += 23) {
      for (const sidebar of [200, 248, 333, 420]) {
        for (const right of [280, 360, 505, 640]) {
          const l = computeShellLayout({ width, sidebar, right });
          const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
          if (l.sidebar !== null) expect(clamp(sidebar, PANE_SIZES.sidebar.min, l.sidebarMax), `${width}/${sidebar}/${right}`).toBe(l.sidebar);
          if (l.right !== null) expect(clamp(right, PANE_SIZES.rightPanel.min, l.rightMax), `${width}/${sidebar}/${right}`).toBe(l.right);
        }
      }
    }
  });

  it('collapsing a squeezed sidebar keeps the preferred width', () => {
    useUiStore.setState({ windowWidth: 1100, sidebarWidth: 420, rightPanelWidth: 640, rightPanelOpen: true, rightPanelForced: true });
    window.localStorage.setItem(paneStorageKey('sidebar'), '420');
    render(<Shell />);
    expect(px('Resize sidebar')).toBe(298);
    dragTo('Resize sidebar', 298, 100);
    expect(ui().sidebarOpen).toBe(false);
    expect(ui().sidebarWidth).toBe(420);
    expect(window.localStorage.getItem(paneStorageKey('sidebar'))).toBe('420');
    act(() => ui().setRightPanelOpen(false));
    act(() => ui().toggleSidebar());
    expect(px('Resize sidebar')).toBe(420);
  });

  it('collapsing a squeezed right panel keeps the preferred width', () => {
    useUiStore.setState({ windowWidth: 1180, sidebarWidth: 420, rightPanelWidth: 640 });
    render(<Shell />);
    expect(px('Resize right panel')).toBe(280);
    const x = 1180 - 280;
    dragTo('Resize right panel', x, x + 100);   // 180 px < 220
    expect(ui().rightPanelOpen).toBe(false);
    expect(ui().rightPanelWidth).toBe(640);
    act(() => ui().setWindowWidth(1600));
    act(() => ui().toggleRightPanel());
    expect(px('Resize right panel')).toBe(640);
  });

  it('double-click reset in a squeezed window stores the default preference, rendering still fits', () => {
    useUiStore.setState({ windowWidth: 1180, sidebarWidth: 420, rightPanelWidth: 640 });
    render(<Shell />);
    expect(px('Resize right panel')).toBe(280);
    fireEvent.doubleClick(handle('Resize right panel'));
    expect(ui().rightPanelWidth).toBe(PANE_SIZES.rightPanel.default);
    expect(px('Resize right panel')).toBe(280);
    expect(mainWidth()).toBeGreaterThanOrEqual(MAIN_MIN_WIDTH);
  });

  it('sized panes opt out of the reduced-motion 1 ms transition (no one-frame lag while resizing)', () => {
    render(<Shell />);
    for (const name of ['Resize sidebar', 'Resize right panel']) expect(paneEl(name).className).toContain('transition-none');
  });

  it('keyboard and drags never push the main column below 520 px', () => {
    useUiStore.setState({ windowWidth: 1180 });
    render(<Shell />);
    fireEvent.keyDown(handle('Resize sidebar'), { key: 'End' });
    expect(mainWidth()).toBeGreaterThanOrEqual(MAIN_MIN_WIDTH);
    expect(px('Resize right panel')).toBeGreaterThanOrEqual(PANE_SIZES.rightPanel.min);
    fireEvent.keyDown(handle('Resize right panel'), { key: 'End' });
    expect(mainWidth()).toBeGreaterThanOrEqual(MAIN_MIN_WIDTH);
    dragTo('Resize right panel', 900, -2000);
    expect(mainWidth()).toBeGreaterThanOrEqual(MAIN_MIN_WIDTH);
    dragTo('Resize sidebar', 300, 4000);
    expect(mainWidth()).toBe(MAIN_MIN_WIDTH);
    for (const w of [1440, 1300, 1181, 1100, 1000]) {
      act(() => ui().setWindowWidth(w));
      expect(mainWidth(), String(w)).toBeGreaterThanOrEqual(MAIN_MIN_WIDTH);
    }
  });

  it('resize handles live below the title bar (not in the drag region)', () => {
    render(<Shell />);
    const bar = screen.getByRole('banner');
    for (const sep of screen.getAllByRole('separator')) {
      expect(bar.contains(sep)).toBe(false);
      expect(sep.closest('.titlebar-drag')).toBeNull();
    }
  });

  it('dragging does not start a text selection over the transcript', () => {
    render(<Shell />);
    const h = handle('Resize sidebar');
    expect(fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: 248 })).toBe(false);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 900 });
    flushFrames();
    expect(window.getSelection()?.toString() ?? '').toBe('');
    expect(document.body.style.userSelect).toBe('none');
    up();
  });
});

describe('TitleBar session title edge cases', () => {
  const project = (id: string, name: string): Project => ({ id, name, path: `/Users/alex/Projects/${name.toLowerCase()}`, addedAt: 0 });
  const summary = (id: string, projectId: string, title: string): SessionSummary => ({
    conversation: { id, projectId, title, cwd: '/Users/alex/Projects/harbor', createdAt: 0, updatedAt: 0, permissionMode: 'default', segments: [], origin: 'app' } as Conversation,
    status: 'idle',
  });
  afterEach(() => useProjectsStore.setState(initialProjects, true));

  it('shows the title alone when the project is unknown, and nothing for an empty title', () => {
    useProjectsStore.setState({ ...initialProjects, projects: [], summaries: [summary('conv-a', 'proj-gone', 'Routine editor work'), summary('conv-b', 'proj-harbor', '')] }, true);
    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-a', tab: 'chat' } });
    render(<Shell />);
    expect(screen.getByTestId('titlebar-session').textContent).toBe('Routine editor work');
    act(() => useUiStore.setState({ route: { name: 'session', conversationId: 'conv-b', tab: 'chat' } }));
    expect(screen.queryByTestId('titlebar-session')).toBeNull();
  });

  it('updates live when the session is renamed', () => {
    useProjectsStore.setState({ ...initialProjects, projects: [project('proj-harbor', 'Harbor')], summaries: [summary('conv-a', 'proj-harbor', 'Carer home layout pass')] }, true);
    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-a', tab: 'chat' } });
    render(<Shell />);
    act(() => useProjectsStore.setState({ summaries: [summary('conv-a', 'proj-harbor', 'Availability sync fix')] }));
    expect(screen.getByTestId('titlebar-session').getAttribute('title')).toBe('Availability sync fix · Harbor');
  });
});

describe('uiStore pane sizes', () => {
  it('reads persisted sizes at startup (reload) and rejects junk', async () => {
    window.localStorage.setItem(paneStorageKey('sidebar'), '333');
    window.localStorage.setItem(paneStorageKey('rightPanel'), 'NaN');
    window.localStorage.setItem(paneStorageKey('terminalDock'), '90');   // below the dock minimum
    vi.resetModules();
    const fresh = await import('../../../../src/renderer/src/state/uiStore');
    const s = fresh.useUiStore.getState();
    expect([s.sidebarWidth, s.rightPanelWidth, s.terminalHeight]).toEqual([333, 360, 336]);
    for (const junk of ['Infinity', '-5', '1e9', ' ', '12px']) {
      window.localStorage.setItem(paneStorageKey('x'), junk);
      expect(readPaneSize('x', 300, 220, 520), junk).toBe(300);
    }
  });

  it('setters clamp, round, ignore non-finite input and survive a throwing localStorage', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    expect(() => ui().setSidebarWidth(9000)).not.toThrow();
    expect(ui().sidebarWidth).toBe(420);
    ui().setSidebarWidth(250.6);
    expect(ui().sidebarWidth).toBe(251);
    ui().setRightPanelWidth(Number.NaN);
    expect(ui().rightPanelWidth).toBe(280);
    expect(() => ui().setTerminalHeight(10)).not.toThrow();
    expect(ui().terminalHeight).toBe(120);
    expect(() => writePaneSize('x', 1)).not.toThrow();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(readPaneSize('sidebar', 248)).toBe(248);
  });
});

describe('R1 cleanup', () => {
  it('no WorkspaceSelector or connection status remains in the renderer sources', () => {
    const root = join(__dirname, '../../../../src/renderer/src');
    expect(existsSync(join(root, 'components/layout/WorkspaceSelector.tsx'))).toBe(false);
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx?|css)$/.test(name) && /WorkspaceSelector|ConnectionStatus/.test(readFileSync(p, 'utf8'))) hits.push(p);
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});
