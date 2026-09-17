// @vitest-environment jsdom
// DESIGN §0 R1 title bar (session title · project, no project selector, no connection status) and R2 shell panes (AppShell).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Conversation, Project, SessionSummary } from '@shared/models';
import { AppShell } from '../../../../src/renderer/src/components/layout/AppShell';
import { TitleBar } from '../../../../src/renderer/src/components/layout/TitleBar';
import { TitleBarCenter } from '../../../../src/renderer/src/components/layout/TitleBarSlot';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { PANE_SIZES, paneStorageKey, useUiStore } from '../../../../src/renderer/src/state/uiStore';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const project = (id: string, name: string): Project => ({ id, name, path: `/Users/alex/Projects/${name.toLowerCase()}`, addedAt: 0 });
const summary = (id: string, projectId: string, title: string): SessionSummary => ({
  conversation: { id, projectId, title, cwd: '/Users/alex/Projects/harbor', createdAt: 0, updatedAt: 0, permissionMode: 'default', segments: [], origin: 'app' } as Conversation,
  status: 'idle',
});

let frames: FrameRequestCallback[] = [];
const realRaf = window.requestAnimationFrame;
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
  useUiStore.setState(
    {
      ...initialUi, route: { name: 'home' }, windowWidth: 1440, sidebarOpen: true, rightPanelOpen: true, rightPanelForced: false,
      sidebarWidth: PANE_SIZES.sidebar.default, rightPanelWidth: PANE_SIZES.rightPanel.default, paletteOpen: false,
    },
    true,
  );
  useProjectsStore.setState(
    {
      ...initialProjects,
      projects: [project('proj-harbor', 'Harbor'), project('proj-tempo', 'Tempo')],
      summaries: [summary('conv-carer-home', 'proj-harbor', 'Carer home layout pass'), summary('conv-repeat', 'proj-tempo', 'Weekly repeat rules')],
    },
    true,
  );
});
afterEach(() => {
  cleanup();
  window.requestAnimationFrame = realRaf;
  document.body.removeAttribute('style');
});

const handle = (name: string) => screen.getByRole('separator', { name });
const paneWidth = (name: string) => document.getElementById(handle(name).getAttribute('aria-controls')!)!.style.width;
const drag = (name: string, fromX: number, toX: number) => {
  fireEvent.pointerDown(handle(name), { button: 0, pointerId: 1, clientX: fromX });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: toX });
  flushFrames();
  act(() => {
    fireEvent.pointerUp(window, { pointerId: 1 });
  });
};

function Shell({ right = true }: { right?: boolean }) {
  return (
    <AppShell sidebar={<div>sidebar body</div>} rightPanel={right ? <div>changes body</div> : undefined}>
      <div>main body</div>
    </AppShell>
  );
}

describe('TitleBar (R1)', () => {
  it('shows the current session title and project, and nothing outside a session', () => {
    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-carer-home', tab: 'chat' } });
    render(<Shell />);
    const bar = screen.getByRole('banner');
    expect(screen.getByTestId('titlebar-session').textContent).toBe('Carer home layout pass·Harbor');
    expect(screen.getByTestId('titlebar-session').getAttribute('title')).toBe('Carer home layout pass · Harbor');
    expect(screen.getByTestId('titlebar-session').className).toContain('text-text-3');

    act(() => useUiStore.setState({ route: { name: 'session', conversationId: 'conv-repeat', tab: 'git' } }));
    expect(bar.textContent).toContain('Weekly repeat rules·Tempo');
    act(() => useUiStore.setState({ route: { name: 'handoff', conversationId: 'conv-carer-home', toAccountId: 'acc-claude' } }));
    expect(bar.textContent).toContain('Carer home layout pass·Harbor');

    act(() => useUiStore.setState({ route: { name: 'home' } }));
    expect(screen.queryByTestId('titlebar-session')).toBeNull();
    act(() => useUiStore.setState({ route: { name: 'session', conversationId: 'conv-unknown', tab: 'chat' } }));   // not loaded yet
    expect(screen.queryByTestId('titlebar-session')).toBeNull();
  });

  it('has no project selector and no connection status', () => {
    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-carer-home', tab: 'chat' } });
    render(<Shell />);
    const bar = screen.getByRole('banner');
    expect(bar.textContent).not.toMatch(/Connected|Connecting|Disconnected|All workspaces|All projects/);
    expect(screen.queryByRole('button', { name: /workspace|project/i })).toBeNull();
    expect(bar.querySelector('[aria-haspopup]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    const names = [...bar.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Hide sidebar', 'Hide right panel', 'Open command palette']);
    for (const b of bar.querySelectorAll('button')) expect(b.className).toContain('no-drag');
    expect(bar.className).toContain('titlebar-drag');
  });

  it('toggles the sidebar and right panel, and shows the right-panel toggle only with a right panel', () => {
    const { unmount } = render(<Shell />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide right panel' }));
    expect(ui().rightPanelOpen).toBe(false);
    expect(screen.queryByTestId('shell-right')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show right panel' }));
    expect(screen.getByTestId('shell-right')).toBeTruthy();
    unmount();

    render(<Shell right={false} />);
    expect(screen.queryByRole('button', { name: /right panel/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open command palette' })).toBeTruthy();
  });

  it('minimal variant: traffic lights and centre only; TitleBarCenter still replaces the centre', () => {
    const { unmount } = render(<TitleBar variant="minimal" center={<span>step 1 of 3</span>} rightPanelToggle />);
    expect(screen.getByRole('banner').querySelectorAll('button')).toHaveLength(0);
    expect(screen.getByText('step 1 of 3')).toBeTruthy();
    unmount();

    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-carer-home', tab: 'chat' } });
    render(
      <AppShell sidebar={<div />}>
        <TitleBarCenter>
          <span>Mission control</span>
        </TitleBarCenter>
      </AppShell>,
    );
    expect(screen.queryByTestId('titlebar-session')).toBeNull();
    expect(screen.getByRole('banner').textContent).toContain('Mission control');
  });
});

describe('AppShell panes (R2)', () => {
  it('renders the sidebar and right panel at their stored widths with resize handles', () => {
    useUiStore.setState({ sidebarWidth: 300, rightPanelWidth: 400 });
    render(<Shell />);
    expect(paneWidth('Resize sidebar')).toBe('300px');
    expect(paneWidth('Resize right panel')).toBe('400px');
    expect(screen.getByTestId('shell-sidebar').textContent).toBe('sidebar body');
    expect(screen.getByTestId('shell-right').textContent).toBe('changes body');
    expect(handle('Resize sidebar').getAttribute('aria-valuemax')).toBe('420');
  });

  it('resizes with the keyboard and persists through uiStore', () => {
    render(<Shell />);
    fireEvent.keyDown(handle('Resize sidebar'), { key: 'ArrowRight' });
    expect(ui().sidebarWidth).toBe(258);
    expect(paneWidth('Resize sidebar')).toBe('258px');
    expect(window.localStorage.getItem(paneStorageKey('sidebar'))).toBe('258');
    fireEvent.keyDown(handle('Resize right panel'), { key: 'ArrowLeft' });   // the right panel grows to the left
    expect(ui().rightPanelWidth).toBe(370);
    expect(window.localStorage.getItem(paneStorageKey('rightPanel'))).toBe('370');
    fireEvent.doubleClick(handle('Resize right panel'));
    expect(ui().rightPanelWidth).toBe(360);
  });

  it('drags the sidebar, persisting only on release', () => {
    render(<Shell />);
    fireEvent.pointerDown(handle('Resize sidebar'), { button: 0, pointerId: 1, clientX: 248 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 330 });
    flushFrames();
    expect(ui().sidebarWidth).toBe(330);
    expect(window.localStorage.getItem(paneStorageKey('sidebar'))).toBeNull();
    act(() => {
      fireEvent.pointerUp(window, { pointerId: 1 });
    });
    expect(window.localStorage.getItem(paneStorageKey('sidebar'))).toBe('330');
  });

  it('closes the sidebar when dragged below 160 px; the toggle restores the last width', () => {
    useUiStore.setState({ sidebarWidth: 320 });
    render(<Shell />);
    drag('Resize sidebar', 320, 150);   // 320 - 170 = 150 px < 160
    expect(ui().sidebarOpen).toBe(false);
    expect(screen.queryByTestId('shell-sidebar')).toBeNull();
    expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
    expect(ui().sidebarWidth).toBe(320);
    expect(document.body.style.userSelect).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    expect(paneWidth('Resize sidebar')).toBe('320px');
  });

  it('hides the right panel when dragged below 220 px; the toggle restores the last width', () => {
    render(<Shell />);
    drag('Resize right panel', 1080, 1230);   // 360 - 150 = 210 px < 220
    expect(ui().rightPanelOpen).toBe(false);
    expect(screen.queryByTestId('shell-right')).toBeNull();
    expect(ui().rightPanelWidth).toBe(360);
    fireEvent.click(screen.getByRole('button', { name: 'Show right panel' }));
    expect(paneWidth('Resize right panel')).toBe('360px');
  });

  it('keeps the main column at least 520 px as the window narrows: right panel first, then the sidebar', () => {
    useUiStore.setState({ sidebarWidth: 420, rightPanelWidth: 640 });
    render(<Shell />);
    expect(paneWidth('Resize right panel')).toBe('498px');   // 1440 - 520 - 421 - 1
    expect(handle('Resize right panel').getAttribute('aria-valuemax')).toBe('498');

    act(() => ui().setWindowWidth(1100));   // below 1180 the right panel auto-hides
    expect(screen.queryByTestId('shell-right')).toBeNull();
    expect(paneWidth('Resize sidebar')).toBe('420px');
    fireEvent.click(screen.getByRole('button', { name: 'Show right panel' }));   // ⌘⇧C reveal
    expect(paneWidth('Resize right panel')).toBe('280px');
    expect(paneWidth('Resize sidebar')).toBe('298px');   // 1100 - 520 - 281 - 1
    expect(handle('Resize sidebar').getAttribute('aria-valuemax')).toBe('298');

    act(() => ui().setWindowWidth(1000));
    expect(screen.queryByTestId('shell-right')).toBeNull();
    expect(paneWidth('Resize sidebar')).toBe('420px');
    act(() => ui().setWindowWidth(700));
    expect(screen.queryByTestId('shell-sidebar')).toBeNull();
    expect(screen.getByTestId('shell-main').textContent).toBe('main body');

    act(() => ui().setWindowWidth(1440));
    expect(paneWidth('Resize sidebar')).toBe('420px');
    expect(paneWidth('Resize right panel')).toBe('498px');
    expect([ui().sidebarWidth, ui().rightPanelWidth, ui().sidebarOpen]).toEqual([420, 640, true]);   // preferences untouched
  });

  it('keeps the main view mounted when the side panes toggle', () => {
    render(<Shell />);
    const main = screen.getByTestId('shell-main');
    act(() => ui().toggleSidebar());
    act(() => ui().toggleRightPanel());
    expect(screen.queryByTestId('shell-sidebar')).toBeNull();
    expect(screen.queryByTestId('shell-right')).toBeNull();
    act(() => ui().toggleSidebar());
    act(() => ui().toggleRightPanel());
    expect(screen.getByTestId('shell-main')).toBe(main);
  });
});
