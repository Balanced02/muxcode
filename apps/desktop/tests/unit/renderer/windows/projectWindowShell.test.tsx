// @vitest-environment jsdom
// A project's own window, its shell (DESIGN §6.21, ARCHITECTURE §6.2 "Project windows in the renderer"): Back and ⌘[ never leave the
// project; New project and Add project… go to the main window; its right panel is kept under its own key, never in the main window's
// setting; a folder dropped on its sidebar adds no project; its "N need you" pill leaves out its own sessions; its Move back shows the
// glyph alone below 760 px; its sessions open in windows of their own from their row's menu, ⌘⇧O and Session › Open in New Window; and
// its rows can be dragged out. Against the mock backend, placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../../src/renderer/src/App';
import { Sidebar } from '../../../../src/renderer/src/components/sidebar/Sidebar';
import { NeedYouPill } from '../../../../src/renderer/src/components/windows/NeedYouPill';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { goBack } from '../../../../src/renderer/src/lib/back';
import { SESSION_DRAG_TYPE } from '../../../../src/renderer/src/lib/fileDrop';
import { runMenuAction } from '../../../../src/renderer/src/lib/menuActions';
import { readLocation, type Route } from '../../../../src/renderer/src/lib/router';
import { handleShortcutEvent } from '../../../../src/renderer/src/lib/shortcuts';
import { resetTearOffForTests } from '../../../../src/renderer/src/lib/tearOff';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { initialRightPanelOpen, useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { installDomShims, resetSessionStore } from '../session/fixtures';

// App can mount a terminal dock: xterm measures the display through window.matchMedia, which jsdom lacks. Stubbed for this file.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const HARBOR = 'proj-harbor';
const TEMPO = 'proj-tempo';
const CARER = 'conv-carer-home';               // Harbor
const ROUTINE_EDITOR = 'conv-routine-editor';  // Harbor, idle
const REPEAT = 'conv-repeat-rules';            // Tempo
const RIGHT_PANEL_KEY = 'muxcode.project.rightPanelOpen';
const initialUi = useUiStore.getState();
const loaded = { projects: useProjectsStore.getState() };

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
  loaded.projects = useProjectsStore.getState();
});
beforeEach(() => {
  window.localStorage.clear();
  setWindowModeForTests({ kind: 'project', projectId: HARBOR });
  window.history.replaceState(null, '', `/?project=${HARBOR}#/w/${HARBOR}`);
  useUiStore.setState({
    ...initialUi, route: { name: 'workspace', projectId: HARBOR }, query: {}, backStack: [], canGoBack: false, windowWidth: 1440,
  }, true);
  useProjectsStore.setState(loaded.projects, true);
  resetWindowsStoreForTests();
  useWindowsStore.setState({ tookOver: true });
  useWindowsStore.getState().apply({ popped: [], handover: [], projects: [HARBOR] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  resetTearOffForTests();
  useUiStore.getState().closeAllOverlays();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
});

/** Navigate like the app does: hash change -> setLocation (bootstrap is not running in unit tests). */
function go(route: Route): void {
  useUiStore.getState().navigate(route);
  useUiStore.getState().setLocation(readLocation());
}

/** The hash change a Back makes, heard as bootstrap would. */
function settle(): void {
  useUiStore.getState().setLocation(readLocation());
}

const keydown = (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const e = new KeyboardEvent('keydown', { metaKey: true, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'target', { value: target });
  return e;
};
const cmdBracket = () => keydown({ key: '[', code: 'BracketLeft' });
const cmdN = () => keydown({ key: 'n', code: 'KeyN' });
const cmdShiftO = (target?: EventTarget) => keydown({ key: 'O', code: 'KeyO', shiftKey: true }, target);

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const row = (id: string) => document.querySelector<HTMLElement>(`[data-session-row="${id}"]`)!;

describe('Back and ⌘[ in a project window', () => {
  it('go back to the project’s page from one of its sessions, also in a window that opened straight at the session', () => {
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue(undefined);
    go({ name: 'workspace', projectId: HARBOR });
    go({ name: 'session', conversationId: CARER, tab: 'chat' });
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: CARER, tab: 'chat' });
    goBack();
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'workspace', projectId: HARBOR });
    // ⌘[ is the same Back.
    go({ name: 'session', conversationId: ROUTINE_EDITOR, tab: 'git' });
    expect(handleShortcutEvent(cmdBracket(), true)).toBe(true);
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'workspace', projectId: HARBOR });
    // The window opened at the session the main window showed (popOutProject's hash): nothing on its stack, and Back is its page.
    window.history.replaceState(null, '', `/?project=${HARBOR}#/s/${CARER}`);
    useUiStore.setState({ route: { name: 'session', conversationId: CARER, tab: 'chat' }, backStack: [], canGoBack: false });
    goBack();
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'workspace', projectId: HARBOR });
    useUiStore.setState({ route: { name: 'session', conversationId: CARER, tab: 'chat' }, backStack: [], canGoBack: false });
    window.history.replaceState(null, '', `/?project=${HARBOR}#/s/${CARER}`);
    handleShortcutEvent(cmdBracket(), true);
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'workspace', projectId: HARBOR });
    expect(showMain).not.toHaveBeenCalled();
  });

  it('skip every place that is not the project’s, hand nothing to the main window, and end at the project’s page, never home', () => {
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue(undefined);
    go({ name: 'session', conversationId: CARER, tab: 'chat' });
    // A stack that somehow holds other places (the page's first route, an app page, another project, another project's session).
    useUiStore.setState({
      backStack: [
        { name: 'home' },
        { name: 'workspace', projectId: HARBOR },
        { name: 'settings' },
        { name: 'workspace', projectId: TEMPO },
        { name: 'session', conversationId: REPEAT, tab: 'chat' },
      ],
    });
    goBack();
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'workspace', projectId: HARBOR });
    // Nothing of the project left on the stack: Back (and ⌘[) falls back to the project's page.
    go({ name: 'session', conversationId: ROUTINE_EDITOR, tab: 'chat' });
    useUiStore.setState({ backStack: [{ name: 'home' }, { name: 'mission' }, { name: 'session', conversationId: REPEAT, tab: 'chat' }] });
    handleShortcutEvent(cmdBracket(), true);
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'workspace', projectId: HARBOR });
    expect(showMain).not.toHaveBeenCalled();
  });
});

describe('New project and Add project… in a project window', () => {
  it('New project (the dialog, ⌘N, File › New Project) is the main window’s: it opens there, and no dialog opens here', () => {
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue(undefined);
    useUiStore.getState().setNewWorkspaceOpen(true);
    expect(showMain).toHaveBeenLastCalledWith({ action: 'newProject' });
    expect(useUiStore.getState().newWorkspaceOpen).toBe(false);
    expect(handleShortcutEvent(cmdN(), true)).toBe(true);
    expect(showMain).toHaveBeenCalledTimes(2);
    expect(showMain).toHaveBeenLastCalledWith({ action: 'newProject' });
    runMenuAction('newProject');
    expect(showMain).toHaveBeenCalledTimes(3);
    expect(showMain).toHaveBeenLastCalledWith({ action: 'newProject' });
    expect(useUiStore.getState().newWorkspaceOpen).toBe(false);
  });

  it('Add project… from the menu is the main window’s: no folder picker here', () => {
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue(undefined);
    const pick = vi.spyOn(api.app, 'pickDirectory');
    runMenuAction('addProject');
    expect(showMain).toHaveBeenCalledWith({ action: 'addProject' });
    expect(pick).not.toHaveBeenCalled();
  });
});

describe('the right panel in a project window', () => {
  it('is kept under muxcode.project.rightPanelOpen, read at start, and never changes the main window’s setting', () => {
    const update = vi.spyOn(useAppStore.getState(), 'updateSettings');
    const settingsBefore = useAppStore.getState().settings!.rightPanelOpen;
    // Nothing of its own yet: it starts with the main window's.
    expect(initialRightPanelOpen(true)).toBe(true);
    expect(initialRightPanelOpen(false)).toBe(false);
    useUiStore.getState().setRightPanelOpen(false);
    expect(window.localStorage.getItem(RIGHT_PANEL_KEY)).toBe('false');
    expect(initialRightPanelOpen(true)).toBe(false);
    useUiStore.getState().setRightPanelOpen(true);
    expect(window.localStorage.getItem(RIGHT_PANEL_KEY)).toBe('true');
    expect(initialRightPanelOpen(false)).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(useAppStore.getState().settings!.rightPanelOpen).toBe(settingsBefore);
    // Not the session windows' key either.
    expect(window.localStorage.getItem('muxcode.popout.rightPanelOpen')).toBeNull();
  });
});

describe('a folder dropped on a project window’s sidebar', () => {
  it('adds no project and offers no drop', async () => {
    const add = vi.spyOn(api.projects, 'add');
    vi.spyOn(api, 'pathForFile').mockReturnValue('/Users/alex/Projects/lumen');
    const files = () => ({ types: ['Files'], files: [new File([''], 'lumen')] });
    render(<App />);
    await screen.findByTestId('project-window-move-back');
    const sidebar = screen.getByTestId('sidebar');
    fireEvent.dragEnter(sidebar, { dataTransfer: files() });
    expect(sidebar.textContent).not.toContain('Drop a folder to add a project');
    fireEvent.drop(sidebar, { dataTransfer: files() });
    await act(tick);
    expect(add).not.toHaveBeenCalled();
    cleanup();

    // The same drop on the main window's sidebar adds the folder (so the drop above was a real one).
    setWindowModeForTests({ kind: 'main' });
    useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] });
    render(<TooltipProvider><Sidebar /></TooltipProvider>);
    const mainSidebar = screen.getByTestId('sidebar');
    fireEvent.dragEnter(mainSidebar, { dataTransfer: files() });
    expect(mainSidebar.textContent).toContain('Drop a folder to add a project');
    fireEvent.drop(mainSidebar, { dataTransfer: files() });
    await act(tick);
    expect(add).toHaveBeenCalledWith('/Users/alex/Projects/lumen');
  });
});

describe('the "N need you" pill in a project window', () => {
  it('lists the sessions outside the project that need you, never its own', async () => {
    // Tempo's session waits on a permission too (Harbor's "Availability sync fix" already does, and its "Carer home" hit a limit).
    const waiting = loaded.projects.summaries.find((s) => s.conversation.id === 'conv-availability')!;
    useProjectsStore.setState({
      summaries: loaded.projects.summaries.map((s) => (s.conversation.id === REPEAT
        ? { ...s, status: waiting.status, live: { ...waiting.live!, conversationId: REPEAT } }
        : s)),
    });
    const projectOf = (id: string | null) => loaded.projects.summaries.find((s) => s.conversation.id === id)?.conversation.projectId;
    // Without a project left out (a session window's pill) Harbor's sessions are listed with Tempo's.
    const all = render(<TooltipProvider><NeedYouPill /></TooltipProvider>);
    fireEvent.click(await screen.findByTestId('need-you-pill'));
    const everyone = (await screen.findAllByTestId('need-you-row')).map((r) => r.getAttribute('data-conversation-id'));
    expect(everyone).toContain(REPEAT);
    expect(everyone.filter((id) => projectOf(id) === HARBOR).length).toBeGreaterThan(0);
    all.unmount();

    // The project window's title bar: only the sessions outside Harbor.
    render(<App />);
    await screen.findByTestId('project-window-move-back');
    const pill = await screen.findByTestId('need-you-pill');
    expect(pill.textContent).toBe('1 needs you');
    fireEvent.click(pill);
    const rows = (await screen.findAllByTestId('need-you-row')).map((r) => r.getAttribute('data-conversation-id'));
    expect(rows).toEqual([REPEAT]);
  });
});

describe('the project’s Move back in its title bar', () => {
  it('is labelled at 760 px and wider, the glyph alone below', async () => {
    useUiStore.setState({ windowWidth: 760 });
    render(<App />);
    const back = await screen.findByTestId('project-window-move-back');
    expect(back.textContent).toBe('Move back');
    act(() => useUiStore.setState({ windowWidth: 759 }));
    expect(back.textContent).toBe('');
    expect(back.getAttribute('aria-label')).toBe('Move project back to main window');
    expect(back.querySelector('svg')).toBeTruthy();
  });
});

describe('a project window’s sessions in windows of their own', () => {
  it('a row’s menu offers Open in New Window, which pops that session out', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    render(<App />);
    await screen.findByTestId('project-window-move-back');
    fireEvent.contextMenu(row(ROUTINE_EDITOR), { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    const first = within(menu).getAllByRole('menuitem')[0]!;
    expect(first.textContent).toContain('Open in New Window');
    expect(within(menu).queryByText('Show in Project Window')).toBeNull();
    fireEvent.click(first);
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![0]).toBe(ROUTINE_EDITOR);
  });

  it('⌘⇧O (the editor not focused) and Session › Open in New Window pop out the session on screen', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    const dockProject = vi.spyOn(api.windows, 'dockProject');
    go({ name: 'session', conversationId: CARER, tab: 'files' });
    // In the Files editor ⌘⇧O is its Go to Symbol.
    const editor = document.body.appendChild(document.createElement('div'));
    editor.className = 'monaco-editor';
    const inner = editor.appendChild(document.createElement('textarea'));
    expect(handleShortcutEvent(cmdShiftO(inner), true)).toBe(false);
    editor.remove();
    expect(popOut).not.toHaveBeenCalled();
    expect(handleShortcutEvent(cmdShiftO(), true)).toBe(true);
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![0]).toBe(CARER);
    expect(popOut.mock.calls[0]![1]?.hash).toBe(`#/s/${CARER}/files`);
    runMenuAction('toggleSessionWindow');
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(2);
    expect(popOut.mock.calls[1]![0]).toBe(CARER);
    // Neither moves the project back: that is Move back's.
    expect(dockProject).not.toHaveBeenCalled();
  });

  it('a row is draggable, and its dragstart puts the session on the drag', async () => {
    render(<App />);
    await screen.findByTestId('project-window-move-back');
    const source = row(ROUTINE_EDITOR);
    expect(source.getAttribute('draggable')).toBe('true');
    const data = new Map<string, string>();
    const dt = {
      get types() { return [...data.keys()]; },
      setData: (type: string, value: string) => void data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      clearData: (type?: string) => (type ? void data.delete(type) : data.clear()),
      setDragImage: vi.fn(),
      effectAllowed: 'uninitialized',
      dropEffect: 'none',
    };
    const e = new MouseEvent('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: dt });
    act(() => void source.dispatchEvent(e));
    expect(dt.types).toContain(SESSION_DRAG_TYPE);
    expect(dt.getData(SESSION_DRAG_TYPE)).toBe(ROUTINE_EDITOR);
    expect(e.defaultPrevented).toBe(false);
    await waitFor(() => expect(useUiStore.getState().sessionDrag).toEqual({ conversationId: ROUTINE_EDITOR }));
  });
});
