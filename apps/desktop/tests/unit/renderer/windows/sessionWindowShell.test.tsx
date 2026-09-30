// @vitest-environment jsdom
// A session's own window (DESIGN §6.20, ARCHITECTURE §6 session windows): the session and nothing else. Its mode is read once from
// `?popout=`; it has no sidebar, its own title, a labelled Move back button and the "need you" pill; every route that is not its own is
// handed to the main window; Back never leaves the session; ⌘⇧O and Session › Move Back move it back (the Files editor keeps ⌘⇧O); a
// session archived or deleted while out says so. Against the mock backend, placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../../src/renderer/src/App';
import { SessionWindowShell } from '../../../../src/renderer/src/components/windows/SessionWindowShell';
import { needLine } from '../../../../src/renderer/src/components/windows/NeedYouPill';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { runMenuAction } from '../../../../src/renderer/src/lib/menuActions';
import { formatRoute, parseHash, readLocation, type Route } from '../../../../src/renderer/src/lib/router';
import { handleShortcutEvent, runShortcut } from '../../../../src/renderer/src/lib/shortcuts';
import { readWindowMode, setWindowModeForTests, windowMode } from '../../../../src/renderer/src/lib/windowMode';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { DISMISSED_ERRORS_KEY, useMissionStore } from '../../../../src/renderer/src/state/missionStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { installDomShims, resetSessionStore } from '../session/fixtures';

const OWN = 'conv-carer-home';
const initialUi = useUiStore.getState();
const loaded = { projects: useProjectsStore.getState() };

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
  loaded.projects = useProjectsStore.getState();
});
beforeEach(() => {
  setWindowModeForTests({ kind: 'session', conversationId: OWN });
  window.history.replaceState(null, '', `/?popout=${OWN}#/s/${OWN}`);
  useUiStore.setState({ ...initialUi, route: { name: 'session', conversationId: OWN, tab: 'chat' }, query: {}, backStack: [], canGoBack: false, windowWidth: 1440 }, true);
  useProjectsStore.setState(loaded.projects, true);
  resetWindowsStoreForTests();
  document.title = 'MuxCode';
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  useUiStore.getState().closeAllOverlays();
  useEditorStore.setState({ byCwd: {}, closeAsk: undefined });
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

/** Navigate like the app does: hash change -> setLocation (bootstrap is not running in unit tests). */
function go(route: Route): void {
  useUiStore.getState().navigate(route);
  useUiStore.getState().setLocation(readLocation());
}

function renderShell() {
  return render(<TooltipProvider><SessionWindowShell conversationId={OWN} /></TooltipProvider>);
}

describe('window mode', () => {
  it('is a session window only for a non-empty popout id, read once for the page', () => {
    expect(readWindowMode('?popout=conv-1&mock=default')).toEqual({ kind: 'session', conversationId: 'conv-1' });
    expect(readWindowMode('popout=conv-1')).toEqual({ kind: 'session', conversationId: 'conv-1' });
    expect(readWindowMode('?popout=&mock=default')).toEqual({ kind: 'main' });
    expect(readWindowMode('')).toEqual({ kind: 'main' });

    setWindowModeForTests(undefined);
    window.history.replaceState(null, '', '/?popout=conv-x#/s/conv-x');
    expect(windowMode()).toEqual({ kind: 'session', conversationId: 'conv-x' });
    // Hash navigation, and even a later search change, never change what the page is.
    window.history.replaceState(null, '', '/#/settings');
    expect(windowMode()).toEqual({ kind: 'session', conversationId: 'conv-x' });
  });
});

describe('the session window route gate', () => {
  it('hands every route but its own session to the main window and stays on its session', () => {
    const showMain = vi.spyOn(api.windows, 'showMain');
    go({ name: 'session', conversationId: OWN, tab: 'git' });
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: OWN, tab: 'git' });
    go({ name: 'handoff', conversationId: OWN, toAccountId: 'acc-claude-work' });
    expect(useUiStore.getState().route.name).toBe('handoff');
    expect(showMain).not.toHaveBeenCalled();

    // The page's hash never moves: the route is handed over before anything navigates (the backstop below is only a backstop).
    const before = window.location.hash;
    useUiStore.getState().navigate({ name: 'settings' });
    expect(window.location.hash).toBe(before);
    go({ name: 'mission' });
    go({ name: 'session', conversationId: 'conv-routine-editor', tab: 'chat' });
    go({ name: 'handoff', conversationId: 'conv-routine-editor', toAccountId: 'acc-claude' });
    expect(showMain.mock.calls.map((c) => c[0])).toEqual([
      { hash: '#/settings' }, { hash: '#/mission' }, { hash: '#/s/conv-routine-editor' }, { hash: '#/s/conv-routine-editor/handoff/acc-claude' },
    ]);
    expect(useUiStore.getState().route).toEqual({ name: 'handoff', conversationId: OWN, toAccountId: 'acc-claude-work' });
    // Onboarding and a route that does not exist are handed to nobody.
    go({ name: 'onboarding' });
    go({ name: 'notFound', path: '/nope' });
    expect(showMain).toHaveBeenCalledTimes(4);
  });

  it('bounces a foreign hash nobody navigated to (a stray link) back to its session', () => {
    const showMain = vi.spyOn(api.windows, 'showMain');
    go({ name: 'session', conversationId: OWN, tab: 'files' });
    window.location.hash = '#/accounts';
    useUiStore.getState().setLocation(readLocation());
    expect(showMain).toHaveBeenCalledWith({ hash: '#/accounts' });
    useUiStore.getState().setLocation(readLocation());
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: OWN, tab: 'files' });
    expect(window.location.hash).toBe(`#/s/${OWN}/files`);
  });

  it('Back never leaves the session: its handoff goes back to the session, and with nothing left it ends at its chat, never home', () => {
    go({ name: 'session', conversationId: OWN, tab: 'git' });
    go({ name: 'handoff', conversationId: OWN, toAccountId: 'acc-claude-work' });
    useUiStore.getState().back();
    useUiStore.getState().setLocation(readLocation());
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: OWN, tab: 'git' });
    // A stack that somehow holds another place (the page's first route): skipped, and the fallback is its own chat.
    useUiStore.setState({ backStack: [{ name: 'home' }, { name: 'session', conversationId: 'conv-routine-editor', tab: 'chat' }] });
    useUiStore.getState().back();
    useUiStore.getState().setLocation(readLocation());
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: OWN, tab: 'chat' });
  });
});

describe('SessionWindowShell', () => {
  it('is the session without a sidebar: its title, all seven tabs, the right panel, Move back and the palette pill', async () => {
    renderShell();
    expect(screen.queryByTestId('shell-sidebar')).toBeNull();
    expect(screen.queryByRole('button', { name: /sidebar/i })).toBeNull();
    expect(screen.getByTestId('shell-right')).toBeTruthy();
    expect(screen.getByTestId('titlebar-session').textContent).toContain('Carer home layout pass·Harbor');
    expect(screen.getByTestId('titlebar-account')).toBeTruthy();
    expect(screen.getByTestId('session-window-move-back').textContent).toBe('Move back');
    expect(screen.getByRole('button', { name: 'Open command palette' })).toBeTruthy();
    expect(screen.getAllByRole('tab').length).toBeGreaterThanOrEqual(7);
    await waitFor(() => expect(document.title).toBe('Carer home layout pass · Harbor'));
  });

  it('follows a rename in its title and in the window title', async () => {
    renderShell();
    const c = useProjectsStore.getState().summaries.find((s) => s.conversation.id === OWN)!.conversation;
    act(() => useProjectsStore.getState().applyConversation({ ...c, title: 'Carer home, second pass' }));
    expect(screen.getByTestId('titlebar-session').textContent).toContain('Carer home, second pass');
    await waitFor(() => expect(document.title).toBe('Carer home, second pass · Harbor'));
  });

  it('is compact at its minimum width: Move back and the pill show their glyphs only', () => {
    act(() => useUiStore.setState({ windowWidth: 560 }));
    renderShell();
    const back = screen.getByTestId('session-window-move-back');
    expect(back.textContent).toBe('');
    expect(back.getAttribute('aria-label')).toBe('Move back to main window');
    expect(screen.queryByTestId('titlebar-account')).toBeNull();
    const pill = screen.queryByTestId('need-you-pill');
    if (pill) expect(pill.textContent).toMatch(/^\d+$/);
  });

  it('Move back closes the window the guarded way and brings the main window forward at the session', () => {
    const dock = vi.spyOn(api.windows, 'dock');
    renderShell();
    fireEvent.click(screen.getByTestId('session-window-move-back'));
    expect(dock).toHaveBeenCalledWith(OWN, { show: true });
  });

  it('lists the other sessions that need you, and choosing one raises the window that holds it', async () => {
    const focus = vi.spyOn(api.windows, 'focus');
    act(() => useWindowsStore.getState().apply({ popped: [OWN], handover: [] }));
    renderShell();
    const pill = await screen.findByTestId('need-you-pill');
    fireEvent.click(pill);
    const rows = await screen.findAllByTestId('need-you-row');
    expect(pill.textContent).toBe(rows.length === 1 ? '1 needs you' : `${rows.length} need you`);
    expect(rows.map((r) => r.getAttribute('data-conversation-id'))).not.toContain(OWN);
    expect(rows[0]!.textContent).toContain('Main window');
    expect(screen.getByText('Choosing one brings its window forward')).toBeTruthy();
    const id = rows[0]!.getAttribute('data-conversation-id')!;
    fireEvent.click(rows[0]!);
    expect(focus).toHaveBeenCalledWith(id, undefined);
  });

  it('the pill hears an error dismissed in another window at once (its storage event)', () => {
    useMissionStore.setState({ dismissedErrors: [], cleared: [] });
    // The main window's Inbox dismisses an error: it writes localStorage, and every other window gets a `storage` event.
    window.localStorage.setItem(DISMISSED_ERRORS_KEY, JSON.stringify(['conv-berth-allocator:1:Build failed']));
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: DISMISSED_ERRORS_KEY })));
    expect(useMissionStore.getState().dismissedErrors).toEqual(['conv-berth-allocator:1:Build failed']);
    // Another key changes nothing here; storage cleared reads both again.
    window.localStorage.setItem(DISMISSED_ERRORS_KEY, JSON.stringify([]));
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'muxcode.somethingElse' })));
    expect(useMissionStore.getState().dismissedErrors).toHaveLength(1);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: null })));
    expect(useMissionStore.getState().dismissedErrors).toEqual([]);
    window.localStorage.removeItem(DISMISSED_ERRORS_KEY);
  });

  it('says what a session waits for in a few words', () => {
    const now = 10 * 60_000;
    const base = { conversationId: 'c', section: 'needs' as const, waiting: 1, since: now - 11 * 60_000, summary: { conversation: { cwd: '/Users/alex/Projects/harbor' } } };
    expect(needLine({ ...base, kind: 'question' } as never, now)).toBe('Asked a question · 11m');
    expect(needLine({ ...base, kind: 'plan', since: undefined } as never, now)).toBe('Has a plan ready');
    const request = { requestId: 'r', toolName: 'Bash', toolUseId: 't', input: { command: 'npm run migrate' }, createdAt: 0 };
    expect(needLine({ ...base, kind: 'permission', request, since: undefined } as never, now)).toBe('Wants to run npm run migrate');
  });

  it('shows the gone state, with Close window, when its session is archived or deleted while out', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    const showMain = vi.spyOn(api.windows, 'showMain');
    const { unmount } = renderShell();
    await waitFor(() => expect(useSessionStore.getState().sessions[OWN]?.status).toBe('ready'));
    const c = useSessionStore.getState().sessions[OWN]!.conversation!;
    act(() => {
      useSessionStore.getState().applyConversation({ ...c, archived: true, archivedAt: 1 });
      useProjectsStore.getState().applyConversation({ ...c, archived: true, archivedAt: 1 });
    });
    expect(screen.getByText('This session was archived')).toBeTruthy();
    expect(screen.getByTestId('session-window-gone').textContent).toContain('Settings › Storage › Archived');
    // It is no longer listed, and still says which session it was: the title bar keeps its name, and so does the card (sample b-7).
    expect(useProjectsStore.getState().summaries.some((x) => x.conversation.id === OWN)).toBe(false);
    expect(screen.getByTestId('titlebar-session').textContent).toContain(`${c.title}·`);
    expect(screen.getByTestId('session-window-gone').textContent).toMatch(new RegExp(`^“${c.title}” was archived while it was out here`));
    // Nothing goes back from a gone session: no Move back in its title bar (Close window is the way out).
    expect(screen.queryByTestId('session-window-move-back')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Archived' }));
    expect(showMain).toHaveBeenCalledWith({ hash: '#/settings/storage' });
    // …a Settings section route of its own, like #/settings/computer-control, so the main window opens Settings at Storage.
    expect(parseHash('#/settings/storage').route).toEqual({ name: 'settings', section: 'storage' });
    expect(formatRoute({ name: 'settings', section: 'storage' })).toBe('#/settings/storage');
    fireEvent.click(screen.getByTestId('session-window-close'));
    expect(close).toHaveBeenCalled();
    unmount();

    // Deleted: the window loaded it, and the session list no longer has it.
    act(() => useSessionStore.getState().applyConversation(c));
    useProjectsStore.setState({ summaries: useProjectsStore.getState().summaries.filter((s) => s.conversation.id !== OWN) });
    renderShell();
    expect(screen.getByText('This session was deleted')).toBeTruthy();
    expect(screen.getByTestId('titlebar-session').textContent).toContain(c.title);
    expect(screen.getByTestId('session-window-gone').textContent).toBe(`“${c.title}” was deleted while it was out here.`);
    expect(screen.queryByRole('button', { name: 'Open Archived' })).toBeNull();
    expect(screen.queryByTestId('session-window-move-back')).toBeNull();
    // A page that never loaded it (nothing to name) says "This session".
    cleanup();
    resetSessionStore();
    renderShell();
    expect(screen.getByTestId('session-window-gone').textContent).toBe('This session was deleted while it was out here.');
  });
});

describe('Move back from the keyboard and the menu', () => {
  it('⌘⇧O and Session › Move Back to Main Window move the session back; the Files editor keeps ⌘⇧O', () => {
    const dock = vi.spyOn(api.windows, 'dock');
    const key = (target: EventTarget) => {
      const e = new KeyboardEvent('keydown', { key: 'O', code: 'KeyO', metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
      Object.defineProperty(e, 'target', { value: target });
      return e;
    };
    expect(handleShortcutEvent(key(document.body), true)).toBe(true);
    expect(dock).toHaveBeenCalledTimes(1);
    const editor = document.createElement('div');
    editor.className = 'monaco-editor';
    const inner = document.createElement('textarea');
    editor.appendChild(inner);
    document.body.appendChild(editor);
    expect(handleShortcutEvent(key(inner), true)).toBe(false);   // Go to Symbol
    editor.remove();
    runMenuAction('toggleSessionWindow');
    expect(dock).toHaveBeenCalledTimes(2);
    expect(dock).toHaveBeenLastCalledWith(OWN, { show: true });
  });

  it("in a gone session's window (archived or deleted while out) ⌘⇧O and Move Back do nothing: nothing of it goes back", () => {
    const dock = vi.spyOn(api.windows, 'dock');
    const key = () => new KeyboardEvent('keydown', { key: 'O', code: 'KeyO', metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
    useProjectsStore.setState({ summaries: useProjectsStore.getState().summaries.filter((s) => s.conversation.id !== OWN) });   // deleted
    handleShortcutEvent(key(), true);
    runMenuAction('toggleSessionWindow');
    expect(dock).not.toHaveBeenCalled();
    useProjectsStore.setState(loaded.projects, true);
    const summary = loaded.projects.summaries.find((s) => s.conversation.id === OWN)!;
    useSessionStore.setState({ sessions: { [OWN]: { status: 'ready', conversation: { ...summary.conversation, archived: true, archivedAt: 1 } } as never } });
    handleShortcutEvent(key(), true);
    runMenuAction('toggleSessionWindow');
    expect(dock).not.toHaveBeenCalled();
    // Restored, the key moves it back again.
    useSessionStore.setState({ sessions: { [OWN]: { status: 'ready', conversation: summary.conversation } as never } });
    runMenuAction('toggleSessionWindow');
    expect(dock).toHaveBeenCalledWith(OWN, { show: true });
  });

  it("in a gone session's window nothing acts on it: no switcher, Interrupt or Rename, and Close Tab closes the window, not a hidden file", () => {
    const interrupt = vi.spyOn(api.conversations, 'interrupt');
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    const summary = loaded.projects.summaries.find((s) => s.conversation.id === OWN)!;
    const cwd = summary.conversation.cwd;
    // Archived while out on its Files tab, with a file open (its unsaved edit is what kept the window open).
    useUiStore.setState({ route: { name: 'session', conversationId: OWN, tab: 'files' } });
    useEditorStore.setState({ byCwd: { [cwd]: { tabs: [{ path: 'src/berths.ts', status: 'ready', dirty: true, saving: false }], active: 'src/berths.ts' } }, closeAsk: undefined });
    useSessionStore.setState({ sessions: { [OWN]: { status: 'ready', conversation: { ...summary.conversation, archived: true, archivedAt: 1 }, live: { phase: 'running' } } as never } });
    useProjectsStore.setState({ summaries: useProjectsStore.getState().summaries.filter((s) => s.conversation.id !== OWN) });
    runMenuAction('switchAccount');
    expect(useUiStore.getState().switcher).toBeNull();
    runShortcut('switcher');   // ⌘⇧A where the page has the key (the preview; the native menu's item is greyed)
    expect(useUiStore.getState().switcher).toBeNull();
    runMenuAction('interruptSession');
    expect(interrupt).not.toHaveBeenCalled();
    runMenuAction('renameSession');
    expect(useUiStore.getState().renameRequest).toBeNull();
    runMenuAction('closeTab');
    expect(close).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().closeAsk).toBeUndefined();
    expect(useEditorStore.getState().byCwd[cwd]?.tabs).toHaveLength(1);
    // Restored while the window stayed open: each acts on its session again.
    useProjectsStore.setState(loaded.projects, true);
    useSessionStore.setState({ sessions: { [OWN]: { status: 'ready', conversation: summary.conversation, live: { phase: 'running' } } as never } });
    runMenuAction('switchAccount');
    expect(useUiStore.getState().switcher).toEqual({ conversationId: OWN });
    useUiStore.getState().closeSwitcher();
    runMenuAction('renameSession');
    expect(useUiStore.getState().renameRequest?.conversationId).toBe(OWN);
    runMenuAction('closeTab');
    expect(close).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().closeAsk).toEqual({ cwd, path: 'src/berths.ts' });
  });

  it('a session window never toggles a sidebar or searches one, and the main window’s ⌘⇧O opens a window rather than moving one back', async () => {
    const dock = vi.spyOn(api.windows, 'dock');
    const showMain = vi.spyOn(api.windows, 'showMain');
    const sidebarOpen = useUiStore.getState().sidebarOpen;
    runMenuAction('toggleSidebar');
    expect(useUiStore.getState().sidebarOpen).toBe(sidebarOpen);
    runShortcut('search');
    expect(useUiStore.getState().searchFocusRequest).toBe(0);
    runMenuAction('addProject');
    expect(showMain).toHaveBeenCalledWith({ action: 'addProject' });
    runShortcut('newWorkspace');
    expect(showMain).toHaveBeenLastCalledWith({ action: 'newProject' });
    expect(useUiStore.getState().newWorkspaceOpen).toBe(false);
    // Anything else that asks for New project (the palette's "New project") hands it over the same way: no dialog opens here.
    showMain.mockClear();
    useUiStore.getState().setNewWorkspaceOpen(true);
    expect(showMain).toHaveBeenCalledWith({ action: 'newProject' });
    expect(useUiStore.getState().newWorkspaceOpen).toBe(false);

    // In the main window the same action opens the session on screen in a window of its own (popOutTriggers.test.tsx has the rest).
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    setWindowModeForTests({ kind: 'main' });
    runMenuAction('toggleSessionWindow');
    await act(async () => {});
    expect(dock).not.toHaveBeenCalled();
    expect(popOut.mock.calls[0]?.[0]).toBe(OWN);
  });
});

describe('App in a session window', () => {
  it('renders the session window, never the sidebar, and skips the onboarding redirect', async () => {
    const settings = useAppStore.getState().settings!;
    useAppStore.setState({ settings: { ...settings, onboardingComplete: false } });
    try {
      render(<App />);
      await screen.findByTestId('session-window-move-back');
      expect(screen.queryByTestId('shell-sidebar')).toBeNull();
      expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: OWN, tab: 'chat' });
      expect(window.location.hash).toBe(`#/s/${OWN}`);
    } finally {
      useAppStore.setState({ settings });
    }
  });

  it('shows its skeleton until it has taken its session over (its carry and terminals), then the session', async () => {
    useWindowsStore.setState({ status: 'ready', tookOver: false });
    render(<App />);
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryByTestId('session-window-move-back')).toBeNull();
    act(() => useWindowsStore.setState({ tookOver: true }));
    expect(await screen.findByTestId('session-window-move-back')).toBeTruthy();
  });

  it('loads without a sidebar skeleton', () => {
    const status = useAppStore.getState().status;
    useAppStore.setState({ status: 'loading' });
    try {
      render(<App />);
      expect(screen.getByLabelText('Loading')).toBeTruthy();
      expect(screen.queryByTestId('shell-sidebar')).toBeNull();
    } finally {
      useAppStore.setState({ status });
    }
  });
});
