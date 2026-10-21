// @vitest-environment jsdom
// Project windows in the renderer (DESIGN §6.21, ARCHITECTURE §6.2): which window holds a session (its own, its project's, else main), the
// main window while a project is out (its group stays with its rows and a badge; its page and its sessions show the project's card; only
// the card's buttons raise its window), a project's own window (its sidebar alone, its routes, its Move back, the gate that hands
// everything else to main), moving a project out with its carries, and the project window's stash. Against the mock backend.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../../src/renderer/src/App';
import { buildCommands } from '../../../../src/renderer/src/components/palette/commands';
import { api } from '../../../../src/renderer/src/lib/api';
import { routeUsable } from '../../../../src/renderer/src/lib/back';
import { folderCarriers, popOutProject, startProjectCarryStash } from '../../../../src/renderer/src/lib/projectWindows';
import { sessionCwd } from '../../../../src/renderer/src/lib/sessionCarry';
import { readLocation, type Route } from '../../../../src/renderer/src/lib/router';
import { readWindowMode, setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { useGitStore } from '../../../../src/renderer/src/state/gitStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useTerminalStore } from '../../../../src/renderer/src/state/terminalStore';
import { paneStorageKey, useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { hostsHere, liveConversationId, resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { installDomShims, resetSessionStore } from '../session/fixtures';

const HARBOR = 'proj-harbor';
const TEMPO = 'proj-tempo';
const CARER = 'conv-carer-home';          // Harbor
const ROUTINE_EDITOR = 'conv-routine-editor';   // Harbor
const REPEAT = 'conv-repeat-rules';       // Tempo
const initialUi = useUiStore.getState();
const loaded = { projects: useProjectsStore.getState() };

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
  loaded.projects = useProjectsStore.getState();
});
beforeEach(() => {
  setWindowModeForTests({ kind: 'main' });
  window.history.replaceState(null, '', `/#/s/${CARER}`);
  useUiStore.setState({ ...initialUi, route: { name: 'session', conversationId: CARER, tab: 'chat' }, query: {}, backStack: [], canGoBack: false, windowWidth: 1440 }, true);
  useProjectsStore.setState(loaded.projects, true);
  resetWindowsStoreForTests();
  useWindowsStore.setState({ tookOver: true });
  useWindowsStore.getState().apply({ popped: [], handover: [], projects: [HARBOR] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  useUiStore.getState().closeAllOverlays();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

function go(route: Route): void {
  useUiStore.getState().navigate(route);
  useUiStore.getState().setLocation(readLocation());
}

describe('which window holds a session', () => {
  it('reads the window kind from its query: popout=<id> a session window, project=<id> a project window', () => {
    expect(readWindowMode('?project=proj-harbor&mock=running')).toEqual({ kind: 'project', projectId: HARBOR });
    expect(readWindowMode('?popout=conv-1&project=proj-harbor')).toEqual({ kind: 'session', conversationId: 'conv-1' });
    expect(readWindowMode('?project=')).toEqual({ kind: 'main' });
  });

  it('main holds everything but a popped session and an out project’s; a project window its project’s but the popped; a session window its own', () => {
    const lists = { popped: [ROUTINE_EDITOR], projects: [HARBOR] };
    expect(hostsHere(CARER, lists)).toBe(false);
    expect(hostsHere(REPEAT, lists)).toBe(true);
    expect(hostsHere('conv-unknown', lists)).toBe(true);
    setWindowModeForTests({ kind: 'project', projectId: HARBOR });
    expect(hostsHere(CARER, lists)).toBe(true);
    expect(hostsHere(ROUTINE_EDITOR, lists)).toBe(false);
    expect(hostsHere(REPEAT, lists)).toBe(false);
    expect(liveConversationId({ name: 'session', conversationId: CARER, tab: 'git' }, lists)).toBe(CARER);
    setWindowModeForTests({ kind: 'session', conversationId: ROUTINE_EDITOR });
    expect(hostsHere(ROUTINE_EDITOR, lists)).toBe(true);
    expect(hostsHere(CARER, lists)).toBe(false);
  });

  it('a project window keeps pane sizes of its own', () => {
    setWindowModeForTests({ kind: 'project', projectId: HARBOR });
    expect(paneStorageKey('sidebar')).toBe('muxcode.pane.project.sidebar');
  });
});

describe('the main window while a project is out', () => {
  it('keeps the project’s group and rows, its header badged; a row shows the project’s card, never the session', async () => {
    const focus = vi.spyOn(api.windows, 'focus');
    render(<App />);
    const card = await screen.findByTestId('project-out-placeholder');
    expect(card.getAttribute('data-conversation-id')).toBe(CARER);
    expect(screen.getByText('“Carer home layout pass” is in Harbor’s window')).toBeTruthy();
    expect(screen.queryByTestId('shell-right')).toBeNull();
    expect(screen.queryByRole('textbox', { name: /message/i })).toBeNull();
    const group = document.querySelector(`[data-project-group="${HARBOR}"]`)!;
    expect(group.getAttribute('data-out')).toBe('true');
    expect(group.querySelector('[data-testid="own-window-badge"]')?.textContent).toBe('Own window');
    expect(group.querySelector(`[data-session-row="${ROUTINE_EDITOR}"]`)).toBeTruthy();
    // Another project is untouched.
    expect(document.querySelector(`[data-project-group="${TEMPO}"]`)?.getAttribute('data-out')).toBeNull();
    // A row click shows the card for that session; nothing is raised for it.
    fireEvent.click(group.querySelector(`[data-session-row="${ROUTINE_EDITOR}"]`)!);
    useUiStore.getState().setLocation(readLocation());
    await waitFor(() => expect(screen.getByTestId('project-out-placeholder').getAttribute('data-conversation-id')).toBe(ROUTINE_EDITOR));
    expect(focus).not.toHaveBeenCalled();
    // Its rows are not torn off from here.
    expect(group.querySelector(`[data-session-row="${ROUTINE_EDITOR}"]`)?.getAttribute('draggable')).toBeNull();
  });

  it('its page shows the project’s card; [Show window] raises its window, [Move back here] docks it', async () => {
    const focusProject = vi.spyOn(api.windows, 'focusProject').mockResolvedValue(true);
    const dockProject = vi.spyOn(api.windows, 'dockProject').mockResolvedValue({});
    render(<App />);
    act(() => go({ name: 'workspace', projectId: HARBOR }));
    const card = await screen.findByTestId('project-out-placeholder');
    expect(card.getAttribute('data-conversation-id')).toBeNull();
    expect(screen.getByText('Harbor is in its own window')).toBeTruthy();
    expect(screen.getByTestId('project-out-status').textContent).toMatch(/sessions/);
    fireEvent.click(screen.getByTestId('project-out-show-window'));
    expect(focusProject).toHaveBeenCalledWith(HARBOR, undefined);
    await act(async () => void fireEvent.click(screen.getByTestId('project-out-move-back')));
    expect(dockProject).toHaveBeenCalledWith(HARBOR);
  });

  it('a session’s card raises the project window at that session', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    fireEvent.click(screen.getByTestId('project-out-show-window'));
    expect(focus).toHaveBeenCalledWith(CARER, undefined);
  });

  it('[Move back here] that the window refuses says so here, with Show window, until the project is back', async () => {
    vi.spyOn(api.windows, 'dockProject').mockResolvedValue({ refused: true });
    const focusProject = vi.spyOn(api.windows, 'focusProject').mockResolvedValue(true);
    useAppStore.setState({ notices: [] });
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    await act(async () => void fireEvent.click(screen.getByTestId('project-out-move-back')));
    const notice = useAppStore.getState().notices.at(-1)!;
    expect(notice).toMatchObject({ level: 'info', message: '“Harbor” has unsaved edits in its window' });
    notice.action!.run();
    expect(focusProject).toHaveBeenCalledWith(HARBOR, undefined);
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] }));
    expect(useAppStore.getState().notices.find((n) => n.id === notice.id)).toBeUndefined();
  });

  it('shows the live session again the moment the project comes back; Back skips its sessions while it is out', async () => {
    expect(routeUsable({ name: 'session', conversationId: CARER, tab: 'chat' })).toBe(false);
    expect(routeUsable({ name: 'session', conversationId: REPEAT, tab: 'chat' })).toBe(true);
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] }));
    await waitFor(() => expect(screen.queryByTestId('project-out-placeholder')).toBeNull());
    expect(screen.getByTestId('shell-right')).toBeTruthy();
  });

  it('the group’s menu offers Show Window and Move Back for an out project, Open in New Window for one it holds', async () => {
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    fireEvent.contextMenu(document.querySelector(`[data-project-group="${HARBOR}"] [data-sidebar-item="group"]`)!);
    expect(await screen.findByText('Show Window')).toBeTruthy();
    expect(screen.getByText('Move Back to Main Window')).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    cleanup();
    render(<App />);
    fireEvent.contextMenu(document.querySelector(`[data-project-group="${TEMPO}"] [data-sidebar-item="group"]`)!);
    expect(await screen.findByText('Open in New Window')).toBeTruthy();
    expect(screen.getByText('Its sessions go with it: chats, files, terminals and browsers')).toBeTruthy();
  });

  it('the palette offers to open the project on screen in a new window, or to show the window of one that is out', () => {
    const base = { projects: loaded.projects.projects, accounts: [], usage: {}, theme: 'dark' as const };
    const tempo = loaded.projects.projects.find((p) => p.id === TEMPO)!;
    const harbor = loaded.projects.projects.find((p) => p.id === HARBOR)!;
    const open = buildCommands({ ...base, route: { name: 'workspace', projectId: TEMPO }, project: tempo, projectOut: false });
    expect(open.find((c) => c.id === 'open-project-in-new-window')?.label).toBe('Open Tempo in new window');
    const out = buildCommands({ ...base, route: { name: 'workspace', projectId: HARBOR }, project: harbor, projectOut: true });
    expect(out.find((c) => c.id === 'show-project-window')?.label).toBe('Show Harbor window');
    expect(out.find((c) => c.id === 'open-project-in-new-window')).toBeUndefined();
    const inWindow = buildCommands({ ...base, route: { name: 'workspace', projectId: HARBOR }, project: harbor, projectWindow: HARBOR });
    expect(inWindow.find((c) => c.id === 'move-project-back-to-main')?.label).toBe('Move Harbor back to main window');
  });
});

describe('a project’s own window', () => {
  beforeEach(() => {
    setWindowModeForTests({ kind: 'project', projectId: HARBOR });
    window.history.replaceState(null, '', `/?project=${HARBOR}#/w/${HARBOR}`);
    useUiStore.setState({ route: { name: 'workspace', projectId: HARBOR } });
  });

  it('is MuxCode scoped to its project: its group alone in the sidebar, no Add project, its Move back and its name', async () => {
    render(<App />);
    await screen.findByTestId('project-window-move-back');
    expect(document.querySelector(`[data-project-group="${HARBOR}"]`)).toBeTruthy();
    expect(document.querySelector(`[data-project-group="${TEMPO}"]`)).toBeNull();
    expect(document.querySelector('[data-sidebar-item="add"]')).toBeNull();
    expect(screen.getByTestId('titlebar-project').textContent).toBe('Harbor');
    // Its own group is never badged or torn off from here.
    const header = document.querySelector(`[data-project-group="${HARBOR}"] [data-sidebar-item="group"]`)!;
    expect(header.getAttribute('draggable')).toBeNull();
    expect(document.querySelector(`[data-project-group="${HARBOR}"]`)?.getAttribute('data-out')).toBeNull();
    await waitFor(() => expect(document.title).toBe('Harbor'));
  });

  it('shows its sessions, and hands every other route to the main window without leaving its project', async () => {
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue(undefined);
    render(<App />);
    act(() => go({ name: 'session', conversationId: CARER, tab: 'chat' }));
    await waitFor(() => expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: CARER, tab: 'chat' }));
    expect(await screen.findByTestId('shell-right')).toBeTruthy();
    act(() => go({ name: 'settings' }));
    expect(showMain).toHaveBeenCalledWith({ hash: '#/settings' });
    act(() => go({ name: 'session', conversationId: REPEAT, tab: 'chat' }));
    expect(showMain).toHaveBeenLastCalledWith({ hash: `#/s/${REPEAT}` });
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: CARER, tab: 'chat' });
    // Home is its own page here.
    act(() => go({ name: 'home' }));
    expect(useUiStore.getState().route).toEqual({ name: 'workspace', projectId: HARBOR });
  });

  it('Move back docks the project with main forward at what this window shows', async () => {
    const dockProject = vi.spyOn(api.windows, 'dockProject').mockResolvedValue({});
    render(<App />);
    act(() => go({ name: 'session', conversationId: CARER, tab: 'git' }));
    await act(async () => void fireEvent.click(await screen.findByTestId('project-window-move-back')));
    expect(dockProject).toHaveBeenCalledWith(HARBOR, { show: true, hash: `#/s/${CARER}/git` });
  });

  it('a project removed while it was out here says so, with Close window and no Move back', async () => {
    useProjectsStore.setState({ projects: loaded.projects.projects.filter((p) => p.id !== HARBOR) });
    render(<App />);
    expect(await screen.findByTestId('project-window-gone')).toBeTruthy();
    expect(screen.queryByTestId('project-window-move-back')).toBeNull();
  });
});

describe('moving a project out (lib/projectWindows)', () => {
  it('carries what its sessions hold here, opens on the route it was on, and once open leaves nothing of it behind', async () => {
    const popOut = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] });
    useSessionStore.getState().setDraft(ROUTINE_EDITOR, 'Check the weekly view');
    useSessionStore.getState().setDraft(REPEAT, 'not Harbor’s');
    const forget = vi.spyOn(useTerminalStore.getState(), 'forget');
    useUiStore.setState({ route: { name: 'session', conversationId: CARER, tab: 'files' } });
    expect(await popOutProject(HARBOR)).toEqual({ opened: true });
    const [projectId, opts] = popOut.mock.calls[0]!;
    expect(projectId).toBe(HARBOR);
    expect(opts?.hash).toBe(`#/s/${CARER}/files`);
    // The session on screen (for its route) and the one with a draft; nothing of another project's.
    expect(Object.keys(opts?.carries ?? {}).sort()).toEqual([CARER, ROUTINE_EDITOR].sort());
    expect(opts?.carries?.[ROUTINE_EDITOR]?.draft).toBe('Check the weekly view');
    expect(useSessionStore.getState().drafts[ROUTINE_EDITOR]).toBe('');
    expect(useSessionStore.getState().drafts[REPEAT]).toBe('not Harbor’s');
    expect(forget).toHaveBeenCalledWith(ROUTINE_EDITOR);
    expect(forget).not.toHaveBeenCalledWith(REPEAT);
  });

  it('asks Save first for unsaved files in its folders, and moves nothing on Cancel', async () => {
    const popOut = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] });
    const harborPath = loaded.projects.projects.find((p) => p.id === HARBOR)!.path;
    vi.spyOn(useEditorStore.getState(), 'dirtyTabs').mockReturnValue([{ cwd: harborPath, path: 'src/App.tsx' }]);
    const { SaveFirstDialog } = await import('../../../../src/renderer/src/components/windows/SaveFirstDialog');
    render(<SaveFirstDialog />);
    const moving = popOutProject(HARBOR);
    expect(await screen.findByText('Save 1 file before moving Harbor to its own window?')).toBeTruthy();
    fireEvent.click(screen.getByTestId('save-first-cancel'));
    expect(await moving).toBeUndefined();
    expect(popOut).not.toHaveBeenCalled();
  });
});

describe('a project window’s stash (lib/projectWindows startProjectCarryStash)', () => {
  it('stashes only its sessions with something to carry (and the one on screen), and an emptied one once more', async () => {
    vi.useFakeTimers();
    try {
      setWindowModeForTests({ kind: 'project', projectId: HARBOR });
      useUiStore.setState({ route: { name: 'session', conversationId: CARER, tab: 'chat' } });
      const stash = vi.spyOn(api.windows, 'stash').mockResolvedValue(undefined);
      const stop = startProjectCarryStash(HARBOR, () => Date.now());
      expect(stash.mock.calls.map((c) => c[0])).toEqual([CARER]);
      expect(stash.mock.calls[0]![1].hash).toBe(`#/s/${CARER}`);
      stash.mockClear();
      act(() => useSessionStore.getState().setDraft(ROUTINE_EDITOR, 'half a thought'));
      act(() => useSessionStore.getState().setDraft(REPEAT, 'another project'));
      await vi.advanceTimersByTimeAsync(250);
      expect(stash.mock.calls.map((c) => c[0])).toEqual([ROUTINE_EDITOR]);
      stash.mockClear();
      const takeCarry = vi.spyOn(api.windows, 'takeCarry').mockResolvedValue(null);
      act(() => useSessionStore.getState().setDraft(ROUTINE_EDITOR, ''));
      await vi.advanceTimersByTimeAsync(250);
      // Emptied: taken back from main rather than stashed empty (§9.74 the re-review).
      expect(stash).not.toHaveBeenCalled();
      expect(takeCarry).toHaveBeenCalledWith(ROUTINE_EDITOR);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the review’s fixes (§9.74)', () => {
  const ONBOARDING = 'conv-onboarding-copy';   // Harbor, in the project's folder
  const harborPath = () => sessionCwd(CARER)!;

  it('a folder’s commit message and open files go once, with the session on screen (else the first in that folder), never with every session', async () => {
    const popOut = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] });
    useGitStore.getState().setCommitMessage(harborPath(), 'Tidy the berth schedule');
    useSessionStore.getState().setDraft(ONBOARDING, 'Shorter welcome copy');
    useUiStore.setState({ route: { name: 'session', conversationId: CARER, tab: 'git' } });
    await popOutProject(HARBOR);
    const carries = popOut.mock.calls[0]![1]!.carries!;
    // The session on screen carries the folder's commit message; the one with a draft carries its draft and nothing of the folder; the
    // rest of the folder's sessions, with nothing of their own, are not carried at all.
    expect(Object.keys(carries).sort()).toEqual([CARER, ONBOARDING].sort());
    expect(carries[CARER]!.commitMessage).toBe('Tidy the berth schedule');
    expect(carries[ONBOARDING]!.commitMessage).toBeUndefined();
    expect(carries[ONBOARDING]!.draft).toBe('Shorter welcome copy');
    expect(carries[ROUTINE_EDITOR]).toBeUndefined();
    // Gone with its carrier: the folder's message is not left behind here.
    expect(useGitStore.getState().commitMessages[harborPath()] ?? '').toBe('');
    // Without a session of the folder on screen, the first one in the list carries it.
    expect(folderCarriers([ROUTINE_EDITOR, ONBOARDING], undefined).get(harborPath())).toBe(ROUTINE_EDITOR);
    expect(folderCarriers([ROUTINE_EDITOR, ONBOARDING], ONBOARDING).get(harborPath())).toBe(ONBOARDING);
  });

  it('a project window stashes the folder’s state once, not one carry per session of the folder', async () => {
    vi.useFakeTimers();
    try {
      setWindowModeForTests({ kind: 'project', projectId: HARBOR });
      useUiStore.setState({ route: { name: 'workspace', projectId: HARBOR } });
      const stash = vi.spyOn(api.windows, 'stash').mockResolvedValue(undefined);
      const stop = startProjectCarryStash(HARBOR, () => Date.now());
      stash.mockClear();
      act(() => useGitStore.getState().setCommitMessage(harborPath(), 'A message for the whole folder'));
      await vi.advanceTimersByTimeAsync(250);
      const withMessage = stash.mock.calls.filter((c) => c[1].commitMessage === 'A message for the whole folder');
      expect(withMessage).toHaveLength(1);
      expect(stash.mock.calls.filter((c) => sessionCwd(c[0]) === harborPath())).toHaveLength(1);
      stop();
    } finally {
      vi.useRealTimers();
      useGitStore.getState().setCommitMessage(harborPath(), '');
    }
  });

  it('in a project window a session the list does not know yet (just created there) is its own; main waits for its list while a project is out', async () => {
    setWindowModeForTests({ kind: 'project', projectId: HARBOR });
    expect(hostsHere('conv-just-created', { popped: [], projects: [HARBOR] })).toBe(true);
    expect(hostsHere('conv-just-created', { popped: ['conv-just-created'], projects: [HARBOR] })).toBe(false);
    setWindowModeForTests({ kind: 'main' });
    // A reloaded main window on a session's route, its session list not in yet: no live view of a session a project window may hold.
    useProjectsStore.setState({ summaries: [], status: { ...loaded.projects.status, summaries: 'loading' } });
    render(<App />);
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryByTestId('shell-right')).toBeNull();
    act(() => useProjectsStore.setState(loaded.projects, true));
    expect(await screen.findByTestId('project-out-placeholder')).toBeTruthy();
  });

  it('the palette’s Add project… in a project window hands over to the main window', async () => {
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue(undefined);
    const pick = vi.spyOn(api.app, 'pickDirectory');
    const harbor = loaded.projects.projects.find((p) => p.id === HARBOR)!;
    const commands = buildCommands({
      projects: loaded.projects.projects, accounts: [], usage: {}, theme: 'dark', route: { name: 'workspace', projectId: HARBOR }, project: harbor,
      projectWindow: HARBOR,
    });
    await commands.find((c) => c.id === 'add-project')!.run();
    expect(showMain).toHaveBeenCalledWith({ action: 'addProject' });
    expect(pick).not.toHaveBeenCalled();
  });

  it('the main window’s card for a removed project’s session raises the project’s window (its session is gone with it)', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    const focusProject = vi.spyOn(api.windows, 'focusProject').mockResolvedValue(true);
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    act(() => useProjectsStore.setState({ projects: loaded.projects.projects.filter((p) => p.id !== HARBOR) }));
    expect(await screen.findByText('This project is no longer in MuxCode')).toBeTruthy();
    expect(screen.queryByTestId('project-out-move-back')).toBeNull();
    fireEvent.click(screen.getByTestId('project-out-show-window'));
    expect(focusProject).toHaveBeenCalledWith(HARBOR, undefined);
    expect(focus).not.toHaveBeenCalled();
  });

  it('a project window takes back a stash once its session has nothing left to carry: main never keeps one per session it showed', async () => {
    vi.useFakeTimers();
    try {
      setWindowModeForTests({ kind: 'project', projectId: HARBOR });
      useUiStore.setState({ route: { name: 'session', conversationId: CARER, tab: 'chat' } });
      const stash = vi.spyOn(api.windows, 'stash').mockResolvedValue(undefined);
      const takeCarry = vi.spyOn(api.windows, 'takeCarry').mockResolvedValue(null);
      const stop = startProjectCarryStash(HARBOR, () => Date.now());
      expect(stash.mock.calls.map((c) => c[0])).toContain(CARER);   // on screen: its route
      // Another session on screen: the first has nothing left, and its stash is taken back.
      act(() => useUiStore.setState({ route: { name: 'session', conversationId: ONBOARDING, tab: 'chat' } }));
      await vi.advanceTimersByTimeAsync(250);
      expect(takeCarry).toHaveBeenCalledWith(CARER);
      // A draft typed and cleared: stashed, then taken back.
      takeCarry.mockClear();
      act(() => useSessionStore.getState().setDraft(ROUTINE_EDITOR, 'half a thought'));
      await vi.advanceTimersByTimeAsync(250);
      act(() => useSessionStore.getState().setDraft(ROUTINE_EDITOR, ''));
      await vi.advanceTimersByTimeAsync(250);
      expect(takeCarry).toHaveBeenCalledWith(ROUTINE_EDITOR);
      // The session list changing is read again at once: the folder's carrier archived elsewhere hands the commit message to the next.
      act(() => useUiStore.setState({ route: { name: 'workspace', projectId: HARBOR } }));
      act(() => useGitStore.getState().setCommitMessage(harborPath(), 'Tidy the berth schedule'));
      await vi.advanceTimersByTimeAsync(250);
      const carrier = stash.mock.calls.filter((c) => c[1].commitMessage === 'Tidy the berth schedule').at(-1)![0];
      stash.mockClear();
      act(() => useProjectsStore.setState({ summaries: useProjectsStore.getState().summaries.filter((x) => x.conversation.id !== carrier) }));
      await vi.advanceTimersByTimeAsync(250);
      const next = stash.mock.calls.filter((c) => c[1].commitMessage === 'Tidy the berth schedule').map((c) => c[0]);
      expect(next).toHaveLength(1);
      expect(next[0]).not.toBe(carrier);
      stop();
    } finally {
      vi.useRealTimers();
      useGitStore.getState().setCommitMessage(harborPath(), '');
    }
  });
});
