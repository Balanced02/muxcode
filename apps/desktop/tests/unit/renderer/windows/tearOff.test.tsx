// @vitest-environment jsdom
// Tear-off (DESIGN §6.20, plan §3.1.1; samples png/b-2, b-2b): a session row, or the title-bar pop-out button, dragged out of the main
// window. The drag carries only the session type and a ghost card; the drop zone over the content area and the sidebar's hint show in
// this window while it lasts, and the sidebar keeps its order; a drop on the zone, or a drag let go where nothing took it (main then
// checks the pointer is outside this window), opens the session in a window of its own under the pointer. jsdom has no DragEvent: the
// events here are MouseEvents carrying a stand-in DataTransfer. Against the mock backend, placeholder data.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffDraftCarry } from '@shared/sessionWindows';
import type { HandoffPreview, SessionSummary } from '@shared/models';
import App from '../../../../src/renderer/src/App';
import { Sidebar } from '../../../../src/renderer/src/components/sidebar/Sidebar';
import { freezeGroups, buildGroups } from '../../../../src/renderer/src/components/sidebar/sidebarModel';
import { resetSaveFirstForTests, SaveFirstDialog } from '../../../../src/renderer/src/components/windows/SaveFirstDialog';
import { TearOffGhost } from '../../../../src/renderer/src/components/windows/TearOffGhost';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { installDropGuard } from '../../../../src/renderer/src/lib/dropGuard';
import { INTERNAL_DRAG_TYPE, SESSION_DRAG_TYPE } from '../../../../src/renderer/src/lib/fileDrop';
import { GHOST_HOLD, pointInViewport, resetTearOffForTests } from '../../../../src/renderer/src/lib/tearOff';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { useHandoffStore } from '../../../../src/renderer/src/state/handoffStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { seedStores, stubDom, tick } from '../home/fixtures';
import { resetSessionStore } from '../session/fixtures';

// App can mount a terminal dock: xterm measures the display through window.matchMedia, which jsdom lacks, and an open that lands after a
// test has ended rejects unhandled and fails the run. Stubbed for this file's lifetime (each jsdom file has its own window).
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const ID = 'conv-routine-editor';   // idle, in the main window
const OUT = 'conv-availability';    // out in its own window

interface FakeDataTransfer {
  data: Map<string, string>;
  readonly types: string[];
  setData(type: string, value: string): void;
  getData(type: string): string;
  clearData(type?: string): void;
  setDragImage: ReturnType<typeof vi.fn>;
  effectAllowed: string;
  dropEffect: string;
}

function dataTransfer(): FakeDataTransfer {
  const data = new Map<string, string>();
  return {
    data,
    get types() { return [...data.keys()]; },
    setData: (type, value) => void data.set(type, value),
    getData: (type) => data.get(type) ?? '',
    clearData: (type) => (type ? void data.delete(type) : data.clear()),
    setDragImage: vi.fn(),
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
  };
}

function drag(target: Element, type: string, dt: FakeDataTransfer, init: MouseEventInit = {}): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'dataTransfer', { value: dt });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-session-row="${id}"]`)!;
const rowOrder = () => [...document.querySelectorAll<HTMLElement>('[data-session-row]')].map((el) => el.dataset.sessionRow);

/** Starts dragging `source` (a row or the title-bar button), and lets the zone and the hint appear. */
async function startDrag(source: Element): Promise<FakeDataTransfer> {
  const dt = dataTransfer();
  drag(source, 'dragstart', dt);
  await act(tick);
  return dt;
}

let uninstallGuard: (() => void) | undefined;
beforeAll(stubDom);
beforeEach(() => {
  window.localStorage.clear();
  setWindowModeForTests({ kind: 'main' });
  window.history.replaceState(null, '', '/#/home');
  seedStores();
  resetWindowsStoreForTests();
  useWindowsStore.getState().apply({ popped: [OUT], handover: [] });
  useHandoffStore.setState({ draft: null, modeRequests: {} });
  useEditorStore.setState({ byCwd: {} });
  resetTearOffForTests();
  resetSaveFirstForTests();
  uninstallGuard = installDropGuard();
});
afterEach(() => {
  uninstallGuard?.();
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  resetTearOffForTests();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

describe('dragging a row out', () => {
  it('carries only the session (never text or a link), moves it, and shows the ghost card as its image', async () => {
    render(<><Sidebar /><TearOffGhostHost /></>);
    const dt = dataTransfer();
    dt.setData('text/plain', 'Routine editor work');   // whatever Chromium might have put there first
    dt.setData('text/uri-list', 'file:///Users/alex');
    drag(row(ID), 'dragstart', dt);
    expect(dt.types.sort()).toEqual([INTERNAL_DRAG_TYPE, SESSION_DRAG_TYPE].sort());
    expect(dt.getData(SESSION_DRAG_TYPE)).toBe(ID);
    expect(dt.effectAllowed).toBe('move');
    const ghost = document.querySelector<HTMLElement>('[data-tearoff-ghost]')!;
    expect(ghost.dataset.tearoffGhost).toBe(ID);
    expect(ghost.style.width).toBe('240px');
    expect(ghost.style.height).toBe('150px');
    expect(ghost.className).toContain('left-[-10000px]');   // rendered for the image, never on screen
    expect(ghost.textContent).toContain('Routine editor work');
    expect(dt.setDragImage).toHaveBeenCalledWith(ghost, GHOST_HOLD.x, GHOST_HOLD.y);
    // A popped session's row is not draggable (there is nothing to tear off), a session here is.
    expect(row(ID).getAttribute('draggable')).toBe('true');
    expect(row(OUT).getAttribute('draggable')).toBeNull();
  });

  it('shows the drop zone and the sidebar’s hint a moment after the drag starts, only in this window, and removes them at dragend', async () => {
    render(<App />);
    await screen.findByTestId('sidebar');
    const dt = dataTransfer();
    drag(row(ID), 'dragstart', dt);
    // Not in dragstart itself: changing the page as a drag starts can end it in Chromium.
    expect(screen.queryByTestId('tearoff-drop-zone')).toBeNull();
    await act(tick);
    const zone = screen.getByTestId('tearoff-drop-zone');
    expect(zone.textContent).toContain('Drop here to open in a new window');
    expect(zone.textContent).toContain('“Routine editor work” moves with its chat, files, terminals and browser');
    expect(zone.textContent).toContain('esc');
    expect(zone.className).toContain('motion-safe:animate-fade-in');   // no fade under reduced motion
    // Over the content area, right of the sidebar: inside the shell's fill pane, never over the sidebar.
    expect(screen.getByTestId('shell-sidebar').contains(zone)).toBe(false);
    expect(zone.parentElement!.dataset.pane).toBe('fill');
    const hint = screen.getByTestId('tearoff-hint');
    expect(hint.textContent).toBe('Drop outside the window to open it on its own');
    // At the default 248 px sidebar the words wrap onto a second line rather than being cut, balanced so "own" never stands alone.
    expect(hint.outerHTML).not.toMatch(/truncate|whitespace-nowrap|text-ellipsis/);
    expect(hint.className.split(' ')).toContain('text-balance');
    expect(row(ID).className).toContain('opacity-55');

    dt.dropEffect = 'move';   // taken somewhere in MuxCode
    drag(row(ID), 'dragend', dt);
    await act(tick);
    expect(screen.queryByTestId('tearoff-drop-zone')).toBeNull();
    expect(screen.queryByTestId('tearoff-hint')).toBeNull();
    expect(document.querySelector('[data-tearoff-ghost]')).toBeNull();
  });

  it('a drop on the zone opens the session under the pointer (no "outside" check), and its dragend opens nothing more', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    render(<App />);
    await screen.findByTestId('sidebar');
    const dt = await startDrag(row(ID));
    const zone = screen.getByTestId('tearoff-drop-zone');
    const over = drag(zone, 'dragover', dt);
    expect(over.defaultPrevented).toBe(true);
    expect(dt.dropEffect).toBe('move');
    const drop = drag(zone, 'drop', dt);
    expect(drop.defaultPrevented).toBe(true);
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    const [id, o] = popOut.mock.calls[0]!;
    expect(id).toBe(ID);
    expect(o).toMatchObject({ at: 'cursor' });
    expect(o).not.toHaveProperty('outside');
    expect(o?.carry).toBeTruthy();
    drag(row(ID), 'dragend', dt);   // dropEffect 'move': the zone took it
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
  });

  it('let go where nothing took it: main opens it under the pointer if the pointer is outside this window; taken anywhere in MuxCode, nothing', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    render(<Sidebar />);
    let dt = await startDrag(row(ID));
    dt.dropEffect = 'none';
    drag(row(ID), 'dragend', dt, { clientX: -40, clientY: 200 });
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![1]).toMatchObject({ at: 'cursor', outside: true });
    expect(popOut.mock.calls[0]![1]).not.toHaveProperty('pointerLeft');   // this window's own reading is never sent

    // Let go over another MuxCode window or anywhere in this one: dropGuard took it, so dropEffect is not 'none'.
    for (const effect of ['move', 'copy', 'link']) {
      dt = await startDrag(row(ID));
      dt.dropEffect = effect;
      drag(row(ID), 'dragend', dt, { clientX: -40, clientY: 200 });
      await act(tick);
    }
    expect(popOut).toHaveBeenCalledTimes(1);
  });

  it('a session that cannot move is not dragged, and says why', async () => {
    useHandoffStore.getState().restore(ID, handoff());
    useHandoffStore.setState({ draft: { ...useHandoffStore.getState().draft!, submit: 'submitting' } });
    render(<Sidebar />);
    const dt = dataTransfer();
    const e = drag(row(ID), 'dragstart', dt);
    expect(e.defaultPrevented).toBe(true);
    expect(dt.types).not.toContain(SESSION_DRAG_TYPE);
    await act(tick);
    expect(useUiStore.getState().sessionDrag).toBeNull();
    expect(useAppStore.getState().notices.at(-1)?.message).toBe('Wait for the handoff to finish');
  });

  it('the sidebar keeps its order and its rows while the drag lasts, then follows the sessions again', async () => {
    render(<Sidebar />);
    const before = rowOrder();
    const dt = await startDrag(row(ID));
    // The dragged session goes (archived elsewhere) and another jumps to the top: nothing moves under the drag.
    const now = Date.now() + 60_000;
    act(() => {
      const s = useProjectsStore.getState();
      useProjectsStore.setState({
        summaries: s.summaries
          .filter((x) => x.conversation.id !== ID)
          .map((x): SessionSummary => (x.conversation.id === 'conv-repeat-rules' ? { ...x, conversation: { ...x.conversation, updatedAt: now, title: 'Weekly repeat rules v2' } } : x)),
      });
    });
    expect(rowOrder()).toEqual(before);
    expect(row(ID)).toBeTruthy();
    expect(row('conv-repeat-rules').textContent).toContain('Weekly repeat rules v2');   // data stays live
    dt.dropEffect = 'move';
    drag(row(ID), 'dragend', dt);
    await act(tick);
    expect(document.querySelector(`[data-session-row="${ID}"]`)).toBeNull();
    expect(rowOrder()).not.toEqual(before);
  });

  it('freezeGroups keeps the groups, rows and order it was given, with each row’s latest data', () => {
    const { projects, summaries } = useProjectsStore.getState();
    const frozen = buildGroups({ projects, summaries, accounts: [] });
    const renamed = summaries.map((s) => (s.conversation.id === ID ? { ...s, conversation: { ...s.conversation, title: 'Renamed' } } : s)).reverse();
    const out = freezeGroups(frozen, renamed.filter((s) => s.conversation.id !== 'conv-repeat-rules'));
    expect(out.map((g) => g.sessions.map((s) => s.conversation.id))).toEqual(frozen.map((g) => g.sessions.map((s) => s.conversation.id)));
    expect(out.flatMap((g) => g.sessions).find((s) => s.conversation.id === ID)!.conversation.title).toBe('Renamed');
  });
});

describe('the title-bar pop-out button drags like a row', () => {
  it('is draggable on a session the main window holds, not while it cannot move; its tooltip says it can be dragged', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    await Promise.all([useAppStore.getState().load(), useProjectsStore.getState().load()]);
    useWindowsStore.getState().apply({ popped: [], handover: [] });
    window.history.replaceState(null, '', `/#/s/${ID}`);
    useUiStore.setState({ route: { name: 'session', conversationId: ID, tab: 'chat' }, windowWidth: 1440 });
    render(<App />);
    const button = await screen.findByTestId('titlebar-pop-out');
    expect(button.getAttribute('draggable')).toBe('true');
    const dt = await startDrag(button);
    expect(dt.getData(SESSION_DRAG_TYPE)).toBe(ID);
    expect(screen.getByTestId('tearoff-drop-zone')).toBeTruthy();
    dt.dropEffect = 'none';
    drag(button, 'dragend', dt, { clientX: 5000, clientY: 20 });
    await act(tick);
    expect(popOut.mock.calls[0]![1]).toMatchObject({ at: 'cursor', outside: true });

    act(() => {
      useHandoffStore.getState().restore(ID, handoff());
      useHandoffStore.setState({ draft: { ...useHandoffStore.getState().draft!, regenerating: true } });
    });
    expect(button.getAttribute('draggable')).toBeNull();
  });
});

describe('a tear-off with unsaved edits in the session’s folder', () => {
  let cwd = '';
  const dirty = () => {
    cwd = useProjectsStore.getState().summaries.find((s) => s.conversation.id === ID)!.conversation.cwd;
    useEditorStore.setState({ byCwd: { [cwd]: { tabs: [{ path: 'src/app.ts', status: 'ready', dirty: true, saving: false }], active: 'src/app.ts' } } });
    // Saving clears the edits, as the editor does.
    vi.spyOn(useEditorStore.getState(), 'saveAll').mockImplementation(async () => {
      useEditorStore.setState({ byCwd: { [cwd]: { tabs: [{ path: 'src/app.ts', status: 'ready', dirty: false, saving: false }], active: 'src/app.ts' } } });
      return true;
    });
  };
  const withDialog = () => render(<TooltipProvider><Sidebar /><SaveFirstDialog /></TooltipProvider>);

  it('let go over this window (or Esc): nothing is asked and nothing opens', async () => {
    dirty();
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    withDialog();
    const dt = await startDrag(row(ID));
    dt.dropEffect = 'none';
    drag(row(ID), 'dragend', dt, { clientX: 120, clientY: 300 });
    await act(tick);
    expect(screen.queryByTestId('save-first-save')).toBeNull();
    expect(popOut).not.toHaveBeenCalled();
  });

  it('let go outside: Save first is asked, and the saved session opens beside the main window, not where the pointer now is', async () => {
    dirty();
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    withDialog();
    const dt = await startDrag(row(ID));
    dt.dropEffect = 'none';
    drag(row(ID), 'dragend', dt, { clientX: -80, clientY: 300 });
    fireEvent.click(await screen.findByTestId('save-first-save'));
    await waitFor(() => expect(popOut).toHaveBeenCalledTimes(1));
    expect(popOut.mock.calls[0]![0]).toBe(ID);
    expect(popOut.mock.calls[0]![1]).not.toHaveProperty('at');
    expect(popOut.mock.calls[0]![1]).not.toHaveProperty('outside');
  });

  it('dropped on the zone: Save first is asked, then it opens beside the main window', async () => {
    dirty();
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    render(<App />);
    await screen.findByTestId('sidebar');
    const dt = await startDrag(row(ID));
    drag(screen.getByTestId('tearoff-drop-zone'), 'drop', dt);
    fireEvent.click(await screen.findByTestId('save-first-save'));
    await waitFor(() => expect(popOut).toHaveBeenCalledTimes(1));
    expect(popOut.mock.calls[0]![1]).not.toHaveProperty('at');
  });
});

describe('pointInViewport', () => {
  it('is inside for a point on the page and outside past any edge or for no point at all', () => {
    expect(pointInViewport(10, 10, 800, 600)).toBe(true);
    expect(pointInViewport(0, 0, 800, 600)).toBe(true);
    expect(pointInViewport(800, 10, 800, 600)).toBe(false);
    expect(pointInViewport(10, -1, 800, 600)).toBe(false);
    expect(pointInViewport(Number.NaN, 10, 800, 600)).toBe(false);
  });
});

// --- helpers ------------------------------------------------------------------------------------------------------------------------

/** The ghost host App mounts in the main window's overlays, for tests that render the Sidebar alone. */
function TearOffGhostHost() {
  return <TearOffGhost />;
}

function handoff(o: Partial<HandoffDraftCarry> = {}): HandoffDraftCarry {
  return {
    toAccountId: 'acc-claude', status: 'ready', mode: 'summary', modeTouched: true,
    included: { objective: true, conversation: true, files: false, working_tree: true, decisions: true, tasks: true },
    sections: { project: 'Harbor', objective: 'Fix the carer home layout', decisions: '', next: 'Run the snapshot tests' },
    sectionsEdited: true, generatedBy: 'local', generatedAt: 1, acknowledgeCrossOrg: false, contextOpen: false,
    preview: { fromAccountId: 'acc-claude-work', toAccountId: 'acc-claude', recommendedMode: 'summary', package: { items: [], sections: { project: '', objective: '', decisions: '', next: '' }, wordCount: 0, generatedBy: 'local', generatedAt: 0 } } as unknown as HandoffPreview,
    ...o,
  };
}

