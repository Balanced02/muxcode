// @vitest-environment jsdom
// A session window's own sizes and panel (DESIGN §0 R2, §6.20): pane sizes persist per window kind, the right panel hides below 931 px
// (no sidebar) and its open state is the session windows' own, the header keeps its title readable at the 560 px minimum; and a session
// never leaves its folder's unsaved Files edits behind (the Save-first question), while the close button's edited dot follows them in
// every window. Against the mock backend; placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionHeader } from '../../../../src/renderer/src/components/session/SessionHeader';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { resetSaveFirstForTests, SaveFirstDialog, saveFirstTitle } from '../../../../src/renderer/src/components/windows/SaveFirstDialog';
import { api } from '../../../../src/renderer/src/lib/api';
import { followEditedDot } from '../../../../src/renderer/src/lib/bootstrap';
import { popOutSession } from '../../../../src/renderer/src/lib/sessionCarry';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import type { BackgroundTask } from '@shared/transcript/background';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useBackgroundStore } from '../../../../src/renderer/src/state/backgroundStore';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import {
  initialRightPanelOpen, paneStorageKey, readPaneSize, RIGHT_PANEL_AUTO_HIDE_WIDTH, selectRightPanelVisible,
  SESSION_RIGHT_PANEL_AUTO_HIDE_WIDTH, SESSION_RIGHT_PANEL_OPEN_KEY, useUiStore, writePaneSize,
} from '../../../../src/renderer/src/state/uiStore';
import { installDomShims } from '../session/fixtures';

const ID = 'conv-carer-home';
const initialUi = useUiStore.getState();
let cwd = '';

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useProjectsStore.getState().load()]);
  cwd = useProjectsStore.getState().summaries.find((s) => s.conversation.id === ID)!.conversation.cwd;
});
beforeEach(() => {
  window.localStorage.clear();
  setWindowModeForTests({ kind: 'main' });
  useUiStore.setState({ ...initialUi, route: { name: 'session', conversationId: ID, tab: 'files' } }, true);
  useEditorStore.setState({ byCwd: {} });
  resetSaveFirstForTests();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
afterAll(() => setWindowModeForTests(undefined));

describe('sizes per window kind', () => {
  it('pane sizes persist per window kind: session windows share their own keys', () => {
    expect(paneStorageKey('rightPanel')).toBe('muxcode.pane.rightPanel');
    writePaneSize('rightPanel', 400);
    setWindowModeForTests({ kind: 'session', conversationId: ID });
    expect(paneStorageKey('rightPanel')).toBe('muxcode.pane.popout.rightPanel');
    expect(readPaneSize('rightPanel', 360)).toBe(360);
    writePaneSize('rightPanel', 300);
    setWindowModeForTests({ kind: 'main' });
    expect(readPaneSize('rightPanel', 360)).toBe(400);
  });

  it('the right panel hides below 931 px in a session window (no sidebar), below 1180 in the main window', () => {
    expect(SESSION_RIGHT_PANEL_AUTO_HIDE_WIDTH).toBe(931);
    const at = (windowWidth: number) => selectRightPanelVisible({ rightPanelOpen: true, rightPanelForced: false, windowWidth });
    expect(at(1000)).toBe(false);
    expect(at(RIGHT_PANEL_AUTO_HIDE_WIDTH)).toBe(true);
    setWindowModeForTests({ kind: 'session', conversationId: ID });
    expect(at(1000)).toBe(true);
    expect(at(930)).toBe(false);
    // Revealed below it with ⌘⇧C, and dropped again once the window is wide enough.
    useUiStore.setState({ windowWidth: 800, rightPanelOpen: true });
    useUiStore.getState().toggleRightPanel();
    expect(useUiStore.getState().rightPanelForced).toBe(true);
    useUiStore.getState().setWindowWidth(1000);
    expect(useUiStore.getState().rightPanelForced).toBe(false);
  });

  it('a session window\'s right panel toggle is its own: it never writes the main window\'s setting', () => {
    const update = vi.spyOn(useAppStore.getState(), 'updateSettings');
    setWindowModeForTests({ kind: 'session', conversationId: ID });
    expect(initialRightPanelOpen(true)).toBe(true);   // nothing of its own yet: the main window's
    useUiStore.getState().setRightPanelOpen(false);
    expect(update).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(SESSION_RIGHT_PANEL_OPEN_KEY)).toBe('false');
    expect(initialRightPanelOpen(true)).toBe(false);
    setWindowModeForTests({ kind: 'main' });
    expect(initialRightPanelOpen(true)).toBe(true);
    useUiStore.getState().setRightPanelOpen(false);
    expect(update).toHaveBeenCalledWith({ rightPanelOpen: false });
  });

  it('the header keeps its title readable near the 560 px minimum: the agents pill steps aside', async () => {
    const running: BackgroundTask = { id: 'a1', kind: 'agent', status: 'running', background: true, title: 'Review the diff', source: 'live' };
    useBackgroundStore.setState({ byConv: { [ID]: [running] }, requested: { [ID]: true } });
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    rect.mockReturnValue({ width: 560, height: 52, top: 0, left: 0, right: 560, bottom: 52, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    const narrow = render(<SessionHeader conversationId={ID} items={[]} />);
    expect(screen.getByTestId('session-header').getAttribute('data-narrow')).toBe('true');
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByTestId('agents-pill')).toBeNull();
    narrow.unmount();
    rect.mockReturnValue({ width: 900, height: 52, top: 0, left: 0, right: 900, bottom: 52, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    render(<SessionHeader conversationId={ID} items={[]} />);
    expect(screen.getByTestId('session-header').getAttribute('data-narrow')).toBeNull();
    expect(await screen.findByTestId('agents-pill')).toBeTruthy();
  });
});

describe('Save first', () => {
  const dirty = () => useEditorStore.setState({ byCwd: { [cwd]: { tabs: [
    { path: 'src/auth/session.ts', status: 'ready', dirty: true, saving: false },
    { path: 'tests/login.spec.ts', status: 'ready', dirty: true, saving: false },
    { path: 'README.md', status: 'ready', dirty: false, saving: false },
  ], active: 'src/auth/session.ts' } } });
  const mount = () => render(<TooltipProvider><SaveFirstDialog /></TooltipProvider>);

  it('asks before a session leaves its folder\'s unsaved edits behind; Cancel moves nothing', async () => {
    dirty();
    const popOut = vi.spyOn(api.windows, 'popOut');
    mount();
    let result: unknown = 'pending';
    const moving = popOutSession(ID).then((r) => (result = r));
    const title = await screen.findByText(saveFirstTitle(2, 'Harbor', 'Carer home layout pass'));
    expect(title.textContent).toBe('Save 2 files in Harbor before moving “Carer home layout pass”?');
    expect(screen.getByTestId('save-first-files').textContent).toBe('src/auth/session.tstests/login.spec.ts');
    fireEvent.click(screen.getByTestId('save-first-cancel'));
    await act(async () => void (await moving));
    expect(result).toBeUndefined();
    expect(popOut).not.toHaveBeenCalled();
  });

  it('[Save and open in new window] saves the folder\'s files, then opens the window; a save that fails opens nothing', async () => {
    dirty();
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    const saveAll = vi.spyOn(useEditorStore.getState(), 'saveAll').mockResolvedValueOnce(false);
    mount();
    const moving = popOutSession(ID);
    fireEvent.click(await screen.findByTestId('save-first-save'));
    await waitFor(() => expect(saveAll).toHaveBeenCalledWith(cwd));
    expect(screen.getByTestId('save-first-save')).toBeTruthy();   // still asking
    expect(popOut).not.toHaveBeenCalled();
    saveAll.mockImplementationOnce(async () => {
      useEditorStore.setState({ byCwd: { [cwd]: { tabs: useEditorStore.getState().byCwd[cwd]!.tabs.map((t) => ({ ...t, dirty: false })) } } });
      return true;
    });
    fireEvent.click(screen.getByTestId('save-first-save'));
    await act(async () => void (await moving));
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![1]!.carry!.editor!.openPaths).toEqual(['src/auth/session.ts', 'tests/login.spec.ts', 'README.md']);
  });

  it('asks nothing when the folder has no unsaved edits', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    useEditorStore.setState({ byCwd: { '/Users/alex/Projects/elsewhere': { tabs: [{ path: 'a.ts', status: 'ready', dirty: true, saving: false }] } } });
    await popOutSession(ID);
    expect(popOut).toHaveBeenCalledTimes(1);
  });
});

describe('the edited dot', () => {
  it('follows unsaved Files edits in this window, once per change', () => {
    const setEdited = vi.spyOn(api.windows, 'setEdited').mockResolvedValue(undefined);
    const stop = followEditedDot();
    expect(setEdited).not.toHaveBeenCalled();
    useEditorStore.setState({ byCwd: { [cwd]: { tabs: [{ path: 'a.ts', status: 'ready', dirty: true, saving: false }] } } });
    useEditorStore.setState({ byCwd: { [cwd]: { tabs: [{ path: 'a.ts', status: 'ready', dirty: true, saving: false }, { path: 'b.ts', status: 'ready', dirty: true, saving: false }] } } });
    expect(setEdited.mock.calls).toEqual([[true]]);
    useEditorStore.setState({ byCwd: { [cwd]: { tabs: [{ path: 'a.ts', status: 'ready', dirty: false, saving: false }] } } });
    expect(setEdited.mock.calls).toEqual([[true], [false]]);
    stop();
  });
});
